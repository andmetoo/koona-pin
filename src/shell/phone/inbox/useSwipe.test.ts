// @vitest-environment jsdom
import { createElement, type PointerEvent as ReactPointerEvent } from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../../platform/motion", () => ({ reducedMotion: () => true }));
vi.mock("../../../platform/system", () => ({ backEdges: 0 }));
vi.mock("../../../platform/haptics", () => ({ impactLight: vi.fn(async () => {}) }));

import { useSwipe } from "./useSwipe";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("useSwipe", () => {
  let root: Root | null = null;

  afterEach(() => {
    if (root) act(() => root!.unmount());
    root = null;
  });

  it("resets toward and armed state when resetKey changes mid-drag with enabled remaining true", async () => {
    let swipe!: ReturnType<typeof useSwipe>;
    function Probe({ resetKey }: { resetKey: number }) {
      swipe = useSwipe(() => {}, true, resetKey);
      return null;
    }

    const card = document.createElement("div");
    Object.defineProperty(card, "offsetWidth", { value: 300, configurable: true });
    Object.defineProperty(card, "offsetHeight", { value: 400, configurable: true });
    card.setPointerCapture = vi.fn();

    root = createRoot(document.createElement("div"));
    await act(async () => {
      root!.render(createElement(Probe, { resetKey: 1 }));
    });

    await act(async () => {
      swipe.bind.onPointerDown({
        isPrimary: true,
        pointerType: "touch",
        button: 0,
        pointerId: 1,
        clientX: 200,
        clientY: 200,
        currentTarget: card,
      } as unknown as ReactPointerEvent<HTMLElement>);
      swipe.bind.onPointerMove({
        pointerId: 1,
        clientX: 330,
        clientY: 200,
        currentTarget: card,
      } as unknown as ReactPointerEvent<HTMLElement>);
    });

    expect(swipe.toward).toBe("keep");
    expect(swipe.armed).toBe(true);

    // Card changes externally while enabled stays true (e.g., collection chip or live sync).
    await act(async () => {
      root!.render(createElement(Probe, { resetKey: 2 }));
    });

    expect(swipe.toward).toBeNull();
    expect(swipe.armed).toBe(false);
    expect(swipe.dragging).toBe(false);
  });

  it("cancels pending rAF style writes on resetKey change and cancels without deciding on lostpointercapture", async () => {
    let swipe!: ReturnType<typeof useSwipe>;
    const onDecide = vi.fn();
    function Probe({ resetKey }: { resetKey: number }) {
      swipe = useSwipe(onDecide, true, resetKey);
      return null;
    }

    const rafQueue: FrameRequestCallback[] = [];
    const origRaf = window.requestAnimationFrame;
    const origCancel = window.cancelAnimationFrame;
    const cancelSpy = vi.fn();
    window.requestAnimationFrame = (cb) => {
      rafQueue.push(cb);
      return rafQueue.length;
    };
    window.cancelAnimationFrame = cancelSpy;

    try {
      const card = document.createElement("div");
      Object.defineProperty(card, "offsetWidth", { value: 300, configurable: true });
      Object.defineProperty(card, "offsetHeight", { value: 400, configurable: true });
      card.setPointerCapture = vi.fn();

      root = createRoot(document.createElement("div"));
      await act(async () => {
        root!.render(createElement(Probe, { resetKey: 1 }));
      });

      await act(async () => {
        swipe.bind.onPointerDown({
          isPrimary: true,
          pointerType: "touch",
          button: 0,
          pointerId: 1,
          clientX: 200,
          clientY: 200,
          currentTarget: card,
        } as unknown as ReactPointerEvent<HTMLElement>);
        swipe.bind.onPointerMove({
          pointerId: 1,
          clientX: 330,
          clientY: 200,
          currentTarget: card,
        } as unknown as ReactPointerEvent<HTMLElement>);
      });

      // Reset before rAF executes: cancels frame and ignores any late rAF callback.
      await act(async () => {
        root!.render(createElement(Probe, { resetKey: 2 }));
      });
      expect(cancelSpy).toHaveBeenCalled();
      rafQueue.forEach((cb) => cb(16));
      expect(card.style.translate).toBe("");

      // Drag past decision threshold then lose pointer capture on the card itself -> snaps back without deciding.
      await act(async () => {
        swipe.bind.onPointerDown({
          isPrimary: true,
          pointerType: "touch",
          button: 0,
          pointerId: 2,
          clientX: 200,
          clientY: 200,
          currentTarget: card,
        } as unknown as ReactPointerEvent<HTMLElement>);
        swipe.bind.onPointerMove({
          pointerId: 2,
          clientX: 350,
          clientY: 200,
          currentTarget: card,
        } as unknown as ReactPointerEvent<HTMLElement>);
      });
      expect(swipe.armed).toBe(true);
      await act(async () => {
        swipe.bind.onLostPointerCapture({
          pointerId: 2,
          target: card,
          currentTarget: card,
        } as unknown as ReactPointerEvent<HTMLElement>);
      });
      expect(onDecide).not.toHaveBeenCalled();
      expect(swipe.toward).toBeNull();
      expect(card.style.translate).toBe("");
    } finally {
      window.requestAnimationFrame = origRaf;
      window.cancelAnimationFrame = origCancel;
    }
  });
});
