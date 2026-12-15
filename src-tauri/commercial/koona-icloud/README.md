<!-- Koona Pin Commercial License (LICENSE-COMMERCIAL.md, see NOTICE.md in `commercial`). -->

# koona-icloud: iCloud sync's transport and driver

The Swift transport of iCloud sync (one `CKSyncEngine` per library zone), its Rust bridge, and the
driver on top of them, for the Mac App Store build and the iPhone app. The transport moves records
and reports what CloudKit says. Everything else is the driver's (`src/{codec,driver,zone}.rs`):
which records to queue, what a record holds, the inbox, conflicts, account and zone handling, and
persistence. The app talks to the driver only ("The driver", below).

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
| `ios/Sources/KoonaICloudBridge.swift` | The C interface: wire types, the command switch, the engine registry, the one container constant. |
| `ios/Sources/KoonaICloudEngine.swift` | The real engine: the `CKSyncEngine` delegate, zone list and account status. |
| `swift/KoonaICloudFake.swift` | CloudKit's contract in process. Compiled only with the feature `fake` (`-D KOONA_ICLOUD_FAKE`), which only this crate's tests turn on (the dev-dependency on itself). Never in a shipped build. |
| `src/bridge.rs` | The Rust side: typed commands, events and replies. |
| `src/codec.rs` | What a record holds: the engine's state of one record to and from the bytes of `s`, with everything a newer build wrote kept. Every platform. |
| `src/zone.rs` | A library's zone: its name, which of two zones stays, and the zone's `Library` record. Every platform. |
| `src/driver.rs` | The driver: between the sync engine (`koona-sync`) and the bridge. macOS and iOS. |
| `src/push.rs`, `ios/Sources/KoonaICloudPush.swift` | CloudKit's silent pushes on the iPhone: the Swift side takes them from the app delegate, `push.rs` hands each to the app as a `Push` it answers once ([Pushes](#pushes-iphone)). |
| `tests/driver.rs` | Driver tests over the fake, on libraries of the engine's own tests (macOS only). |
| `build.rs` | macOS: `swiftc` builds the Swift into a static library for macOS 15, as koona-appstore does. iOS: Tauri's plugin build compiles `ios/`. |
| `ios/Package.swift`, `ios/Sources/` | The iPhone's Swift package for iOS 18. `KoonaICloudBridge.swift` and `KoonaICloudEngine.swift` are kept there and nowhere else: a Swift package cannot take sources from outside its own folder, so the Mac's `build.rs` compiles the same two files from it and both platforms build one source. They are real files, not links, so a checkout without symlinks (`core.symlinks=false`) builds too. `KoonaICloudPlugin.swift` is the Tauri plugin that brings the engine into the app. It has no command. `KoonaICloudPush.swift` is the iPhone's only: UIKit. |
| `tests/bridge.rs` | Bridge tests over the fake (macOS only). |
| `examples/cloudkit_check.rs`, `scripts/cloudkit-check.sh` | The bridge against the real container (Development environment) in a sandboxed bundle signed for development. Run by hand. As an example it gets the dev-dependencies, so the fake is compiled in, though never reached. |
| `examples/driver_check.rs` (`cloudkit-check.sh driver`) | The driver against the real container: two libraries as two devices that are never open at once, the first makes the zone, the second joins, each gets what the other added. Run by hand. |
| `examples/driver_cases.rs` (`cloudkit-check.sh cases`) | The driver's harder cases against the real container: a bookmark changed on both devices before either synced, one deleted for good on one and changed on the other, three 400 KB notes in one send; with `--at-once`, two devices open at the same moment as two processes. Run by hand. |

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
  event that does not parse gets the same answer. For `Event::Record` only an explicit
  `Record(None)` drops the pending save; any other answer (a panic, `Nothing`, a record whose
  state does not decode, no handler) **keeps it pending**, skipped until the send in progress ends
  and asked for again by the next one.
