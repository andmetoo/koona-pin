import { ext, t, textLanguage } from "./ext.js";
import { browserName, captureMessage, failure, shownShortcut, talk } from "./native.js";
import { createQueue } from "./queue.js";
import { onMenuClicked, registerMenu } from "./menu.js";
import { GLYPHS, MARKS, BADGES, PRESS, TONES, drawIcon, frames, parseMark, parseMascot, rest, showMessage } from "./feedback.js";
const alarmName = "koonapin-delivery";
// The app counts a browser as connected while it hears from it within three
// days (NP-016). The app cannot ask the browser, so a hello every half hour
// also tells an app that has just started, or a new library, that the browser
// is here, without any saving. A hello never starts a closed app.
const helloAlarm = "koonapin-hello";
const HELLO_MINUTES = 30;
const ICONS = { 16: "icons/16.png", 32: "icons/32.png" };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Both switches of «After saving» are on unless the user turned them off. */
async function preferences() {
  const { feedback, reducedMotion } = await ext.storage.local.get(["feedback", "reducedMotion"]);
  return { message: feedback?.message !== false, animate: feedback?.animate !== false && !reducedMotion };
}

// The mark and the mascot come from design/brand (the build copies them in).
let artwork;
async function art() {
  artwork ??= Promise.all(
    ["mark.svg", "mascot.svg"].map(async (file) => (await fetch(ext.runtime.getURL(file))).text()),
  ).then(([mark, mascot]) => ({ mark: parseMark(mark), mascot: parseMascot(mascot) }));
  return artwork;
}
const canvas = (size) => new OffscreenCanvas(size, size);

/** One frame of the button: for one tab, or for every tab without its own. */
async function paint(pose, title, tabId) {
  const scope = Number.isInteger(tabId) ? { tabId } : {};
  try {
    const { mark } = await art();
    const imageData = { 16: drawIcon(canvas, mark, 16, pose), 32: drawIcon(canvas, mark, 32, pose) };
    await ext.action.setIcon({ ...scope, imageData });
    if (title) await ext.action.setTitle({ ...scope, title });
  } catch {
    /* A tab may have closed since capture. */
  }
}

// A newer click on the same tab stops the older animation.
const playing = new Map();
async function play(state, title, tabId, animate) {
  const turn = (playing.get(tabId) ?? 0) + 1;
  playing.set(tabId, turn);
  for (const [pose, ms] of frames(state, animate)) {
    if (playing.get(tabId) !== turn) return;
    await paint(pose, title, tabId);
    if (ms) await sleep(ms);
  }
}

// Tabs that show «waiting» for a request: the mark turns to saved when it is
// delivered, unless the tab has loaded another page since (the browser then
// drops the tab's own icon). Kept in session storage across worker restarts.
async function waitingTabs() {
  return (await ext.storage.session.get("waitingTabs")).waitingTabs ?? {};
}
async function markWaiting(tabId, requestId) {
  await ext.storage.session.set({ waitingTabs: { ...(await waitingTabs()), [tabId]: requestId } });
}
async function forgetTab(tabId) {
  const tabs = await waitingTabs();
  if (!(tabId in tabs)) return;
  delete tabs[tabId];
  await ext.storage.session.set({ waitingTabs: tabs });
}

const outcomeState = (result) => (result.outcome === "existing" ? "existing" : "saved");
const stateTitle = (state, error, reading = false) =>
  reading && (state === "saved" || state === "existing")
    ? t("badgeReading")
    : ({ saved: t("badgeSaved"), existing: t("badgeExisting"), queued: error || t("badgeWaiting"), failed: error || t("errorSaveFailed") })[state];

async function updateStatus(queue) {
  if (queue.length) {
    await ext.alarms.create(alarmName, { periodInMinutes: 1 });
    // Tabs without a mark of their own show the clock, or «!» when a link is stuck.
    const blocked = queue.some((item) => item.blocked);
    await paint(rest(blocked ? "failed" : "queued"), t("queueWaiting", queue.length));
  } else {
    await ext.alarms.clear(alarmName);
    await ext.action.setIcon({ path: ICONS }).catch(() => {});
    await ext.action.setTitle({ title: t("actionTitle") }).catch(() => {});
  }
}
const queue = createQueue({
  storage: ext.storage.local,
  changed: updateStatus,
  send: async (item) => {
    const reply = await talk(captureMessage(item));
    if (!reply.ok) return { ok: false, code: reply.code, ...failure(reply) };
    // Only a note for the settings page: the app has the link, so a failed
    // write (Safari's transient «Exceeded storage quota» right after a
    // reinstall, NP-119) must not show it as undelivered.
    await ext.storage.local.set({ lastSaved: new Date().toISOString() }).catch(() => {});
    // `reading`: the app put it in Reading; an app before NP-125 does not say so.
    return { ok: true, bookmark_id: reply.bookmark_id, outcome: reply.outcome, reading: reply.reading === true };
  },
});

