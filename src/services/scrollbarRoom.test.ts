// @vitest-environment jsdom
import { describe, expect, test, vi } from "vitest";
import { hasNativeOverlayScrollbars, trackScrollbarRoom } from "./scrollbarRoom";

describe("hasNativeOverlayScrollbars", () => {
  test("enables native overlay scrollbars on macOS (Tauri or browser)", () => {
    const macSafari = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)";
    expect(hasNativeOverlayScrollbars(macSafari, true)).toBe(true);
    expect(hasNativeOverlayScrollbars(macSafari, false)).toBe(true);
  });

  test("enables native Fluent overlay scrollbars on Windows inside Tauri WebView2 >= 125", () => {
    const winEdge131 =
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0";
    const winChrome125 =
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36";
    expect(hasNativeOverlayScrollbars(winEdge131, true)).toBe(true);
    expect(hasNativeOverlayScrollbars(winChrome125, true)).toBe(true);
  });

  test("falls back to slim CSS scrollbars on Windows outside Tauri or on WebView2 < 125", () => {
    const winEdge131 =
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0";
    const winEdge124 =
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36 Edg/124.0.0.0";
    expect(hasNativeOverlayScrollbars(winEdge131, false)).toBe(false);
    expect(hasNativeOverlayScrollbars(winEdge124, true)).toBe(false);
  });

  test("uses slim CSS scrollbars on Linux", () => {
    const linuxWebKit = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko)";
    expect(hasNativeOverlayScrollbars(linuxWebKit, true)).toBe(false);
    expect(hasNativeOverlayScrollbars(linuxWebKit, false)).toBe(false);
  });
});

describe("trackScrollbarRoom", () => {
  test("measures the probe scrollbar room at start and updates on window focus", () => {
    let width = 0;
    const origCreate = document.createElement.bind(document);
    const spy = vi.spyOn(document, "createElement").mockImplementation((tag: string) => {
      const el = origCreate(tag);
      if (tag === "div") {
        Object.defineProperty(el, "offsetWidth", { configurable: true, get: () => 100 });
        Object.defineProperty(el, "clientWidth", { configurable: true, get: () => 100 - width });
      }
      return el;
    });
    try {
      const stop = trackScrollbarRoom(window);
      expect(document.documentElement.style.getPropertyValue("--scrollbar-room")).toBe("0px");

      // Simulates turning on "Always show scrollbars" in Windows / macOS settings and returning to the app.
      width = 15;
      window.dispatchEvent(new Event("focus"));
      expect(document.documentElement.style.getPropertyValue("--scrollbar-room")).toBe("15px");

      stop();
      width = 8;
      window.dispatchEvent(new Event("focus"));
      expect(document.documentElement.style.getPropertyValue("--scrollbar-room")).toBe("15px");
    } finally {
      spy.mockRestore();
      document.documentElement.style.removeProperty("--scrollbar-room");
    }
  });
});
