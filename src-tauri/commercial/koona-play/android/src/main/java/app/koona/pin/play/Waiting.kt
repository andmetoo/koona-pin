// Koona Pin Commercial License (LICENSE-COMMERCIAL.md, see NOTICE.md in `commercial`).
package app.koona.pin.play

/**
 * The calls waiting for the connection to Play. One connection attempt runs at a time and is never
 * started twice: Play's BillingClient refuses startConnection while it is still connecting, and one
 * whose endConnection was called can never connect again. So a call that comes while an attempt is
 * in flight joins it, and each call has its own time limit: one that runs out fails alone (`expire`),
 * the attempt goes on for the others, and when its callback comes at last it settles whoever waits.
 */
class Waiting<T> {
  private class Entry<T>(val action: (T) -> Unit, val onCancel: (() -> Unit)?)

  private val actions = mutableListOf<Entry<T>>()
  private var connecting = false
  private var attempt = 0L

  /** Queues `action`; true when the caller is to start the connection (none is in flight). */
  @Synchronized
  fun add(action: (T) -> Unit): Boolean = add(action, null)

  /** Queues `action` with an `onCancel` callback run when `settle()` clears it. */
  @Synchronized
  fun add(action: (T) -> Unit, onCancel: (() -> Unit)?): Boolean = startOrJoin(action, stillConnecting = true, onCancel = onCancel) != 0L

  /**
   * Queues `action` with an optional `onCancel` callback; returns the new attempt id when the
   * caller starts a fresh connection attempt, or `0L` when joining an attempt already in flight.
   * When an abandoned `stillConnecting` attempt has no waiters left and the client is no longer
   * connecting, starts a fresh attempt immediately instead of forcing the caller to wait for timeout.
   */
  @Synchronized
  fun startOrJoin(action: (T) -> Unit, stillConnecting: Boolean = true, onCancel: (() -> Unit)? = null): Long {
    if (connecting && actions.isEmpty() && !stillConnecting) {
      connecting = false
      attempt += 1L
    }
    actions.add(Entry(action, onCancel))
    if (connecting) return 0L
    connecting = true
    attempt += 1L
    return attempt
  }

  /** The attempt answered (set up, failed or dropped): everything queued, to run once with it. */
  fun settle(): List<(T) -> Unit> = settleAttempt(null)

  /** Settles queued calls only when `attemptId` matches the connection attempt still in flight. */
  fun settle(attemptId: Long): List<(T) -> Unit> = settleAttempt(attemptId)

  private fun settleAttempt(expectedAttempt: Long?): List<(T) -> Unit> {
    val current = synchronized(this) {
      if (!connecting || (expectedAttempt != null && attempt != expectedAttempt)) return emptyList()
      connecting = false
      attempt += 1L
      val snapshot = actions.toList()
      actions.clear()
      snapshot
    }
    current.forEach { it.onCancel?.invoke() }
    return current.map { it.action }
  }

  /**
   * `action` ran out of time: true when it still waited (it is taken out, to fail alone).
   * When no waiters remain and the client is no longer connecting, clears `connecting` and
   * advances `attempt` so any late callback from that abandoned attempt is ignored cleanly.
   */
  @Synchronized
  fun expire(action: (T) -> Unit, stillConnecting: Boolean = true): Boolean {
    val idx = actions.indexOfFirst { it.action === action }
    if (idx < 0) return false
    actions.removeAt(idx)
    if (actions.isEmpty() && !stillConnecting) {
      connecting = false
      attempt += 1L
    }
    return true
  }
}
