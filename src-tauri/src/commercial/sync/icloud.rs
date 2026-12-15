//! Koona Pin Commercial License (LICENSE-COMMERCIAL.md, see NOTICE.md in `commercial`).
//!
//! iCloud sync at work in the app: the App Store builds only (`cfg(appstore)`, the feature
//! `store-appstore` on iOS and macOS), beside the relay's side in this folder. The driver
//! (`commercial/koona-icloud`, `driver.rs`) joins the sync engine to CloudKit; this is the app
//! around it: the library it syncs, when it syncs, who may, and what the interface is told.
//!
//! - **The library** is the app's one connection (`DbState`), locked for each call of the driver
//!   and released between them, as the relay's `DbLibrary` does. It is refused once another
//!   library is in its place: a restore makes the library another replica and clears what iCloud
//!   sync kept in it (`sync_library::forget`), so iCloud sync is off afterwards, and the driver
//!   opened on the library as it was must not write a word into the one that replaced it.
//! - **The gate** is checked on this device: `billing::icloud_allowed`, the plan as the app shows
//!   it or the App Store purchase alone. Nothing here makes a request to the licence server or
//!   to koona.app, to turn iCloud sync on or to keep it running; the transport talks to Apple.
//!   Without Supporter sync pauses: the engine is closed and nothing is deleted, here or in iCloud.
//! - **One sync mode a library**: iCloud sync is refused while the relay's is on, and the relay's
//!   while this is (`mod.rs`). Switching is turning one off and the other on: the library stays
//!   the replica it was with every clock, so the other transport carries it once and nothing
//!   comes twice.
//! - **The worker** (`app`, below) syncs at the start, when the app comes back to the screen, on
//!   a timer while it is on the screen, after local changes (the same watcher of this replica's
//!   counter as the relay's, `worker::Pending`, so no write path needs a hook), and when CloudKit
//!   pushes that another device changed the zone. The engine runs manual (the driver's
//!   `Config::manual`): it fetches and sends only when asked. A CKSyncEngine that syncs by
//!   itself, opened again on its saved state, was seen on the real container never to fetch, on
//!   its own or when asked, while reporting no error, so two devices each read "synced" and
//!   exchanged nothing. So a push starts no fetch by itself: on the iPhone the plugin takes the
//!   app delegate's remote-notification callback (`tauri_plugin_koona_icloud::push`), and the
//!   worker runs a whole sync for it, behind the screen too, and answers it.
//!
//! [`Core`] is all of it without Tauri, so the tests run whole libraries through the transport's
//! in-process stand-in (`icloud/tests.rs`, on a Mac).

use super::icloud_status::{IcloudLibrary, IcloudPause, IcloudPhase, IcloudRefusal, IcloudStatus, Refused};
use super::worker;
use crate::db::DbState;
use chrono::{DateTime, Utc};
use koona_sync::Applied;
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use tauri_plugin_koona_icloud::driver::{self, Config, Driver, Notice, Pause, Start};
use tauri_plugin_koona_icloud::push::Answer;
use tauri_plugin_koona_icloud::{zone, EngineKind};
use uuid::Uuid;

#[cfg(appstore)]
pub use app::*;

/// Beside the library, as the relay's `sync.json`: when this library last synced with its zone.
const FILE: &str = "icloud.json";

fn lock<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|e| e.into_inner())
}

/// What the core tells the app, from whatever thread the transport or a call runs on.
pub enum Signal {
    /// Changes of other devices are in this library: the interface reads them.
    Applied(Arc<DbState>, Applied),
    /// The status changed.
    Status,
}

