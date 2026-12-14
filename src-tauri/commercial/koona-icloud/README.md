<!-- Koona Pin Commercial License (LICENSE-COMMERCIAL.md, see NOTICE.md in `commercial`). -->

# koona-icloud: iCloud sync's transport

The Swift transport of iCloud sync (one `CKSyncEngine` per library zone) and its Rust bridge, for
the Mac App Store build and the iPhone app. It moves records and reports what CloudKit says.
Everything else belongs to the driver (`src/{codec,driver,zone}.rs`, written on top of this crate):
which records to queue, what a record holds, the inbox, conflicts, account and zone handling, and
persistence.

## Only in the App Store builds

A binary without the iCloud entitlement that touches `CKContainer` is killed by CloudKit. This crate
is therefore a dependency of the app only with the feature `store-appstore` on macOS and iOS
(`src-tauri/Cargo.toml`, `cfg(appstore)`). The Developer ID, development and Linux, Windows and
Android builds never link it:

```sh
# Present with the feature, absent without it:
cargo tree -p koonapin --target aarch64-apple-darwin -e normal --features store-appstore -i tauri-plugin-koona-icloud
cargo tree -p koonapin --target aarch64-apple-darwin -e normal -i tauri-plugin-koona-icloud   # error: not in the graph
```

In the workspace it is a member, so `cargo test --workspace` builds it everywhere. On macOS that
compiles the Swift and runs `tests/bridge.rs` over the fake; elsewhere the build script compiles no
Swift and the tests compile to nothing (`#![cfg(target_os = "macos")]`).

## Layout

| Path | What |
|---|---|
| `swift/KoonaICloudBridge.swift` | The C interface: wire types, the command switch, the engine registry, the one container constant. |
| `swift/KoonaICloudEngine.swift` | The real engine: the `CKSyncEngine` delegate, zone list and account status. |
| `swift/KoonaICloudFake.swift` | CloudKit's contract in process. Compiled only with the feature `fake` (`-D KOONA_ICLOUD_FAKE`), which only this crate's tests turn on (the dev-dependency on itself). Never in a shipped build. |
| `src/bridge.rs` | The Rust side: typed commands, events and replies. |
| `build.rs` | macOS: `swiftc` builds the Swift into a static library for macOS 15, as koona-appstore does. iOS: Tauri's plugin build compiles `ios/`. |
| `ios/Package.swift`, `ios/Sources/` | The iPhone's Swift package for iOS 18. `KoonaICloudBridge.swift` and `KoonaICloudEngine.swift` there are symlinks into `swift/`, so both platforms build the same source. A Swift package cannot take sources from outside its own folder. `KoonaICloudPlugin.swift` is the Tauri plugin that brings the engine into the app. It has no command. |
| `tests/bridge.rs` | Bridge tests over the fake (macOS only). |
| `examples/cloudkit_check.rs`, `scripts/cloudkit-check.sh` | The bridge against the real container (Development environment) in a sandboxed bundle signed for development. Run by hand. As an example it gets the dev-dependencies, so the fake is compiled in, though never reached. |

## The schema (fixed for good)

- One record type, `Entity`, with three encrypted fields (`encryptedValues`):
  - `k` (String): the kind;
  - `n` (Int64): the writer's model version;
  - `s` (Bytes): the record's whole state.
- One zone per library in the private database. The driver names it `library-<uuidv7>`.
- The record name is the record's uid.
- Deletes travel as tombstone records the driver writes into `s`, never as CloudKit deletions.
- The container is `iCloud.app.koona.pin`. It is named once, in `KoonaICloudBridge.swift`, and Rust
  reads it with `container()`.

## The interface for the driver

Everything below is `tauri_plugin_koona_icloud::*` (re-exported from `bridge`). The types exist on
every platform. `Engine` and the free functions exist only on macOS and iOS.

### Threads

- Every command blocks until the engine has finished it, including all the events it causes. Call
  commands from a blocking task (`tokio::task::spawn_blocking`), never from the main thread: the
  real engine runs on its own threads and waits there.
- The handler gets events on whatever thread the engine uses:
  - The fake calls it on the thread of the command.
  - The real engine calls it on its own threads. With automatic sync that can happen when no
    command is running.
