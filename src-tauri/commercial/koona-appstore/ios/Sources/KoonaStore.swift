// Koona Pin Commercial License (LICENSE-COMMERCIAL.md, see NOTICE.md in `commercial`).

import Foundation
import StoreKit

// Supporter through the App Store (StoreKit 2): what the iPhone and the Mac share. The app's Rust
// side (billing/appstore.rs) asks through a thin wrapper of each platform: the Tauri plugin on iOS
// (KoonaAppStorePlugin.swift), a C interface on macOS (../../macos/KoonaAppStoreMac.swift). Nothing
// here finishes a transaction on its own: the app finishes one after the server has bound it, so a
// purchase nobody has claimed yet comes back in `Transaction.unfinished` on the next start.
//
// No UIKit, AppKit or Tauri here: this file is compiled for both platforms.

class ProductsArgs: Decodable {
  let ids: [String]
}

class BuyArgs: Decodable {
  let product: String
  let accountToken: String
}

class TransactionsArgs: Decodable {
  let sync: Bool
}

class FinishArgs: Decodable {
  let ids: [String]
}

struct ProductFacts: Encodable {
  let id: String
  let price: String
  let currency: String
  let micros: Int64
  let period: String?
}

struct ProductsAnswer: Encodable {
  let products: [ProductFacts]
  let suspended: Bool
}

struct TransactionFacts: Encodable {
  let id: String
  let originalId: String
  let product: String
  let jws: String
  let accountToken: String?
  let revoked: Bool
  let verified: Bool
  /// When a subscription's period ends (`expirationDate`), in Unix milliseconds; none for the
  /// one-time purchase. An unfinished transaction is not filtered by StoreKit as
  /// `currentEntitlements` is, so the app reads this to tell a live one from an old one.
  let expires: Int64?
}

struct BuyAnswer: Encodable {
  let outcome: String
  let transaction: TransactionFacts?
}

struct TransactionsAnswer: Encodable {
  let unfinished: [TransactionFacts]
  let entitlements: [TransactionFacts]
}

struct Reported: Encodable {
  let transactions: [TransactionFacts]
}

/// A question that failed, as the Rust side reads it: `unavailable` (nothing can be bought here),
/// `canceled` (the Apple Account's sign-in of «Restore purchases» was closed) or `failed`.
struct StoreFailure: Error {
  let code: String
  let message: String

  static func failed(_ message: String) -> StoreFailure { StoreFailure(code: "failed", message: message) }
  static func unavailable(_ message: String) -> StoreFailure { StoreFailure(code: "unavailable", message: message) }
  static func canceled(_ message: String) -> StoreFailure { StoreFailure(code: "canceled", message: message) }
}

/// A transaction as the app reads it, verified by StoreKit or not: the server verifies the JWS
/// either way, and refuses one that does not verify.
func facts(_ result: VerificationResult<Transaction>) -> TransactionFacts {
  let (transaction, verified): (Transaction, Bool) = {
    switch result {
    case .verified(let transaction): return (transaction, true)
    case .unverified(let transaction, _): return (transaction, false)
    }
  }()
  return TransactionFacts(
    id: String(transaction.id),
    originalId: String(transaction.originalID),
    product: transaction.productID,
    jws: result.jwsRepresentation,
    accountToken: transaction.appAccountToken?.uuidString.lowercased(),
    revoked: transaction.revocationDate != nil,
    verified: verified,
    expires: transaction.expirationDate.map { Int64(($0.timeIntervalSince1970 * 1000).rounded()) }
  )
}

/// ISO 8601 of a subscription's period: `P1M`, `P1Y`.
func period(_ period: Product.SubscriptionPeriod) -> String {
  let unit: String = {
    switch period.unit {
    case .day: return "D"
    case .week: return "W"
    case .month: return "M"
    case .year: return "Y"
    @unknown default: return "?"
    }
  }()
  return "P\(period.value)\(unit)"
}

/// StoreKit's side of the purchase flow, the same on both platforms.
final class KoonaStore {
  /// How a platform shows the App Store's purchase sheet: over its scene on iOS, its window on macOS.
  typealias Confirm = @MainActor (Product, Set<Product.PurchaseOption>) async throws -> Product.PurchaseResult

  private var updates: Task<Void, Never>?
  private let productsLock = NSLock()
  private var cachedProducts: [String: Product] = [:]
  private var cachedStorefrontId: String?

  deinit {
    updates?.cancel()
  }

  /// Reports what `Transaction.updates` brings, from the start, as Apple asks: a purchase approved
  /// later (Ask to Buy), a renewal, a refund. The app also reads `Transaction.unfinished` on start,
  /// so one that arrives before its Rust side listens is not lost. Once only.
  func listen(_ report: @escaping @Sendable (Reported) async -> Void) {
    guard updates == nil else { return }
    updates = Task.detached {
      for await result in Transaction.updates {
        await report(Reported(transactions: [facts(result)]))
      }
    }
  }

  private func syncStorefront() async -> String? {
    let currentId = await Storefront.current?.id
    syncStorefrontCache(currentId)
    return currentId
  }

  private func syncStorefrontCache(_ currentId: String?) {
    productsLock.lock()
    defer { productsLock.unlock() }
    if cachedStorefrontId != currentId {
      cachedStorefrontId = currentId
      cachedProducts.removeAll()
    }
  }