- Dropping `Engine` cancels the engine's running work and waits for it; no event reaches the
  handler after that. A batch being built at that moment is not sent and its saves stay pending
  in the last `State` the driver persisted. A `Sent` that was on its way is lost, so after a close
  in the middle of a send the driver may save a record again on an old change tag and get a
  `ServerRecordChanged` it resolves as usual. Close from a blocking task, never from a handler,
  and never while holding a lock the handler takes: closing waits for a handler call already under
  way, so that deadlocks.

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
| `engine.send()` | `sendChanges` scoped to the zone: zone changes first, then batches of records (CKSyncEngine sizes them, at most 250). Saves that failed, and saves left for the engine's own retry, come in `Sent` events and do not fail the command (CloudKit's `partialFailure` is not an error here). | `Error { code }`, e.g. `notAuthenticated` |
| `engine.fetch()` | `fetchChanges` scoped to the zone: database changes, then pages of records. A zone's own fetch error comes as `Event::FetchFailed`; the command still returns `Ok`. | as above |
| `engine.pending()` | The record names still pending in the zone (for progress, or a check). | — |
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
| `Record { zone, name }` | The record provider, while a batch is built. | `Record(Some(record))` with the library's record now, carrying the system fields last kept for it; `Record(None)` drops the pending save (the library has nothing under that name). Anything else keeps it pending. A batch with nothing in it is not sent and gives no `Sent`. |
| `Sent { saved, failed, waiting }` | One batch done. `Saved { zone, name, system }`: keep `system` for that record's next save. `Failure { zone, name, code, server }` is listed below. A record in `failed` is **no longer pending**. A record in `waiting` failed with a code the engine retries itself (`requestRateLimited`, `zoneBusy`, a network failure…, as `FailureCode::Other(name)`): it **stays pending**; do not requeue it, show it as waiting rather than done. | `Sent { requeue, create_zone }`: names to save again, and whether to make the zone first. They go with the **next** `send()` in manual mode, not the one running. |
| `SentDatabase { saved, deleted, failed }` | Zone saves and deletes done, by name; `ZoneFailure { zone, code }`. Deleting a zone that is already gone is reported as deleted. | `Nothing` |
| `FetchFailed { zone, code }` | A zone's fetch ended with an error (`didFetchRecordZoneChanges`). A zone deleted elsewhere does not come here but as `Database { deleted }`. | `Nothing` |

`Failure.code` (`FailureCode`), and what the driver typically does:

| Code | Meaning | Usual reply |
|---|---|---|
| `ServerRecordChanged` | The server's record moved on. `server` holds it, with its system fields. | Apply `server` like a fetched record and keep its `system`. If the joined state differs from the server's, requeue the name; it then goes out on the server's change tag. |
| `QuotaExceeded` | The account's iCloud storage is full. | Tell the user; requeue later (account change, a day). |
| `ZoneNotFound` | The zone is missing: never made, or deleted by the app elsewhere. | `create_zone: true` and requeue, unless the library left iCloud. |
| `UserDeletedZone` | The user deleted the app's iCloud data. | Stop. Upload nothing unasked. |
| `UnknownItem` | The save carried system fields of a record the server no longer has, because the zone was made again. | Drop that record's system fields and requeue. |
| `LimitExceeded` | The record is over CloudKit's size limit (about 1 MB per record; a 1.2 MB one fails). The save is no longer pending. | **Check the size before queueing**: keep each record's encoded `state` well under 1 MB. If it still comes, the record will never fit as it is: report it with its name. |
| `Other(name)` | Anything else. | Log it. |

The engine itself retries network failures, `zoneBusy`, `serviceUnavailable`, `requestRateLimited`,
`notAuthenticated`, `accountTemporarilyUnavailable` and `operationCancelled` (Apple's CKSyncEngine
page, "Error Handling"). They come in `Sent::waiting`, never in `failed`. The Swift side does not
rely on the engine keeping them: after such a failure it puts the
save back among the pending changes if the engine took it out (not for `notAuthenticated` and
`accountTemporarilyUnavailable`, where a sign-out clears them on purpose), and skips it until the
send ends. A save that fails only because another save in its atomic batch
failed (`batchRequestFailed`) is queued again by the Swift side without a report. Every other code
reaches Rust, and that save is no longer pending (seen on the real container for
`serverRecordChanged`, `zoneNotFound` and `limitExceeded`).

