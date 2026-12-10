import { useCallback, useRef, useState } from "react";

/**
 * The height of an element as it changes: a callback ref for it, its border-box height
 * (`fallback` until it is measured), and an imperative `measure()` helper for synchronous
 * updates before paint. A bar laid over a scroller (2026-10-16) gives the scroller room by it.
 */
export function useHeight<T extends HTMLElement>(fallback: number, enabled = true) {
  const [height, setHeight] = useState(fallback);
  const elementRef = useRef<T | null>(null);
  const observer = useRef<ResizeObserver | null>(null);
  const measure = useCallback(() => {
    if (!enabled || !elementRef.current) return;
    setHeight(elementRef.current.offsetHeight);
  }, [enabled]);
  const ref = useCallback(
    (element: T | null) => {
      observer.current?.disconnect();
      observer.current = null;
      elementRef.current = element;
      if (!enabled || !element) return;
      setHeight(element.offsetHeight);
      if (typeof ResizeObserver === "undefined") return;
      observer.current = new ResizeObserver(() => setHeight(element.offsetHeight));
      observer.current.observe(element);
    },
    [enabled],
  );
  return [ref, height, measure] as const;
}
