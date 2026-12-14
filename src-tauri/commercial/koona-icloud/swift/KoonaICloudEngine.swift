// Koona Pin Commercial License (LICENSE-COMMERCIAL.md, see NOTICE.md in `commercial`).

import CloudKit
import Foundation

// The real engine: one CKSyncEngine over the user's private database in `containerIdentifier`,
// sending and fetching one library's zone. Reached only through `open` with the engine
// `cloudkit`: a binary without the iCloud entitlement that touches CKContainer is killed, so only
// the App Store builds link this crate.

/// The private database, made once per process: CKContainer is cheap but not free.
private let database: CKDatabase = CKContainer(identifier: containerIdentifier).privateCloudDatabase

/// The names of the zones in the account (one per library), the default zone left out.
func listZones() -> Result<[String], BridgeError> {
  let db = database
  return blocking {
    do {
      let zones = try await db.allRecordZones()
      return .success(zones.map { $0.zoneID.zoneName }.filter { $0 != CKRecordZone.ID.defaultZoneName }.sorted())
    } catch {
      return .failure(BridgeError(error))
    }
  }
}

/// `CKContainer.accountStatus`: whether this device has an iCloud account the app may use.
func accountStatus() -> Result<String, BridgeError> {
  blocking {
    do {
      switch try await CKContainer(identifier: containerIdentifier).accountStatus() {
      case .available: return .success("available")
      case .noAccount: return .success("noAccount")
      case .restricted: return .success("restricted")
      case .couldNotDetermine: return .success("couldNotDetermine")
      case .temporarilyUnavailable: return .success("temporarilyUnavailable")
      @unknown default: return .success("unknown")
      }
    } catch {
      return .failure(BridgeError(error))
    }
  }
}

@available(macOS 14.0, iOS 17.0, *)
func zoneDeletionReason(_ reason: CKDatabase.DatabaseChange.Deletion.Reason) -> String {
  switch reason {
  case .deleted: return "deleted"
  case .purged: return "purged"
  case .encryptedDataReset: return "encryptedDataReset"
  @unknown default: return "unknown"
  }
}

/// CKSyncEngine is macOS 14's and iOS 17's; the builds' minimum is macOS 15 and iOS 18. The
/// annotation only lets a check at a lower target (swift-rs's default without
/// `IPHONEOS_DEPLOYMENT_TARGET`) compile.
@available(macOS 14.0, iOS 17.0, *)
final class CloudEngine: CKSyncEngineDelegate, Transport, @unchecked Sendable {
  let host: Host
  let zoneID: CKRecordZone.ID
  var engine: CKSyncEngine!
  /// Saves skipped until the send in progress ends: the provider had no usable answer, or the
  /// engine will retry them itself. Without this a send would ask for them again and again.
  private let deferredLock = NSLock()
  private var deferred = Set<CKRecord.ID>()
  /// The retried failures of the sends since the last `send()` command, by code: that command
  /// fails with one of them, so the driver knows saves are still waiting.
  private var retriedCodes: [CKError.Code: Int] = [:]

  /// The failures CKSyncEngine retries by itself, keeping the save pending (Apple's CKSyncEngine
  /// page, "Error Handling"; `operationCancelled` as Apple's sample treats it).
  static let retriedByEngine: Set<CKError.Code> = [
    .networkFailure, .networkUnavailable, .zoneBusy, .serviceUnavailable, .notAuthenticated, .operationCancelled,
    .requestRateLimited, .accountTemporarilyUnavailable,
  ]

  /// Throws `badState` for a state that does not decode: starting without it would silently drop
  /// its pending saves, so the driver must know and queue them again.
  init(host: Host, zone: String, serialization: String?, manual: Bool) throws {
    self.host = host
    self.zoneID = CKRecordZone.ID(zoneName: zone, ownerName: CKCurrentUserDefaultName)
    var state: CKSyncEngine.State.Serialization?
    if let serialization {
      guard let data = Data(base64Encoded: serialization),
        let decoded = try? JSONDecoder().decode(CKSyncEngine.State.Serialization.self, from: data)
      else { throw BridgeError(code: "badState", message: "the saved engine state does not decode") }
      state = decoded
    }
    var configuration = CKSyncEngine.Configuration(database: database, stateSerialization: state, delegate: self)
    // Manual: nothing goes or comes until the driver asks (`send`, `fetch`), as Apple documents for
    // tests and for an app that decides when to sync. Automatic: the engine schedules both itself,
    // and the driver may still ask.
    configuration.automaticallySync = !manual
    engine = CKSyncEngine(configuration)
  }

