import { type DragEvent, type MouseEvent, type PointerEvent, type RefObject, useEffect, useRef } from "react";
import { reducedMotion } from "../../../platform/motion";
import { backEdges } from "../../../platform/system";
import { longPressFired } from "./useLongPress";
import { atEdge, axisOf, landOn, liftVelocity, offsetOf, pushSample, type Sample } from "./filterSwipe";

/** Room kept beside the active chip when the row scrolls to it. */
const CHIP_ROOM = 16;
/** A click this soon (ms) after a swipe lifts is the swipe's own; a later one is a tap. */
const SWIPE_CLICK = 400;
/** The old filter leaves the way the finger went in this long (ms), while the new list loads. */
const OUT = 160;
/**
 * The new filter comes in once its list has come; past this long (ms) it comes in whatever it
 * shows, so a load that never answers cannot leave the screen empty.
 */
const WAIT = 1500;
/** --ph-spring-time (phone.css), for the end of a move that waits on it. */
const SPRING = 350;

/**
 * Keeps `el` on its own layer (`data-swiping`, `will-change: transform`) until the transition just
 * set on it ends, so WebKit neither drops the layer as a move starts nor repaints mid-move; returns
 * what stops waiting (a next move takes over the layer).
 */
function holdLayer(el: HTMLElement, longest: number): () => void {
  el.dataset.swiping = "";
  let timer = 0;
  const done = () => {
    window.clearTimeout(timer);
    el.removeEventListener("transitionend", onEnd);
    delete el.dataset.swiping;
  };
  const onEnd = (e: TransitionEvent) => {
    if (e.target === el) done();
  };
  el.addEventListener("transitionend", onEnd);
  timer = window.setTimeout(done, longest + 100);
  return () => {
    window.clearTimeout(timer);
    el.removeEventListener("transitionend", onEnd);
  };
}

/** The element the page scrolls in: the screen's scroller. */
function scrollerOf(el: HTMLElement): HTMLElement | null {
  for (let node = el.parentElement; node; node = node.parentElement) {
    const { overflowY } = getComputedStyle(node);
    if (overflowY === "auto" || overflowY === "scroll") return node;
  }
  return null;
}

/**
 * A still copy of the page that leaves in its place: the list under it changes as soon as the new
 * filter's rows come, often before the old filter is gone, and must not show in the page leaving.
 * It lies outside the screen's scroller, over the page where it is on the screen and clipped to the
 * scroller, so the list may jump to its top meanwhile without moving it (WebKit moves a scroll and
 * the layers in it in different frames). Under the screen's sticky header and fades (z-index 1),
 * hidden from screen readers, it takes no touches.
 */
function copyOver(el: HTMLElement, scroller: HTMLElement | null): HTMLElement {
  const copy = el.cloneNode(true) as HTMLElement;
  copy.removeAttribute("id");
  copy.querySelectorAll("[id]").forEach((node) => node.removeAttribute("id"));
  copy.setAttribute("aria-hidden", "true");
  copy.inert = true;
  copy.dataset.swiping = "";
  // Batch layout reads before mutating styles on the cloned overlay.
  const shift = el.style.transform;
  el.style.transform = "";
  const at = el.getBoundingClientRect();
  const box = scroller?.getBoundingClientRect() ?? null;
  el.style.transform = shift;
  Object.assign(copy.style, {
    position: "absolute",
    zIndex: "1",
    top: "0",
    left: "0",
    width: `${at.width}px`,
    margin: "0",
    pointerEvents: "none",
    transition: "none",
    clipPath: box ? `inset(${Math.max(0, box.top - at.top)}px 0 ${Math.max(0, at.bottom - box.bottom)}px 0)` : "",
  });
  if (scroller) scroller.after(copy);
  else el.after(copy);
  const base = (copy.offsetParent ?? document.documentElement).getBoundingClientRect();
  copy.style.top = `${at.top - base.top}px`;
  copy.style.left = `${at.left - base.left}px`;
  return copy;
}

