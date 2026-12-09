import { useCallback, useSyncExternalStore } from "react";

/** Below this width the sidebar becomes a strip of icons (frame 16). */
export const NARROW = "(max-width: 999px)";
/** From this width the editor docks on the right instead of covering the content. */
export const WIDE = "(min-width: 1150px)";

const noop = () => () => {};
const never = () => false;

let lastMatchMedia: typeof globalThis.matchMedia | undefined;
const mediaQueries = new Map<string, MediaQueryList>();

function queryList(query: string): MediaQueryList | null {
  if (typeof matchMedia !== "function") {
    lastMatchMedia = undefined;
    mediaQueries.clear();
    return null;
  }
  if (matchMedia !== lastMatchMedia) {
    lastMatchMedia = matchMedia;
    mediaQueries.clear();
  }
  let cached = mediaQueries.get(query);
  if (!cached) {
    cached = matchMedia(query);
    if (mediaQueries.size >= 16) mediaQueries.clear();
    mediaQueries.set(query, cached);
  }
  return cached;
}

/** Whether the media query matches now, following it live when `enabled`. */
export function useMedia(query: string, enabled = true) {
  const subscribe = useCallback(
    (onChange: () => void) => {
      const media = queryList(query);
      if (!media) return () => {};
      media.addEventListener("change", onChange);
      return () => media.removeEventListener("change", onChange);
    },
    [query],
  );
  const getSnapshot = useCallback(() => queryList(query)?.matches ?? false, [query]);
  return useSyncExternalStore(enabled ? subscribe : noop, enabled ? getSnapshot : never, never);
}