/// What the core needs from the app around it.
pub struct Deps {
    /// The open library; none while it is opening or failed to.
    pub library: Box<dyn Fn() -> Option<Arc<DbState>> + Send + Sync>,
    /// The gate, read on this device (`billing::icloud_allowed`).
    pub allowed: Box<dyn Fn() -> bool + Send + Sync>,
    /// Sync through the relay is turned on for this library.
    pub relay_on: Box<dyn Fn() -> bool + Send + Sync>,
    pub engine: EngineKind,
    /// The app's folder, for [`FILE`].
    pub folder: PathBuf,
    pub signal: Box<dyn Fn(Signal) + Send + Sync>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
struct Stored {
    /// The zone `last_sync_at` is of: another zone, or none, has not synced yet.
    #[serde(default)]
    zone: Option<String>,
    #[serde(default)]
    last_sync_at: Option<DateTime<Utc>>,
}

/// The library as the driver gets it: the app's connection under its lock, and only while it is
/// the replica the driver was opened on.
struct AppLibrary {
    db: Arc<DbState>,
    replica: Uuid,
    /// Raised once another library was found in place of this one; nothing is handed out after.
    abandoned: Arc<AtomicBool>,
}

impl driver::Library for AppLibrary {
    fn with(&self, work: &mut dyn FnMut(&Connection)) {
        if self.abandoned.load(Ordering::SeqCst) {
            return;
        }
        // A restore holds this lock while it replaces the library, so nothing is read or written
        // across it; what is checked under the lock holds for the whole of `work`.
        let Ok(conn) = self.db.conn.lock() else { return };
        match koona_sync::replica(&conn) {
            Ok(Some(replica)) if replica == self.replica => work(&conn),
            _ => self.abandoned.store(true, Ordering::SeqCst),
        }
    }
}

/// A driver open on a library.
struct Run {
    driver: Driver,
    db: Arc<DbState>,
    replica: Uuid,
    abandoned: Arc<AtomicBool>,
}

/// What a pass of the worker found.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Outcome {
    /// iCloud sync is off for this library (or there is no library).
    Off,
    /// On, but not allowed to run now: no Supporter, or the relay's sync is on too. The engine is
    /// closed; nothing is deleted.
    Blocked,
    /// On and waiting for the person (the driver's pause).
    Paused,
    /// An exchange finished.
    Synced,
    /// An exchange failed; the status has the code, and it is tried again.
    Failed,
}

/// iCloud sync of the app's library, without Tauri. Every method may wait for the library or for
/// iCloud: call them from a blocking task, never from the main thread.
pub struct Core {
    deps: Deps,
    /// What the driver's notices need, apart from the core so the driver can hold it.
    hooks: Arc<Hooks>,
    run: Mutex<Option<Arc<Run>>>,
    stored: Mutex<Stored>,
    /// The code of the last call that failed outside the driver's own bookkeeping.
    failure: Mutex<Option<String>>,
}

struct Hooks {
    signal: Box<dyn Fn(Signal) + Send + Sync>,
    /// Calls of the app under way: what the transport reports meanwhile is theirs.
    busy: AtomicUsize,
    /// How often changes of other devices were applied since the start: a push's answer.
    received: AtomicU64,
}

/// A call of the app under way, counted while it lives.
struct Busy<'a>(&'a Hooks);

impl<'a> Busy<'a> {
    fn new(hooks: &'a Hooks) -> Busy<'a> {
        hooks.busy.fetch_add(1, Ordering::SeqCst);
        (hooks.signal)(Signal::Status);
        Busy(hooks)
    }
}

impl Drop for Busy<'_> {
    fn drop(&mut self) {
        self.0.busy.fetch_sub(1, Ordering::SeqCst);
        (self.0.signal)(Signal::Status);
    }
}

impl Core {
    pub fn new(mut deps: Deps) -> Core {
        let stored = fs::read_to_string(deps.folder.join(FILE)).ok().and_then(|text| serde_json::from_str(&text).ok()).unwrap_or_default();
        let signal = std::mem::replace(&mut deps.signal, Box::new(|_| {}));
        Core {
            deps,
            hooks: Arc::new(Hooks { signal, busy: AtomicUsize::new(0), received: AtomicU64::new(0) }),
            run: Mutex::new(None),
            stored: Mutex::new(stored),
            failure: Mutex::new(None),
        }
    }

    fn signal(&self, signal: Signal) {
        (self.hooks.signal)(signal);
    }

    /// The driver on the library that is open now. One opened on a library that was since
    /// replaced (a restore, a copy put in its place) is dropped, and the library there now is
    /// read anew: after a restore it has no zone, so iCloud sync is off. None without a library,
    /// or for a library that is no replica yet (sync of either kind was never on).
    fn current(&self) -> Option<Arc<Run>> {
        let db = (self.deps.library)()?;
        let replica = {
            let conn = db.conn.lock().ok()?;
            koona_sync::replica(&conn).ok().flatten()
        };
        let mut old = None;
        let run = {
            let mut slot = lock(&self.run);
            if let Some(run) = &*slot {
                if Arc::ptr_eq(&run.db, &db) && Some(run.replica) == replica && !run.abandoned.load(Ordering::SeqCst) {
                    return Some(run.clone());
                }
                old = slot.take();
            }
            let run = replica.and_then(|replica| self.open(db, replica));
            *slot = run.clone();
            run
        };
        // Outside the lock: closing the engine waits for its work.
        if old.is_some() {
            drop(old);
            self.signal(Signal::Status);
        }
        run
    }

