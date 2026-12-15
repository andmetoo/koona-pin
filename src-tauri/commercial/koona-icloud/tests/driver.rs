//! Koona Pin Commercial License (LICENSE-COMMERCIAL.md, see NOTICE.md in `commercial`).
//!
//! The driver over the fake engine: real libraries of the sync engine (its own test libraries,
//! included by path), the shipped bridge, and CloudKit's contract in process behind it. macOS only
//! (the fake is Swift); elsewhere this file compiles to nothing.
//!
//! `PROPTEST_CASES=500 cargo test -p tauri-plugin-koona-icloud --release --test driver converge`
//! for a longer run of the convergence test.
#![cfg(target_os = "macos")]

#[path = "../../koona-sync/tests/integration/common.rs"]
mod common;
#[path = "../../koona-sync/tests/integration/ops.rs"]
mod ops;

use common::*;
use ops::{edit, op, Op};
use proptest::prelude::*;
use rusqlite::types::Value;
use rusqlite::Connection;
use std::io::{Read as _, Write as _};
use std::sync::{Arc, Mutex, MutexGuard};
use tauri_plugin_koona_icloud::codec::{self, State, MODEL, NOTE_CAP};
use tauri_plugin_koona_icloud::driver::{Config, Driver, Error, Notice, Pause, Start, Status, FETCH_NOT_RUN};
use tauri_plugin_koona_icloud::zone::{self, LibraryState};
use tauri_plugin_koona_icloud::{fake, list_zones, EngineKind, Record};
use uuid::Uuid;

/// The fake iCloud is one per process: tests take turns.
static CLOUD: Mutex<()> = Mutex::new(());

fn cloud() -> MutexGuard<'static, ()> {
    let guard = CLOUD.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    fake::reset();
    guard
}

fn uid(n: u128) -> Uuid {
    Uuid::from_u128(n)
}

fn inflate(bytes: &[u8]) -> String {
    let mut json = String::new();
    flate2::read::DeflateDecoder::new(bytes).read_to_string(&mut json).unwrap();
    json
}

fn deflate(json: &str) -> Vec<u8> {
    let mut encoder = flate2::write::DeflateEncoder::new(Vec::new(), flate2::Compression::default());
    encoder.write_all(json.as_bytes()).unwrap();
    encoder.finish().unwrap()
}

/// One device: a library of the engine and the driver over it.
struct Device {
    library: Arc<Mutex<Connection>>,
    driver: Driver,
    wall: u64,
    notices: Arc<Mutex<Vec<Notice>>>,
}

impl Device {
    fn new(n: u8) -> Device {
        let conn = library(replica_id(n));
        // Skewed clocks that collide, as in the engine's convergence tests.
        let wall = 1_760_000_000_000 + (u64::from(n) % 2) * 50;
        koona_sync::set_wall_clock(&conn, Some(wall)).unwrap();
        let library = Arc::new(Mutex::new(conn));
        let notices = Arc::new(Mutex::new(Vec::new()));
        let driver = Driver::open(library.clone(), config(&notices)).unwrap();
        Device { library, driver, wall, notices }
    }

    /// A device with sync on in a new zone and everything sent.
    fn first(n: u8) -> Device {
        let device = Device::new(n);
        device.driver.start(Start::New).unwrap();
        device.sync();
        device
    }

    /// A device that joins the account's only library.
    fn joined(n: u8) -> Device {
        let device = Device::new(n);
        let zones = device.driver.zones().unwrap();
        assert_eq!(zones.len(), 1, "{zones:?}");
        device.driver.start(Start::Join(zones[0].clone())).unwrap();
        device.sync();
        device
    }

    /// The library. Never held across a call of the driver: the driver takes the same lock.
    fn db(&self) -> MutexGuard<'_, Connection> {
        self.library.lock().unwrap()
    }

    fn tick(&mut self) {
        self.wall += 3;
        koona_sync::set_wall_clock(&self.db(), Some(self.wall)).unwrap();
    }

    fn sync(&self) -> Status {
        self.driver.sync().expect("a sync")
    }

    fn status(&self) -> Status {
        self.driver.status().unwrap()
    }

    fn zone(&self) -> String {
        self.status().zone.expect("sync is on")
    }

    /// The app quits and starts: a new driver over the same library, with the transport's saved
    /// state or without it (lost, or of a build that cannot read it).
    fn restart(&mut self, keep_state: bool) {
        self.driver.stop();
        if !keep_state {
            self.db().execute("DELETE FROM icloud_meta WHERE key = 'engine_state'", []).unwrap();
        }
        self.driver = Driver::open(self.library.clone(), config(&self.notices)).unwrap();
    }

    fn dump(&self) -> Vec<String> {
        dump(&self.db())
    }

    fn add(&self, n: u128, url: &str, title: &str) -> i64 {
        add_bookmark(&self.db(), uid(n), url, title).expect("a new address")
    }

    fn set(&self, id: i64, column: &str, value: Value) {
        set_bookmark(&self.db(), id, column, value);
    }

    fn id_of(&self, n: u128) -> i64 {
        one(&self.db(), &format!("SELECT id FROM bookmarks WHERE uid = '{}'", uid(n)))
    }

    fn count(&self, table: &str) -> i64 {
        one(&self.db(), &format!("SELECT count(*) FROM {table}"))
    }
}

fn config(notices: &Arc<Mutex<Vec<Notice>>>) -> Config {
    let notices = notices.clone();
    Config { engine: EngineKind::Fake, manual: true, notify: Some(Arc::new(move |notice| notices.lock().unwrap().push(notice))) }
}

/// Every device syncs until nothing moves; then all hold the same library and owe nothing.
fn settle(devices: &mut [Device]) {
    for round in 0.. {
        let before: Vec<_> = devices.iter().map(Device::dump).collect();
        let saved = fake::stats()["savedRecords"].as_i64();
        let mut owed = 0;
        for device in devices.iter_mut() {
            device.tick();
            let status = device.sync();
            owed += status.unsent + status.inbox;
        }
        let after: Vec<_> = devices.iter().map(Device::dump).collect();
        // A round in which nothing was saved to the zone either: every device has seen it all.
        if before == after && owed == 0 && saved == fake::stats()["savedRecords"].as_i64() {
            break;
        }
        assert!(round < 12, "no quiescence after {round} rounds");
    }
    for device in devices.iter() {
        check_invariants(&device.db());
    }
    let first = devices[0].dump();
    for (i, device) in devices.iter().enumerate().skip(1) {
        let other = device.dump();
        if other != first {
            let a: std::collections::BTreeSet<_> = first.iter().collect();
            let b: std::collections::BTreeSet<_> = other.iter().collect();
            panic!(
                "device 0 and {i} differ:\n only in 0: {:#?}\n only in {i}: {:#?}",
                a.difference(&b).collect::<Vec<_>>(),
                b.difference(&a).collect::<Vec<_>>()
            );
        }
    }
}

fn server(zone: &str, name: impl ToString) -> Option<Record> {
    fake::record(zone, &name.to_string())
}

fn server_json(zone: &str, name: impl ToString) -> String {
    inflate(&server(zone, name).expect("the zone has the record").state)
}

// The library through iCloud.

