//! Koona Pin Commercial License (LICENSE-COMMERCIAL.md, see NOTICE.md in `commercial`).
//!
//! The Rust side of the C interface of `ios/Sources/KoonaICloudBridge.swift`: typed commands, typed
//! events and the one callback that carries them. No business logic: which records to queue, what
//! a record holds and what to do with a fetched one, a conflict, an account or a zone event is the
//! driver's (README.md, "The interface for the driver").
//!
//! - A command is `koona_icloud_call(handle, command, argsJSON, callback, free) -> replyJSON`. It
//!   blocks until the engine has handled it and its events, so call it off the main thread (a
//!   blocking task).
//! - Events come through [`callback`], on whatever thread the engine runs, also while a command
//!   is running on another. The [`Handler`] of the engine answers each with a [`Reply`]. A handler
//!   must never call a command of its own engine: it answers through its reply instead.

use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine as _;
use serde::{Deserialize, Deserializer, Serialize, Serializer};
use serde_json::{json, Value};

/// Bytes that cross the interface as base64.
mod base64_bytes {
    use super::*;

    pub fn serialize<S: Serializer>(bytes: &[u8], serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(&B64.encode(bytes))
    }

    pub fn deserialize<'de, D: Deserializer<'de>>(deserializer: D) -> Result<Vec<u8>, D::Error> {
        let text = String::deserialize(deserializer)?;
        B64.decode(text).map_err(serde::de::Error::custom)
    }
}

mod base64_option {
    use super::*;

    pub fn serialize<S: Serializer>(bytes: &Option<Vec<u8>>, serializer: S) -> Result<S::Ok, S::Error> {
        match bytes {
            Some(bytes) => serializer.serialize_some(&B64.encode(bytes)),
            None => serializer.serialize_none(),
        }
    }

    pub fn deserialize<'de, D: Deserializer<'de>>(deserializer: D) -> Result<Option<Vec<u8>>, D::Error> {
        match Option::<String>::deserialize(deserializer)? {
            Some(text) => B64.decode(text).map(Some).map_err(serde::de::Error::custom),
            None => Ok(None),
        }
    }
}

/// One `Entity` record of a library's zone, as it is sent and fetched.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Record {
    /// The library's zone.
    pub zone: String,
    /// The record name: the record's uid.
    pub name: String,
    /// `k`: the kind (`Bookmark`, `Collection`, `Library`…).
    pub kind: String,
    /// `n`: the model version of the build that wrote it.
    pub version: i64,
    /// `s`: the record's whole state, as the driver encodes it.
    #[serde(with = "base64_bytes")]
    pub state: Vec<u8>,
    /// The record's system fields (`encodeSystemFields`) it was last saved or fetched with, which
    /// carry its change tag; none for a record the server has never seen from this device. Opaque:
    /// keep the bytes and hand them back with the record's next save.
    #[serde(with = "base64_option", default)]
    pub system: Option<Vec<u8>>,
}

/// A record the server saved, with its new system fields.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Saved {
    pub zone: String,
    pub name: String,
    #[serde(with = "base64_bytes")]
    pub system: Vec<u8>,
}

/// A record deleted on the server (CloudKit deletions; Koona Pin itself sends tombstones).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RecordId {
    pub zone: String,
    pub name: String,
}

/// Why a save failed, as CloudKit names it (`CKError.Code`). The codes the engine retries itself
/// (network, rate limit, busy, sign-in) come only in [`Event::Sent`]'s `waiting`, as `Other(name)`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FailureCode {
    /// The server's record moved on since the change tag the save was built on;
    /// [`Failure::server`] holds the server's record.
    ServerRecordChanged,
    /// The account's iCloud storage is full. The save is no longer pending.
    QuotaExceeded,
    /// The zone does not exist (never made, or deleted by the app on another device).
    ZoneNotFound,
    /// The user deleted the app's iCloud data in Settings: the zone must not be made again unasked.
    UserDeletedZone,
    /// The save carried system fields of a record the server no longer has: send it without them.
    UnknownItem,
    /// The record is over CloudKit's size limit.
    LimitExceeded,
    /// Any other code, by its name or `other:<number>`.
    Other(String),
}

impl From<String> for FailureCode {
    fn from(code: String) -> Self {
        match code.as_str() {
            "serverRecordChanged" => FailureCode::ServerRecordChanged,
            "quotaExceeded" => FailureCode::QuotaExceeded,
            "zoneNotFound" => FailureCode::ZoneNotFound,
            "userDeletedZone" => FailureCode::UserDeletedZone,
            "unknownItem" => FailureCode::UnknownItem,
            "limitExceeded" => FailureCode::LimitExceeded,
            _ => FailureCode::Other(code),
        }
    }
}

