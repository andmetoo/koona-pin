import { PointerEvent as ReactPointerEvent, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { composing } from "../../services/ime";
import { preference, savePreference, storedValue } from "../../services/preferences";

export const SIDEBAR_DEFAULT = 240;
export const SIDEBAR_MIN = 228;
export const SIDEBAR_MAX = 340;

const clampWidth = (value: number) => Math.max(SIDEBAR_MIN, Math.min(SIDEBAR_MAX, Math.round(value)));

function initialWidth(): number {
  const parsed = Number(storedValue("sidebarWidth"));
  return Number.isFinite(parsed) && parsed > 0 ? clampWidth(parsed) : SIDEBAR_DEFAULT;
}

/**
 * Persisted width and collapse state for the desktop sidebar (`228..340 px`, default `240 px`).
 * Mirrors the active width into `--sidebar-w` so `ReadingMode` queue width tracks it seamlessly.
 */
export function useSidebarLayout(narrow: boolean, blocked: boolean) {
  const [width, setWidth] = useState<number>(initialWidth);
  const [collapsed, setCollapsed] = useState<boolean>(() => preference("sidebarCollapsed", ["true", "false"], "false") === "true");
  const [resizing, setResizing] = useState(false);
  const widthRef = useRef(width);
  widthRef.current = width;
  const activeFinishRef = useRef<(() => void) | null>(null);

  useLayoutEffect(() => {
    const root = document.documentElement;
    root.style.setProperty("--sidebar-w", `${width}px`);
    return () => {
      root.style.removeProperty("--sidebar-w");
    };
  }, [width]);

  const toggleCollapsed = useCallback(() => {
    setCollapsed((prev) => {
      const next = !prev;
      savePreference("sidebarCollapsed", next ? "true" : "false");
      return next;
    });
  }, []);

  const resetWidth = useCallback(() => {
    widthRef.current = SIDEBAR_DEFAULT;
    setWidth(SIDEBAR_DEFAULT);
    savePreference("sidebarWidth", String(SIDEBAR_DEFAULT));
  }, []);

  const stepWidth = useCallback((delta: number) => {
    const next = clampWidth(widthRef.current + delta);
    widthRef.current = next;
    setWidth(next);
    savePreference("sidebarWidth", String(next));
  }, []);

  const startResize = useCallback(
    (e: ReactPointerEvent) => {
      if (e.button !== 0 || narrow) return;
      e.preventDefault();
      activeFinishRef.current?.();
      const startX = e.clientX;
      const startWidth = widthRef.current;
      setResizing(true);
      const prevSelect = document.body.style.userSelect;
      const prevCursor = document.documentElement.style.cursor;
      document.body.style.userSelect = "none";
      document.documentElement.style.cursor = "col-resize";

      let finished = false;
      const finish = () => {
        if (finished) return;
        finished = true;
        activeFinishRef.current = null;
        setResizing(false);
        document.body.style.userSelect = prevSelect;
        document.documentElement.style.cursor = prevCursor;
        savePreference("sidebarWidth", String(widthRef.current));
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", finish);
        window.removeEventListener("pointercancel", finish);
        window.removeEventListener("blur", finish);
      };
      const move = (ev: PointerEvent) => {
        if ((ev.buttons & 1) !== 1) {
          finish();
          return;
        }
        const next = clampWidth(startWidth + (ev.clientX - startX));
        widthRef.current = next;
        setWidth(next);
      };
      activeFinishRef.current = finish;
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", finish);
      window.addEventListener("pointercancel", finish);
      window.addEventListener("blur", finish);
    },
    [narrow],
  );

  useEffect(() => {
    if (narrow) activeFinishRef.current?.();
  }, [narrow]);

  useEffect(() => () => activeFinishRef.current?.(), []);

  useEffect(() => {
    if (narrow) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.repeat || blocked || composing(e)) return;
      if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey) return;
      if (e.code !== "Backslash" && e.key !== "\\") return;
      if (document.querySelector("dialog[open], [data-menu]")) return;
      e.preventDefault();
      toggleCollapsed();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [narrow, blocked, toggleCollapsed]);

  return {
    width,
    collapsed: !narrow && collapsed,
    resizing,
    toggleCollapsed,
    startResize,
    resetWidth,
    stepWidth,
  };
}