#[test]
fn a_library_reaches_a_second_device_and_edits_go_both_ways() {
    let _cloud = cloud();
    let a = Device::new(1);
    let work = add_collection(&a.db(), uid(5), "Work").unwrap();
    let id = a.add(10, "https://example.com/a", "A");
    a.set(id, "collection_id", Value::Integer(work));
    tag(&a.db(), id, uid(40), "rust");
    follow(&a.db(), uid(7), "https://example.com/feed.xml", Some("Feed"), "feeds").unwrap();
    let gone = a.add(11, "https://example.com/b", "B");
    let at = now(&a.db());
    a.set(gone, "deleted_at", Value::Text(at));
    purge(&a.db(), gone);
    assert_eq!(a.status(), Status::default(), "off until it is turned on");
    assert!(matches!(a.driver.sync(), Err(Error::Off)));

    a.driver.start(Start::New).unwrap();
    let status = a.sync();
    let zone = status.zone.clone().expect("a zone");
    assert!(zone::id_of(&zone).is_some(), "{zone}");
    assert_eq!(Status { zone: None, ..status }, Status::default(), "nothing owed");
    assert_eq!(list_zones(EngineKind::Fake).unwrap(), [zone.clone()]);
    // One record a kind, named by uid, with the kind and the writer's model beside the state.
    let record = server(&zone, uid(10)).unwrap();
    assert_eq!((record.kind.as_str(), record.version), ("Bookmark", MODEL));
    assert!(State::decode(&record.state).unwrap().links.contains_key(&uid(40).to_string()), "the tags travel in the bookmark");
    assert_eq!(server(&zone, uid(5)).unwrap().kind, "Collection");
    assert_eq!(server(&zone, uid(40)).unwrap().kind, "Tag");
    assert_eq!(server(&zone, uid(7)).unwrap().kind, "Feed");
    assert_eq!(server(&zone, "library").unwrap().kind, "Library");
    // A purge is a tombstone record, never a deletion.
    let tombstone = State::decode(&server(&zone, uid(11)).unwrap().state).unwrap();
    assert!(tombstone.gone.is_some() && tombstone.fields.is_empty());

    let b = Device::joined(2);
    assert_eq!(a.dump(), b.dump());
    assert!(b.notices.lock().unwrap().iter().any(|n| matches!(n, Notice::Applied(applied) if !applied.bookmark_ids.is_empty())));

    // Back: b edits, a gets it. A second sync of either sends nothing.
    b.set(b.id_of(10), "title", Value::Text("A, edited on b".into()));
    b.sync();
    a.sync();
    assert_eq!(one::<String>(&a.db(), "SELECT title FROM bookmarks"), "A, edited on b");
    let saved = fake::stats()["savedRecords"].as_i64().unwrap();
    a.sync();
    b.sync();
    assert_eq!(fake::stats()["savedRecords"].as_i64().unwrap(), saved, "nothing changed, nothing sent");
    let mut devices = [a, b];
    settle(&mut devices);
}

#[test]
fn two_edits_of_one_record_are_joined_on_the_conflict() {
    let _cloud = cloud();
    let mut a = Device::first(1);
    a.add(10, "https://example.com/a", "A");
    a.sync();
    let mut b = Device::joined(2);
    // Each changes another field without the other's change.
    a.tick();
    a.set(a.id_of(10), "title", Value::Text("title from a".into()));
    b.tick();
    b.set(b.id_of(10), "notes", Value::Text("notes from b".into()));
    b.driver.send().unwrap();
    // a saves on a stale change tag: the server's copy is joined in and the save goes again.
    a.driver.send().unwrap();
    assert!(fake::stats()["conflicts"].as_i64().unwrap() >= 1);
    let mut devices = [a, b];
    settle(&mut devices);
    assert_eq!(
        one::<String>(&devices[1].db(), "SELECT title || ' / ' || notes FROM bookmarks"),
        "title from a / notes from b"
    );
}

// The inbox.

/// A zone with one bookmark in a collection that the zone does not have yet, and the two records
/// as another device saved them.
fn zone_with_a_bookmark_before_its_collection() -> (String, Record) {
    let a = Device::first(1);
    let work = add_collection(&a.db(), uid(5), "Work").unwrap();
    let id = a.add(10, "https://example.com/a", "A");
    a.set(id, "collection_id", Value::Integer(work));
    tag(&a.db(), id, uid(40), "rust");
    a.sync();
    let from = a.zone();
    let zone = "library-0193a0c4-7b2e-7c3d-9e4f-0000000000aa".to_string();
    let moved = |name: Uuid| Record { zone: zone.clone(), system: None, ..server(&from, name).unwrap() };
    fake::put(&moved(uid(10)));
    fake::put(&moved(uid(40)));
    let collection = moved(uid(5));
    (zone, collection)
}

#[test]
fn a_record_waits_in_the_inbox_across_restarts_until_what_it_refers_to_arrives() {
    let _cloud = cloud();
    let (zone, collection) = zone_with_a_bookmark_before_its_collection();
    let mut b = Device::new(2);
    b.driver.start(Start::Join(zone.clone())).unwrap();
    let status = b.sync();
    assert_eq!((status.inbox, status.unsent), (1, 0), "the bookmark waits for its collection");
    assert_eq!((b.count("bookmarks"), b.count("tags")), (0, 1));

    // It waits across a restart with the transport's state (nothing is fetched again)…
    b.restart(true);
    assert_eq!(b.sync().inbox, 1);
    assert_eq!(b.count("bookmarks"), 0);
    // …and without it (everything is fetched again).
    b.restart(false);
    assert_eq!(b.sync().inbox, 1);
    b.restart(true);

    // The collection arrives alone: the waiting record is applied again and lands in it.
    fake::put(&collection);
    let status = b.sync();
    assert_eq!((status.inbox, status.unsent), (0, 0));
    assert_eq!(
        one::<String>(&b.db(), "SELECT b.title || ' in ' || c.name FROM bookmarks b JOIN collections c ON c.id = b.collection_id"),
        "A in Work"
    );
    assert_eq!(b.count("bookmark_tags"), 1);
    // Nothing of the waiting copy is kept once the library holds it all.
    assert_eq!(one::<i64>(&b.db(), "SELECT count(*) FROM icloud_records WHERE held IS NOT NULL"), 0);
}

#[test]
fn an_edit_of_a_waiting_record_does_not_take_away_what_the_zone_holds() {
    let _cloud = cloud();
    let (zone, collection) = zone_with_a_bookmark_before_its_collection();
    let before = State::decode(&server(&zone, uid(10)).unwrap().state).unwrap();
    // A child collection whose parent the zone does not have: it lands at the top level with a
    // placeholder for its parent.
    let a = Device::new(1);
    let parent = add_collection(&a.db(), uid(50), "Parent").unwrap();
    let child = add_collection(&a.db(), uid(51), "Child").unwrap();
    set_parent(&a.db(), child, Some(parent));
    let child_state = State::from_groups(&koona_sync::record_state(&a.db(), koona_sync::model::Entity::Collection, uid(51)).unwrap());
    fake::put(&Record { zone: zone.clone(), name: uid(51).to_string(), kind: "Collection".into(), version: MODEL, state: child_state.encode(), system: None });

    let mut b = Device::new(2);
    b.driver.start(Start::Join(zone.clone())).unwrap();
    assert_eq!(b.sync().inbox, 2);
    // b renames the child it holds only in part, and syncs: the save is its own change joined
    // with the copy that waits, so the zone still names the parent.
    b.tick();
    b.db().execute("UPDATE collections SET name = 'Renamed' WHERE uid = ?1", [uid(51).to_string()]).unwrap();
    let status = b.sync();
    assert_eq!((status.inbox, status.unsent), (2, 0));
    let saved = State::decode(&server(&zone, uid(51)).unwrap().state).unwrap();
    assert_eq!(saved.fields["name"].value.get(), "\"Renamed\"");
    assert_eq!(saved.fields["parent"], child_state.fields["parent"], "the parent is still there, with its clock");
    // The waiting bookmark was not sent at all: this device changed nothing of it.
    assert_eq!(State::decode(&server(&zone, uid(10)).unwrap().state).unwrap(), before);

    fake::put(&collection);
    fake::put(&Record {
        zone: zone.clone(),
        name: uid(50).to_string(),
        kind: "Collection".into(),
        version: MODEL,
        state: State::from_groups(&koona_sync::record_state(&a.db(), koona_sync::model::Entity::Collection, uid(50)).unwrap()).encode(),
        system: None,
    });
    assert_eq!(b.sync().inbox, 0);
    assert_eq!(
        one::<String>(&b.db(), "SELECT c.name || ' in ' || p.name FROM collections c JOIN collections p ON p.id = c.parent_id"),
        "Renamed in Parent"
    );
}