/**
 * Sends what waits. Without a click nothing animates (NP-080): a tab still
 * showing «waiting» for a delivered link gets its resting mark.
 */
async function deliver() {
  const results = await queue.flush();
  const tabs = await waitingTabs();
  for (const result of results) {
    const tabId = Number(Object.keys(tabs).find((id) => tabs[id] === result.request_id));
    if (!Number.isInteger(tabId)) continue;
    await forgetTab(tabId);
    const state = outcomeState(result);
    await paint(rest(state), stateTitle(state, undefined, result.reading === true), tabId);
  }
  return results;
}
/** Tells the app this browser is here; a hello never starts a closed app. */
async function hello() {
  const reply = await talk({ type: "hello" });
  await ext.storage.local.set({ lastHello: { at: new Date().toISOString(), reply } });
  return reply;
}
async function initialize() {
  await refreshMenu();
  await ext.alarms.create(helloAlarm, { periodInMinutes: HELLO_MINUTES });
  // Versions before NP-080 wrote badge text; the marks are in the icon now.
  await ext.action.setBadgeText({ text: "" }).catch(() => {});
  await hello();
  const waiting = await queue.list();
  await updateStatus(waiting);
  if (waiting.length) await deliver();
}

/** The message on the page; browser pages refuse scripts, then the button alone answers. */
async function tell(tab, state, reading, offer) {
  const text = {
    saved: [t("messageSavedTitle"), t("messageSavedText")],
    existing: [t("messageExistingTitle"), t("messageExistingText")],
    queued: [t("messageQueuedTitle"), t("messageQueuedText")],
    failed: [t("messageFailedTitle"), t("messageFailedText")],
  }[state];
  // «Save to Reading» (NP-125): what the app confirmed, or what will happen.
  const readingText = {
    saved: [t("messageReadingTitle"), t("messageReadingText")],
    existing: [t("messageReadingExistingTitle"), t("messageExistingText")],
    queued: [t("messageQueuedTitle"), t("messageReadingQueuedText")],
  }[reading ? state : ""];
  try {
    const { mascot } = await art();
    const [injection] = await ext.scripting.executeScript({
      target: { tabId: tab.id },
      func: showMessage,
      args: [
        {
          state,
          title: (readingText ?? text)[0],
          text: (readingText ?? text)[1],
          label: stateTitle(state, undefined, reading),
          edit: offer ? t("editLink") : "",
          offer,
          mascot,
          glyph: GLYPHS[BADGES[MARKS[state]].glyph],
          tones: TONES[state],
          lang: textLanguage(),
        },
      ],
    });
    // Only the page knows whether the system asks for less motion.
    if (typeof injection?.result?.reducedMotion === "boolean")
      await ext.storage.local.set({ reducedMotion: injection.result.reducedMotion });
  } catch {
    /* chrome://, the store, PDF viewer, a closed tab. */
  }
}

/**
 * Saves the tab's page, or a link from its menu. `reading`: «Save to Reading»
 * (NP-125) — the app also puts it in Reading; Inbox rules stay as they are.
 */
