// Koona Pin Commercial License (LICENSE-COMMERCIAL.md, see NOTICE.md in `commercial`).

import CloudKit
import Foundation

// The transport of iCloud sync as a C interface Rust calls (src/bridge.rs), in the same shape as
// koona-appstore's Mac bridge: a command and its JSON in, JSON out, and one callback for events.
// The library's side (which records changed, what a record holds, how a fetched one is applied)
// is Rust's; this side only moves records.
//
// The CloudKit schema, fixed for good (a production schema only grows):
// - one record type, `Entity`, for every kind of record the library has;
// - three fields, all encrypted: `k` (String, the kind), `n` (Int64, the model version that wrote
//   it) and `s` (Bytes, the record's whole state);
// - one zone per library in the user's private database; the record name is the record's uid.
//
// Two engines answer the same commands: `cloudkit`, the real CKSyncEngine (KoonaICloudEngine.swift),
// and `fake`, CloudKit's contract in process (KoonaICloudFake.swift), compiled only into the
// crate's tests (`-D KOONA_ICLOUD_FAKE`), never into a shipped build.
//
// The engine calls Rust back through `callback(handle, eventJSON) -> replyJSON`, on whatever thread
// it runs; Rust allocates the reply and frees it with the `free` it passed. Commands block the
// calling thread until their events are handled, so Rust never calls them on the main thread.

/// The one iCloud container. Another container is another build (the entitlements list the
/// containers a build may use) and a fresh upload from a device.
let containerIdentifier = "iCloud.app.koona.pin"
let recordType = "Entity"

public typealias KoonaICloudCallback = @convention(c) (UInt64, UnsafePointer<CChar>) -> UnsafeMutablePointer<CChar>?
public typealias KoonaICloudFreeReply = @convention(c) (UnsafeMutablePointer<CChar>?) -> Void

/// A record as it crosses the interface. `state` and `system` are base64; `system` is the
/// CKRecord's system fields (`encodeSystemFields`) it was last saved or fetched with, which carry
/// its change tag, and null for a record the server has never seen from this device.
struct WireRecord: Codable {
  var zone: String
  var name: String
  var kind: String
  var version: Int64
  var state: String
  var system: String?
}

struct WireSaved: Codable {
  var zone: String
  var name: String
  var system: String
}

struct WireRecordID: Codable {
  var zone: String
  var name: String
}

/// A save CloudKit refused, by name; `server` is the server's record for `serverRecordChanged`.
struct WireFailure: Codable {
  var zone: String
  var name: String
  var code: String
  var server: WireRecord?
}

struct WireZoneDeletion: Codable {
  var zone: String
  var reason: String
}

struct WireZoneFailure: Codable {
  var zone: String
  var code: String
}

/// What an engine reports, as Rust reads it (`Event` in src/bridge.rs).
enum Event {
  /// The engine's state to persist with the changes fetched before it.
  case state(String)
  case account(String)
  /// Zones made or deleted in the database since the last fetch, every zone of the account.
  case database(modified: [String], deleted: [WireZoneDeletion])
  case fetched(modified: [WireRecord], deleted: [WireRecordID])
  /// `waiting`: saves that failed with a code the engine retries itself; still pending.
  case sent(saved: [WireSaved], failed: [WireFailure], waiting: [WireFailure])
  case sentDatabase(saved: [String], deleted: [String], failed: [WireZoneFailure])
  /// The record provider asks what the library holds under this name now.
  case record(zone: String, name: String)
  /// A zone's fetch ended with an error (`didFetchRecordZoneChanges`).
  case fetchFailed(zone: String, code: String)

  var json: [String: Any] {
    func encoded<T: Encodable>(_ value: T) -> Any {
      let data = try! JSONEncoder().encode(value)
      return try! JSONSerialization.jsonObject(with: data)
    }
    switch self {
    case .state(let s): return ["event": "state", "state": s]
    case .account(let change): return ["event": "account", "change": change]
    case .database(let m, let d): return ["event": "database", "modified": m, "deleted": encoded(d)]
    case .fetched(let m, let d): return ["event": "fetched", "modified": encoded(m), "deleted": encoded(d)]
    case .sent(let s, let f, let w): return ["event": "sent", "saved": encoded(s), "failed": encoded(f), "waiting": encoded(w)]
    case .sentDatabase(let s, let d, let f): return ["event": "sentDatabase", "saved": s, "deleted": d, "failed": encoded(f)]
    case .record(let zone, let name): return ["event": "record", "zone": zone, "name": name]
    case .fetchFailed(let zone, let code): return ["event": "fetchFailed", "zone": zone, "code": code]
    }
  }
}

/// What Rust answers to `sent`: names to save again (conflicts it joined into a state the server
/// has not got yet), and whether to make the zone again before them.
struct SentReply {
  var requeue: [String] = []
  var createZone = false
}

