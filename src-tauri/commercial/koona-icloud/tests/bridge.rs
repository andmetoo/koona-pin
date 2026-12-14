//! Koona Pin Commercial License (LICENSE-COMMERCIAL.md, see NOTICE.md in `commercial`).
//!
//! The bridge over the fake engine: the same Rust and C interface the App Store builds ship, with
//! CloudKit's contract in process behind it. macOS only (the fake is Swift); elsewhere this file
//! compiles to nothing.
#![cfg(target_os = "macos")]

use std::collections::BTreeMap;
use std::sync::{Arc, Mutex, MutexGuard};
use tauri_plugin_koona_icloud::fake;
use tauri_plugin_koona_icloud::{
    account_status, list_zones, AccountChange, AccountStatus, Engine, EngineKind, Event, FailureCode, Options, Record, Reply,
    ZoneDeletionReason,
};

/// The fake iCloud is one per process: tests take turns.
static CLOUD: Mutex<()> = Mutex::new(());

fn cloud() -> MutexGuard<'static, ()> {
    let guard = CLOUD.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    fake::reset();
    guard
}

const ZONE: &str = "library-0193a0c4-7b2e-7c3d-9e4f-000000000001";

/// What a device keeps: its library's records (with the system fields last seen), the engine's
/// state, and every event. A stand-in for the driver, only as smart as the tests need.
#[derive(Default)]
struct Kept {
    records: BTreeMap<String, Record>,
    state: Option<String>,
    events: Vec<Event>,
    /// Requeue every conflict on the server's system fields (the driver's join is the tests' own).
    requeue_conflicts: bool,
    /// Make the zone again and requeue after `zoneNotFound`.
    recreate_zone: bool,
    /// Names the provider gives no usable answer for (as a panicking handler does).
    unanswered: Vec<String>,
}

struct Device {
    kept: Arc<Mutex<Kept>>,
    engine: Option<Engine>,
}

impl Device {
    fn new() -> Device {
        Device { kept: Arc::default(), engine: None }
    }

    fn opened() -> Device {
        let mut device = Device::new();
        device.open(true);
        device
    }

    /// Opens the engine, with the state it last persisted or none (lost state).
    fn open(&mut self, with_state: bool) {
        self.engine = None;
        let state = if with_state { self.kept.lock().unwrap().state.clone() } else { None };
        let kept = self.kept.clone();
        let options = Options { engine: EngineKind::Fake, zone: ZONE.into(), state, manual: true };
        self.engine = Some(Engine::open(options, move |event| handle(&kept, event)).expect("the fake opens"));
    }

    fn engine(&self) -> &Engine {
        self.engine.as_ref().expect("open")
    }

    fn write(&self, name: &str, state: &str) {
        let mut kept = self.kept.lock().unwrap();
        let system = kept.records.get(name).and_then(|r| r.system.clone());
        kept.records.insert(
            name.into(),
            Record { zone: ZONE.into(), name: name.into(), kind: "Bookmark".into(), version: 1, state: state.as_bytes().to_vec(), system },
        );
    }

    fn save(&self, names: &[&str]) {
        let names: Vec<String> = names.iter().map(|n| n.to_string()).collect();
        self.engine().queue(&names).unwrap();
        self.engine().send().unwrap();
    }

    fn state_of(&self, name: &str) -> Option<String> {
        self.kept.lock().unwrap().records.get(name).map(|r| String::from_utf8(r.state.clone()).unwrap())
    }

    fn take_events(&self) -> Vec<Event> {
        std::mem::take(&mut self.kept.lock().unwrap().events)
    }

    fn set(&self, with: impl FnOnce(&mut Kept)) {
        with(&mut self.kept.lock().unwrap());
    }
}

