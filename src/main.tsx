import React from "react";
import ReactDOM from "react-dom/client";
import "./styles/app.css";
import { onTrayLabels } from "./i18n";
import { LibraryGate } from "./components/LibraryGate";
import { DesktopShell } from "./shell/desktop/DesktopShell";
import { WindowBar } from "./shell/desktop/WindowBar";
import { PhoneShell } from "./shell/phone/PhoneShell";
import { desktopApi } from "./services/api";
import { isMobile, platform } from "./platform/platform";
import { capabilities } from "./platform/capabilities";
// Back for the phone bridge, before the first render (NP-151).
import "./platform/back";
import { blockBrowserChrome } from "./services/browserChrome";
import { trackInputMode } from "./services/inputMode";
import { hasNativeOverlayScrollbars, trackScrollbarRoom } from "./services/scrollbarRoom";
import { applyTheme, isDark, storedTheme } from "./services/preferences";
import { applySeason } from "./services/season";
// Supporter's reading themes and fonts (commercial, NP-124): the only import of them. Without this
// line the community build shows them locked in the Aa panel (readerLook.ts).
import "./components/commercial/readerThemes";

// Before the first paint, so a dark theme does not flash light.
applyTheme(isDark(storedTheme(), matchMedia("(prefers-color-scheme: dark)").matches));
// The Supporter heart takes the colour of the season (NP-066).
applySeason();
// Linux, before the first paint (2.1.1): WebKitGTK rendering in software at times leaves the whole
// window blank under a backdrop blur or a mask, so the glass and fades stay off there (app.css).
if (/\b(Linux|X11)\b/.test(navigator.userAgent) && !/Android/.test(navigator.userAgent)) document.documentElement.dataset.linux = "";
// macOS WKWebView and Windows WebView2 >= 125 (`scrollBarStyle: "fluentOverlay"` in tauri.conf.json)
// provide native thin overlay scrollbars that hide when idle and reserve 0 px. Any ::-webkit-scrollbar
// rule disables native overlay bars, so app.css skips it whenever data-native-scroll is set.
if (!isMobile && hasNativeOverlayScrollbars()) document.documentElement.dataset.nativeScroll = "";
// A phone (NP-151): the page keeps clear of the system's bars and the keyboard (app.css).
if (isMobile) document.documentElement.dataset.platform = platform;
// The room a pane's scrollbar keeps, measured (2.25.3): the far insets take it off (PageTitle.tsx).
if (!isMobile) trackScrollbarRoom();
blockBrowserChrome(window);
// A card's ring of keyboard focus only after a key that moves focus, not after a click and Esc.
trackInputMode(window, document.documentElement);
// The tray speaks the interface's language, after a start in the tray too: the hidden window loads.
// A phone has no tray (NP-151).
if (capabilities.tray) onTrayLabels((labels) => void desktopApi?.setTrayLabels(labels).catch(console.error));

// The shell by platform, not by width (NP-072a): an unfolded Fold is still a phone.
ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    {isMobile ? (
      <LibraryGate>
        <PhoneShell />
      </LibraryGate>
    ) : (
      <LibraryGate windowBar={<WindowBar />}>
        <DesktopShell />
      </LibraryGate>
    )}
  </React.StrictMode>,
);