Each record crosses the boundary as JSON with its state and system fields in base64, so it is
copied a few times on the way (encode, parse, `CKRecord`). That is cheap for records of a few KB,
which is what the schema expects; it is not meant for blobs.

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
  - `fake::set_rate_limited(on)`: every save fails with `requestRateLimited` and stays pending
    (`Sent::waiting`);
  - `fake::set_zone_delete_fails(on)`: a zone deletion fails with `networkFailure` and stays
    pending;
  - `fake::delete_zone(zone, reason)`;
  - `fake::put(&record)`: another device's save, whatever its tag; returns the new system fields;
  - `fake::record(zone, name)`;
  - `fake::stats()`.
- What the fake does like CloudKit, **confirmed on the real container** (`cloudkit-check.sh`):
  - a stale save fails with `serverRecordChanged` and the server's record, and the requeued save
    succeeds on its change tag;
  - a name requeued from `Sent` goes with the next `send()`, not the running one;
  - `Record(None)` leaves the pending saves; no usable answer keeps the save pending and asks once
    per send; a batch with nothing in it is not sent;
  - a failed save (`serverRecordChanged`, `zoneNotFound`, `limitExceeded`) is no longer pending;
  - a record over 1 MB fails with `limitExceeded`;
  - a save into a zone deleted elsewhere fails with `zoneNotFound`; deleting a zone that is gone
    succeeds; the deletion reaches other engines as `Database { deleted }` with its reason;
  - a state that does not decode fails the open with `badState`;
  - another engine without state fetches everything; a restart with state fetches nothing again;
  - every fetch that runs reports the transport's state at least once, also when nothing changed
    (the driver takes a fetch that reports nothing for one that did not run: `fetchNotRun`).
- What CloudKit does and the fake does not (`cloudkit-check.sh driver --automatic`): a
  CKSyncEngine with `automaticallySync` (`manual: false`), opened again on its saved state,
  fetches nothing, neither by itself nor when `fetch()` asks, and reports no event and no error;
  opened manual on the same state, it fetches everything. A device that quit and started again
  would never hear of another device's changes. So the app runs the engine manual, and the
  driver fails such a fetch with `fetchNotRun` instead of a clean round. `fake::set_fetches_nothing`
  makes the fake behave so.
- What the fake does from Apple's documentation, **not yet seen** on the real container:
  - pages and batches of 250, and the page order;
  - quota (`quotaExceeded` drops the save like the other failures above);
  - `unknownItem` after a zone is made again, and `userDeletedZone` (a purge from Settings);
  - account changes: sign-out drops pending saves, a switch drops the state. One guess beyond
    the documentation: a sign-out drops the engine's tokens too, so a later sign-in fetches from
    the start (Apple documents only that pending changes are cleared);
  - the retried codes keeping the save pending (offline cannot be made inside the check: even
    without `network.client` the sandboxed check reaches CloudKit through `cloudd`).

## The driver

Everything below is `tauri_plugin_koona_icloud::driver::*`, on macOS and iOS only. The app's side
(settings, the Supporter check, when to sync, what to show) is not here.

### What the app gives it

```rust
let driver = Driver::open(
    library,                       // Arc<dyn Library>: hands out the library's connection
    Config {
        engine: EngineKind::CloudKit,
        manual: true,              // keep: see «What CloudKit does and the fake does not»
        notify: Some(Arc::new(|notice| { /* any thread */ })),
    },
)?;
```

Run it manual. With `manual: false` the engine also syncs by itself and on pushes, but opened again
on its saved state it was seen never to fetch, and every fetch then fails with `fetchNotRun`.

- `Library::with(&self, work)` calls `work` once with the library's connection, under the app's
  own lock. The connection is the one every writer uses: the engine's functions
  (`koona_sync::register`) and the app's are on it. `Mutex<Connection>` implements it. The driver
  never holds the connection across a command, so the app writes between its calls.
- The library must be a replica of the engine before `start`: `koona_sync::attach`, then
  `koona_sync::baseline` for what was there. One sync mode a library: the relay's session must not
  run on a library while the driver does.
- `Driver::open` only reads the library. It makes no request.
- The driver makes no request to koona.app or the licence server, ever: the Supporter check is the
  app's, before it opens a driver.

### Threads

