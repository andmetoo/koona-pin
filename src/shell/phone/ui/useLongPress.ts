import { type PointerEvent, useEffect, useRef } from "react";

/** How long a finger stays before a press is long (Android's default long-press timeout). */
export const LONG_PRESS_MS = 500;
/** A finger that moves farther is scrolling, not pressing (a swipe between filters starts past it). */
export const LONG_PRESS_SLOP = 10;

/** Pointers whose long press fired and that have not lifted yet. */
const firedFor = new Set<number>();

/**
 * Remembers that `pointerId`'s long press fired until it lifts anywhere: the window hears the lift
 * even when another element has captured the finger, or a mouse let go outside the element.
 */
function markFired(pointerId: number): void {
  firedFor.add(pointerId);
  const lifted = (e: globalThis.PointerEvent) => {
    if (e.pointerId !== pointerId) return;
    firedFor.delete(pointerId);
    window.removeEventListener("pointerup", lifted, true);
    window.removeEventListener("pointercancel", lifted, true);
  };
  window.addEventListener("pointerup", lifted, true);
  window.addEventListener("pointercancel", lifted, true);
}

/**
 * Whether a long press fired for this pointer and the finger is still down: a gesture that sees
 * the same finger move on (a swipe between filters) leaves it to the menu the press opened.
 */
export function longPressFired(pointerId: number): boolean {
  return firedFor.has(pointerId);
}

/**
 * A long press on an element (a nav pill slot names itself, a card opens its menu sheet): the
 * handlers to spread on it. `onLongPress` runs once the finger has stayed {@link LONG_PRESS_MS};
 * `onEnd` when it lifts after one. A click that follows a long press is swallowed. Only the first
 * finger presses: a second one starts nothing (nor leaves a timer behind), and its lift ends nothing.
 */
export function useLongPress(onLongPress: () => void, onEnd?: () => void) {
  const timer = useRef<number | null>(null);
  const origin = useRef<{ x: number; y: number } | null>(null);
  /** The finger pressing, until it lifts. */
  const pointer = useRef<number | null>(null);
  const fired = useRef(false);
  const callbacks = useRef({ onLongPress, onEnd });
  callbacks.current = { onLongPress, onEnd };

  const cancel = () => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
    origin.current = null;
  };
  /** The finger lifted (or the system took it): the press is over. */
  const lift = (e: PointerEvent) => {
    if (e.pointerId !== pointer.current) return;
    cancel();
    pointer.current = null;
    if (fired.current) callbacks.current.onEnd?.();
  };
  useEffect(() => cancel, []);

  return {
    onPointerDown: (e: PointerEvent) => {
      if (!e.isPrimary) return;
      // A press whose lift never came here (the finger was taken elsewhere) leaves no timer behind.
      cancel();
      const id = e.pointerId;
      pointer.current = id;
      fired.current = false;
      origin.current = { x: e.clientX, y: e.clientY };
      timer.current = window.setTimeout(() => {
        timer.current = null;
        fired.current = true;
        markFired(id);
        callbacks.current.onLongPress();
      }, LONG_PRESS_MS);
    },
    onPointerMove: (e: PointerEvent) => {
      const from = origin.current;
      if (e.pointerId === pointer.current && from && Math.hypot(e.clientX - from.x, e.clientY - from.y) > LONG_PRESS_SLOP) cancel();
    },
    onPointerUp: lift,
    onPointerCancel: lift,
    // Something else took the pointer (a swipe between filters): no press any more.
    onLostPointerCapture: (e: PointerEvent) => {
      if (e.pointerId === pointer.current) cancel();
    },
    onContextMenu: (e: { preventDefault: () => void }) => e.preventDefault(),
    onClickCapture: (e: { preventDefault: () => void; stopPropagation: () => void }) => {
      if (!fired.current) return;
      fired.current = false;
      e.preventDefault();
      e.stopPropagation();
    },
  };
}
