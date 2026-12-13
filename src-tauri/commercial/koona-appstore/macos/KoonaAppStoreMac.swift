// Koona Pin Commercial License (LICENSE-COMMERCIAL.md, see NOTICE.md in `commercial`).

import AppKit
import Foundation
import StoreKit

// Supporter through the Mac App Store (StoreKit 2): a C interface over the StoreKit logic the
// iPhone shares (../ios/Sources/KoonaStore.swift), compiled by the crate's build.rs for macOS with
// its feature `macos` and called by src/macos.rs. The app's Rust side (billing/appstore.rs) asks,
// never the page.
//
// A call names its command, carries its arguments as JSON and answers once through `done`, on any
// thread: status 0 with the answer's JSON, or status 1 with the failure's message and its code
// (`unavailable`, `canceled`, `failed`). The strings live only for the length of the callback.

public typealias KoonaAppStoreDone = @convention(c) (UInt64, Int32, UnsafePointer<CChar>, UnsafePointer<CChar>) -> Void
public typealias KoonaAppStoreReported = @convention(c) (UnsafePointer<CChar>) -> Void

private let store = KoonaStore()

/// Where a Mac manages its subscriptions: `showManageSubscriptions(in:)` is not macOS's, so the App
/// Store app opens at the Apple Account's subscriptions.
private let subscriptions = URL(string: "https://apps.apple.com/account/subscriptions")!

private struct Nothing: Encodable {}

private func answer<T: Encodable>(_ id: UInt64, _ done: KoonaAppStoreDone, _ value: T) {
  guard let data = try? JSONEncoder().encode(value), let json = String(data: data, encoding: .utf8) else {
    fail(id, done, StoreFailure.failed("The answer could not be written"))
    return
  }
  json.withCString { text in "".withCString { none in done(id, 0, text, none) } }
}

private func fail(_ id: UInt64, _ done: KoonaAppStoreDone, _ error: Error) {
  let failure = (error as? StoreFailure) ?? StoreFailure.failed(error.localizedDescription)
  failure.message.withCString { message in failure.code.withCString { code in done(id, 1, message, code) } }
}

private func parsed<T: Decodable>(_ type: T.Type, _ json: String) throws -> T {
  do {
    return try JSONDecoder().decode(type, from: Data(json.utf8))
  } catch {
    throw StoreFailure.failed("The arguments do not read: \(error.localizedDescription)")
  }
}

/// The App Store's purchase sheet over the app's window where the system can (macOS 15.2).
@MainActor private func confirm(_ product: Product, _ options: Set<Product.PurchaseOption>) async throws -> Product.PurchaseResult {
  // The call is the macOS 15.2 SDK's (Xcode 16.2, Swift 6.0.3): an older Xcode still builds the rest.
  #if compiler(>=6.0.3)
    if #available(macOS 15.2, *), let window = NSApp.mainWindow ?? NSApp.windows.first(where: { $0.isVisible && $0.canBecomeMain }) {
      return try await product.purchase(confirmIn: window, options: options)
    }
  #endif
  return try await product.purchase(options: options)
}

@_cdecl("koona_appstore_call")
public func koonaAppStoreCall(_ command: UnsafePointer<CChar>, _ args: UnsafePointer<CChar>, _ id: UInt64, _ done: KoonaAppStoreDone) {
  let command = String(cString: command)
  let args = String(cString: args)
  Task {
    do {
      switch command {
      case "products":
        answer(id, done, try await store.products(try parsed(ProductsArgs.self, args).ids))
      case "buy":
        let buy = try parsed(BuyArgs.self, args)
        answer(id, done, try await store.buy(product: buy.product, accountToken: buy.accountToken, confirm: confirm))
      case "transactions":
        answer(id, done, try await store.transactions(sync: try parsed(TransactionsArgs.self, args).sync))
      case "finish":
        await store.finish(try parsed(FinishArgs.self, args).ids)
        answer(id, done, Nothing())
      case "manage":
        let opened = await MainActor.run { NSWorkspace.shared.open(subscriptions) }
        guard opened else { throw StoreFailure.failed("The App Store's subscriptions could not be opened") }
        answer(id, done, Nothing())
      default:
        throw StoreFailure.failed("No such command: \(command)")
      }
    } catch {
      fail(id, done, error)
    }
  }
}

/// Starts the `Transaction.updates` listener, once: `reported` gets each report as JSON
/// (`{"transactions":[…]}`), on any thread.
@_cdecl("koona_appstore_listen")
public func koonaAppStoreListen(_ reported: KoonaAppStoreReported) {
  store.listen { report in
    guard let data = try? JSONEncoder().encode(report), let json = String(data: data, encoding: .utf8) else { return }
    json.withCString { reported($0) }
  }
}
