package app.koona.pin.mobile

import android.app.Activity
import android.app.ActivityManager
import android.content.ActivityNotFoundException
import android.content.BroadcastReceiver
import android.content.ClipData
import android.content.ComponentCallbacks
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.graphics.Bitmap
import android.net.Uri
import android.net.http.SslError
import android.os.Build
import android.os.Message
import android.os.PowerManager
import android.os.Process
import android.os.SystemClock
import android.provider.OpenableColumns
import android.util.Log
import android.view.Gravity
import android.view.KeyEvent
import android.view.View
import android.view.ViewGroup
import android.webkit.ClientCertRequest
import android.webkit.HttpAuthHandler
import android.webkit.JavascriptInterface
import android.webkit.RenderProcessGoneDetail
import android.webkit.SafeBrowsingResponse
import android.webkit.SslErrorHandler
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import androidx.activity.BackEventCompat
import androidx.activity.OnBackPressedCallback
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsAnimationCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.lifecycle.Lifecycle
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import java.io.File
import java.util.Collections
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicReference
import kotlin.math.roundToInt
import org.json.JSONObject

private const val TAG = "KoonaPin"

/** A haptic of the page, by its name in src/platform/haptics.ts. */
@InvokeArg
class HapticArgs {
  var kind: String = ""
}

/** Internal read parameters for an Android `content://` import URI. */
@InvokeArg
class ReadContentArgs {
  var uri: String = ""
  var sizeCap: Long = 0
}

/** Native Android share sheet request for a `.kpin` file or list URL. */
@InvokeArg
class ShareArgs {
  var title: String = ""
  var text: String? = null
  var url: String? = null
  var fileName: String? = null
  var fileContent: String? = null
}

/**
 * Koona Pin on Android (NP-151): system Back, renderer loss, the insets, and a screen asking to
 * update a WebView too old for the interface; for the page's look battery saver, a low-RAM device,
 * reduced blur and the text scale, and haptics that follow the system's touch-feedback setting (NP-072b).
 * The page side is the bridge script of this plugin (`window.__KOONA_MOBILE__`); see the crate's lib.rs.
 */
@TauriPlugin
class KoonaMobilePlugin(activity: Activity) : Plugin(activity) {
  @Volatile
  private var currentActivity: Activity = activity

  /** Last deduplicated insets payload: "top,right,barsBottom,left,keyboard". */
  @Volatile
  private var insets: String? = null

  /** Cached initial/bridge array JSON: "[top,right,barsBottom,left,keyboard]". */
  @Volatile
  private var insetsJson: String? = null

  /** Current effective top-surface dark tone for system bar icon appearance. */
  @Volatile
  private var darkBar: Boolean? = null

  /** The WebView's Chromium, skipping getDefaultUserAgent when Google's package version already names it. */
  private val found: WebViewVersion.Found by lazy {
    val provider = WebView.getCurrentWebViewPackage()
    val pkg = provider?.packageName
    val fromGoogle = if (WebViewVersion.usesPackageVersion(pkg)) {
      WebViewVersion.chromiumMajor(null, provider?.versionName)
    } else {
      null
    }
    val major = fromGoogle ?: run {
      val agent = try {
        WebSettings.getDefaultUserAgent(currentActivity)
      } catch (_: Exception) {
        null
      }
      WebViewVersion.chromiumMajor(agent, provider?.versionName)
    }
    WebViewVersion.Found(pkg, provider?.versionName, major)
  }

  /** The system Backs still waiting for the page, claimed by it, or given up on. */
  private val backs = BackLedger()

  /** Active give-up timers so teardown can cancel them cleanly. */
  private val pendingGiveUps: MutableSet<Runnable> = Collections.newSetFromMap(ConcurrentHashMap())

  /** The WebView the plugin was loaded into: haptics play on it, the signals go to its page. */
  @Volatile
  private var webView: WebView? = null

  /** Pending `ACTION_VIEW` URL waiting for the WebView page to finish loading or be pulled at boot. */
  private val pendingOpenUrl = AtomicReference<String?>(null)

  @Volatile
  private var pageLoaded = false

  @Volatile
  private var flushingOpenUrl: String? = null

  private val ioExecutor = Executors.newSingleThreadExecutor { runnable ->
    Thread(runnable, "koona-mobile-io").apply { isDaemon = true }
  }

  private var registered = false
  private var backCallback: OnBackPressedCallback? = null
  private var backCallbackActivity: AppCompatActivity? = null

  // Predictive Back gesture state (Android 14+).
  private var backDragGeneration = 0L
  private var predictiveActive = false
  private var predictivePending = false
  private var backMoveInFlight = false
  private var pendingBackX: Double? = null
  private val activeImeAnimations = HashSet<WindowInsetsAnimationCompat>()
  private var lastKbCss = 0f
  private var insetsInFlight = false
  private var pendingInsets = false

  /**
   * The insets call in flight, so a late answer from a document replaced meanwhile is ignored. Its
   * answer can be lost with that document; the watchdog then frees the latch, or the next keyboard
   * height would never reach the page.
   */
  private var insetsSendId = 0L
  private val insetsWatchdog = Runnable {
    insetsSendId++
    val view = webView
    if (view != null) releaseInsets(view) else insetsInFlight = false
  }