    fn open(&self, db: Arc<DbState>, replica: Uuid) -> Option<Arc<Run>> {
        let abandoned = Arc::new(AtomicBool::new(false));
        let library = Arc::new(AppLibrary { db: db.clone(), replica, abandoned: abandoned.clone() });
        let hooks = self.hooks.clone();
        let applied_in = db.clone();
        let notify = move |notice: Notice| match notice {
            Notice::Applied(applied) => {
                hooks.received.fetch_add(1, Ordering::SeqCst);
                (hooks.signal)(Signal::Applied(applied_in.clone(), applied))
            }
            Notice::Status => (hooks.signal)(Signal::Status),
        };
        // Manual, always: see the module's comment. Nothing goes or comes but on the driver's calls.
        let config = Config { engine: self.deps.engine, manual: true, notify: Some(Arc::new(notify)) };
        match Driver::open(library, config) {
            Ok(driver) => Some(Arc::new(Run { driver, db, replica, abandoned })),
            Err(error) => {
                eprintln!("iCloud sync cannot read the library: {error}");
                None
            }
        }
    }

    /// The driver and where it stands, when iCloud sync is on for the library.
    fn on(&self) -> Option<(Arc<Run>, driver::Status)> {
        // Twice at most: a library replaced between the two reads is read anew.
        for _ in 0..2 {
            let run = self.current()?;
            match run.driver.status() {
                Ok(status) => return status.zone.is_some().then_some((run, status)),
                Err(_) if run.abandoned.load(Ordering::SeqCst) => continue,
                Err(_) => return None,
            }
        }
        None
    }

    /// Whether iCloud sync is turned on for the library (running, paused or blocked).
    pub fn is_on(&self) -> bool {
        self.on().is_some()
    }

    /// On and free to run: what the worker's watcher of local changes asks before it looks.
    pub fn active(&self) -> bool {
        self.on().is_some_and(|(_, status)| status.pause.is_none()) && (self.deps.allowed)() && !(self.deps.relay_on)()
    }

    /// This replica's counter, without waiting for the library (`worker::own_counter`).
    pub fn counter(&self) -> Option<i64> {
        let db = (self.deps.library)()?;
        let conn = db.conn.try_lock().ok()?;
        worker::own_counter(&conn).ok().flatten()
    }

    pub fn status(&self) -> IcloudStatus {
        let allowed = (self.deps.allowed)();
        let relay_on = (self.deps.relay_on)();
        let Some((_, status)) = self.on() else {
            return IcloudStatus::off(allowed, relay_on);
        };
        let pause = match status.pause {
            Some(pause) => Some(pause_code(pause)),
            None if relay_on => Some(IcloudPause::RelaySyncOn),
            None if !allowed => Some(IcloudPause::NotSupporter),
            None => None,
        };
        let phase = if pause.is_some() {
            IcloudPhase::Paused
        } else if self.hooks.busy.load(Ordering::SeqCst) > 0 {
            IcloudPhase::Syncing
        } else {
            IcloudPhase::Idle
        };
        let last_sync_at = {
            let stored = lock(&self.stored);
            stored.last_sync_at.filter(|_| stored.zone == status.zone)
        };
        IcloudStatus {
            phase,
            enabled: true,
            allowed,
            relay_on,
            zone: status.zone,
            pause,
            last_sync_at,
            unsent: status.unsent as u32,
            waiting: status.waiting as u32,
            inbox: status.inbox as u32,
            kept: status.kept as u32,
            quota_full: status.quota_full,
            too_large: status.too_large,
            move_needs_update: status.move_needs_update,
            moving_to: status.moving_to,
            last_error: status.last_error.or_else(|| lock(&self.failure).clone()),
            notices: Vec::new(),
        }
        .with_notices()
    }

    /// Who may turn iCloud sync on, or sync: Supporter on this device, and no relay sync on the
    /// library.
    fn need(&self) -> Result<(), Refused> {
        if !(self.deps.allowed)() {
            return Err(Refused::because(IcloudRefusal::NotSupporter));
        }
        if (self.deps.relay_on)() {
            return Err(Refused::because(IcloudRefusal::RelaySyncOn));
        }
        Ok(())
    }