impl<'de> Deserialize<'de> for FailureCode {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        String::deserialize(deserializer).map(FailureCode::from)
    }
}

/// A save the server refused. In `failed` the record is no longer pending: the driver decides
/// whether it goes again (its [`Reply::Sent`]). In `waiting` it still is.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct Failure {
    pub zone: String,
    pub name: String,
    pub code: FailureCode,
    /// The server's record, for [`FailureCode::ServerRecordChanged`].
    #[serde(default)]
    pub server: Option<Record>,
}

/// `CKSyncEngine.Event.AccountChange`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum AccountChange {
    /// An account appeared; also the first event of an engine opened without state.
    SignIn,
    /// The account went: the engine dropped its pending changes and stays dormant.
    SignOut,
    /// Another account: the engine dropped its state; everything it knew was the other account's.
    SwitchAccounts,
    #[serde(other)]
    Unknown,
}

/// `CKSyncEngineZoneDeletionReason`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ZoneDeletionReason {
    /// Deleted by the app (on this or another device).
    Deleted,
    /// The user deleted the app's iCloud data in Settings.
    Purged,
    /// Advanced Data Protection keys were reset: the encrypted data is gone.
    EncryptedDataReset,
    #[serde(other)]
    Unknown,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct ZoneDeletion {
    pub zone: String,
    pub reason: ZoneDeletionReason,
}

/// A zone the server would not save or delete.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct ZoneFailure {
    pub zone: String,
    pub code: FailureCode,
}

/// What the engine reports.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(tag = "event", rename_all = "camelCase")]
pub enum Event {
    /// The engine's state (its `State.Serialization`, opaque): persist it in one transaction with
    /// what was fetched before it, and pass it to [`Options::state`] on the next open.
    State { state: String },
    Account { change: AccountChange },
    /// Zones made or deleted in the account since the last fetch: every zone, not only this
    /// engine's.
    Database { modified: Vec<String>, deleted: Vec<ZoneDeletion> },
    /// Records changed on the server, one page, in no order of kinds. With automatic sync records
    /// of other zones may come too.
    Fetched { modified: Vec<Record>, deleted: Vec<RecordId> },
    /// One batch sent: answer with [`Reply::Sent`]. `failed` saves are no longer pending.
    /// `waiting` saves failed with a code the engine retries itself (`RequestRateLimited`,
    /// `ZoneBusy`, a network failure…): they **stay pending**, so do not requeue them; show them as
    /// waiting, not done.
    Sent {
        saved: Vec<Saved>,
        failed: Vec<Failure>,
        #[serde(default)]
        waiting: Vec<Failure>,
    },
    /// Zones saved or deleted by [`Engine::create_zone`] and [`Engine::delete_zone`].
    #[serde(rename = "sentDatabase")]
    SentDatabase { saved: Vec<String>, deleted: Vec<String>, failed: Vec<ZoneFailure> },
    /// The record provider, while a batch is built: answer with [`Reply::Record`], the library's
    /// record under this name now.
    Record { zone: String, name: String },
    /// A zone's fetch ended with an error (`didFetchRecordZoneChanges`): `ZoneNotFound`,
    /// `UserDeletedZone`… The command itself still returns once the fetch is over.
    #[serde(rename = "fetchFailed")]
    FetchFailed { zone: String, code: FailureCode },
}

/// The answer to an event.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub enum Reply {
    /// For events that need no answer.
    #[default]
    Nothing,
    /// For [`Event::Record`]: the record to send, or none to drop the pending save for good (the
    /// library has nothing to send under this name). Any other answer to `Record`, a handler
    /// that panics, or no handler keeps the save pending and skips it until the send ends.
    Record(Option<Record>),
    /// For [`Event::Sent`]: names to save again (they go with the next send in manual mode), and
    /// whether to make the zone again first (after [`FailureCode::ZoneNotFound`]).
    Sent { requeue: Vec<String>, create_zone: bool },
}

impl Reply {
    fn to_json(&self) -> Value {
        match self {
            Reply::Nothing => Value::Null,
            Reply::Record(Some(record)) => serde_json::to_value(record).unwrap_or(Value::Null),
            Reply::Record(None) => json!({ "drop": true }),
            Reply::Sent { requeue, create_zone } => json!({ "requeue": requeue, "createZone": create_zone }),
        }
    }
}

