// Koona Pin Commercial License (LICENSE-COMMERCIAL.md, see NOTICE.md in `commercial`).
package app.koona.pin.play

import android.app.Activity
import android.os.Handler
import android.os.Looper
import android.util.Log
import androidx.appcompat.app.AppCompatActivity
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.Plugin
import com.android.billingclient.api.BillingClient
import com.android.billingclient.api.BillingClient.BillingResponseCode
import com.android.billingclient.api.BillingClient.ConnectionState
import com.android.billingclient.api.BillingClient.ProductType
import com.android.billingclient.api.BillingClientStateListener
import com.android.billingclient.api.BillingFlowParams
import com.android.billingclient.api.BillingResult
import com.android.billingclient.api.PendingPurchasesParams
import com.android.billingclient.api.ProductDetails
import com.android.billingclient.api.Purchase
import com.android.billingclient.api.PurchasesUpdatedListener
import com.android.billingclient.api.QueryProductDetailsParams
import com.android.billingclient.api.QueryPurchasesParams
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicInteger

private const val TAG = "KoonaPlay"

/** A connection attempt to Play that has not answered by then fails what waits for it. */
private const val CONNECT_WAIT_MS = 20_000L

/** The products the sheet shows, by Play's ids. */
@InvokeArg
class ProductsArgs {
  var subscriptions: Array<String> = arrayOf()
  var oneTime: Array<String> = arrayOf()
}

/** One purchase: a base plan of a subscription, or a one-time product (`basePlan` null). */
@InvokeArg
class BuyArgs {
  var product: String = ""
  var basePlan: String? = null
  /** SHA-256 hex of the app's purchase secret: how the server knows the purchase is this app's. */
  var accountId: String = ""
}

/**
 * Supporter through Google Play Billing (NP-154), for the app's Rust side (billing.rs), never the
 * page: the prices (`products`), a purchase (`buy`), what this Google account owns (`purchases`), and
 * the `purchases` event when Play reports a purchase outside `buy` (a slow payment that completed).
 * It never acknowledges or consumes: the server does both once it has verified the purchase, so a
 * purchase nobody claims is refunded by Play after three days.
 */
@TauriPlugin
class KoonaPlayPlugin(activity: Activity) : Plugin(activity), PurchasesUpdatedListener {
  /**
   * The activity Play's sheet opens over. Tauri makes the plugin once, with the first activity, and
   * calls onResume with each activity that comes to the screen (PluginManager), so a recreated
   * activity replaces the one gone.
   */
  @Volatile
  private var current: Activity = activity

  /** The client lives as long as the app: made with the application's context, never an activity's. */
  private val client: BillingClient = BillingClient.newBuilder(activity.applicationContext)
    .setListener(this)
    .enablePendingPurchases(PendingPurchasesParams.newBuilder().enableOneTimeProducts().build())
    .enableAutoServiceReconnection()
    .build()

  /**
   * Play's products by id, from this sheet's `products`: a purchase needs the object. Asked afresh
   * each time the sheet opens, as Google asks: a stale one can make the purchase fail.
   */
  private val details = ConcurrentHashMap<String, ProductDetails>()

  private val lock = Any()

  /** The `buy` waiting for Play's answer, one at a time, and the account id it was made with. */
  private var buying: Invoke? = null
  private var buyingAccount: String? = null

  /** What waits for the connection to Play, and the clock of each call's time limit. */
  private val waiting = Waiting<BillingResult>()
  private val timer = Handler(Looper.getMainLooper())