async function captureTab(tab, { reading = false } = {}) {
  const prefs = await preferences();
  const tabId = tab.id;
  // The answer belongs to the clicked tab; every tab's icon shows only the queue.
  const onTab = Number.isInteger(tabId);
  if (onTab && prefs.animate) await paint(PRESS, t("badgeSaving"), tabId);
  else if (onTab) await ext.action.setTitle({ tabId, title: t("badgeSaving") }).catch(() => {});
  let state;
  let error;
  let code;
  let item;
  // Shown as Reading only when the app confirmed it: an older app saves the
  // link without it.
  let inReading = reading;
  try {
    item = await queue.enqueue(tab.url || "", tab.title, tabId, { reading });
    const results = await deliver();
    const saved = results.find((result) => result.request_id === item.request_id);
    if (saved) {
      state = outcomeState(saved);
      inReading = reading && saved.reading === true;
      known.set(tab.url, { saved: true, at: Date.now() });
    }
    else {
      const waiting = (await queue.list()).find((row) => row.request_id === item.request_id);
      // Not delivered and not on disk either: it waits only while the worker lives.
      state = waiting?.blocked || !queue.stored() ? "failed" : "queued";
      error = waiting?.error;
      code = waiting?.code;
    }
  } catch (failed) {
    state = "failed";
    error = failed.message;
  }
  if (onTab) {
    if (state === "queued") await markWaiting(tabId, item.request_id);
    else await forgetTab(tabId);
  }
  // Without the app, or with an app that refuses this extension, nothing will
  // ever be delivered: the settings page says why.
  const opensSettings = code === "host_missing" || code === "host_forbidden";
  if (onTab && prefs.message && !opensSettings && /^https?:/.test(tab.url || "")) {
    // «Edit» is for the page itself, once the app has it: not for a link saved from the page's menu.
    const offer = !tab.link && (state === "saved" || state === "existing") ? await offerEdit(tabId, tab.url) : "";
    void tell(tab, state, inReading, offer);
  }
  if (onTab) await play(state, stateTitle(state, error, inReading), tabId, prefs.animate);
  if (opensSettings) await ext.runtime.openOptionsPage();
  return state;
}
// The editor of a saved link opens in a window of its own: a popup of the button would close, with
// everything typed, at the first click outside. Its address waits in storage.session (memory, gone
// with the browser) under the window's key, so it is in no address bar and no history.
const EDITOR = { width: 420, height: 560 };
const EDITOR_KEY = "editor-";
// What «Edit» of one message opens, by the message's own id: a page the Back button brings back may still
// show its message after another page of the same tab was saved.
const OFFER_KEY = "offer-";
/** The id for the message; none when it could not be kept: the link is saved, and the message says so without «Edit». */
async function offerEdit(tab, url) {
  const id = crypto.randomUUID();
  return ext.storage.session.set({ [OFFER_KEY + id]: { tab, url } }).then(() => id, () => "");
}
async function forgetOffers(tabId) {
  const kept = Object.entries(await ext.storage.session.get(null));
  await ext.storage.session.remove(kept.filter(([key, offer]) => key.startsWith(OFFER_KEY) && offer.tab === tabId).map(([key]) => key));
}
/** The editors' addresses again, for a browser that refuses to store them (Safari's «Exceeded storage quota»). */
const openEditors = new Map();
async function keepEditor(key, kept) {
  openEditors.set(key, kept);
  await ext.storage.session.set({ [key]: kept }).catch(() => {});
}
async function forgetEditors(keys) {
  for (const key of keys) openEditors.delete(key);
  await ext.storage.session.remove(keys).catch(() => {});
}
async function editors() {
  const stored = Object.entries(await ext.storage.session.get(null).catch(() => ({}))).filter(([key]) => key.startsWith(EDITOR_KEY));
  return [...new Map([...stored, ...openEditors])];
}
let opening = Promise.resolve();
/** One at a time: a double click must find the window of the first. */
const openEditor = (url) => (opening = opening.then(() => showEditor(url)).catch(console.error));
async function showEditor(url) {
  // A link already being edited: its window comes forward, with what was typed.
  const open = (await editors()).find(([, kept]) => kept.url === url);
  if (Number.isInteger(open?.[1].window) && (await ext.windows.update(open[1].window, { focused: true }).then(() => true, () => false))) {
    // What it shows may be old: «not saved» of a page saved since. No answer comes.
    await ext.runtime.sendMessage({ type: "editor-again", key: open[0] }).catch(() => {});
    return;
  }
  const page = await ext.windows.getLastFocused({ windowTypes: ["normal"] }).catch(() => null);
  const place = Number.isInteger(page?.left) ? { left: Math.round(page.left + (page.width - EDITOR.width) / 2), top: page.top + 80 } : null;
  const key = EDITOR_KEY + crypto.randomUUID();
  await keepEditor(key, { url });
  const editor = { url: ext.runtime.getURL(`editor.html?for=${key}`), type: "popup", ...EDITOR };
  // A place mostly off the screen is refused: then the browser chooses it.
  try {
    const created = await ext.windows.create({ ...editor, ...place }).catch(() => ext.windows.create(editor));
    await keepEditor(key, { url, window: created?.id });
  } catch (error) {
    await forgetEditors([key]);
    throw error;
  }
}
ext.windows.onRemoved.addListener((id) => {
  void editors().then((kept) => forgetEditors(kept.filter(([, { window }]) => window === id).map(([key]) => key)));
});
/** «Edit this link» of the button's menu; a page that is not there says so in the editor. */
const editPage = (tab) => openEditor(tab?.url ?? "");
/**
 * The button saves the page. With «Show that a page is already saved» on, a page that is there opens in
 * the editor instead; asked anew, so a link just deleted in the app is saved again.
 */
