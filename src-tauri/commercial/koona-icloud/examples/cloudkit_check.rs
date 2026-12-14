//! Koona Pin Commercial License (LICENSE-COMMERCIAL.md, see NOTICE.md in `commercial`).
//!
//! The bridge against the real container, in its Development environment, run by hand inside a
//! signed app bundle (`scripts/cloudkit-check.sh`): CloudKit kills an unsigned binary. It checks the
//! contract the driver relies on and records how CKSyncEngine really behaves where the fake makes
//! the same promise (README.md, "What the fake does like CloudKit"). Engines take turns, one at a
//! time, in a zone made for the run and deleted at its end.
//!
//! Lines start with `pass`, `FAIL` or `seen` (an observed behaviour); the last line is
//! `result: ok` or `result: failed`.
//!
//! Examples get the crate's dev-dependencies, so this binary also contains the fake engine; it
//! never reaches it (every call here names `EngineKind::CloudKit`).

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
    use std::collections::BTreeMap;
    use std::sync::{Arc, Mutex};
    use tauri_plugin_koona_icloud::{
        account_status, container, list_zones, AccountStatus, Engine, EngineKind, Event, FailureCode, Options, Record, Reply,
    };

    /// How the provider answers for a name.
    #[derive(Clone, Copy, PartialEq)]
    enum Answer {
        Send,
        Drop,
        /// No usable answer (as a panicking handler gives).
        Nothing,
    }

    #[derive(Default)]
    struct Kept {
        records: BTreeMap<String, Record>,
        answers: BTreeMap<String, Answer>,
        state: Option<String>,
        events: Vec<Event>,
    }

    struct Device {
        name: &'static str,
        zone: String,
        kept: Arc<Mutex<Kept>>,
        engine: Option<Engine>,
    }

    impl Device {
        fn new(name: &'static str, zone: &str) -> Device {
            Device { name, zone: zone.into(), kept: Arc::default(), engine: None }
        }

        fn open(&mut self, with_state: bool) {
            self.engine = None;
            let state = if with_state { self.kept.lock().unwrap().state.clone() } else { None };
            let kept = self.kept.clone();
            let options = Options { engine: EngineKind::CloudKit, zone: self.zone.clone(), state, manual: true };
            self.engine = Some(Engine::open(options, move |event| handle(&kept, event)).expect("the engine opens"));
        }

        fn close(&mut self) {
            self.engine = None;
        }

        fn engine(&self) -> &Engine {
            self.engine.as_ref().expect("open")
        }

        fn write(&self, name: &str, state: Vec<u8>) {
            let mut kept = self.kept.lock().unwrap();
            let system = kept.records.get(name).and_then(|r| r.system.clone());
            let record = Record { zone: self.zone.clone(), name: name.into(), kind: "Check".into(), version: 1, state, system };
            kept.records.insert(name.into(), record);
        }

        fn answer(&self, name: &str, answer: Answer) {
            self.kept.lock().unwrap().answers.insert(name.into(), answer);
        }

        fn queue(&self, names: &[&str]) {
            let names: Vec<String> = names.iter().map(|n| n.to_string()).collect();
            self.engine().queue(&names).unwrap();
        }

        fn take(&self) -> Vec<Event> {
            std::mem::take(&mut self.kept.lock().unwrap().events)
        }

        fn state_of(&self, name: &str) -> Option<Vec<u8>> {
            self.kept.lock().unwrap().records.get(name).map(|r| r.state.clone())
        }

        fn pending(&self) -> Vec<String> {
            self.engine().pending().unwrap()
        }
    }

    fn handle(kept: &Mutex<Kept>, event: Event) -> Reply {
        let mut kept = kept.lock().unwrap();
        let reply = match &event {
            Event::State { state } => {
                kept.state = Some(state.clone());
                Reply::Nothing
            }
            Event::Record { name, .. } => match kept.answers.get(name).copied().unwrap_or(Answer::Send) {
                Answer::Send => Reply::Record(kept.records.get(name).cloned()),
                Answer::Drop => Reply::Record(None),
                Answer::Nothing => Reply::Nothing,
            },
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
                for failure in failed {
                    if failure.code == FailureCode::ServerRecordChanged {
                        // The driver's join is its own business; here the local edit wins, sent
                        // again on the server's change tag.
                        let server = failure.server.clone().expect("the server's record");
                        if let Some(record) = kept.records.get_mut(&failure.name) {
                            record.system = server.system;
                        }
                        requeue.push(failure.name.clone());
                    }
                }
                Reply::Sent { requeue, create_zone: false }
            }
            _ => Reply::Nothing,
        };
        kept.events.push(event);
        reply
    }

    fn saved_names(events: &[Event]) -> Vec<String> {
        events.iter().flat_map(|e| if let Event::Sent { saved, .. } = e { saved.iter().map(|s| s.name.clone()).collect() } else { vec![] }).collect()
    }

    fn failures(events: &[Event]) -> Vec<(String, FailureCode)> {
        events
            .iter()
            .flat_map(|e| if let Event::Sent { failed, .. } = e { failed.iter().map(|f| (f.name.clone(), f.code.clone())).collect() } else { vec![] })
            .collect()
    }

    fn asked(events: &[Event], name: &str) -> usize {
        events.iter().filter(|e| matches!(e, Event::Record { name: n, .. } if n == name)).count()
    }

    fn short(event: &Event) -> String {
        match event {
            Event::State { state } => format!("State ({} bytes)", state.len()),
            Event::Fetched { modified, deleted } => {
                format!("Fetched {:?}, {} deleted", modified.iter().map(|r| r.name.as_str()).collect::<Vec<_>>(), deleted.len())
            }
            Event::Sent { saved, failed, .. } => format!(
                "Sent saved {:?} failed {:?}",
                saved.iter().map(|s| s.name.as_str()).collect::<Vec<_>>(),
                failed.iter().map(|f| (f.name.as_str(), &f.code)).collect::<Vec<_>>()
            ),
            other => format!("{other:?}"),
        }
    }

    fn noise(len: usize, mut seed: u64) -> Vec<u8> {
        (0..len)
            .map(|_| {
                seed ^= seed << 13;
                seed ^= seed >> 7;
                seed ^= seed << 17;
                seed as u8
            })
            .collect()
    }

    struct Report {
        ok: bool,
    }

    impl Report {
        fn check(&mut self, name: &str, passed: bool, detail: impl std::fmt::Display) {
            println!("{} {name}: {detail}", if passed { "pass" } else { "FAIL" });
            self.ok &= passed;
        }

        fn seen(&self, name: &str, detail: impl std::fmt::Display) {
            println!("seen {name}: {detail}");
        }

        fn events(&self, device: &Device, events: &[Event]) {
            for event in events.iter().filter(|e| !matches!(e, Event::State { .. })) {
                println!("  {} {}", device.name, short(event));
            }
        }
    }

    pub fn run() {
        let mut report = Report { ok: true };
        let sandbox = std::env::var("APP_SANDBOX_CONTAINER_ID").ok();
        let home = std::env::var("HOME").unwrap_or_default();
        report.check("sandboxed", sandbox.is_some(), format!("APP_SANDBOX_CONTAINER_ID={sandbox:?}, HOME={home}"));
        let container = container();
        report.check("container", container.as_deref() == Ok("iCloud.app.koona.pin"), format!("{container:?}"));
        let status = account_status(EngineKind::CloudKit);
        report.check("account", matches!(status, Ok(AccountStatus::Available)), format!("{status:?}"));

        let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap();
        let millis = stamp.as_millis() as u64;
        let nanos = stamp.subsec_nanos();
        let zone = format!(
            "library-{:08x}-{:04x}-7{:03x}-8{:03x}-{:012x}",
            millis >> 16,
            millis & 0xffff,
            nanos & 0xfff,
            (nanos >> 12) & 0xfff,
            std::process::id()
        );
        let before = list_zones(EngineKind::CloudKit);
        report.check("zones before", before.is_ok(), format!("{} zone(s)", before.as_ref().map(Vec::len).unwrap_or(0)));

        // A state that does not decode is refused, not replaced by none.
        let refused = Engine::open(
            Options { engine: EngineKind::CloudKit, zone: zone.clone(), state: Some("bm90IGEgc3RhdGU=".into()), manual: true },
            |_| Reply::Nothing,
        );
        report.check("an undecodable state fails the open", refused.as_ref().err().is_some_and(|e| e.code == "badState"), format!("{:?}", refused.err()));

        // A makes the zone and saves r1.
        let mut a = Device::new("A", &zone);
        a.open(false);
        a.engine().create_zone().unwrap();
        a.write("r1", b"{\"title\":\"first\"}".to_vec());
        a.queue(&["r1"]);
        let started = std::time::Instant::now();
        let result = a.engine().send();
        let events = a.take();
        report.events(&a, &events);
        report.check("zone made and record saved", result.is_ok() && saved_names(&events) == ["r1"], format!("{result:?}, {:?}", started.elapsed()));

        // The provider: an explicit drop leaves, no usable answer stays pending and is asked once.
        a.write("dropped", b"{}".to_vec());
        a.write("unanswered", b"{\"later\":true}".to_vec());
        a.answer("dropped", Answer::Drop);
        a.answer("unanswered", Answer::Nothing);
        a.queue(&["dropped", "unanswered"]);
        let result = a.engine().send();
        let events = a.take();
        report.events(&a, &events);
        let pending = a.pending();
        report.check(
            "an explicit drop leaves the pending saves",
            result.is_ok() && !pending.contains(&"dropped".to_string()),
            format!("pending {pending:?}"),
        );
        report.check(
            "no usable answer keeps the save pending, asked once per send",
            pending.contains(&"unanswered".to_string()) && asked(&events, "unanswered") == 1,
            format!("asked {} time(s)", asked(&events, "unanswered")),
        );
        a.answer("unanswered", Answer::Send);
        let result = a.engine().send();
        let events = a.take();
        report.check("the kept save goes with the next send", result.is_ok() && saved_names(&events) == ["unanswered"], format!("{:?}", saved_names(&events)));

        // A record over CloudKit's size limit.
        a.write("huge", noise(1_200_000, 7));
        a.queue(&["huge"]);
        let result = a.engine().send();
        let events = a.take();
        report.events(&a, &events);
        let failed = failures(&events);
        report.seen("a 1.2 MB record", format!("{result:?}, failures {failed:?}, pending after {:?}", a.pending()));
        report.check("an oversized record is reported by name", failed.iter().any(|(name, _)| name == "huge"), format!("{failed:?}"));
        a.close();

        // B, with no state, fetches the zone and edits r1.
        let mut b = Device::new("B", &zone);
        b.open(false);
        let result = b.engine().fetch();
        let events = b.take();
        report.events(&b, &events);
        report.check(
            "a second engine fetches what A saved",
            result.is_ok() && b.state_of("r1").as_deref() == Some(&b"{\"title\":\"first\"}"[..]) && b.state_of("unanswered").is_some(),
            format!("{result:?}"),
        );
        b.write("r1", b"{\"title\":\"renamed by B\"}".to_vec());
        b.queue(&["r1"]);
        let result = b.engine().send();
        report.check("B saves its edit", result.is_ok() && saved_names(&b.take()) == ["r1"], format!("{result:?}"));
        b.close();

        // A, restarted with its state, edits r1 on its old change tag: a real conflict.
        a.open(true);
        a.write("r1", b"{\"note\":\"from A\"}".to_vec());
        a.queue(&["r1"]);
        let result = a.engine().send();
        let events = a.take();
        report.events(&a, &events);
        let server = events.iter().find_map(|e| match e {
            Event::Sent { failed, .. } => failed.iter().find(|f| f.code == FailureCode::ServerRecordChanged).and_then(|f| f.server.clone()),
            _ => None,
        });
        report.check(
            "a stale save fails with the server's record",
            result.is_ok() && server.as_ref().is_some_and(|s| s.state == b"{\"title\":\"renamed by B\"}" && s.system.is_some()),
            format!("{:?}", server.as_ref().map(|s| String::from_utf8_lossy(&s.state).into_owned())),
        );
        let same_send = saved_names(&events).contains(&"r1".to_string());
        report.seen("a save requeued from the sent event", if same_send { "went in the same send" } else { "waited for the next send" });
        if !same_send {
            let result = a.engine().send();
            let events = a.take();
            report.events(&a, &events);
            report.check("the requeued save goes on the server's change tag", result.is_ok() && saved_names(&events) == ["r1"], format!("{:?}", failures(&events)));
        }
        a.close();
        b.open(true);
        b.engine().fetch().unwrap();
        b.take();
        report.check(
            "B fetches A's retried save",
            b.state_of("r1").as_deref() == Some(&b"{\"note\":\"from A\"}"[..]),
            format!("{:?}", b.state_of("r1").map(|s| String::from_utf8_lossy(&s).into_owned())),
        );

        // B deletes the zone; A, which still has it, fetches, saves and deletes it again.
        b.engine().delete_zone().unwrap();
        let result = b.engine().send();
        let events = b.take();
        report.events(&b, &events);
        report.check("B deletes the zone", result.is_ok() && events.iter().any(|e| matches!(e, Event::SentDatabase { deleted, .. } if deleted.contains(&zone))), format!("{result:?}"));
        b.close();
        a.open(true);
        let result = a.engine().fetch();
        let events = a.take();
        report.events(&a, &events);
        report.seen("A fetches after the zone was deleted", format!("{result:?}"));
        report.check(
            "the deletion reaches A with its reason",
            events.iter().any(|e| matches!(e, Event::Database { deleted, .. } if deleted.iter().any(|d| d.zone == zone))),
            "",
        );
        a.write("r1", b"{\"after\":\"deletion\"}".to_vec());
        a.queue(&["r1"]);
        let result = a.engine().send();
        let events = a.take();
        report.events(&a, &events);
        report.seen("A saves into the deleted zone", format!("{result:?}, failures {:?}, pending after {:?}", failures(&events), a.pending()));
        a.engine().delete_zone().unwrap();
        let result = a.engine().send();
        let events = a.take();
        report.events(&a, &events);
        report.seen("A deletes the zone again", format!("{result:?}"));
        a.close();

        // A fresh engine fetches the gone zone.
        let mut c = Device::new("C", &zone);
        c.open(false);
        let result = c.engine().fetch();
        let events = c.take();
        report.events(&c, &events);
        report.seen("a fresh engine fetches the deleted zone", format!("{result:?}"));
        c.close();

        let after = list_zones(EngineKind::CloudKit);
        report.check("the zone is gone", after.as_ref().is_ok_and(|z| !z.contains(&zone)), format!("{} zone(s)", after.as_ref().map(Vec::len).unwrap_or(0)));
        println!("result: {}", if report.ok { "ok" } else { "failed" });
        std::process::exit(if report.ok { 0 } else { 1 });
    }
}