  /**
   * What the page's look follows, read on the main thread whenever it can have changed. The page
   * reads it synchronously from its own thread as the bridge starts (`KoonaMobileAndroid.system`),
   * so its first render already draws flat glass on battery saver.
   */
  @Volatile
  private var signals = Signals(powerSave = false, lowRam = false, textScale = 1f, reduceTransparency = false)

  private val lowRam: Boolean by lazy {
    (currentActivity.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager)?.isLowRamDevice == true
  }

  /** Battery saver went on or off. */
  private val powerSaveChanged = object : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
      webView?.let { readSignals(it) }
    }
  }

  /**
   * The system's font size or UI mode may have changed. The activity keeps its WebView over that
   * change (`configChanges`), so the plugin keeps font scale, signals, and system bars in sync.
   */
  private val configurationChanged = object : ComponentCallbacks {
    override fun onConfigurationChanged(newConfig: Configuration) {
      webView?.let { view ->
        followFontScale(view, newConfig)
        insets = null
        ViewCompat.requestApplyInsets(view)
        readSignals(view)
      }
      darkBar?.let { applyBarTheme(it) }
    }

    @Deprecated("Deprecated in Java")
    override fun onLowMemory() {}
  }

  /**
   * Whether the WebView runs the interface. The app asks once at its start, before it opens the
   * library: with an old WebView it starts nothing behind the update screen (lib.rs).
   */
  @Command
  fun webViewSupport(invoke: Invoke) {
    invoke.resolve(JSObject().put("supported", WebViewVersion.supported(found.major)))
  }

  /**
   * A haptic of the page (src/platform/haptics.ts) as the system's touch feedback on the WebView,
   * which plays only while "Touch feedback" is on. An unknown name plays nothing; it never fails.
   */
  @Command
  fun haptic(invoke: Invoke) {
    val args = invoke.parseArgs(HapticArgs::class.java)
    val constant = Haptics.constant(args.kind, Build.VERSION.SDK_INT)
    val view = webView
    if (constant != null && view != null) view.post { view.performHapticFeedback(constant) }
    invoke.resolve()
  }

  /**
   * Reads display name, byte size, and up to `maxBytes` from an Android `content://` URI.
   * Called strictly by Rust `commands.rs` (`pick_import_file` / `read_picked_import`).
   */
  @Command
  fun readContentUri(invoke: Invoke) {
    val args = invoke.parseArgs(ReadContentArgs::class.java)
    val uri = try {
      Uri.parse(args.uri)
    } catch (err: Exception) {
      invoke.reject("Invalid URI", err)
      return
    }
    if (!"content".equals(uri.scheme, ignoreCase = true)) {
      invoke.reject("Only content URIs are supported")
      return
    }
    if (args.sizeCap <= 0L) {
      invoke.reject("Invalid size cap")
      return
    }
    val resolver = currentActivity.contentResolver
    ioExecutor.execute {
      try {
        var displayName = uri.lastPathSegment ?: "import"
        var reportedSize = -1L
        resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use { cursor ->
          if (cursor.moveToFirst()) {
            val nameIdx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
            if (nameIdx >= 0 && !cursor.isNull(nameIdx)) {
              cursor.getString(nameIdx)?.takeIf { it.isNotBlank() }?.let { displayName = it }
            }
            val sizeIdx = cursor.getColumnIndex(OpenableColumns.SIZE)
            if (sizeIdx >= 0 && !cursor.isNull(sizeIdx)) {
              reportedSize = cursor.getLong(sizeIdx)
            }
          }
        }
        if (reportedSize > args.sizeCap) {
          invoke.resolve(JSObject().put("name", displayName).put("size", reportedSize).put("too_big", true))
          return@execute
        }
        val stream = resolver.openInputStream(uri)
        if (stream == null) {
          invoke.reject("Could not open content URI")
          return@execute
        }
        val importDir = File(currentActivity.cacheDir, "import").apply { mkdirs() }
        val tempFile = File(importDir, UUID.randomUUID().toString())
        var totalRead = 0L
        try {
          tempFile.outputStream().use { output ->
            stream.use { input ->
              val buffer = ByteArray(8192)
              while (totalRead <= args.sizeCap) {
                val count = input.read(buffer)
                if (count < 0) break
                val nextTotal = totalRead + count
                if (nextTotal > args.sizeCap) {
                  totalRead = nextTotal
                  break
                }
                output.write(buffer, 0, count)
                totalRead = nextTotal
              }
            }
          }
          if (totalRead > args.sizeCap) {
            tempFile.delete()
            invoke.resolve(JSObject().put("name", displayName).put("size", totalRead).put("too_big", true))
            return@execute
          }
          invoke.resolve(
            JSObject()
              .put("name", displayName)
              .put("size", totalRead)
              .put("too_big", false)
              .put("temp_path", tempFile.absolutePath),
          )
        } catch (err: Exception) {
          tempFile.delete()
          throw err
        }
      } catch (err: Exception) {
        invoke.reject(err.message ?: "Failed to read content URI", err)
      }
    }
  }

  private fun safeKpinFileName(raw: String?): String {
    val trimChar: (Char) -> Boolean = { it == '.' || it.isWhitespace() }
    val cleaned = (raw ?: "list")
      .replace(Regex("[/\\\\:*?\"<>|\\x00-\\x1F\\x7F\\u200B-\\u200F\\u202A-\\u202E\\u2066-\\u2069\\uFEFF]"), "")
      .trim(trimChar)
    val base = if (cleaned.lowercase().endsWith(".kpin")) cleaned.dropLast(5) else cleaned
    val trimmed = base.trim(trimChar)
    return (if (trimmed.isEmpty()) "list" else trimmed.take(64)) + ".kpin"
  }

  /**
   * Opens the native Android share chooser for a `.kpin` file or list URL (`src/platform/share.ts`).
   */
  @Command
  fun share(invoke: Invoke) {
    val args = invoke.parseArgs(ShareArgs::class.java)
    val content = args.fileContent
    if (content != null) {
      val safeName = safeKpinFileName(args.fileName)
      ioExecutor.execute {
        var shareSubdir: File? = null
        try {
          val shareRoot = File(currentActivity.cacheDir, "share").apply { mkdirs() }
          val cutoff = System.currentTimeMillis() - 3600_000L
          shareRoot.listFiles()?.forEach { child ->
            if (child.lastModified() < cutoff) child.deleteRecursively()
          }
          val dir = File(shareRoot, UUID.randomUUID().toString()).apply { mkdirs() }
          shareSubdir = dir
          val file = File(dir, safeName)
          file.writeText(content, Charsets.UTF_8)
          val uri = FileProvider.getUriForFile(currentActivity, "${currentActivity.packageName}.fileprovider", file)
          val send = Intent(Intent.ACTION_SEND).apply {
            type = "application/vnd.koona.list+json"
            putExtra(Intent.EXTRA_STREAM, uri)
            putExtra(Intent.EXTRA_SUBJECT, args.title.ifBlank { safeName })
            clipData = ClipData.newRawUri(safeName, uri)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
          }
          currentActivity.runOnUiThread {
            val act = currentActivity
            if (act.isFinishing || act.isDestroyed) {
              dir.deleteRecursively()
              invoke.reject("Activity is unavailable")
              return@runOnUiThread
            }
            try {
              act.startActivity(Intent.createChooser(send, args.title.ifBlank { null }))
              invoke.resolve()
            } catch (err: Exception) {
              dir.deleteRecursively()
              invoke.reject(err.message ?: "Failed to open share sheet", err)
            }
          }
        } catch (err: Exception) {
          shareSubdir?.deleteRecursively()
          invoke.reject(err.message ?: "Failed to share file", err)
        }
      }
      return
    }
    val payload = args.url?.takeIf { it.isNotBlank() } ?: args.text?.takeIf { it.isNotBlank() }
    if (payload == null) {
      invoke.reject("Nothing to share")
      return
    }
    val send = Intent(Intent.ACTION_SEND).apply {
      type = "text/plain"
      if (args.title.isNotBlank()) putExtra(Intent.EXTRA_SUBJECT, args.title)
      putExtra(Intent.EXTRA_TEXT, payload)
    }
    currentActivity.runOnUiThread {
      val act = currentActivity
      if (act.isFinishing || act.isDestroyed) {
        invoke.reject("Activity is unavailable")
        return@runOnUiThread
      }
      try {
        act.startActivity(Intent.createChooser(send, args.title.ifBlank { null }))
        invoke.resolve()
      } catch (err: Exception) {
        invoke.reject(err.message ?: "Failed to open share sheet", err)
      }
    }
  }

  override fun onNewIntent(intent: Intent) {
    handleOpenIntent(intent)
  }

  private fun handleOpenIntent(intent: Intent?) {
    if (intent == null || intent.action != Intent.ACTION_VIEW) return
    val data = intent.dataString ?: return
    val uri = try { Uri.parse(data) } catch (_: Exception) { null } ?: return
    val scheme = uri.scheme?.lowercase()
    val host = uri.host?.lowercase()
    val isAddme = scheme == "https" && (host == "addme.dev" || host == "www.addme.dev")
    if (scheme != "koonapin" && !isAddme) {
      return
    }
    intent.data = null
    if (isAddme) {
      val path = uri.path ?: ""
      val badAuthority = uri.port != -1 || uri.userInfo != null
      val fragment = uri.fragment
      val hasFragment = !fragment.isNullOrEmpty() || data.contains('#')
      val isPinOpen = path == "/pin/open" || path == "/pin/open/"
      val hasQueryUrl = !uri.getQueryParameter("url").isNullOrEmpty() && !hasFragment
      val hasHashPack = uri.query.isNullOrEmpty() && fragment?.startsWith("pack=") == true && fragment.length > 5
      val isSingleShortSlug = path.startsWith("/p/") && path.removePrefix("/p/").let { it.isNotEmpty() && !it.contains('/') }
      val validPinOpen = isPinOpen && (hasQueryUrl || hasHashPack)
      val validShortSlug = !isPinOpen && isSingleShortSlug && !hasFragment
      if (badAuthority || (!validPinOpen && !validShortSlug)) {
        openExternalBrowser(uri)
        return
      }
    }
    pendingOpenUrl.set(data)
    flushingOpenUrl = null
    flushPendingOpenUrl(webView)
  }

  private fun openExternalBrowser(uri: Uri) {
    val host = currentActivity
    if (host.isFinishing || host.isDestroyed) return
    val base = Intent(Intent.ACTION_VIEW, uri).addCategory(Intent.CATEGORY_BROWSABLE)
    val pm = host.packageManager
    val target = pm.queryIntentActivities(base, PackageManager.MATCH_DEFAULT_ONLY)
      .firstOrNull { it.activityInfo?.packageName != null && it.activityInfo.packageName != host.packageName }
    if (target != null) {
      try {
        host.startActivity(Intent(base).setClassName(target.activityInfo.packageName, target.activityInfo.name))
        return
      } catch (_: Exception) {
      }
    }
    val genericBrowser = Intent(Intent.ACTION_VIEW, Uri.parse("https://example.com")).addCategory(Intent.CATEGORY_BROWSABLE)
    val browser = pm.queryIntentActivities(genericBrowser, PackageManager.MATCH_DEFAULT_ONLY)
      .firstOrNull { it.activityInfo?.packageName != null && it.activityInfo.packageName != host.packageName }
    if (browser != null) {
      try {
        host.startActivity(Intent(base).setClassName(browser.activityInfo.packageName, browser.activityInfo.name))
      } catch (_: Exception) {
      }
    }
  }

  private fun flushPendingOpenUrl(view: WebView?) {
    val target = view ?: return
    target.post {
      if (!pageLoaded || this.webView !== target) return@post
      val url = pendingOpenUrl.get() ?: return@post
      if (flushingOpenUrl == url) return@post
      flushingOpenUrl = url
      val quoted = JSONObject.quote(url)
      target.evaluateJavascript(
        "(function(){var m=window.__KOONA_MOBILE__;return !!(m&&m.openedUrl($quoted));})()",
      ) { result ->
        if (flushingOpenUrl == url) flushingOpenUrl = null
        if (result == "true") {
          pendingOpenUrl.compareAndSet(url, null)
        }
      }
    }
  }

  override fun onResume(activity: AppCompatActivity) {
    currentActivity = activity
    if (!WebViewVersion.supported(found.major)) return
    registerSystemReceivers(activity)
    webView?.let { view ->
      if (backCallbackActivity !== activity) attachBackCallback(activity, view)
      readSignals(view)
      ViewCompat.requestApplyInsets(view)
    }
    darkBar?.let { applyBarTheme(it) }
  }

  private fun isSystemNight(activity: Activity): Boolean =
    (activity.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES

  private fun registerSystemReceivers(activity: Activity) {
    if (registered) return
    registered = true
    val appCtx = activity.applicationContext
    ContextCompat.registerReceiver(
      appCtx,
      powerSaveChanged,
      IntentFilter(PowerManager.ACTION_POWER_SAVE_MODE_CHANGED),
      ContextCompat.RECEIVER_NOT_EXPORTED,
    )
    appCtx.registerComponentCallbacks(configurationChanged)
  }

  private fun attachBackCallback(activity: AppCompatActivity, webView: WebView) {
    backCallback?.remove()
    backCallbackActivity = activity
    val callback = object : OnBackPressedCallback(true) {
      override fun handleOnBackStarted(backEvent: BackEventCompat) {
        val gen = ++backDragGeneration
        predictiveActive = false
        predictivePending = true
        backMoveInFlight = false
        pendingBackX = null
        webView.evaluateJavascript(
          "window.__KOONA_MOBILE__ && window.__KOONA_MOBILE__.backDrag ? window.__KOONA_MOBILE__.backDrag('begin', 0, 0) : false",
        ) { answer ->
          if (gen != backDragGeneration || !predictivePending || this@KoonaMobilePlugin.webView !== webView) return@evaluateJavascript
          predictivePending = false
          predictiveActive = answer == "true"
          if (predictiveActive && pendingBackX != null && !backMoveInFlight) {
            flushBackMove(webView)
          }
        }
      }

      override fun handleOnBackProgressed(backEvent: BackEventCompat) {
        if (!predictiveActive && !predictivePending) return
        val density = webView.resources.displayMetrics.density.takeIf { it > 0f } ?: 1f
        val cssWidth = (webView.width / density).toDouble().coerceAtLeast(1.0)
        val x = (((backEvent.progress * cssWidth * 0.55) * 2.0).roundToInt() / 2.0)
        pendingBackX = x
        if (predictiveActive && !backMoveInFlight) {
          flushBackMove(webView)
        }
      }

      override fun handleOnBackCancelled() {
        backDragGeneration++
        val was = predictiveActive || predictivePending
        predictiveActive = false
        predictivePending = false
        backMoveInFlight = false
        pendingBackX = null
        if (was) {
          webView.evaluateJavascript(
            "window.__KOONA_MOBILE__ && window.__KOONA_MOBILE__.backDrag && window.__KOONA_MOBILE__.backDrag('cancel', 0, 0)",
            null,
          )
        }
      }

      override fun handleOnBackPressed() {
        backDragGeneration++
        predictiveActive = false
        predictivePending = false
        backMoveInFlight = false
        pendingBackX = null
        back(webView)
      }
    }
    backCallback = callback
    activity.onBackPressedDispatcher.addCallback(activity, callback)
  }

  override fun load(webView: WebView) {
    val owner = currentActivity as AppCompatActivity
    insets = null
    activeImeAnimations.clear()
    lastKbCss = 0f
    insetsSendId++
    insetsInFlight = false
    pendingInsets = false
    val found = this.found
    if (!WebViewVersion.supported(found.major)) {
      this.webView = null
      Log.w(TAG, "The WebView (${found.packageName} ${found.versionName}, Chromium ${found.major}) is older than ${WebViewVersion.MIN}")
      webView.post { showWebViewTooOld(found) }
      return
    }
    this.pageLoaded = false
    this.flushingOpenUrl = null
    this.webView = webView
    ioExecutor.execute {
      File(owner.cacheDir, "import").deleteRecursively()
    }
    webView.setBackgroundColor(if (darkBar ?: isSystemNight(owner)) COLOR_CANVAS_DARK else COLOR_CANVAS_LIGHT)
    webView.overScrollMode = View.OVER_SCROLL_NEVER
    webView.isVerticalScrollBarEnabled = false
    webView.isHorizontalScrollBarEnabled = false

    followFontScale(webView, owner.resources.configuration)
    readSignals(webView)
    webView.addJavascriptInterface(PageCalls(), "KoonaMobileAndroid")
    val early = webView.url
    Log.d(TAG, "Plugin loaded; page: ${early ?: "not started"}")
    if (early != null) webView.reload()

    attachBackCallback(owner, webView)

    ViewCompat.setOnApplyWindowInsetsListener(webView) { view, windowInsets ->
      updateInsets(webView, view, windowInsets, includeIme = activeImeAnimations.isEmpty())
      ViewCompat.onApplyWindowInsets(view, windowInsets)
    }
    ViewCompat.setWindowInsetsAnimationCallback(
      webView,
      object : WindowInsetsAnimationCompat.Callback(DISPATCH_MODE_CONTINUE_ON_SUBTREE) {
        override fun onPrepare(animation: WindowInsetsAnimationCompat) {
          if ((animation.typeMask and WindowInsetsCompat.Type.ime()) != 0) {
            activeImeAnimations.add(animation)
          }
        }

        override fun onProgress(
          windowInsets: WindowInsetsCompat,
          runningAnimations: MutableList<WindowInsetsAnimationCompat>,
        ): WindowInsetsCompat {
          val hasIme = runningAnimations.any { (it.typeMask and WindowInsetsCompat.Type.ime()) != 0 }
          updateInsets(webView, webView, windowInsets, includeIme = hasIme || activeImeAnimations.isEmpty())
          return windowInsets
        }

        override fun onEnd(animation: WindowInsetsAnimationCompat) {
          if ((animation.typeMask and WindowInsetsCompat.Type.ime()) != 0) {
            activeImeAnimations.remove(animation)
          }
          ViewCompat.getRootWindowInsets(webView)?.let {
            updateInsets(webView, webView, it, includeIme = activeImeAnimations.isEmpty())
          }
        }
      },
    )
    ViewCompat.requestApplyInsets(webView)

    // wry sets its WebViewClient after the plugins load: wrap it once that has happened.
    webView.post { watchRenderer(webView) }
    handleOpenIntent(owner.intent)

    registerSystemReceivers(owner)
  }

  override fun onStop(activity: AppCompatActivity) {
    if (activity !== currentActivity) return
    activeImeAnimations.clear()
  }

  override fun onDestroy(activity: AppCompatActivity) {
    if (activity !== currentActivity) return
    backDragGeneration++
    predictiveActive = false
    predictivePending = false
    backMoveInFlight = false
    pendingBackX = null
    activeImeAnimations.clear()
    if (backCallbackActivity === activity) {
      backCallback?.remove()
      backCallback = null
      backCallbackActivity = null
    }
    val view = webView
    if (view != null) {
      for (runnable in pendingGiveUps.toList()) {
        view.removeCallbacks(runnable)
      }
    }
    pendingGiveUps.clear()
    view?.removeCallbacks(insetsWatchdog)
    insetsSendId++
    insetsInFlight = false
    pendingInsets = false
    pageLoaded = false
    flushingOpenUrl = null
    webView = null
    if (!activity.isChangingConfigurations) {
      val appCtx = activity.applicationContext
      if (registered) {
        registered = false
        try {
          appCtx.unregisterReceiver(powerSaveChanged)
        } catch (_: IllegalArgumentException) {
        }
        try {
          appCtx.unregisterComponentCallbacks(configurationChanged)
        } catch (_: IllegalArgumentException) {
        }
      }
    }
  }

  private fun flushBackMove(webView: WebView) {
    if (!predictiveActive) {
      backMoveInFlight = false
      return
    }
    val x = pendingBackX ?: run {
      backMoveInFlight = false
      return
    }
    val gen = backDragGeneration
    pendingBackX = null
    backMoveInFlight = true
    webView.evaluateJavascript(
      "window.__KOONA_MOBILE__ && window.__KOONA_MOBILE__.backDrag && window.__KOONA_MOBILE__.backDrag('move', $x, 0)",
    ) {
      if (gen != backDragGeneration) return@evaluateJavascript
      backMoveInFlight = false
      if (predictiveActive && this.webView === webView && pendingBackX != null) {
        flushBackMove(webView)
      }
    }
  }

  private fun updateInsets(webView: WebView, view: View, windowInsets: WindowInsetsCompat, includeIme: Boolean = activeImeAnimations.isEmpty()) {
    val bars = windowInsets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
    val density = view.resources.displayMetrics.density.takeIf { it > 0f } ?: 1f
    fun css(px: Int): Float = ((px * 10f) / density).roundToInt() / 10f
    val top = css(bars.top)
    val right = css(bars.right)
    val barsBottom = css(bars.bottom)
    val left = css(bars.left)
    val kb = if (includeIme) {
      css(windowInsets.getInsets(WindowInsetsCompat.Type.ime()).bottom).also { lastKbCss = it }
    } else {
      lastKbCss
    }
    val nextArgs = "$top,$right,$barsBottom,$left,$kb"
    if (nextArgs == insets) return
    insets = nextArgs
    insetsJson = "[$nextArgs]"
    sendInsets(webView)
  }

  private fun applyBarTheme(dark: Boolean) {
    val act = currentActivity
    act.runOnUiThread {
      if (act.isFinishing || act.isDestroyed) return@runOnUiThread
      val win = act.window ?: return@runOnUiThread
      val controller = WindowInsetsControllerCompat(win, win.decorView)
      controller.isAppearanceLightStatusBars = !dark
      controller.isAppearanceLightNavigationBars = !dark
      webView?.setBackgroundColor(if (dark) COLOR_CANVAS_DARK else COLOR_CANVAS_LIGHT)
    }
  }

  /**
   * The WebView's text zoom is the system's font scale (docs/mobile-design.md, Dynamic Type): it
   * scales `font-size` and `line-height`, not boxes. Chromium sets it so only when it makes the
   * WebView; this keeps it so while the app runs.
   */
  private fun followFontScale(webView: WebView, configuration: Configuration) {
    val zoom = Signals.textZoom(configuration.fontScale)
    if (webView.settings.textZoom != zoom) webView.settings.textZoom = zoom
  }

  /** Reads the signals again; when they changed, the page hears it (bridge.js `systemChanged`). */
  private fun readSignals(webView: WebView) {
    val appCtx = currentActivity.applicationContext
    val power = appCtx.getSystemService(Context.POWER_SERVICE) as? PowerManager
    val now = Signals(power?.isPowerSaveMode == true, lowRam, Signals.textScale(webView.settings.textZoom))
    if (now == signals) return
    signals = now
    sendSignals(webView)
  }

  private fun sendSignals(webView: WebView) {
    webView.evaluateJavascript("window.__KOONA_MOBILE__ && window.__KOONA_MOBILE__.systemChanged(${signals.json()})", null)
  }

  /**
   * System Back, with exactly one outcome: the page closes one level, or the app goes to the
   * background (nothing open, no page yet, or a page busy for BACK_WAIT_MS). It never exits here.
   * The page claims the Back by its number before it closes anything (`KoonaMobileAndroid.claimBack`,
   * a synchronous call); the timer takes it only while it is unclaimed, so a late page closes
   * nothing once the app has gone to the background.
   */
  private fun back(webView: WebView) {
    val back = backs.open()
    lateinit var giveUp: Runnable
    giveUp = Runnable {
      pendingGiveUps.remove(giveUp)
      if (this.webView === webView && !currentActivity.isFinishing && !currentActivity.isDestroyed && back.giveUp()) {
        currentActivity.moveTaskToBack(true)
      }
    }
    pendingGiveUps.add(giveUp)
    webView.postDelayed(giveUp, BACK_WAIT_MS)
    webView.evaluateJavascript("(function(){var m=window.__KOONA_MOBILE__;return !!(m&&m.back(${back.id}));})()") { answer ->
      webView.removeCallbacks(giveUp)
      pendingGiveUps.remove(giveUp)
      if (this.webView !== webView || currentActivity.isFinishing || currentActivity.isDestroyed) {
        back.answered(true)
        return@evaluateJavascript
      }
      // Nothing closed: unless the timer already went, the app goes to the background now.
      if (back.answered(answer == "true")) currentActivity.moveTaskToBack(true)
    }
  }

  /** What the page calls synchronously, on its own thread. */
  private inner class PageCalls {
    /** The page's side of [back]: called before it closes anything. */
    @JavascriptInterface
    fun claimBack(id: Int): Boolean = backs.claim(id)

    /** The signals as the bridge starts, before the page's first render. */
    @JavascriptInterface
    fun system(): String = signals.json()

    /** Cached window/IME insets array JSON as the bridge starts, before first paint. */
    @JavascriptInterface
    fun insets(): String? = insetsJson

    /** Effective top-surface tone ("dark" or "light") so system bars keep legible icon contrast. */
    @JavascriptInterface
    fun setBarTheme(dark: Boolean) {
      darkBar = dark
      applyBarTheme(dark)
    }

    /** Consumes any cold-start open URL synchronously once the bridge initializes. */
    @JavascriptInterface
    fun takeOpenedUrl(): String? {
      pageLoaded = true
      return pendingOpenUrl.getAndSet(null)
    }
  }

  /**
   * «Update Android System WebView», shown instead of the interface. Its words are the plugin's
   * string resources (res/values/strings.xml): the page's translations never load here. The button
   * opens the WebView's page in Google Play, or on the web without Play.
   */
  private fun showWebViewTooOld(found: WebViewVersion.Found) {
    val host = currentActivity
    val density = host.resources.displayMetrics.density
    fun dp(value: Int) = (value * density).toInt()
    val packageName = found.packageName ?: "com.google.android.webview"
    val title = TextView(host).apply {
      text = host.getString(R.string.koona_webview_title)
      textSize = 22f
    }
    val body = TextView(host).apply {
      text = host.getString(R.string.koona_webview_body, WebViewVersion.MIN, found.versionName ?: "?")
      textSize = 16f
      setPadding(0, dp(12), 0, dp(24))
    }
    val update = Button(host).apply {
      text = host.getString(R.string.koona_webview_button)
      setOnClickListener {
        val market = Intent(Intent.ACTION_VIEW, Uri.parse("market://details?id=$packageName"))
        try {
          host.startActivity(market)
        } catch (_: ActivityNotFoundException) {
          host.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse("https://play.google.com/store/apps/details?id=$packageName")))
        }
      }
    }
    val content = LinearLayout(host).apply {
      orientation = LinearLayout.VERTICAL
      setPadding(dp(32), dp(32), dp(32), dp(32))
      addView(title)
      addView(body)
      addView(update)
    }
    // Clear of the system bars: the outer layout takes them as padding, the inner keeps its own.
    val screen = LinearLayout(host).apply {
      orientation = LinearLayout.VERTICAL
      gravity = Gravity.CENTER_VERTICAL
      fitsSystemWindows = true
      addView(content)
    }
    host.setContentView(screen)
  }

  private fun sendInsets(webView: WebView) {
    val sides = insets ?: return
    if (insetsInFlight) {
      pendingInsets = true
      return
    }
    pendingInsets = false
    insetsInFlight = true
    val id = ++insetsSendId
    webView.removeCallbacks(insetsWatchdog)
    webView.postDelayed(insetsWatchdog, INSETS_WAIT_MS)
    webView.evaluateJavascript("window.__KOONA_MOBILE__ && window.__KOONA_MOBILE__.insets($sides)") {
      if (id == insetsSendId) releaseInsets(webView)
    }
  }

  /** The call in flight answered (or never will): the latest insets waiting go next. */
  private fun releaseInsets(webView: WebView) {
    webView.removeCallbacks(insetsWatchdog)
    insetsInFlight = false
    if (pendingInsets && this.webView === webView) sendInsets(webView)
  }

  private fun watchRenderer(webView: WebView) {
    val client = webView.webViewClient
    if (client is RendererWatch) return
    webView.webViewClient = RendererWatch(client, onStarted = {
      pageLoaded = false
    }, onLoaded = {
      pageLoaded = true
      // A new document: a call still in flight went with the old one, so its answer may never come.
      webView.removeCallbacks(insetsWatchdog)
      insetsSendId++
      insetsInFlight = false
      sendInsets(webView)
      sendSignals(webView)
      darkBar?.let { applyBarTheme(it) }
      flushPendingOpenUrl(webView)
    }, onGone = { restart(webView) })
  }

  /**
   * The renderer is gone and this WebView with it; Tauri owns the WebView and makes it only at
   * the process's start. So the process ends without running exit handlers (other threads may
   * still hold the library's locks), and on the screen the app starts again at once. The library
   * keeps what was committed.
   */
  private fun restart(webView: WebView) {
    (webView.parent as? ViewGroup)?.removeView(webView)
    webView.destroy()
    val host = currentActivity
    val onScreen = (host as? AppCompatActivity)?.lifecycle?.currentState?.isAtLeast(Lifecycle.State.STARTED) == true
    if (onScreen) {
      val prefs = host.applicationContext.getSharedPreferences("koona_mobile", Context.MODE_PRIVATE)
      val now = SystemClock.elapsedRealtime()
      val last = prefs.getLong("last_renderer_restart", -1L)
      if (last < 0L || now < last || now - last > 5000L) {
        prefs.edit().putLong("last_renderer_restart", now).commit()
        host.packageManager.getLaunchIntentForPackage(host.packageName)?.let { launch ->
          launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK)
          host.startActivity(launch)
        }
      } else {
        Log.e(TAG, "Skipping auto-relaunch after repeated renderer crash within 5s")
      }
    }
    Process.killProcess(Process.myPid())
  }

  private companion object {
    /** How long Back waits for a busy page before it moves the app to the background anyway. */
    const val BACK_WAIT_MS = 1000L
    /** How long an insets call may go unanswered before the next one is sent anyway. */
    const val INSETS_WAIT_MS = 500L
    const val COLOR_CANVAS_LIGHT = 0xFFFAF9F6.toInt()
    const val COLOR_CANVAS_DARK = 0xFF141413.toInt()
  }
}

