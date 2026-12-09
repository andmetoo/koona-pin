import { type PointerEvent, useRef, useState } from "react";
import { backEdges } from "../../../platform/system";
import { impactLight } from "../../../platform/haptics";
import { atEdge } from "../ui/filterSwipe";

/** Where a dragged card is heading: left to the trash, up to Reading, right to keep. */
export type Toward = "trash" | "reading" | "keep" | null;
export type Swiped = Exclude<Toward, null>;

/** A drag this far (or 30 % of the card, whichever is less) decides when let go. */
const THRESHOLD = 110;
/** Upward, this far (or a quarter of the card's height). */
const THRESHOLD_UP = 120;
/** Movement before a touch is a drag (sideways) or a scroll (up and down). */
const SLOP = 8;
/** Until the drag is this long its axis may still change: a swipe that starts a little upward can become Keep. */
const AXIS = 28;
/** What the drag writes on the card (see {@link useSwipe} on why not `transform`). */
const MOVES = ["translate", "rotate", "scale"] as const;

/**
 * The triage card's swipe (docs/mobile-design.md, Triage card; owner, 19 October): it follows the
 * finger, leaning sideways; past the threshold `impactLight()` ticks once (again after coming back
 * and crossing anew) and letting go decides from where it is — left Trash, up Reading (keep and
 * add to Reading), right Keep; short of it the card springs back. Only a drag that starts on the
 * card counts (the card takes no scrolling, `touch-action: none`), so the upward swipe never
 * competes with the system's home gesture, and touches starting at the screen's side edges are the
 * system's Back. The card moves by `translate`, `rotate` and `scale` only, set on the element
 * without a render; React hears only the direction and the threshold. Not by `transform`: the card
 * coming up from behind animates that for 220 ms, and an animation outranks the inline style, so a
 * card grabbed as it came would ignore the finger; the separate properties add to it instead. Only
 * the first finger that went down swipes; a second one neither moves the card nor lets it go.
 */
export function useSwipe(onDecide: (kind: Swiped, from: number) => void) {
  const [toward, setToward] = useState<Toward>(null);
  const [armed, setArmed] = useState(false);
  const gesture = useRef<{ x: number; y: number; id: number; drag: boolean; dx: number; dy: number; up: boolean; armed: boolean; toward: Toward } | null>(null);
  /** Where the last touch went down, and whether it became a drag: only a touch that stayed put is a tap. */
  const down = useRef({ x: 0, y: 0, dragged: false });
  const card = useRef<HTMLElement | null>(null);

  const settle = (el: HTMLElement, spring: boolean) => {
    el.style.transition = spring ? MOVES.map((p) => `${p} var(--ph-spring-time) var(--ph-spring)`).join(", ") : "none";
    for (const p of MOVES) el.style.removeProperty(p);
    el.style.removeProperty("--swipe");
  };
  const end = (decide: boolean, pointerId: number) => {
    const g = gesture.current;
    if (!g || g.id !== pointerId) return;
    gesture.current = null;
    if (!g.drag) return;
    down.current.dragged = true;
    const el = card.current;
    setToward(null);
    setArmed(false);
    if (decide && g.armed) {
      if (el) settle(el, false);
      onDecide(g.up ? "reading" : g.dx < 0 ? "trash" : "keep", g.up ? g.dy : g.dx);
    } else if (el) settle(el, true);
  };

  const bind = {
    onPointerDown: (e: PointerEvent<HTMLElement>) => {
      if (!e.isPrimary) return;
      down.current = { x: e.clientX, y: e.clientY, dragged: false };
      if (e.pointerType === "mouse" && e.button !== 0) return;
      // The system's back gesture starts at the edges: not a swipe of ours.
      if (atEdge(e.clientX, window.innerWidth, backEdges)) return;
      card.current = e.currentTarget;
      gesture.current = { x: e.clientX, y: e.clientY, id: e.pointerId, drag: false, dx: 0, dy: 0, up: false, armed: false, toward: null };
    },
    onPointerMove: (e: PointerEvent<HTMLElement>) => {
      const g = gesture.current;
      const el = card.current;
      if (!g || !el || e.pointerId !== g.id) return;
      const dx = e.clientX - g.x;
      const dy = e.clientY - g.y;
      if (!g.drag) {
        if (Math.hypot(dx, dy) <= SLOP) return;
        // Up decides Reading; a drag that starts downward is nothing of ours.
        if (Math.abs(dy) >= Math.abs(dx) && dy > 0) {
          gesture.current = null;
          return;
        }
        g.up = Math.abs(dy) >= Math.abs(dx);
        g.drag = true;
        el.setPointerCapture?.(e.pointerId);
        el.style.transition = "none";
      }
      if (Math.hypot(dx, dy) < AXIS) g.up = -dy >= Math.abs(dx);
      g.dx = dx;
      g.dy = dy;
      let progress: number;
      let way: Toward;
      if (g.up) {
        const rise = Math.max(0, -dy);
        const limit = Math.min(THRESHOLD_UP, el.offsetHeight * 0.25);
        el.style.translate = `${dx * 0.12}px ${-rise}px 0`;
        el.style.rotate = "";
        el.style.scale = (1 - Math.min(rise, limit * 1.5) / 1200).toFixed(4);
        progress = rise / limit;
        way = rise < 12 ? null : "reading";
      } else {
        const limit = Math.min(THRESHOLD, el.offsetWidth * 0.3);
        el.style.translate = `${dx}px ${dy * 0.12}px 0`;
        el.style.rotate = `${dx / 22}deg`;
        el.style.scale = "";
        progress = Math.abs(dx) / limit;
        way = Math.abs(dx) < 12 ? null : dx < 0 ? "trash" : "keep";
      }
      el.style.setProperty("--swipe", Math.min(1, progress).toFixed(3));
      if (way !== g.toward) {
        g.toward = way;
        setToward(way);
      }
      const past = progress >= 1;
      if (past !== g.armed) {
        g.armed = past;
        setArmed(past);
        if (past) void impactLight();
      }
    },
    onPointerUp: (e: PointerEvent<HTMLElement>) => end(true, e.pointerId),
    onPointerCancel: (e: PointerEvent<HTMLElement>) => end(false, e.pointerId),
    // Only the card's own loss ends the drag. iOS's WebKit captures a touch on the element under
    // the finger (the picture, the title) and fires `lostpointercapture` there when the card takes
    // the capture over, which bubbles up here as the drag begins.
    onLostPointerCapture: (e: PointerEvent<HTMLElement>) => {
      if (e.target === e.currentTarget && gesture.current?.drag) end(true, e.pointerId);
    },
  };

  return {
    bind,
    toward,
    armed,
    dragging: toward !== null,
    /** For the card's click: false after a drag or a touch that moved (an edge swipe of the system). */
    isTap: (e: { clientX: number; clientY: number }) =>
      !down.current.dragged && Math.abs(e.clientX - down.current.x) <= SLOP && Math.abs(e.clientY - down.current.y) <= SLOP,
  };
}
