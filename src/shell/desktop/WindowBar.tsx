import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Copy, Minus, Square, X } from "lucide-react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useTranslation } from "react-i18next";
import { desktopOnly, isTauri } from "../../services/api";
import { Desktop, WindowButton } from "../../types";
import { Icon } from "../../components/icons";

/**
 * In a frameless window this strip drags it and holds the window
 * buttons. Windows keeps its own three; on Linux the buttons follow the
 * system's layout and are round (sheet 40, NP-053). The library frames in
 * Lunacy do not draw window controls. macOS draws its real traffic lights over
 * the app, its title bar hidden; the app's own rows drag the window there.
 *
 * The desktop shell's (NP-072a): it hands the bar to the shared screens that keep one above them
 * (the library, the reading mode, the gate while the library opens). A phone's app fills the screen
 * under the system's own bars (NP-151).
 */
let cachedDesktop: Desktop | null = null;
const integratedVars = new Map<symbol, { end: string; gap: string }>();

function syncIntegratedVars() {
  const root = document.documentElement;
  if (integratedVars.size === 0) {
    root.style.removeProperty("--win-controls-end");
    root.style.removeProperty("--win-bar-gap");
    return;
  }
  let latest: { end: string; gap: string } | undefined;
  for (const value of integratedVars.values()) latest = value;
  if (latest) {
    root.style.setProperty("--win-controls-end", latest.end);
    root.style.setProperty("--win-bar-gap", latest.gap);
  }
}