fn handle(kept: &Mutex<Kept>, event: Event) -> Reply {
    let mut kept = kept.lock().unwrap();
    let reply = match &event {
        Event::State { state } => {
            kept.state = Some(state.clone());
            Reply::Nothing
        }
        Event::Record { name, .. } if kept.unanswered.contains(name) => Reply::Nothing,
        Event::Record { name, .. } => Reply::Record(kept.records.get(name).cloned()),
        Event::Fetched { modified, .. } => {
            for record in modified {
                kept.records.insert(record.name.clone(), record.clone());
            }
            Reply::Nothing
        }
        Event::Sent { saved, failed, .. } => {
            for saved in saved {
                if let Some(record) = kept.records.get_mut(&saved.name) {
                    record.system = Some(saved.system.clone());
                }
            }
            let mut requeue = vec![];
            let mut create_zone = false;
            for failure in failed {
                match &failure.code {
                    FailureCode::ServerRecordChanged if kept.requeue_conflicts => {
                        let server = failure.server.clone().expect("the server's record");
                        if let Some(record) = kept.records.get_mut(&failure.name) {
                            record.system = server.system;
                        }
                        requeue.push(failure.name.clone());
                    }
                    FailureCode::ZoneNotFound if kept.recreate_zone => {
                        create_zone = true;
                        requeue.push(failure.name.clone());
                    }
                    FailureCode::UnknownItem => {
                        if let Some(record) = kept.records.get_mut(&failure.name) {
                            record.system = None;
                        }
                        requeue.push(failure.name.clone());
                    }
                    _ => {}
                }
            }
            Reply::Sent { requeue, create_zone }
        }
        _ => Reply::Nothing,
    };
    kept.events.push(event);
    reply
}

fn sent_events(events: &[Event]) -> Vec<(usize, Vec<(String, FailureCode)>)> {
    events
        .iter()
        .filter_map(|e| match e {
            Event::Sent { saved, failed, .. } => Some((saved.len(), failed.iter().map(|f| (f.name.clone(), f.code.clone())).collect())),
            _ => None,
        })
        .collect()
}

fn fetched_pages(events: &[Event]) -> Vec<Vec<String>> {
    events
        .iter()
        .filter_map(|e| match e {
            Event::Fetched { modified, .. } => Some(modified.iter().map(|r| r.name.clone()).collect()),
            _ => None,
        })
        .collect()
}

fn accounts(events: &[Event]) -> Vec<AccountChange> {
    events.iter().filter_map(|e| if let Event::Account { change } = e { Some(*change) } else { None }).collect()
}

/// A device with the zone made and `names` saved.
fn device_with(names: &[&str]) -> Device {
    let device = Device::opened();
    device.engine().create_zone().unwrap();
    for name in names {
        device.write(name, &format!("{{\"title\":\"{name}\"}}"));
    }
    device.save(names);
    device
}

#[test]
fn a_saved_record_is_fetched_by_another_device() {
    let _cloud = cloud();
    let a = device_with(&["b1"]);
    let events = a.take_events();
    assert!(events.iter().any(|e| matches!(e, Event::SentDatabase { saved, .. } if saved == &vec![ZONE.to_string()])));
    assert_eq!(sent_events(&events), vec![(1, vec![])]);
    assert!(a.kept.lock().unwrap().records["b1"].system.is_some(), "the saved record's system fields are kept");
    assert_eq!(list_zones(EngineKind::Fake).unwrap(), vec![ZONE.to_string()]);

    let b = Device::opened();
    b.engine().fetch().unwrap();
    assert_eq!(b.state_of("b1").as_deref(), Some("{\"title\":\"b1\"}"));
    let record = b.kept.lock().unwrap().records["b1"].clone();
    assert_eq!((record.kind.as_str(), record.version, record.zone.as_str()), ("Bookmark", 1, ZONE));
    assert_eq!(record.system, a.kept.lock().unwrap().records["b1"].system, "both devices hold the same change tag");
    assert_eq!(fake::record(ZONE, "b1").unwrap().state, record.state);
}

