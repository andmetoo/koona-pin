//! Koona Pin Commercial License (LICENSE-COMMERCIAL.md, see NOTICE.md in `commercial`).
//!
//! The Mac App Store build's StoreKit: the same [`KoonaAppStore`] the iPhone has, over the C
//! interface of `macos/KoonaAppStoreMac.swift` (compiled and linked by `build.rs`). A call carries
//! its arguments as JSON and a number; the Swift side answers once, on any thread, with that number
//! and the answer's JSON or the failure's code.

use super::{Bought, Error, Products, Transaction, Transactions};
use serde::de::DeserializeOwned;
use serde_json::json;
use std::collections::HashMap;
use std::ffi::{c_char, CStr, CString};
use std::marker::PhantomData;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use tauri::Runtime;
use tokio::sync::oneshot;

type Done = extern "C" fn(id: u64, status: i32, text: *const c_char, code: *const c_char);
type ReportedFn = extern "C" fn(json: *const c_char);

extern "C" {
    fn koona_appstore_call(command: *const c_char, args: *const c_char, id: u64, done: Done);
    fn koona_appstore_listen(reported: ReportedFn);
}

type Answer = Result<String, Error>;

static NEXT: AtomicU64 = AtomicU64::new(1);
static WAITING: Mutex<Option<HashMap<u64, oneshot::Sender<Answer>>>> = Mutex::new(None);
type Handler = Box<dyn Fn(Vec<Transaction>) + Send + Sync>;
static HANDLER: OnceLock<Handler> = OnceLock::new();

fn waiting<T>(with: impl FnOnce(&mut HashMap<u64, oneshot::Sender<Answer>>) -> T) -> T {
    let mut waiting = WAITING.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    with(waiting.get_or_insert_with(HashMap::new))
}

/// A failure as the Swift side names it (`StoreFailure`).
fn failure(code: &str, message: String) -> Error {
    match code {
        "unavailable" => Error::Unavailable(message),
        "canceled" => Error::Canceled,
        _ => Error::Failed(message),
    }
}

/// Called by Swift, once per call, on any thread; the strings are Swift's and live only here.
extern "C" fn done(id: u64, status: i32, text: *const c_char, code: *const c_char) {
    // SAFETY: Swift passes two NUL-terminated strings that live for the length of this call.
    let (text, code) = unsafe { (CStr::from_ptr(text).to_string_lossy().into_owned(), CStr::from_ptr(code).to_string_lossy().into_owned()) };
    let answer = if status == 0 { Ok(text) } else { Err(failure(&code, text)) };
    if let Some(sender) = waiting(|waiting| waiting.remove(&id)) {
        // Nobody waits any more (the caller's time limit passed): the answer is dropped.
        let _ = sender.send(answer);
    }
}

extern "C" fn reported(json: *const c_char) {
    #[derive(serde::Deserialize)]
    struct Reported {
        transactions: Vec<Transaction>,
    }
    // SAFETY: as in `done`.
    let json = unsafe { CStr::from_ptr(json).to_string_lossy().into_owned() };
    let Some(handler) = HANDLER.get() else { return };
    match serde_json::from_str::<Reported>(&json) {
        Ok(reported) => handler(reported.transactions),
        Err(error) => eprintln!("Koona Pin: a transactions event that does not read: {error}"),
    }
}

/// Forgets the call if its future is dropped before Swift answers (the caller's time limit).
struct Waiting(u64);

impl Drop for Waiting {
    fn drop(&mut self) {
        waiting(|waiting| waiting.remove(&self.0));
    }
}

async fn call<T: DeserializeOwned>(command: &'static str, args: serde_json::Value) -> Result<T, Error> {
    let id = NEXT.fetch_add(1, Ordering::Relaxed);
    let (sender, answered) = oneshot::channel();
    waiting(|waiting| waiting.insert(id, sender));
    let _forget = Waiting(id);
    let command = CString::new(command).expect("a command has no NUL");
    let args = CString::new(args.to_string()).map_err(|_| Error::Failed("The arguments contain a NUL".into()))?;
    // SAFETY: both strings live past the call, which copies them before it returns; `done` is
    // called at most once with this id.
    unsafe { koona_appstore_call(command.as_ptr(), args.as_ptr(), id, done) };
    let json = answered.await.map_err(|_| Error::Failed("The App Store bridge dropped the call".into()))??;
    serde_json::from_str(&json).map_err(|error| Error::Failed(format!("An answer that does not read: {error}")))
}