/**
 * wry's WebViewClient with a renderer-loss handler: every call goes to it unchanged, and
 * [onRenderProcessGone] restarts the app instead of letting Android end it as a crash.
 *
 * wry has no supported hook for this: its only one is a build-time text extension of the class
 * (WRY_RUSTWEBVIEWCLIENT_CLASS_EXTENSION), which NP-151 left out. RustWebViewClient of wry 0.57.0
 * overrides shouldInterceptRequest, shouldOverrideUrlLoading, onPageStarted, onPageFinished and
 * onReceivedError; the rest of WebViewClient is forwarded too, for a later wry.
 * `bun run build:android` (and CI) fail when wry overrides a method this class does not.
 */
private class RendererWatch(
  private val inner: WebViewClient,
  private val onStarted: () -> Unit,
  private val onLoaded: () -> Unit,
  private val onGone: () -> Unit,
) : WebViewClient() {
  override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
    Log.w(TAG, "The WebView renderer is gone (crashed: ${detail.didCrash()}); the app starts afresh")
    onGone()
    return true
  }

  override fun onPageFinished(view: WebView, url: String?) {
    inner.onPageFinished(view, url)
    onLoaded()
  }

  override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? =
    inner.shouldInterceptRequest(view, request)

  @Deprecated("Deprecated in Java")
  override fun shouldInterceptRequest(view: WebView, url: String): WebResourceResponse? =
    @Suppress("DEPRECATION") inner.shouldInterceptRequest(view, url)

  override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean =
    inner.shouldOverrideUrlLoading(view, request)

  @Deprecated("Deprecated in Java")
  override fun shouldOverrideUrlLoading(view: WebView, url: String): Boolean =
    @Suppress("DEPRECATION") inner.shouldOverrideUrlLoading(view, url)

  override fun onPageStarted(view: WebView, url: String?, favicon: Bitmap?) {
    onStarted()
    inner.onPageStarted(view, url, favicon)
  }
  override fun onLoadResource(view: WebView, url: String?) = inner.onLoadResource(view, url)
  override fun onPageCommitVisible(view: WebView, url: String?) {
    inner.onPageCommitVisible(view, url)
    onLoaded()
  }

  override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) =
    inner.onReceivedError(view, request, error)

  @Deprecated("Deprecated in Java")
  override fun onReceivedError(view: WebView, errorCode: Int, description: String?, failingUrl: String?) =
    @Suppress("DEPRECATION") inner.onReceivedError(view, errorCode, description, failingUrl)

  override fun onReceivedHttpError(view: WebView, request: WebResourceRequest, errorResponse: WebResourceResponse) =
    inner.onReceivedHttpError(view, request, errorResponse)

  override fun onReceivedSslError(view: WebView, handler: SslErrorHandler, error: SslError) =
    inner.onReceivedSslError(view, handler, error)

  override fun onReceivedClientCertRequest(view: WebView, request: ClientCertRequest) =
    inner.onReceivedClientCertRequest(view, request)

  override fun onReceivedHttpAuthRequest(view: WebView, handler: HttpAuthHandler, host: String?, realm: String?) =
    inner.onReceivedHttpAuthRequest(view, handler, host, realm)

  override fun onReceivedLoginRequest(view: WebView, realm: String?, account: String?, args: String?) =
    inner.onReceivedLoginRequest(view, realm, account, args)

  override fun doUpdateVisitedHistory(view: WebView, url: String?, isReload: Boolean) =
    inner.doUpdateVisitedHistory(view, url, isReload)

  override fun onFormResubmission(view: WebView, dontResend: Message, resend: Message) =
    inner.onFormResubmission(view, dontResend, resend)

  override fun onScaleChanged(view: WebView, oldScale: Float, newScale: Float) = inner.onScaleChanged(view, oldScale, newScale)
  override fun shouldOverrideKeyEvent(view: WebView, event: KeyEvent): Boolean = inner.shouldOverrideKeyEvent(view, event)
  override fun onUnhandledKeyEvent(view: WebView, event: KeyEvent) = inner.onUnhandledKeyEvent(view, event)

  override fun onSafeBrowsingHit(view: WebView, request: WebResourceRequest, threatType: Int, callback: SafeBrowsingResponse) =
    inner.onSafeBrowsingHit(view, request, threatType, callback)

  @Deprecated("Deprecated in Java")
  override fun onTooManyRedirects(view: WebView, cancelMsg: Message, continueMsg: Message) =
    @Suppress("DEPRECATION") inner.onTooManyRedirects(view, cancelMsg, continueMsg)
}
