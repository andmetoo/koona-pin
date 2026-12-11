import { useCallback, useEffect, useRef, useState } from "react";
import { capabilities } from "../platform/capabilities";
import { api } from "./api";
import type { SupporterStatus } from "../types";

export const GITHUB_REPO_URL = "https://github.com/andmetoo/koona-pin";
export const SHARE_URL = "https://koona.app/pin/";
export const SHARE_DISPLAY = "koona.app/pin";
export const APP_STORE_URL = "https://apps.apple.com/app/id6824566988";
export const APP_STORE_DISPLAY = "App Store";

/**
 * GitHub's README lists web/other-platform pricing, so App Store builds omit GitHub links
 * (App Review 3.1.1, matching SettingsPages.tsx).
 */
export function canShowGitHub(): boolean {
  return capabilities.purchase !== "appstore";
}

/** Share destination URL: App Store listing on App Store builds (3.1.1), koona.app/pin elsewhere. */
export function shareUrl(): string {
  return capabilities.purchase === "appstore" ? APP_STORE_URL : SHARE_URL;
}

/** Compact non-interactive label shown beside the Share heading. */
export function shareDisplay(): string {
  return capabilities.purchase === "appstore" ? APP_STORE_DISPLAY : SHARE_DISPLAY;
}

/** Builds a Telegram share intent URL for Koona Pin with safe query encoding. */
export function telegramShareUrl(text: string, target = shareUrl()): string {
  const url = new URL("https://t.me/share/url");
  url.searchParams.set("url", target);
  url.searchParams.set("text", text);
  return url.toString();
}

/** Builds an X share intent URL for Koona Pin with safe query encoding. */
export function xShareUrl(text: string, target = shareUrl()): string {
  const url = new URL("https://x.com/intent/post");
  url.searchParams.set("text", text);
  url.searchParams.set("url", target);
  return url.toString();
}

/**
 * Offer the subtle Support action only when this build sells Supporter, billing is available,
 * and the person is not already a Supporter (or pending sign-in / plan check / StoreKit entitlement).
 */
export function canShowSupporter(supporter: SupporterStatus | null): boolean {
  return (
    capabilities.purchase !== "none" &&
    !!supporter?.available &&
    !supporter.plan &&
    !supporter.plan_unknown &&
    !supporter.awaiting_sign_in &&
    !supporter.store_entitled
  );
}

/** Calm settle delay once the app is visible and idle before opening the one-time prompt. */
const IDLE_SETTLE_MS = 1200;
/** Minimum interval between client-side foreground probes while already visible (15 min). */
const PROBE_COOLDOWN_MS = 15 * 60 * 1000;

function domIsIdle(): boolean {
  if (typeof document === "undefined") return false;
  if (document.visibilityState !== "visible") return false;
  if (document.querySelector("dialog[open], [data-menu], [data-sheet]")) return false;
  const active = document.activeElement;
  if (active && active.closest("input, textarea, select, [contenteditable='true']")) return false;
  return true;
}

/**
 * Records an app open once the window is actually visible (never during background tray
 * starts), re-checks imperatively when a long-running tray/mobile session returns to focus
 * (throttled client-side and by a 4-hour cooldown in Rust, with zero root shell re-renders),
 * and opens the one-time thank-you prompt after a calm idle pause only when Rust atomically
 * persists `shown: true`.
 */
export function useThanksPrompt({
  enabled,
  idle,
  onOpen,
}: {
  /** Library is open/healthy and supporter status is loaded. */
  enabled: boolean;
  /** No dialog, sheet, editor, reader, triage, drag or modal flow is active. */
  idle: boolean;
  /** Called strictly once when `claimThanksPrompt()` persists `shown: true`. */
  onOpen: () => void;
}) {
  const [eligible, setEligible] = useState(false);
  const mounted = useRef(true);
  const done = useRef(false);
  const claiming = useRef(false);
  const probing = useRef(false);
  const lastProbeAt = useRef<number | null>(null);
  const wasHidden = useRef(typeof document !== "undefined" && document.visibilityState !== "visible");
  const eligibleRef = useRef(eligible);
  const enabledRef = useRef(enabled);
  const idleRef = useRef(idle);
  const onOpenRef = useRef(onOpen);
  eligibleRef.current = eligible;
  enabledRef.current = enabled;
  idleRef.current = idle;
  onOpenRef.current = onOpen;

  const probe = useCallback((force = false) => {
    if (!mounted.current || !enabledRef.current || done.current || eligibleRef.current || probing.current) return;
    if (typeof document === "undefined" || document.visibilityState !== "visible") return;
    const now = Date.now();
    if (!force && lastProbeAt.current !== null && now - lastProbeAt.current < PROBE_COOLDOWN_MS) return;
    probing.current = true;
    lastProbeAt.current = now;
    void api
      .recordThanksOpen()
      .then((ok) => {
        if (mounted.current && ok && !done.current) setEligible(true);
      })
      .catch(() => {})
      .finally(() => {
        probing.current = false;
      });
  }, []);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    if (enabled) probe(true);
  }, [enabled, probe]);

  useEffect(() => {
    const onVisibility = () => {
      const hidden = document.visibilityState !== "visible";
      const becameVisible = wasHidden.current && !hidden;
      wasHidden.current = hidden;
      // Revealing a window that started hidden in the tray probes immediately.
      if (becameVisible) probe(true);
    };
    const onFocus = () => probe(false);
    const offResumed = api.onResumed(() => probe(false));
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("focus", onFocus);
    return () => {
      offResumed();
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("focus", onFocus);
    };
  }, [probe]);

  useEffect(() => {
    if (!eligible || !enabled || !idle || done.current || claiming.current) return;
    let cancelled = false;
    let timer = 0;

    const attempt = () => {
      if (cancelled || !mounted.current || done.current || claiming.current) return;
      if (!enabledRef.current || !idleRef.current || !domIsIdle()) {
        // User is currently typing or has a menu open: retry calmly once idle.
        timer = window.setTimeout(attempt, IDLE_SETTLE_MS);
        return;
      }
      claiming.current = true;
      void api
        .claimThanksPrompt()
        .then((claimed) => {
          if (!mounted.current) return;
          setEligible(false);
          if (claimed) {
            done.current = true;
            // Fail-closed: if user started an action during the async IPC write, skip opening
            // rather than interrupting them.
            if (enabledRef.current && idleRef.current && domIsIdle()) onOpenRef.current();
          }
        })
        .catch(() => {
          if (mounted.current) setEligible(false);
        })
        .finally(() => {
          claiming.current = false;
        });
    };

    timer = window.setTimeout(attempt, IDLE_SETTLE_MS);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [eligible, enabled, idle]);
}

/** Copies the Koona Pin share URL with a 1.5 s confirmation state cleaned up on unmount. */
export function useCopyShareLink({ onSuccess, onError }: { onSuccess?: () => void; onError: () => void }) {
  const [copied, setCopied] = useState(false);
  const mounted = useRef(true);
  const timer = useRef<number | null>(null);
  const onSuccessRef = useRef(onSuccess);
  const onErrorRef = useRef(onError);
  onSuccessRef.current = onSuccess;
  onErrorRef.current = onError;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (timer.current !== null) window.clearTimeout(timer.current);
    };
  }, []);

  const copy = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(shareUrl());
      if (!mounted.current) return;
      setCopied(true);
      onSuccessRef.current?.();
      if (timer.current !== null) window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => {
        timer.current = null;
        if (mounted.current) setCopied(false);
      }, 1500);
    } catch {
      if (mounted.current) onErrorRef.current();
    }
  }, []);

  return { copied, copy };
}
