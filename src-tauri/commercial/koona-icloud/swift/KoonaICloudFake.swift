// Koona Pin Commercial License (LICENSE-COMMERCIAL.md, see NOTICE.md in `commercial`).

import Foundation

// CloudKit's contract in process, for the crate's tests only: build.rs compiles this file with
// `-D KOONA_ICLOUD_FAKE` when the crate's feature `fake` is on, which only its own tests turn on.
// The Rust side under test is then exactly the shipped one; only the engine behind the C interface
// differs. What it keeps of CloudKit and CKSyncEngine, because the driver must handle each:
//
// - change tags: a save carries the tag it was built on, and a stale one fails with
//   `serverRecordChanged` and the server's record; a tag for a record the server no longer has
//   fails with `unknownItem`;
// - a change token per device (engine state) and zone, advanced page by page; pages of 250 in the
//   server's order, shuffled within the page (the server keeps no order of kinds);
// - send batches of at most 250 records from the record provider; a name it has nothing for is
//   dropped; a name (or the zone) queued again while sending goes with the next `send`, as the
//   real engine does in manual mode;
// - the account: a first look reports `signIn`, then `signOut` (pending changes cleared) and
//   `switchAccounts` (state cleared, another database);
// - quota: a save over the account's bytes fails with `quotaExceeded`;
// - zones: saving into a missing zone fails with `zoneNotFound`, or `userDeletedZone` after the
//   user purged it; a zone deleted with a reason is reported once to every device by `database`;
// - restarts: the engine's state is its serialization; none means a full fetch.
//
// One guess: on `signOut` the fake drops the engine's whole state (tokens included), so a later
// sign-in fetches from the start. Apple documents that the engine clears its pending changes; that
// it also drops its tokens is not confirmed on a device.

/// One zone of the fake private database.
final class FakeZone {
  struct Stored {
    var kind: String
    var version: Int64
    var state: String
    var tag: Int
    var seq: Int
  }

  var exists = false
  /// A deleted and remade zone is another generation: every older token is void.
  var generation = 1
  var records: [String: Stored] = [:]
  var seq = 0
  var deletedReason: String?
}

/// One account's private database.
final class FakeDatabase {
  var zones: [String: FakeZone] = [:]
  /// The database's change log: zones made or deleted, in order.
  var log: [(seq: Int, zone: String, deleted: String?)] = []
  var seq = 0

  func zone(_ name: String) -> FakeZone {
    if let zone = zones[name] { return zone }
    let zone = FakeZone()
    zones[name] = zone
    return zone
  }

  func note(_ zone: String, deleted: String?) {
    seq += 1
    log.append((seq, zone, deleted))
  }

  var used: Int { zones.values.reduce(0) { $0 + $1.records.values.reduce(0) { $0 + $1.state.count } } }
}

/// The iCloud of the process, shared by every fake engine.
final class FakeCloud: @unchecked Sendable {
  static let shared = FakeCloud()

  let lock = NSLock()
  /// `CKAccountStatus` by name.
  var status = "available"
  /// Who is signed in; each user has their own database.
  var user = "user-1"
  var databases: [String: FakeDatabase] = [:]
  /// Bytes of record state the account may hold; nil is no limit.
  var quota: Int?
  /// Every save fails with `requestRateLimited` and stays pending, as CKSyncEngine keeps it.
  var rateLimited = false
  /// Every zone deletion fails with `networkFailure` and stays pending, as CKSyncEngine keeps it.
  var zoneDeleteFails = false
  /// Every fetch returns at once and reports nothing, as a CKSyncEngine that syncs by itself does
  /// when it is opened again on its saved state (seen on the real container).
  var fetchesNothing = false
  var tags = 0
  var stats: [String: Int] = [:]

  func reset() {
    lock.lock()
    defer { lock.unlock() }
    status = "available"
    user = "user-1"
    databases = [:]
    quota = nil
    rateLimited = false
    zoneDeleteFails = false
    fetchesNothing = false
    tags = 0
    stats = [:]
  }

