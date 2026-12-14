//! Koona Pin Commercial License (LICENSE-COMMERCIAL.md, see NOTICE.md in `commercial`).
//!
//! The bridge against the real container, in its Development environment, run by hand inside a
//! signed app bundle (`scripts/cloudkit-check.sh`): CloudKit kills an unsigned binary. One device
//! makes a zone and saves a record, a second engine with no state fetches it, then the zone is
//! deleted. Each step prints one line; the last line is `result: ok` or `result: failed`.
//!
//! Examples get the crate's dev-dependencies, so this binary also contains the fake engine; it
//! never reaches it (every call here names `EngineKind::CloudKit`).

#[cfg(target_os = "macos")]
fn main() {
    use std::sync::{Arc, Mutex};
    use tauri_plugin_koona_icloud::{account_status, container, list_zones, Engine, EngineKind, Event, Options, Record, Reply};

    let mut ok = true;
    let mut check = |name: &str, passed: bool, detail: String| {
        println!("{} {name}: {detail}", if passed { "pass" } else { "FAIL" });
        ok &= passed;
    };
    let sandbox = std::env::var("APP_SANDBOX_CONTAINER_ID").ok();
    let home = std::env::var("HOME").unwrap_or_default();
    check("sandboxed", sandbox.is_some(), format!("APP_SANDBOX_CONTAINER_ID={sandbox:?}, HOME={home}"));
    let container = container();
    check("container", container.as_deref() == Ok("iCloud.app.koona.pin"), format!("{container:?}"));
    let status = account_status(EngineKind::CloudKit);
    check("account", matches!(status, Ok(tauri_plugin_koona_icloud::AccountStatus::Available)), format!("{status:?}"));

    // A zone of its own, named as a library's (`library-<uuidv7>`-shaped), deleted at the end.
    let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap();
    let millis = stamp.as_millis() as u64;
    let nanos = stamp.subsec_nanos();
    let zone = format!("library-{:08x}-{:04x}-7{:03x}-8{:03x}-{:012x}", millis >> 16, millis & 0xffff, nanos & 0xfff, (nanos >> 12) & 0xfff, std::process::id());
    let before = list_zones(EngineKind::CloudKit);
    check("zones before", before.is_ok(), format!("{} zone(s)", before.as_ref().map(Vec::len).unwrap_or(0)));

    let record = Record {
        zone: zone.clone(),
        name: "check-record".into(),
        kind: "Check".into(),
        version: 1,
        state: b"{\"hello\":\"iCloud\"}".to_vec(),
        system: None,
    };
    let events = Arc::new(Mutex::new(Vec::<String>::new()));

    // Device A: make the zone, save one record.
    let sent = Arc::new(Mutex::new(Vec::new()));
    let a = {
        let (events, sent, record) = (events.clone(), sent.clone(), record.clone());
        Engine::open(Options { engine: EngineKind::CloudKit, zone: zone.clone(), state: None, manual: true }, move |event| {
            events.lock().unwrap().push(format!("A {}", short(&event)));
            match event {
                Event::Record { name, .. } if name == record.name => Reply::Record(Some(record.clone())),
                Event::Record { .. } => Reply::Record(None),
                Event::Sent { saved, failed } => {
                    sent.lock().unwrap().push((saved.len(), failed));
                    Reply::Sent { requeue: vec![], create_zone: false }
                }
                _ => Reply::Nothing,
            }
        })
    };
    let a = match a {
        Ok(a) => a,
        Err(error) => {
            check("open", false, error.to_string());
            println!("result: failed");
            std::process::exit(1);
        }
    };
    let started = std::time::Instant::now();
    let result = a.create_zone().and_then(|()| a.queue(std::slice::from_ref(&record.name))).and_then(|()| a.send());
    let saved: usize = sent.lock().unwrap().iter().map(|(n, _)| n).sum();
    check("zone made and record saved", result.is_ok() && saved == 1, format!("{result:?}, saved {saved}, failures {:?}, {:?}", sent.lock().unwrap().iter().flat_map(|(_, f)| f.clone()).collect::<Vec<_>>(), started.elapsed()));
    drop(a);

    // Device B: no state, fetches the zone from the start.
    let fetched = Arc::new(Mutex::new(Vec::<Record>::new()));
    let b = {
        let (events, fetched) = (events.clone(), fetched.clone());
        Engine::open(Options { engine: EngineKind::CloudKit, zone: zone.clone(), state: None, manual: true }, move |event| {
            events.lock().unwrap().push(format!("B {}", short(&event)));
            if let Event::Fetched { modified, .. } = event {
                fetched.lock().unwrap().extend(modified);
            }
            Reply::Nothing
        })
        .expect("opens")
    };
    let started = std::time::Instant::now();
    let result = b.fetch();
    let got = fetched.lock().unwrap().iter().find(|r| r.zone == zone && r.name == record.name).cloned();
    check(
        "record fetched by a second engine",
        result.is_ok() && got.as_ref().is_some_and(|r| r.state == record.state && r.kind == record.kind && r.version == 1 && r.system.is_some()),
        format!("{result:?}, {} record(s), {:?}", fetched.lock().unwrap().len(), started.elapsed()),
    );
    let listed = list_zones(EngineKind::CloudKit);
    check("zone listed", listed.as_ref().is_ok_and(|z| z.contains(&zone)), format!("{}", listed.is_ok()));

    // Clean up: the zone and its record go.
    let result = b.delete_zone().and_then(|()| b.send());
    let after = list_zones(EngineKind::CloudKit);
    check("zone deleted", result.is_ok() && after.as_ref().is_ok_and(|z| !z.contains(&zone)), format!("{result:?}"));
    drop(b);
    for event in events.lock().unwrap().iter() {
        println!("  event {event}");
    }
    println!("result: {}", if ok { "ok" } else { "failed" });
    std::process::exit(if ok { 0 } else { 1 });

    fn short(event: &Event) -> String {
        match event {
            Event::State { state } => format!("state ({} bytes)", state.len()),
            Event::Fetched { modified, deleted } => format!("fetched {} modified, {} deleted", modified.len(), deleted.len()),
            Event::Sent { saved, failed } => format!("sent {} saved, {} failed", saved.len(), failed.len()),
            other => format!("{other:?}"),
        }
    }
}

#[cfg(not(target_os = "macos"))]
fn main() {
    eprintln!("macOS only");
}