#[test]
fn a_stale_save_fails_with_the_servers_record_and_goes_on_its_tag() {
    let _cloud = cloud();
    let a = device_with(&["b1"]);
    let b = Device::opened();
    b.engine().fetch().unwrap();
    b.write("b1", "{\"title\":\"renamed by B\"}");
    b.save(&["b1"]);

    // A edits on the change tag it saved with: the server has moved on.
    a.write("b1", "{\"note\":\"from A\"}");
    a.take_events();
    a.save(&["b1"]);
    let events = a.take_events();
    let failure = events
        .iter()
        .find_map(|e| match e {
            Event::Sent { failed, .. } => failed.first().cloned(),
            _ => None,
        })
        .expect("a failure");
    assert_eq!(failure.code, FailureCode::ServerRecordChanged);
    let server = failure.server.expect("the server's record comes with the failure");
    assert_eq!(server.state, b"{\"title\":\"renamed by B\"}");
    assert_eq!(server.system, b.kept.lock().unwrap().records["b1"].system);
    assert_eq!(fake::stats()["conflicts"], 1);

    // Requeued on the server's system fields, the save goes with the next send, not this one.
    a.set(|k| k.requeue_conflicts = true);
    a.save(&["b1"]);
    assert_eq!(sent_events(&a.take_events()), vec![(0, vec![("b1".into(), FailureCode::ServerRecordChanged)])]);
    a.engine().send().unwrap();
    assert_eq!(sent_events(&a.take_events()), vec![(1, vec![])]);
    assert_eq!(fake::record(ZONE, "b1").unwrap().state, b"{\"note\":\"from A\"}");
}

#[test]
fn pages_and_batches_hold_250_and_each_device_has_its_own_token() {
    let _cloud = cloud();
    let names: Vec<String> = (0..600).map(|i| format!("r{i:04}")).collect();
    let refs: Vec<&str> = names.iter().map(String::as_str).collect();
    let a = device_with(&refs);
    let batches = sent_events(&a.take_events());
    assert_eq!(batches.iter().map(|b| b.0).collect::<Vec<_>>(), vec![250, 250, 100]);
    assert_eq!(fake::stats()["saveRequests"], 3);

    let b = Device::opened();
    b.engine().fetch().unwrap();
    let pages = fetched_pages(&b.take_events());
    assert_eq!(pages.iter().map(Vec::len).collect::<Vec<_>>(), vec![250, 250, 100]);
    // Pages come in the server's order; within a page the order is shuffled.
    for (i, page) in pages.iter().enumerate() {
        let mut sorted = page.clone();
        sorted.sort();
        assert_eq!(sorted, names[i * 250..(i * 250 + page.len())].to_vec());
    }
    assert!(pages.iter().any(|page| page.windows(2).any(|w| w[0] > w[1])), "a page is shuffled");

    // Nothing twice; after five edits by A, B fetches those five only.
    b.engine().fetch().unwrap();
    assert!(fetched_pages(&b.take_events()).is_empty());
    for name in &refs[10..15] {
        a.write(name, "{\"edited\":true}");
    }
    a.save(&refs[10..15]);
    b.engine().fetch().unwrap();
    let mut got: Vec<String> = fetched_pages(&b.take_events()).concat();
    got.sort();
    assert_eq!(got, names[10..15].to_vec());

    // A third device has its own token and gets everything.
    let c = Device::opened();
    c.engine().fetch().unwrap();
    assert_eq!(fetched_pages(&c.take_events()).concat().len(), 600);
}

#[test]
fn a_full_account_refuses_the_save_and_keeps_nothing_pending() {
    let _cloud = cloud();
    let a = device_with(&["small"]);
    a.take_events();
    fake::set_quota(Some(100));
    a.write("big", &"x".repeat(200));
    a.save(&["big"]);
    assert_eq!(sent_events(&a.take_events()), vec![(0, vec![("big".into(), FailureCode::QuotaExceeded)])]);
    assert!(fake::record(ZONE, "big").is_none());
    // Not retried by the engine: the driver queues it again when it decides to.
    a.engine().send().unwrap();
    assert!(sent_events(&a.take_events()).is_empty());
    fake::set_quota(None);
    a.save(&["big"]);
    assert_eq!(sent_events(&a.take_events()), vec![(1, vec![])]);
}