  // MARK: Transport

  func pending() -> [String] {
    engine.state.pendingRecordZoneChanges.compactMap {
      if case .saveRecord(let id) = $0, id.zoneID == zoneID { return id.recordName }
      return nil
    }
  }

  func shutdown() {
    host.close()
    let engine = self.engine!
    blocking { await engine.cancelOperations() }
  }

  private func deferUntilSent(_ ids: [CKRecord.ID]) {
    deferredLock.lock()
    deferred.formUnion(ids)
    deferredLock.unlock()
  }

  private func noteRetried(_ codes: [CKError.Code]) {
    deferredLock.lock()
    for code in codes { retriedCodes[code, default: 0] += 1 }
    deferredLock.unlock()
  }

  private func takeRetried() -> [CKError.Code: Int] {
    deferredLock.lock()
    defer { deferredLock.unlock() }
    let codes = retriedCodes
    retriedCodes = [:]
    return codes
  }

  private func clearDeferred() {
    deferredLock.lock()
    deferred.removeAll()
    deferredLock.unlock()
  }

  private func isDeferred(_ id: CKRecord.ID) -> Bool {
    deferredLock.lock()
    defer { deferredLock.unlock() }
    return deferred.contains(id)
  }

  /// Puts these saves back among the pending changes if the engine took them out.
  private func keepPending(_ ids: [CKRecord.ID], in syncEngine: CKSyncEngine) {
    let pending = Set(syncEngine.state.pendingRecordZoneChanges.compactMap { change -> CKRecord.ID? in
      if case .saveRecord(let id) = change { return id }
      return nil
    })
    let missing = ids.filter { !pending.contains($0) }
    if !missing.isEmpty {
      syncEngine.state.add(pendingRecordZoneChanges: missing.map { .saveRecord($0) })
    }
  }

  func queue(saves: [String]) {
    engine.state.add(pendingRecordZoneChanges: saves.map { .saveRecord(CKRecord.ID(recordName: $0, zoneID: zoneID)) })
  }

  func createZone() {
    engine.state.add(pendingDatabaseChanges: [.saveZone(CKRecordZone(zoneID: zoneID))])
  }

  /// The zone goes with the next send: turning iCloud sync off and deleting its data.
  func deleteZone() {
    engine.state.add(pendingDatabaseChanges: [.deleteZone(zoneID)])
  }

  func send() -> Result<Void, BridgeError> {
    _ = takeRetried()
    let engine = self.engine!
    let zoneID = self.zoneID
    let result: Result<Void, BridgeError> = blocking {
      do {
        try await engine.sendChanges(CKSyncEngine.SendChangesOptions(scope: .zoneIDs([zoneID])))
        return .success(())
      } catch let error as CKError where error.code == .partialFailure {
        // Some saves failed: each one CloudKit will not retry already reached Rust in its `sent`
        // event (seen on the real container: a stale save, a zone not found, an oversized record
        // all end the send so). The retried ones are reported below.
        return .success(())
      } catch {
        return .failure(BridgeError(error))
      }
    }
    guard case .success = result else { return result }
    // Saves the engine keeps for its own retry: still pending, so the send did not finish.
    if let (code, count) = takeRetried().max(by: { $0.value < $1.value }) {
      return .failure(BridgeError(code: ckCodeName(code), message: "\(count) save(s) wait for the engine's retry"))
    }
    return .success(())
  }

  func fetch() -> Result<Void, BridgeError> {
    let engine = self.engine!
    let zoneID = self.zoneID
    return blocking {
      do {
        try await engine.fetchChanges(CKSyncEngine.FetchChangesOptions(scope: .zoneIDs([zoneID])))
        return .success(())
      } catch let error as CKError where error.code == .partialFailure {
        // A zone's own failure already reached Rust as `fetchFailed`.
        return .success(())
      } catch {
        return .failure(BridgeError(error))
      }
    }
  }

  // MARK: Records across the interface