  /**
   * Runs `action` once connected to Play, with the setup's result; at once when connected. A setup
   * that fails or a connection that drops before it is set up fails what waited, so no call hangs.
   */
  private fun ready(action: (BillingResult) -> Unit) {
    if (client.isReady) return action(BillingResult.newBuilder().setResponseCode(BillingResponseCode.OK).build())
    val failed = { message: String ->
      BillingResult.newBuilder().setResponseCode(BillingResponseCode.SERVICE_DISCONNECTED).setDebugMessage(message).build()
    }
    val timerLock = Any()
    var timerCancelled = false
    lateinit var timeout: Runnable
    timeout = Runnable {
      val stillConnecting = client.connectionState == ConnectionState.CONNECTING
      if (waiting.expire(action, stillConnecting)) {
        Log.w(TAG, "Google Play did not answer the connection in time")
        action(failed("Google Play did not answer the connection in time"))
      }
    }
    val attempt = waiting.startOrJoin(action, stillConnecting = client.connectionState == ConnectionState.CONNECTING) {
      synchronized(timerLock) {
        timerCancelled = true
        timer.removeCallbacks(timeout)
      }
    }
    synchronized(timerLock) {
      if (!timerCancelled) timer.postDelayed(timeout, CONNECT_WAIT_MS)
    }
    if (attempt == 0L) return
    try {
      client.startConnection(object : BillingClientStateListener {
        override fun onBillingSetupFinished(result: BillingResult) {
          waiting.settle(attempt).forEach { it(result) }
        }

        // Later calls reconnect by themselves (enableAutoServiceReconnection); those waiting now fail.
        override fun onBillingServiceDisconnected() {
          waiting.settle(attempt).forEach { it(failed("The connection to Google Play dropped")) }
        }
      })
    } catch (err: Throwable) {
      Log.w(TAG, "Google Play startConnection failed", err)
      waiting.settle(attempt).forEach { it(failed(err.message ?: "Google Play startConnection failed")) }
    }
  }

  override fun onResume(activity: AppCompatActivity) {
    current = activity
  }

  private fun ok(result: BillingResult) = result.responseCode == BillingResponseCode.OK

  private fun reject(invoke: Invoke, result: BillingResult) {
    Log.w(TAG, "Play answered ${result.responseCode}: ${result.debugMessage}")
    invoke.reject(result.debugMessage.ifEmpty { "Google Play answered ${result.responseCode}" }, Catalog.failure(result.responseCode))
  }

  /** Play's products of one type; an empty list for no ids. */
  private fun query(ids: List<String>, type: String, done: (BillingResult, List<ProductDetails>) -> Unit) {
    if (ids.isEmpty()) {
      done(BillingResult.newBuilder().setResponseCode(BillingResponseCode.OK).build(), emptyList())
      return
    }
    val products = ids.map { QueryProductDetailsParams.Product.newBuilder().setProductId(it).setProductType(type).build() }
    client.queryProductDetailsAsync(QueryProductDetailsParams.newBuilder().setProductList(products).build()) { result, queried ->
      val list = queried.productDetailsList
      if (ok(result)) list.forEach { details[it.productId] = it }
      done(result, list)
    }
  }

  @Command
  fun products(invoke: Invoke) {
    val args = invoke.parseArgs(ProductsArgs::class.java)
    ready { setup ->
      if (!ok(setup)) return@ready reject(invoke, setup)
      // Query SUBS and INAPP concurrently to cut Play Store catalog latency in half.
      val remaining = AtomicInteger(2)
      val doneLock = Any()
      var subsResult: BillingResult? = null
      var oneTimeResult: BillingResult? = null
      var subscriptions: List<ProductDetails> = emptyList()
      var oneTime: List<ProductDetails> = emptyList()
      val finishBoth = {
        if (remaining.decrementAndGet() == 0) {
          val (results, items) = synchronized(doneLock) {
            (subsResult!! to oneTimeResult!!) to (subscriptions to oneTime)
          }
          val (sResult, oResult) = results
          val (subsList, oneTimeList) = items
          when {
            !ok(sResult) -> reject(invoke, sResult)
            !ok(oResult) -> reject(invoke, oResult)
            else -> {
              details.keys.retainAll((subsList + oneTimeList).map { it.productId }.toSet())
              val prices = subsList.flatMap { Catalog.subscription(it.productId, offers(it)) } +
                oneTimeList.mapNotNull { Catalog.oneTime(it.productId, options(it)) }
              invoke.resolveObject(Products(prices))
            }
          }
        }
      }
      query(args.subscriptions.toList(), ProductType.SUBS) { r, list ->
        synchronized(doneLock) { subsResult = r; subscriptions = list }
        finishBoth()
      }
      query(args.oneTime.toList(), ProductType.INAPP) { r, list ->
        synchronized(doneLock) { oneTimeResult = r; oneTime = list }
        finishBoth()
      }
    }
  }