#[test]
fn the_account_signs_out_signs_in_and_switches() {
    let _cloud = cloud();
    let a = Device::opened();
    assert_eq!(account_status(EngineKind::Fake).unwrap(), AccountStatus::Available);
    a.engine().fetch().unwrap();
    assert_eq!(accounts(&a.take_events()), vec![AccountChange::SignIn], "an engine with no state starts with signIn");
    a.engine().create_zone().unwrap();
    a.write("b1", "{}");
    a.save(&["b1"]);

    fake::set_account("noAccount", None);
    assert_eq!(account_status(EngineKind::Fake).unwrap(), AccountStatus::NoAccount);
    a.write("b2", "{}");
    a.engine().queue(&["b2".into()]).unwrap();
    let error = a.engine().send().unwrap_err();
    assert_eq!(error.code, "notAuthenticated");
    assert_eq!(accounts(&a.take_events()), vec![AccountChange::SignOut]);
    assert!(list_zones(EngineKind::Fake).unwrap().is_empty());

    fake::set_account("available", None);
    a.engine().send().unwrap();
    let events = a.take_events();
    assert_eq!(accounts(&events), vec![AccountChange::SignIn]);
    assert!(sent_events(&events).is_empty(), "a sign-out dropped the pending save");
    assert!(fake::record(ZONE, "b2").is_none());

    // Another person's account: another database, and the engine's state is dropped.
    fake::set_account("available", Some("user-2"));
    a.engine().fetch().unwrap();
    let events = a.take_events();
    assert_eq!(accounts(&events), vec![AccountChange::SwitchAccounts]);
    assert!(fetched_pages(&events).is_empty());
    assert!(list_zones(EngineKind::Fake).unwrap().is_empty());
    fake::set_account("available", Some("user-1"));
    assert_eq!(list_zones(EngineKind::Fake).unwrap(), vec![ZONE.to_string()]);
}

#[test]
fn a_deleted_zone_comes_with_its_reason() {
    for (reason, expected, failure) in [
        ("deleted", ZoneDeletionReason::Deleted, FailureCode::ZoneNotFound),
        ("purged", ZoneDeletionReason::Purged, FailureCode::UserDeletedZone),
        ("encryptedDataReset", ZoneDeletionReason::EncryptedDataReset, FailureCode::ZoneNotFound),
    ] {
        let _cloud = cloud();
        let a = device_with(&["b1"]);
        a.engine().fetch().unwrap();
        a.take_events();
        fake::delete_zone(ZONE, reason);
        a.engine().fetch().unwrap();
        let events = a.take_events();
        let deletion = events
            .iter()
            .find_map(|e| match e {
                Event::Database { deleted, .. } => deleted.first().cloned(),
                _ => None,
            })
            .unwrap_or_else(|| panic!("{reason}: a database event"));
        assert_eq!((deletion.zone.as_str(), deletion.reason), (ZONE, expected), "{reason}");
        // Reported once.
        a.engine().fetch().unwrap();
        assert!(!a.take_events().iter().any(|e| matches!(e, Event::Database { .. })), "{reason}");
        // A save into the gone zone fails.
        a.write("b1", "{\"again\":true}");
        a.save(&["b1"]);
        assert_eq!(sent_events(&a.take_events()), vec![(0, vec![("b1".into(), failure.clone())])], "{reason}");
    }
}