/// What the record provider got for a name.
enum Provided {
  /// The record to send.
  case record(WireRecord)
  /// The driver has nothing to send under this name: the pending save is removed.
  case drop
  /// No usable answer (no handler, a handler that failed, a reply that does not read, an engine
  /// being closed): the save stays pending and is skipped until the send in progress ends.
  case unavailable
}

/// Rust on the other side of a handle.
final class Host: @unchecked Sendable {
  let handle: UInt64
  let callback: KoonaICloudCallback
  let free: KoonaICloudFreeReply
  private let lock = NSLock()
  private var closed = false

  init(handle: UInt64, callback: @escaping KoonaICloudCallback, free: @escaping KoonaICloudFreeReply) {
    self.handle = handle
    self.callback = callback
    self.free = free
  }

  /// No event reaches Rust any more: the engine is being closed.
  func close() {
    lock.lock()
    closed = true
    lock.unlock()
  }

  var isClosed: Bool {
    lock.lock()
    defer { lock.unlock() }
    return closed
  }

  /// The event to Rust and its reply; nil once closed or when the reply does not read.
  @discardableResult
  func send(_ event: Event) -> Any? {
    if isClosed { return nil }
    let data = try! JSONSerialization.data(withJSONObject: event.json)
    let text = String(data: data, encoding: .utf8)!
    guard let reply = text.withCString({ callback(handle, $0) }) else { return nil }
    defer { free(reply) }
    return try? JSONSerialization.jsonObject(with: Data(String(cString: reply).utf8), options: [.fragmentsAllowed])
  }

  /// The record provider: the library's record under this name now (`{record}`), an explicit
  /// `{"drop": true}`, or anything else, which keeps the save pending.
  func record(zone: String, name: String) -> Provided {
    guard let reply = send(.record(zone: zone, name: name)) as? [String: Any] else { return .unavailable }
    if reply["drop"] as? Bool == true { return .drop }
    guard let data = try? JSONSerialization.data(withJSONObject: reply),
      let record = try? JSONDecoder().decode(WireRecord.self, from: data), Data(base64Encoded: record.state) != nil
    else { return .unavailable }
    return .record(record)
  }

  func sent(saved: [WireSaved], failed: [WireFailure], waiting: [WireFailure] = []) -> SentReply {
    let answer = send(.sent(saved: saved, failed: failed, waiting: waiting)) as? [String: Any] ?? [:]
    return SentReply(requeue: answer["requeue"] as? [String] ?? [], createZone: answer["createZone"] as? Bool ?? false)
  }
}

/// A failure a command answers with: `{"error": {"code", "message"}}`.
struct BridgeError: Error {
  var code: String
  var message: String

  var json: [String: Any] { ["error": ["code": code, "message": message]] }

  init(code: String, message: String) {
    self.code = code
    self.message = message
  }

  init(_ error: Error) {
    if let ck = error as? CKError {
      self.init(code: ckCodeName(ck.code), message: ck.localizedDescription)
    } else if let bridge = error as? BridgeError {
      self = bridge
    } else {
      self.init(code: "failed", message: "\(error)")
    }
  }
}

/// The names Rust reads (`FailureCode` in src/bridge.rs); others go as `other:<number>`.
func ckCodeName(_ code: CKError.Code) -> String {
  switch code {
  case .serverRecordChanged: return "serverRecordChanged"
  case .quotaExceeded: return "quotaExceeded"
  case .zoneNotFound: return "zoneNotFound"
  case .userDeletedZone: return "userDeletedZone"
  case .unknownItem: return "unknownItem"
  case .batchRequestFailed: return "batchRequestFailed"
  case .limitExceeded: return "limitExceeded"
  case .notAuthenticated: return "notAuthenticated"
  case .accountTemporarilyUnavailable: return "accountTemporarilyUnavailable"
  case .networkFailure: return "networkFailure"
  case .networkUnavailable: return "networkUnavailable"
  case .serviceUnavailable: return "serviceUnavailable"
  case .requestRateLimited: return "requestRateLimited"
  case .zoneBusy: return "zoneBusy"
  case .operationCancelled: return "operationCancelled"
  case .permissionFailure: return "permissionFailure"
  case .missingEntitlement: return "missingEntitlement"
  case .badContainer: return "badContainer"
  case .changeTokenExpired: return "changeTokenExpired"
  case .invalidArguments: return "invalidArguments"
  case .internalError: return "internalError"
  case .serverRejectedRequest: return "serverRejectedRequest"
  case .partialFailure: return "partialFailure"
  default: return "other:\(code.rawValue)"
  }
}

/// What both engines do for one zone of the private database.
protocol Transport: AnyObject {
  /// The pending record saves of the zone, by name.
  func pending() -> [String]
  /// Stops the engine: no event reaches Rust after it returns, and running work is cancelled.
  func shutdown()
  func queue(saves: [String])
  func createZone()
  func deleteZone()
  func send() -> Result<Void, BridgeError>
  func fetch() -> Result<Void, BridgeError>
}

/// Blocks the calling thread (never the main one) until an async call finishes.
func blocking<T: Sendable>(_ work: @escaping @Sendable () async -> T) -> T {
  let done = DispatchSemaphore(value: 0)
  let box = Box<T>()
  Task.detached {
    box.value = await work()
    done.signal()
  }
  done.wait()
  return box.value!
}

