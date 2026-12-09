import type { BackDrag } from "../../../platform/back";

/** Where the screen under starts, as a share of the width to the left (iOS moves it about a third). */
const UNDER = 0.3;
/** How long the screen takes to leave or come back when let go (ms), and its curve. */
const TIME = 320;
const CURVE = "cubic-bezier(0.22, 0.8, 0.24, 1)";

export type ScreenDrag = BackDrag & {
  /** Ends a motion still under way at once (a second Back meanwhile). */
  finish: () => void;
  /** Cancels an in-flight drag before it commits without reverting an already committed pop. */
  abort: () => void;
};

/**
 * Back as a motion (docs/mobile-design.md, Navigation): the top screen follows the finger to the
 * right while the one under it comes in from a third to the left, as UINavigationController does.
 * The one under loses `hidden` meanwhile (Tailwind's preflight keeps a hidden element out of the
 * layout with an `!important` no style can undo) and keeps `inert`; it is hidden again if the top
 * one comes back. `end(true)` `pop`s at once, so the screen under is the stack's top and takes
 * touches right away, while the top one finishes leaving (the stack keeps it drawn meanwhile,
 * ScreenStack's `leaving`); `end(false)` brings it back. Written as `translate`, not `transform`: a screen just pushed is still in its `ph-push`
 * animation, which would outrank an inline transform. Reduced motion: the finger is still followed;
 * letting go is immediate.
 */
export function screenDrag(
  top: HTMLElement,
  under: HTMLElement | null,
  pop: () => void,
  reduce: boolean,
  onSettled?: () => void,
): ScreenDrag {
  const width = top.offsetWidth || window.innerWidth;
  let finishing: (() => void) | null = null;
  let timer = 0;
  let frame = 0;
  let pendingX: number | null = null;
  let popped = false;
  let ended = false;
  let settled = false;
  const popOnce = () => {
    if (popped) return;
    popped = true;
    pop();
  };

  // Stop any mid-flight entrance transform animation so CSS `transform` never compounds with `translate`.
  const running =
    top.getAnimations?.().filter((a) => (a.effect as KeyframeEffect | null)?.getKeyframes?.().some((k) => "transform" in k)) ?? [];
  const startX =
    running.length && typeof DOMMatrixReadOnly === "function"
      ? Math.max(0, new DOMMatrixReadOnly(getComputedStyle(top).transform).m41)
      : 0;
  for (const a of running) a.cancel();

  let currentX = startX;
  top.dataset.dragged = "";
  const underHidden = !!under?.hidden;
  const underInert = !!under?.inert;
  if (under) under.hidden = false;
  const place = (x: number, moving: boolean) => {
    currentX = x;
    // Marked again each time: a stack letting go of a leaving screen meanwhile clears the mark.
    top.dataset.dragged = "";
    const transition = moving ? `translate ${TIME}ms ${CURVE}` : "none";
    top.style.transition = transition;
    top.style.translate = `${x}px 0`;
    if (under) {
      under.style.transition = transition;
      under.style.translate = `${(x / width - 1) * UNDER * width}px 0`;
    }
  };
  const clear = (el: HTMLElement | null) => {
    if (!el) return;
    delete el.dataset.dragged;
    el.style.transition = "";
    el.style.translate = "";
  };
  const cancelFrame = () => {
    if (frame) {
      window.cancelAnimationFrame(frame);
      frame = 0;
    }
    pendingX = null;
  };
  const flush = () => {
    const nextX = pendingX;
    cancelFrame();
    if (nextX !== null && !finishing) place(nextX, false);
  };
  const onEnd = (e: TransitionEvent) => {
    if (e.target === top && e.propertyName === "translate") finishing?.();
  };
  const settle = (x: number, then: () => void) => {
    cancelFrame();
    window.clearTimeout(timer);
    timer = 0;
    top.removeEventListener("transitionend", onEnd);
    finishing = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      timer = 0;
      top.removeEventListener("transitionend", onEnd);
      finishing = null;
      then();
      onSettled?.();
    };
    if (reduce || Math.abs(x - currentX) < 0.5) {
      if (Math.abs(x - currentX) >= 0.1) place(x, false);
      return finishing();
    }
    void top.offsetWidth;
    place(x, true);
    top.addEventListener("transitionend", onEnd);
    timer = window.setTimeout(() => finishing?.(), TIME + 80);
  };
  place(startX, false);

  const end = (back: boolean) => {
    if (ended) return;
    ended = true;
    flush();
    if (back) {
      // The leaving screen keeps where it went (off the screen) until the stack lets it go.
      settle(width, () => clear(under));
      popOnce();
      return;
    }
    settle(0, () => {
      clear(top);
      if (under && (!underInert || under.inert)) under.hidden = underHidden;
      clear(under);
    });
  };
  const finish = () => {
    cancelFrame();
    finishing?.();
  };

  return {
    move: (x) => {
      if (ended || finishing) return;
      pendingX = Math.min(width, Math.max(0, x));
      if (!frame) {
        frame = window.requestAnimationFrame(() => {
          frame = 0;
          if (pendingX !== null && !ended && !finishing) {
            place(pendingX, false);
            pendingX = null;
          }
        });
      }
    },
    end,
    finish,
    abort: () => {
      cancelFrame();
      window.clearTimeout(timer);
      timer = 0;
      top.removeEventListener("transitionend", onEnd);
      if (!ended) {
        ended = true;
        finishing = null;
        if (!settled) {
          settled = true;
          clear(top);
          if (under && (!underInert || under.inert)) under.hidden = underHidden;
          clear(under);
          onSettled?.();
        }
        return;
      }
      finishing?.();
    },
  };
}
