// Koona Pin Commercial License (LICENSE-COMMERCIAL.md, see NOTICE.md in `commercial`).
package app.koona.pin.play

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class WaitingTest {
  @Test
  fun theFirstCallStartsTheConnectionAndAllRunOnceWithItsResult() {
    val waiting = Waiting<String>()
    val seen = mutableListOf<String>()
    assertTrue(waiting.add { seen.add("a:$it") })
    assertFalse("one connection at a time", waiting.add { seen.add("b:$it") })
    waiting.settle().forEach { it("ok") }
    assertEquals(listOf("a:ok", "b:ok"), seen)
    assertTrue("settled: nothing runs twice", waiting.settle().isEmpty())
  }

  @Test
  fun aConnectionThatDropsFailsWhatWaitedAndTheNextCallConnectsAgain() {
    val waiting = Waiting<String>()
    val seen = mutableListOf<String>()
    waiting.add { seen.add(it) }
    // Dropped before setup finished: the queued call gets the failure, not silence.
    waiting.settle().forEach { it("disconnected") }
    assertEquals(listOf("disconnected"), seen)
    assertTrue(waiting.add { seen.add(it) })
  }

  @Test
  fun aCallOutOfTimeFailsAloneAndLaterCallsJoinTheAttemptInFlight() {
    val waiting = Waiting<String>()
    val seen = mutableListOf<String>()
    val first: (String) -> Unit = { seen.add("first:$it") }
    assertTrue(waiting.add(first))
    // No callback in time: the first call fails alone; the attempt is still in flight.
    assertTrue(waiting.expire(first))
    first("timed out")
    // A later call joins it: no second startConnection, which Play refuses while connecting.
    assertFalse(waiting.add { seen.add("second:$it") })
    // The callback comes at last: it settles the second call only, and the first one never twice.
    waiting.settle().forEach { it("ok") }
    assertEquals(listOf("first:timed out", "second:ok"), seen)
    assertFalse("an answered call does not time out", waiting.expire(first))
  }

  @Test
  fun expiringWhenNoLongerConnectingAllowsAFreshConnectionAttempt() {
    val waiting = Waiting<String>()
    var cancelled = 0
    val first: (String) -> Unit = {}
    assertTrue(waiting.add(first) { cancelled++ })
    assertTrue(waiting.expire(first, stillConnecting = false))
    assertTrue("no waiters and not connecting: next call may start a new attempt", waiting.add({}) { cancelled++ })
    waiting.settle()
    assertEquals(1, cancelled)
  }

  @Test
  fun expiringDoesNotClearConnectingWhileOtherWaitersOrActiveAttemptRemain() {
    val waiting = Waiting<String>()
    var cancelledFirst = 0
    var cancelledSecond = 0
    val seen = mutableListOf<String>()
    val first: (String) -> Unit = {}
    val second: (String) -> Unit = { seen.add(it) }
    assertTrue(waiting.add(first) { cancelledFirst++ })
    assertFalse(waiting.add(second) { cancelledSecond++ })

    assertTrue(waiting.expire(first, stillConnecting = false))
    assertEquals(0, cancelledFirst)
    assertFalse("second waiter keeps connection active", waiting.add {})

    waiting.settle().forEach { it("ok") }
    assertEquals(0, cancelledFirst)
    assertEquals(1, cancelledSecond)
    assertEquals(listOf("ok"), seen)
  }

  @Test
  fun expiringLastWaiterWhileStillConnectingBlocksNewAttemptsUntilSettle() {
    val waiting = Waiting<String>()
    val first: (String) -> Unit = {}
    assertTrue(waiting.add(first))
    assertTrue(waiting.expire(first, stillConnecting = true))
    assertFalse("still connecting even with no waiters", waiting.add {})

    // Stale expire after settle must not disturb a subsequent attempt.
    waiting.settle()
    val third: (String) -> Unit = {}
    assertTrue(waiting.add(third))
    assertFalse(waiting.expire(first, stillConnecting = false))
    assertFalse("third attempt remains active", waiting.add {})
    waiting.settle()
  }

  @Test
  fun lateCallbackFromAbandonedAttemptDoesNotSettleSubsequentAttempt() {
    val waiting = Waiting<String>()
    var cancelledSecond = 0
    val seenSecond = mutableListOf<String>()
    val first: (String) -> Unit = {}
    val second: (String) -> Unit = { seenSecond.add(it) }

    val attempt1 = waiting.startOrJoin(first)
    assertTrue(attempt1 > 0L)
    assertTrue(waiting.expire(first, stillConnecting = false))

    val attempt2 = waiting.startOrJoin(second) { cancelledSecond++ }
    assertTrue(attempt2 > attempt1)

    // Queued callback from expired attempt1 arrives after attempt2 started: must be ignored.
    assertTrue(waiting.settle(attempt1).isEmpty())
    assertEquals(0, cancelledSecond)
    assertTrue(seenSecond.isEmpty())
    assertFalse("attempt2 must remain active", waiting.add {})

    // Matching attempt2 callback settles cleanly.
    waiting.settle(attempt2).forEach { it("ok") }
    assertEquals(1, cancelledSecond)
    assertEquals(listOf("ok"), seenSecond)
  }

  @Test
  fun abandonedStillConnectingAttemptRecoversImmediatelyWhenClientDisconnected() {
    val waiting = Waiting<String>()
    val first: (String) -> Unit = {}
    val secondSeen = mutableListOf<String>()
    var cancelledSecond = 0

    val attempt1 = waiting.startOrJoin(first, stillConnecting = false)
    assertTrue(attempt1 > 0L)
    // Waiter 1 timed out while BillingClient was still connecting.
    assertTrue(waiting.expire(first, stillConnecting = true))

    // Later BillingClient is disconnected when Waiter 2 arrives: startOrJoin starts a fresh attempt immediately.
    val attempt2 = waiting.startOrJoin({ secondSeen.add(it) }, stillConnecting = false) { cancelledSecond++ }
    assertTrue(attempt2 > attempt1)
    assertTrue("old attempt1 callback must be ignored", waiting.settle(attempt1).isEmpty())

    waiting.settle(attempt2).forEach { it("ok") }
    assertEquals(1, cancelledSecond)
    assertEquals(listOf("ok"), secondSeen)
  }
}
