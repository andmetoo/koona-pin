// @vitest-environment jsdom
import { createElement } from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));

import { Sheet, SheetHandleContext } from "./Sheet";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("Sheet exit transitionend filtering", () => {
  let host: HTMLDivElement | null = null;
  let root: Root | null = null;

  afterEach(() => {
    if (root) act(() => root!.unmount());
    root = null;
    host?.remove();
    host = null;
  });

  it("ignores ::after pseudo-element transitions and fires exited() only on the sheet's own transitionend", async () => {
    host = document.createElement("div");
    document.body.appendChild(host);
    const exited = vi.fn();

    const renderSheet = (leaving: boolean) =>
      createElement(
        SheetHandleContext.Provider,
        { value: { leaving, isTop: !leaving, close: vi.fn(), exited } },
        createElement(Sheet, { label: "Edit", className: "test-sheet" }, createElement("div", null, "Body")),
      );

    root = createRoot(host);
    await act(async () => {
      root!.render(renderSheet(false));
    });

    const el = host.querySelector<HTMLElement>("[data-sheet]")!;
    expect(el).toBeTruthy();
    // Simulate both ::after (opacity 240ms) and host (transform 350ms) active animations.
    el.getAnimations = () =>
      [
        { transitionProperty: "opacity", effect: { pseudoElement: "::after" } },
        { transitionProperty: "transform", effect: { pseudoElement: null } },
      ] as unknown as Animation[];

    await act(async () => {
      root!.render(renderSheet(true));
    });
    expect(exited).not.toHaveBeenCalled();

    // Firing ::after opacity transitionend must NOT prematurely unmount the sheet.
    const pseudoEnd = Object.assign(new Event("transitionend", { bubbles: true }), {
      propertyName: "opacity",
      pseudoElement: "::after",
    });
    await act(async () => {
      el.dispatchEvent(pseudoEnd);
    });
    expect(exited).not.toHaveBeenCalled();

    // Firing the sheet element's own transform transitionend completes exit once.
    const ownEnd = Object.assign(new Event("transitionend", { bubbles: true }), {
      propertyName: "transform",
      pseudoElement: "",
    });
    await act(async () => {
      el.dispatchEvent(ownEnd);
    });
    expect(exited).toHaveBeenCalledTimes(1);
  });

  it("exits via microtask without exit transition, snaps back on lostpointercapture, and closes on drag past threshold", async () => {
    host = document.createElement("div");
    document.body.appendChild(host);
    const exited = vi.fn();
    const close = vi.fn();
    const raf = vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      cb(16);
      return 1;
    });
    const caf = vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});

    try {
      const renderSheet = (leaving: boolean) =>
        createElement(
          SheetHandleContext.Provider,
          { value: { leaving, isTop: !leaving, close, exited } },
          createElement(Sheet, { label: "Edit", title: "Title", className: "test-sheet" }, createElement("div", null, "Body")),
        );

      root = createRoot(host);
      await act(async () => {
        root!.render(renderSheet(false));
      });

      const el = host.querySelector<HTMLElement>("[data-sheet]")!;
      const head = host.querySelector<HTMLElement>(".ph-sheet-head")!;
      Object.defineProperty(el, "offsetHeight", { value: 400, configurable: true });
      head.setPointerCapture = vi.fn();

      const ptr = (type: string, props: Record<string, unknown>, bubbles = true) => {
        const event = new Event(type, { bubbles });
        for (const [key, value] of Object.entries(props)) Object.defineProperty(event, key, { value, configurable: true });
        return event;
      };

      // Short drag canceled via lostpointercapture snaps back without calling close().
      await act(async () => {
        head.dispatchEvent(ptr("pointerdown", { isPrimary: true, button: 0, pointerId: 1, clientY: 100, timeStamp: 10 }));
        head.dispatchEvent(ptr("pointermove", { pointerId: 1, clientY: 140, timeStamp: 30 }));
      });
      expect(el.style.transform).toContain("40px");
      await act(async () => {
        head.dispatchEvent(ptr("lostpointercapture", { pointerId: 1, timeStamp: 50 }));
      });
      expect(close).not.toHaveBeenCalled();
      expect(el.style.transform).toBe("");

      // Drag past dismiss threshold invokes close().
      await act(async () => {
        head.dispatchEvent(ptr("pointerdown", { isPrimary: true, button: 0, pointerId: 2, clientY: 100, timeStamp: 100 }));
        head.dispatchEvent(ptr("pointermove", { pointerId: 2, clientY: 260, timeStamp: 200 }));
        head.dispatchEvent(ptr("pointerup", { pointerId: 2, clientY: 260, timeStamp: 210 }));
      });
      expect(close).toHaveBeenCalledTimes(1);

      // Leaving with no active exit transition completes on microtask.
      el.getAnimations = () => [];
      await act(async () => {
        root!.render(renderSheet(true));
        await Promise.resolve();
      });
      expect(exited).toHaveBeenCalledTimes(1);
    } finally {
      raf.mockRestore();
      caf.mockRestore();
    }
  });
});
