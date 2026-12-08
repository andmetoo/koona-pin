// @vitest-environment jsdom
import { createElement, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ reduce: true }));
vi.mock("../../../platform/motion", () => ({ reducedMotion: () => state.reduce }));
vi.mock("../../../platform/system", () => ({ backEdges: 0 }));

import { useFilterSwipe } from "./useFilterSwipe";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("useFilterSwipe", () => {
  let root: Root | null = null;

  afterEach(() => {
    if (root) act(() => root!.unmount());
    root = null;
    state.reduce = true;
    vi.restoreAllMocks();
  });

  it("clears short-swipe styles synchronously under reducedMotion, cancels onLostPointerCapture, and allows keyboard clicks", async () => {
    let swipe!: ReturnType<typeof useFilterSwipe>;
    const onChange = vi.fn();

    function Probe() {
      swipe = useFilterSwipe({ index: 0, count: 2, onChange, content: "ok", enabled: true });
      return createElement("div", swipe.bind, createElement("div", { ref: swipe.page }));
    }

    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      cb(16);
      return 1;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});

    root = createRoot(document.createElement("div"));
    await act(async () => {
      root!.render(createElement(Probe));
    });

    const pageEl = swipe.page.current!;
    const container = pageEl.parentElement!;
    Object.defineProperty(pageEl, "offsetWidth", { value: 400, configurable: true });
    const setPointerCapture = vi.fn();
    container.setPointerCapture = setPointerCapture;

    // Sideways short swipe under reducedMotion() clears transition/transform cleanly with no SPRING transition.
    await act(async () => {
      swipe.bind.onPointerDown({
        isPrimary: true,
        pointerType: "touch",
        button: 0,
        pointerId: 1,
        clientX: 200,
        clientY: 200,
        timeStamp: 100,
        currentTarget: pageEl.parentElement!,
      } as unknown as ReactPointerEvent<HTMLElement>);
      swipe.bind.onPointerMove({
        pointerId: 1,
        clientX: 230, // past SLOP sideways, well short of commit threshold
        clientY: 200,
        timeStamp: 120,
        currentTarget: pageEl.parentElement!,
      } as unknown as ReactPointerEvent<HTMLElement>);
    });
    expect(pageEl.dataset.swiping).toBe("");
    expect(setPointerCapture).toHaveBeenCalledWith(1);

    await act(async () => {
      swipe.bind.onLostPointerCapture({
        pointerId: 1,
        timeStamp: 150,
        target: pageEl.parentElement!,
        currentTarget: pageEl.parentElement!,
      } as unknown as ReactPointerEvent<HTMLElement>);
    });

    expect(onChange).not.toHaveBeenCalled();
    expect(pageEl.style.transition).toBe("none");
    expect(pageEl.style.transform).toBe("");
    expect(pageEl.dataset.swiping).toBeUndefined();

    // Immediately after swipe, keyboard click (detail === 0) passes through, while pointer click (detail === 1) is swallowed.
    const kbPrevent = vi.fn();
    const kbStop = vi.fn();
    swipe.bind.onClickCapture({
      detail: 0,
      timeStamp: 180,
      preventDefault: kbPrevent,
      stopPropagation: kbStop,
    } as unknown as ReactMouseEvent<HTMLElement>);
    expect(kbPrevent).not.toHaveBeenCalled();
    expect(kbStop).not.toHaveBeenCalled();

    const ptrPrevent = vi.fn();
    const ptrStop = vi.fn();
    swipe.bind.onClickCapture({
      detail: 1,
      timeStamp: 200,
      preventDefault: ptrPrevent,
      stopPropagation: ptrStop,
    } as unknown as ReactMouseEvent<HTMLElement>);
    expect(ptrPrevent).toHaveBeenCalledTimes(1);
    expect(ptrStop).toHaveBeenCalledTimes(1);
  });
});
