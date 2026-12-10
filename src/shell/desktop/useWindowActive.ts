import { useEffect } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { isTauri } from "../../services/api";

/**
 * Sets `data-window-inactive` on `document.documentElement` when the desktop window loses OS/window
 * focus so sidebar and header chrome dim gently like a native desktop app. Starts active so tests
 * and background renders remain crisp until a real blur occurs.
 */
export function useWindowActive() {
  useEffect(() => {
    let alive = true;
    const root = document.documentElement;
    const setActive = (active: boolean) => {
      if (!alive) return;
      if (active) delete root.dataset.windowInactive;
      else root.dataset.windowInactive = "";
    };
    setActive(true);
    const onBlur = () => setActive(false);
    const onFocus = () => setActive(true);
    let fallbackAttached = false;
    const attachFallback = () => {
      if (fallbackAttached || !alive) return;
      fallbackAttached = true;
      window.addEventListener("blur", onBlur);
      window.addEventListener("focus", onFocus);
    };

    let unlisten: Promise<() => void> | null = null;
    if (isTauri()) {
      try {
        unlisten = getCurrentWindow().onFocusChanged(({ payload }) => setActive(payload));
        void unlisten.catch(() => attachFallback());
      } catch {
        attachFallback();
      }
    } else {
      attachFallback();
    }
    return () => {
      alive = false;
      delete root.dataset.windowInactive;
      if (fallbackAttached) {
        window.removeEventListener("blur", onBlur);
        window.removeEventListener("focus", onFocus);
      }
      void unlisten?.then((off) => off()).catch(() => {});
    };
  }, []);
}