  private func cachedProduct(for id: String) -> Product? {
    productsLock.lock()
    defer { productsLock.unlock() }
    return cachedProducts[id]
  }

  private func cacheProducts(
    _ products: [Product],
    replacing requestedIds: [String]? = nil,
    forStorefront expectedStorefrontId: String?
  ) {
    productsLock.lock()
    defer { productsLock.unlock() }
    guard cachedStorefrontId == expectedStorefrontId else { return }
    if let requestedIds = requestedIds {
      for id in requestedIds { cachedProducts.removeValue(forKey: id) }
    }
    for product in products { cachedProducts[product.id] = product }
  }

  /// The prices of these products; one StoreKit does not know is left out.
  func products(_ ids: [String]) async throws -> ProductsAnswer {
    do {
      let storefrontId = await syncStorefront()
      let products = try await Product.products(for: ids)
      cacheProducts(products, replacing: ids, forStorefront: storefrontId)
      let shown = products.map { product in
        ProductFacts(
          id: product.id,
          price: product.displayPrice,
          currency: product.priceFormatStyle.currencyCode,
          micros: NSDecimalNumber(decimal: product.price * 1_000_000).int64Value,
          period: product.subscription.map { period($0.subscriptionPeriod) }
        )
      }
      // In billing retry the subscription gives no access; check each subscription group once.
      var suspended = false
      var seenGroups = Set<String>()
      for product in products {
        guard let subscription = product.subscription else { continue }
        guard seenGroups.insert(subscription.subscriptionGroupID).inserted else { continue }
        let statuses = (try? await subscription.status) ?? []
        if statuses.contains(where: { $0.state == .inBillingRetryPeriod }) {
          suspended = true
          break
        }
      }
      return ProductsAnswer(products: shown, suspended: suspended)
    } catch {
      throw StoreFailure.failed("The App Store's products could not be read: \(error.localizedDescription)")
    }
  }

  /// The App Store's purchase sheet, with `accountToken` as the purchase's `appAccountToken`;
  /// answers when the person has finished with it. Never finishes the transaction.
  @MainActor func buy(product id: String, accountToken: String, confirm: Confirm) async throws -> BuyAnswer {
    guard let token = UUID(uuidString: accountToken) else {
      throw StoreFailure.failed("The account token is not a UUID")
    }
    let storefrontId = await syncStorefront()
    if !AppStore.canMakePayments {
      throw StoreFailure.unavailable("Purchases are not allowed on this device")
    }
    do {
      let product: Product
      if let cached = cachedProduct(for: id) {
        product = cached
      } else {
        guard let fetched = try await Product.products(for: [id]).first else {
          throw StoreFailure.unavailable("The App Store does not sell \(id) here")
        }
        cacheProducts([fetched], replacing: [id], forStorefront: storefrontId)
        product = fetched
      }
      switch try await confirm(product, [.appAccountToken(token)]) {
      case .success(let verification):
        return BuyAnswer(outcome: "purchased", transaction: facts(verification))
      case .pending:
        return BuyAnswer(outcome: "pending", transaction: nil)
      case .userCancelled:
        return BuyAnswer(outcome: "canceled", transaction: nil)
      @unknown default:
        return BuyAnswer(outcome: "error", transaction: nil)
      }
    } catch let failure as StoreFailure {
      throw failure
    } catch let error as Product.PurchaseError {
      switch error {
      case .productUnavailable, .purchaseNotAllowed, .ineligibleForOffer:
        throw StoreFailure.unavailable(error.localizedDescription)
      default:
        throw StoreFailure.failed(error.localizedDescription)
      }
    } catch let error as StoreKitError {
      switch error {
      case .userCancelled:
        return BuyAnswer(outcome: "canceled", transaction: nil)
      case .notAvailableInStorefront, .notEntitled:
        throw StoreFailure.unavailable(error.localizedDescription)
      default:
        throw StoreFailure.failed(error.localizedDescription)
      }
    } catch {
      throw StoreFailure.failed(error.localizedDescription)
    }
  }

  /// The transactions not finished and what the Apple Account owns; with `sync`, after
  /// `AppStore.sync()` (Restore purchases: it may ask for the Apple Account's password).
  func transactions(sync: Bool) async throws -> TransactionsAnswer {
    if sync {
      do {
        try await AppStore.sync()
      } catch StoreKitError.userCancelled {
        throw StoreFailure.canceled("The Apple Account sign-in was cancelled")
      } catch {
        throw StoreFailure.failed("The App Store could not be synced: \(error.localizedDescription)")
      }
    }
    var unfinished: [TransactionFacts] = []
    for await result in Transaction.unfinished {
      unfinished.append(facts(result))
    }
    var entitlements: [TransactionFacts] = []
    for await result in Transaction.currentEntitlements {
      entitlements.append(facts(result))
    }
    return TransactionsAnswer(unfinished: unfinished, entitlements: entitlements)
  }

  /// Finishes the transactions with these ids that are still unfinished, in one pass over what is
  /// unfinished, however many are asked for; stops as soon as all were found.
  func finish(_ ids: [String]) async {
    var left = Set(ids)
    for await result in Transaction.unfinished {
      if left.isEmpty { break }
      let transaction: Transaction
      switch result {
      case .verified(let t): transaction = t
      case .unverified(let t, _): transaction = t
      }
      if left.remove(String(transaction.id)) != nil {
        await transaction.finish()
      }
    }
  }
}
