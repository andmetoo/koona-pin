//! Koona Pin Commercial License (LICENSE-COMMERCIAL.md, see NOTICE.md in `commercial`).
//!
//! iCloud sync's app side over whole libraries: each device is the app's own library (every
//! migration, the app's connection under its lock) behind [`Core`], and iCloud is the transport's
//! in-process stand-in (`tauri_plugin_koona_icloud::fake`), one per process, so the tests take
//! turns. On a Mac only: the stand-in is Swift.

use super::super::icloud_status::{IcloudNotice, IcloudPause, IcloudPhase};
use crate::error::ErrorCode;
use super::*;
use crate::db::{self, Source};
use koona_sync::library::Library;
use std::collections::BTreeMap;
use std::sync::MutexGuard;
use tauri_plugin_koona_icloud::codec::{MODEL, NOTE_CAP};
use tauri_plugin_koona_icloud::zone::{LibraryState, Successor};
use tauri_plugin_koona_icloud::{fake, list_zones, Record};

static CLOUD: Mutex<()> = Mutex::new(());

/// The fake iCloud, emptied, for one test at a time.
fn cloud() -> MutexGuard<'static, ()> {
    let guard = CLOUD.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    fake::reset();
    guard
}

#[derive(Default)]
struct Seen {
    applied: usize,
}

/// One device: a library of the app, its folder, and the switches the app would read.
struct Device {
    db: Arc<DbState>,
    core: Core,
    folder: PathBuf,
    allowed: Arc<AtomicBool>,
    relay: Arc<AtomicBool>,
    seen: Arc<Mutex<Seen>>,
}

impl Drop for Device {
    fn drop(&mut self) {
        self.core.stop();
        let _ = fs::remove_dir_all(&self.folder);
    }
}

impl Device {
    fn new() -> Device {
        let allowed = Arc::new(AtomicBool::new(true));
        Device::gated(allowed.clone(), move || allowed.load(Ordering::SeqCst))
    }

    fn gated(allowed: Arc<AtomicBool>, gate: impl Fn() -> bool + Send + Sync + 'static) -> Device {
        let db = Arc::new(DbState::new(crate::test_support::memory_db()));
        let folder = std::env::temp_dir().join(format!("koonapin-icloud-{}", Uuid::new_v4().simple()));
        let relay = Arc::new(AtomicBool::new(false));
        let seen = Arc::new(Mutex::new(Seen::default()));
        let core = Device::core(&db, &folder, gate, &relay, &seen);
        Device { db, core, folder, allowed, relay, seen }
    }

    fn core(db: &Arc<DbState>, folder: &std::path::Path, gate: impl Fn() -> bool + Send + Sync + 'static, relay: &Arc<AtomicBool>, seen: &Arc<Mutex<Seen>>) -> Core {
        let (library, relay, seen) = (db.clone(), relay.clone(), seen.clone());
        Core::new(Deps {
            library: Box::new(move || Some(library.clone())),
            allowed: Box::new(gate),
            relay_on: Box::new(move || relay.load(Ordering::SeqCst)),
            engine: EngineKind::Fake,
            folder: folder.to_path_buf(),
            signal: Box::new(move |signal| match signal {
                Signal::Applied(..) => lock(&seen).applied += 1,
                Signal::Status => {}
            }),
        })
    }

    /// The app started again: a new core over the same library and folder.
    fn restart(&mut self) {
        self.core.stop();
        let allowed = self.allowed.clone();
        self.core = Device::core(&self.db, &self.folder, move || allowed.load(Ordering::SeqCst), &self.relay, &self.seen);
    }

    fn with<T>(&self, work: impl FnOnce(&mut Connection) -> T) -> T {
        work(&mut self.db.conn.lock().unwrap())
    }

    fn add(&self, path: &str, title: &str) {
        let url = format!("https://example.com/{path}");
        self.with(|conn| db::insert_or_update_bookmark(conn, &url, title, None, None, None, "example.com", None, None, Source::App).unwrap());
    }

    fn retitle(&self, path: &str, title: &str) {
        let url = format!("https://example.com/{path}");
        assert_eq!(self.with(|conn| conn.execute("UPDATE bookmarks SET title = ?1 WHERE url = ?2", [title, url.as_str()]).unwrap()), 1);
    }

    /// Every bookmark by uid: what two devices that became one library agree on.
    fn dump(&self) -> Vec<(String, String, String)> {
        self.with(|conn| {
            conn.prepare("SELECT uid, url, title FROM bookmarks ORDER BY uid")
                .unwrap()
                .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
                .unwrap()
                .collect::<rusqlite::Result<_>>()
                .unwrap()
        })
    }

    fn titles(&self) -> Vec<String> {
        let mut titles: Vec<String> = self.dump().into_iter().map(|(_, _, title)| title).collect();
        titles.sort();
        titles
    }

    fn uid(&self, path: &str) -> String {
        let url = format!("https://example.com/{path}");
        self.with(|conn| conn.query_row("SELECT uid FROM bookmarks WHERE url = ?1", [url], |r| r.get(0)).unwrap())
    }

    fn zone(&self) -> String {
        self.core.status().zone.expect("iCloud sync is on")
    }

    /// Turned on in a new zone, and synced.
    fn first() -> Device {
        let device = Device::new();
        device.core.turn_on(None).unwrap();
        device
    }