/**
 * Keeps the active chip (`aria-pressed`) of a scrolling chip row in view when `active` changes, as
 * a swipe does: the row scrolls sideways only, never the screen, and not when the screen first
 * shows (the value it showed with is remembered, so React's double effects in development change
 * nothing).
 */
export function useChipInView(row: RefObject<HTMLElement | null>, active: unknown) {
  const shown = useRef(active);
  useEffect(() => {
    if (Object.is(shown.current, active)) return;
    shown.current = active;
    const el = row.current;
    const chip = el?.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (!el || !chip) return;
    const box = el.getBoundingClientRect();
    const at = chip.getBoundingClientRect();
    const by = at.left < box.left + CHIP_ROOM ? at.left - box.left - CHIP_ROOM : at.right > box.right - CHIP_ROOM ? at.right - box.right + CHIP_ROOM : 0;
    if (by === 0) return;
    el.scrollBy({ left: by, behavior: reducedMotion() ? "auto" : "smooth" });
  }, [row, active]);
}

/**
 * The swipe between a screen's filters (docs/mobile-design.md, "Swipes between filters"): `bind`
 * goes on the area under the chips (`.ph-swipe`, which takes `touch-action: pan-y`, so the browser
 * keeps the vertical scroll and pull to refresh and sends us only the sideways drags, and fills
 * the screen's height), `page` on the content inside it (`.ph-swipe-page`). The area stays put, so
 * a quick next swipe lands while the page still slides, and it takes the pointer once a drag turns
 * sideways, so a row redrawn under the finger cannot strand the swipe. The page follows the finger
 * by transform alone, set on the element without a render; past a third of its width or after a
 * flick (its speed over the drag's last 100 ms) it calls `onChange` with the neighbour's index
 * (which chooses it as a tap does, `selection()` tick included). A still copy of the old filter then
 * leaves the way the finger went while the page waits out of sight for the new list (which may come
 * before the old one is gone); once `content` has changed to it (null while it
 * loads; at most {@link WAIT}) the new filter comes in from the other side with the decision
 * spring, or, when `failed` says the load failed and the old list still shows, fades in where it
 * is. Short of the threshold, or past the first and the last filter (a rubber band), the page
 * springs back. Touches starting at the screen's side edges are the system's Back; the chips,
 * sheets and other screens are outside the area. A row's long press ends when the area takes the
 * pointer, and the click that follows a swipe right away is swallowed (a later one, a screen
 * reader's say, is a tap). Only the finger that began the swipe moves or ends it. Reduce Motion:
 * cross-fades only.
 */