final class Box<T>: @unchecked Sendable {
  var value: T?
}

// MARK: - The C interface

final class Engines: @unchecked Sendable {
  static let shared = Engines()
  private let lock = NSLock()
  private var engines: [UInt64: Transport] = [:]

  func get(_ handle: UInt64) -> Transport? {
    lock.lock()
    defer { lock.unlock() }
    return engines[handle]
  }

  func set(_ handle: UInt64, _ engine: Transport?) {
    lock.lock()
    defer { lock.unlock() }
    engines[handle] = engine
  }
}

private func reply(_ object: Any) -> UnsafeMutablePointer<CChar> {
  let data = (try? JSONSerialization.data(withJSONObject: object, options: [.fragmentsAllowed])) ?? Data("null".utf8)
  return strdup(String(data: data, encoding: .utf8)!)!
}

private func reply(_ result: Result<Void, BridgeError>) -> UnsafeMutablePointer<CChar> {
  switch result {
  case .success: return reply([String: Any]())
  case .failure(let error): return reply(error.json)
  }
}

/// Runs one command. `open` names the handle Rust picked and gives the callback the engine keeps;
/// `queue`, `createZone`, `deleteZone`, `send`, `fetch` and `close` act on that handle; the others
/// need no engine (handle 0).
@_cdecl("koona_icloud_call")
public func koonaICloudCall(
  _ handle: UInt64, _ command: UnsafePointer<CChar>, _ args: UnsafePointer<CChar>, _ callback: KoonaICloudCallback,
  _ free: KoonaICloudFreeReply
) -> UnsafeMutablePointer<CChar> {
  let command = String(cString: command)
  let args = (try? JSONSerialization.jsonObject(with: Data(String(cString: args).utf8))) as? [String: Any] ?? [:]
  let engines = Engines.shared
  let fake = (args["engine"] as? String) == "fake"
  #if !KOONA_ICLOUD_FAKE
    if fake { return reply(BridgeError(code: "unavailable", message: "this build has no fake engine").json) }
  #endif
  switch command {
  case "container":
    return reply(["container": containerIdentifier])
  case "open":
    guard let zone = args["zone"] as? String, !zone.isEmpty else {
      return reply(BridgeError(code: "invalidArguments", message: "open needs a zone").json)
    }
    let host = Host(handle: handle, callback: callback, free: free)
    let state = args["state"] as? String
    let manual = args["manual"] as? Bool ?? true
    #if KOONA_ICLOUD_FAKE
      if fake {
        do {
          engines.set(handle, try FakeEngine(host: host, zone: zone, serialization: state))
        } catch {
          return reply(BridgeError(error).json)
        }
        return reply([String: Any]())
      }
    #endif
    guard #available(macOS 14.0, iOS 17.0, *) else {
      return reply(BridgeError(code: "unavailable", message: "CKSyncEngine needs macOS 14 or iOS 17").json)
    }
    do {
      engines.set(handle, try CloudEngine(host: host, zone: zone, serialization: state, manual: manual))
    } catch {
      return reply(BridgeError(error).json)
    }
    return reply([String: Any]())
  case "close":
    engines.get(handle)?.shutdown()
    engines.set(handle, nil)
    return reply([String: Any]())
  case "queue", "createZone", "deleteZone", "send", "fetch", "pending":
    guard let engine = engines.get(handle) else {
      return reply(BridgeError(code: "noEngine", message: "no engine is open under this handle").json)
    }
    switch command {
    case "queue":
      engine.queue(saves: args["names"] as? [String] ?? [])
      return reply([String: Any]())
    case "createZone":
      engine.createZone()
      return reply([String: Any]())
    case "deleteZone":
      engine.deleteZone()
      return reply([String: Any]())
    case "pending": return reply(["names": engine.pending()])
    case "send": return reply(engine.send())
    default: return reply(engine.fetch())
    }
  case "listZones":
    #if KOONA_ICLOUD_FAKE
      if fake { return reply(["zones": FakeCloud.shared.zoneNames()]) }
    #endif
    switch listZones() {
    case .success(let zones): return reply(["zones": zones])
    case .failure(let error): return reply(error.json)
    }
  case "accountStatus":
    #if KOONA_ICLOUD_FAKE
      if fake { return reply(["status": FakeCloud.shared.accountStatus()]) }
    #endif
    switch accountStatus() {
    case .success(let status): return reply(["status": status])
    case .failure(let error): return reply(error.json)
    }
  default:
    #if KOONA_ICLOUD_FAKE
      if let answer = fakeControl(command, args) { return reply(answer) }
    #endif
    return reply(BridgeError(code: "unknownCommand", message: "unknown command \(command)").json)
  }
}

@_cdecl("koona_icloud_free")
public func koonaICloudFree(_ text: UnsafeMutablePointer<CChar>?) {
  Foundation.free(text)
}