/// The answer of a command that answers nothing (`{}`).
#[derive(serde::Deserialize)]
struct Nothing {}

/// StoreKit on the Mac, managed by the app once registered: `app.state::<KoonaAppStore<R>>()`.
/// The same type and methods as the iPhone's, so the app's flow is written once.
pub struct KoonaAppStore<R: Runtime>(PhantomData<fn() -> R>);

impl<R: Runtime> Clone for KoonaAppStore<R> {
    fn clone(&self) -> Self {
        KoonaAppStore(PhantomData)
    }
}

impl<R: Runtime> KoonaAppStore<R> {
    pub(crate) fn new() -> Self {
        KoonaAppStore(PhantomData)
    }

    /// The prices of these products, by their App Store ids; a product StoreKit does not know is
    /// left out.
    pub async fn products(&self, ids: &[&str]) -> Result<Products, Error> {
        call("products", json!({ "ids": ids })).await
    }

    /// The App Store's purchase sheet, with `account_token` as the purchase's `appAccountToken`;
    /// answers when the person has finished with it. Never finishes the transaction.
    pub async fn buy(&self, product: &str, account_token: &str) -> Result<Bought, Error> {
        call("buy", json!({ "product": product, "accountToken": account_token })).await
    }

    /// The transactions not finished and what the Apple Account owns; with `sync`, after
    /// `AppStore.sync()` (Restore purchases: it may ask for the Apple Account's password).
    pub async fn transactions(&self, sync: bool) -> Result<Transactions, Error> {
        call("transactions", json!({ "sync": sync })).await
    }

    /// Finishes the transactions with these ids that are still unfinished, in one pass.
    pub async fn finish(&self, ids: &[String]) -> Result<(), Error> {
        call::<Nothing>("finish", json!({ "ids": ids })).await.map(|_| ())
    }

    /// The Apple Account's subscriptions in the App Store app: macOS has no sheet for them
    /// (`showManageSubscriptions(in:)` is iOS's), so Apple's address for them is opened.
    pub async fn manage(&self) -> Result<(), Error> {
        call::<Nothing>("manage", json!({})).await.map(|_| ())
    }

    /// Calls `handler` with what `Transaction.updates` brings: a purchase approved later, a
    /// renewal, a refund or a revocation. The first handler stays.
    pub fn on_transactions(&self, handler: impl Fn(Vec<Transaction>) + Send + Sync + 'static) -> Result<(), Error> {
        HANDLER.set(Box::new(handler)).map_err(|_| Error::Failed("The transactions are listened to already".into()))?;
        // SAFETY: `reported` is a plain function that lives as long as the program.
        unsafe { koona_appstore_listen(reported) };
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_failure_reads_by_its_code() {
        assert_eq!(failure("unavailable", "no".into()), Error::Unavailable("no".into()));
        assert_eq!(failure("canceled", "closed".into()), Error::Canceled);
        assert_eq!(failure("failed", "why".into()), Error::Failed("why".into()));
        assert_eq!(failure("something_new", "why".into()), Error::Failed("why".into()));
    }

    #[test]
    fn an_answer_reaches_the_call_that_waits_and_only_once() {
        let (sender, mut answered) = oneshot::channel();
        waiting(|waiting| waiting.insert(u64::MAX, sender));
        let text = CString::new("{}").unwrap();
        let none = CString::new("").unwrap();
        done(u64::MAX, 0, text.as_ptr(), none.as_ptr());
        assert_eq!(answered.try_recv().unwrap(), Ok("{}".to_string()));
        // A second answer with the same number finds nobody.
        done(u64::MAX, 1, text.as_ptr(), none.as_ptr());
        assert!(waiting(|waiting| waiting.is_empty()));
    }
}
