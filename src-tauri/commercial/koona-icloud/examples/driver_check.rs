//! Koona Pin Commercial License (LICENSE-COMMERCIAL.md, see NOTICE.md in `commercial`).
//!
//! The driver against the real container, in its Development environment, run by hand inside a
//! signed app bundle (`scripts/cloudkit-check.sh driver`): two libraries, one after the other as
//! two devices that are never open at once, the way a person meets iCloud sync. The first makes
//! the library's zone and uploads; the second joins it; each then adds a bookmark the other must
//! get, in a zone made for the run and deleted at its end. The engine runs manual, as the app runs
//! it. `--automatic` runs it as CKSyncEngine's own scheduling would (`Config::manual` false) and
//! only reports what it sees: there a device opened again on its saved state fetches nothing, and
//! the driver says so (`fetchNotRun`). `--mixed` saves the state automatic and opens it manual.
//!
//! Lines start with `pass`, `FAIL` or `seen`; the last line is `result: ok` or `result: failed`.

#[cfg(target_os = "macos")]
#[path = "../../koona-sync/tests/integration/common.rs"]
#[allow(dead_code)]
mod common;

#[cfg(target_os = "macos")]
fn main() {
    real::run();
}

#[cfg(not(target_os = "macos"))]
fn main() {
    eprintln!("macOS only");
}

#[cfg(target_os = "macos")]
mod real {
    use super::common::*;
    use rusqlite::Connection;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::{Arc, Mutex};
    use tauri_plugin_koona_icloud::driver::{Config, Driver, Notice, Start, Status};
    use tauri_plugin_koona_icloud::EngineKind;
    use uuid::Uuid;

    static FAILED: AtomicBool = AtomicBool::new(false);

    /// Whether a failed check fails the run, or is only reported (`--automatic`).
    static STRICT: AtomicBool = AtomicBool::new(true);

    fn check(ok: bool, what: &str) {
        if !STRICT.load(Ordering::SeqCst) {
            println!("seen {what}: {}", if ok { "yes" } else { "no" });
            return;
        }
        if !ok {
            FAILED.store(true, Ordering::SeqCst);
        }
        println!("{} {what}", if ok { "pass" } else { "FAIL" });
    }

    struct Device {
        name: &'static str,
        library: Arc<Mutex<Connection>>,
        driver: Option<Driver>,
        manual: bool,
    }

    impl Device {
        fn new(name: &'static str, n: u8, manual: bool) -> Device {
            let library = Arc::new(Mutex::new(library(replica_id(n))));
            Device { name, library, driver: None, manual }
        }

        /// The app starts: a driver over the library, with what the last one saved in it.
        fn open(&mut self) -> &Driver {
            let name = self.name;
            let notify = move |notice: Notice| match notice {
                Notice::Applied(applied) => println!("seen {name}: applied {} bookmarks", applied.bookmark_ids.len()),
                Notice::Status => {}
            };
            let config = Config { engine: EngineKind::CloudKit, manual: self.manual, notify: Some(Arc::new(notify)) };
            self.driver = Some(Driver::open(self.library.clone(), config).expect("the library reads"));
            self.driver.as_ref().unwrap()
        }

        fn driver(&self) -> &Driver {
            self.driver.as_ref().expect("open")
        }

        /// The app quits.
        fn quit(&mut self) {
            if let Some(driver) = self.driver.take() {
                driver.stop();
            }
        }

        fn add(&self, uid: Uuid, path: &str) {
            add_bookmark(&self.library.lock().unwrap(), uid, &format!("https://example.com/{path}"), path).expect("a new address");
        }

        fn has(&self, uid: Uuid) -> bool {
            one::<i64>(&self.library.lock().unwrap(), &format!("SELECT count(*) FROM bookmarks WHERE uid = '{uid}'")) == 1
        }

        fn sync(&self, what: &str) -> Option<Status> {
            match self.driver().sync() {
                Ok(status) => {
                    println!(
                        "seen {} {what}: unsent {} waiting {} inbox {} kept {} error {:?} pause {:?}",
                        self.name, status.unsent, status.waiting, status.inbox, status.kept, status.last_error, status.pause
                    );
                    Some(status)
                }
                Err(error) => {
                    check(false, &format!("{} {what}: {error}", self.name));
                    None
                }
            }
        }
    }

    fn round(manual: bool) {
        let mode = if manual { "manual" } else if STRICT.load(Ordering::SeqCst) { "mixed" } else { "automatic" };
        println!("seen --- {mode} ---");
        let ids: Vec<Uuid> = (0..4).map(|_| Uuid::now_v7()).collect();
        let (first, later_a, own_b, later_b) = (ids[0], ids[1], ids[2], ids[3]);

        // A: a library with a bookmark turns iCloud sync on, adds one more, quits.
        let mut a = Device::new("A", 1, manual);
        a.add(first, "first");
        a.open().start(Start::New).expect("a new zone");
        let zone = a.driver().status().unwrap().zone.unwrap();
        let synced = a.sync("turned on");
        check(synced.is_some_and(|s| s.unsent == 0 && s.last_error.is_none()), &format!("{mode}: A uploaded its library"));
        a.add(later_a, "later-a");
        let more = a.driver().send();
        check(more.is_ok(), &format!("{mode}: A sent a bookmark added later ({more:?})"));
        a.quit();

        // B: its own library joins the one in the account.
        let mut b = Device::new("B", 2, manual);
        b.add(own_b, "own-b");
        let zones = b.open().zones().unwrap_or_default();
        check(zones.contains(&zone), &format!("{mode}: B sees the library in the account"));
        b.driver().start(Start::Join(zone.clone())).expect("the zone is there");
        b.sync("joined");
        check(b.has(first), &format!("{mode}: B got A's first bookmark"));
        check(b.has(later_a), &format!("{mode}: B got the bookmark A added later"));
        b.add(later_b, "later-b");
        let more = b.driver().send();
        check(more.is_ok(), &format!("{mode}: B sent a bookmark ({more:?})"));
        b.quit();

        // A again.
        // `--mixed`: the first runs were automatic, this one is manual, on the state they saved.
        if std::env::args().any(|arg| arg == "--mixed") {
            a.manual = true;
        }
        a.open();
        a.sync("started again");
        if !a.has(later_b) {
            // Given time, and asked again.
            std::thread::sleep(std::time::Duration::from_secs(10));
            println!("seen {mode}: 10 s later, by itself: {}", a.has(later_b));
            a.sync("again");
            println!("seen {mode}: after another sync: {}", a.has(later_b));
        }
        check(a.has(own_b), &format!("{mode}: A got the bookmark B had before it joined"));
        check(a.has(later_b), &format!("{mode}: A got the bookmark B added later"));

        // Nothing new: what a fetch that has nothing to bring looks like to the driver.
        for _ in 0..2 {
            std::thread::sleep(std::time::Duration::from_secs(1));
            a.sync("with nothing new");
        }
        a.quit();
        a.open();
        a.sync("started once more, nothing new");

        // The zone of the run goes.
        match a.driver().turn_off(true) {
            Ok(()) => println!("seen {mode}: the zone of the run is deleted"),
            Err(error) => check(false, &format!("{mode}: the zone {zone} was not deleted: {error}")),
        }
        a.quit();
    }

    pub fn run() {
        match std::env::args().nth(1).as_deref() {
            Some("--automatic") => {
                STRICT.store(false, Ordering::SeqCst);
                round(false);
            }
            Some("--mixed") => round(false),
            _ => round(true),
        }
        println!("result: {}", if FAILED.load(Ordering::SeqCst) { "failed" } else { "ok" });
    }
}
