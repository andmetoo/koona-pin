import { type RefObject, useEffect, useRef, useState } from "react";
import { selection } from "../../../platform/haptics";

/** How far the finger pulls (after resistance) before a release refreshes. */
export const ARM_PX = 64;
/** The indicator stops here however far the finger goes. */
const MAX_PX = 96;
/** The finger moves twice as far as the indicator. */
const RESISTANCE = 0.5;
/** Before the pull decides (8 px), a move at least this far down… */
const EARLY_PX = 3;
/** …and this many times more down than sideways already keeps the screen from bouncing. */
const EARLY_STEEP = 2;
/** A refresh shows its spinner at least this long, so a quick one is still seen to happen. */
const MIN_SPIN_MS = 450;

/**
 * Pull to refresh on a screen that scrolls (L1): a pull down while the screen is at its top brings
 * the indicator down with the finger; past {@link ARM_PX} it arms with a `selection()` tick, and a
 * release then runs `onRefresh` while the indicator spins. A pull that goes sideways first (the
 * chips) or starts scrolled is left to the browser. Touch only: a mouse has the scroll wheel.
 *
 * The indicator is moved directly, not through React state, so a pull redraws nothing else; it
 * gets `data-pull` "pulling", "armed" or "refreshing" for its look.
 */
export function usePullToRefresh(scroller: HTMLElement | null, indicator: RefObject<HTMLElement | null>, onRefresh: () => Promise<unknown>, enabled = true) {
  const [refreshing, setRefreshing] = useState(false);
  const run = useRef(onRefresh);
  run.current = onRefresh;
  const busy = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    if (!scroller || !enabled) return;
    let start: { id: number; x: number; y: number } | null = null;
    /** Down, sideways or undecided: a pull decides once the finger has moved a little. */
    let direction: "down" | "other" | null = null;
    let pull = 0;
    let armed = false;
    let moveBound = false;
    const show = (px: number, state: "pulling" | "armed" | "refreshing" | null) => {
      const el = indicator.current;
      if (!el) return;
      el.style.transform = `translate3d(0, ${px}px, 0)`;
      el.style.setProperty("--pull", String(Math.min(1, px / ARM_PX)));
      if (state) el.dataset.pull = state;
      else delete el.dataset.pull;
    };
    const settle = () => {
      const el = indicator.current;
      if (el) el.style.transition = "";
    };
    const onMove = (e: TouchEvent) => {
      if (!start) return;
      let touch: Touch | undefined;
      for (let i = 0; i < e.touches.length; i++) {
        if (e.touches[i].identifier === start.id) {
          touch = e.touches[i];
          break;
        }
      }
      if (!touch) return;
      const dx = touch.clientX - start.x;
      const dy = touch.clientY - start.y;
      if (direction === null) {
        if (Math.hypot(dx, dy) < 8) {
          // iOS decides whether the screen scrolls on the first moves of a touch, and once it does,
          // later moves can no longer be cancelled: the screen would bounce under the indicator. So a
          // move clearly down at the top is held from the start. Up, sideways or slanted moves are
          // left alone (the list's scroll, the swipe between filters, whose pointer events flow
          // either way), and at the top a pull down has nothing to scroll.
          if (e.cancelable && dy >= EARLY_PX && dy > Math.abs(dx) * EARLY_STEEP && scroller.scrollTop <= 0) e.preventDefault();
          return;
        }
        direction = dy > 0 && dy > Math.abs(dx) && scroller.scrollTop <= 0 ? "down" : "other";
        if (direction === "other") {
          start = null;
          detachTracking();
          return;
        }
        const el = indicator.current;
        if (el) el.style.transition = "none";
      }
      if (direction !== "down") return;
      // The screen does not scroll or bounce under the pull.
      if (e.cancelable) e.preventDefault();
      pull = Math.max(0, Math.min(MAX_PX, dy * RESISTANCE));
      const now = pull >= ARM_PX;
      if (now && !armed) void selection();
      armed = now;
      show(pull, pull > 0 ? (armed ? "armed" : "pulling") : null);
    };
    const syncMoveListener = () => {
      const wantMove = scroller.scrollTop <= 1 || (start !== null && direction !== "other");
      if (wantMove && !moveBound) {
        scroller.addEventListener("touchmove", onMove, { passive: false });
        moveBound = true;
      } else if (!wantMove && moveBound) {
        scroller.removeEventListener("touchmove", onMove);
        moveBound = false;
      }
    };
    const detachTracking = () => {
      scroller.removeEventListener("touchend", onEnd);
      scroller.removeEventListener("touchcancel", onEnd);
      syncMoveListener();
    };
    const onStart = (e: TouchEvent) => {
      if (busy.current || e.touches.length !== 1 || scroller.scrollTop > 0) return;
      const touch = e.touches[0];
      start = { id: touch.identifier, x: touch.clientX, y: touch.clientY };
      direction = null;
      pull = 0;
      armed = false;
      syncMoveListener();
      scroller.addEventListener("touchend", onEnd);
      scroller.addEventListener("touchcancel", onEnd);
    };
    const onEnd = (e?: TouchEvent) => {
      if (!start) return;
      if (e) {
        let stillDown = false;
        for (let i = 0; i < e.touches.length; i++) {
          if (e.touches[i].identifier === start.id) {
            stillDown = true;
            break;
          }
        }
        if (stillDown) return;
      }
      start = null;
      detachTracking();
      if (direction !== "down") return;
      settle();
      if (!armed) return show(0, null);
      busy.current = true;
      setRefreshing(true);
      show(ARM_PX, "refreshing");
      const began = Date.now();
      void Promise.resolve()
        .then(() => run.current())
        .catch(() => {})
        .then(() => new Promise((done) => window.setTimeout(done, Math.max(0, MIN_SPIN_MS - (Date.now() - began)))))
        .then(() => {
          busy.current = false;
          if (!mounted.current) return;
          setRefreshing(false);
          settle();
          show(0, null);
        });
    };
    syncMoveListener();
    scroller.addEventListener("scroll", syncMoveListener, { passive: true });
    scroller.addEventListener("touchstart", onStart, { passive: true });
    return () => {
      const wasPulling = start !== null && direction === "down";
      start = null;
      detachTracking();
      if (moveBound) {
        scroller.removeEventListener("touchmove", onMove);
        moveBound = false;
      }
      // Turned off mid-pull (the screen hid): the indicator goes back up. A refresh under way puts it
      // back itself when done.
      if (wasPulling && !busy.current) {
        settle();
        show(0, null);
      }
      scroller.removeEventListener("scroll", syncMoveListener);
      scroller.removeEventListener("touchstart", onStart);
    };
  }, [scroller, indicator, enabled]);

  return refreshing;
}
