// @vitest-environment jsdom
import { act, createElement, RefObject } from "react";
import { createRoot, Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Bookmark } from "../types";

const fake = vi.hoisted(() => ({ setReadingProgress: vi.fn(async () => ({})) }));
vi.mock("../services/api", () => ({ api: fake }));

import { type ReadingProgressControl, useReadingProgress } from "./useReadingProgress";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** A scroller jsdom can measure: 1,000 px of article in a 200 px window, scrolled to `top`. */
function scroller(top: number) {
  const element = document.createElement("div");
  let height = 1000;
  element.appendChild(article(() => height));
  Object.defineProperty(element, "clientHeight", { get: () => 200 });
  Object.defineProperty(element, "scrollHeight", { get: () => height });
  Object.defineProperty(element, "scrollTop", { value: top, writable: true });
  return { element, grow: (to: number) => (height = to) };
}
/** An article whose height jsdom can tell (it lays nothing out). */
function article(height: () => number = () => 1000) {
  const element = document.createElement("article");
  Object.defineProperty(element, "offsetHeight", { get: height });
  return element;
}

const bookmark = (reading_progress: number) => ({ id: 1, reading_progress, reading_at: "2026-11-19" }) as unknown as Bookmark;

let root: Root;
let progress = 0;
function Probe({
  b,
  scroller,
  ready,
  options,
}: {
  b: Bookmark;
  scroller: RefObject<HTMLElement | null>;
  ready: boolean;
  options?: Parameters<typeof useReadingProgress>[3];
}) {
  progress = useReadingProgress(b, scroller, ready, options);
  return null;
}
// One ref per scroller, as a reader keeps it, and one bookmark object until it changes.
const refs = new WeakMap<HTMLElement, RefObject<HTMLElement | null>>();
const render = (b: Bookmark, el: HTMLElement, ready: boolean, options?: Parameters<typeof useReadingProgress>[3]) => {
  if (!refs.has(el)) refs.set(el, { current: el });
  return act(() => root.render(createElement(Probe, { b, scroller: refs.get(el)!, ready, options })));
};

beforeEach(() => {
  fake.setReadingProgress.mockClear();
  root = createRoot(document.createElement("div"));
});
afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
});

/** A ResizeObserver that reports every watched element when the test says so, and records them. */
function stubResizeObserver() {
  const watched = new Set<Element>();
  let report: (entries: { target: Element }[]) => void = () => {};
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: (entries: { target: Element }[]) => void) {
        report = callback;
      }
      observe(element: Element) {
        watched.add(element);
      }
      disconnect() {
        watched.clear();
      }
    },
  );
  return { watched, report: () => act(() => report([...watched].map((target) => ({ target })))) };
}

