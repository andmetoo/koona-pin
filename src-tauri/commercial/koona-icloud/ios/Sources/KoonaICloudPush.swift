// Koona Pin Commercial License (LICENSE-COMMERCIAL.md, see NOTICE.md in `commercial`).

import CloudKit
import ObjectiveC
import UIKit
import os

// CloudKit's silent pushes on the iPhone. The app runs CKSyncEngine manual (the app's
// `commercial/sync/icloud.rs`), so a push starts nothing by itself: here the app delegate's
// `application(_:didReceiveRemoteNotification:fetchCompletionHandler:)` hands each CloudKit push to
// Rust (`src/push.rs`), whose worker runs a whole sync and answers it through `koona_icloud_push_done`.
// The completion handler is called once: with Rust's answer, or by itself after `limit`.
//
// Tauri gives a plugin no app-delegate callback. The delegate is tao's `AppDelegate`, a class tao
// declares with the Objective-C runtime when the event loop is made, and it does not answer remote
// notifications. Rust calls `koona_icloud_listen_pushes` from this plugin's setup, which Tauri runs
// after that class exists and before `UIApplicationMain` makes the delegate and hands it to UIKit, so
// the methods added here are in place when UIKit reads which ones its delegate answers. A method the
// class has already is left alone. Only public runtime calls, as koona-mobile's form-bar fix.
//
// The app registers for remote notifications at every launch; that asks the person nothing (only
// alerts, badges and sounds need their permission, and the app asks for none) and works the same
// whether iCloud sync is on or off. The engine's database subscription decides what is pushed.

public typealias KoonaICloudPushed = @convention(c) (UInt64) -> Void
typealias KoonaICloudFetchHandler = @convention(block) (UIBackgroundFetchResult) -> Void

private let pushLog = Logger(subsystem: Bundle.main.bundleIdentifier ?? "koona-icloud", category: "icloud")

/// The pushes Rust has not answered yet. Main thread only: UIKit calls the delegate there, and Rust's
/// answers are moved there.
private enum Pushes {
  /// iOS allows a push 30 seconds of background time; the handler is called by this, whatever Rust says.
  static let limit: TimeInterval = 25
  static var pushed: KoonaICloudPushed?
  static var next: UInt64 = 1
  static var waiting: [UInt64: (handler: KoonaICloudFetchHandler, since: Date)] = [:]

  static func received(_ userInfo: NSDictionary, _ handler: @escaping KoonaICloudFetchHandler) {
    // Not CloudKit's: the app sends no pushes of its own.
    guard let info = userInfo as? [AnyHashable: Any], let note = CKNotification(fromRemoteNotificationDictionary: info),
      let pushed
    else {
      pushLog.notice("A push that is not CloudKit's, answered noData")
      handler(.noData)
      return
    }
    let id = next
    next += 1
    waiting[id] = (handler, Date())
    let state = UIApplication.shared.applicationState == .active ? "on the screen" : "behind the screen"
    pushLog.notice("iCloud push \(id, privacy: .public) received \(state, privacy: .public) (\(note.notificationType.rawValue, privacy: .public))")
    DispatchQueue.main.asyncAfter(deadline: .now() + limit) { finish(id, .failed, late: true) }
    pushed(id)
  }

  static func finish(_ id: UInt64, _ result: UIBackgroundFetchResult, late: Bool = false) {
    guard let entry = waiting.removeValue(forKey: id) else { return }
    let seconds = String(format: "%.1f", Date().timeIntervalSince(entry.since))
    let answer = result == .newData ? "newData" : result == .noData ? "noData" : "failed"
    pushLog.notice("iCloud push \(id, privacy: .public) answered \(answer, privacy: .public) after \(seconds, privacy: .public) s\(late ? ", the sync did not end in time" : "", privacy: .public)")
    entry.handler(result)
  }
}

/// Adds `block` as the delegate class's `selector` unless the class answers it already.
private func add(_ selector: Selector, to delegate: AnyClass, _ block: Any, _ types: String) -> Bool {
  if class_addMethod(delegate, selector, imp_implementationWithBlock(block), types) {
    return true
  }
  pushLog.error("The app delegate answers \(NSStringFromSelector(selector), privacy: .public) already; left as it is")
  return false
}

/// Takes the app delegate's remote-notification callbacks and registers for remote notifications once
/// the app has launched. `pushed` is Rust's, called on the main thread with each CloudKit push's id.
/// Answers whether the push callback went in; Rust calls it once.
@_cdecl("koona_icloud_listen_pushes")
public func koonaICloudListenPushes(_ pushed: KoonaICloudPushed) -> Bool {
  guard let delegate = NSClassFromString("AppDelegate") else {
    pushLog.error("No app delegate class: CloudKit pushes start no sync")
    return false
  }
  Pushes.pushed = pushed

  let receive: @convention(block) (AnyObject, UIApplication, NSDictionary, @escaping KoonaICloudFetchHandler) -> Void = {
    _, _, userInfo, handler in Pushes.received(userInfo, handler)
  }
  let installed = add(
    #selector(UIApplicationDelegate.application(_:didReceiveRemoteNotification:fetchCompletionHandler:)), to: delegate,
    receive, "v@:@@@?")
  // The two answers to the registration, for the log only: the token goes to CloudKit by itself and is
  // never written down here.
  let registered: @convention(block) (AnyObject, UIApplication, NSData) -> Void = { _, _, _ in
    pushLog.notice("Registered for remote notifications")
  }
  _ = add(
    #selector(UIApplicationDelegate.application(_:didRegisterForRemoteNotificationsWithDeviceToken:)), to: delegate,
    registered, "v@:@@")
  let failed: @convention(block) (AnyObject, UIApplication, NSError) -> Void = { _, _, error in
    pushLog.error("Remote notifications unavailable: \(error.domain, privacy: .public) \(error.code, privacy: .public)")
  }
  _ = add(
    #selector(UIApplicationDelegate.application(_:didFailToRegisterForRemoteNotificationsWithError:)), to: delegate,
    failed, "v@:@@")

  var launched: NSObjectProtocol?
  launched = NotificationCenter.default.addObserver(
    forName: UIApplication.didFinishLaunchingNotification, object: nil, queue: .main
  ) { _ in
    UIApplication.shared.registerForRemoteNotifications()
    if let launched { NotificationCenter.default.removeObserver(launched) }
  }
  return installed
}

/// Rust's answer to a push: `result` is `UIBackgroundFetchResult`'s raw value. Any thread.
@_cdecl("koona_icloud_push_done")
public func koonaICloudPushDone(_ id: UInt64, _ result: UInt8) {
  let answer = UIBackgroundFetchResult(rawValue: UInt(result)) ?? .failed
  DispatchQueue.main.async { Pushes.finish(id, answer) }
}
