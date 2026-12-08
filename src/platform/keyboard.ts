import { useEffect, useState } from "react";
import { safeArea } from "./safeArea";

/**
 * Taller than any system bar: what is left of the screen's bottom beyond this is the keyboard.
 * Android's three-button bar is 48 dp, a Fold's taskbar about 60.
 */
const KEYBOARD_MIN = 120;

/**
 * The on-screen keyboard is up (NP-072b): Android passes it in the bottom safe area (the
 * koona-mobile plugin, `--safe-bottom`); iOS and a browser shrink the visual viewport instead.
 */
export function keyboardUp(safeBottom: number, layoutHeight: number, visualHeight: number | null): boolean {
  return safeBottom > KEYBOARD_MIN || (visualHeight !== null && layoutHeight - visualHeight > KEYBOARD_MIN);
}

const bridgeBottom = (): number | null => {
  if (typeof window === "undefined") return null;
  try {
    const current = (
      window as { __KOONA_MOBILE__?: { currentInsets?: () => { bottom?: number; keyboard?: number } | null } }
    ).__KOONA_MOBILE__?.currentInsets?.();
    if (!current || typeof current.bottom !== "number" || !Number.isFinite(current.bottom)) return null;
    const kb = typeof current.keyboard === "number" && Number.isFinite(current.keyboard) ? current.keyboard : 0;
    return Math.max(current.bottom, kb);
  } catch {
    return null;
  }
};

const cssKeyboardBottom = (): number => {
  if (typeof document === "undefined") return 0;
  return parseFloat(document.documentElement.style.getPropertyValue("--kp-keyboard")) || 0;
};

const measure = () => keyboardUp(Math.max(bridgeBottom() ?? safeArea().bottom, cssKeyboardBottom()), window.innerHeight, window.visualViewport?.height ?? null);

/** {@link keyboardUp}, followed live: the nav pill hides meanwhile. */
export function useKeyboardUp(): boolean {
  const [up, setUp] = useState(measure);
  useEffect(() => {
    let rafId = 0;
    // Coalesce resize/insets/observer notifications into one frame after safeArea invalidates.
    const update = () => {
      if (rafId) return;
      rafId = requestAnimationFrame(() => {
        rafId = 0;
        setUp(measure());
      });
    };
    const viewport = window.visualViewport;
    window.addEventListener("koona-insets", update);
    window.addEventListener("resize", update);
    viewport?.addEventListener("resize", update);
    const observer = typeof MutationObserver === "undefined" ? null : new MutationObserver(update);
    observer?.observe(document.documentElement, { attributes: true, attributeFilter: ["style"] });
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      window.removeEventListener("koona-insets", update);
      window.removeEventListener("resize", update);
      viewport?.removeEventListener("resize", update);
      observer?.disconnect();
    };
  }, []);
  return up;
}
