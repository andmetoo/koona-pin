import { useSyncExternalStore } from "react";

let lastMatchMedia: typeof globalThis.matchMedia | undefined;
let cachedQuery: MediaQueryList | null = null;

function query(): MediaQueryList | null {
  if (typeof matchMedia !== "function") {
    lastMatchMedia = undefined;
    cachedQuery = null;
    return null;
  }
  if (matchMedia !== lastMatchMedia) {
    lastMatchMedia = matchMedia;
    cachedQuery = matchMedia("(prefers-reduced-motion: reduce)");
  }
  return cachedQuery;
}

/**
 * The system's «reduce motion» (Windows' animation effects off, macOS' Reduce motion): asked at the
 * moment a motion would start, so a change in the settings counts from the next one. Without
 * `matchMedia` (tests without a window) there is motion.
 */
export const reducedMotion = (): boolean => query()?.matches ?? false;

const subscribe = (listener: () => void) => {
  const m = query();
  if (!m?.addEventListener) return () => {};
  m.addEventListener("change", listener);
  return () => m.removeEventListener("change", listener);
};

/** Live reduced-motion preference for SVG/canvas motion that CSS media queries cannot freeze. */
export function useReducedMotion(): boolean {
  return useSyncExternalStore(subscribe, reducedMotion, () => false);
}