export function WindowBar({ integrated = false }: { integrated?: boolean } = {}) {
  const { t } = useTranslation();
  const [maximized, setMaximized] = useState(false);
  const [desktop, setDesktop] = useState<Desktop | null>(() => cachedDesktop);
  const linux = useRef(!!cachedDesktop?.linux);
  const mountId = useRef<symbol | null>(null);
  if (!mountId.current) mountId.current = Symbol("window-bar");
  const noLinuxControls = !!desktop?.linux && desktop.left.length === 0 && desktop.right.length === 0;
  const isIntegrated =
    integrated && !!desktop && !desktop.native_frame && !noLinuxControls && !(desktop.linux && desktop.left.length > 0);
  useLayoutEffect(() => {
    if (!integrated || !desktop) return;
    const id = mountId.current!;
    const end = !isIntegrated ? "0px" : desktop.linux ? `${desktop.right.length * 32 + 24}px` : "128px";
    const gap = isIntegrated ? "52px" : "10px";
    integratedVars.set(id, { end, gap });
    syncIntegratedVars();
    return () => {
      integratedVars.delete(id);
      syncIntegratedVars();
    };
  }, [integrated, isIntegrated, desktop]);
  useEffect(() => {
    let alive = true;
    const load = () =>
      void desktopOnly()
        .getDesktop()
        .then((next) => {
          cachedDesktop = next;
          linux.current = next.linux;
          if (alive) setDesktop(next);
        })
        .catch(() => {});
    load();
    if (!isTauri()) {
      return () => {
        alive = false;
      };
    }
    const appWindow = getCurrentWindow();
    let reload = 0;
    const update = () => {
      void appWindow
        .isMaximized()
        .then((value) => {
          if (alive) setMaximized(value);
        })
        .catch(() => {});
      // Hyprland tiles or floats the window: the buttons follow once the size settles.
      if (alive && linux.current) {
        window.clearTimeout(reload);
        reload = window.setTimeout(load, 300);
      }
    };
    update();
    const listening = appWindow.onResized(update);
    return () => {
      alive = false;
      window.clearTimeout(reload);
      void listening.then((off) => off()).catch(() => {});
    };
  }, []);
  useEffect(() => {
    if (!desktop?.native_frame || !isTauri()) return;
    // The title bar is an overlay (2026-10-16): the traffic lights sit on the app, which keeps
    // room for them where they fall (app.css, «data-mac-frame»). In macOS fullscreen the system
    // hides the traffic lights into the menu bar, so drop the gap until the window leaves fullscreen.
    let alive = true;
    let settleTimer = 0;
    const appWindow = getCurrentWindow();
    const syncFrame = () => {
      void appWindow
        .isFullscreen()
        .then((full) => {
          if (!alive) return;
          if (full) delete document.documentElement.dataset.macFrame;
          else document.documentElement.dataset.macFrame = "";
        })
        .catch(() => {
          if (alive) document.documentElement.dataset.macFrame = "";
        });
    };
    const onResize = () => {
      syncFrame();
      window.clearTimeout(settleTimer);
      settleTimer = window.setTimeout(syncFrame, 150);
    };
    document.documentElement.dataset.macFrame = "";
    syncFrame();
    const listening = appWindow.onResized(onResize);
    const syncTheme = () => {
      const theme = document.documentElement.dataset.theme === "dark" ? "dark" : "light";
      void appWindow.setTheme(theme).catch(console.error);
    };
    syncTheme();
    const observer = new MutationObserver(syncTheme);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    return () => {
      alive = false;
      window.clearTimeout(settleTimer);
      observer.disconnect();
      void listening.then((off) => off()).catch(() => {});
    };
  }, [desktop?.native_frame]);
  const act = (button: WindowButton) => {
    if (!isTauri()) return;
    const appWindow = getCurrentWindow();
    if (button === "minimize") void appWindow.minimize();
    else if (button === "maximize") void appWindow.toggleMaximize();
    else void appWindow.close();
  };
  const label = (button: WindowButton) =>
    button === "minimize"
      ? t("window.minimize")
      : button === "close"
        ? t("window.close")
        : maximized
          ? t("window.restore")
          : t("window.maximize");

  if (!desktop || desktop.native_frame || noLinuxControls) return null;
  if (isIntegrated) {
    if (desktop.linux) {
      return (
        <header
          className="pointer-events-none absolute top-0 right-0 z-30 flex h-[52px] items-center gap-1 pr-2"
          data-tauri-drag-region
          data-buttons="linux"
          data-window-controls
          data-window-integrated
        >
          {desktop.right.length > 0 && <span aria-hidden className="mr-1 h-4 w-px bg-border opacity-80" />}
          <div className="pointer-events-auto flex items-center">
            {desktop.right.map((btn) => (
              <LinuxButton key={btn} button={btn} label={label(btn)} maximized={maximized} onClick={() => act(btn)} />
            ))}
          </div>
        </header>
      );
    }
    const button =
      "pointer-events-auto flex h-[52px] w-10 items-center justify-center text-icon transition-colors duration-150 hover:bg-hover hover:text-ink";
    return (
      <header
        className="pointer-events-none absolute top-0 right-0 z-30 flex h-[52px] items-center"
        data-tauri-drag-region
        data-window-controls
        data-window-integrated
      >
        <button type="button" className={button} aria-label={label("minimize")} onClick={() => act("minimize")}>
          <Icon icon={Minus} size={14} />
        </button>
        <button type="button" className={button} aria-label={label("maximize")} onClick={() => act("maximize")}>
          <Icon icon={maximized ? Copy : Square} size={12} />
        </button>
        <button
          type="button"
          className={`${button} hover:!bg-[var(--np-win-close)] hover:!text-white`}
          aria-label={label("close")}
          onClick={() => act("close")}
        >
          <Icon icon={X} size={14} />
        </button>
      </header>
    );
  }
  if (desktop?.linux) {
    const group = (buttons: WindowButton[]) =>
      buttons.map((button) => (
        <LinuxButton key={button} button={button} label={label(button)} maximized={maximized} onClick={() => act(button)} />
      ));
    return (
      <header className="flex h-8 shrink-0 items-center px-1" data-tauri-drag-region data-buttons="linux" data-window-controls>
        {group(desktop.left)}
        <span className="flex-1 self-stretch" data-tauri-drag-region />
        {group(desktop.right)}
      </header>
    );
  }

  const button =
    "flex h-8 w-11 items-center justify-center text-icon transition-colors duration-150 hover:bg-hover hover:text-ink";
  return (
    <header className="flex h-8 shrink-0 items-center justify-end" data-tauri-drag-region data-window-controls>
      {!isTauri() && (
        <span className="mr-auto pl-8 text-2xs text-subtle" data-tauri-drag-region>
          {t("window.demo")}
        </span>
      )}
      <button type="button" className={button} aria-label={label("minimize")} onClick={() => act("minimize")}>
        <Icon icon={Minus} size={14} />
      </button>
      <button type="button" className={button} aria-label={label("maximize")} onClick={() => act("maximize")}>
        <Icon icon={maximized ? Copy : Square} size={12} />
      </button>
      <button
        type="button"
        className={`${button} hover:!bg-[var(--np-win-close)] hover:!text-white`}
        aria-label={label("close")}
        onClick={() => act("close")}
      >
        <Icon icon={X} size={14} />
      </button>
    </header>
  );
}

/**
 * A Linux window button: a 32×32 target around a 24 px circle in the text
 * colour at 7 % (12 on hover, 18 pressed; 8 / 14 / 22 in the dark theme), the
 * glyph 8 px wide. «×» is not red.
 */
function LinuxButton({
  button,
  label,
  maximized,
  onClick,
}: {
  button: WindowButton;
  label: string;
  maximized: boolean;
  onClick: () => void;
}) {
  const glyph =
    button === "minimize" ? (
      <Icon icon={Minus} size={14} />
    ) : button === "close" ? (
      <Icon icon={X} size={16} />
    ) : (
      <Icon icon={maximized ? Copy : Square} size={11} />
    );
  return (
    <button
      type="button"
      className="group flex size-8 items-center justify-center rounded-full focus-visible:outline-offset-[-2px]"
      aria-label={label}
      data-window-button={button}
      onClick={onClick}
    >
      <span className="flex size-6 items-center justify-center rounded-full bg-ink/[7%] text-icon transition-colors duration-150 group-hover:bg-ink/[12%] group-hover:text-ink group-active:bg-ink/[18%] dark:bg-ink/[8%] dark:group-hover:bg-ink/[14%] dark:group-active:bg-ink/[22%]">
        {glyph}
      </span>
    </button>
  );
}