    /// The libraries of the iCloud account, the oldest first: what [`Core::turn_on`] may join.
    /// One request to iCloud.
    pub fn libraries(&self) -> Result<Vec<IcloudLibrary>, Refused> {
        if !(self.deps.allowed)() {
            return Err(Refused::because(IcloudRefusal::NotSupporter));
        }
        let zones = tauri_plugin_koona_icloud::list_zones(self.deps.engine).map_err(|error| refusal(driver::Error::Cloud(error)))?;
        let current = self.on().and_then(|(_, status)| status.zone);
        Ok(zone::libraries(&zones)
            .into_iter()
            .map(|zone| IcloudLibrary { created_at: created_at(&zone), current: current.as_deref() == Some(zone.as_str()), zone })
            .collect())
    }

    /// Turns iCloud sync on: in a new zone, or joined with `zone`, a library of the account. Also
    /// the answer to a pause that asked the person (another account, a deleted copy). The first
    /// exchange follows; if it fails, sync is on all the same and the status says what failed.
    pub fn turn_on(&self, zone: Option<String>) -> Result<IcloudStatus, Refused> {
        self.need()?;
        let db = (self.deps.library)().ok_or(Refused::because(IcloudRefusal::LibraryOpening))?;
        {
            // A replica of the engine, as for the relay: one made by either mode stays the one
            // it is, with its clocks, so a switch of modes uploads or fetches the library once.
            let conn = db.conn.lock().map_err(|_| Refused::failed("library"))?;
            worker::prepare_library(&conn).map_err(|error| {
                eprintln!("iCloud sync cannot use the library: {error}");
                Refused::failed(if matches!(error, koona_sync::Error::Sql(_)) { "database" } else { "engine" })
            })?;
        }
        let run = self.current().ok_or_else(|| Refused::failed("library"))?;
        let before = run.driver.status().map_err(refusal)?;
        if before.zone.is_some() && before.pause.is_none() {
            return Err(Refused::because(IcloudRefusal::AlreadyOn));
        }
        let how = zone.map_or(Start::New, Start::Join);
        {
            let _busy = Busy::new(&self.hooks);
            run.driver.start(how).map_err(refusal)?;
        }
        *lock(&self.failure) = None;
        self.keep(|stored| *stored = Stored::default());
        self.sync();
        Ok(self.status())
    }

    /// Turns iCloud sync off; the library stays on the device as it is, and a replica, so the
    /// relay (or iCloud again) goes on from the same clocks. With `delete_copy` the iCloud copy is
    /// deleted first, and when that does not go through sync stays on, for another try. Needs no
    /// Supporter: what is in the person's iCloud is theirs to leave or delete.
    pub fn turn_off(&self, delete_copy: bool) -> Result<IcloudStatus, Refused> {
        let Some((run, _)) = self.on() else {
            return Ok(self.status());
        };
        {
            let _busy = Busy::new(&self.hooks);
            run.driver.turn_off(delete_copy).map_err(refusal)?;
        }
        *lock(&self.failure) = None;
        self.keep(|stored| *stored = Stored::default());
        Ok(self.status())
    }

    /// «Sync now»: one whole exchange. A pause or a failure is in the status it answers.
    pub fn sync_now(&self) -> Result<IcloudStatus, Refused> {
        self.need()?;
        if self.sync() == Outcome::Off {
            return Err(Refused::because(IcloudRefusal::Off));
        }
        Ok(self.status())
    }

    /// One whole exchange, if iCloud sync is on and may run.
    pub fn sync(&self) -> Outcome {
        self.exchange(|driver| driver.sync().map(|_| ()))
    }

    /// [`Core::sync`], and what a CloudKit push that asked for it is answered.
    pub fn sync_answered(&self) -> (Outcome, Answer) {
        let before = self.hooks.received.load(Ordering::SeqCst);
        let outcome = self.sync();
        (outcome, push_answer(outcome, self.hooks.received.load(Ordering::SeqCst) != before))
    }

    /// The app's library is open: until it is, a push waits for the sync that follows.
    pub fn library_open(&self) -> bool {
        (self.deps.library)().is_some()
    }

    /// Local changes go out; what they met in iCloud (a conflict joined) is followed by a whole
    /// exchange. A fetch comes first: only a fetch says that the zone asks for a newer build,
    /// and into such a zone nothing may go. It is one small request when nothing changed, and
    /// the watcher that calls this waits for a pause in the writes, so it is not one a write.
    pub fn send(&self) -> Outcome {
        let mut again = false;
        let outcome = self.exchange(|driver| {
            driver.fetch()?;
            if driver.status()?.moving_to.is_some() {
                // The fetch says the library moves: a whole exchange takes it there, and
                // nothing more goes into the zone it leaves.
                return driver.sync().map(|_| ());
            }
            driver.send().map(|more| again = more)
        });
        if outcome == Outcome::Synced && again {
            return self.sync();
        }
        outcome
    }