  /// The signed-in user's database (call with the lock held).
  var database: FakeDatabase {
    if let db = databases[user] { return db }
    let db = FakeDatabase()
    databases[user] = db
    return db
  }

  /// The account as the engine sees it: a user when one is signed in and may use iCloud.
  var account: String? { status == "available" ? user : nil }

  func count(_ key: String, _ by: Int = 1) { stats[key, default: 0] += by }

  func zoneNames() -> [String] {
    lock.lock()
    defer { lock.unlock() }
    guard account != nil else { return [] }
    return database.zones.filter { $0.value.exists }.map { $0.key }.sorted()
  }

  func accountStatus() -> String {
    lock.lock()
    defer { lock.unlock() }
    return status
  }
}

/// The fake's change tag inside the base64 "system fields".
func fakeSystem(_ tag: Int) -> String { Data("fake-tag:\(tag)".utf8).base64EncodedString() }

func fakeTag(_ system: String?) -> Int? {
  guard let system, let data = Data(base64Encoded: system), let text = String(data: data, encoding: .utf8),
    text.hasPrefix("fake-tag:")
  else { return nil }
  return Int(text.dropFirst("fake-tag:".count))
}

/// The engine's state as CKSyncEngine serializes it: tokens and pending changes.
struct FakeState: Codable {
  /// The account this state belongs to; nil before the engine first looked.
  var account: String?
  var databaseToken = 0
  var zoneToken: Int?
  var zoneGeneration = 0
  var pendingSaves: [String] = []
  var pendingZoneSave = false
  var pendingZoneDelete = false
}

/// CKSyncEngine's contract over one zone of `FakeCloud`, in manual mode.
final class FakeEngine: Transport, @unchecked Sendable {
  /// CKSyncEngine sends at most this many changes a request (Apple's CKSyncEngine page); the
  /// fake's fetch pages are the same size.
  static let batch = 250
  /// The largest record state the fake accepts, in bytes (CloudKit's limit is about 1 MB per record).
  static let recordLimit = 1_000_000
  let host: Host
  let zoneName: String
  var state: FakeState
  let cloud = FakeCloud.shared
  /// One command at a time, as from several threads the real engine takes them safely.
  private let commands = NSLock()

  init(host: Host, zone: String, serialization: String?) throws {
    self.host = host
    self.zoneName = zone
    if let serialization {
      guard let data = Data(base64Encoded: serialization), let state = try? JSONDecoder().decode(FakeState.self, from: data)
      else { throw BridgeError(code: "badState", message: "the saved engine state does not decode") }
      self.state = state
    } else {
      self.state = FakeState()
    }
  }

  private func persist() {
    host.send(.state(try! JSONEncoder().encode(state).base64EncodedString()))
  }

  func pending() -> [String] {
    commands.lock()
    defer { commands.unlock() }
    return state.pendingSaves
  }

  func shutdown() {
    host.close()
  }

  func queue(saves: [String]) {
    commands.lock()
    defer { commands.unlock() }
    var seen = Set(state.pendingSaves)
    for name in saves where seen.insert(name).inserted {
      state.pendingSaves.append(name)
    }
    persist()
  }

  func createZone() {
    commands.lock()
    defer { commands.unlock() }
    state.pendingZoneSave = true
    state.pendingZoneDelete = false
    persist()
  }

  func deleteZone() {
    commands.lock()
    defer { commands.unlock() }
    state.pendingZoneDelete = true
    state.pendingZoneSave = false
    persist()
  }

  /// The account as CKSyncEngine notices it before it syncs, each change reported once.
  private func checkAccount() -> Bool {
    cloud.lock.lock()
    let now = cloud.account
    cloud.lock.unlock()
    let was = state.account
    if was == now, now != nil { return true }
    if was == nil && now == nil { return false }
    switch (was, now) {
    case (nil, .some):
      state.account = now
      persist()
      host.send(.account("signIn"))
    case (.some, nil):
      // Signed out: the engine drops its pending changes and stays dormant.
      state = FakeState(account: nil)
      persist()
      host.send(.account("signOut"))
    default:
      // Another account: everything the engine knew belongs to the other one.
      state = FakeState(account: now)
      persist()
      host.send(.account("switchAccounts"))
    }
    return now != nil
  }