#[test]
fn a_record_that_arrives_a_page_before_what_it_refers_to_is_placed() {
    let _cloud = cloud();
    let a = Device::first(1);
    let work = add_collection(&a.db(), uid(5), "Work").unwrap();
    let id = a.add(10, "https://example.com/first", "First");
    a.set(id, "collection_id", Value::Integer(work));
    a.sync();
    // More than a page of other records, then the collection is saved again: a device that
    // fetches from the start gets the bookmark a page before its collection.
    for n in 0..260u128 {
        a.add(1000 + n, &format!("https://example.com/{n}"), "filler");
    }
    a.sync();
    a.db().execute("UPDATE collections SET color = 'green' WHERE id = ?1", [work]).unwrap();
    a.sync();
    let requests = fake::stats()["fetchRequests"].as_i64().unwrap();
    let b = Device::joined(2);
    assert!(fake::stats()["fetchRequests"].as_i64().unwrap() >= requests + 2, "two pages");
    let status = b.status();
    assert_eq!((status.inbox, status.unsent), (0, 0));
    assert_eq!(a.dump(), b.dump());
}

// Zones.

#[test]
fn of_two_zones_made_at_once_the_older_stays_and_the_other_device_moves_in() {
    let _cloud = cloud();
    let a = Device::new(1);
    a.add(10, "https://example.com/a", "A");
    a.add(30, "https://example.com/same", "on a");
    let b = Device::new(2);
    b.add(20, "https://example.com/same", "on b");
    b.add(21, "https://example.com/b", "B");
    // Neither sees a zone, so each makes one; a's is the older.
    a.driver.start(Start::New).unwrap();
    std::thread::sleep(std::time::Duration::from_millis(3));
    b.driver.start(Start::New).unwrap();
    let (zone_a, zone_b) = (a.zone(), b.zone());
    assert!(zone::id_of(&zone_a) < zone::id_of(&zone_b));
    b.sync();
    // A third device joins b's zone while it is the only one.
    let c = Device::joined(3);
    assert_eq!(c.zone(), zone_b);
    c.add(31, "https://example.com/c", "C");
    c.sync();

    a.sync();
    assert_eq!(a.zone(), zone_a, "the older zone stays where it is");
    // b sees the older zone: it closes its own, moves in, and brings its library.
    let status = b.sync();
    assert_eq!((status.zone.as_deref(), status.moving_to, status.unsent), (Some(zone_a.as_str()), None, 0));
    let closed = LibraryState::decode(&server(&zone_b, "library").unwrap().state).unwrap();
    assert_eq!(closed.closed.unwrap().zone, zone_a);
    assert!(server(&zone_a, uid(21)).is_some());
    // c was syncing into the closed zone: it reads the record and follows.
    assert_eq!(c.sync().zone.as_deref(), Some(zone_a.as_str()));
    let mut devices = [a, b, c];
    settle(&mut devices);
    assert_eq!(devices[0].count("bookmarks"), 4, "the same address saved twice is one bookmark");
    for device in &devices {
        assert_eq!(device.zone(), zone_a);
    }
    assert_eq!(LibraryState::decode(&server(&zone_a, "library").unwrap().state).unwrap().closed, None);
}

#[test]
fn a_zone_that_was_there_is_another_library() {
    let _cloud = cloud();
    let a = Device::first(1);
    a.add(10, "https://example.com/a", "A");
    a.sync();
    // b sees a's zone and still makes its own: two libraries in one account.
    let b = Device::new(2);
    assert_eq!(b.driver.zones().unwrap(), [a.zone()]);
    b.driver.start(Start::New).unwrap();
    b.add(20, "https://example.com/b", "B");
    b.sync();
    a.sync();
    assert_ne!(a.zone(), b.zone());
    assert_eq!((a.count("bookmarks"), b.count("bookmarks")), (1, 1));
    assert!(matches!(b.driver.start(Start::Join("library-nope".into())), Err(Error::NoSuchZone(_))));
}

#[test]
fn a_device_follows_a_closed_zone_and_stops_at_another_container() {
    let _cloud = cloud();
    let mut a = Device::first(1);
    a.add(10, "https://example.com/a", "A");
    a.sync();
    let old = a.zone();
    // Another device moved the library and closed the zone.
    let next = "library-0193a0c4-7b2e-7c3d-9e4f-0000000000bb".to_string();
    let library = |zone: &str, json: String| Record { zone: zone.into(), name: "library".into(), kind: "Library".into(), version: MODEL, state: deflate(&json), system: None };
    fake::put(&library(&next, "{\"v\":1}".into()));
    fake::put(&library(&old, format!("{{\"v\":1,\"closed\":{{\"zone\":\"{next}\"}}}}")));
    a.add(11, "https://example.com/unsent", "made before the move was seen");
    let status = a.sync();
    assert_eq!((status.zone.as_deref(), status.unsent), (Some(next.as_str()), 0));
    assert!(server(&next, uid(10)).is_some() && server(&next, uid(11)).is_some(), "the library went along");
    assert!(server(&old, uid(11)).is_none(), "nothing more went into the closed zone");

    // A zone closed into another container: only a newer build can follow.
    fake::put(&library(&next, "{\"v\":1,\"closed\":{\"zone\":\"library-0193a0c4-7b2e-7c3d-9e4f-0000000000cc\",\"container\":\"iCloud.app.koona.pin.next\"}}".into()));
    assert!(matches!(a.driver.sync(), Err(Error::Paused(Pause::UpdateNeeded))));
    assert_eq!(a.zone(), next);
    a.restart(true);
    assert_eq!(a.status().pause, Some(Pause::UpdateNeeded), "kept across a restart");
    assert!(matches!(a.driver.sync(), Err(Error::Paused(Pause::UpdateNeeded))), "this build still cannot reach it");

    // The update: a build whose container is the one the library moved to goes on by itself.
    let own = tauri_plugin_koona_icloud::container().unwrap();
    fake::put(&library("library-0193a0c4-7b2e-7c3d-9e4f-0000000000cc", "{\"v\":1}".into()));
    a.db().execute("UPDATE icloud_meta SET value = ?1 WHERE key = 'moving_container'", [&own]).unwrap();
    a.restart(true);
    let status = a.sync();
    assert_eq!(status.pause, None);
    assert_eq!(status.zone.as_deref(), Some("library-0193a0c4-7b2e-7c3d-9e4f-0000000000cc"));
}

#[test]
fn a_closed_zone_learned_from_a_conflict_on_its_record_is_followed() {
    let _cloud = cloud();
    let a = Device::first(1);
    a.add(10, "https://example.com/a", "A");
    a.sync();
    let old = a.zone();
    let next = "library-0193a0c4-7b2e-7c3d-9e4f-0000000000bb".to_string();
    let library = |zone: &str, json: String| Record { zone: zone.into(), name: "library".into(), kind: "Library".into(), version: MODEL, state: deflate(&json), system: None };
    fake::put(&library(&next, "{\"v\":1}".into()));
    fake::put(&library(&old, format!("{{\"v\":1,\"closed\":{{\"zone\":\"{next}\"}}}}")));
    // This device saves the zone's record on the tag it has, before it fetched the closed one.
    a.db().execute("UPDATE icloud_records SET flags = 1 WHERE name = 'library'", []).unwrap();
    a.driver.send().unwrap();
    assert_eq!(a.status().moving_to.as_deref(), Some(next.as_str()), "the conflict's copy says where the library went");
    assert_eq!(a.sync().zone.as_deref(), Some(next.as_str()));
}

// The account and the zone's fate.

