import { ext, systemName, t, textLanguage } from "./ext.js";
import { buildTabsKpin, packTabsViewerUrl } from "./kpin-tabs.js";
import { appIsOlder, browserName, shownShortcut } from "./native.js";
import { shortcutFrom } from "./search-model.js";
import { VERSION } from "./version.js";
const get = (id) => document.getElementById(id);
// The site in the browser's language (NP-107).
const DOWNLOAD = t("siteUrl");
function translate() {
  // The language of the catalog the text comes from: a zh-TW browser reads English (NP-090).
  document.documentElement.lang = textLanguage();
  for (const element of document.querySelectorAll("[data-i18n]"))
    element.textContent = t(element.dataset.i18n);
  get("version").textContent = t("extensionVersion", VERSION);
}
// On a Mac the app lives in the menu bar, not a tray: the texts that say where
// it starts have a Mac version.
let mac = false;
void systemName().then((os) => {
  mac = os === "mac";
  if (mac) document.querySelector('[data-i18n="optionsFooter"]').textContent = t("optionsFooterMac");
});
async function message(payload) {
  const result = await ext.runtime.sendMessage(payload);
  if (result?.error) throw new Error(result.error);
  return result;
}
function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
function button(text, onClick) {
  const node = element("button", "", text);
  node.type = "button";
  node.addEventListener("click", onClick);
  return node;
}
function savedAt(iso) {
  if (!iso) return "";
  const date = new Date(iso);
  // Dates in the language of the sentence around them.
  const language = textLanguage();
  const time = date.toLocaleTimeString(language, { hour: "2-digit", minute: "2-digit" });
  return date.toDateString() === new Date().toDateString()
    ? t("lastSavedToday", time)
    : t("lastSavedOn", date.toLocaleDateString(language, { day: "numeric", month: "long" }), time);
}

/**
 * Frame 17: connected is a row; closed, update, missing and forbidden are
 * cards. On Linux a missing app is «unreachable» — a calm card (sheet 40): the
 * browser may be a sandbox that keeps an installed app out. Forbidden (NP-113)
 * is the missing card with «Check again»: the app is installed, so a download
 * does not help. In Safari the extension lives inside the app (NP-119): a
 * handler that is missing or failing is no missing app (a download would not
 * help), so it says the app didn't answer.
 */