  func send() -> Result<Void, BridgeError> {
    commands.lock()
    defer { commands.unlock() }
    guard checkAccount() else { return .failure(BridgeError(code: "notAuthenticated", message: "no iCloud account")) }
    sendDatabaseChanges()
    // Names queued again during this send go with the next one.
    var round = Set(state.pendingSaves)
    while true {
      let names = Array(state.pendingSaves.filter { round.contains($0) }.prefix(FakeEngine.batch))
      if names.isEmpty { break }
      // The record provider: a record is sent, an explicit drop leaves the pending changes, and no
      // usable answer keeps the save pending, skipped until this send ends.
      var records: [WireRecord] = []
      var taken = Set<String>()
      for name in names {
        switch host.record(zone: zoneName, name: name) {
        case .record(let record):
          records.append(record)
          taken.insert(name)
        case .drop:
          taken.insert(name)
        case .unavailable:
          break
        }
      }
      round.subtract(names)
      state.pendingSaves.removeAll { taken.contains($0) }
      // A batch with nothing to save is not sent (seen on the real container).
      if records.isEmpty {
        persist()
        continue
      }
      let (saved, failed, waiting) = save(records)
      // Saves the engine retries itself stay pending; this send does not ask for them again.
      for failure in waiting where !state.pendingSaves.contains(failure.name) {
        state.pendingSaves.append(failure.name)
      }
      let answer = host.sent(saved: saved, failed: failed, waiting: waiting)
      if answer.createZone { state.pendingZoneSave = true }
      var seen = Set(state.pendingSaves)
      for name in answer.requeue where seen.insert(name).inserted {
        state.pendingSaves.append(name)
      }
      persist()
      if failed.contains(where: { $0.code == "quotaExceeded" }) { break }
    }
    return .success(())
  }

  private func sendDatabaseChanges() {
    guard state.pendingZoneSave || state.pendingZoneDelete else { return }
    cloud.lock.lock()
    let db = cloud.database
    let zone = db.zone(zoneName)
    var saved: [String] = []
    var deleted: [String] = []
    var failed: [WireZoneFailure] = []
    if state.pendingZoneDelete && cloud.zoneDeleteFails {
      // Not deleted, and still pending: the engine tries again with every send.
      failed.append(WireZoneFailure(zone: zoneName, code: "networkFailure"))
      cloud.lock.unlock()
      host.send(.sentDatabase(saved: saved, deleted: deleted, failed: failed))
      persist()
      return
    }
    if state.pendingZoneDelete {
      if zone.exists {
        zone.records = [:]
        zone.exists = false
        zone.generation += 1
        zone.deletedReason = "deleted"
        db.note(zoneName, deleted: "deleted")
      }
      // Deleting a zone that is already gone succeeds (seen on the real container).
      deleted.append(zoneName)
    } else {
      if !zone.exists {
        zone.exists = true
        zone.deletedReason = nil
        db.note(zoneName, deleted: nil)
      }
      saved.append(zoneName)
    }
    cloud.lock.unlock()
    state.pendingZoneSave = false
    state.pendingZoneDelete = false
    host.send(.sentDatabase(saved: saved, deleted: deleted, failed: failed))
    persist()
  }