  @Command
  fun buy(invoke: Invoke) {
    val args = invoke.parseArgs(BuyArgs::class.java)
    val stale = synchronized(lock) {
      buyingAccount = args.accountId
      buying.also { buying = invoke }
    }
    // A purchase whose answer never came (the sheet lost with its activity): this one replaces it.
    stale?.resolveObject(BuyResult("error", emptyList()))
    val type = if (args.basePlan == null) ProductType.INAPP else ProductType.SUBS
    ready { setup ->
      if (!ok(setup)) return@ready finish(invoke, Catalog.outcome(setup.responseCode, emptyList()), emptyList())
      val known = details[args.product]
      if (known != null) launch(invoke, args, known)
      else query(listOf(args.product), type) { result, found ->
        val product = found.firstOrNull()
        when {
          !ok(result) -> finish(invoke, Catalog.outcome(result.responseCode, emptyList()), emptyList())
          product == null -> finish(invoke, "unavailable", emptyList())
          else -> launch(invoke, args, product)
        }
      }
    }
  }

  /** Play's purchase sheet for this product: its base plan's offer, or its one-time option. */
  private fun launch(invoke: Invoke, args: BuyArgs, product: ProductDetails) {
    val params = BillingFlowParams.ProductDetailsParams.newBuilder().setProductDetails(product)
    val basePlan = args.basePlan
    if (basePlan != null) {
      val offer = Catalog.basePlanOffer(offers(product), basePlan) ?: return finish(invoke, "unavailable", emptyList())
      params.setOfferToken(offer.token)
    } else {
      Catalog.oneTimeOption(options(product))?.token?.let { params.setOfferToken(it) }
    }
    val flow = BillingFlowParams.newBuilder()
      .setProductDetailsParamsList(listOf(params.build()))
      .setObfuscatedAccountId(args.accountId)
      .build()
    val over = current
    over.runOnUiThread {
      if (over.isFinishing || over.isDestroyed) {
        finish(invoke, "error", emptyList())
        return@runOnUiThread
      }
      val active = synchronized(lock) { buying === invoke }
      if (!active) return@runOnUiThread
      val result = client.launchBillingFlow(over, flow)
      // Otherwise the answer comes in onPurchasesUpdated.
      if (!ok(result)) {
        Log.w(TAG, "The purchase did not start: ${result.responseCode} ${result.debugMessage}")
        val claimed = claimInvoke(invoke)
        if (claimed) answerClaimed(invoke, result.responseCode, emptyList())
      }
    }
  }

  private fun claimInvoke(invoke: Invoke): Boolean = synchronized(lock) {
    (buying === invoke).also {
      if (it) {
        buying = null
        buyingAccount = null
      }
    }
  }

  /** Resolves an already-claimed `buy` invoke (safe across async ITEM_ALREADY_OWNED queries). */
  private fun answerClaimed(invoke: Invoke, code: Int, purchases: List<PurchaseFacts>) {
    if (code == BillingResponseCode.ITEM_ALREADY_OWNED) {
      owned { _, owned -> invoke.resolveObject(BuyResult("already_owned", owned.map(Catalog::bought))) }
    } else {
      invoke.resolveObject(BuyResult(Catalog.outcome(code, purchases), purchases.map(Catalog::bought)))
    }
  }

  private fun finish(invoke: Invoke, outcome: String, purchases: List<PurchaseFacts>) {
    if (claimInvoke(invoke)) invoke.resolveObject(BuyResult(outcome, purchases.map(Catalog::bought)))
  }