function renderStatus({ reply, lastSaved }, linux = false, safari = false) {
  const status = get("status");
  status.replaceChildren();
  if (reply?.ok) {
    status.dataset.state = "connected";
    const row = element("div", "row");
    const text = element("div", "text");
    const meta = [t("appVersion", reply.version ?? "?"), savedAt(lastSaved)].filter(Boolean).join(" · ");
    text.append(element("p", "title", t("statusConnected")), element("p", "meta", meta));
    row.append(element("span", "dot"), text, button(t("checkAgain"), refreshStatus));
    status.append(row);
    return;
  }
  const failed = safari && ["host_missing", "host_failed"].includes(reply?.code);
  const missing = ["host_missing", "host_failed"].includes(reply?.code) && !failed;
  const state =
    reply?.code === "incompatible_protocol"
      ? "update"
      : reply?.code === "host_forbidden"
        ? "forbidden"
        : failed
          ? "failed"
          : missing
            ? linux
              ? "unreachable"
              : "missing"
            : "closed";
  status.dataset.state = state;
  const older = appIsOlder(reply);
  const [head, text] = {
    closed: [t("statusClosed"), mac ? t("statusClosedTextMac") : t("statusClosedText")],
    update: older
      ? [t("statusUpdateApp"), t("statusUpdateAppText", reply?.version ?? "?", VERSION)]
      : [t("statusUpdate"), t("statusUpdateText", VERSION, reply?.version ?? "?")],
    missing: [t("statusMissing"), t("statusMissingText")],
    forbidden: [t("statusForbidden"), t("statusForbiddenText")],
    unreachable: [t("statusSandbox"), t("statusSandboxText")],
    failed: [t("searchUnavailable"), t("searchUnavailableText")],
  }[state];
  const card = element("div", "state");
  const top = element("div", "head");
  top.append(element("span", "dot"), element("span", "", head));
  card.append(top, element("p", "text", text));
  if (missing) {
    const link = element("a", "button", t("download"));
    link.href = DOWNLOAD;
    link.target = "_blank";
    link.rel = "noopener";
    card.append(link);
  } else {
    card.append(button(t("checkAgain"), refreshStatus));
  }
  status.append(card);
}
async function refreshStatus() {
  try {
    renderStatus(await message({ type: "status" }), (await systemName()) === "linux", browserName() === "safari");
  } catch (error) {
    get("message").textContent = error.message;
  }
}
async function refreshQueue() {
  try {
    const { queue } = await message({ type: "queue" });
    get("count").textContent = String(queue.length);
    get("retry").hidden = !queue.length;
    const list = get("queue");
    list.replaceChildren();
    if (!queue.length) list.append(element("p", "empty", t("queueEmpty")));
    for (const item of queue) {
      const row = element("div", "row");
      const text = element("div", "text");
      text.append(element("p", "title", item.title), element("p", "url", item.url));
      if (item.error) text.append(element("p", "error", item.error));
      const remove = button(t("removeButton"), async () => {
        remove.disabled = true;
        try {
          await message({ type: "remove", request_id: item.request_id });
          await refreshQueue();
        } catch (error) {
          get("message").textContent = error.message;
          remove.disabled = false;
        }
      });
      remove.setAttribute("aria-label", t("removeLabel", item.title));
      row.append(text, remove);
      list.append(row);
    }
  } catch (error) {
    get("message").textContent = error.message;
  }
}
get("retry").addEventListener("click", async () => {
  get("retry").disabled = true;
  get("message").textContent = "";
  try {
    await message({ type: "retry" });
    await Promise.all([refreshQueue(), refreshStatus()]);
  } catch (error) {
    get("message").textContent = error.message;
  } finally {
    get("retry").disabled = false;
  }
});
/** «After saving» (NP-080): both switches are on until the user turns one off. */
async function feedbackSwitches() {
  const { feedback } = await ext.storage.local.get("feedback");
  for (const [key, id] of [
    ["message", "feedback-message"],
    ["animate", "feedback-animate"],
  ]) {
    const box = get(id);
    box.checked = feedback?.[key] !== false;
    box.addEventListener("change", async () => {
      const { feedback: now } = await ext.storage.local.get("feedback");
      await ext.storage.local.set({ feedback: { ...now, [key]: box.checked } });
    });
  }
  // «Show that a page is already saved» (NP-083): off by default; it needs the
  // optional tabs permission, asked for right in the click (Р-41).
  const known = get("feedback-known");
  // Safari gives a tab's URL only on sites the person allowed the extension,
  // whatever `tabs` says (WebExtensionTab::extensionHasPermission): with
  // `activeTab` alone the worker never learns the page, so no switch (NP-119).
  if (browserName() === "safari") return known.closest("label").remove();
  const tabs = { permissions: ["tabs"] };
  known.checked = feedback?.known === true && (await ext.permissions.contains(tabs));
  known.addEventListener("change", async () => {
    const on = known.checked;
    // Nothing is awaited before the request: the browser asks only inside the click.
    const asked = on ? ext.permissions.request(tabs) : ext.permissions.remove(tabs).then(() => false);
    const granted = await asked.catch(() => false);
    known.checked = on && granted;
    const { feedback: now } = await ext.storage.local.get("feedback");
    await ext.storage.local.set({ feedback: { ...now, known: known.checked } });
  });
}
/**
 * «Keyboard shortcut» (NP-082, sheet 37): «Find a link» and «Save page to
 * Reading» (NP-125, #319), with one note under both. Chrome and Edge let only
 * their own page change an extension's shortcut; Firefox lets the extension
 * do it; Safari has neither (no commands.update, no shortcuts page, NP-119).
 */
const SEARCH_COMMAND = "quick-search";
const READING_COMMAND = "save-to-reading";
function shortcutSection() {
  const note = get("shortcut-note");
  void shortcutRow(SEARCH_COMMAND, get("shortcut"), get("shortcut-change"), note);
  void shortcutRow(READING_COMMAND, get("reading-shortcut"), get("reading-shortcut-change"), note);
}
async function shortcutRow(command, keys, change, note) {
  const browser = browserName();
  const show = async () => {
    const shortcut = shownShortcut((await ext.commands.getAll()).find((c) => c.name === command)?.shortcut ?? "");
    keys.replaceChildren(...(shortcut ? shortcut.split("+").map((key) => element("kbd", "", key)) : [element("span", "meta", t("shortcutNone"))]));
  };
  await show();
  if (browser === "safari") return change.remove();
  if (browser !== "firefox") {
    const name = browser === "edge" ? "Edge" : "Chrome";
    change.textContent = t("shortcutChangeIn", name);
    note.textContent = t("shortcutNote", name, `${browser}://extensions/shortcuts`);
    change.addEventListener("click", () => void ext.tabs.create({ url: `${browser}://extensions/shortcuts` }));
    return;
  }
  change.textContent = t("shortcutChange");
  let recording = false;
  const stop = (message = "") => {
    recording = false;
    change.textContent = t("shortcutChange");
    change.classList.remove("recording");
    note.textContent = message;
  };
  change.addEventListener("click", () => {
    recording = true;
    change.textContent = t("shortcutPress");
    change.classList.add("recording");
    note.textContent = t("shortcutCancel");
  });
  change.addEventListener("keydown", async (event) => {
    if (!recording) return;
    event.preventDefault();
    if (event.key === "Escape") return stop();
    const shortcut = shortcutFrom(event);
    if (!shortcut) {
      if (!["Control", "Alt", "Shift", "Meta"].includes(event.key)) note.textContent = t("shortcutInvalid");
      return;
    }
    try {
      await ext.commands.update({ name: command, shortcut });
      stop(t("shortcutSaved"));
      await show();
    } catch {
      stop(t("shortcutRefused", shortcut));
    }
  });
}

