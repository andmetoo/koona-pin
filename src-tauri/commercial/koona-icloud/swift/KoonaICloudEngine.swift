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
    let engine = self.engine!
    let zoneID = self.zoneID
    return blocking {
      do {
        try await engine.sendChanges(CKSyncEngine.SendChangesOptions(scope: .zoneIDs([zoneID])))
        return .success(())
      } catch {
        return .failure(BridgeError(error))
      }
    }
  }

  func fetch() -> Result<Void, BridgeError> {
    let engine = self.engine!
    let zoneID = self.zoneID
    return blocking {
      do {
        try await engine.fetchChanges(CKSyncEngine.FetchChangesOptions(scope: .zoneIDs([zoneID])))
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
    case .willFetchChanges, .willFetchRecordZoneChanges, .didFetchRecordZoneChanges, .didFetchChanges, .willSendChanges,
      .didSendChanges:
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
    for failure in sent.failedRecordSaves {
      let id = failure.record.recordID
      let code = failure.error.code
      switch code {
      case .networkFailure, .networkUnavailable, .zoneBusy, .serviceUnavailable, .notAuthenticated, .operationCancelled,
        .requestRateLimited, .accountTemporarilyUnavailable:
        // CKSyncEngine keeps these pending and retries them by itself.
        break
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
  }

  func nextRecordZoneChangeBatch(_ context: CKSyncEngine.SendChangesContext, syncEngine: CKSyncEngine) async
    -> CKSyncEngine.RecordZoneChangeBatch?
  {
    let pending = syncEngine.state.pendingRecordZoneChanges.filter { context.options.scope.contains($0) }
    if pending.isEmpty { return nil }
    let host = self.host
    return await CKSyncEngine.RecordZoneChangeBatch(pendingChanges: pending) { [self] id in
      host.record(zone: id.zoneID.zoneName, name: id.recordName).flatMap { self.record($0) }
    }
  }
}