  override fun onPurchasesUpdated(result: BillingResult, purchases: MutableList<Purchase>?) {
    val facts = purchases.orEmpty().map(::facts)
    val claimed = synchronized(lock) {
      val inv = buying
      if (inv != null && Catalog.answers(result.responseCode, facts, buyingAccount)) {
        buying = null
        buyingAccount = null
        inv
      } else {
        null
      }
    }
    // While a purchase waits, an update about another one (a slow payment completing) is not its
    // answer: that goes to the app as an event, and the sheet keeps waiting for its own.
    if (claimed != null) {
      answerClaimed(claimed, result.responseCode, facts)
    } else if (facts.isNotEmpty()) {
      // A slow payment that completed, or a purchase made while no sheet waited: the app verifies it.
      triggerObject("purchases", BuyResult(Catalog.outcome(result.responseCode, facts), facts.map(Catalog::bought)))
    }
  }

  /** Subscriptions, suspended ones too, then one-time products; acknowledged or not. */
  @Command
  fun purchases(invoke: Invoke) {
    owned { result, owned ->
      if (result != null) reject(invoke, result) else invoke.resolveObject(Purchases(owned.map(Catalog::bought)))
    }
  }

  /** What this Google account owns; the failed query's result, if one failed. */
  private fun owned(done: (BillingResult?, List<PurchaseFacts>) -> Unit) {
    ready { setup ->
      if (!ok(setup)) return@ready done(setup, emptyList())
      val remaining = AtomicInteger(2)
      val doneLock = Any()
      var subsResult: BillingResult? = null
      var oneTimeResult: BillingResult? = null
      var subscriptions: List<Purchase> = emptyList()
      var products: List<Purchase> = emptyList()
      val finishBoth = {
        if (remaining.decrementAndGet() == 0) {
          val (results, items) = synchronized(doneLock) {
            (subsResult!! to oneTimeResult!!) to (subscriptions to products)
          }
          val (sr, or) = results
          val (subsList, productsList) = items
          when {
            !ok(sr) -> done(sr, emptyList())
            !ok(or) -> done(or, emptyList())
            else -> done(null, (subsList + productsList).map(::facts))
          }
        }
      }
      val subs = QueryPurchasesParams.newBuilder().setProductType(ProductType.SUBS).includeSuspendedSubscriptions(true).build()
      client.queryPurchasesAsync(subs) { r, list ->
        synchronized(doneLock) { subsResult = r; subscriptions = list }
        finishBoth()
      }
      val oneTime = QueryPurchasesParams.newBuilder().setProductType(ProductType.INAPP).build()
      client.queryPurchasesAsync(oneTime) { r, list ->
        synchronized(doneLock) { oneTimeResult = r; products = list }
        finishBoth()
      }
    }
  }

  private fun facts(purchase: Purchase) = PurchaseFacts(
    token = purchase.purchaseToken,
    products = purchase.products,
    state = purchase.purchaseState,
    acknowledged = purchase.isAcknowledged,
    suspended = purchase.isSuspended,
    accountId = purchase.accountIdentifiers?.obfuscatedAccountId,
  )

  private fun offers(product: ProductDetails): List<Offer> =
    product.subscriptionOfferDetails.orEmpty().map { offer ->
      Offer(
        basePlan = offer.basePlanId,
        offerId = offer.offerId,
        token = offer.offerToken,
        phases = offer.pricingPhases.pricingPhaseList.map {
          Phase(it.formattedPrice, it.priceAmountMicros, it.priceCurrencyCode, it.billingPeriod, it.recurrenceMode)
        },
      )
    }

  private fun options(product: ProductDetails): List<OneTimeOption> =
    product.oneTimePurchaseOfferDetailsList.orEmpty().map {
      OneTimeOption(it.offerId, it.offerToken, it.formattedPrice, it.priceAmountMicros, it.priceCurrencyCode)
    }
}