function setupExportTabs() {
  const section = get("export-tabs");
  const status = get("export-tabs-status");
  const downloadBtn = get("export-tabs-download");
  const copyBtn = get("export-tabs-copy");
  const viewerBtn = get("export-tabs-viewer");
  if (!downloadBtn || !copyBtn || !viewerBtn || !status) return;
  // Safari withholds `tab.url` for sites without per-site access even with `tabs` permission (NP-119).
  if (browserName() === "safari") {
    section?.remove();
    return;
  }
  const copyTextWithFallback = async (value) => {
    try {
      await navigator.clipboard.writeText(value);
      return;
    } catch {
      const area = document.createElement("textarea");
      area.value = value;
      area.setAttribute("readonly", "");
      area.style.position = "fixed";
      area.style.opacity = "0";
      document.body.append(area);
      area.select();
      const copied = document.execCommand("copy");
      area.remove();
      if (!copied) throw new Error("copy_failed");
    }
  };
  const tabsPermission = { permissions: ["tabs"] };
  let hasTabsPermission = false;
  let inFlight = false;
  const setButtonsDisabled = (disabled) => {
    downloadBtn.disabled = disabled;
    copyBtn.disabled = disabled;
    viewerBtn.disabled = disabled;
  };
  void ext.permissions
    .contains(tabsPermission)
    .then((has) => {
      hasTabsPermission = !!has;
    })
    .catch(() => {});
  ext.permissions.onAdded?.addListener((added) => {
    if (added?.permissions?.includes("tabs")) hasTabsPermission = true;
  });
  ext.permissions.onRemoved?.addListener((removed) => {
    if (removed?.permissions?.includes("tabs")) hasTabsPermission = false;
  });
  const run = (mode) => async () => {
    if (inFlight) return;
    inFlight = true;
    setButtonsDisabled(true);
    status.textContent = "";
    try {
      if (!hasTabsPermission) {
        // Request optional `tabs` permission synchronously inside the user gesture handler.
        const granted = await ext.permissions.request(tabsPermission).catch(() => false);
        hasTabsPermission = !!granted;
        if (!hasTabsPermission) {
          status.textContent = t("exportTabsDenied");
          return;
        }
      }
      const rawWin = new URLSearchParams(location.search).get("exportWindow");
      const winId = rawWin && /^\d+$/.test(rawWin) ? Number(rawWin) : null;
      let tabs = winId !== null ? await ext.tabs.query({ windowId: winId }).catch(() => []) : [];
      if (!tabs.length) tabs = await ext.tabs.query({ currentWindow: true }).catch(() => []);
      const built = buildTabsKpin(tabs, {
        title: t("exportTabsListTitle"),
        language: textLanguage(),
        version: VERSION,
      });
      if (!built.count) {
        status.textContent = t("exportTabsEmpty");
        return;
      }
      if (built.tooBig) {
        status.textContent = t("exportTabsFileTooBig");
        return;
      }
      if (mode === "viewer") {
        const url = await packTabsViewerUrl(built.json).catch(() => null);
        if (!url) {
          status.textContent = t("exportTabsTooBig");
          return;
        }
        await ext.tabs.create({ url });
        status.textContent = t("exportTabsDone", built.count);
        return;
      }
      if (mode === "copy") {
        await copyTextWithFallback(built.json);
        status.textContent = t("exportTabsCopied", built.count);
        return;
      }
      const blob = new Blob([built.json], { type: "application/vnd.koona.list+json;charset=utf-8" });
      const href = URL.createObjectURL(blob);
      try {
        const link = document.createElement("a");
        link.href = href;
        link.download = built.filename;
        document.body.append(link);
        link.click();
        link.remove();
      } finally {
        setTimeout(() => URL.revokeObjectURL(href), 1000);
      }
      status.textContent = t("exportTabsDone", built.count);
    } catch {
      status.textContent = t("exportTabsFailed");
    } finally {
      inFlight = false;
      setButtonsDisabled(false);
    }
  };
  downloadBtn.addEventListener("click", run("download"));
  copyBtn.addEventListener("click", run("copy"));
  viewerBtn.addEventListener("click", run("viewer"));
}

// The service worker cannot ask the system about motion; this page can.
const motion = matchMedia("(prefers-reduced-motion: reduce)");
const saveMotion = () => ext.storage.local.set({ reducedMotion: motion.matches });
motion.addEventListener("change", () => void saveMotion());
ext.storage.onChanged.addListener((changes) => {
  if (changes.captureQueue) void refreshQueue();
});
translate();
void feedbackSwitches();
shortcutSection();
setupExportTabs();
void saveMotion();
void refreshQueue();
void refreshStatus();