export function useFilterSwipe({
  index,
  count,
  onChange,
  content,
  failed = false,
  enabled = true,
}: {
  index: number;
  count: number;
  onChange: (index: number) => void;
  /** The list shown, or null while it loads: a change after a swipe lets the new filter in. */
  content: unknown;
  /** The last load failed: the list shown is still the old filter's. */
  failed?: boolean;
  enabled?: boolean;
}) {
  const page = useRef<HTMLDivElement>(null);
  const gesture = useRef<{ x: number; y: number; id: number; sideways: boolean; dx: number; samples: Sample[] } | null>(null);
  const frame = useRef(0);
  const pendingDx = useRef<number | null>(null);
  /** When the last swipe lifted (the event's timeStamp), for the click that follows it. */
  const swipedAt = useRef<number | null>(null);
  /** A filter on its way in: which way the old one left, and what it still waits for. */
  const turn = useRef<{
    dir: number;
    out: boolean;
    ready: boolean;
    timers: number[];
    copy: HTMLElement | null;
  } | null>(null);
  /** Stops waiting for the page's last move to end (see {@link holdLayer}). */
  const release = useRef<(() => void) | null>(null);
  const hold = (el: HTMLElement, longest: number) => {
    release.current?.();
    release.current = holdLayer(el, longest);
  };
  const latest = useRef({ index, count, onChange, failed });
  latest.current = { index, count, onChange, failed };

  const cancelFrame = () => {
    if (frame.current) {
      window.cancelAnimationFrame(frame.current);
      frame.current = 0;
    }
    pendingDx.current = null;
  };
  const flushDrag = (el: HTMLElement | null) => {
    const nextX = pendingDx.current;
    cancelFrame();
    if (el && nextX !== null) el.style.transform = `translate3d(${nextX}px, 0, 0)`;
  };

  /** Brings the new filter in: from the side opposite the one the old left, or in place (now: no motion). */
  const comeIn = (now = false) => {
    const t = turn.current;
    if (!t) return;
    turn.current = null;
    t.timers.forEach((timer) => window.clearTimeout(timer));
    t.copy?.remove();
    const el = page.current;
    if (!el) return;
    const slide = !now && !reducedMotion() && !latest.current.failed;
    el.style.transition = "none";
    el.style.transform = slide ? `translate3d(${-t.dir * el.offsetWidth}px, 0, 0)` : "";
    if (now) {
      release.current?.();
      delete el.dataset.swiping;
      el.style.opacity = "";
      return;
    }
    el.style.opacity = slide ? "0.6" : "0";
    void el.offsetWidth;
    hold(el, slide ? SPRING : 200);
    el.style.transition = slide ? "transform var(--ph-spring-time) var(--ph-spring), opacity var(--ph-spring-time) ease-out" : "opacity 200ms ease-out";
    el.style.transform = "";
    el.style.opacity = "";
  };
  const comeInRef = useRef(comeIn);
  comeInRef.current = comeIn;
  const step = (part: "out" | "ready") => {
    const t = turn.current;
    if (!t) return;
    if (part === "out") {
      t.copy?.remove();
      t.copy = null;
    }
    t[part] = true;
    if (t.out && t.ready) comeIn();
  };
  const steps = useRef(step);
  steps.current = step;
  useEffect(() => {
    if (content !== null && content !== undefined) steps.current("ready");
  }, [content]);
  useEffect(() => {
    if (enabled) return;
    cancelFrame();
    if (gesture.current?.sideways && page.current) {
      delete page.current.dataset.swiping;
      page.current.style.transition = "";
      page.current.style.transform = "";
    }
    gesture.current = null;
    comeInRef.current(true);
  }, [enabled]);
  useEffect(
    () => () => {
      cancelFrame();
      turn.current?.timers.forEach((timer) => window.clearTimeout(timer));
      turn.current?.copy?.remove();
      release.current?.();
    },
    [],
  );

  const end = (e: PointerEvent<HTMLElement>, land: boolean) => {
    const g = gesture.current;
    if (!g || e.pointerId !== g.id) return;
    gesture.current = null;
    const el = page.current;
    flushDrag(g.sideways ? el : null);
    if (!g.sideways || !el) return;
    swipedAt.current = e.timeStamp;
    const { dx } = g;
    const { index, count, onChange } = latest.current;
    const to = land ? landOn(dx, liftVelocity(g.samples, e.timeStamp), el.offsetWidth, index, count) : index;
    if (to === index) {
      if (reducedMotion()) {
        release.current?.();
        delete el.dataset.swiping;
        el.style.transition = "none";
        el.style.transform = "";
        return;
      }
      hold(el, SPRING);
      el.style.transition = "transform var(--ph-spring-time) var(--ph-spring)";
      el.style.transform = "";
      return;
    }
    const dir = Math.sign(dx);
    // The old filter leaves the way the finger went, as a still copy, while the page itself waits
    // out of sight for the new list.
    const copy = copyOver(el, scrollerOf(el));
    release.current?.();
    delete el.dataset.swiping;
    el.style.transition = "none";
    el.style.opacity = "0";
    const next = {
      dir,
      out: false,
      ready: false,
      copy,
      // The copy's own end says it has gone (its start waits for the render the choice causes);
      // the timer only stands in for an end that never comes.
      timers: [window.setTimeout(() => steps.current("out"), OUT + 120), window.setTimeout(() => steps.current("ready"), WAIT)],
    };
    turn.current = next;
    onChange(to);
    const reduce = reducedMotion();
    void copy.offsetWidth;
    copy.style.transition = reduce ? `opacity ${OUT}ms ease-in` : `transform ${OUT}ms ease-in, opacity ${OUT}ms ease-in`;
    if (!reduce) copy.style.transform = `translate3d(${dir * el.offsetWidth}px, 0, 0)`;
    copy.style.opacity = "0";
    copy.addEventListener("transitionend", (e) => e.propertyName === "opacity" && turn.current === next && steps.current("out"));
  };

  const bind = {
    onPointerDown: (e: PointerEvent<HTMLElement>) => {
      if (e.isPrimary) swipedAt.current = null;
      // A filter whose list has come shows at once; one still loading stays out of sight (the old
      // list is all the page has) and takes no swipe meanwhile, while the list still scrolls.
      if (turn.current && !turn.current.ready) return;
      comeIn(true);
      if (!enabled || latest.current.count < 2 || !e.isPrimary) return;
      if (e.pointerType === "mouse" && e.button !== 0) return;
      // The system's back gesture starts at the edges: not a swipe of ours.
      if (atEdge(e.clientX, window.innerWidth, backEdges)) return;
      gesture.current = { x: e.clientX, y: e.clientY, id: e.pointerId, sideways: false, dx: 0, samples: [{ x: 0, t: e.timeStamp }] };
    },
    onPointerMove: (e: PointerEvent<HTMLElement>) => {
      const g = gesture.current;
      const el = page.current;
      if (!g || !el || e.pointerId !== g.id) return;
      const dx = e.clientX - g.x;
      if (!g.sideways) {
        const axis = axisOf(dx, e.clientY - g.y);
        if (axis === null) return;
        // The finger held a row long enough to open its menu: moving on is not a swipe.
        if (longPressFired(e.pointerId)) {
          gesture.current = null;
          return;
        }
        if (axis === "y") {
          gesture.current = null;
          return;
        }
        g.sideways = true;
        release.current?.();
        // The area keeps the pointer even if the row under the finger is redrawn; the row loses it.
        try {
          e.currentTarget.setPointerCapture(e.pointerId);
        } catch {
          // A pointer that has already gone: its up or cancel ends the swipe.
        }
        el.style.transition = "none";
        el.style.opacity = "";
        el.dataset.swiping = "";
      }
      g.dx = dx;
      pushSample(g.samples, { x: dx, t: e.timeStamp });
      pendingDx.current = offsetOf(dx, latest.current.index, latest.current.count);
      if (!frame.current) {
        frame.current = window.requestAnimationFrame(() => {
          frame.current = 0;
          const node = page.current;
          if (node && pendingDx.current !== null && gesture.current?.sideways) {
            node.style.transform = `translate3d(${pendingDx.current}px, 0, 0)`;
            pendingDx.current = null;
          }
        });
      }
    },
    onPointerUp: (e: PointerEvent<HTMLElement>) => end(e, true),
    // The browser took the touch for its scroll, or the system took it.
    onPointerCancel: (e: PointerEvent<HTMLElement>) => end(e, false),
    // The area itself lost the pointer it took (the screen hid): the swipe ends where it is.
    onLostPointerCapture: (e: PointerEvent<HTMLElement>) => {
      if (e.target === e.currentTarget && gesture.current?.sideways) end(e, false);
    },
    // A picture or a link would start the browser's own drag, which cancels the pointer.
    onDragStart: (e: DragEvent<HTMLElement>) => e.preventDefault(),
    onClickCapture: (e: MouseEvent<HTMLElement>) => {
      if (e.detail === 0) return;
      const at = swipedAt.current;
      if (at === null || e.timeStamp - at > SWIPE_CLICK) return;
      swipedAt.current = null;
      e.preventDefault();
      e.stopPropagation();
    },
  };
  return { bind, page };
}