#[test]
fn a_zone_made_again_takes_the_record_without_its_old_tag() {
    let _cloud = cloud();
    let a = device_with(&["b1"]);
    fake::delete_zone(ZONE, "deleted");
    a.set(|k| k.recreate_zone = true);
    a.take_events();
    a.write("b1", "{\"again\":true}");
    a.save(&["b1"]);
    assert_eq!(sent_events(&a.take_events()), vec![(0, vec![("b1".into(), FailureCode::ZoneNotFound)])]);
    // The zone is made first; the record still carries the old zone's tag: unknownItem, then saved.
    a.engine().send().unwrap();
    let events = a.take_events();
    assert!(events.iter().any(|e| matches!(e, Event::SentDatabase { saved, .. } if saved.len() == 1)));
    assert_eq!(sent_events(&events), vec![(0, vec![("b1".into(), FailureCode::UnknownItem)])]);
    a.engine().send().unwrap();
    assert_eq!(sent_events(&a.take_events()), vec![(1, vec![])]);
    assert_eq!(fake::record(ZONE, "b1").unwrap().state, b"{\"again\":true}");
}

#[test]
fn a_restart_with_its_state_fetches_nothing_again_and_keeps_its_pending_saves() {
    let _cloud = cloud();
    let a = device_with(&["b1", "b2"]);
    let mut b = Device::opened();
    b.engine().fetch().unwrap();
    assert_eq!(fetched_pages(&b.take_events()).concat().len(), 2);
    b.write("b3", "{}");
    b.engine().queue(&["b3".into()]).unwrap();

    b.open(true);
    b.engine().fetch().unwrap();
    let events = b.take_events();
    assert!(fetched_pages(&events).is_empty(), "nothing fetched twice");
    assert!(accounts(&events).is_empty(), "no account change on a restart");
    b.engine().send().unwrap();
    assert_eq!(sent_events(&b.take_events()), vec![(1, vec![])], "the pending save survived the restart");
    drop(a);
}

#[test]
fn a_restart_without_state_fetches_everything_and_loses_its_pending_saves() {
    let _cloud = cloud();
    let _a = device_with(&["b1", "b2", "b3"]);
    let mut b = Device::opened();
    b.engine().fetch().unwrap();
    b.write("b4", "{}");
    b.engine().queue(&["b4".into()]).unwrap();
    b.take_events();

    b.open(false);
    b.engine().fetch().unwrap();
    let events = b.take_events();
    assert_eq!(accounts(&events), vec![AccountChange::SignIn]);
    assert_eq!(fetched_pages(&events).concat().len(), 3, "the whole zone again");
    b.engine().send().unwrap();
    assert!(sent_events(&b.take_events()).is_empty(), "lost state, lost pending saves: the driver queues them again");
}

#[test]
fn a_name_the_provider_has_nothing_for_is_dropped() {
    let _cloud = cloud();
    let a = device_with(&[]);
    a.take_events();
    a.save(&["missing"]);
    // A batch with nothing in it is not sent (as on the real container).
    assert!(sent_events(&a.take_events()).is_empty());
    assert!(a.engine().pending().unwrap().is_empty());
}

#[test]
fn no_usable_answer_keeps_the_save_pending_and_asks_once_per_send() {
    let _cloud = cloud();
    let a = device_with(&[]);
    a.write("later", "{}");
    a.set(|k| k.unanswered = vec!["later".into()]);
    a.save(&["later"]);
    let events = a.take_events();
    assert_eq!(events.iter().filter(|e| matches!(e, Event::Record { name, .. } if name == "later")).count(), 1);
    assert!(sent_events(&events).is_empty());
    assert_eq!(a.engine().pending().unwrap(), vec!["later".to_string()]);
    a.set(|k| k.unanswered.clear());
    a.engine().send().unwrap();
    assert_eq!(sent_events(&a.take_events()), vec![(1, vec![])]);
    assert!(a.engine().pending().unwrap().is_empty());
}

#[test]
fn a_closed_engine_keeps_its_pending_saves_in_its_state() {
    let _cloud = cloud();
    let mut a = device_with(&[]);
    a.write("kept", "{}");
    a.engine().queue(&["kept".to_string()]).unwrap();
    a.engine = None;
    a.take_events();
    a.open(true);
    assert_eq!(a.engine().pending().unwrap(), vec!["kept".to_string()]);
}