    fn exchange(&self, call: impl FnOnce(&Driver) -> driver::Result<()>) -> Outcome {
        let Some((run, _)) = self.on() else {
            return Outcome::Off;
        };
        if !(self.deps.allowed)() || (self.deps.relay_on)() {
            // Paused, not turned off: the engine closes and everything stays, here and in iCloud,
            // for the day Supporter is back (or the relay's sync is turned off).
            run.driver.stop();
            return Outcome::Blocked;
        }
        let result = {
            let _busy = Busy::new(&self.hooks);
            call(&run.driver)
        };
        let outcome = match result {
            Ok(()) => {
                *lock(&self.failure) = None;
                match run.driver.status() {
                    Ok(status) if status.pause.is_some() => Outcome::Paused,
                    Ok(status) if status.last_error.is_some() => Outcome::Failed,
                    Ok(status) => {
                        self.keep(|stored| *stored = Stored { zone: status.zone.clone(), last_sync_at: Some(Utc::now()) });
                        Outcome::Synced
                    }
                    Err(_) => Outcome::Failed,
                }
            }
            Err(driver::Error::Paused(_)) => Outcome::Paused,
            Err(driver::Error::Off) => Outcome::Off,
            // The library was replaced under the driver: the next look opens the one there now.
            Err(_) if run.abandoned.load(Ordering::SeqCst) => Outcome::Off,
            Err(error) => {
                *lock(&self.failure) = Some(failure_code(&error));
                Outcome::Failed
            }
        };
        self.signal(Signal::Status);
        outcome
    }

    /// Looks at the library and the gate without syncing: after the library or the plan changed.
    /// Answers [`Core::active`]; a sync that may not run has its engine closed.
    pub fn check(&self) -> bool {
        let Some((run, status)) = self.on() else {
            self.signal(Signal::Status);
            return false;
        };
        let free = (self.deps.allowed)() && !(self.deps.relay_on)();
        if !free {
            run.driver.stop();
        }
        self.signal(Signal::Status);
        free && status.pause.is_none()
    }

    /// The app quits: the engine closes and everything is kept for the next start.
    pub fn stop(&self) {
        let run = lock(&self.run).take();
        if let Some(run) = run {
            run.driver.stop();
        }
    }

    /// Changes and writes [`FILE`], through a temporary file.
    fn keep(&self, change: impl FnOnce(&mut Stored)) {
        let mut stored = lock(&self.stored);
        let mut next = stored.clone();
        change(&mut next);
        if next == *stored {
            return;
        }
        let path = self.deps.folder.join(FILE);
        let written = serde_json::to_string_pretty(&next).map_err(|e| e.to_string()).and_then(|text| {
            let temporary = path.with_extension("json.tmp");
            fs::create_dir_all(&self.deps.folder).and_then(|()| fs::write(&temporary, text)).and_then(|()| fs::rename(&temporary, &path)).map_err(|e| e.to_string())
        });
        if let Err(error) = written {
            eprintln!("iCloud sync cannot keep when it last synced: {error}");
        }
        *stored = next;
    }
}

/// A push's answer to iOS (`UIBackgroundFetchResult`), which weighs it in the background time it
/// gives the app: new data only when changes of another device arrived; nothing to sync (off, paused,
/// not allowed) is no data, not a failure.
fn push_answer(outcome: Outcome, arrived: bool) -> Answer {
    match outcome {
        Outcome::Synced if arrived => Answer::NewData,
        Outcome::Failed => Answer::Failed,
        Outcome::Synced | Outcome::Off | Outcome::Blocked | Outcome::Paused => Answer::NoData,
    }
}

fn pause_code(pause: Pause) -> IcloudPause {
    match pause {
        Pause::SignedOut => IcloudPause::SignedOut,
        Pause::AccountSwitched => IcloudPause::AccountSwitched,
        Pause::ZoneDeleted => IcloudPause::ZoneDeleted,
        Pause::ZonePurged => IcloudPause::ZonePurged,
        Pause::UpdateNeeded => IcloudPause::UpdateNeeded,
    }
}