#[test]
fn a_sign_out_pauses_and_the_same_account_goes_on() {
    let _cloud = cloud();
    let a = Device::first(1);
    a.add(10, "https://example.com/a", "A");
    a.sync();
    let zone = a.zone();
    fake::set_account("noAccount", None);
    assert!(matches!(a.driver.sync(), Err(Error::Cloud(error)) if error.code == "notAuthenticated"));
    assert_eq!(a.status().pause, Some(Pause::SignedOut));
    a.add(11, "https://example.com/offline", "made while signed out");
    assert!(matches!(a.driver.sync(), Err(Error::Paused(Pause::SignedOut))));

    // The same account is back: sync goes on by itself, and what was made meanwhile goes up.
    fake::set_account("available", None);
    let status = a.sync();
    assert_eq!((status.pause, status.unsent), (None, 0));
    assert!(server(&zone, uid(11)).is_some());
    let b = Device::joined(2);
    assert_eq!(a.dump(), b.dump());
}

#[test]
fn another_account_pauses_and_asks() {
    let _cloud = cloud();
    let mut a = Device::first(1);
    a.add(10, "https://example.com/a", "A");
    a.sync();
    let zone = a.zone();
    fake::set_account("available", Some("user-2"));
    a.add(11, "https://example.com/b", "B");
    assert!(matches!(a.driver.sync(), Err(Error::Paused(Pause::AccountSwitched))));
    assert!(list_zones(EngineKind::Fake).unwrap().is_empty(), "nothing went into the other account");
    // Still paused after a restart, and nothing of the library was touched.
    a.restart(true);
    assert_eq!(a.status().pause, Some(Pause::AccountSwitched));
    assert!(matches!(a.driver.sync(), Err(Error::Paused(Pause::AccountSwitched))));
    assert_eq!(a.count("bookmarks"), 2);
    // The copy is in the other account: this one cannot delete it, and does not say it did.
    assert!(matches!(a.driver.turn_off(true), Err(Error::Paused(Pause::AccountSwitched))));
    assert_eq!(a.status().zone.as_deref(), Some(zone.as_str()));

    // The person says: this library into this account.
    a.driver.start(Start::New).unwrap();
    let status = a.sync();
    let new_zone = status.zone.clone().unwrap();
    assert_ne!(new_zone, zone);
    assert_eq!((status.pause, status.unsent), (None, 0));
    assert!(server(&new_zone, uid(10)).is_some() && server(&new_zone, uid(11)).is_some());

    // Signed out, and then another account signs in: that is a switch too.
    fake::set_account("noAccount", None);
    assert!(a.driver.sync().is_err());
    assert_eq!(a.status().pause, Some(Pause::SignedOut));
    fake::set_account("available", Some("user-3"));
    assert!(matches!(a.driver.sync(), Err(Error::Paused(Pause::AccountSwitched))));
    assert!(list_zones(EngineKind::Fake).unwrap().is_empty());
}

#[test]
fn a_zone_the_person_purged_is_not_uploaded_again_by_itself() {
    let _cloud = cloud();
    let mut a = Device::first(1);
    a.add(10, "https://example.com/a", "A");
    a.sync();
    let zone = a.zone();
    fake::delete_zone(&zone, "purged");
    assert!(matches!(a.driver.sync(), Err(Error::Paused(Pause::ZonePurged))));
    a.add(11, "https://example.com/b", "B");
    assert!(matches!(a.driver.sync(), Err(Error::Paused(Pause::ZonePurged))));
    a.restart(true);
    assert!(matches!(a.driver.sync(), Err(Error::Paused(Pause::ZonePurged))));
    a.restart(false);
    assert!(matches!(a.driver.send(), Err(Error::Paused(Pause::ZonePurged))));
    assert!(list_zones(EngineKind::Fake).unwrap().is_empty(), "the zone was not made again");
    assert_eq!(a.count("bookmarks"), 2, "the library on the device is as it was");

    // Asked, the person turns it on again.
    a.driver.start(Start::New).unwrap();
    let status = a.sync();
    assert_eq!((status.pause, status.unsent), (None, 0));
    assert!(server(&status.zone.unwrap(), uid(11)).is_some());
}

#[test]
fn a_zone_deleted_from_another_device_pauses_this_one() {
    let _cloud = cloud();
    let a = Device::first(1);
    a.add(10, "https://example.com/a", "A");
    a.sync();
    let b = Device::joined(2);
    // "Turn off and delete the iCloud copy" on a.
    a.driver.turn_off(true).unwrap();
    assert_eq!(a.status(), Status::default());
    assert!(list_zones(EngineKind::Fake).unwrap().is_empty());
    assert_eq!(a.count("bookmarks"), 1, "the library stays on the device");
    b.add(20, "https://example.com/b", "B");
    assert!(matches!(b.driver.sync(), Err(Error::Paused(Pause::ZoneDeleted))));
    assert!(list_zones(EngineKind::Fake).unwrap().is_empty(), "b does not bring the copy back");
    // b turns it off too, without a copy to delete.
    b.driver.turn_off(false).unwrap();
    assert_eq!((b.status(), b.count("bookmarks")), (Status::default(), 2));
}

#[test]
fn a_copy_that_could_not_be_deleted_is_not_deleted_later_by_itself() {
    let _cloud = cloud();
    let a = Device::first(1);
    a.add(10, "https://example.com/a", "A");
    a.sync();
    let zone = a.zone();
    let b = Device::joined(2);
    fake::set_zone_delete_fails(true);
    assert!(matches!(a.driver.turn_off(true), Err(Error::Cloud(error)) if error.code == "networkFailure"));
    assert_eq!(a.status().zone.as_deref(), Some(zone.as_str()), "sync stays on");
    fake::set_zone_delete_fails(false);
    // The person goes on with sync: nothing deletes the zone behind their back.
    a.add(11, "https://example.com/b", "B");
    assert_eq!(a.sync().pause, None);
    assert_eq!(list_zones(EngineKind::Fake).unwrap(), [zone.clone()]);
    assert_eq!(b.sync().pause, None);
    assert_eq!(a.dump(), b.dump());
    // Asked again, it goes through.
    a.driver.turn_off(true).unwrap();
    assert!(list_zones(EngineKind::Fake).unwrap().is_empty());
}

#[test]
fn a_library_replaced_under_the_driver_has_sync_off_until_it_is_turned_on_again() {
    let _cloud = cloud();
    let mut a = Device::first(1);
    a.add(10, "https://example.com/a", "A");
    a.sync();
    let zone = a.zone();
    let b = Device::joined(2);
    b.add(20, "https://example.com/b", "B");
    b.sync();
    // A restore: the library is another one, and what iCloud sync kept went with the old one.
    a.db().execute_batch("DELETE FROM icloud_records; DELETE FROM icloud_meta;").unwrap();
    a.set(a.id_of(10), "title", Value::Text("from the restored copy".into()));
    let (saved, before) = (fake::stats()["savedRecords"].as_i64(), server(&zone, uid(10)).unwrap().state);

    // Nothing goes up and nothing comes down: the zone's newer state must not undo the restore.
    assert!(matches!(a.driver.sync(), Err(Error::Off)));
    assert!(matches!(a.driver.fetch(), Err(Error::Off)));
    assert!(matches!(a.driver.send(), Err(Error::Off)));
    assert_eq!(a.status(), Status::default());
    assert_eq!(a.count("bookmarks"), 1, "b's bookmark was not fetched");
    assert_eq!(fake::stats()["savedRecords"].as_i64(), saved, "nothing was sent");
    assert_eq!(server(&zone, uid(10)).unwrap().state, before, "the zone is as it was");
    assert_eq!(list_zones(EngineKind::Fake).unwrap(), [zone.clone()]);
    a.restart(true);
    assert_eq!(a.status(), Status::default(), "and after the next start");

    // The person turns it on again: the two become one.
    a.driver.start(Start::Join(zone.clone())).unwrap();
    let mut devices = [a, b];
    settle(&mut devices);
    assert_eq!(devices[0].count("bookmarks"), 2);
    assert!(server_json(&zone, uid(10)).contains("from the restored copy"));
}