#[test]
fn a_record_another_device_put_arrives_with_its_kind_and_version() {
    let _cloud = cloud();
    let a = device_with(&[]);
    let system = fake::put(&Record {
        zone: ZONE.into(),
        name: "future".into(),
        kind: "Feed".into(),
        version: 42,
        state: vec![0, 159, 146, 150],
        system: None,
    });
    a.engine().fetch().unwrap();
    let record = a.kept.lock().unwrap().records["future"].clone();
    assert_eq!((record.kind.as_str(), record.version, record.state.as_slice()), ("Feed", 42, &[0u8, 159, 146, 150][..]));
    assert_eq!(record.system, Some(system));
}

#[test]
fn the_container_is_one_constant_and_an_engine_needs_a_zone() {
    let _cloud = cloud();
    assert_eq!(tauri_plugin_koona_icloud::container().unwrap(), "iCloud.app.koona.pin");
    let error = Engine::open(Options { engine: EngineKind::Fake, zone: String::new(), state: None, manual: true }, |_| Reply::Nothing)
        .err()
        .expect("a zone is needed");
    assert_eq!(error.code, "invalidArguments");
}

#[test]
fn a_saved_state_that_does_not_decode_fails_the_open() {
    let _cloud = cloud();
    for state in ["not base64 !", "bm90IGpzb24="] {
        let error = Engine::open(Options { engine: EngineKind::Fake, zone: ZONE.into(), state: Some(state.into()), manual: true }, |_| Reply::Nothing)
            .err()
            .expect("a bad state is refused");
        assert_eq!(error.code, "badState", "{state}");
    }
}

#[test]
fn deleting_a_zone_that_is_already_gone_succeeds() {
    let _cloud = cloud();
    let a = device_with(&["b1"]);
    for _ in 0..2 {
        a.engine().delete_zone().unwrap();
        a.engine().send().unwrap();
        // As on the real container: a second delete is reported as deleted too.
        assert!(a.take_events().iter().any(|e| matches!(e, Event::SentDatabase { deleted, failed, .. } if deleted == &vec![ZONE.to_string()] && failed.is_empty())));
    }
    assert!(list_zones(EngineKind::Fake).unwrap().is_empty());
}

#[test]
fn a_record_over_the_size_limit_fails_by_name_and_leaves() {
    let _cloud = cloud();
    let a = device_with(&[]);
    a.take_events();
    a.write("huge", &"x".repeat(1_200_000));
    a.save(&["huge"]);
    assert_eq!(sent_events(&a.take_events()), vec![(0, vec![("huge".to_string(), FailureCode::LimitExceeded)])]);
    assert!(a.engine().pending().unwrap().is_empty());
}

#[test]
fn a_zone_fetch_error_reads_as_fetch_failed() {
    let event: Event = serde_json::from_str(r#"{"event":"fetchFailed","zone":"library-x","code":"zoneNotFound"}"#).unwrap();
    assert!(matches!(event, Event::FetchFailed { zone, code: FailureCode::ZoneNotFound } if zone == "library-x"));
}

#[test]
fn a_save_the_engine_retries_comes_as_waiting_and_stays_pending() {
    let _cloud = cloud();
    let a = device_with(&[]);
    a.take_events();
    a.write("busy", "{}");
    fake::set_rate_limited(true);
    a.save(&["busy"]);
    let waiting: Vec<(String, FailureCode)> = a
        .take_events()
        .into_iter()
        .flat_map(|e| if let Event::Sent { waiting, failed, .. } = e { assert!(failed.is_empty()); waiting } else { vec![] })
        .map(|f| (f.name, f.code))
        .collect();
    assert_eq!(waiting, vec![("busy".to_string(), FailureCode::Other("requestRateLimited".into()))]);
    assert_eq!(a.engine().pending().unwrap(), vec!["busy".to_string()]);
    fake::set_rate_limited(false);
    a.engine().send().unwrap();
    assert_eq!(sent_events(&a.take_events()), vec![(1, vec![])]);
    assert!(a.engine().pending().unwrap().is_empty());
}