/// When the zone was made: its name is `library-<UUIDv7>`, whose first 48 bits are the time.
fn created_at(zone: &str) -> Option<DateTime<Utc>> {
    let (seconds, nanos) = zone::id_of(zone)?.get_timestamp()?.to_unix();
    DateTime::from_timestamp(i64::try_from(seconds).ok()?, nanos)
}

/// The code of a failed call, as `IcloudStatus.last_error` carries it.
fn failure_code(error: &driver::Error) -> String {
    match error {
        driver::Error::Cloud(error) => error.code.clone(),
        driver::Error::Sql(_) => "database".into(),
        driver::Error::Engine(_) => "engine".into(),
        driver::Error::Library(_) => "library".into(),
        driver::Error::Off => "off".into(),
        driver::Error::Paused(_) => "paused".into(),
        driver::Error::NoSuchZone(_) => "noSuchZone".into(),
    }
}

/// A failed call as a command's refusal: codes only, the interface has the words.
fn refusal(error: driver::Error) -> Refused {
    match error {
        driver::Error::Off => Refused::because(IcloudRefusal::Off),
        driver::Error::Paused(_) => Refused::because(IcloudRefusal::Paused),
        driver::Error::NoSuchZone(_) => Refused::because(IcloudRefusal::NoSuchLibrary),
        other => {
            eprintln!("iCloud sync: {other}");
            Refused::failed(failure_code(&other))
        }
    }
}

/// The app around the core: its state, the worker and the commands.
#[cfg(appstore)]
mod app {
    use super::super::icloud_status::{IcloudAnswer, IcloudLibraries, EVENT};
    use super::*;
    use crate::billing;
    use crate::error::CommandError;
    use std::time::{Duration, Instant};
    use tauri::{AppHandle, Emitter, Listener, Manager};
    use tauri_plugin_koona_icloud::push::{self, Push};
    use tokio::sync::mpsc;

    /// How often the watcher looks at this replica's counter, as the relay's.
    const WATCH_EVERY: Duration = Duration::from_secs(1);
    /// A whole exchange this often while the app is on the screen: with the engine manual, this is
    /// how what another device sent arrives while both are open. A fetch that brings nothing is one
    /// small request.
    const SYNC_EVERY: Duration = Duration::from_secs(2 * 60);
    /// After an exchange that failed (offline, a rate limit iCloud did not retry by itself).
    const RETRY: Duration = Duration::from_secs(60);
    /// Quitting waits this long for the engine to close; its state is saved as it goes, so a
    /// close cut short costs a fetch from an older token and nothing else.
    const STOP_WAIT: Duration = Duration::from_secs(2);

    pub struct IcloudState {
        core: Arc<Core>,
        wake: tokio::sync::Notify,
        /// A command just ran a whole exchange itself: the worker's next look starts none.
        synced: AtomicBool,
    }

    impl IcloudState {
        /// After a command: the worker looks at where sync stands now.
        fn settled(&self) {
            self.synced.store(true, Ordering::SeqCst);
            self.wake.notify_one();
        }
    }

    /// Called in `setup` after the relay's `sync::start`: the worker waits for the library and
    /// the gate, woken by their events and the person's commands.
    pub fn start(app: &AppHandle) {
        let (signals, received) = mpsc::unbounded_channel();
        let folder = app.state::<Arc<crate::library_state::Library>>().paths.folder();
        let (library, allowed, relay) = (app.clone(), app.clone(), app.clone());
        let core = Core::new(Deps {
            library: Box::new(move || library.try_state::<Arc<DbState>>().map(|db| db.inner().clone())),
            allowed: Box::new(move || billing::icloud_allowed(&allowed)),
            relay_on: Box::new(move || super::super::relay_enabled(&relay)),
            engine: EngineKind::CloudKit,
            folder,
            signal: Box::new(move |signal| {
                let _ = signals.send(signal);
            }),
        });
        app.manage(IcloudState { core: Arc::new(core), wake: tokio::sync::Notify::new(), synced: AtomicBool::new(false) });
        // The plan and the library. Not the relay's status, which is sent many times a second while
        // it syncs: the relay's sync cannot be turned on beside this one, and the status reads
        // `relay_on` when it is asked.
        for event in [billing::EVENT, "library-status", "library-invalidated"] {
            let handle = app.clone();
            app.listen_any(event, move |_| {
                if let Some(state) = handle.try_state::<IcloudState>() {
                    state.wake.notify_one();
                }
            });
        }
        // CloudKit's pushes (an iPhone's only: the plugin takes them from the app delegate). The
        // listener runs on the main thread, so it only queues.
        let (pushed, pushes) = mpsc::unbounded_channel();
        push::listen(move |push| {
            let _ = pushed.send(push);
        });
        tauri::async_runtime::spawn(work(app.clone(), received, pushes));
    }