    /// Turned on in the account's one zone, and synced.
    fn joined() -> Device {
        let device = Device::new();
        let libraries = device.core.libraries().unwrap();
        assert_eq!(libraries.len(), 1);
        device.core.turn_on(Some(libraries[0].zone.clone())).unwrap();
        device
    }
}

/// What the relay's session carries from one device to another: the engine's delta beyond what
/// the receiver has, applied as the app applies it.
fn over_the_relay(from: &Device, to: &Device) {
    let since = to.with(|conn| Library::vector(conn).unwrap());
    let mut cursor = None;
    let mut done = false;
    while !done {
        let page = from.with(|conn| Library::delta(conn, &since, cursor.as_ref(), 1 << 20, 64).unwrap());
        done = page.chunks.is_empty();
        for chunk in page.chunks {
            to.with(|conn| {
                crate::sync_library::apply(conn, &chunk.groups).unwrap();
                // Every chunk carries the covers of the whole answer; the last one merges it.
                if chunk.last {
                    Library::merge_vector(conn, &chunk.covers).unwrap();
                }
            });
            done |= chunk.last;
            cursor = Some(chunk.cursor);
        }
    }
}

/// A record's state as the transport carries it.
fn deflate(json: &str) -> Vec<u8> {
    use std::io::Write;
    let mut encoder = flate2::write::DeflateEncoder::new(Vec::new(), flate2::Compression::default());
    encoder.write_all(json.as_bytes()).unwrap();
    encoder.finish().unwrap()
}

fn settle(devices: &[&Device]) {
    for _ in 0..3 {
        for device in devices {
            assert_eq!(device.core.sync(), Outcome::Synced);
        }
    }
}

// ── Libraries converge ───────────────────────────────────────────────────────

#[test]
fn three_libraries_become_one_and_edits_reach_every_device() {
    let _cloud = cloud();
    let a = Device::new();
    a.add("a1", "A one");
    a.add("a2", "A two");
    assert_eq!(a.core.status().phase, IcloudPhase::Off);
    assert!(a.core.libraries().unwrap().is_empty(), "nothing in the account yet");

    let status = a.core.turn_on(None).unwrap();
    assert!(status.enabled && status.allowed && !status.relay_on);
    assert_eq!((status.phase, status.pause, status.unsent, status.last_error.clone()), (IcloudPhase::Idle, None, 0, None));
    assert!(status.last_sync_at.is_some() && status.notices.is_empty());
    let zone = status.zone.clone().unwrap();

    // A second device finds the library in the account and joins it with its own bookmarks.
    let b = Device::new();
    b.add("b1", "B one");
    let libraries = b.core.libraries().unwrap();
    assert_eq!(libraries.len(), 1);
    assert_eq!((libraries[0].zone.as_str(), libraries[0].current), (zone.as_str(), false));
    assert!(libraries[0].created_at.is_some_and(|at| (Utc::now() - at).num_minutes().abs() < 5), "read from the zone's id");
    let status = b.core.turn_on(Some(zone.clone())).unwrap();
    assert_eq!((status.zone.as_deref(), status.pause, status.unsent), (Some(zone.as_str()), None, 0));
    assert!(b.core.libraries().unwrap()[0].current);
    assert!(lock(&b.seen).applied > 0, "the interface is told what came");

    // And a third.
    let c = Device::joined();
    settle(&[&a, &b, &c]);
    assert_eq!(a.titles(), ["A one", "A two", "B one"]);
    assert_eq!(a.dump(), b.dump());
    assert_eq!(a.dump(), c.dump());

    // An edit goes out with the watcher's send and comes in with the others' sync.
    c.retitle("a1", "A one, edited on the third");
    assert_eq!(c.core.send(), Outcome::Synced);
    settle(&[&a, &b]);
    assert_eq!(a.dump(), c.dump());
    assert_eq!(b.dump(), c.dump());
    assert!(a.titles().contains(&"A one, edited on the third".to_string()));

    // Joining a library the account does not have is refused by its code.
    let d = Device::new();
    let refused = d.core.turn_on(Some("library-00000000-0000-7000-8000-00000000dead".into())).unwrap_err();
    assert_eq!(refused.why, IcloudRefusal::NoSuchLibrary);
    assert!(!d.core.is_on());
    // Turning on what is on is refused too.
    assert_eq!(a.core.turn_on(None).unwrap_err().why, IcloudRefusal::AlreadyOn);
    // And «Sync now» on a library that never turned it on says so.
    assert_eq!(d.core.sync_now().unwrap_err().why, IcloudRefusal::Off);
}

#[test]
fn it_goes_on_after_the_app_starts_again_and_closes_with_it() {
    let _cloud = cloud();
    let mut a = Device::first();
    a.add("a", "A");
    assert_eq!(a.core.sync(), Outcome::Synced);
    let zone = a.zone();
    let synced = a.core.status().last_sync_at;
    // Quit and start: the same zone, the last sync remembered, and what was written while the
    // app was closed goes out with the first sync.
    a.core.stop();
    a.add("offline", "made while the app was closed");
    a.restart();
    let status = a.core.status();
    assert_eq!((status.zone.as_deref(), status.last_sync_at, status.phase), (Some(zone.as_str()), synced, IcloudPhase::Idle));
    assert_eq!(a.core.sync(), Outcome::Synced);
    assert!(fake::record(&zone, &a.uid("offline")).is_some());
    let b = Device::joined();
    assert_eq!(a.dump(), b.dump());
}

