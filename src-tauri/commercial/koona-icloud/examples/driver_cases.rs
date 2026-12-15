//! Koona Pin Commercial License (LICENSE-COMMERCIAL.md, see NOTICE.md in `commercial`).
//!
//! The driver's harder cases against the real container, in its Development environment, run by
//! hand inside a signed app bundle (`scripts/cloudkit-check.sh cases`), in a zone made for the run
//! and deleted at its end:
//!
//! - the same bookmark changed on two devices before either synced;
//! - a bookmark deleted for good on one device and changed on the other;
//! - three bookmarks with a 400 KB note each in one send, which is more than a megabyte in a
//!   request while each record fits (`KOONA_CASES_NOTES=<n>` for another number of them);
//! - `--at-once`: two devices open at the same moment, as two processes (CKSyncEngine is one per
//!   database in a process), each adding bookmarks and renaming a shared one while the other does.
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
    use rusqlite::types::Value;
    use rusqlite::Connection;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::{Arc, Mutex};
    use std::time::{Duration, Instant};
    use tauri_plugin_koona_icloud::driver::{Config, Driver, Notice, Start, Status};
    use tauri_plugin_koona_icloud::EngineKind;
    use uuid::Uuid;

    static FAILED: AtomicBool = AtomicBool::new(false);

    fn check(ok: bool, what: &str) {
        if !ok {
            FAILED.store(true, Ordering::SeqCst);
        }
        println!("{} {what}", if ok { "pass" } else { "FAIL" });
    }

    struct Device {
        name: &'static str,
        library: Arc<Mutex<Connection>>,
        driver: Option<Driver>,
    }

    impl Device {
        fn new(name: &'static str, n: u8) -> Device {
            Device {
                name,
                library: Arc::new(Mutex::new(library(replica_id(n)))),
                driver: None,
            }
        }

        fn open(&mut self) -> &Driver {
            let config = Config {
                engine: EngineKind::CloudKit,
                manual: true,
                notify: Some(Arc::new(|_: Notice| {})),
            };
            self.driver =
                Some(Driver::open(self.library.clone(), config).expect("the library reads"));
            self.driver.as_ref().unwrap()
        }

        fn driver(&self) -> &Driver {
            self.driver.as_ref().expect("open")
        }

        fn quit(&mut self) {
            if let Some(driver) = self.driver.take() {
                driver.stop();
            }
        }

        fn add(&self, uid: Uuid, path: &str) -> i64 {
            add_bookmark(
                &self.library.lock().unwrap(),
                uid,
                &format!("https://example.com/{path}"),
                path,
            )
            .expect("a new address")
        }

        fn id(&self, uid: Uuid) -> Option<i64> {
            maybe(
                &self.library.lock().unwrap(),
                &format!("SELECT id FROM bookmarks WHERE uid = '{uid}'"),
            )
        }

        fn set(&self, uid: Uuid, column: &str, value: &str) {
            let id = self.id(uid).expect("the bookmark is here");
            set_bookmark(
                &self.library.lock().unwrap(),
                id,
                column,
                Value::Text(value.into()),
            );
        }

        fn text(&self, uid: Uuid, column: &str) -> Option<String> {
            maybe(
                &self.library.lock().unwrap(),
                &format!("SELECT {column} FROM bookmarks WHERE uid = '{uid}'"),
            )
        }

        fn dump(&self) -> Vec<String> {
            dump(&self.library.lock().unwrap())
        }

        fn sync(&self, what: &str) -> Option<Status> {
            match self.driver().sync() {
                Ok(status) => {
                    println!(
                        "seen {} {what}: unsent {} waiting {} inbox {} kept {} too large {} error {:?} pause {:?}",
                        self.name,
                        status.unsent,
                        status.waiting,
                        status.inbox,
                        status.kept,
                        status.too_large.len(),
                        status.last_error,
                        status.pause
                    );
                    Some(status)
                }
                Err(error) => {
                    check(false, &format!("{} {what}: {error}", self.name));
                    None
                }
            }
        }

        /// The device is opened, syncs and quits: the other one is never open meanwhile.
        fn turn(&mut self, what: &str) -> Option<Status> {
            self.open();
            let status = self.sync(what);
            self.quit();
            status
        }
    }

    /// Text that does not compress: the size sent is the size written.
    fn noise(bytes: usize, seed: u64) -> String {
        let mut state = seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1;
        let mut out = String::with_capacity(bytes);
        while out.len() < bytes {
            state ^= state << 13;
            state ^= state >> 7;
            state ^= state << 17;
            out.push_str(&format!("{state:016x}"));
        }
        out.truncate(bytes);
        out
    }

    fn same(a: &Device, b: &Device, what: &str) {
        let (left, right) = (a.dump(), b.dump());
        let ok = left == right;
        check(ok, what);
        if !ok {
            let differ = left
                .iter()
                .zip(right.iter())
                .filter(|(l, r)| l != r)
                .count()
                + left.len().abs_diff(right.len());
            println!(
                "seen {} lines on A, {} on B, {differ} differ",
                left.len(),
                right.len()
            );
        }
    }

    fn cases() {
        let (shared, doomed) = (Uuid::now_v7(), Uuid::now_v7());
        let mut a = Device::new("A", 1);
        a.add(shared, "shared");
        a.add(doomed, "doomed");
        a.open().start(Start::New).expect("a new zone");
        let zone = a.driver().status().unwrap().zone.unwrap();
        a.sync("turned on");
        a.quit();
        let mut b = Device::new("B", 2);
        b.open()
            .start(Start::Join(zone.clone()))
            .expect("the zone is there");
        b.sync("joined");
        b.quit();
        check(
            b.id(shared).is_some() && b.id(doomed).is_some(),
            "B joined and has both bookmarks",
        );

        // The same bookmark changed on both before either synced: B's title is the later one, the
        // description is only A's, the note only B's.
        a.set(shared, "title", "title from A");
        a.set(shared, "description", "description from A");
        std::thread::sleep(Duration::from_millis(50));
        b.set(shared, "title", "title from B");
        b.set(shared, "notes", "note from B");
        a.turn("after its change");
        b.turn("after its change, on A's");
        a.turn("after B's");
        check(
            a.text(shared, "title").as_deref() == Some("title from B")
                && b.text(shared, "title").as_deref() == Some("title from B"),
            "both changed the title: the later one is on both",
        );
        check(
            b.text(shared, "description").as_deref() == Some("description from A"),
            "A's description reached B through the conflict",
        );
        check(
            a.text(shared, "notes").as_deref() == Some("note from B"),
            "B's note reached A",
        );
        same(&a, &b, "after changes on both, the libraries are the same");

        // Deleted for good on A, changed on B.
        {
            let id = a.id(doomed).unwrap();
            let conn = a.library.lock().unwrap();
            set_bookmark(&conn, id, "deleted_at", Value::Text(now(&conn)));
            purge(&conn, id);
        }
        std::thread::sleep(Duration::from_millis(50));
        b.set(doomed, "title", "changed after it was deleted elsewhere");
        a.turn("after deleting");
        b.turn("after changing what A deleted");
        a.turn("after B's");
        b.turn("once more");
        println!(
            "seen deleted on A, changed on B: on A {}, on B {}",
            a.id(doomed).is_some(),
            b.id(doomed).is_some()
        );
        check(
            a.id(doomed).is_some() == b.id(doomed).is_some(),
            "deleted on one, changed on the other: both agree",
        );
        same(&a, &b, "after the deletion, the libraries are the same");

        // Three notes of 400 KB in one send: each record fits, the request is over a megabyte.
        let count = std::env::var("KOONA_CASES_NOTES")
            .ok()
            .and_then(|n| n.parse().ok())
            .unwrap_or(3);
        let big: Vec<Uuid> = (0..count).map(|_| Uuid::now_v7()).collect();
        for (n, uid) in big.iter().enumerate() {
            a.add(*uid, &format!("big-{n}"));
            a.set(*uid, "notes", &noise(400_000, n as u64 + 1));
        }
        let sent = a.turn(&format!("with {count} notes of 400 KB"));
        check(
            sent.as_ref().is_some_and(|s| s.too_large.is_empty()),
            &format!("{count} notes of 400 KB: none is called too large"),
        );
        let mut left = sent.map_or(usize::MAX, |s| s.unsent);
        for round in 0..3 {
            if left == 0 {
                break;
            }
            std::thread::sleep(Duration::from_secs(3));
            left = a
                .turn(&format!("the large notes, round {}", round + 2))
                .map_or(usize::MAX, |s| s.unsent);
        }
        check(left == 0, &format!("{count} notes of 400 KB: all are sent"));
        b.turn("for the large notes");
        check(
            big.iter().all(|uid| {
                b.text(*uid, "notes")
                    .is_some_and(|note| note.len() == 400_000)
            }),
            &format!("{count} notes of 400 KB: B has each, whole"),
        );
        same(&a, &b, "after the large notes, the libraries are the same");

        a.open();
        match a.driver().turn_off(true) {
            Ok(()) => println!("seen the zone of the run is deleted"),
            Err(error) => check(false, &format!("the zone {zone} was not deleted: {error}")),
        }
        a.quit();
    }

    const ADDS: usize = 20;

    /// What a device does while the other is open: a bookmark of its own and a new title for the
    /// shared one, then a sync, twenty times.
    fn work(device: &Device, shared: Uuid) {
        for n in 0..ADDS {
            device.add(
                Uuid::now_v7(),
                &format!("{}-{n}", device.name.to_lowercase()),
            );
            device.set(shared, "title", &format!("{} {n}", device.name));
            if let Err(error) = device.driver().sync() {
                check(false, &format!("{} sync {n}: {error}", device.name));
            }
            std::thread::sleep(Duration::from_millis(400));
        }
    }

    /// Syncs until nothing is left to send and `enough` holds, or the time is up.
    fn settle(device: &Device, enough: impl Fn(&Device) -> bool) -> bool {
        let start = Instant::now();
        while start.elapsed() < Duration::from_secs(90) {
            let status = device.sync("settling");
            if status.is_some_and(|s| s.unsent == 0 && s.inbox == 0) && enough(device) {
                return true;
            }
            std::thread::sleep(Duration::from_secs(2));
        }
        false
    }

    fn bookmarks(device: &Device) -> usize {
        one::<i64>(
            &device.library.lock().unwrap(),
            "SELECT count(*) FROM bookmarks",
        ) as usize
    }

    fn at_once() {
        let shared = Uuid::now_v7();
        let folder = std::env::temp_dir().join(format!("koona-icloud-cases-{}", Uuid::now_v7()));
        std::fs::create_dir_all(&folder).expect("a folder for the run");
        let mut a = Device::new("A", 1);
        a.add(shared, "shared");
        a.open().start(Start::New).expect("a new zone");
        let zone = a.driver().status().unwrap().zone.unwrap();
        a.sync("turned on");

        let mut other = std::process::Command::new(std::env::current_exe().expect("this program"))
            .args([
                "--second",
                &zone,
                &shared.to_string(),
                &folder.to_string_lossy(),
            ])
            .spawn()
            .expect("the second device starts");
        // B says when it has joined; both work from then on.
        let joined = folder.join("joined");
        let start = Instant::now();
        while !joined.exists() && start.elapsed() < Duration::from_secs(60) {
            std::thread::sleep(Duration::from_millis(200));
        }
        check(joined.exists(), "B joined while A was open");
        work(&a, shared);
        let all = ADDS * 2 + 1;
        let settled = settle(&a, |device| bookmarks(device) == all);
        check(
            settled,
            &format!("A has all {all} bookmarks and nothing left to send"),
        );
        std::fs::write(folder.join("a-done"), "").ok();
        let ended = other.wait().map(|status| status.success()).unwrap_or(false);
        check(ended, "B ended with everything");
        // B's last title may have been sent after A's last fetch.
        a.sync("after B ended");
        let theirs: Vec<String> = std::fs::read_to_string(folder.join("b.dump"))
            .unwrap_or_default()
            .lines()
            .map(str::to_owned)
            .collect();
        let ours = a.dump();
        let ok = ours == theirs;
        check(ok, "two devices open at once: the libraries are the same");
        if !ok {
            let differ = ours
                .iter()
                .zip(theirs.iter())
                .filter(|(l, r)| l != r)
                .count()
                + ours.len().abs_diff(theirs.len());
            println!(
                "seen {} lines on A, {} on B, {differ} differ",
                ours.len(),
                theirs.len()
            );
        }
        println!(
            "seen the shared title at the end: {:?}",
            a.text(shared, "title")
        );
        match a.driver().turn_off(true) {
            Ok(()) => println!("seen the zone of the run is deleted"),
            Err(error) => check(false, &format!("the zone {zone} was not deleted: {error}")),
        }
        a.quit();
        std::fs::remove_dir_all(&folder).ok();
    }

    /// The second device of `--at-once`, a process of its own.
    fn second(zone: &str, shared: &str, folder: &str) {
        let shared: Uuid = shared.parse().expect("a uid");
        let folder = std::path::PathBuf::from(folder);
        let mut b = Device::new("B", 2);
        b.open()
            .start(Start::Join(zone.to_owned()))
            .expect("the zone is there");
        b.sync("joined");
        check(b.id(shared).is_some(), "B has the shared bookmark");
        std::fs::write(folder.join("joined"), "").expect("the folder is shared");
        work(&b, shared);
        let all = ADDS * 2 + 1;
        let settled = settle(&b, |device| bookmarks(device) == all);
        check(
            settled,
            &format!("B has all {all} bookmarks and nothing left to send"),
        );
        // A's last title may come after B has everything: B goes on until A is done.
        let start = Instant::now();
        while !folder.join("a-done").exists() && start.elapsed() < Duration::from_secs(120) {
            std::thread::sleep(Duration::from_secs(1));
        }
        b.sync("after A was done");
        std::fs::write(folder.join("b.dump"), b.dump().join("\n")).expect("the folder is shared");
        b.quit();
        std::process::exit(if FAILED.load(Ordering::SeqCst) { 1 } else { 0 });
    }

    pub fn run() {
        let args: Vec<String> = std::env::args().skip(1).collect();
        match args.first().map(String::as_str) {
            Some("--second") => return second(&args[1], &args[2], &args[3]),
            Some("--at-once") => at_once(),
            _ => cases(),
        }
        println!(
            "result: {}",
            if FAILED.load(Ordering::SeqCst) {
                "failed"
            } else {
                "ok"
            }
        );
    }
}