Every method except `open` and `status` may reach iCloud and blocks until it is done: call them
from a blocking task (`tokio::task::spawn_blocking`), never from the main thread, and drop the
driver there too. Calls take turns (one lock around the engine). `notify` is called on whatever
thread the transport runs, never under a lock of the driver; it must not call the driver back on
that thread but hand over to a task.

### Calls

| Call | Does |
|---|---|
| `zones()` | The account's library zones, the oldest first. One request. |
| `start(Start::New)` | Turns sync on in a new zone for this library. |
| `start(Start::Join(zone))` | Turns sync on in a zone of the account: the two libraries become one (the same address saved twice merges, as through the relay). Also the answer after a pause that asked the person. |
| `sync()` | Fetch, apply, follow the library if its zone moved, send; again while a conflict left more to do (at most 8 rounds). Answers the `Status`. |
| `fetch()`, `send()` | The two halves of `sync`, for a push or a timer. `send` answers whether another round is due. |
| `status()` | Where sync stands. Reads the library only. |
| `stop()` | Closes the engine and keeps everything (the app quits, or goes to the background). |
| `turn_off(delete_copy)` | Sync off; the library stays on the device as it is. With `delete_copy` the zone is deleted first, and the other devices then pause and ask; if the deletion does not go through (offline, rate limit) this is an error and sync stays on, for another try: nothing stays pending that a later sync would delete the zone with. While the account is signed out or another one is signed in (`SignedOut`, `AccountSwitched`) it answers `Error::Paused`: the copy is in the account from before and cannot be deleted from here; `turn_off(false)` turns sync off. |

With none or one zone in `zones()` the choice is plain (make one, or join it). With more than one,
or when the person wants a second library in one account, the app asks.

### Status

`Status` is what the app shows; `Notice::Status` says it changed, `Notice::Applied(koona_sync::Applied)`
says other devices' changes are in the library (the same value the relay's session gives).

| Field | Means |
|---|---|
| `zone` | The library's zone; none while sync is off. |
| `pause` | Sync waits for the person (below). Every call that would sync answers `Error::Paused`. |
| `unsent` | Records still to send. |
| `waiting` | Of those, saves the transport retries by itself (rate limit, network): waiting, not done. |
| `inbox` | Fetched records that wait for a record they refer to. |
| `kept` | Records only a newer build may read: ask to update. |
| `quota_full` | The account's iCloud storage was full at the last send. The next `sync` tries again; once a day, or on an account change, is often enough. |
| `too_large` | Records that cannot be sent as they are, by uid: a note over 500 KB of text, or a state over 900 KB. They go once they fit. |
| `moving_to` | The library is moving to this zone. |
| `move_needs_update` | The move waits: this device must close its zone, and the zone's own record does not read. Sync goes on where it is. (A record that asks for a newer build pauses sync instead: `UpdateNeeded`.) |
| `last_error` | CloudKit's code of the last failed command, fetch or save. |

| `Pause` | When | What ends it |
|---|---|---|
| `SignedOut` | The account signed out. | By itself, when the same account is back. Another account turns it into `AccountSwitched`. |
| `AccountSwitched` | Another account is signed in. Nothing was sent to it. | `start` (this library into that account) or `turn_off`. |
| `ZoneDeleted` | The zone was deleted from another device. | `start` or `turn_off`. Nothing is uploaded again by itself. |
| `ZonePurged` | The person deleted the app's iCloud data in Settings. | `start` or `turn_off`. Nothing is uploaded again by itself. |
| `UpdateNeeded` | The library moved to a container this build cannot reach, or the zone's own record asks for a newer build (below). Nothing is sent and nothing more is fetched; nothing is deleted. | By itself, in a build whose container is that one and which reads the zone's record. |

An encrypted data reset (Advanced Data Protection keys) is no pause: the zone is made again and
every device uploads what it has, also when the app quit between hearing of the reset and the next
call. A pause is kept in the library and holds across restarts. The
library on the device is never touched by any of them.

### What it keeps in the library

Schema 18 (`koona_sync::SCHEMA_18`): `icloud_records`, one row a record of the zone (its system
fields, the copy last fetched while the library does not hold all of it, and flags: to send, waits,
kept whole, too large), and `icloud_meta` (the zone, the transport's state, the pause, counters).
Local to the device. Each write is one savepoint with the changes it belongs to: a fetched page is
applied and written together with the transport state that covers it; a batch's results (system
fields, a joined conflict) are written before the answer goes back.