    /// Whether iCloud sync is on for the library: what the relay's `enable_sync` asks first.
    /// Waits for the library: call it from a blocking task.
    pub fn is_on(app: &AppHandle) -> bool {
        app.try_state::<IcloudState>().is_some_and(|state| state.core.is_on())
    }

    /// The app quits: the engine closes, within [`STOP_WAIT`].
    pub fn stop(app: &AppHandle) {
        let Some(state) = app.try_state::<IcloudState>() else { return };
        let core = state.core.clone();
        let (done, wait) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            core.stop();
            let _ = done.send(());
        });
        let _ = wait.recv_timeout(STOP_WAIT);
    }

    async fn blocking<T: Send + 'static>(app: &AppHandle, call: impl FnOnce(&Core) -> T + Send + 'static) -> Result<T, CommandError> {
        let core = app.state::<IcloudState>().core.clone();
        tauri::async_runtime::spawn_blocking(move || call(&core)).await.map_err(CommandError::internal)
    }

    async fn emit(app: &AppHandle) {
        if let Ok(status) = blocking(app, Core::status).await {
            let _ = app.emit(EVENT, status);
        }
    }

    /// Answers the pushes that wait, but not while the library is still opening: a push that
    /// started the app behind the screen is answered after the sync the opening library brings, as
    /// iOS may suspend the app once a push is answered.
    fn answer_pushes(app: &AppHandle, asked: &mut Vec<Push>, answer: Answer) {
        if asked.is_empty() || !app.state::<IcloudState>().core.library_open() {
            return;
        }
        eprintln!("iCloud sync: {} push(es) answered {answer:?}", asked.len());
        for push in asked.drain(..) {
            push.answer(answer);
        }
    }

    /// The worker: see the module's comment. One loop, so its exchanges never overlap; the
    /// commands run theirs beside it and the driver takes them in turn.
    async fn work(app: AppHandle, mut signals: mpsc::UnboundedReceiver<Signal>, mut pushes: mpsc::UnboundedReceiver<Push>) {
        let state = app.state::<IcloudState>();
        let mut resumed = crate::lifecycle::foreground(&app);
        let mut screen = crate::lifecycle::foreground(&app);
        let mut pending = worker::Pending::new(None);
        // At the start, on the screen or behind it (a phone may start the app behind it).
        let mut sync_at = Some(Instant::now());
        // A start on the screen is that sync, not a coming back to it.
        if resumed.is_on_screen() {
            resumed.next_resume().await;
        }
        let mut active = false;
        let mut emit_due = false;
        // CloudKit's pushes that wait for a whole sync to start and end.
        let mut asked: Vec<Push> = Vec::new();
        loop {
            if sync_at.is_some_and(|at| at <= Instant::now()) {
                // This exchange starts after every push that came so far, so it answers them all;
                // one that comes while it runs asks for another.
                while let Ok(push) = pushes.try_recv() {
                    asked.push(push);
                }
                // Read before the exchange: a write made while it runs is seen as new after it.
                let counter = blocking(&app, Core::counter).await.ok().flatten();
                let (outcome, answer) = blocking(&app, Core::sync_answered).await.unwrap_or((Outcome::Failed, Answer::Failed));
                answer_pushes(&app, &mut asked, answer);
                active = matches!(outcome, Outcome::Synced | Outcome::Failed);
                sync_at = match outcome {
                    Outcome::Failed => Some(Instant::now() + RETRY),
                    Outcome::Synced => Some(Instant::now() + SYNC_EVERY),
                    // A pause may end by itself (the same account signed in again, an update
                    // that reaches the library's new place): looked at again, as rarely.
                    Outcome::Paused => Some(Instant::now() + SYNC_EVERY),
                    // Off or blocked: a wake (the library, the plan, a command) starts it again.
                    Outcome::Off | Outcome::Blocked => None,
                };
                // What was written before this exchange went with it.
                pending = worker::Pending::new(counter);
                emit_due = true;
            }
            if std::mem::take(&mut emit_due) {
                emit(&app).await;
            }
            let on_screen = screen.is_on_screen();
            let timer = sync_at.filter(|_| on_screen);
            tokio::select! {
                signal = signals.recv() => match signal {
                    Some(Signal::Applied(db, applied)) => worker::after_applied(&app, &db, &applied).await,
                    Some(Signal::Status) => emit_due = true,
                    None => return,
                },
                _ = state.wake.notified() => {
                    let was = active;
                    active = blocking(&app, Core::check).await.unwrap_or(false);
                    if state.synced.swap(false, Ordering::SeqCst) {
                        // A command's own exchange just ran: the timer goes on from it.
                        sync_at = active.then(|| Instant::now() + SYNC_EVERY);
                    } else if active && !was {
                        // Free to run again: Supporter back, the relay's sync off, the library open.
                        sync_at = Some(Instant::now());
                    }
                    if !active {
                        // The library opened with iCloud sync off, paused or not allowed: no sync
                        // follows for the pushes that waited for it.
                        answer_pushes(&app, &mut asked, Answer::NoData);
                    }
                }
                // Another device changed the zone: a whole sync now, on the screen or behind it.
                Some(push) = pushes.recv() => {
                    asked.push(push);
                    sync_at = Some(Instant::now());
                }
                _ = tokio::time::sleep(WATCH_EVERY), if on_screen && active => {
                    let counter = blocking(&app, Core::counter).await.ok().flatten();
                    if pending.look(counter, Instant::now()) {
                        let outcome = blocking(&app, Core::send).await.unwrap_or(Outcome::Failed);
                        active = matches!(outcome, Outcome::Synced | Outcome::Failed);
                        if outcome == Outcome::Failed {
                            let retry = Instant::now() + RETRY;
                            sync_at = Some(sync_at.map_or(retry, |at| at.min(retry)));
                        }
                        emit_due = true;
                    }
                }
                _ = async { tokio::time::sleep_until(timer.unwrap_or_else(Instant::now).into()).await }, if timer.is_some() => {}
                // Back on the screen: what the other devices did meanwhile.
                _ = resumed.next_resume() => sync_at = Some(Instant::now()),
                // Behind the screen the timer and the watcher wait; this ends the wait either way.
                _ = async {
                    if on_screen {
                        screen.suspended().await
                    } else {
                        screen.wait().await
                    }
                } => {}
            }
        }
    }

    // ── Commands ─────────────────────────────────────────────────────────────

    #[tauri::command]
    pub async fn get_icloud_status(app: AppHandle) -> Result<IcloudStatus, CommandError> {
        blocking(&app, Core::status).await
    }

    /// The libraries in the person's iCloud account that this one can join, the oldest first.
    #[tauri::command]
    pub async fn get_icloud_libraries(app: AppHandle) -> Result<IcloudLibraries, CommandError> {
        Ok(match blocking(&app, Core::libraries).await? {
            Ok(libraries) => IcloudLibraries { libraries, refused: None, code: None },
            Err(refused) => IcloudLibraries { libraries: Vec::new(), refused: Some(refused.why), code: refused.code },
        })
    }

    /// A command's answer: the status as it stands now, said to the page as well, and the
    /// refusal if there was one.
    async fn answer(app: &AppHandle, call: impl FnOnce(&Core) -> Result<IcloudStatus, Refused> + Send + 'static) -> Result<IcloudAnswer, CommandError> {
        let answer = blocking(app, move |core| match call(core) {
            Ok(status) => IcloudAnswer { status, refused: None, code: None },
            Err(refused) => IcloudAnswer { status: core.status(), refused: Some(refused.why), code: refused.code },
        })
        .await?;
        app.state::<IcloudState>().settled();
        let _ = app.emit(EVENT, answer.status.clone());
        Ok(answer)
    }

    /// «Turn on iCloud sync»: a new library in iCloud (`zone` none), or joined with one of
    /// `get_icloud_libraries`. Refused with `relay_sync_on` while the relay's sync is on.
    #[tauri::command]
    pub async fn enable_icloud_sync(app: AppHandle, zone: Option<String>) -> Result<IcloudAnswer, CommandError> {
        answer(&app, move |core| core.turn_on(zone)).await
    }

    /// «Turn off iCloud sync», keeping the iCloud copy or deleting it first.
    #[tauri::command]
    pub async fn disable_icloud_sync(app: AppHandle, delete_copy: bool) -> Result<IcloudAnswer, CommandError> {
        answer(&app, move |core| core.turn_off(delete_copy)).await
    }

    #[tauri::command]
    pub async fn icloud_sync_now(app: AppHandle) -> Result<IcloudAnswer, CommandError> {
        answer(&app, Core::sync_now).await
    }
}

#[cfg(test)]
mod tests;