  private func save(_ records: [WireRecord]) -> ([WireSaved], [WireFailure], [WireFailure]) {
    var saved: [WireSaved] = []
    var failed: [WireFailure] = []
    var waiting: [WireFailure] = []
    cloud.lock.lock()
    defer { cloud.lock.unlock() }
    let db = cloud.database
    let zone = db.zone(zoneName)
    cloud.count("saveRequests")
    for record in records {
      func fail(_ code: String, _ server: WireRecord? = nil) {
        failed.append(WireFailure(zone: zoneName, name: record.name, code: code, server: server))
      }
      if cloud.rateLimited {
        waiting.append(WireFailure(zone: zoneName, name: record.name, code: "requestRateLimited"))
        continue
      }
      guard zone.exists else {
        fail(zone.deletedReason == "purged" ? "userDeletedZone" : "zoneNotFound")
        continue
      }
      if record.state.count / 4 * 3 > FakeEngine.recordLimit {
        // CloudKit refuses a record over its size limit (a 1.2 MB one, seen on the real container).
        fail("limitExceeded")
        continue
      }
      let stored = zone.records[record.name]
      if let quota = cloud.quota, db.used - (stored?.state.count ?? 0) + record.state.count > quota {
        fail("quotaExceeded")
        continue
      }
      if let stored, fakeTag(record.system) != stored.tag {
        // A save carries the change tag it was built on; another one means the server moved on.
        cloud.count("conflicts")
        fail("serverRecordChanged", WireRecord(zone: zoneName, name: record.name, kind: stored.kind, version: stored.version,
          state: stored.state, system: fakeSystem(stored.tag)))
        continue
      }
      if stored == nil, record.system != nil {
        // Saved on a tag of a record the server no longer has (its zone was made again).
        fail("unknownItem")
        continue
      }
      cloud.tags += 1
      zone.seq += 1
      zone.records[record.name] = FakeZone.Stored(kind: record.kind, version: record.version, state: record.state,
        tag: cloud.tags, seq: zone.seq)
      cloud.count("savedRecords")
      saved.append(WireSaved(zone: zoneName, name: record.name, system: fakeSystem(cloud.tags)))
    }
    return (saved, failed, waiting)
  }

  func fetch() -> Result<Void, BridgeError> {
    commands.lock()
    defer { commands.unlock() }
    guard checkAccount() else { return .failure(BridgeError(code: "notAuthenticated", message: "no iCloud account")) }
    cloud.lock.lock()
    let nothing = cloud.fetchesNothing
    cloud.lock.unlock()
    if nothing { return .success(()) }
    // The database's changes first: zones made or deleted since this device last looked.
    cloud.lock.lock()
    let db = cloud.database
    let changes = db.log.filter { $0.seq > state.databaseToken }
    let databaseSeq = db.seq
    cloud.lock.unlock()
    if !changes.isEmpty {
      var modified: [String] = []
      var deleted: [WireZoneDeletion] = []
      for change in changes {
        if let reason = change.deleted {
          modified.removeAll { $0 == change.zone }
          deleted.append(WireZoneDeletion(zone: change.zone, reason: reason))
          if change.zone == zoneName { state.zoneToken = nil }
        } else if !modified.contains(change.zone) {
          modified.append(change.zone)
        }
      }
      host.send(.database(modified: modified, deleted: deleted))
    }
    state.databaseToken = databaseSeq
    persist()
    while true {
      cloud.lock.lock()
      cloud.count("fetchRequests")
      let zone = cloud.database.zone(zoneName)
      guard zone.exists else {
        cloud.lock.unlock()
        break
      }
      if state.zoneGeneration != zone.generation {
        // The zone was made again since this token: CloudKit answers changeTokenExpired and
        // CKSyncEngine fetches the zone from the start.
        state.zoneToken = nil
        state.zoneGeneration = zone.generation
      }
      let after = state.zoneToken ?? 0
      let changed = zone.records.filter { $0.value.seq > after }.sorted { $0.value.seq < $1.value.seq }
      var page = Array(changed.prefix(FakeEngine.batch))
      let last = page.last?.value.seq ?? zone.seq
      cloud.count("fetchedRecords", page.count)
      cloud.lock.unlock()
      state.zoneToken = last
      if page.isEmpty {
        persist()
        break
      }
      page.shuffle()
      host.send(.fetched(
        modified: page.map { WireRecord(zone: zoneName, name: $0.key, kind: $0.value.kind, version: $0.value.version,
          state: $0.value.state, system: fakeSystem($0.value.tag)) },
        deleted: []))
      // Persisted after the page it covers, as CKSyncEngine's stateUpdate comes after its changes.
      persist()
      if changed.count <= page.count { break }
    }
    return .success(())
  }
}