A copy of a library does not go on in the zone of the one it was made from: `sync_library::forget`
(a restore, a copy opened as a library) clears both tables with the engine's, so iCloud sync is
off afterwards, the same whether the app was open or closed. Under an open driver the next call
finds its tables emptied, closes the engine and answers `Error::Off`; `status()` is then
`Status::default()`, a `Notice::Status` says so, and nothing is fetched or sent (events the
transport still brings before that call are ignored). The zone's newer state must not undo a
restore unasked: turning sync on again is the person's choice, with `start(Start::Join(zone))`.
The app reads `status().zone` before the restore if it wants to offer that zone. Should a
library become another replica with the tables left in place, the driver flags that replica's
changes from the start.

### How it holds to the design

- **A save is always a join.** What goes out under a name is the library's state of the record
  joined with the copy last fetched, field by field by clock, so a device that holds only part of
  a record (a placeholder for a collection's parent, a bookmark whose collection has not arrived)
  never takes the rest away from the zone.
- **The inbox** is the held copies the engine deferred. They are applied again after every fetch,
  whatever page or run the missing record comes in.
- **A conflict** (`serverRecordChanged`) applies the server's copy like a fetched one and sends
  again, on the server's change tag, only if the library still holds more than the server.
- **Kept whole**: a record of an unknown kind, with a minimum reader (`m`) above this build's
  model, or that does not read, is stored as it came, never applied and never written over; this
  build's own edits of it stay on the device until an update reads the record (the first fetch of
  a build of another model reads everything kept again). A field or section this build does not
  know inside a record it does read, and what follows the clock of a field it does know, is sent
  on byte for byte with its edits.
  When the library moves to another zone, everything kept goes along.
- **The model version** (`n`, `codec::MODEL`) is the engine's schema of synced fields
  (`koona_sync::library::SCHEMA`).
- **Zones**: `zone.rs` has the rules. A device that made the newer of two zones closes it and
  moves; a device in a closed zone follows its `Library` record. A zone that was in the account
  when a device made its own is another library and is left alone.
- **Stopping older builds** (`m` in the zone's `Library` record, `LibraryState::min`). The record
  may name the lowest model a build needs to sync with the zone. A build below it, and a build
  that meets a newer layout of that record (`v` above its own), stops: `Pause::UpdateNeeded`,
  nothing sent and nothing more fetched until the app is updated. The page that brought the
  record is in the library (each record says itself whether this build may read it), so a library
  that joins such a zone gets what that page held and uploads nothing. It checks when the record
  is fetched, when a save of the record conflicts, and before every call, so no other pause that
  comes and goes opens the zone again. The record is learned from a fetch: `send` alone does not
  fetch, so the app fetches before it sends. The zone's own record, when this device has one to
  save, goes first and alone, so a conflict on it stops the rest. A CloudKit deletion of a
  record goes up again only once the fetch that reported it has ended with the zone open to
  this build; in a zone that asks for a newer build it is left for that build. Every build carries `m` on unchanged with its own edits of the record, and a join
  keeps the higher one, so it never goes down. No build sets it yet.

  This is the only way to change something about a zone that cannot be rolled out record by
  record (compacting tombstones, deleting records in CloudKit, a field that changes its meaning):
  builds already installed would otherwise go on writing the old way and undo it. The order for
  such a release:

  1. Ship the build that understands the change, with a higher `MODEL`. It still writes the old
     way and does not raise `m`.
  2. When enough devices run it, a later build raises `m` to that model in the zone's record and
     only then starts writing the new way. Older builds stop and ask for the update.

  A record that asks for a newer build is told apart from one that does not read at all (damaged):
  the second only holds up a move (`move_needs_update`), and sync goes on.

### Pushes (iPhone)

The engine runs manual, so a CloudKit push starts nothing by itself. Tauri gives a plugin no
app-delegate callback: the delegate is tao's `AppDelegate`, a class tao declares with the
Objective-C runtime when the event loop is made, and it does not answer remote notifications. The
plugin's setup, which Tauri runs while it builds the app (after that class exists, before
`UIApplicationMain` makes the delegate and UIKit reads which methods it answers), calls
`koona_icloud_listen_pushes`: it adds `application(_:didReceiveRemoteNotification:fetchCompletionHandler:)`
(and the two registration answers, for the log) to the class unless it has them, and registers for
remote notifications once the app has launched. No permission is asked: nothing is shown.