// ── The gate ─────────────────────────────────────────────────────────────────

#[test]
fn without_supporter_nothing_is_turned_on_or_listed() {
    let _cloud = cloud();
    let a = Device::new();
    a.allowed.store(false, Ordering::SeqCst);
    for refused in [a.core.turn_on(None).map(|_| ()).unwrap_err(), a.core.libraries().map(|_| ()).unwrap_err(), a.core.sync_now().map(|_| ()).unwrap_err()] {
        assert_eq!(refused, Refused::because(IcloudRefusal::NotSupporter));
    }
    let status = a.core.status();
    assert!(!status.allowed && !status.enabled);
    assert!(list_zones(EngineKind::Fake).unwrap().is_empty(), "nothing reached iCloud");
    assert!(a.with(|conn| koona_sync::replica(conn).unwrap()).is_none(), "and the library was not touched");
}

#[test]
fn losing_supporter_pauses_and_deletes_nothing_here_or_in_icloud() {
    let _cloud = cloud();
    let a = Device::first();
    a.add("a", "A");
    assert_eq!(a.core.sync(), Outcome::Synced);
    let zone = a.zone();
    let b = Device::joined();

    // The plan ran out, the purchase was refunded.
    a.allowed.store(false, Ordering::SeqCst);
    assert!(!a.core.check());
    a.add("later", "made without Supporter");
    assert_eq!(a.core.sync(), Outcome::Blocked);
    assert_eq!(a.core.send(), Outcome::Blocked);
    let status = a.core.status();
    assert!(status.enabled && !status.allowed, "paused, not turned off");
    assert_eq!((status.phase, status.pause, status.zone.as_deref()), (IcloudPhase::Paused, Some(IcloudPause::NotSupporter), Some(zone.as_str())));
    assert_eq!(a.core.sync_now().unwrap_err().why, IcloudRefusal::NotSupporter);
    assert_eq!(a.titles(), ["A", "made without Supporter"], "the library is as it was");
    assert!(fake::record(&zone, &a.uid("a")).is_some(), "and so is the iCloud copy");
    assert!(fake::record(&zone, &a.uid("later")).is_none(), "nothing was sent meanwhile");
    // The other device, still a Supporter's, goes on in the same zone.
    b.add("b", "B");
    assert_eq!(b.core.sync(), Outcome::Synced);

    // Supporter is back: sync goes on where it stopped, by itself.
    a.allowed.store(true, Ordering::SeqCst);
    assert!(a.core.check());
    settle(&[&a, &b]);
    assert_eq!(a.core.status().pause, None);
    assert_eq!(a.titles(), ["A", "B", "made without Supporter"]);
    assert_eq!(a.dump(), b.dump());

    // Without Supporter it can still be turned off, and its copy deleted: it is the person's.
    a.allowed.store(false, Ordering::SeqCst);
    let status = a.core.turn_off(true).unwrap();
    assert_eq!(status.phase, IcloudPhase::Off);
    assert!(list_zones(EngineKind::Fake).unwrap().is_empty());
    assert_eq!(a.titles().len(), 3);
}