async function clicked(tab) {
  if (/^https?:/.test(tab.url || "") && (await knownEnabled())) {
    const reply = await talk({ type: "lookup", url: tab.url });
    if (reply.ok && reply.saved === true) return openEditor(tab.url);
  }
  return captureTab(tab);
}
// Quick search (NP-082, Р-40): the button keeps saving; the shortcut and the
// menu give it the search popup for one opening. Firefox opens a popup only
// inside the handler of the person's action, so nothing is awaited before it.
const SEARCH_COMMAND = "quick-search";
// Safari has action.openPopup, but it answers «Another popup is already open»
// with none open (Safari 27, NP-119): the search opens in a small window
// instead, centred over the page's window near its top and told which tab to
// open links in, since its own tab is not the page. A second press brings back
// the window already open.
const SEARCH_WIDTH = 420;
let searchWindow = null;
async function openSearchWindow() {
  if (searchWindow !== null && (await ext.windows.update(searchWindow, { focused: true }).then(() => true, () => false))) return true;
  const [tab] = await ext.tabs.query({ active: true, lastFocusedWindow: true });
  const from = tab ? `?tab=${tab.id}&window=${tab.windowId}` : "";
  const page = tab ? await ext.windows.get(tab.windowId).catch(() => null) : null;
  const place = page ? { left: Math.round(page.left + (page.width - SEARCH_WIDTH) / 2), top: page.top + 80 } : {};
  const created = await ext.windows.create({ url: ext.runtime.getURL(`search.html${from}`), type: "popup", width: SEARCH_WIDTH, height: 560, ...place });
  searchWindow = created?.id ?? null;
  return true;
}
function openSearch() {
  if (browserName() === "safari") return openSearchWindow().catch(() => false);
  const set = ext.action.setPopup({ popup: "search.html" });
  const opened = ext.action.openPopup();
  return Promise.allSettled([set, opened]).then(async ([, result]) => {
    await ext.action.setPopup({ popup: "" }).catch(() => {});
    return result.status === "fulfilled";
  });
}
// «Save to Reading» (NP-125), Alt+Shift+L: not the app's R, which Chrome keeps
// for itself with Alt+Shift (scripts/build-extension.mjs).
const READING_COMMAND = "save-to-reading";
/** The shortcuts the browser has now, by command; the person may have changed them. */
async function shortcuts() {
  const commands = (await ext.commands?.getAll?.().catch(() => [])) ?? [];
  const of = (name) => shownShortcut(commands.find((command) => command.name === name)?.shortcut ?? "");
  return { shortcut: of(SEARCH_COMMAND), readingShortcut: of(READING_COMMAND) };
}
/**
 * The shortcut saves the active tab: Chrome, Edge and Firefox pass it with
 * the command and grant activeTab for it; Safari is asked for it.
 */
