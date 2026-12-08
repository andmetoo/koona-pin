package app.koona.pin.share

import android.app.Activity
import android.os.FileObserver
import android.os.Handler
import android.os.Looper
import androidx.appcompat.app.AppCompatActivity
import app.tauri.annotation.Command
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import java.util.concurrent.Executors

/**
 * The app's side of the share sheet, in the app's process: where the queue is, asked once by the
 * crate's Rust side, and the `queued` event when the sheet renames a share into it while the app
 * runs, so a share made beside a Koona Pin that stays on the screen (split screen, a pop-up window)
 * is taken in at once rather than at the next resume. The sheet itself is [ShareActivity], in a
 * process of its own.
 */
@TauriPlugin
class KoonaSharePlugin(activity: Activity) : Plugin(activity) {
  @Volatile
  private var currentActivity: Activity = activity

  @Volatile
  private var watching = true

  private val folder = ShareQueue.folder(activity)
  private val mainHandler = Handler(Looper.getMainLooper())

  /** Kept for as long as the plugin: a FileObserver that is collected stops watching. */
  private val observer: FileObserver

  init {
    folder.mkdirs()
    observer = object : FileObserver(folder, MOVED_TO or CLOSE_WRITE) {
      override fun onEvent(event: Int, path: String?) {
        if (path != null && path.endsWith(".json")) {
          mainHandler.post { trigger("queued", JSObject()) }
        }
      }
    }
    observer.startWatching()
  }

  override fun onResume(activity: AppCompatActivity) {
    currentActivity = activity
    if (!watching) {
      observer.startWatching()
      watching = true
    }
  }

  override fun onDestroy(activity: AppCompatActivity) {
    if (activity !== currentActivity) return
    if (!activity.isChangingConfigurations) {
      if (watching) {
        observer.stopWatching()
        watching = false
      }
      mainHandler.removeCallbacksAndMessages(null)
    }
  }

  @Command
  fun queueFolder(invoke: Invoke) {
    val exec = Executors.newSingleThreadExecutor { runnable ->
      Thread(runnable, "koona-share-io").apply { isDaemon = true }
    }
    exec.execute {
      if (!folder.exists()) folder.mkdirs()
      invoke.resolve(JSObject().put("path", folder.absolutePath))
    }
    exec.shutdown()
  }
}
