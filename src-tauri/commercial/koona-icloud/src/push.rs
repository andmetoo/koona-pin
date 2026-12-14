//! Koona Pin Commercial License (LICENSE-COMMERCIAL.md, see NOTICE.md in `commercial`).
//!
//! CloudKit's silent pushes on the iPhone. The app runs the engine manual, so a push starts nothing
//! by itself. The Swift side (`ios/Sources/KoonaICloudPush.swift`) takes the app delegate's
//! `application(_:didReceiveRemoteNotification:fetchCompletionHandler:)`, keeps the completion
//! handler, and hands each CloudKit push here as a [`Push`]; the app's worker runs a whole sync and
//! answers it. The Swift side answers by itself after 25 seconds (iOS allows 30), so a push the
//! worker never reaches costs nothing but that answer.
//!
//! A push can come before the app listens: one that starts the app behind the screen is delivered
//! while the app is still starting. Those wait here and go to the listener once it is set.

use std::sync::{Arc, Mutex, MutexGuard};

/// What a push is answered, as `UIBackgroundFetchResult`'s raw values.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
pub enum Answer {
    /// Changes of another device arrived.
    NewData = 0,
    NoData = 1,
    Failed = 2,
}

/// One CloudKit push, answered once: by [`Push::answer`], or as [`Answer::Failed`] when dropped
/// unanswered.
#[derive(Debug)]
pub struct Push {
    id: u64,
    answered: bool,
}

impl Push {
    pub fn answer(mut self, answer: Answer) {
        self.answered = true;
        finish(self.id, answer);
    }
}

impl Drop for Push {
    fn drop(&mut self) {
        if !self.answered {
            finish(self.id, Answer::Failed);
        }
    }
}

type Listener = Arc<dyn Fn(Push) + Send + Sync>;

struct Hub {
    listener: Option<Listener>,
    /// Pushes that came before the listener.
    early: Vec<Push>,
}

static HUB: Mutex<Hub> = Mutex::new(Hub { listener: None, early: Vec::new() });

fn hub() -> MutexGuard<'static, Hub> {
    HUB.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// The app's receiver of pushes, called on the thread the push arrives on (the main thread on an
/// iPhone): it must not wait. The pushes that came before it are handed to it at once.
pub fn listen(listener: impl Fn(Push) + Send + Sync + 'static) {
    let listener: Listener = Arc::new(listener);
    let early = {
        let mut hub = hub();
        hub.listener = Some(listener.clone());
        std::mem::take(&mut hub.early)
    };
    for push in early {
        listener(push);
    }
}

/// A CloudKit push arrived. Only an iPhone receives them (and this module's tests make them).
#[cfg_attr(not(any(target_os = "ios", test)), allow(dead_code))]
fn arrived(id: u64) {
    let push = Push { id, answered: false };
    let listener = {
        let mut hub = hub();
        match &hub.listener {
            Some(listener) => listener.clone(),
            None => {
                hub.early.push(push);
                return;
            }
        }
    };
    listener(push);
}

#[cfg(target_os = "ios")]
mod ios {
    extern "C" {
        fn koona_icloud_listen_pushes(pushed: extern "C" fn(u64)) -> bool;
        pub(super) fn koona_icloud_push_done(id: u64, result: u8);
    }

    extern "C" fn pushed(id: u64) {
        // Never a panic across the C interface: a push lost here is answered by Swift's limit.
        let _ = std::panic::catch_unwind(|| super::arrived(id));
    }

    /// Takes the app delegate's remote-notification callback; from the plugin's setup, before the
    /// app delegate is made (see the Swift side).
    pub fn install() {
        // SAFETY: `pushed` is a plain function that lives as long as the process.
        if !unsafe { koona_icloud_listen_pushes(pushed) } {
            eprintln!("iCloud sync: CloudKit pushes cannot be received, so they start no sync");
        }
    }
}

#[cfg(target_os = "ios")]
pub(crate) use ios::install;

#[cfg(target_os = "ios")]
fn finish(id: u64, answer: Answer) {
    // SAFETY: a plain call with two numbers; Swift moves it to the main thread.
    unsafe { ios::koona_icloud_push_done(id, answer as u8) }
}

#[cfg(all(not(target_os = "ios"), test))]
fn finish(id: u64, answer: Answer) {
    tests::ANSWERED.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).push((id, answer));
}

/// No pushes without an iPhone.
#[cfg(all(not(target_os = "ios"), not(test)))]
fn finish(_id: u64, _answer: Answer) {}

#[cfg(all(test, not(target_os = "ios")))]
mod tests {
    use super::*;
    use std::sync::mpsc;

    pub(super) static ANSWERED: Mutex<Vec<(u64, Answer)>> = Mutex::new(Vec::new());

    fn answered() -> Vec<(u64, Answer)> {
        std::mem::take(&mut *ANSWERED.lock().unwrap())
    }

    /// One test, as the hub is the process's: a push before the listener waits for it, one after
    /// goes straight to it, and each is answered exactly once, also when dropped unanswered.
    #[test]
    fn pushes_reach_the_listener_and_are_answered_once() {
        arrived(1);
        arrived(2);
        assert!(answered().is_empty(), "waiting for the listener, not answered");

        let (sender, received) = mpsc::channel();
        listen(move |push| sender.send(push).unwrap());
        let early: Vec<Push> = received.try_iter().collect();
        assert_eq!(early.iter().map(|push| push.id).collect::<Vec<_>>(), [1, 2], "the early pushes, in order");

        arrived(3);
        let late = received.try_recv().expect("straight to the listener");
        assert_eq!(late.id, 3);

        let mut early = early.into_iter();
        early.next().unwrap().answer(Answer::NewData);
        early.next().unwrap().answer(Answer::NoData);
        drop(late);
        assert_eq!(answered(), [(1, Answer::NewData), (2, Answer::NoData), (3, Answer::Failed)]);
    }
}
