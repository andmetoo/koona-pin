// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { screenDrag } from "./screenDrag";

describe("screenDrag", () => {
  it("never re-hides the active under screen or pops a new route after end(true) and abort()", () => {
    const top = document.createElement("div");
    const under = document.createElement("div");
    under.hidden = true;
    const pop = vi.fn();
    const onSettled = vi.fn();

    const drag = screenDrag(top, under, pop, true, onSettled);
    expect(under.hidden).toBe(false);

    drag.end(true);
    expect(pop).toHaveBeenCalledTimes(1);
    expect(onSettled).toHaveBeenCalledTimes(1);
    expect(under.hidden).toBe(false);

    // Calling abort(), move(), or end() after commit must never hide under or re-pop.
    drag.abort();
    drag.move(200);
    drag.end(false);
    drag.end(true);
    expect(under.hidden).toBe(false);
    expect(pop).toHaveBeenCalledTimes(1);
  });

  it("re-hides the under screen and blocks later moves/ends when aborted before commit", () => {
    const top = document.createElement("div");
    const under = document.createElement("div");
    under.hidden = true;
    const pop = vi.fn();

    const drag = screenDrag(top, under, pop, true);
    expect(under.hidden).toBe(false);

    drag.abort();
    expect(under.hidden).toBe(true);
    expect(pop).not.toHaveBeenCalled();

    // Later moves/ends against a stale aborted drag are no-ops.
    drag.end(true);
    expect(pop).not.toHaveBeenCalled();
    expect(under.hidden).toBe(true);
  });

  it("settles synchronously on zero-distance end(false) and handles rAF moves in animated mode (reduce=false)", () => {
    vi.useFakeTimers();
    const rafs: FrameRequestCallback[] = [];
    const origRaf = window.requestAnimationFrame;
    const origCancel = window.cancelAnimationFrame;
    window.requestAnimationFrame = vi.fn((cb) => {
      rafs.push(cb);
      return rafs.length;
    });
    window.cancelAnimationFrame = vi.fn();

    try {
      const top = document.createElement("div");
      const under = document.createElement("div");
      under.hidden = true;
      Object.defineProperty(top, "offsetWidth", { value: 400, configurable: true });
      const pop = vi.fn();
      const onSettled = vi.fn();

      // Zero-distance end(false) settles immediately without blocking pointer events for 400ms.
      const zeroDrag = screenDrag(top, under, pop, false, onSettled);
      zeroDrag.end(false);
      expect(onSettled).toHaveBeenCalledTimes(1);
      expect(under.hidden).toBe(true);
      expect(top.dataset.dragged).toBeUndefined();

      // Moving with rAF queued in animated mode: abort() cancels rAF and cleans up synchronously without timer delay.
      const movingDrag = screenDrag(top, under, pop, false, onSettled);
      movingDrag.move(120);
      expect(rafs).toHaveLength(1);
      expect(window.cancelAnimationFrame).not.toHaveBeenCalled();

      movingDrag.abort();
      expect(window.cancelAnimationFrame).toHaveBeenCalledWith(1);
      expect(onSettled).toHaveBeenCalledTimes(2);
      expect(under.hidden).toBe(true);
      expect(top.style.translate).toBe("");

      // Unfolding to Fold clears `under.inert` while dragging: abort() and snap-back must not re-hide it.
      under.hidden = true;
      under.inert = true;
      const unfoldAbortDrag = screenDrag(top, under, pop, false, onSettled);
      expect(under.hidden).toBe(false);
      under.inert = false;
      under.hidden = false;
      unfoldAbortDrag.abort();
      expect(under.hidden).toBe(false);

      under.hidden = true;
      under.inert = true;
      const unfoldEndDrag = screenDrag(top, under, pop, false, onSettled);
      unfoldEndDrag.move(120);
      rafs.at(-1)!(16);
      expect(top.style.translate).toMatch(/^120px/);
      under.inert = false;
      under.hidden = false;
      unfoldEndDrag.end(false);
      vi.advanceTimersByTime(450);
      expect(under.hidden).toBe(false);
    } finally {
      window.requestAnimationFrame = origRaf;
      window.cancelAnimationFrame = origCancel;
      vi.useRealTimers();
    }
  });

  it("takes over mid-flight ph-push transform animations via DOMMatrixReadOnly and settles animated end(true) via transitionend vs timeout", () => {
    vi.useFakeTimers();
    const origDOMMatrix = (globalThis as { DOMMatrixReadOnly?: unknown }).DOMMatrixReadOnly;
    const origGetComputedStyle = globalThis.getComputedStyle;
    class FakeDOMMatrixReadOnly {
      m41: number;
      constructor(init?: string) {
        this.m41 = init?.includes("96") ? 96 : 0;
      }
    }
    (globalThis as { DOMMatrixReadOnly?: unknown }).DOMMatrixReadOnly = FakeDOMMatrixReadOnly;
    globalThis.getComputedStyle = (() => ({ transform: "matrix(1, 0, 0, 1, 96, 0)" })) as unknown as typeof getComputedStyle;

    try {
      const top = document.createElement("div");
      Object.defineProperty(top, "offsetWidth", { value: 360, configurable: true });
      const cancel = vi.fn();
      top.getAnimations = () =>
        [{ cancel, effect: { getKeyframes: () => [{ transform: "translateX(24%)" }, { transform: "none" }] } }] as unknown as Animation[];
      const under = document.createElement("div");
      under.hidden = true;
      const pop = vi.fn();
      const onSettled = vi.fn();

      const drag = screenDrag(top, under, pop, false, onSettled);
      expect(cancel).toHaveBeenCalledTimes(1);
      expect(top.style.translate).toMatch(/^96px(?:\s+0(?:px)?)?$/);

      // Animated end(true) pops immediately and settles on matching transitionend (not timeout fallback).
      drag.end(true);
      expect(pop).toHaveBeenCalledTimes(1);
      expect(onSettled).not.toHaveBeenCalled();
      expect(under.hidden).toBe(false);

      top.dispatchEvent(Object.assign(new Event("transitionend", { bubbles: true }), { propertyName: "translate" }));
      expect(onSettled).toHaveBeenCalledTimes(1);

      // Timeout fallback settles when transitionend never fires.
      const top2 = document.createElement("div");
      Object.defineProperty(top2, "offsetWidth", { value: 360, configurable: true });
      const settledFallback = vi.fn();
      const drag2 = screenDrag(top2, null, vi.fn(), false, settledFallback);
      drag2.move(100);
      drag2.end(true);
      expect(settledFallback).not.toHaveBeenCalled();
      vi.advanceTimersByTime(450);
      expect(settledFallback).toHaveBeenCalledTimes(1);
    } finally {
      if (origDOMMatrix === undefined) delete (globalThis as { DOMMatrixReadOnly?: unknown }).DOMMatrixReadOnly;
      else (globalThis as { DOMMatrixReadOnly?: unknown }).DOMMatrixReadOnly = origDOMMatrix;
      globalThis.getComputedStyle = origGetComputedStyle;
      vi.useRealTimers();
    }
  });
});
