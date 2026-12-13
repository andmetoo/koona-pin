import type { TFunction } from "i18next";
import { Browser, BrowserStatus, CaptureStatus } from "../types";
import { DOWNLOAD_PAGE } from "./update";
import { capabilities } from "../platform/capabilities";

export const browsers: Browser[] = ["chrome", "edge", "firefox", "safari"];
export const browserName: Record<Browser, string> = { chrome: "Chrome", edge: "Edge", firefox: "Firefox", safari: "Safari" };

/** Safari's extension exists only on macOS (NP-119): elsewhere its status is not shown. */
export const shownBrowsers = (status: CaptureStatus | null): BrowserStatus[] =>
  (status?.browsers ?? []).filter((b) => b.browser !== "safari" || status?.system === "macos");

/**
 * A tab of «Connect browser»: on Linux (Р-45) and macOS (NP-050) Chromium has
 * its own, with the steps of Chrome — the same store, `chrome://extensions`
 * and toolbar. On macOS Safari comes first: its extension is inside the app
 * (NP-119), so its steps turn it on in Safari's settings instead of installing it.
 */
export type TabBrowser = Browser;
export type ConnectTab = TabBrowser | "chromium";
export const connectTabName: Record<ConnectTab, string> = {
  chrome: browserName.chrome,
  edge: browserName.edge,
  firefox: browserName.firefox,
  safari: browserName.safari,
  chromium: "Chromium",
};
export const connectTabs = (status: CaptureStatus | null): ConnectTab[] =>
  // The Mac App Store build has Safari alone: it registers no host for the other browsers. Known
  // before the status is, so the dialog never opens on a tab it will not have.
  capabilities.app_store
    ? ["safari"]
    : status?.system === "macos"
      ? ["safari", "chrome", "edge", "chromium", "firefox"]
      : status?.system === "linux"
        ? ["chrome", "edge", "chromium", "firefox"]
        : ["chrome", "edge", "firefox"];
/** The browser whose texts a tab shows. */
export const tabBrowser = (tab: ConnectTab): TabBrowser => (tab === "chromium" ? "chrome" : tab);

/** Dot colour of the browser status (guidelines, «Статус браузера»). */
export function statusColor(status: CaptureStatus | null): string {
  switch (status?.state) {
    case "connected":
      return "var(--np-green)";
    case "lost":
    case "incompatible":
      return "var(--np-ochre)";
    case "failing":
      return "var(--np-danger)";
    default:
      return "var(--np-faint)";
  }
}

/** The browser that wrote recently with another protocol, if any. */
export function incompatible(status: CaptureStatus | null): BrowserStatus | undefined {
  return shownBrowsers(status).find((b) => b.recent && !b.compatible);
}

/** An extension newer than the app: the app is the one to update. */
export function appIsOlder(status: CaptureStatus | null): boolean {
  const browser = incompatible(status);
  return !!browser && (browser.extension_protocol ?? 0) > (status?.protocol ?? 0);
}

/** The line at the bottom of the sidebar. */
export function statusLabel(status: CaptureStatus | null, t: TFunction): string {
  switch (status?.state) {
    case "connected":
      return t("browser.ready");
    case "lost":
      return t("browser.lost", { count: status.days_silent ?? 3 });
    case "incompatible":
      return appIsOlder(status) ? t("browser.updateApp") : t("browser.update");
    case "failing":
      return t("browser.failing");
    case "none":
      return t("browser.notConnected");
    default:
      return t("browser.checking");
  }
}

/** Settings → Browser when capture cannot work; on Linux it names the package to reinstall (Р-52, п. 5). */
export function problemText(status: CaptureStatus | null, t: TFunction): string {
  const problem = status?.problem ?? "channel";
  return status?.system === "linux" ? t(`browser.problem_${problem}_linux`) : t(`browser.problem_${problem}`);
}

/** The banner above the library; on Linux only the registration line reads differently. */
export function problemBanner(status: CaptureStatus | null, t: TFunction): string {
  const problem = status?.problem ?? "channel";
  return status?.system === "linux" && problem === "registration"
    ? t("browser.banner_registration_linux")
    : t(`browser.banner_${problem}`);
}