/// `CKAccountStatus`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum AccountStatus {
    Available,
    NoAccount,
    /// Parental controls or device management.
    Restricted,
    CouldNotDetermine,
    TemporarilyUnavailable,
    #[serde(other)]
    Unknown,
}

/// Which engine answers.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EngineKind {
    /// The real CKSyncEngine over the user's private database. Only in a build signed with the
    /// iCloud entitlement: anything else is killed by CloudKit.
    CloudKit,
    /// CloudKit's contract in process, in this crate's tests only.
    #[cfg(feature = "fake")]
    Fake,
}

impl EngineKind {
    fn name(self) -> &'static str {
        match self {
            EngineKind::CloudKit => "cloudkit",
            #[cfg(feature = "fake")]
            EngineKind::Fake => "fake",
        }
    }
}

/// How to open an engine.
#[derive(Debug, Clone)]
pub struct Options {
    pub engine: EngineKind,
    /// The library's zone, `library-<uuidv7>`.
    pub zone: String,
    /// The last [`Event::State`], or none for a first start or after the state was dropped (the
    /// engine then fetches the zone from the start). A state that does not decode fails the open
    /// with `badState`: drop it, open with none and queue the unsent changes again.
    pub state: Option<String>,
    /// Sync only on [`Engine::send`] and [`Engine::fetch`]; otherwise the engine also schedules
    /// both itself (and on pushes). The fake is always manual.
    pub manual: bool,
}

/// A failure a command answered with.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct Error {
    /// CloudKit's code by name (`notAuthenticated`, `networkUnavailable`…), or the bridge's own:
    /// `noEngine`, `unavailable`, `invalidArguments`, `unknownCommand`, `badReply`, and `badState`
    /// from [`Engine::open`] for a saved state that does not decode.
    pub code: String,
    pub message: String,
}

impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: {}", self.code, self.message)
    }
}

impl std::error::Error for Error {}

/// What answers an engine's events.
pub type Handler = std::sync::Arc<dyn Fn(Event) -> Reply + Send + Sync>;

#[cfg(any(target_os = "macos", target_os = "ios"))]
pub use apple::*;

#[cfg(any(target_os = "macos", target_os = "ios"))]
mod apple {
    use super::*;
    use std::collections::BTreeMap;
    use std::ffi::{c_char, CStr, CString};
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::sync::{Arc, Mutex};

    type Callback = extern "C" fn(u64, *const c_char) -> *mut c_char;
    type FreeReply = extern "C" fn(*mut c_char);

    extern "C" {
        fn koona_icloud_call(handle: u64, command: *const c_char, args: *const c_char, callback: Callback, free: FreeReply) -> *mut c_char;
        fn koona_icloud_free(text: *mut c_char);
    }

    static NEXT: AtomicU64 = AtomicU64::new(1);
    static HANDLERS: Mutex<BTreeMap<u64, Handler>> = Mutex::new(BTreeMap::new());

    fn handlers() -> std::sync::MutexGuard<'static, BTreeMap<u64, Handler>> {
        HANDLERS.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    extern "C" fn free_reply(text: *mut c_char) {
        if !text.is_null() {
            // SAFETY: made by `CString::into_raw` in `callback`.
            unsafe { drop(CString::from_raw(text)) };
        }
    }