#[test]
fn a_copy_in_another_account_is_not_said_to_be_deleted() {
    let _cloud = cloud();
    let a = Device::first(1);
    a.add(10, "https://example.com/a", "A");
    a.sync();
    let zone = a.zone();
    // Another account signs in, and "delete the copy" is the first thing asked.
    fake::set_account("available", Some("user-2"));
    assert!(matches!(a.driver.turn_off(true), Err(Error::Paused(Pause::AccountSwitched))));
    assert_eq!(a.status().zone.as_deref(), Some(zone.as_str()), "sync is not turned off");

    // Signed out, then another account: the pause is still the sign-out's when it is asked.
    let b = Device::new(2);
    fake::set_account("available", Some("user-1"));
    b.driver.start(Start::Join(zone.clone())).unwrap();
    b.sync();
    fake::set_account("noAccount", None);
    assert!(b.driver.sync().is_err());
    assert_eq!(b.status().pause, Some(Pause::SignedOut));
    assert!(matches!(b.driver.turn_off(true), Err(Error::Paused(Pause::SignedOut))));
    fake::set_account("available", Some("user-2"));
    assert!(matches!(b.driver.turn_off(true), Err(Error::Paused(Pause::AccountSwitched))));
    // The copy is where it was.
    fake::set_account("available", Some("user-1"));
    assert_eq!(list_zones(EngineKind::Fake).unwrap(), [zone]);
}

#[test]
fn after_a_reset_a_send_alone_fills_the_zone_again() {
    let _cloud = cloud();
    let mut a = Device::first(1);
    a.add(10, "https://example.com/a", "A");
    a.sync();
    let zone = a.zone();
    // The reset was heard of, and the app quit before it was acted on.
    fake::delete_zone(&zone, "encryptedDataReset");
    a.db().execute("INSERT INTO icloud_meta (key, value) VALUES ('reupload', '1')", []).unwrap();
    a.restart(true);
    a.driver.send().unwrap();
    assert!(server(&zone, uid(10)).is_some(), "everything goes up, not only the zone's record");
    assert_eq!(a.status().unsent, 0);
}

#[test]
fn a_send_into_a_zone_that_was_reset_learns_why_before_it_pauses() {
    let _cloud = cloud();
    let a = Device::first(1);
    a.add(10, "https://example.com/a", "A");
    a.sync();
    let zone = a.zone();
    fake::delete_zone(&zone, "encryptedDataReset");
    // A send comes first: the save finds no zone, which alone does not say why.
    a.add(11, "https://example.com/b", "B");
    a.driver.send().unwrap();
    let status = a.sync();
    assert_eq!((status.pause, status.unsent), (None, 0));
    assert!(server(&zone, uid(10)).is_some() && server(&zone, uid(11)).is_some());

    // A zone deleted from another device still pauses, when a send is what finds it gone.
    fake::delete_zone(&zone, "deleted");
    a.add(12, "https://example.com/c", "C");
    assert!(matches!(a.driver.send(), Err(Error::Paused(Pause::ZoneDeleted))));
}

#[test]
fn a_zone_whose_record_does_not_read_is_not_closed_by_this_one() {
    let _cloud = cloud();
    // An older zone appears after this device made its own: both were made at once.
    let mut a = Device::new(1);
    a.add(10, "https://example.com/a", "A");
    a.driver.start(Start::New).unwrap();
    let zone = a.zone();
    a.sync();
    let library = |zone: &str, json: &str| Record { zone: zone.into(), name: "library".into(), kind: "Library".into(), version: MODEL + 1, state: deflate(json), system: None };
    // Not a record that asks for a newer build (that one pauses sync): one that does not read.
    fake::put(&library(&zone, "{\"v\":1,\"closed\":5,\"plan\":\"of a newer build\"}"));
    let newer = server(&zone, "library").unwrap().state;
    assert_eq!(a.sync().kept, 1);
    let older = "library-00000000-0000-7000-8000-000000000001";
    fake::put(&library(older, "{\"v\":1}"));
    a.restart(false);
    // Only the move waits: the library goes on syncing where it is.
    a.add(11, "https://example.com/b", "B");
    let status = a.sync();
    assert_eq!((status.pause, status.kept, status.unsent), (None, 1, 0));
    assert_eq!((status.zone.as_deref(), status.moving_to.as_deref()), (Some(zone.as_str()), Some(older)));
    assert!(server(&zone, uid(11)).is_some());
    assert_eq!(server(&zone, "library").unwrap().state, newer, "and the record is as the newer build left it");
    assert!(status.move_needs_update);
    a.driver.fetch().unwrap();
    assert_eq!(a.status().pause, None);
    // What the zone lacks still goes up once, into the zone the library stays in.
    a.db().execute("INSERT INTO icloud_meta (key, value) VALUES ('upload_all', '1')", []).unwrap();
    a.sync();
    assert_eq!(one::<i64>(&a.db(), "SELECT count(*) FROM icloud_meta WHERE key = 'upload_all'"), 0);

    // The record is one this build reads: the zone is closed and the library moves.
    fake::put(&Record { version: MODEL, ..library(&zone, "{\"v\":1,\"plan\":\"of a newer build\"}") });
    let status = a.sync();
    assert_eq!((status.zone.as_deref(), status.moving_to, status.move_needs_update, status.unsent), (Some(older), None, false, 0));
    let closed = LibraryState::decode(&server(&zone, "library").unwrap().state).unwrap();
    assert_eq!(closed.closed.unwrap().zone, older);
    assert!(closed.sections.contains_key("plan"), "with what the newer build wrote");
    assert!(server(older, uid(10)).is_some() && server(older, uid(11)).is_some());
}

#[test]
fn a_new_librarys_first_send_makes_the_zone_and_fills_it() {
    let _cloud = cloud();
    let a = Device::new(1);
    a.add(10, "https://example.com/a", "A");
    a.driver.start(Start::New).unwrap();
    let zone = a.zone();
    // The zone's own record goes first and alone, into a zone that is not there yet: the zone
    // is made, and the record and everything else follow.
    while a.driver.send().unwrap() {}
    assert!(server(&zone, "library").is_some() && server(&zone, uid(10)).is_some());
    assert_eq!(a.status().unsent, 0);
}