async function saveActiveToReading(tab) {
  const [active] = tab ? [tab] : await ext.tabs.query({ active: true, lastFocusedWindow: true });
  if (active) await captureTab(active, { reading: true });
}
const saveToReading = (target) => captureTab(target, { reading: true });
// Chrome and Edge call it contextMenus; Firefox and Safari, menus.
const menus = ext.menus ?? ext.contextMenus;
// Only Chrome and Edge put «Options» on the button themselves (NP-119).
const ownSettings = ["firefox", "safari"].includes(browserName());
// Only Safari shows the items without the extension's name (#319).
const named = browserName() === "safari";
async function refreshMenu() {
  await registerMenu(menus, { settings: ownSettings, named, exportTabs: !named, ...(await shortcuts()) }).catch(console.error);
}
ext.action.onClicked.addListener(clicked);
ext.commands?.onCommand.addListener((name, tab) => {
  if (name === SEARCH_COMMAND) void openSearch();
  if (name === READING_COMMAND) void saveActiveToReading(tab);
});
ext.commands?.onChanged?.addListener(() => void refreshMenu());
const exportTabs = (tab) => {
  const query = Number.isInteger(tab?.windowId) ? `?exportWindow=${tab.windowId}` : "";
  return ext.tabs.create({ url: ext.runtime.getURL(`options.html${query}#export-tabs`) });
};
menus?.onClicked.addListener((info, tab) =>
  onMenuClicked(info, tab, { openOptions: () => ext.runtime.openOptionsPage(), openSearch, editPage, saveToReading, exportTabs }),
);
// «Show that a page is already saved» (NP-083, Р-41): with the optional tabs
// permission the worker sees each loaded page and asks the app. A closed app
// is not started for it (the host starts it only for what the person asked):
// then there is no mark. Answers are kept a minute, so tab switches and
// reloads do not ask again.
const known = new Map();
const KNOWN_MS = 60_000;
// Pages each tab has moved to: an answer that arrives after the tab moved on
// belongs to the page before and must not mark the new one.
const pages = new Map();
const pageOf = (tabId) => pages.get(tabId) ?? 0;
async function knownEnabled() {
  const { feedback } = await ext.storage.local.get("feedback");
  return feedback?.known === true && (await ext.permissions.contains({ permissions: ["tabs"] }));
}
/** Marks the tab when its page is saved; false only when the app gave no answer. */
async function markKnown(tabId, url) {
  const page = pageOf(tabId);
  if (!/^https?:/.test(url || "") || !(await knownEnabled())) return true;
  let saved = known.get(url);
  if (!saved || Date.now() - saved.at > KNOWN_MS) {
    const reply = await talk({ type: "lookup", url });
    if (!reply.ok) return false;
    saved = { saved: reply.saved === true, at: Date.now() };
    known.set(url, saved);
    if (known.size > 500) known.delete(known.keys().next().value);
  }
  if (saved.saved && pageOf(tabId) === page) await paint(rest("existing"), stateTitle("existing"), tabId);
  return true;
}
// A new page in the tab drops its icon; a later delivery must not mark that page.
ext.tabs.onUpdated.addListener((tabId, change, tab) => {
  if (change.status === "loading" || change.url) pages.set(tabId, pageOf(tabId) + 1);
  if (change.status === "loading") void forgetTab(tabId);
  if (change.status === "complete") void markKnown(tabId, tab?.url);
});
// Turned on: the tabs already open get their marks too. Each lookup starts a
// host process, so a few at a time: dozens at once would crowd the app's
// pipe, and a tab refused there would get no mark. Tabs on the same page
// then find the answer kept.
const LOOKUPS_AT_ONCE = 4;
ext.storage.onChanged.addListener((changes) => {
  const { newValue, oldValue } = changes.feedback ?? {};
  if (!newValue?.known || oldValue?.known) return;
  void ext.tabs.query({}).then((tabs) => {
    const lane = async () => {
      for (let tab = tabs.shift(); tab; tab = tabs.shift())
        // No answer (the app is closed, the host missing): no other tab gets one either.
        if (!(await markKnown(tab.id, tab.url))) tabs.length = 0;
    };
    return Promise.all(Array.from({ length: LOOKUPS_AT_ONCE }, lane));
  });
});
ext.tabs.onRemoved.addListener((tabId) => {
  pages.delete(tabId);
  void forgetTab(tabId);
  void forgetOffers(tabId);
});
ext.runtime.onInstalled.addListener(() => {
  void initialize();
});
ext.runtime.onStartup.addListener(() => {
  void initialize();
});
ext.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === alarmName) void deliver();
  if (alarm.name === helloAlarm) void hello();
});
ext.runtime.onMessage.addListener((message, sender, respond) => {
  // «Edit» in the message on a page: it opens the link offered with that message, and only from its tab.
  if (sender.id === ext.runtime.id && message?.type === "edit" && Number.isInteger(sender.tab?.id)) {
    const key = OFFER_KEY + message.offer;
    void ext.storage.session.get(key).then(({ [key]: offer }) => offer?.tab === sender.tab.id && openEditor(offer.url));
    return;
  }
  if (
    sender.id !== ext.runtime.id ||
    !sender.url?.startsWith(ext.runtime.getURL(""))
  )
    return;
  const handle = async () => {
    switch (message.type) {
      case "queue":
        return { queue: await queue.list() };
      case "remove":
        await queue.remove(message.request_id);
        return { ok: true };
      case "retry":
        await queue.retry();
        await deliver();
        return { ok: true };
      case "status": {
        const reply = await hello();
        const { lastSaved } = await ext.storage.local.get("lastSaved");
        return { reply, lastSaved: lastSaved ?? null };
      }
      // «Edit» on a link the search popup found.
      case "open-editor":
        await openEditor(String(message.url));
        return { ok: true };
      // An editor whose address is not in the storage.
      case "editor-address":
        return { url: (await editors()).find(([key]) => key === message.key)?.[1].url ?? "" };
      default:
        throw new Error(t("errorUnknownAction"));
    }
  };
  handle()
    .then(respond)
    .catch((error) => respond({ error: error.message }));
  return true;
});
// Recreate the alarm after worker restarts: Chrome does not guarantee its persistence.
void queue.list().then(updateStatus).catch(console.error);
// Chrome and Edge change shortcuts on their own page and say nothing: the
// menu takes the current one whenever the worker wakes.
void refreshMenu();