/// The gate as the app reads it: `account.json` on this device, never a request. An App Store
/// purchase alone (no account, no session, so nothing the licence server could be asked with)
/// turns iCloud sync on, syncs and keeps it on.
#[test]
fn an_app_store_purchase_alone_turns_it_on_with_no_account_and_no_server() {
    let _cloud = cloud();
    let folder = std::env::temp_dir().join(format!("koonapin-icloud-gate-{}", Uuid::new_v4().simple()));
    fs::create_dir_all(&folder).unwrap();
    let account = folder.join("account.json");

    // Nothing bought, nobody signed in.
    let nobody = crate::billing::Billing::load(account.clone());
    assert!(!nobody.allows_icloud(Utc::now()));

    // StoreKit listed the purchase; there is still no account and no session.
    fs::write(&account, r#"{"store_entitled":true}"#).unwrap();
    let billing = Arc::new(crate::billing::Billing::load(account.clone()));
    assert!(billing.allows_icloud(Utc::now()));
    let text = fs::read_to_string(&account).unwrap();
    assert!(!text.contains("session") && !text.contains("email") && !text.contains("plan"), "no account behind it: {text}");

    let gate = billing.clone();
    let a = Device::gated(Arc::new(AtomicBool::new(true)), move || gate.allows_icloud(Utc::now()));
    a.add("a", "A");
    let status = a.core.turn_on(None).unwrap();
    assert!(status.enabled && status.allowed && status.pause.is_none() && status.last_sync_at.is_some());
    a.add("b", "B");
    assert_eq!(a.core.send(), Outcome::Synced);
    assert_eq!(a.core.sync(), Outcome::Synced);
    assert!(fake::record(&a.zone(), &a.uid("b")).is_some());
    assert_eq!(fs::read_to_string(&account).unwrap(), text, "and the gate wrote nothing");
    drop(a);
    let _ = fs::remove_dir_all(&folder);
}

/// iCloud sync has no way to our servers: the module names no HTTP client, no account call, no
/// relay and no address of ours. The transport is Apple's; the gate is two reads of local state.
#[test]
fn the_module_has_no_way_to_the_licence_server_or_the_site() {
    let source = include_str!("../icloud.rs");
    let code: String = source.lines().filter(|line| !line.trim_start().starts_with("//")).collect::<Vec<_>>().join("\n");
    for banned in ["reqwest", "billing::client", "sync_credentials", "sync_url", "net_guard", "koona.app", "licenser", "http://", "https://", "has_plan", "check_plan"] {
        assert!(!code.contains(banned), "icloud.rs reaches for {banned}");
    }
    assert_eq!(code.matches("billing::").count(), 2, "the gate and the plan's event, nothing else of billing");
    assert!(code.contains("billing::icloud_allowed") && code.contains("billing::EVENT"));
    // And the gate itself reads this device's state alone.
    let billing = include_str!("../../../billing.rs");
    let gate = billing.split("pub(crate) fn allows_icloud").nth(1).unwrap().split("\n    }").next().unwrap();
    assert!(gate.contains("store_entitled") && gate.contains("effective(&stored, now)"), "{gate}");
    assert!(!gate.contains("await") && !gate.contains("client"), "{gate}");
}

// ── One sync mode a library ──────────────────────────────────────────────────

#[test]
fn icloud_is_refused_while_the_relay_syncs_the_library() {
    let _cloud = cloud();
    let a = Device::new();
    a.relay.store(true, Ordering::SeqCst);
    assert_eq!(a.core.turn_on(None).unwrap_err(), Refused::because(IcloudRefusal::RelaySyncOn));
    // The relay's own turning on refuses in its turn, by a code it answers for nothing else.
    assert_eq!(super::super::one_mode(true).unwrap_err().code, ErrorCode::Conflict);
    assert!(a.core.status().relay_on && !a.core.is_on());
    assert!(list_zones(EngineKind::Fake).unwrap().is_empty());

    // The relay's sync turned off: now it goes.
    a.relay.store(false, Ordering::SeqCst);
    a.core.turn_on(None).unwrap();
    assert!(a.core.is_on(), "what the relay's own turning on asks, to refuse in its turn");

    // Should both ever be on (files copied between devices by hand), iCloud waits.
    a.relay.store(true, Ordering::SeqCst);
    a.add("a", "A");
    assert_eq!(a.core.sync(), Outcome::Blocked);
    assert_eq!(a.core.status().pause, Some(IcloudPause::RelaySyncOn));
    assert!(fake::record(&a.zone(), &a.uid("a")).is_none());
    assert_eq!(a.core.sync_now().unwrap_err().why, IcloudRefusal::RelaySyncOn);
}

#[test]
fn from_the_relay_to_icloud_nothing_comes_twice() {
    let _cloud = cloud();
    // Two devices that synced through the relay: both replicas, the same records by uid.
    let (a, b) = (Device::new(), Device::new());
    for device in [&a, &b] {
        device.with(|conn| worker::prepare_library(conn).unwrap());
    }
    a.add("a1", "A one");
    a.add("a2", "A two");
    b.add("b1", "B one");
    over_the_relay(&a, &b);
    over_the_relay(&b, &a);
    assert_eq!(a.dump(), b.dump());
    let (before, replicas) = (a.dump(), [&a, &b].map(|d| d.with(|conn| koona_sync::replica(conn).unwrap())));
    assert_eq!(before.len(), 3);

    // The relay's sync is turned off on both, and iCloud's on: one makes the zone, one joins.
    a.core.turn_on(None).unwrap();
    b.core.turn_on(Some(a.zone())).unwrap();
    settle(&[&a, &b]);
    assert_eq!(a.dump(), before, "the same three records, by the same uids");
    assert_eq!(b.dump(), before);
    assert_eq!([&a, &b].map(|d| d.with(|conn| koona_sync::replica(conn).unwrap())), replicas, "each device is the replica it was");
    assert_eq!(fake::stats()["records"].as_u64().unwrap(), 3 + 1, "three bookmarks and the zone's own record");

    // And it syncs on from there.
    b.retitle("a1", "A one, after the switch");
    settle(&[&b, &a]);
    assert_eq!(a.dump(), b.dump());
    assert_eq!(a.dump().len(), 3);
}

#[test]
fn from_icloud_to_the_relay_nothing_comes_twice() {
    let _cloud = cloud();
    let a = Device::first();
    a.add("a1", "A one");
    a.add("a2", "A two");
    assert_eq!(a.core.sync(), Outcome::Synced);
    let b = Device::joined();
    b.add("b1", "B one");
    settle(&[&b, &a]);
    let before = a.dump();
    assert_eq!((before.len(), b.dump()), (3, before.clone()));
    let zone = a.zone();

    // iCloud sync is turned off on both; the copy in iCloud stays, and each library stays the
    // replica it was, with its clocks.
    let replicas = [&a, &b].map(|d| d.with(|conn| koona_sync::replica(conn).unwrap()));
    for device in [&a, &b] {
        let status = device.core.turn_off(false).unwrap();
        assert_eq!((status.phase, status.enabled, status.zone), (IcloudPhase::Off, false, None));
    }
    assert_eq!(list_zones(EngineKind::Fake).unwrap(), [zone.clone()]);
    assert_eq!([&a, &b].map(|d| d.with(|conn| koona_sync::replica(conn).unwrap())), replicas);

    // The relay's first exchange finds nothing to carry: each already holds what the other has.
    over_the_relay(&a, &b);
    over_the_relay(&b, &a);
    assert_eq!(a.dump(), before);
    assert_eq!(b.dump(), before);
    // And edits made from now on travel through it.
    a.retitle("b1", "B one, after the switch");
    a.add("a3", "A three");
    over_the_relay(&a, &b);
    assert_eq!(a.dump(), b.dump());
    assert_eq!(b.dump().len(), 4);
    // Nothing more went to iCloud after it was turned off.
    assert!(fake::record(&zone, &a.uid("a3")).is_none());
}

// ── A library replaced ───────────────────────────────────────────────────────

#[test]
fn a_restored_library_has_icloud_sync_off() {
    let _cloud = cloud();
    let a = Device::first();
    a.add("a", "A");
    assert_eq!(a.core.sync(), Outcome::Synced);
    let zone = a.zone();
    let b = Device::joined();

    // A restore from a copy, as `library.rs` and `restore.rs` finish it: the library is another
    // replica and what iCloud sync kept in it is gone.
    let missing = a.folder.join("no-such-library.db");
    a.with(|conn| {
        let kept = crate::sync_library::keep(conn).unwrap().expect("sync was on");
        crate::sync_library::after_restore(conn, kept, &missing).unwrap();
    });
    let status = a.core.status();
    assert_eq!((status.phase, status.enabled, status.zone.clone(), status.last_sync_at), (IcloudPhase::Off, false, None, None), "the app says so at once");
    assert!(!a.core.is_on() && !a.core.active());
    a.add("after", "saved after the restore");
    assert_eq!(a.core.sync(), Outcome::Off);
    assert_eq!(a.core.send(), Outcome::Off);
    assert!(fake::record(&zone, &a.uid("after")).is_none(), "nothing of the restored library went into the zone");
    assert!(fake::record(&zone, &a.uid("a")).is_some(), "and the copy in iCloud is as it was");
    assert_eq!(b.core.sync(), Outcome::Synced);
    assert_eq!(b.titles(), ["A"]);

    // The person turns it on again, into the same library: joined, nothing twice.
    assert_eq!(a.core.libraries().unwrap().len(), 1);
    a.core.turn_on(Some(zone.clone())).unwrap();
    settle(&[&a, &b]);
    assert_eq!(a.titles(), ["A", "saved after the restore"]);
    assert_eq!(a.dump(), b.dump());
}

#[test]
fn a_library_replaced_in_the_middle_of_a_call_is_not_written_to() {
    let _cloud = cloud();
    let a = Device::first();
    a.add("a", "A");
    assert_eq!(a.core.sync(), Outcome::Synced);
    let zone = a.zone();
    // The driver is open on the library as it was; a copy of another library takes its place
    // (`sync_library::forget`: no replica, nothing of iCloud).
    a.with(|conn| crate::sync_library::forget(conn).unwrap());
    assert_eq!(a.core.sync(), Outcome::Off);
    let status = a.core.status();
    assert_eq!((status.phase, status.zone), (IcloudPhase::Off, None));
    assert_eq!(a.with(|conn| conn.query_row("SELECT count(*) FROM icloud_meta", [], |r| r.get::<_, i64>(0)).unwrap()), 0, "the driver wrote nothing back");
    assert_eq!(list_zones(EngineKind::Fake).unwrap(), [zone]);
}

// ── What the status says ─────────────────────────────────────────────────────

#[test]
fn a_sign_out_and_another_account_are_in_the_status() {
    let _cloud = cloud();
    let mut a = Device::first();
    a.add("a", "A");
    assert_eq!(a.core.sync(), Outcome::Synced);

    fake::set_account("noAccount", None);
    assert_ne!(a.core.sync(), Outcome::Synced);
    let status = a.core.status();
    assert_eq!((status.phase, status.pause), (IcloudPhase::Paused, Some(IcloudPause::SignedOut)));
    assert_eq!(status.notices, [IcloudNotice::Account]);
    assert!(status.enabled && !a.core.active());
    assert_eq!(a.core.sync(), Outcome::Paused);
    // The same account is back: it goes on by itself.
    fake::set_account("available", None);
    assert_eq!(a.core.sync(), Outcome::Synced);
    assert_eq!((a.core.status().pause, a.core.status().notices.len()), (None, 0));

    // Another account: paused across a restart, nothing sent to it, until the person decides.
    fake::set_account("available", Some("user-2"));
    a.add("b", "B");
    assert_eq!(a.core.sync(), Outcome::Paused);
    a.restart();
    let status = a.core.status();
    assert_eq!((status.pause, status.notices.clone()), (Some(IcloudPause::AccountSwitched), vec![IcloudNotice::Account]));
    assert!(list_zones(EngineKind::Fake).unwrap().is_empty());
    assert_eq!(a.core.sync_now().unwrap().pause, Some(IcloudPause::AccountSwitched), "«Sync now» answers the status, not an error");
    // «Put this library into this account».
    let status = a.core.turn_on(None).unwrap();
    assert_eq!((status.pause, status.unsent), (None, 0));
    assert_eq!(list_zones(EngineKind::Fake).unwrap(), [status.zone.unwrap()]);
}

#[test]
fn a_copy_deleted_elsewhere_is_in_the_status() {
    let _cloud = cloud();
    let a = Device::first();
    a.add("a", "A");
    assert_eq!(a.core.sync(), Outcome::Synced);
    let b = Device::joined();

    // «Turn off and delete the iCloud copy» on one device.
    let status = a.core.turn_off(true).unwrap();
    assert_eq!((status.phase, status.zone), (IcloudPhase::Off, None));
    assert!(list_zones(EngineKind::Fake).unwrap().is_empty());
    assert_eq!(a.titles(), ["A"], "the library stays on the device");
    // The other one stops and asks; it does not bring the copy back.
    assert_eq!(b.core.sync(), Outcome::Paused);
    let status = b.core.status();
    assert_eq!((status.pause, status.notices.clone()), (Some(IcloudPause::ZoneDeleted), vec![IcloudNotice::CopyGone]));
    assert!(list_zones(EngineKind::Fake).unwrap().is_empty());
    assert_eq!(b.core.turn_off(false).unwrap().phase, IcloudPhase::Off);

    // Deleted in the system's settings.
    let c = Device::first();
    c.add("c", "C");
    assert_eq!(c.core.sync(), Outcome::Synced);
    fake::delete_zone(&c.zone(), "purged");
    assert_eq!(c.core.sync(), Outcome::Paused);
    let status = c.core.status();
    assert_eq!((status.pause, status.notices.clone()), (Some(IcloudPause::ZonePurged), vec![IcloudNotice::CopyGone]));
    assert_eq!(c.titles(), ["C"]);
}

#[test]
fn a_copy_that_cannot_be_deleted_keeps_sync_on() {
    let _cloud = cloud();
    let a = Device::first();
    a.add("a", "A");
    assert_eq!(a.core.sync(), Outcome::Synced);
    let zone = a.zone();
    fake::set_zone_delete_fails(true);
    let refused = a.core.turn_off(true).unwrap_err();
    assert_eq!(refused.why, IcloudRefusal::Failed);
    assert!(refused.code.is_some(), "with iCloud's code");
    assert!(a.core.is_on());
    assert_eq!(list_zones(EngineKind::Fake).unwrap(), [zone]);
    fake::set_zone_delete_fails(false);
    assert_eq!(a.core.turn_off(true).unwrap().phase, IcloudPhase::Off);
    assert!(list_zones(EngineKind::Fake).unwrap().is_empty());
}

#[test]
fn a_move_only_an_update_can_follow_is_in_the_status() {
    let _cloud = cloud();
    let a = Device::first();
    a.add("a", "A");
    assert_eq!(a.core.sync(), Outcome::Synced);
    let zone = a.zone();
    // Another device closed the zone into a container this build does not list.
    let closed = LibraryState {
        closed: Some(Successor { zone: "library-0193a0c4-7b2e-7c3d-9e4f-0000000000cc".into(), container: Some("iCloud.app.koona.pin.next".into()), more: BTreeMap::new() }),
        ..LibraryState::default()
    };
    fake::put(&Record { zone: zone.clone(), name: "library".into(), kind: "Library".into(), version: MODEL, state: closed.encode(), system: None });
    assert_eq!(a.core.sync(), Outcome::Paused);
    let status = a.core.status();
    assert_eq!((status.phase, status.pause), (IcloudPhase::Paused, Some(IcloudPause::UpdateNeeded)));
    assert_eq!(status.notices, [IcloudNotice::UpdateNeeded]);
    assert_eq!(status.zone.as_deref(), Some(zone.as_str()), "the library stays where it is");
    assert_eq!(a.titles(), ["A"]);
}

#[test]
fn a_zone_that_asks_for_a_newer_build_is_in_the_status() {
    let _cloud = cloud();
    let a = Device::first();
    a.add("a", "A");
    assert_eq!(a.core.sync(), Outcome::Synced);
    let zone = a.zone();
    let asks = format!("{{\"v\":1,\"m\":{}}}", MODEL + 1);
    fake::put(&Record { zone: zone.clone(), name: "library".into(), kind: "Library".into(), version: MODEL + 1, state: deflate(&asks), system: None });
    a.add("b", "B");
    assert_eq!(a.core.sync(), Outcome::Paused);
    let status = a.core.status();
    assert_eq!((status.phase, status.pause), (IcloudPhase::Paused, Some(IcloudPause::UpdateNeeded)));
    assert!(status.notices.contains(&IcloudNotice::UpdateNeeded));
    assert!(fake::record(&zone, &a.uid("b")).is_none(), "nothing more goes into the zone");
    assert_eq!(a.titles(), ["A", "B"], "the library stays as it is");
}

#[test]
fn local_changes_do_not_go_into_a_zone_that_asks_for_a_newer_build_unseen() {
    let _cloud = cloud();
    let a = Device::first();
    a.add("a", "A");
    assert_eq!(a.core.sync(), Outcome::Synced);
    let zone = a.zone();
    let asks = format!("{{\"v\":1,\"m\":{}}}", MODEL + 1);
    fake::put(&Record { zone: zone.clone(), name: "library".into(), kind: "Library".into(), version: MODEL + 1, state: deflate(&asks), system: None });
    // An edit sends without a whole exchange: it still learns of the zone's record first.
    a.add("b", "B");
    assert_eq!(a.core.send(), Outcome::Paused);
    assert_eq!(a.core.status().pause, Some(IcloudPause::UpdateNeeded));
    assert!(fake::record(&zone, &a.uid("b")).is_none());
}

#[test]
fn local_changes_follow_a_library_that_moved_and_do_not_go_where_it_was() {
    let _cloud = cloud();
    let a = Device::first();
    a.add("a", "A");
    assert_eq!(a.core.sync(), Outcome::Synced);
    let old = a.zone();
    // Another device moved the library and closed the zone.
    let next = "library-0193a0c4-7b2e-7c3d-9e4f-0000000000bb";
    let library = |zone: &str, json: String| Record { zone: zone.into(), name: "library".into(), kind: "Library".into(), version: MODEL, state: deflate(&json), system: None };
    fake::put(&library(next, r#"{"v":1}"#.into()));
    fake::put(&library(&old, format!("{{\"v\":1,\"closed\":{{\"zone\":\"{next}\"}}}}")));
    a.add("b", "B");
    assert_eq!(a.core.send(), Outcome::Synced);
    assert_eq!(a.zone(), next);
    assert!(fake::record(next, &a.uid("b")).is_some());
    assert!(fake::record(&old, &a.uid("b")).is_none(), "nothing more went into the closed zone");
}

#[test]
fn a_blocked_move_and_records_of_a_newer_build_are_in_the_status() {
    let _cloud = cloud();
    let mut a = Device::first();
    a.add("a", "A");
    assert_eq!(a.core.sync(), Outcome::Synced);
    let zone = a.zone();

    // A record of a kind this build does not know is kept as it came.
    let unknown = Uuid::now_v7().to_string();
    fake::put(&Record { zone: zone.clone(), name: unknown.clone(), kind: "Mystery".into(), version: MODEL, state: b"of a newer build".to_vec(), system: None });
    assert_eq!(a.core.sync(), Outcome::Synced);
    let status = a.core.status();
    assert_eq!((status.kept, status.notices.clone()), (1, vec![IcloudNotice::NewerRecords]));
    assert_eq!(fake::record(&zone, &unknown).unwrap().state, b"of a newer build");

    // The zone's own record does not read (one that asks for a newer build pauses sync), and an
    // older zone of the same moment shows up: this build may not close its zone, so the move
    // waits.
    let library = |zone: &str, json: &str| Record { zone: zone.into(), name: "library".into(), kind: "Library".into(), version: MODEL + 1, state: deflate(json), system: None };
    fake::put(&library(&zone, r#"{"v":1,"closed":5,"plan":"of a newer build"}"#));
    assert_eq!(a.core.sync(), Outcome::Synced);
    assert_eq!(a.core.status().kept, 2);
    let older = "library-00000000-0000-7000-8000-000000000001";
    fake::put(&library(older, r#"{"v":1}"#));
    a.restart();
    a.add("b", "B");
    assert_eq!(a.core.sync(), Outcome::Synced, "only the move waits: sync goes on where it is");
    let status = a.core.status();
    assert_eq!((status.zone.as_deref(), status.moving_to.as_deref(), status.move_needs_update), (Some(zone.as_str()), Some(older), true));
    assert_eq!(status.pause, None);
    assert!(status.notices.contains(&IcloudNotice::MoveBlocked) && status.notices.contains(&IcloudNotice::NewerRecords));
    assert!(fake::record(&zone, &a.uid("b")).is_some());
}

#[test]
fn a_long_note_a_full_account_and_a_failure_are_in_the_status() {
    let _cloud = cloud();
    let a = Device::first();
    a.add("long", "A long note");
    a.add("short", "A short one");
    a.with(|conn| conn.execute("UPDATE bookmarks SET notes = ?1 WHERE url = 'https://example.com/long'", ["n".repeat(NOTE_CAP + 1)]).unwrap());
    assert_eq!(a.core.sync(), Outcome::Synced);
    let zone = a.zone();
    let status = a.core.status();
    assert_eq!((status.too_large.clone(), status.notices.clone()), (vec![a.uid("long")], vec![IcloudNotice::TooLarge]));
    assert!(fake::record(&zone, &a.uid("short")).is_some() && fake::record(&zone, &a.uid("long")).is_none());
    a.with(|conn| conn.execute("UPDATE bookmarks SET notes = 'short now' WHERE url = 'https://example.com/long'", []).unwrap());
    assert_eq!(a.core.sync(), Outcome::Synced);
    assert!(a.core.status().notices.is_empty() && fake::record(&zone, &a.uid("long")).is_some());

    // The account's storage is full: the change waits here and goes once there is room.
    fake::set_quota(Some(fake::stats()["storedBytes"].as_u64().unwrap() as usize + 10));
    a.add("more", "One more");
    a.core.sync();
    let status = a.core.status();
    assert!(status.quota_full && status.unsent == 1);
    assert_eq!(status.notices, [IcloudNotice::QuotaFull]);
    fake::set_quota(None);
    assert_eq!(a.core.sync(), Outcome::Synced);
    let status = a.core.status();
    assert!(!status.quota_full && status.unsent == 0 && status.notices.is_empty());

    // A rate limit: waiting, which is no failure.
    fake::set_rate_limited(true);
    a.add("limited", "Rate limited");
    a.core.sync();
    let status = a.core.status();
    assert_eq!((status.unsent, status.waiting), (1, 1));
    fake::set_rate_limited(false);
    assert_eq!(a.core.sync(), Outcome::Synced);
    assert_eq!(a.core.status().unsent, 0);
}

/// As two fresh installs meet: each library has the same starter links under its own uids, so
/// joining merges every one of them by its address, and what either adds afterwards still travels.
#[test]
fn two_fresh_libraries_with_the_same_starter_links_exchange_what_is_added() {
    let _cloud = cloud();
    let a = Device::new();
    for n in 1..=5 {
        a.add(&format!("starter-{n}"), "Starter");
    }
    a.core.turn_on(None).unwrap();
    a.add("from-a", "Added on A");
    assert_eq!(a.core.send(), Outcome::Synced);

    let b = Device::new();
    for n in 1..=5 {
        b.add(&format!("starter-{n}"), "Starter");
    }
    let zone = b.core.libraries().unwrap()[0].zone.clone();
    let status = b.core.turn_on(Some(zone)).unwrap();
    assert_eq!((status.unsent, status.inbox, status.kept, status.last_error.clone()), (0, 0, 0, None));
    assert_eq!(b.titles().len(), 6, "five starter links, merged, and A's bookmark: {:?}", b.dump());
    b.add("from-b", "Added on B");
    assert_eq!(b.core.send(), Outcome::Synced);

    assert_eq!(a.core.sync(), Outcome::Synced);
    settle(&[&a, &b]);
    assert_eq!(a.titles().len(), 7, "{:?}", a.dump());
    assert_eq!(a.dump(), b.dump());
}

/// The transport answers a fetch without running it, as a CKSyncEngine that syncs by itself does
/// once opened again on its saved state: nothing arrives, and that must not read as synced.
#[test]
fn a_fetch_that_does_not_run_is_a_failure_not_synced() {
    let _cloud = cloud();
    let a = Device::first();
    a.add("a", "A");
    assert_eq!(a.core.sync(), Outcome::Synced);
    let b = Device::joined();
    let synced = b.core.status().last_sync_at;
    a.add("new", "Added on A");
    assert_eq!(a.core.send(), Outcome::Synced);

    fake::set_fetches_nothing(true);
    assert_eq!(b.core.sync(), Outcome::Failed, "nothing came, so it is no clean round");
    let status = b.core.status();
    assert_eq!(status.last_error.as_deref(), Some(tauri_plugin_koona_icloud::driver::FETCH_NOT_RUN));
    assert_eq!(status.notices, [IcloudNotice::Failed]);
    assert_eq!(status.last_sync_at, synced, "the last sync stays the last real one");
    assert_eq!(b.core.sync_now().unwrap().last_error.as_deref(), Some("fetchNotRun"), "«Sync now» says so too");
    assert_eq!(b.titles(), ["A"]);

    // The transport runs again: what was waiting arrives, and the failure is gone.
    fake::set_fetches_nothing(false);
    assert_eq!(b.core.sync(), Outcome::Synced);
    let status = b.core.status();
    assert_eq!((status.last_error, status.notices.len()), (None, 0));
    assert!(status.last_sync_at > synced);
    assert_eq!(b.titles(), ["A", "Added on A"]);
}

// ── CloudKit's pushes ────────────────────────────────────────────────────────

/// A push asks for a whole sync and is answered as iOS wants it: new data only when changes of
/// another device arrived, no data when nothing came or there is nothing to sync, failed when the
/// exchange failed.
#[test]
fn a_push_is_answered_new_data_only_when_changes_arrived() {
    let _cloud = cloud();
    let a = Device::first();
    a.add("a", "A");
    assert_eq!(a.core.sync(), Outcome::Synced);
    let b = Device::joined();
    assert!(b.core.library_open());

    // Another device changed the zone: that is what CloudKit pushes.
    a.add("new", "Added on A");
    assert_eq!(a.core.send(), Outcome::Synced);
    assert_eq!(b.core.sync_answered(), (Outcome::Synced, Answer::NewData));
    assert_eq!(b.titles(), ["A", "Added on A"]);
    // A push with nothing new behind it (a change of B's own, or one fetched already).
    assert_eq!(b.core.sync_answered(), (Outcome::Synced, Answer::NoData));

    // The exchange failed: so is the push.
    a.retitle("new", "Edited on A");
    assert_eq!(a.core.send(), Outcome::Synced);
    fake::set_fetches_nothing(true);
    assert_eq!(b.core.sync_answered(), (Outcome::Failed, Answer::Failed));
    fake::set_fetches_nothing(false);
    assert_eq!(b.core.sync_answered(), (Outcome::Synced, Answer::NewData), "what waited arrives with the next push");

    // Nothing to sync is no failure: Supporter gone, or iCloud sync never turned on.
    b.allowed.store(false, Ordering::SeqCst);
    assert_eq!(b.core.sync_answered(), (Outcome::Blocked, Answer::NoData));
    assert_eq!(Device::new().core.sync_answered(), (Outcome::Off, Answer::NoData));
}