    /// The engine's events, on whatever thread it runs. The handlers' lock is held only to find
    /// the handler, never while it runs, so an event during a command cannot deadlock.
    extern "C" fn callback(handle: u64, json: *const c_char) -> *mut c_char {
        // SAFETY: Swift passes a NUL-terminated string that lives for this call.
        let text = unsafe { CStr::from_ptr(json) }.to_string_lossy().into_owned();
        let handler = handlers().get(&handle).cloned();
        let event = serde_json::from_str::<Event>(&text);
        if trace() {
            if let Ok(event) = &event {
                eprintln!("icloud event [{handle}] {}", summary(event));
            }
        }
        let reply = match (handler, event) {
            (Some(handler), Ok(event)) => {
                // A panic must not unwind into Swift: it ends as no answer.
                std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| handler(event))).unwrap_or_else(|_| {
                    eprintln!("Koona Pin: the iCloud event handler panicked");
                    Reply::Nothing
                })
            }
            (Some(_), Err(error)) => {
                eprintln!("Koona Pin: an iCloud event that does not read: {error}");
                Reply::Nothing
            }
            (None, _) => Reply::Nothing,
        };
        CString::new(reply.to_json().to_string()).unwrap_or_default().into_raw()
    }

    /// `KOONA_ICLOUD_TRACE` in the environment: every event and command of the transport goes to
    /// stderr as one line of kinds, counts and record names (ids, as the relay's log), never a
    /// record's contents.
    fn trace() -> bool {
        static ON: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
        *ON.get_or_init(|| std::env::var_os("KOONA_ICLOUD_TRACE").is_some())
    }

    fn summary(event: &Event) -> String {
        match event {
            Event::State { state } => format!("state ({} bytes)", state.len()),
            Event::Account { change } => format!("account {change:?}"),
            Event::Database { modified, deleted } => format!("database modified {modified:?} deleted {:?}", deleted.iter().map(|d| &d.zone).collect::<Vec<_>>()),
            Event::Fetched { modified, deleted } => format!(
                "fetched {} modified {:?}, {} deleted",
                modified.len(),
                modified.iter().map(|r| format!("{}/{} {} {}b", r.zone, r.name, r.kind, r.state.len())).collect::<Vec<_>>(),
                deleted.len()
            ),
            Event::Sent { saved, failed, waiting } => format!(
                "sent saved {:?} failed {:?} waiting {:?}",
                saved.iter().map(|s| &s.name).collect::<Vec<_>>(),
                failed.iter().map(|f| format!("{} {:?}", f.name, f.code)).collect::<Vec<_>>(),
                waiting.iter().map(|f| format!("{} {:?}", f.name, f.code)).collect::<Vec<_>>()
            ),
            Event::SentDatabase { saved, deleted, failed } => format!("sentDatabase saved {saved:?} deleted {deleted:?} failed {:?}", failed.iter().map(|f| format!("{} {:?}", f.zone, f.code)).collect::<Vec<_>>()),
            Event::Record { zone, name } => format!("record? {zone}/{name}"),
            Event::FetchFailed { zone, code } => format!("fetchFailed {zone} {code:?}"),
        }
    }

    /// One command; the error member of the reply, if any, as [`Error`].
    fn call(handle: u64, command: &str, args: Value) -> Result<Value, Error> {
        if trace() && command != "open" {
            eprintln!("icloud call  [{handle}] {command}");
        }
        let command = CString::new(command).expect("a command has no NUL");
        let args = CString::new(args.to_string())
            .map_err(|_| Error { code: "invalidArguments".into(), message: "the arguments contain a NUL".into() })?;
        // SAFETY: both strings outlive the call; the reply is Swift's `strdup`, freed by Swift.
        let text = unsafe {
            let reply = koona_icloud_call(handle, command.as_ptr(), args.as_ptr(), callback, free_reply);
            let text = CStr::from_ptr(reply).to_string_lossy().into_owned();
            koona_icloud_free(reply);
            text
        };
        let value: Value = serde_json::from_str(&text).map_err(|error| Error { code: "badReply".into(), message: error.to_string() })?;
        match value.get("error") {
            Some(error) => Err(serde_json::from_value(error.clone())
                .unwrap_or_else(|_| Error { code: "badReply".into(), message: error.to_string() })),
            None => Ok(value),
        }
    }

    fn field<T: serde::de::DeserializeOwned>(value: &Value, name: &str) -> Result<T, Error> {
        serde_json::from_value(value.get(name).cloned().unwrap_or(Value::Null))
            .map_err(|error| Error { code: "badReply".into(), message: format!("{name}: {error}") })
    }

    /// The iCloud container the engine uses: the one constant, in the Swift side.
    pub fn container() -> Result<String, Error> {
        field(&call(0, "container", json!({}))?, "container")
    }

    /// The zones in the account (one per library), the default zone left out.
    pub fn list_zones(engine: EngineKind) -> Result<Vec<String>, Error> {
        field(&call(0, "listZones", json!({ "engine": engine.name() }))?, "zones")
    }

    /// `CKContainer.accountStatus`.
    pub fn account_status(engine: EngineKind) -> Result<AccountStatus, Error> {
        field(&call(0, "accountStatus", json!({ "engine": engine.name() }))?, "status")
    }

    /// One CKSyncEngine over one library's zone. Closed when dropped.
    pub struct Engine {
        handle: u64,
    }

    impl Engine {
        /// Opens the engine. The handler is in place before the engine starts, so events of the
        /// start itself (an account change) reach it.
        pub fn open(options: Options, handler: impl Fn(Event) -> Reply + Send + Sync + 'static) -> Result<Engine, Error> {
            let handle = NEXT.fetch_add(1, Ordering::Relaxed);
            handlers().insert(handle, Arc::new(handler));
            let args = json!({
                "engine": options.engine.name(),
                "zone": options.zone,
                "state": options.state,
                "manual": options.manual,
            });
            match call(handle, "open", args) {
                Ok(_) => Ok(Engine { handle }),
                Err(error) => {
                    handlers().remove(&handle);
                    Err(error)
                }
            }
        }

        /// Pending saves of these records in the zone; their state is asked for (the record
        /// provider, [`Event::Record`]) only when a batch is built.
        pub fn queue(&self, names: &[String]) -> Result<(), Error> {
            call(self.handle, "queue", json!({ "names": names })).map(drop)
        }

        /// The record saves still pending in the zone, by name (for progress: queued minus pending).
        pub fn pending(&self) -> Result<Vec<String>, Error> {
            field(&call(self.handle, "pending", json!({}))?, "names")
        }

        /// The zone is made with the next send.
        pub fn create_zone(&self) -> Result<(), Error> {
            call(self.handle, "createZone", json!({})).map(drop)
        }

        /// The zone, and every record in it, is deleted with the next send.
        pub fn delete_zone(&self) -> Result<(), Error> {
            call(self.handle, "deleteZone", json!({})).map(drop)
        }

        /// `sendChanges` scoped to the zone: returns once every batch and its events are handled.
        pub fn send(&self) -> Result<(), Error> {
            call(self.handle, "send", json!({})).map(drop)
        }

        /// `fetchChanges` scoped to the zone: returns once every page and its events are handled.
        pub fn fetch(&self) -> Result<(), Error> {
            call(self.handle, "fetch", json!({})).map(drop)
        }
    }

    /// Closing cancels the engine's running work and waits for it, and no event reaches the handler
    /// after it: a save whose batch was being built stays pending in the engine's last state.
    /// It waits for a handler call already under way, so never drop an `Engine` while holding a lock
    /// its handler takes: that deadlocks.
    impl Drop for Engine {
        fn drop(&mut self) {
            let _ = call(self.handle, "close", json!({}));
            handlers().remove(&self.handle);
        }
    }

    /// The fake iCloud's controls (one per process), for this crate's tests and the driver's.
    #[cfg(feature = "fake")]
    pub mod fake {
        use super::*;

        fn control(command: &str, args: Value) -> Value {
            call(0, command, args).unwrap_or_else(|error| panic!("{command}: {error}"))
        }

        /// An empty iCloud with one signed-in user, no quota and no zones.
        pub fn reset() {
            control("fakeReset", json!({}));
        }

        /// The account status (`available`, `noAccount`, `restricted`…) and, optionally, who is
        /// signed in: another user is another database and a `switchAccounts`.
        pub fn set_account(status: &str, user: Option<&str>) {
            control("fakeAccount", json!({ "status": status, "user": user }));
        }

        /// While on, every save fails with `requestRateLimited` and stays pending (`Sent::waiting`).
        pub fn set_rate_limited(on: bool) {
            control("fakeRateLimit", json!({ "on": on }));
        }

        /// While on, a zone deletion fails with `networkFailure` and stays pending.
        pub fn set_zone_delete_fails(on: bool) {
            control("fakeZoneDeleteFails", json!({ "on": on }));
        }

        /// While on, every fetch returns at once and reports nothing, as a CKSyncEngine that syncs
        /// by itself does when opened again on its saved state.
        pub fn set_fetches_nothing(on: bool) {
            control("fakeFetchesNothing", json!({ "on": on }));
        }

        /// The bytes of record state the account may hold; none is no limit.
        pub fn set_quota(bytes: Option<usize>) {
            control("fakeQuota", json!({ "bytes": bytes }));
        }

        /// The zone deleted on the server, for this reason: `deleted`, `purged`, `encryptedDataReset`.
        pub fn delete_zone(zone: &str, reason: &str) {
            control("fakeDeleteZone", json!({ "zone": zone, "reason": reason }));
        }

        /// What the server holds under this name.
        pub fn record(zone: &str, name: &str) -> Option<Record> {
            serde_json::from_value(control("fakeRecord", json!({ "zone": zone, "name": name }))["record"].clone()).ok()
        }

        /// A record saved as another device saves it, whatever its tag; answers its system fields.
        pub fn put(record: &Record) -> Vec<u8> {
            let answer = control("fakePut", json!({ "record": record }));
            B64.decode(answer["system"].as_str().unwrap_or_default()).unwrap_or_default()
        }

        /// The server's counters: `saveRequests`, `savedRecords`, `conflicts`, `fetchRequests`,
        /// `fetchedRecords`, `records`, `storedBytes`.
        pub fn stats() -> Value {
            control("fakeStats", json!({}))
        }
    }
}