Each push that `CKNotification` reads as CloudKit's becomes a `push::Push` for the listener the app
sets with `push::listen` (pushes that come before it wait for it). The app answers it once with
`Push::answer` (`NewData`, `NoData`, `Failed`: `UIBackgroundFetchResult`); one dropped unanswered
is `Failed`. The Swift side keeps the completion handler and calls it with the answer, or by itself
with `failed` after 25 seconds, as iOS allows 30; an answer after that is ignored. Both sides log
to the system log (`notice`, category `icloud`): when a push came, on or behind the screen, and how
it was answered after how long. A delegate class that answers the push already is left alone, and
the log says so: pushes then start no sync.

### Assumed about CloudKit, not proven by the fake

- The order of `Fetched` and `State`: the driver writes a page with the first `State` after it.
  If CKSyncEngine ever reports a state before the page it covers, a crash between the two would
  skip the page until the zone is fetched from the start.
- After a sign-out the driver opens the engine without saved state when the same account is back,
  so it does not depend on what CKSyncEngine keeps across a sign-out.
- Zone changes of the account reach an engine through `Database { modified }` on its first fetch
  (that is how a device sees the older of two zones); and the reasons of a zone's deletion.
- `quotaExceeded`, `unknownItem` and `userDeletedZone`, as listed for the fake above.
- That a manual engine still keeps the database subscription CloudKit pushes for, and that the push
  reaches the app delegate rather than only the engine: neither is documented; seen on a device or
  not (the system log above).
- That a fetch which runs reports at least one event, as seen in every run on the real container;
  the driver fails one that reports none (`fetchNotRun`) and opens the engine again.
- An encrypted data reset reaches every device as its own `Database` deletion with that reason.
  A device that never gets one (another device made the zone again first, and the reason is no
  longer reported) keeps the system fields of records the new zone does not have and does not
  upload them again by itself. The fake behaves like that; whether CloudKit does is not known.
  Open: a generation number in the zone's `Library` record would let such a device notice.
- Size: the driver sends no state over 900 KB; CloudKit's limit is about 1 MB a record with
  system fields and encryption overhead, which was seen for a 1.2 MB record only.
- System fields are about 2 KB a record on the real container and are stored as they are.

## Checks

```sh
cargo test --manifest-path src-tauri/Cargo.toml -p tauri-plugin-koona-icloud   # codec and zones everywhere; on macOS the bridge and the driver over the fake
src-tauri/commercial/koona-icloud/scripts/cloudkit-check.sh                      # by hand: the real container, sandboxed
src-tauri/commercial/koona-icloud/scripts/cloudkit-check.sh driver               # by hand: the driver, two devices, one zone
src-tauri/commercial/koona-icloud/scripts/cloudkit-check.sh cases [--at-once]    # by hand: changes on both, a deletion against a change, large notes; two devices open at once
bun run test:icloud                                                              # every check above, one after the other (docs/testing.md)
```

`KOONA_ICLOUD_TRACE=1` in the environment of any build that links the bridge (the checks, the
app) prints every event and command of the transport to stderr: kinds, counts, zone and record
names, never a record's contents.

`cloudkit-check.sh` signs a bundle as `app.koona.pin` with the Apple Development identity and embeds
the Xcode-managed Mac development profile. The bundle gets the Mac App Store build's sandbox
entitlements plus `icloud-container-identifiers`, `icloud-services` = CloudKit and
`icloud-container-environment` = Development.

The check refuses a bad state, makes a zone, saves a record, then drives the record provider
(explicit drop, no answer), an oversized record, a real conflict between two engines and its retry,
a zone deleted by one engine while another still uses it, and a fetch of the gone zone. Lines
start with `pass`, `FAIL` or `seen` (what CloudKit did where the contract leaves it open). It reads the team from the profile and never prints it. `--no-network` drops
`network.client` and `--no-sandbox` drops the sandbox, to compare.
