// Koona Pin Commercial License (LICENSE-COMMERCIAL.md, see NOTICE.md in `commercial`).

import StoreKit
import SwiftRs
import Tauri
import UIKit
import WebKit

// Supporter through the App Store (StoreKit 2) on iOS: the Tauri plugin over the StoreKit logic the
// Mac shares (KoonaStore.swift). The app's Rust side (billing/appstore.rs) calls these commands,
// never the page.

class KoonaAppStorePlugin: Plugin {
  private let store = KoonaStore()

  @objc public override func load(webview: WKWebView) {
    store.listen { [weak self] reported in
      // On the main thread, where the listeners are registered.
      await MainActor.run {
        try? self?.trigger("transactions", data: reported)
      }
    }
  }

  private func reject(_ invoke: Invoke, _ error: Error) {
    if let failure = error as? StoreFailure {
      invoke.reject(failure.message, code: failure.code)
    } else {
      invoke.reject(error.localizedDescription, code: "failed")
    }
  }

  @objc public func products(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(ProductsArgs.self)
    Task {
      do {
        invoke.resolve(try await self.store.products(args.ids))
      } catch {
        self.reject(invoke, error)
      }
    }
  }

  @objc public func buy(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(BuyArgs.self)
    Task { @MainActor in
      do {
        let answer = try await self.store.buy(product: args.product, accountToken: args.accountToken) { product, options in
          if #available(iOS 17.0, *), let scene = self.scene() {
            return try await product.purchase(confirmIn: scene, options: options)
          }
          return try await product.purchase(options: options)
        }
        invoke.resolve(answer)
      } catch {
        self.reject(invoke, error)
      }
    }
  }

  @objc public func transactions(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(TransactionsArgs.self)
    Task {
      do {
        invoke.resolve(try await self.store.transactions(sync: args.sync))
      } catch {
        self.reject(invoke, error)
      }
    }
  }

  @objc public func finish(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(FinishArgs.self)
    Task {
      await self.store.finish(args.ids)
      invoke.resolve()
    }
  }

  @objc public func manage(_ invoke: Invoke) throws {
    Task { @MainActor in
      guard let scene = self.scene() else {
        invoke.reject("No window to show the subscriptions in", code: "failed")
        return
      }
      do {
        try await AppStore.showManageSubscriptions(in: scene)
        invoke.resolve()
      } catch {
        invoke.reject(error.localizedDescription, code: "failed")
      }
    }
  }

  @MainActor private func scene() -> UIWindowScene? {
    let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
    return scenes.first(where: { $0.activationState == .foregroundActive }) ?? scenes.first
  }
}

@_cdecl("init_plugin_koona_appstore")
func initPlugin() -> Plugin {
  return KoonaAppStorePlugin()
}