/// The fake iCloud's controls, for tests: nil for a command that is not one of them.
func fakeControl(_ command: String, _ args: [String: Any]) -> [String: Any]? {
  let cloud = FakeCloud.shared
  switch command {
  case "fakeReset":
    cloud.reset()
    return [:]
  case "fakeAccount":
    cloud.lock.lock()
    defer { cloud.lock.unlock() }
    if let status = args["status"] as? String { cloud.status = status }
    if let user = args["user"] as? String { cloud.user = user }
    return [:]
  case "fakeRateLimit":
    cloud.lock.lock()
    defer { cloud.lock.unlock() }
    cloud.rateLimited = args["on"] as? Bool ?? false
    return [:]
  case "fakeZoneDeleteFails":
    cloud.lock.lock()
    defer { cloud.lock.unlock() }
    cloud.zoneDeleteFails = args["on"] as? Bool ?? false
    return [:]
  case "fakeFetchesNothing":
    cloud.lock.lock()
    defer { cloud.lock.unlock() }
    cloud.fetchesNothing = args["on"] as? Bool ?? false
    return [:]
  case "fakeQuota":
    cloud.lock.lock()
    defer { cloud.lock.unlock() }
    cloud.quota = args["bytes"] as? Int
    return [:]
  case "fakeDeleteZone":
    // The zone deleted on the server: by another device (`deleted`), by the user in Settings
    // (`purged`), or by an Advanced Data Protection reset (`encryptedDataReset`).
    cloud.lock.lock()
    defer { cloud.lock.unlock() }
    let name = args["zone"] as? String ?? ""
    let reason = args["reason"] as? String ?? "deleted"
    let db = cloud.database
    let zone = db.zone(name)
    zone.records = [:]
    zone.exists = false
    zone.generation += 1
    zone.deletedReason = reason
    db.note(name, deleted: reason)
    return [:]
  case "fakeRecord":
    cloud.lock.lock()
    defer { cloud.lock.unlock() }
    let zone = args["zone"] as? String ?? ""
    let name = args["name"] as? String ?? ""
    guard let stored = cloud.database.zones[zone]?.records[name] else { return ["record": NSNull()] }
    return ["record": ["zone": zone, "name": name, "kind": stored.kind, "version": stored.version, "state": stored.state,
      "system": fakeSystem(stored.tag)]]
  case "fakePut":
    // A record as another device saves it, whatever the tag.
    cloud.lock.lock()
    defer { cloud.lock.unlock() }
    guard let record = args["record"] as? [String: Any], let zoneName = record["zone"] as? String,
      let name = record["name"] as? String
    else { return ["error": ["code": "invalidArguments", "message": "fakePut needs a record"]] }
    let db = cloud.database
    let zone = db.zone(zoneName)
    if !zone.exists {
      zone.exists = true
      zone.deletedReason = nil
      db.note(zoneName, deleted: nil)
    }
    cloud.tags += 1
    zone.seq += 1
    zone.records[name] = FakeZone.Stored(kind: record["kind"] as? String ?? "", version: (record["version"] as? NSNumber)?.int64Value ?? 0,
      state: record["state"] as? String ?? "", tag: cloud.tags, seq: zone.seq)
    return ["system": fakeSystem(cloud.tags)]
  case "fakeStats":
    cloud.lock.lock()
    defer { cloud.lock.unlock() }
    var stats: [String: Any] = cloud.stats
    stats["records"] = cloud.databases.values.reduce(0) { $0 + $1.zones.values.reduce(0) { $0 + $1.records.count } }
    stats["storedBytes"] = cloud.database.used
    return stats
  default:
    return nil
  }
}