#[test]
fn a_record_that_waits_and_was_lost_from_the_zone_goes_up_again_after_the_fetch() {
    let _cloud = cloud();
    let a = Device::first(1);
    a.add(10, "https://example.com/a", "A");
    a.sync();
    // Once more: the zone gives this device's own save back, and a record it gives is not lost.
    a.sync();
    let zone = a.zone();
    // As a fetch left it: the copy waits in the inbox (2), and the zone reported the record
    // deleted (16). The fetch that ends clean flags it to go up, on no change tag of a record
    // that is gone, and applying the inbox again keeps that.
    let held = server(&zone, uid(10)).unwrap().state;
    a.db().execute("UPDATE icloud_records SET flags = 18, held = ?1 WHERE name = ?2", rusqlite::params![held, uid(10).to_string()]).unwrap();
    a.driver.fetch().unwrap();
    let (flags, tagged): (i64, bool) = a.db().query_row("SELECT flags, system IS NOT NULL FROM icloud_records WHERE name = ?1", [uid(10).to_string()], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
    assert_eq!((flags & 1, flags & 16, tagged), (1, 0, false));
}

fn zone_record(zone: &str, json: String) -> Record {
    Record { zone: zone.into(), name: "library".into(), kind: "Library".into(), version: MODEL + 1, state: deflate(&json), system: None }
}

#[test]
fn a_zone_that_asks_for_a_newer_build_stops_this_one_until_the_update() {
    let _cloud = cloud();
    let mut a = Device::first(1);
    a.add(10, "https://example.com/a", "A");
    a.sync();
    let zone = a.zone();
    // A newer build changed what the zone holds and says so in the zone's own record.
    fake::put(&zone_record(&zone, format!("{{\"v\":1,\"m\":{},\"plan\":\"of a newer build\"}}", MODEL + 1)));
    let newer = server(&zone, "library").unwrap().state;
    a.add(11, "https://example.com/b", "made before the record was seen");
    assert!(matches!(a.driver.sync(), Err(Error::Paused(Pause::UpdateNeeded))));
    assert!(server(&zone, uid(11)).is_none(), "nothing more goes into the zone");
    assert_eq!(server(&zone, "library").unwrap().state, newer, "and its record is as the newer build left it");
    assert_eq!(a.count("bookmarks"), 2, "the library stays as it is");

    // Kept across a restart, with or without the transport's state, and by every call.
    a.restart(true);
    assert_eq!(a.status().pause, Some(Pause::UpdateNeeded));
    assert!(matches!(a.driver.send(), Err(Error::Paused(Pause::UpdateNeeded))));
    assert!(matches!(a.driver.fetch(), Err(Error::Paused(Pause::UpdateNeeded))));
    a.restart(false);
    assert!(matches!(a.driver.sync(), Err(Error::Paused(Pause::UpdateNeeded))));
    // Another pause that came and went does not open the zone again.
    a.db().execute("DELETE FROM icloud_meta WHERE key = 'pause'", []).unwrap();
    a.restart(true);
    assert!(matches!(a.driver.send(), Err(Error::Paused(Pause::UpdateNeeded))));
    assert!(server(&zone, uid(11)).is_none());

    // A newer layout of the record stops this build as well.
    let mut b = Device::first(2);
    let other = b.zone();
    fake::put(&zone_record(&other, "{\"v\":2}".into()));
    b.add(20, "https://example.com/c", "C");
    assert!(matches!(b.driver.sync(), Err(Error::Paused(Pause::UpdateNeeded))));
    assert!(server(&other, uid(20)).is_none());
    b.restart(true);
    assert!(matches!(b.driver.sync(), Err(Error::Paused(Pause::UpdateNeeded))));

    // The update: a build of the model the zone asks for goes on by itself, with what waited.
    // (Here the record is rewritten, kept and in the zone, as that build would read it.)
    let readable = format!("{{\"v\":1,\"m\":{MODEL},\"plan\":\"of a newer build\"}}");
    fake::put(&zone_record(&zone, readable.clone()));
    a.db().execute("UPDATE icloud_records SET held = ?1 WHERE name = 'library'", [deflate(&readable)]).unwrap();
    a.restart(true);
    let status = a.sync();
    assert_eq!((status.pause, status.kept, status.unsent), (None, 0, 0));
    assert!(server(&zone, uid(11)).is_some(), "what waited went up");
    assert_eq!(server_json(&zone, "library"), readable, "and the zone's record keeps what it asks for");
}

#[test]
fn a_conflict_on_the_zones_record_that_asks_for_a_newer_build_stops_this_one() {
    let _cloud = cloud();
    let a = Device::first(1);
    a.add(10, "https://example.com/a", "A");
    a.sync();
    let zone = a.zone();
    fake::put(&zone_record(&zone, format!("{{\"v\":1,\"m\":{}}}", MODEL + 1)));
    let newer = server(&zone, "library").unwrap().state;
    // This device saves the zone's record on the tag it has, before it fetched the newer one.
    a.db().execute("UPDATE icloud_records SET flags = 1 WHERE name = 'library'", []).unwrap();
    a.add(11, "https://example.com/b", "B");
    assert!(matches!(a.driver.send(), Err(Error::Paused(Pause::UpdateNeeded))));
    assert_eq!(a.status().pause, Some(Pause::UpdateNeeded));
    assert_eq!(server(&zone, "library").unwrap().state, newer);
    assert!(server(&zone, uid(11)).is_none(), "the zone's record went first, and nothing after it");
    assert!(matches!(a.driver.sync(), Err(Error::Paused(Pause::UpdateNeeded))));
}

#[test]
fn a_library_does_not_join_a_zone_that_asks_for_a_newer_build() {
    let _cloud = cloud();
    let a = Device::first(1);
    a.add(10, "https://example.com/a", "A");
    a.sync();
    let zone = a.zone();
    fake::put(&zone_record(&zone, format!("{{\"v\":1,\"m\":{}}}", MODEL + 1)));
    let mut b = Device::new(2);
    b.add(20, "https://example.com/b", "B");
    b.driver.start(Start::Join(zone.clone())).unwrap();
    assert!(matches!(b.driver.sync(), Err(Error::Paused(Pause::UpdateNeeded))));
    assert!(server(&zone, uid(20)).is_none(), "nothing of this library went into the zone");
    assert_eq!(b.status().unsent, 0, "and nothing was flagged to go: the zone was not read whole");
    assert_eq!(one::<i64>(&b.db(), "SELECT count(*) FROM icloud_meta WHERE key = 'upload_all'"), 1);
    // What the first fetch brought with the zone's record is in the library (each record says
    // itself whether this build may read it); the gate is on what this build writes.
    b.restart(true);
    assert!(matches!(b.driver.send(), Err(Error::Paused(Pause::UpdateNeeded))));
    assert!(server(&zone, uid(20)).is_none());
}

#[test]
fn after_an_encrypted_data_reset_everything_is_uploaded_again() {
    let _cloud = cloud();
    let a = Device::first(1);
    a.add(10, "https://example.com/a", "A");
    a.sync();
    let b = Device::joined(2);
    b.add(20, "https://example.com/b", "B");
    b.sync();
    let zone = a.zone();
    fake::delete_zone(&zone, "encryptedDataReset");
    assert!(list_zones(EngineKind::Fake).unwrap().is_empty());
    // b has both records; a never fetched b's. Each puts back what it has, and they meet again.
    let status = b.sync();
    assert_eq!((status.pause, status.unsent, status.zone.as_deref()), (None, 0, Some(zone.as_str())));
    assert!(server(&zone, uid(10)).is_some() && server(&zone, uid(20)).is_some() && server(&zone, "library").is_some());
    let mut devices = [a, b];
    settle(&mut devices);
    assert_eq!(devices[0].count("bookmarks"), 2);
}

// Limits.

#[test]
fn a_record_too_large_to_send_is_reported_and_goes_once_it_fits() {
    let _cloud = cloud();
    let a = Device::first(1);
    let id = a.add(10, "https://example.com/long", "A long note");
    a.add(11, "https://example.com/short", "A short one");
    a.set(id, "notes", Value::Text("n".repeat(NOTE_CAP + 1)));
    let status = a.sync();
    let zone = a.zone();
    assert_eq!(status.too_large, [uid(10).to_string()], "reported by name");
    assert_eq!(status.unsent, 0);
    assert!(server(&zone, uid(10)).is_none(), "never sent to be refused");
    assert!(server(&zone, uid(11)).is_some(), "the others go");
    assert_eq!(a.sync().too_large, [uid(10).to_string()], "still reported, never dropped");

    a.set(id, "notes", Value::Text("n".repeat(NOTE_CAP)));
    let status = a.sync();
    assert!(status.too_large.is_empty() && status.unsent == 0);
    assert!(server(&zone, uid(10)).is_some());

    // A state over the limit without a long note (text that does not deflate).
    let mut seed = 0x9E37_79B9_7F4A_7C15u64;
    let mut noise = String::new();
    while noise.len() < 3 * codec::STATE_CAP {
        seed ^= seed << 13;
        seed ^= seed >> 7;
        seed ^= seed << 17;
        noise.push_str(&format!("{seed:016x}"));
    }
    let (first, rest) = noise.split_at(noise.len() / 4);
    a.set(id, "notes", Value::Text(first[..NOTE_CAP.min(first.len())].into()));
    for (column, part) in ["title", "description", "image_url"].iter().zip(rest.as_bytes().chunks(rest.len() / 3)) {
        a.set(id, column, Value::Text(String::from_utf8(part.to_vec()).unwrap()));
    }
    let before = server_json(&zone, uid(10));
    assert_eq!(a.sync().too_large, [uid(10).to_string()]);
    assert_eq!(server_json(&zone, uid(10)), before);
}

#[test]
fn a_full_account_and_a_rate_limit_are_shown_and_sent_later() {
    let _cloud = cloud();
    let a = Device::first(1);
    a.add(10, "https://example.com/a", "A");
    a.sync();
    let zone = a.zone();
    fake::set_quota(Some(fake::stats()["storedBytes"].as_u64().unwrap() as usize + 10));
    a.add(11, "https://example.com/b", "B");
    let status = a.sync();
    assert!(status.quota_full);
    assert_eq!((status.unsent, status.waiting), (1, 0));
    assert!(server(&zone, uid(11)).is_none());
    fake::set_quota(None);
    let status = a.sync();
    assert!(!status.quota_full && status.unsent == 0);
    assert!(server(&zone, uid(11)).is_some());

    fake::set_rate_limited(true);
    a.add(12, "https://example.com/c", "C");
    let status = a.sync();
    assert_eq!((status.unsent, status.waiting), (1, 1), "waiting, not done");
    fake::set_rate_limited(false);
    let status = a.sync();
    assert_eq!((status.unsent, status.waiting), (0, 0));
    assert!(server(&zone, uid(12)).is_some());
}

#[test]
fn a_fetch_the_transport_does_not_run_fails_and_the_engine_opens_again() {
    let _cloud = cloud();
    let a = Device::first(1);
    a.add(10, "https://example.com/a", "A");
    a.sync();
    let b = Device::joined(2);
    a.add(11, "https://example.com/b", "B");
    a.sync();
    fake::set_fetches_nothing(true);
    // Nothing reported, not even the transport's state: the fetch did not run.
    assert!(matches!(b.driver.fetch(), Err(Error::Cloud(error)) if error.code == FETCH_NOT_RUN));
    assert!(matches!(b.driver.sync(), Err(Error::Cloud(error)) if error.code == FETCH_NOT_RUN));
    assert_eq!(b.status().last_error.as_deref(), Some(FETCH_NOT_RUN));
    assert_eq!(b.count("bookmarks"), 1);
    fake::set_fetches_nothing(false);
    let status = b.sync();
    assert_eq!((status.last_error, status.unsent), (None, 0));
    assert_eq!(a.dump(), b.dump());
}

#[test]
fn a_lost_or_unreadable_transport_state_starts_over_without_losing_a_change() {
    let _cloud = cloud();
    let mut a = Device::first(1);
    a.add(10, "https://example.com/a", "A");
    a.sync();
    let zone = a.zone();
    fake::set_rate_limited(true);
    a.add(11, "https://example.com/b", "B");
    assert_eq!(a.sync().unsent, 1);
    fake::set_rate_limited(false);
    // The pending save was in the transport's state, which is now lost.
    a.restart(false);
    assert_eq!(a.sync().unsent, 0);
    assert!(server(&zone, uid(11)).is_some());

    a.add(12, "https://example.com/c", "C");
    a.driver.stop();
    a.db().execute("UPDATE icloud_meta SET value = 'not a state' WHERE key = 'engine_state'", []).unwrap();
    assert_eq!(a.sync().unsent, 0);
    assert!(server(&zone, uid(12)).is_some());
    let b = Device::joined(2);
    assert_eq!(a.dump(), b.dump());
}

// Builds of different ages.

/// The zone's copy of a record as a newer build would have left it: `edit` changes its JSON.
fn rewrite(zone: &str, name: Uuid, version: i64, edit: impl FnOnce(&mut serde_json::Map<String, serde_json::Value>)) -> Record {
    let old = server(zone, name).unwrap();
    let mut json: serde_json::Map<String, serde_json::Value> = serde_json::from_str(&inflate(&old.state)).unwrap();
    edit(&mut json);
    let record = Record { version, state: deflate(&serde_json::to_string(&json).unwrap()), ..old };
    fake::put(&record);
    record
}

#[test]
fn what_a_newer_build_wrote_survives_this_builds_edit() {
    let _cloud = cloud();
    let a = Device::first(1);
    a.add(10, "https://example.com/a", "A");
    a.sync();
    let zone = a.zone();
    // A newer build adds a field this one has no column for, and a section it has no name for.
    rewrite(&zone, uid(10), MODEL + 1, |json| {
        let clock = json["f"]["title"].as_array().unwrap()[1..].to_vec();
        let mut entry = vec![serde_json::json!({"stars": 5, "why": [1.5, "x"]})];
        entry.extend(clock);
        json["f"].as_object_mut().unwrap().insert("rating".into(), entry.into());
        json.insert("highlights".into(), serde_json::json!([{"at": 12, "text": "kept"}]));
        // And something after the clock of a field this build does know.
        json["f"]["url"].as_array_mut().unwrap().push(serde_json::json!({"by": "newer"}));
    });
    let status = a.sync();
    assert_eq!((status.kept, status.unsent), (0, 0), "read and joined, nothing to send");

    a.set(a.id_of(10), "title", Value::Text("edited by the older build".into()));
    a.sync();
    let record = server(&zone, uid(10)).unwrap();
    assert_eq!(record.version, MODEL, "the writer's model");
    let json = inflate(&record.state);
    assert!(json.contains("\"rating\":[{\"stars\":5,\"why\":[1.5,\"x\"]},"), "{json}");
    assert!(json.contains("\"highlights\":[{\"at\":12,\"text\":\"kept\"}]"), "{json}");
    assert!(json.contains(",{\"by\":\"newer\"}]"), "what follows a known field's clock stays with it: {json}");
    assert!(json.contains("edited by the older build"));

    // A device that joins later keeps them too, and sends them on with its own edit.
    let b = Device::joined(2);
    b.set(b.id_of(10), "is_favorite", Value::Integer(1));
    b.sync();
    let json = server_json(&zone, uid(10));
    assert!(json.contains("\"rating\":[{\"stars\":5,\"why\":[1.5,\"x\"]},") && json.contains("\"highlights\":"), "{json}");
    assert!(json.contains(",{\"by\":\"newer\"}]"), "{json}");
    a.sync();
    assert_eq!(a.dump(), b.dump());
}

#[test]
fn what_an_older_build_kept_is_read_by_the_update_even_if_its_first_runs_reach_nothing() {
    let _cloud = cloud();
    let a = Device::first(1);
    a.add(10, "https://example.com/a", "A");
    a.sync();
    let zone = a.zone();
    let mut b = Device::joined(2);
    // As an older build left it: the record kept whole, the model it last read with noted.
    let held = server(&zone, uid(10)).unwrap().state;
    b.db().execute("UPDATE icloud_records SET flags = 4, held = ?1 WHERE name = ?2", rusqlite::params![held, uid(10).to_string()]).unwrap();
    b.db().execute("INSERT INTO icloud_meta (key, value) VALUES ('model', ?1) ON CONFLICT (key) DO UPDATE SET value = excluded.value", [(MODEL - 1).to_string()]).unwrap();
    // The update starts twice without a sync (offline, or quit at once).
    b.restart(true);
    assert_eq!(b.status().kept, 1);
    b.restart(true);
    assert_eq!(b.sync().kept, 0, "read again by the first sync that runs");
}

#[test]
fn a_library_that_became_another_replica_still_sends_its_changes() {
    let _cloud = cloud();
    let a = Device::first(1);
    a.add(10, "https://example.com/a", "A");
    a.sync();
    let zone = a.zone();
    // Nothing more is on its way from the zone that would have the record sent for another reason.
    a.sync();
    // As after a restore: the counter of what was flagged belongs to a replica this library no
    // longer is, and is far ahead of the new one's.
    a.db()
        .execute_batch(&format!(
            "UPDATE icloud_meta SET value = '1000000' WHERE key = 'queued';
             UPDATE icloud_meta SET value = '{}' WHERE key = 'queued_by';",
            uid(999)
        ))
        .unwrap();
    a.set(a.id_of(10), "title", Value::Text("after the restore".into()));
    assert_eq!(a.sync().unsent, 0);
    assert!(server_json(&zone, uid(10)).contains("after the restore"));
}

#[test]
fn a_record_for_a_newer_model_is_kept_whole_and_never_written_over() {
    let _cloud = cloud();
    let mut a = Device::first(1);
    a.add(10, "https://example.com/a", "A");
    a.sync();
    let zone = a.zone();
    // A newer build marks the record: only a build of its model may change it.
    let marked = rewrite(&zone, uid(10), MODEL + 1, |json| {
        json.insert("m".into(), (MODEL + 1).into());
        json["f"]["title"].as_array_mut().unwrap()[0] = "a title read differently".into();
    });
    let status = a.sync();
    assert_eq!((status.kept, status.unsent), (1, 0));
    assert_eq!(one::<String>(&a.db(), "SELECT title FROM bookmarks"), "A", "none of it is applied");

    // This build's own edit of it stays on the device.
    a.set(a.id_of(10), "notes", Value::Text("my notes".into()));
    let status = a.sync();
    assert_eq!((status.kept, status.unsent), (1, 0));
    assert_eq!(server(&zone, uid(10)).unwrap().state, marked.state, "byte for byte as the newer build left it");
    a.restart(false);
    a.sync();
    assert_eq!(server(&zone, uid(10)).unwrap().state, marked.state);

    // A kind this build does not know is kept the same way.
    let unknown = Record { zone: zone.clone(), name: uid(77).to_string(), kind: "Highlight".into(), version: MODEL + 1, state: deflate("{\"v\":1,\"text\":\"x\"}"), system: None };
    fake::put(&unknown);
    let garbage = Record { zone: zone.clone(), name: uid(78).to_string(), kind: "Bookmark".into(), version: MODEL, state: b"not deflate".to_vec(), system: None };
    fake::put(&garbage);
    assert_eq!(a.sync().kept, 3, "and so is one that does not read at all");

    // The library moves to another zone (here: the encrypted data was reset): what is kept
    // goes along as it came.
    fake::delete_zone(&zone, "encryptedDataReset");
    let status = a.sync();
    assert_eq!(status.unsent, 0);
    let again = server(&zone, uid(77)).expect("the unknown kind is uploaded again");
    assert_eq!((again.kind.as_str(), again.version, &again.state), ("Highlight", MODEL + 1, &unknown.state));
    assert_eq!(server(&zone, uid(10)).unwrap().state, marked.state);
}

#[test]
fn bad_data_in_a_known_record_does_not_stop_the_rest() {
    let _cloud = cloud();
    let a = Device::first(1);
    a.add(10, "https://example.com/a", "A");
    a.sync();
    let zone = a.zone();
    // Values no field takes, a tag that is not a uid, a record whose name is not one.
    rewrite(&zone, uid(10), MODEL, |json| {
        let fields = json["f"].as_object_mut().unwrap();
        for (name, value) in [("reading_progress", serde_json::json!(7.5)), ("is_favorite", serde_json::json!("yes")), ("url", serde_json::Value::Null)] {
            let entry = fields[name].as_array_mut().unwrap();
            entry[0] = value;
            entry[1] = (entry[1].as_u64().unwrap() + 1_000_000).into();
        }
        let clock = fields["title"].as_array().unwrap()[1..].to_vec();
        let mut link = vec![serde_json::json!("maybe")];
        link.extend(clock);
        json.insert("l".into(), serde_json::json!({ "not a uid": link }));
    });
    fake::put(&Record { zone: zone.clone(), name: "not-a-uid".into(), kind: "Tag".into(), version: MODEL, state: deflate("{\"v\":1}"), system: None });
    let b = Device::new(2);
    b.driver.start(Start::Join(zone.clone())).unwrap();
    let status = b.sync();
    assert_eq!(status.kept, 1, "the record with a bad name");
    a.sync();
    check_invariants(&a.db());
    assert_eq!(one::<String>(&a.db(), "SELECT url FROM bookmarks"), "https://example.com/a");
}

// Convergence.

#[derive(Debug, Clone)]
enum Step {
    Edit { device: usize, op: Op },
    /// A whole sync, or only one half of one.
    Sync { device: usize },
    Fetch { device: usize },
    Send { device: usize },
    /// The app quits and starts, with the transport's saved state or without it.
    Restart { device: usize, keep_state: bool },
    /// Every save fails with a rate limit and stays pending, or goes through again.
    RateLimit { on: bool },
    /// Time passes on one device's wall clock, or runs back.
    Clock { device: usize, ms: i64 },
}

fn steps(devices: usize) -> impl Strategy<Value = Vec<Step>> {
    let step = prop_oneof![
        8 => (0..devices, op()).prop_map(|(device, op)| Step::Edit { device, op }),
        2 => (0..devices).prop_map(|device| Step::Sync { device }),
        2 => (0..devices).prop_map(|device| Step::Fetch { device }),
        3 => (0..devices).prop_map(|device| Step::Send { device }),
        1 => (0..devices, any::<bool>()).prop_map(|(device, keep_state)| Step::Restart { device, keep_state }),
        1 => any::<bool>().prop_map(|on| Step::RateLimit { on }),
        1 => (0..devices, -3_000i64..20_000).prop_map(|(device, ms)| Step::Clock { device, ms }),
    ];
    prop::collection::vec(step, 1..60)
}

fn run(count: usize, steps: &[Step]) {
    fake::reset();
    // Each device has edits of its own before sync is turned on; the first makes the zone.
    let mut devices: Vec<Device> = (0..count).map(|i| Device::new(i as u8 + 1)).collect();
    let mut serial = 0;
    devices[0].driver.start(Start::New).unwrap();
    devices[0].sync();
    for device in &devices[1..] {
        let zones = device.driver.zones().unwrap();
        device.driver.start(Start::Join(zones[0].clone())).unwrap();
    }
    for step in steps {
        match step {
            Step::Edit { device, op } => {
                devices[*device].tick();
                edit(&devices[*device].db(), op, &mut serial);
            }
            Step::Sync { device } => {
                devices[*device].tick();
                devices[*device].sync();
            }
            Step::Fetch { device } => {
                devices[*device].tick();
                devices[*device].driver.fetch().expect("a fetch");
            }
            Step::Send { device } => {
                devices[*device].tick();
                devices[*device].driver.send().expect("a send");
            }
            Step::Restart { device, keep_state } => devices[*device].restart(*keep_state),
            Step::RateLimit { on } => fake::set_rate_limited(*on),
            Step::Clock { device, ms } => {
                let d = &mut devices[*device];
                d.wall = (d.wall as i64 + ms) as u64;
                koona_sync::set_wall_clock(&d.db(), Some(d.wall)).unwrap();
            }
        }
        for device in &devices {
            check_invariants(&device.db());
        }
    }
    fake::set_rate_limited(false);
    settle(&mut devices);
    // The zone holds what the libraries hold: a device that starts from nothing gets the same.
    let fresh = Device::joined(count as u8 + 1);
    assert_eq!(fresh.dump(), devices[0].dump(), "a new device gets the same library from the zone");
    assert_eq!(fresh.status().inbox, 0);
}

fn cases() -> u32 {
    let default = if cfg!(debug_assertions) { 48 } else { 200 };
    std::env::var("PROPTEST_CASES").ok().and_then(|v| v.parse().ok()).unwrap_or(default)
}

proptest! {
    #![proptest_config(ProptestConfig { cases: cases(), max_shrink_iters: 2_000, ..ProptestConfig::default() })]

    #[test]
    fn three_devices_converge_through_icloud(steps in steps(3)) {
        let _cloud = CLOUD.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        run(3, &steps);
    }
}