  static func wire(_ record: CKRecord, withState: Bool) -> WireRecord {
    let state = withState ? (record.encryptedValues["s"] as? Data) ?? Data() : Data()
    let version = (record.encryptedValues["n"] as? NSNumber)?.int64Value ?? 0
    return WireRecord(zone: record.recordID.zoneID.zoneName, name: record.recordID.recordName,
      kind: record.encryptedValues["k"] as? String ?? "", version: version,
      state: state.base64EncodedString(), system: systemFields(record))
  }

  static func systemFields(_ record: CKRecord) -> String {
    let archiver = NSKeyedArchiver(requiringSecureCoding: true)
    record.encodeSystemFields(with: archiver)
    archiver.finishEncoding()
    return archiver.encodedData.base64EncodedString()
  }

  /// A CKRecord from what Rust sent: on the system fields it was last saved with (so its change tag
  /// goes with it), or a new one when it has none or they name another record. Nil when its state
  /// does not decode: saving empty bytes would wipe the record on every device.
  func record(_ wire: WireRecord) -> CKRecord? {
    guard let state = Data(base64Encoded: wire.state) else { return nil }
    let id = CKRecord.ID(recordName: wire.name, zoneID: zoneID)
    var kept: CKRecord?
    if let system = wire.system.flatMap({ Data(base64Encoded: $0) }),
      let unarchiver = try? NSKeyedUnarchiver(forReadingFrom: system)
    {
      unarchiver.requiresSecureCoding = true
      kept = CKRecord(coder: unarchiver)
      unarchiver.finishDecoding()
    }
    let record = kept.flatMap { $0.recordID == id && $0.recordType == recordType ? $0 : nil }
      ?? CKRecord(recordType: recordType, recordID: id)
    record.encryptedValues["k"] = wire.kind as NSString
    record.encryptedValues["n"] = NSNumber(value: wire.version)
    record.encryptedValues["s"] = state as NSData
    return record
  }

  // MARK: CKSyncEngineDelegate

  func handleEvent(_ event: CKSyncEngine.Event, syncEngine: CKSyncEngine) async {
    switch event {
    case .stateUpdate(let update):
      let data = try! JSONEncoder().encode(update.stateSerialization)
      host.send(.state(data.base64EncodedString()))
    case .accountChange(let change):
      switch change.changeType {
      case .signIn: host.send(.account("signIn"))
      case .signOut: host.send(.account("signOut"))
      case .switchAccounts: host.send(.account("switchAccounts"))
      @unknown default: host.send(.account("unknown"))
      }
    case .fetchedDatabaseChanges(let changes):
      host.send(.database(
        modified: changes.modifications.map { $0.zoneID.zoneName },
        deleted: changes.deletions.map { WireZoneDeletion(zone: $0.zoneID.zoneName, reason: zoneDeletionReason($0.reason)) }))
    case .fetchedRecordZoneChanges(let changes):
      let modified = changes.modifications.filter { $0.record.recordType == recordType }
        .map { CloudEngine.wire($0.record, withState: true) }
      let deleted = changes.deletions.map { WireRecordID(zone: $0.recordID.zoneID.zoneName, name: $0.recordID.recordName) }
      if !modified.isEmpty || !deleted.isEmpty {
        host.send(.fetched(modified: modified, deleted: deleted))
      }
    case .sentRecordZoneChanges(let sent):
      sentRecords(sent, syncEngine: syncEngine)
    case .sentDatabaseChanges(let sent):
      host.send(.sentDatabase(
        saved: sent.savedZones.map { $0.zoneID.zoneName },
        deleted: sent.deletedZoneIDs.map { $0.zoneName },
        failed: sent.failedZoneSaves.map { WireZoneFailure(zone: $0.zone.zoneID.zoneName, code: ckCodeName($0.error.code)) }
          + sent.failedZoneDeletes.map { WireZoneFailure(zone: $0.key.zoneName, code: ckCodeName($0.value.code)) }))
    case .didFetchRecordZoneChanges(let done):
      if let error = done.error {
        host.send(.fetchFailed(zone: done.zoneID.zoneName, code: ckCodeName(error.code)))
      }
    case .didSendChanges:
      // Skipped saves are asked for again by the next send (in automatic mode, the next one the
      // engine schedules).
      clearDeferred()
    case .willFetchChanges, .willFetchRecordZoneChanges, .didFetchChanges, .willSendChanges:
      break
    @unknown default:
      break
    }
  }

