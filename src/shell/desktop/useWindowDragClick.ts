import { useEffect } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { isTauri } from "../../services/api";

const DRAG_THRESHOLD_PX = 4;

/**
 * Lets desktop brand controls (e.g. the `koona pin` logo button) act as both a click-to-go-home
 * target and a native Tauri window drag surface once the pointer moves past a 4 px threshold.
 */
export function useWindowDragClick() {
  useEffect(() => {
    if (!isTauri()) return;
    let cleanupMove: (() => void) | null = null;
    let cleanupClick: (() => void) | null = null;

    const onPointerDown = (e: PointerEvent) => {
      if (e.button !== 0 || e.pointerType === "touch") return;
      const target = (e.target as HTMLElement | null)?.closest?.("[data-window-drag-click]");
      if (!target) return;

      cleanupMove?.();
      cleanupClick?.();

      const startX = e.clientX;
      const startY = e.clientY;
      let started = false;
      let timer = 0;

      const finishClick = () => {
        window.clearTimeout(timer);
        window.removeEventListener("click", suppressClick, true);
        window.removeEventListener("pointerdown", cancelSuppress, true);
        if (cleanupClick === finishClick) cleanupClick = null;
      };
      const suppressClick = (ev: MouseEvent) => {
        if (target.contains(ev.target as Node)) {
          ev.preventDefault();
          ev.stopPropagation();
        }
        finishClick();
      };
      const cancelSuppress = (ev: PointerEvent) => {
        if (!target.contains(ev.target as Node)) finishClick();
      };
      const finishMove = () => {
        window.removeEventListener("pointermove", onPointerMove);
        window.removeEventListener("pointerup", finishMove);
        window.removeEventListener("pointercancel", finishMove);
        if (cleanupMove === finishMove) cleanupMove = null;
      };
      const onPointerMove = (ev: PointerEvent) => {
        if (started) return;
        if ((ev.buttons & 1) !== 1) {
          finishMove();
          return;
        }
        if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < DRAG_THRESHOLD_PX) return;
        started = true;
        finishMove();
        cleanupClick = finishClick;
        window.addEventListener("click", suppressClick, true);
        window.addEventListener("pointerdown", cancelSuppress, true);
        timer = window.setTimeout(finishClick, 400);
        void getCurrentWindow()
          .startDragging()
          .catch(() => {});
      };

      cleanupMove = finishMove;
      window.addEventListener("pointermove", onPointerMove);
      window.addEventListener("pointerup", finishMove);
      window.addEventListener("pointercancel", finishMove);
    };

    window.addEventListener("pointerdown", onPointerDown);
    return () => {
      cleanupMove?.();
      cleanupClick?.();
      window.removeEventListener("pointerdown", onPointerDown);
    };
  }, []);
}
