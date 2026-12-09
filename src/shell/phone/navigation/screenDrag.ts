import type { BackDrag } from "../../../platform/back";

/** Where the screen under starts, as a share of the width to the left (iOS moves it about a third). */
const UNDER = 0.3;
/** How long the screen takes to leave or come back when let go (ms), and its curve. */
const TIME = 320;
const CURVE = "cubic-bezier(0.22, 0.8, 0.24, 1)";

export type ScreenDrag = BackDrag & {
  /** Ends a motion still under way at once (a second Back meanwhile). */
  finish: () => void;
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
export function screenDrag(top: HTMLElement, under: HTMLElement | null, pop: () => void, reduce: boolean): ScreenDrag {
  const width = top.offsetWidth || window.innerWidth;
  let finishing: (() => void) | null = null;
  let timer = 0;

  top.dataset.dragged = "";
  const underHidden = !!under?.hidden;
  if (under) under.hidden = false;
  const place = (x: number, moving: boolean) => {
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
  const onEnd = (e: TransitionEvent) => {
    if (e.target === top && e.propertyName === "translate") finishing?.();
  };
  const settle = (x: number, then: () => void) => {
    finishing = () => {
      window.clearTimeout(timer);
      top.removeEventListener("transitionend", onEnd);
      finishing = null;
      then();
    };
    if (reduce) return finishing();
    void top.offsetWidth;
    place(x, true);
    top.addEventListener("transitionend", onEnd);
    timer = window.setTimeout(() => finishing?.(), TIME + 80);
  };
  place(0, false);

  return {
    move: (x) => {
      if (!finishing) place(Math.min(width, Math.max(0, x)), false);
    },
    end: (back) => {
      if (back) {
        // The leaving screen keeps where it went (off the screen) until the stack lets it go.
        settle(width, () => clear(under));
        pop();
        return;
      }
      settle(0, () => {
        clear(top);
        if (under) under.hidden = underHidden;
        clear(under);
      });
    },
    finish: () => finishing?.(),
  };
}
