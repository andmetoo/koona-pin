// @vitest-environment jsdom
import { createElement } from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../../platform/back", () => ({ openPlace: () => 1 }));
vi.mock("../../../platform/haptics", () => ({ selection: vi.fn(async () => {}) }));

import { useSheetState } from "./useSheets";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("useSheetState stacked focus restoration", () => {
  let host: HTMLDivElement | null = null;
  let root: Root | null = null;

  afterEach(() => {
    if (root) act(() => root!.unmount());
    root = null;
    host?.remove();
    host = null;
  });

  it("restores opener focus when the returning sheet's container took fallback focus, without overriding user-moved focus", async () => {
    host = document.createElement("div");
    document.body.appendChild(host);

    const parentSheet = document.createElement("section");
    parentSheet.setAttribute("data-sheet", "");
    parentSheet.tabIndex = -1;
    const openerBtn = document.createElement("button");
    openerBtn.textContent = "Pick";
    const otherBtn = document.createElement("button");
    otherBtn.textContent = "Other";
    parentSheet.append(openerBtn, otherBtn);
    host.appendChild(parentSheet);

    let sheetState!: ReturnType<typeof useSheetState>;
    function Probe() {
      sheetState = useSheetState();
      return null;
    }

    root = createRoot(document.createElement("div"));
    await act(async () => {
      root!.render(createElement(Probe));
    });

    let firstId = 0;
    await act(async () => {
      firstId = sheetState.sheets.open({ kind: "newLink", props: {} });
    });
    parentSheet.setAttribute("data-sheet-id", String(firstId));

    openerBtn.focus();
    expect(document.activeElement).toBe(openerBtn);

    let secondId = 0;
    await act(async () => {
      secondId = sheetState.sheets.open({ kind: "signIn", props: {} });
    });
    await act(async () => {
      sheetState.sheets.close(secondId);
    });

    // Simulate Sheet.tsx's isTop focus effect moving focus onto parentSheet while secondId exits.
    parentSheet.focus();
    expect(document.activeElement).toBe(parentSheet);

    await act(async () => {
      sheetState.exited(secondId);
    });
    expect(document.activeElement).toBe(openerBtn);

    // If the user explicitly focuses another control before exit completes, keep that focus.
    openerBtn.focus();
    let thirdId = 0;
    await act(async () => {
      thirdId = sheetState.sheets.open({ kind: "signIn", props: {} });
      sheetState.sheets.close(thirdId);
    });
    otherBtn.focus();
    await act(async () => {
      sheetState.exited(thirdId);
    });
    expect(document.activeElement).toBe(otherBtn);
  });

  it("enforces SINGLETONS deduplication/replacement and close() exit timers", async () => {
    vi.useFakeTimers();
    try {
      host = document.createElement("div");
      document.body.appendChild(host);
      const triggerA = document.createElement("button");
      const triggerB = document.createElement("button");
      host.append(triggerA, triggerB);

      let sheetState!: ReturnType<typeof useSheetState>;
      function Probe() {
        sheetState = useSheetState();
        return null;
      }

      root = createRoot(document.createElement("div"));
      await act(async () => {
        root!.render(createElement(Probe));
      });

      triggerA.focus();
      let topId = 0;
      await act(async () => {
        topId = sheetState.sheets.open({ kind: "bookmarkMenu", props: { bookmarkId: 10 } });
      });

      // Top singleton with matching props returns existing id without spawning a duplicate.
      let sameId = 0;
      await act(async () => {
        sameId = sheetState.sheets.open({ kind: "bookmarkMenu", props: { bookmarkId: 10 } });
      });
      expect(sameId).toBe(topId);
      expect(sheetState.entries).toHaveLength(1);

      // Top singleton with different props replaces immediately and preserves original opener.
      triggerB.focus();
      let swappedId = 0;
      await act(async () => {
        swappedId = sheetState.sheets.open({ kind: "bookmarkMenu", props: { bookmarkId: 20 } });
      });
      expect(swappedId).not.toBe(topId);
      expect(sheetState.entries).toHaveLength(1);
      expect(sheetState.entries[0]?.opener).toBe(triggerA);

      // Non-top singleton retires the lower entry cleanly while opening a fresh top entry.
      await act(async () => {
        sheetState.sheets.open({ kind: "newLink", props: {} });
      });
      let promotedId = 0;
      await act(async () => {
        promotedId = sheetState.sheets.open({ kind: "bookmarkMenu", props: { bookmarkId: 30 } });
      });
      expect(sheetState.entries.find((e) => e.id === swappedId)?.leaving).toBe(true);
      expect(sheetState.entries.at(-1)?.id).toBe(promotedId);
      expect(sheetState.entries.at(-1)?.opener).toBe(triggerB);

      // close() returns true only when an open target exists; EXIT_MS clears leaving entries.
      let closed = false;
      await act(async () => {
        closed = sheetState.sheets.close(promotedId);
        expect(sheetState.sheets.close(99999)).toBe(false);
      });
      expect(closed).toBe(true);
      await act(async () => {
        vi.advanceTimersByTime(600);
      });
      expect(sheetState.entries.some((e) => e.id === promotedId || e.id === swappedId)).toBe(false);

      // Synchronous cross-sheet handoff (close A then immediately open B while focus is still in A) inherits triggerA.
      triggerA.focus();
      let menuId = 0;
      await act(async () => {
        menuId = sheetState.sheets.open({ kind: "bookmarkMenu", props: { bookmarkId: 40 } });
      });
      const menuHost = document.createElement("div");
      menuHost.setAttribute("data-sheet-id", String(menuId));
      const menuBtn = document.createElement("button");
      menuHost.appendChild(menuBtn);
      document.body.appendChild(menuHost);
      menuBtn.focus();

      let pickerId = 0;
      await act(async () => {
        sheetState.sheets.close(menuId);
        pickerId = sheetState.sheets.open({ kind: "collectionPicker", props: { bookmarkIds: [40], title: "Item", selected: null, onPick: vi.fn() } });
      });
      expect(sheetState.entries.find((e) => e.id === pickerId)?.opener).toBe(triggerA);
      // Old leaving menu exiting behind the new picker must NOT hijack focus back to triggerA yet.
      await act(async () => {
        vi.advanceTimersByTime(600);
      });
      expect(document.activeElement).not.toBe(triggerA);
      // Delayed-blur handoff (A blurred to body while closing, then B opens) also inherits triggerA.
      menuHost.remove();
      const pickerHost = document.createElement("div");
      pickerHost.setAttribute("data-sheet-id", String(pickerId));
      const pickerBtn = document.createElement("button");
      pickerHost.appendChild(pickerBtn);
      document.body.appendChild(pickerHost);
      pickerBtn.focus();
      let editId = 0;
      await act(async () => {
        sheetState.sheets.close(pickerId);
        pickerBtn.blur();
        document.body.focus();
        editId = sheetState.sheets.open({ kind: "edit", props: {} });
      });
      expect(sheetState.entries.find((e) => e.id === editId)?.opener).toBe(triggerA);
      pickerHost.remove();
      await act(async () => {
        vi.advanceTimersByTime(600);
      });
    } finally {
      vi.useRealTimers();
    }
  });
});