  private func sentRecords(_ sent: CKSyncEngine.Event.SentRecordZoneChanges, syncEngine: CKSyncEngine) {
    let saved = sent.savedRecords.map {
      WireSaved(zone: $0.recordID.zoneID.zoneName, name: $0.recordID.recordName, system: CloudEngine.systemFields($0))
    }
    var failed: [WireFailure] = []
    var retry: [CKRecord.ID] = []
    var retried: [CKRecord.ID] = []
    var deferredIDs: [CKRecord.ID] = []
    var retriedNow: [CKError.Code] = []
    for failure in sent.failedRecordSaves {
      let id = failure.record.recordID
      let code = failure.error.code
      switch code {
      case _ where CloudEngine.retriedByEngine.contains(code):
        // The engine retries these; they must still be pending afterwards (checked below), except
        // after a sign-out, when the engine clears its pending changes on purpose.
        retriedNow.append(code)
        if code != .notAuthenticated && code != .accountTemporarilyUnavailable { retried.append(id) }
        deferredIDs.append(id)
      case .batchRequestFailed:
        // Refused only because another save of its atomic batch failed: it goes again unchanged.
        retry.append(id)
      default:
        let server = code == .serverRecordChanged ? failure.error.serverRecord.map { CloudEngine.wire($0, withState: true) } : nil
        failed.append(WireFailure(zone: id.zoneID.zoneName, name: id.recordName, code: ckCodeName(code), server: server))
      }
    }
    let answer = host.sent(saved: saved, failed: failed)
    if answer.createZone {
      syncEngine.state.add(pendingDatabaseChanges: [.saveZone(CKRecordZone(zoneID: zoneID))])
    }
    retry += answer.requeue.map { CKRecord.ID(recordName: $0, zoneID: zoneID) }
    if !retry.isEmpty {
      // In manual mode these go with the next `send`, not the one running now.
      syncEngine.state.add(pendingRecordZoneChanges: retry.map { .saveRecord($0) })
    }
    // Not asked for again in this send: offline, a send would otherwise spin on them.
    deferUntilSent(deferredIDs)
    noteRetried(retriedNow)
    if !retried.isEmpty {
      // Kept pending whatever the engine does.
      keepPending(retried, in: syncEngine)
    }
  }

  func nextRecordZoneChangeBatch(_ context: CKSyncEngine.SendChangesContext, syncEngine: CKSyncEngine) async
    -> CKSyncEngine.RecordZoneChangeBatch?
  {
    let pending = syncEngine.state.pendingRecordZoneChanges.filter { change in
      guard context.options.scope.contains(change) else { return false }
      if case .saveRecord(let id) = change { return !isDeferred(id) }
      return true
    }
    if pending.isEmpty { return nil }
    let host = self.host
    let outcome = ProviderOutcome()
    let batch = await CKSyncEngine.RecordZoneChangeBatch(pendingChanges: pending) { [self] id in
      switch host.record(zone: id.zoneID.zoneName, name: id.recordName) {
      case .record(let wire):
        if let record = self.record(wire) { return record }
        outcome.add(unavailable: id)
      case .drop:
        outcome.add(dropped: id)
      case .unavailable:
        outcome.add(unavailable: id)
      }
      return nil
    }
    let (dropped, unavailable) = outcome.taken()
    if !dropped.isEmpty {
      // As Apple's sample does: the change is removed explicitly, whatever "skips" means.
      syncEngine.state.remove(pendingRecordZoneChanges: dropped.map { .saveRecord($0) })
    }
    if !unavailable.isEmpty {
      deferUntilSent(unavailable)
      keepPending(unavailable, in: syncEngine)
    }
    return batch
  }
}

/// What the record provider decided, collected across its calls.
final class ProviderOutcome: @unchecked Sendable {
  private let lock = NSLock()
  private var dropped: [CKRecord.ID] = []
  private var unavailable: [CKRecord.ID] = []

  func add(dropped id: CKRecord.ID) {
    lock.lock()
    dropped.append(id)
    lock.unlock()
  }

  func add(unavailable id: CKRecord.ID) {
    lock.lock()
    unavailable.append(id)
    lock.unlock()
  }

  func taken() -> ([CKRecord.ID], [CKRecord.ID]) {
    lock.lock()
    defer { lock.unlock() }
    return (dropped, unavailable)
  }
}
