/** Minimum WebView2 / Chromium major version that supports `COREWEBVIEW2_SCROLLBAR_STYLE_FLUENT_OVERLAY`. */
const MIN_FLUENT_OVERLAY_VERSION = 125;

/**
 * Whether this desktop window renders native OS overlay scrollbars: macOS WKWebView, or Windows
 * inside Tauri WebView2 >= 125 (`scrollBarStyle: "fluentOverlay"` in `tauri.conf.json`).
 * Any `::-webkit-scrollbar` CSS rule turns native overlay scrollbars into permanent classic bars,
 * so `app.css` skips custom scrollbar rules whenever `data-native-scroll` is set.
 */
export function hasNativeOverlayScrollbars(
  ua: string = typeof navigator === "undefined" ? "" : navigator.userAgent,
  tauri: boolean = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window,
): boolean {
  if (/Mac/.test(ua)) return true;
  if (!tauri || !/Windows/.test(ua)) return false;
  const match = /\b(?:Edg|Chrome)\/(\d+)\./.exec(ua);
  return match !== null && Number(match[1]) >= MIN_FLUENT_OVERLAY_VERSION;
}

/**
 * The room a pane's scrollbar keeps (2.25.3), as `--scrollbar-room` on the root, for the insets that take it
 * off their far side (`pageScrollInset` and its kin, PageTitle.tsx): nothing for overlay scrollbars on macOS
 * and Windows WebView2 (`fluentOverlay`), about 15 px when the OS shows classic/always-on scrollbars (a mouse
 * or «Show scroll bars: Always» on Mac, or «Always show scrollbars» on Windows), and 8 px for the app's own
 * slim CSS bars on Linux / older WebView2 / browser. Measured on a `.pane-scroll` as the panes are styled,
 * not guessed by platform; again whenever the window comes back to the front, since OS scrollbar settings
 * can change while the app is open.
 */
export function trackScrollbarRoom(win: Window = window): () => void {
  const doc = win.document;
  const measure = () => {
    if (!doc.body) return;
    const probe = doc.createElement("div");
    probe.className = "pane-scroll";
    probe.style.cssText = "position:absolute;top:-10000px;left:0;width:100px;height:40px;overflow-y:scroll;visibility:hidden";
    doc.body.appendChild(probe);
    const room = Math.max(0, probe.offsetWidth - probe.clientWidth);
    probe.remove();
    doc.documentElement.style.setProperty("--scrollbar-room", `${room}px`);
  };
  measure();
  win.addEventListener("focus", measure);
  return () => win.removeEventListener("focus", measure);
}