describe("useReadingProgress, once ready", () => {
  it("counts a scroll to the end made before it was ready", () => {
    const { element } = scroller(800);
    render(bookmark(0), element, false);
    expect(progress).toBe(0);
    render(bookmark(0), element, true);
    expect(progress).toBe(1);
    expect(fake.setReadingProgress).toHaveBeenCalledWith(1, 1);
  });

  it("counts that scroll even when the ResizeObserver never reports (a hidden article)", () => {
    stubResizeObserver();
    const { element } = scroller(800);
    render(bookmark(0), element, true);
    expect(progress).toBe(1);
  });

  it.each([799.2, 800])("does not finish an article restored just short of its end (scrollTop %d)", (top) => {
    // 0.999 of 800 px of room is 799.2, which a browser may round up to 800: the end's rounding
    // would make either 1.
    const { element } = scroller(top);
    render(bookmark(0.999), element, true);
    expect(progress).toBe(0.999);
    expect(fake.setReadingProgress).not.toHaveBeenCalled();
  });

  it("keeps a finished article finished when it opens at its top", () => {
    const { element } = scroller(0);
    render(bookmark(1), element, true);
    expect(progress).toBe(1);
  });

  it("counts only forward when the article changes size without a scroll", () => {
    const resize = stubResizeObserver();
    const { element, grow } = scroller(400);
    const save = fake.setReadingProgress;
    render(bookmark(0), element, true); // counted on ready
    expect(progress).toBe(0.5);
    expect(save).toHaveBeenCalledTimes(1);
    resize.report(); // the report an observer gives as it starts watching: no change, skipped
    expect(save).toHaveBeenCalledTimes(1);
    grow(2000); // grows: 400 of 1,800, less than read; nothing changes
    resize.report();
    expect(progress).toBe(0.5);
    grow(600); // shrinks to its end under a scroll that stays put
    resize.report();
    expect(progress).toBe(1);
  });

  it("watches the article that replaces the one it was watching", async () => {
    const resize = stubResizeObserver();
    const { element } = scroller(0);
    render(bookmark(0), element, true);
    const first = element.firstElementChild!;
    expect([...resize.watched]).toEqual([first]);
    const next = article();
    element.replaceChild(next, first); // the queue's next article
    await act(async () => {}); // MutationObserver reports in a microtask
    expect([...resize.watched]).toEqual([next]);
  });

  it("counts a hidden article that appears, though the observer reports it only then", () => {
    const resize = stubResizeObserver();
    let shown = 0;
    const element = document.createElement("div");
    element.appendChild(article(() => shown));
    Object.defineProperty(element, "clientHeight", { get: () => 200 });
    Object.defineProperty(element, "scrollHeight", { get: () => Math.max(shown, 200) });
    Object.defineProperty(element, "scrollTop", { value: 300, writable: true });
    render(bookmark(0), element, true); // nothing to scroll yet
    shown = 500; // appears, already scrolled to its end
    resize.report();
    expect(progress).toBe(1);
  });

  it("after a reset from outside, counts nothing a resize brings until past where it was left", () => {
    const resize = stubResizeObserver();
    const { element, grow } = scroller(800);
    render(bookmark(1), element, true);
    render({ ...bookmark(0), reading_at: "2026-11-19" } as Bookmark, element, true); // marked unread at its end
    fake.setReadingProgress.mockClear();
    grow(900); // an image loads: 800 of 700 px of room, still the end it was left at
    resize.report();
    expect(fake.setReadingProgress).not.toHaveBeenCalled();
  });

  it("resets floor/reached immediately when an outside Undo reduces bookmark.reading_progress", () => {
    const { element } = scroller(200);
    render(bookmark(0.8), element, true);
    expect(progress).toBe(0.8);
    render(bookmark(0.2), element, true);
    expect(progress).toBe(0.2);
  });

  it("flushes pending progress on active true -> false, unless markFinished locked 1.0", async () => {
    const { element } = scroller(400);
    const controlRef: { current: ReadingProgressControl | null } = { current: null };
    await render(bookmark(0), element, true, { active: true, controlRef });
    expect(fake.setReadingProgress).toHaveBeenCalledWith(1, 0.5);
    fake.setReadingProgress.mockClear();

    // Moving forward and hiding before SAVE_EVERY (2000ms) flushes immediately on hide.
    element.scrollTop = 600;
    await act(async () => {
      element.dispatchEvent(new Event("scroll"));
      await new Promise((r) => setTimeout(r, 30));
    });
    await render(bookmark(0), element, true, { active: false, controlRef });
    expect(fake.setReadingProgress).toHaveBeenCalledWith(1, 0.75);
    fake.setReadingProgress.mockClear();

    // Mark finished locks 1.0 so hiding afterwards does not overwrite it.
    await render(bookmark(0.75), element, true, { active: true, controlRef });
    fake.setReadingProgress.mockClear();
    await act(() => {
      controlRef.current?.markFinished();
    });
    expect(progress).toBe(1);
    await render(bookmark(0.75), element, true, { active: false, controlRef });
    expect(fake.setReadingProgress).not.toHaveBeenCalled();
  });

  it("resets floor, cancels pending save, and scrolls to top when an unread article at 0 saved is moved to Reading", async () => {
    const { element } = scroller(0);
    element.scrollTo = vi.fn() as unknown as typeof element.scrollTo;
    await render({ ...bookmark(0), reading_at: null } as Bookmark, element, true);
    // Scroll slightly (< SAVE_STEP so s.saved remains 0 while s.reached > 0), then move to Reading.
    element.scrollTop = 4;
    await act(async () => {
      element.dispatchEvent(new Event("scroll"));
    });
    expect(progress).toBeGreaterThan(0);
    expect(fake.setReadingProgress).not.toHaveBeenCalled();
    await render({ ...bookmark(0), reading_progress: 0, reading_at: "2026-12-08" } as Bookmark, element, true);
    expect(progress).toBe(0);
    expect(element.scrollTo).toHaveBeenCalledWith({ top: 0 });
  });

  it("updates progress on external decreases without jumping the pie upward on Undo restoring higher progress", async () => {
    const { element } = scroller(0);
    await render(bookmark(0.6), element, true);
    expect(progress).toBe(0.6);

    await render(bookmark(0.25), element, true);
    expect(progress).toBe(0.25);

    // An Undo that restores 0.9 on the server while the reader sits at 0.25 keeps the pie at 0.25.
    await render(bookmark(0.9), element, true);
    expect(progress).toBe(0.25);
  });

  it("preserves unsaved progress and throttled save when removed from Reading at s.saved === 0 && s.reached > 0", async () => {
    vi.useFakeTimers();
    try {
      const { element } = scroller(0);
      // Start at 0.125 read in Reading so external reset to 0 changes bookmark.reading_progress.
      await render({ ...bookmark(0.125), reading_at: "2026-12-08" } as Bookmark, element, true);
      expect(progress).toBe(0.125);

      // External reset to 0 puts s.saved=0 in Reading.
      await render({ ...bookmark(0), reading_at: "2026-12-08" } as Bookmark, element, true);
      expect(progress).toBe(0);
      fake.setReadingProgress.mockClear();

      // Scroll once past threshold (queues save after initial 0 -> saves at 0.5 or enter throttle window).
      element.scrollTop = 200;
      await act(async () => {
        element.dispatchEvent(new Event("scroll"));
      });
      await render({ ...bookmark(0.25), reading_at: "2026-12-08" } as Bookmark, element, true);
      await render({ ...bookmark(0), reading_at: "2026-12-08" } as Bookmark, element, true);
      expect(progress).toBe(0);
      fake.setReadingProgress.mockClear();

      // Now inside the 2000ms SAVE_EVERY window, scroll to 50% (s.saved remains 0, s.reached is 0.5, s.timer pending).
      element.scrollTop = 400;
      await act(async () => {
        element.dispatchEvent(new Event("scroll"));
      });
      expect(progress).toBe(0.5);
      expect(fake.setReadingProgress).not.toHaveBeenCalled();

      // Remove from Reading (`reading_at -> null`): progress must stay 0.5 and pending save must flush.
      await render({ ...bookmark(0), reading_at: null } as Bookmark, element, true);
      expect(progress).toBe(0.5);

      await act(async () => {
        vi.advanceTimersByTime(2100);
      });
      expect(fake.setReadingProgress).toHaveBeenCalledWith(1, 0.5);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps unsaved forward scroll and pending timer on external forward update, and re-arms save on restore()", async () => {
    vi.useFakeTimers();
    try {
      const { element } = scroller(200); // 0.25
      const controlRef: { current: ReadingProgressControl | null } = { current: null };
      await render(bookmark(0), element, true, { active: true, controlRef });
      expect(fake.setReadingProgress).toHaveBeenCalledWith(1, 0.25);
      fake.setReadingProgress.mockClear();

      // Scroll forward to 0.75 inside SAVE_EVERY window -> timer armed for 0.75.
      element.scrollTop = 600;
      await act(async () => {
        element.dispatchEvent(new Event("scroll"));
      });
      expect(progress).toBe(0.75);
      expect(fake.setReadingProgress).not.toHaveBeenCalled();

      // External forward update (0.5, between saved=0.25 and reached=0.75) arrives: must not regress or drop pending save.
      await render(bookmark(0.5), element, true, { active: true, controlRef });
      expect(progress).toBe(0.75);

      await act(async () => {
        vi.advanceTimersByTime(2100);
      });
      expect(fake.setReadingProgress).toHaveBeenCalledWith(1, 0.75);
      fake.setReadingProgress.mockClear();

      // New throttle window: scroll to 1.0? Start fresh throttle at 0.25 -> 0.5 -> markFinished -> restore.
      const { element: el2 } = scroller(200);
      await render({ id: 2, reading_progress: 0, reading_at: "2026-12-08" } as unknown as Bookmark, el2, true, { active: true, controlRef });
      fake.setReadingProgress.mockClear();
      el2.scrollTop = 400; // 0.5
      await act(async () => {
        el2.dispatchEvent(new Event("scroll"));
      });
      expect(progress).toBe(0.5);

      let snap!: ReturnType<ReadingProgressControl["markFinished"]>;
      await act(() => {
        snap = controlRef.current!.markFinished();
      });
      expect(progress).toBe(1);

      // Snapshot from another bookmark id must be ignored on bookmark 3.
      await render({ id: 3, reading_progress: 0.1, reading_at: "2026-12-08" } as unknown as Bookmark, el2, true, { active: true, controlRef });
      await act(() => {
        controlRef.current!.restore(snap);
      });
      expect(progress).toBe(0.1);

      // Matching bookmark id restores 0.5 and re-arms the cancelled throttled save.
      await render({ id: 2, reading_progress: 0.25, reading_at: "2026-12-08" } as unknown as Bookmark, el2, true, { active: true, controlRef });
      const snap2 = { id: 2, saved: 0.25, reached: 0.6, floor: 0 };
      await act(() => {
        controlRef.current!.restore(snap2);
      });
      expect(progress).toBe(0.6);
      fake.setReadingProgress.mockClear();
      await act(async () => {
        vi.advanceTimersByTime(2100);
      });
      expect(fake.setReadingProgress).toHaveBeenCalledWith(2, 0.6);
    } finally {
      vi.useRealTimers();
    }
  });
});