- **A handler must never call a command of its own engine.** It answers through its `Reply`.
- A handler that panics answers `Reply::Nothing`. The panic is caught at the C boundary. An
  event that does not parse gets the same answer. For `Event::Record` that answer **drops the
  pending save**, so the record provider must never panic. After any error, the driver queues the
  name again from its own record of what is unsent.
- Close an engine (drop `Engine`) only when none of its commands is running. The real engine holds
  its delegate weakly, so events of a run still in flight would be lost, including a `Sent` whose
  system fields the driver needs.

### Opening

```rust
let engine = Engine::open(
    Options {
        engine: EngineKind::CloudKit,  // EngineKind::Fake under the feature `fake`
        zone: "library-<uuidv7>".into(),
        state: saved_state,            // the last Event::State, or None
        manual: true,                  // false: CKSyncEngine also syncs by itself (and on pushes)
    },
    move |event| driver.on_event(event), // Fn(Event) -> Reply + Send + Sync + 'static
)?;
```

- One engine per library zone. Apple allows one `CKSyncEngine` per database, so close one before
  opening another in the same process.
- Dropping `Engine` closes it.
- A `state` that does not decode fails the open with `badState`. Drop it, open with `None`, and
  queue every unsent change again: the pending saves it held are gone.
- `state: None` is a first start or lost state. The engine then reports `Account { SignIn }` first,
  fetches the zone from the start and has no pending saves.

### Commands

| Rust | Does | Errors |
|---|---|---|
| `engine.queue(&names)` | Adds pending saves of these record names in the zone. The record itself is asked for later (`Event::Record`). | — |
| `engine.create_zone()` | The zone is saved with the next send. Call it when you first make the library's zone; it does no harm when the zone already exists. | — |
| `engine.delete_zone()` | The zone and all its records are deleted with the next send ("turn off and delete iCloud data"). | — |
| `engine.send()` | `sendChanges` scoped to the zone: zone changes first, then batches of records (CKSyncEngine sizes them, at most 250). | `Error { code }`, e.g. `notAuthenticated` |
| `engine.fetch()` | `fetchChanges` scoped to the zone: database changes, then pages of records. | as above |
| `list_zones(kind)` | The account's zones, sorted, without the default zone. One request. | CloudKit's code |
| `account_status(kind)` | `CKContainer.accountStatus`: `Available`, `NoAccount`, `Restricted`, `CouldNotDetermine`, `TemporarilyUnavailable`. | CloudKit's code |
| `container()` | `Ok("iCloud.app.koona.pin")`. | only if the bridge itself is broken |

`Error.code` is CloudKit's code by name (`notAuthenticated`, `networkUnavailable`…) or one of the
bridge's own: `noEngine`, `unavailable`, `invalidArguments`, `unknownCommand`, `badReply`, `badState`.

### Events and replies

| `Event` | When | Reply |
|---|---|---|
| `State { state }` | After every change of the engine's state: tokens and pending changes, an opaque string. **Persist it in one transaction with everything fetched before it**, and pass it as `Options::state` on the next open. | `Nothing` |
| `Account { change }` | `SignIn` (also the first event without state), `SignOut` (the engine dropped its pending saves and stays dormant), `SwitchAccounts` (the engine dropped its state: the other account's zones are not this library's), `Unknown`. | `Nothing` |
| `Database { modified, deleted }` | On fetch: zones made (`modified`) or deleted (`ZoneDeletion { zone, reason }`) in the account. This covers **every zone**, not only the engine's. `reason` is `Deleted` (by the app), `Purged` (the user in Settings: do not upload again unasked), `EncryptedDataReset` (ADP keys reset: upload everything again) or `Unknown`. Each deletion is reported once. | `Nothing` |
| `Fetched { modified, deleted }` | One page of changed records, in no order of kinds (a bookmark may come before its collection, or a page earlier). With `manual: false`, records of other zones may come too. Filter by `record.zone`. `deleted` lists CloudKit deletions (`RecordId`), which Koona Pin itself never makes. | `Nothing` |
| `Record { zone, name }` | The record provider, while a batch is built. | `Record(Some(record))` with the library's record now, carrying the system fields last kept for it; `Record(None)` drops the pending save. |
| `Sent { saved, failed }` | One batch done. `Saved { zone, name, system }`: keep `system` for that record's next save. `Failure { zone, name, code, server }` is listed below. A failed record is **no longer pending**. | `Sent { requeue, create_zone }`: names to save again, and whether to make the zone first. They go with the **next** `send()` in manual mode, not the one running. |
| `SentDatabase { saved, deleted, failed }` | Zone saves and deletes done, by name; `ZoneFailure { zone, code }`. | `Nothing` |