/** «Chrome, Edge»: the browsers that wrote within three days. */
export function connectedNames(status: CaptureStatus | null): string {
  return shownBrowsers(status)
    .filter((b) => b.recent && b.compatible)
    .map((b) => browserName[b.browser])
    .join(", ");
}

/** «Last saved today at 11:48 from Chrome». */
export function lastSaved(status: CaptureStatus | null, t: TFunction, language: string, now = new Date()): string {
  const last = status?.last_capture;
  if (!last) return t("browser.noSaves");
  const date = new Date(last.at);
  const time = date.toLocaleTimeString(language, { hour: "2-digit", minute: "2-digit" });
  const browser = browserName[last.browser];
  return date.toDateString() === now.toDateString()
    ? t("browser.lastSavedToday", { time, browser })
    : t("browser.lastSavedOn", { date: date.toLocaleDateString(language, { day: "numeric", month: "long" }), time, browser });
}

/** The catalog pages; native_host.rs checks their ids against STORE_EXTENSION_IDS. */
const chromeWebStore = "https://chromewebstore.google.com/detail/dedcgklilbgbieabgpklellnaccpjhpc";
const edgeAddons = "https://microsoftedge.microsoft.com/addons/detail/ocdkndgdeagephdnlmofffbapdifhkho";
/** The signed Firefox add-on is on the downloads page of the site (NP-018), not in a catalog. */
const firefoxDownload = `${DOWNLOAD_PAGE}downloads/#extension`;

/** A page the extension installs from: its name on the button, step 1 and the update hint. */
export interface InstallSource {
  url: string;
  store: string;
  install: "connect.store_chrome" | "connect.store_edge" | "connect.site_firefox";
  update: "connect.updateStore" | "connect.updateSite_firefox";
}

/**
 * Where each browser installs the extension from (NP-017, NP-018,
 * `extension/store/README.md`). A browser without one keeps the
 * developer-mode steps.
 */
export const installSources: Partial<Record<TabBrowser, InstallSource>> = {
  chrome: { url: chromeWebStore, store: "Chrome Web Store", install: "connect.store_chrome", update: "connect.updateStore" },
  edge: { url: edgeAddons, store: "Edge Add-ons", install: "connect.store_edge", update: "connect.updateStore" },
  firefox: { url: firefoxDownload, store: "koona.app", install: "connect.site_firefox", update: "connect.updateSite_firefox" },
};

/** Step 1 and the update hint of the connect dialog for this browser. */
export function installSteps(browser: TabBrowser, sources = installSources) {
  return (
    sources[browser] ?? { url: null, store: null, install: `connect.install_${browser}` as const, update: `connect.update_${browser}` as const }
  );
}

/** The browser to show first in the connect dialog: the last one that saved, if it has a tab; else the first tab. */
export function preferredBrowser(status: CaptureStatus | null): TabBrowser {
  const tabs = connectTabs(status);
  const tab = (browser?: Browser) => (browser && tabs.includes(browser) ? browser : undefined);
  return tab(status?.last_capture?.browser) ?? tab(status?.browsers.find((b) => b.recent && tabs.includes(b.browser))?.browser) ?? (tabs[0] as TabBrowser);
}

/** What «Скопировать отчёт» puts on the clipboard. */
export function captureReport(status: CaptureStatus, version: string): string {
  return [
    `Koona Pin ${version}`,
    `Capture: ${status.state}${status.problem ? ` (${status.problem})` : ""}`,
    status.detail ? `Detail: ${status.detail}` : "",
    `Protocol: ${status.protocol}, system: ${status.system}`,
    ...status.browsers.map(
      (b) => `${browserName[b.browser]}: extension ${b.extension_version ?? "?"}, protocol ${b.extension_protocol ?? "?"}, last seen ${b.last_seen}`,
    ),
  ]
    .filter(Boolean)
    .join("\n");
}