`Failure.code` (`FailureCode`), and what the driver typically does:

| Code | Meaning | Usual reply |
|---|---|---|
| `ServerRecordChanged` | The server's record moved on. `server` holds it, with its system fields. | Apply `server` like a fetched record and keep its `system`. If the joined state differs from the server's, requeue the name; it then goes out on the server's change tag. |
| `QuotaExceeded` | The account's iCloud storage is full. | Tell the user; requeue later (account change, a day). |
| `ZoneNotFound` | The zone is missing: never made, or deleted by the app elsewhere. | `create_zone: true` and requeue, unless the library left iCloud. |
| `UserDeletedZone` | The user deleted the app's iCloud data. | Stop. Upload nothing unasked. |
| `UnknownItem` | The save carried system fields of a record the server no longer has, because the zone was made again. | Drop that record's system fields and requeue. |
| `LimitExceeded` | The record is too large. | Should not happen with the note cap. Report it. |
| `Other(name)` | Anything else. | Log it. |

The engine itself retries network failures, `zoneBusy`, `serviceUnavailable`, `requestRateLimited`,
`notAuthenticated`, `accountTemporarilyUnavailable` and `operationCancelled`, and never reports
them. A save that fails only because another save in its atomic batch failed (`batchRequestFailed`)
is queued again by the Swift side without a report.

### `Record`

```rust
pub struct Record {
    pub zone: String,
    pub name: String,            // the record's uid
    pub kind: String,            // k
    pub version: i64,            // n
    pub state: Vec<u8>,          // s, encoded by the driver (deflated JSON)
    pub system: Option<Vec<u8>>, // opaque system fields; None for a record the server never saw from here
}
```

The system fields are opaque bytes. The real engine's are an `encodeSystemFields` archive of about
2 KB; the fake's are a short tag. Keep them per record and hand them back with its next save.

### The fake (feature `fake`, tests only)

- Use `EngineKind::Fake` in `Options`, `list_zones` and `account_status`.
- The fake iCloud is one per process, so tests that use it take turns: a global mutex, then
  `fake::reset()`.
- Controls:
  - `fake::set_account(status, user)`: another `user` is another database and causes
    `SwitchAccounts`;
  - `fake::set_quota(Some(bytes))`;
  - `fake::delete_zone(zone, reason)`;
  - `fake::put(&record)`: another device's save, whatever its tag; returns the new system fields;
  - `fake::record(zone, name)`;
  - `fake::stats()`.
- What the fake does like CloudKit:
  - change tags and stale saves;
  - `unknownItem` after a zone is made again;
  - a change token per engine, advanced page by page;
  - pages of 250 in the server's order, shuffled within a page;
  - batches of 250 from the record provider;
  - account changes, with sign-out dropping pending saves and a switch dropping the state;
  - quota;
  - zone deletion with each reason, reported once;
  - `zoneNotFound` and `userDeletedZone` saves;
  - restarts with and without state;
  - names requeued during a send going with the next one.
- One guess in the fake: a sign-out drops the engine's tokens too, so a later sign-in fetches from
  the start. Apple documents only that pending changes are cleared.

## Checks

```sh
cargo test --manifest-path src-tauri/Cargo.toml -p tauri-plugin-koona-icloud   # macOS: bridge tests over the fake
src-tauri/commercial/koona-icloud/scripts/cloudkit-check.sh                      # by hand: the real container, sandboxed
```

`cloudkit-check.sh` signs a bundle as `app.koona.pin` with the Apple Development identity and embeds
the Xcode-managed Mac development profile. The bundle gets the Mac App Store build's sandbox
entitlements plus `icloud-container-identifiers`, `icloud-services` = CloudKit and
`icloud-container-environment` = Development.

The check makes a zone, saves a record, fetches it with a second engine that has no state, then
deletes the zone. It reads the team from the profile and never prints it. `--no-network` drops
`network.client` and `--no-sandbox` drops the sandbox, to compare.
