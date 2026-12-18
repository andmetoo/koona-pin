// Screenshots of the real app on a Mac for koona.app/pin: the debug build (its interface embedded)
// with a data folder of its own, the sample library of scripts/shots/library.json restored into it,
// previews from scripts/shots/previews (Unsplash licence, CREDITS.md there), Chrome connected through
// the real host, feeds and an article of scripts/shots/feeds.json and library.json written as the app
// would have them. WKWebView has no DevTools port to attach to, as WebView2 has for
// site-screenshots.mjs: the app of a test build listens on KOONAPIN_SHOTS_SOCKET (src-tauri/src/shots.rs)
// and this script drives the page through it. The shot is the window itself, `screencapture -l`,
// with its traffic lights and transparent rounded corners. The sync dialog is the browser preview's
// (the built dist/ served outside Tauri, in Chromium): the real one needs a plan and a second computer.
//
//   bun run site:shots:mac   (builds the debug app with its interface embedded first)
//   bun scripts/site-screenshots-macos.mjs --theme dark --view feeds   (only those; each takes a list: light,dark)
//   … --keep   (a failure leaves the test app open for a look, its socket named)
//   bun run store:shots:mac   (the Mac App Store set: --appstore, below)
//
// Writes release/shots/app-en-<theme>-<view>.webp (1920 px wide) and -1280.webp, and the 2× PNGs
// for a look in release/shots/png/. Views: grid, list, reading, feeds, triage, sync, and those of the
// help, shared with site-screenshots.mjs (HELP_VIEWS in scripts/lib/shots.mjs): bundle (three
// bookmarks in the bundle, its capsule), bundle-open (its panel), new-link (New link with a page of
// the sample pasted, its preview, Follow on; the answers from KOONAPIN_SHOTS_PREVIEWS) and settings
// (the first section). Quit your own
// Koona Pin first: only one instance runs per user. Needs Screen Recording for the terminal
// (System Settings → Privacy & Security), and moves the test window to the front while it runs.
//
// --appstore shoots the Mac App Store listing instead (APPSTORE_SET below): a debug build with the
// store feature (`bun scripts/build-test-app.mjs --appstore`: no updater, no assistants, Safari as the
// only browser, no backup folder). Its window keeps the site's 1280 × 800 points (a 1440 × 900 one
// does not fit the visible frame of a 14-inch MacBook's screen, under the menu bar and the Dock) and
// is shot with the system's own shadow, centred on a plain backdrop of 1440 × 900 points: 2880 × 1800
// pixels, App Store Connect's largest Mac size, written without alpha (oxipng) to
// fastlane/screenshots/macos/en-US/NN-name.png for `fastlane deliver`. No caption, as the iPhone set. That build opens no capture
// pipe and no Safari socket (a bare binary embeds no appex), so a sandboxed Koona Pin from the Mac
// App Store or TestFlight may stay open beside it; an unsandboxed one may not.
import { chromium } from "@playwright/test";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import { parseArgs } from "node:util";
import { appBinary, assertNoOtherApp, hello, hostMessage, pipeReady, testPipe } from "./lib/native-host.mjs";
import { root } from "./lib/paths.mjs";
import {
  click, copyOf, demoStorage, feedsSql, dataUrl, HELP_VIEWS, html, label, lit, previews, previewSeed, q, sample, servePreviews, serveDist, SETTLED, shotsDir, shotsOut as out, until, webpEncoder,
} from "./lib/shots.mjs";

if (process.platform !== "darwin") throw new Error("site-screenshots-macos.mjs shoots a Mac window: run it on a Mac");

const VIEWS = ["grid", "list", "reading", "feeds", "triage", "sync", ...Object.keys(HELP_VIEWS)];
/**
 * The Mac App Store set (--appstore): the file (numbered in upload order), the theme, the view. App Store
 * Connect takes one to ten, all of one size of 16:10 (2880 × 1800 here).
 */
const APPSTORE_SET = [
  { file: "01-library", theme: "light", view: "grid" },
  // Read in place: a travel article in the sheet over the library, in the White theme.
  { file: "02-read-in-place", theme: "light", view: "sheet" },
  { file: "03-inbox", theme: "light", view: "triage" },
  // Feeds on a post with a picture that makes one hungry: the light app, for the dark image is 08.
  { file: "04-feeds", theme: "light", view: "feeds-other" },
  { file: "05-new-link", theme: "light", view: "new-link-all" },
  { file: "06-bulk-edit", theme: "light", view: "bulk" },
  { file: "09-search", theme: "light", view: "search" },
  { file: "10-bookmark", theme: "light", view: "editor" },
  // Shot last, out of upload order: the bundle stays filled and the text panel's scroll moves the
  // article's progress, for every view after them. 08 is the set's dark image: Reading mode in the
  // free Dark theme with its text panel.
  { file: "07-bundle", theme: "light", view: "share-list" },
  { file: "08-reading", theme: "light", view: "aa" },
];
/**
 * Candidates for the set (--candidates): every view the store build can show, each shot as the
 * window alone into .test-data/store-shots/<file>.png, for choosing what goes into APPSTORE_SET.
 */
const CANDIDATES = [
  { file: "library", theme: "light", view: "grid" },
  { file: "inbox-pill", theme: "light", view: "inbox-pill" },
  { file: "read-in-place", theme: "light", view: "sheet" },
  { file: "read-in-place-dark", theme: "light", view: "sheet-dark" },
  { file: "reading", theme: "light", view: "reading" },
  { file: "feeds", theme: "dark", view: "feeds" },
  { file: "saved-feeds", theme: "light", view: "saved-feeds" },
  { file: "selection", theme: "light", view: "selection" },
  { file: "bulk", theme: "light", view: "bulk" },
  { file: "search", theme: "light", view: "search" },
  { file: "editor", theme: "light", view: "editor" },
  { file: "tags", theme: "light", view: "tags" },
  { file: "collection", theme: "light", view: "collection" },
  { file: "new-link", theme: "light", view: "new-link-all" },
  { file: "duplicates", theme: "light", view: "duplicates" },
  { file: "link-check", theme: "light", view: "link-check" },
  { file: "reading-queue", theme: "light", view: "reading-queue" },
  { file: "offline", theme: "light", view: "offline" },
  { file: "favorites", theme: "light", view: "favorites" },
  { file: "triage", theme: "light", view: "triage" },
  { file: "inbox-dark", theme: "dark", view: "triage" },
  { file: "library-dark", theme: "dark", view: "grid" },
  { file: "feeds-light", theme: "light", view: "feeds-other" },
  // Last: these change the library (a move, the bundle, the place read to) for the views after them.
  { file: "moved", theme: "light", view: "moved" },
  { file: "share-list", theme: "light", view: "share-list" },
  { file: "aa", theme: "light", view: "aa" },
];
/** Where --candidates writes: beside the test libraries, never committed. */
const CANDIDATES_DIR = path.join(root, ".test-data", "store-shots");
const { values: args } = parseArgs({
  strict: false,
  options: {
    theme: { type: "string", default: "light,dark" },
    view: { type: "string", default: VIEWS.join(",") },
    // After a failure the test app stays open, its socket named, for a look (kill it by its path after).
    keep: { type: "boolean", default: false },
    // The Mac App Store set (APPSTORE_SET) instead of the site's.
    appstore: { type: "boolean", default: false },
    // After the shots the test app stays open, its socket named, for a look.
    hold: { type: "boolean", default: false },
    // With --appstore: the candidates (CANDIDATES) instead of the set.
    candidates: { type: "boolean", default: false },
  },
});
const appstore = args.appstore;
/** The sample: the Mac App Store set's is larger (library.json's `more`). */
const lib = sample(appstore);
const pick = (value, all) => value.split(",").filter((v) => all.includes(v));
const themes = pick(args.theme, ["light", "dark"]);
const views = pick(args.view, VIEWS);

/** The window's inner size in points; the shot is twice that on a Retina screen. */
const SIZE = { width: 1280, height: 800 };
/** The Mac App Store image in points (16:10), the window centred on it; twice that in pixels. */
const STORE = { width: 1440, height: 900 };
/** Where the Mac App Store set goes: fastlane deliver's screenshots folder, English only. */
const appstoreOut = path.join(root, "fastlane", "screenshots", "macos", "en-US");
/** The bookmark grid of the shots: the app's default, the compact grid (`dense`). */
const GRID = "dense";
/**
 * The sample's clock: the newest bookmark and post are from 11:30 today, the rest days and hours
 * before, so every clock time a shot shows is daytime. Before 11:45 that is still to come, and
 * the shots are a day earlier: the newest then reads Yesterday, with the same times.
 */
const ANCHOR = (() => {
  const at = new Date();
  at.setHours(11, 30, 0, 0);
  if (Date.now() < at.getTime() + 15 * 60e3) at.setDate(at.getDate() - 1);
  return at.getTime();
})();
const feeds = JSON.parse(await readFile(path.join(shotsDir, "feeds.json"), "utf8"));
const png = path.join(out, "png");

/** One line to the app's shots socket and its answer, in order. */
class Driver {
  constructor(socket) {
    this.socket = socket;
    this.buffer = "";
    this.waiting = [];
    socket.setEncoding("utf8");
    socket.on("data", (chunk) => {
      this.buffer += chunk;
      let i;
      while ((i = this.buffer.indexOf("\n")) >= 0) {
        const line = this.buffer.slice(0, i);
        this.buffer = this.buffer.slice(i + 1);
        this.waiting.shift()?.resolve(JSON.parse(line));
      }
    });
    socket.on("error", (error) => this.waiting.splice(0).forEach((w) => w.reject(error)));
  }

  static connect(path) {
    return new Promise((resolve, reject) => {
      const socket = net.createConnection(path);
      socket.once("connect", () => resolve(new Driver(socket)));
      socket.once("error", reject);
    });
  }

  send(line) {
    if (line.includes("\n")) throw new Error("One line per command");
    return new Promise((resolve, reject) => {
      this.waiting.push({ resolve, reject });
      this.socket.write(`${line}\n`);
    });
  }

  async #ok(line) {
    const reply = await this.send(line);
    if ("error" in reply) throw new Error(`${line.slice(0, 120)}: ${reply.error}`);
    return reply.ok;
  }

  /** A JavaScript expression in the window; its value as JSON. */
  js = (expression) => this.#ok(oneLine(expression));
  /** A promise in the window, polled: the socket answers promises as `{}`. */
  async await(expression, what = expression.slice(0, 60), ms = 30000) {
    await this.js(`(window.__shot = null, Promise.resolve(${expression}).then((v) => (window.__shot = { v: v ?? null }), (e) => (window.__shot = { e: String(e) })), 0)`);
    let result;
    await until(async () => (result = await this.js("window.__shot")) !== null, what, ms);
    if ("e" in result) throw new Error(`${what}: ${result.e}`);
    return result.v;
  }
  /** Waits until the expression is truthy in the window. */
  until = (expression, what = expression.slice(0, 60), ms = 30000) => until(() => this.js(expression), what, ms);
  sql = (statements) => this.#ok(`!sql ${oneLine(statements)}`);
  rows = (select) => this.#ok(`!rows ${oneLine(select)}`);
  feedsSql = (statements) => this.#ok(`!feeds ${oneLine(statements)}`);
  size = (w, h) => this.#ok(`!size ${w} ${h}`);
  focus = () => this.#ok("!focus");
  close = () => this.socket.end();
}

const oneLine = (text) => text.replace(/\s*\n\s*/g, " ");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** The on-screen window of a process: `[id, x, y, w, h]` (scripts/shots/window.swift). */
function windowOf(pid) {
  const lines = execFileSync("swift", [path.join(shotsDir, "window.swift"), String(pid)], { encoding: "utf8" }).trim().split("\n");
  const windows = lines.filter(Boolean).map((l) => l.split(" ").map(Number));
  // The main window is the largest; a menu or a tooltip is a window too.
  return windows.sort((a, b) => b[3] * b[4] - a[3] * a[4])[0];
}

/**
 * Starts the test app with a fresh data folder, or again on `data`, and connects to its socket; `base`
 * serves the previews.
 */
async function startApp(base, data = path.join(root, ".test-data", `mac-shots-${Date.now()}`)) {
  await mkdir(data, { recursive: true });
  // The answers New link gets for the sample's page and its feed (HELP_VIEWS["new-link"]).
  const seed = path.join(data, "previews.json");
  const answers = previewSeed(base);
  // The store build's WebView loads no http: picture (App Transport Security): the page's is inline.
  if (appstore) for (const link of Object.values(answers.links)) link.metadata.image_url = await dataUrl(path.basename(link.metadata.image_url));
  await writeFile(seed, JSON.stringify(answers));
  // A Unix socket's path holds about 100 bytes: a short one beside the data folders.
  const socket = path.join(root, ".test-data", `shots-${process.pid}.sock`);
  await rm(socket, { force: true });
  const pipe = testPipe("mac");
  const env = { ...process.env, KOONAPIN_DATA_DIR: data, KOONAPIN_PIPE: pipe, KOONAPIN_SHOTS_SOCKET: socket, KOONAPIN_SHOTS_PREVIEWS: seed };
  const app = spawn(appBinary(), [], { env, stdio: "ignore" });
  const exited = new Promise((resolve) => app.once("exit", resolve));
  let driver;
  await until(async () => {
    if (app.exitCode !== null) throw new Error("the app exited");
    driver = await Driver.connect(socket);
    return true;
  }, "the shots socket (a test build? bun run site:shots:mac builds one)");
  await driver.until(`document.readyState === "complete" && !!window.__TAURI_INTERNALS__`, "the page");
  if (appstore) {
    // The store's behaviour comes from the build, not from a setting: a plain test build would show
    // the update row, the assistants and the other browsers.
    if (!(await driver.js("window.__KOONA__?.capabilities?.app_store === true")))
      throw new Error("--appstore needs the store build: bun scripts/build-test-app.mjs --appstore");
  } else {
    // The Mac App Store build opens no capture pipe: its capture is the Safari extension alone.
    await until(() => pipeReady(pipe, env), "the capture pipe");
  }
  return {
    app, driver, data, env, socket,
    async stop() {
      driver.close();
      app.kill();
      await Promise.race([exited, sleep(5000)]);
      await rm(socket, { force: true });
    },
  };
}

/** The ids the app gave the sample's collections, by their place in library.json. */
const collectionIds = [];

/** The sample library, its previews, the feeds and the article to read, as the app keeps them. */
async function fill({ driver, data, env }, base) {
  await driver.await(
    `window.__TAURI_INTERNALS__.invoke("restore_library", { content: ${lit(JSON.stringify(copyOf("https://previews.invalid", ANCHOR, { more: appstore })))}, mode: "replace" })`,
    "the restore",
  );
  // The collections' ids pick their colours (collectionColor): the sync shot's preview uses the same.
  for (const [uid, id] of await driver.rows("SELECT uid, id FROM collections WHERE uid LIKE 'site-collection-%'"))
    collectionIds[Number(uid.slice("site-collection-".length))] = id;
  // The restore drops pictures on local addresses (net_guard): the previews are set after it.
  await driver.sql(
    lib.bookmarks.map((b, i) => `UPDATE bookmarks SET image_url = ${q(`${base}/${b.preview}`)} WHERE uid = 'site-bookmark-${i}';`).join(" "),
  );
  // The library's first run is over: no Welcome over the shots (commands.rs, `welcome_seen`).
  await driver.sql(`INSERT INTO app_settings (key, value) VALUES ('welcome_seen', '1') ON CONFLICT(key) DO UPDATE SET value = excluded.value;`);
  if (appstore) {
    // Safari connected, as its extension's hello leaves it (browsers.rs, `capture_connections`): the
    // test binary embeds no appex to say it, and the store build has no host for the others. The
    // app reads the record at start (capture_server::start): shootApp starts it again after this.
    // Seen and last used this morning, before the sample's newest save (ANCHOR, 11:30).
    const seen = new Date(Math.min(Date.now(), ANCHOR - 25 * 60e3)).toISOString();
    const connections = { browsers: { safari: { last_seen: seen, extension_version: null, protocol: 2 } }, last_capture: { at: seen, browser: "safari" } };
    await driver.sql(`INSERT INTO app_settings (key, value) VALUES ('capture_connections', ${q(JSON.stringify(connections))}) ON CONFLICT(key) DO UPDATE SET value = excluded.value;`);
    // The sample's Inbox came from a browser of the site's shots: in the store's build, from Safari.
    await driver.sql(`UPDATE bookmarks SET source = 'safari' WHERE source IN ('chrome', 'edge', 'firefox');`);
  } else {
    // The sidebar shows Chrome as connected after a hello through the host.
    await hostMessage(hello("chrome"), { env });
  }

  // Feeds: the subscriptions in the library, their posts in the cache as a fetch leaves them,
  // fetched a moment ago and not due again for a month, so the app fetches nothing.
  const now = Date.now();
  const stamp = (ms) => new Date(ms).toISOString();
  const sql = await feedsSql(feeds, { now, anchor: ANCHOR });
  await driver.feedsSql(sql.cache);
  await driver.sql(sql.library);

  // The articles to read: offline copies (offline.rs), so the reader shows them without the web.
  // The first is the newest in Reading, the one Reading mode opens on.
  for (const [k, [i, b]] of [...lib.bookmarks.entries()].filter(([, b]) => b.article).entries()) {
    const a = b.article;
    const [[id]] = await driver.rows(`SELECT id FROM bookmarks WHERE uid = 'site-bookmark-${i}'`);
    const folder = path.join(data, "offline", String(id));
    await mkdir(path.join(folder, "images"), { recursive: true });
    const picture = await readFile(path.join(previews, b.preview));
    await writeFile(path.join(folder, "images", "01.jpg"), picture);
    const body = `<figure><img src="koona-offline:01.jpg" alt=""></figure>\n${html(a.paragraphs)}`;
    await writeFile(path.join(folder, "article.html"), body);
    const words = a.paragraphs.join(" ").split(/\s+/).length;
    const meta = { url: b.url, title: b.title, author: a.author, site: a.site, published: a.published, description: a.description, language: "en", words };
    await writeFile(path.join(folder, "article.json"), JSON.stringify(meta, null, 2));
    await driver.sql(
      `INSERT OR REPLACE INTO offline_copies (bookmark_id, saved_at, url, bytes, images, words) VALUES (${id}, ${q(stamp(now - 2 * 86400e3))}, ${q(b.url)}, ${picture.length + body.length}, 1, ${words});
       UPDATE bookmarks SET reading_at = ${q(stamp(now - 3600e3 - k * 600e3))}, reading_progress = 0 WHERE id = ${id};`,
    );
  }
  // The larger library's link check, done this morning: two pages gone, three moved, the rest open.
  if (appstore) {
    const checked = new Date(ANCHOR - 2 * 3600e3).toISOString();
    const outcome = { 7: ["gone", 404, null], 16: ["gone", 410, null], 4: ["moved", 301, "https://quietlan.org/guides/home-network"], 13: ["moved", 301, "https://leadandink.studio/stories/history-of-type"], 15: ["moved", 308, "https://papermargin.co/notes/paper"] };
    await driver.sql(
      lib.bookmarks
        .map((b, i) => {
          const [kind, status, target] = outcome[i] ?? ["ok", 200, null];
          return `INSERT OR REPLACE INTO link_checks (bookmark_id, url, checked_at, outcome, status, reason, target) SELECT id, url, ${q(checked)}, ${q(kind)}, ${status}, NULL, ${q(target)} FROM bookmarks WHERE uid = 'site-bookmark-${i}';`;
        })
        .join(" "),
    );
  }
  // The test build's WebKit storage outlives a run (~/Library/WebKit/koonapin): nothing of an
  // earlier one (a sort, a dismissed notice) reaches the shots.
  await driver.js("(localStorage.clear(), true)");
}

/**
 * Each view: the section to open after the reload, and what shows it is there. The reading mode and
 * the feed open on their article, the triage on the first card of the inbox; the help's views
 * (HELP_VIEWS, scripts/lib/shots.mjs) start from the grid.
 */
/** The Mac App Store set's search: a title, tags, an address and a note of the sample have it. */
const SEARCH = "home";
/** The sidebar's «All» row (its count after it): the app remembers the section a view left open. */
const ALL_ROW = `(() => { const b = [...document.querySelectorAll("button")].find((b) => b.textContent.trim().replace(/\\d+$/, "").trim() === ${lit(label("nav.allRow"))}); if (!b) return false; b.click(); return true; })()`;
/** A sidebar row by its name, its count after it: a section, a collection, a feed's. */
const ROW = (name) =>
  `(() => { const b = [...document.querySelectorAll("button, [data-collection]")].find((b) => b.textContent.trim().replace(/\\d+$/, "").trim() === ${lit(name)}); if (!b) return false; b.click(); return true; })()`;
/** A button by its accessible name. */
const NAMED = (name) => `(() => { const b = document.querySelector(${lit(`button[aria-label="${name}"]`)}); if (!b) return false; b.click(); return true; })()`;
/** An item of the open menu by the start of its text. */
const ITEM = (text) => `(() => { const m = [...document.querySelectorAll("[role=menuitem]")].find((m) => m.textContent.trim().startsWith(${lit(text)})); if (!m) return false; m.click(); return true; })()`;
/** Cards of the grid by title, selected as ⌘-click selects them. */
const SELECT = (titles) =>
  `(() => { const cards = [...document.querySelectorAll("[data-bookmark-id]")].filter((c) => ${lit(titles)}.includes(c.querySelector("h2")?.textContent.trim())); if (cards.length < ${titles.length}) return false;
    cards.forEach((c) => c.querySelector("h2").dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, metaKey: true }))); return true; })()`;
const SHEET_TITLE = "Night trains across Europe, planned in one evening";
const READ_IN_PLACE = [ALL_ROW, NAMED(label("card.readOf").replace("{{title}}", SHEET_TITLE))];
const READ_IN_PLACE_READY = `[...document.querySelectorAll("[data-reading-sheet] h1")].some((h) => h.textContent === ${lit(SHEET_TITLE)}) && [...document.querySelectorAll("[data-reading-sheet] img")].some((i) => i.complete && i.naturalWidth > 0)`;
/** Five cards in view in the large-card grid, as the bulk edit selects them. */
const BULK = ["Ten principles for good design", "The making of a microchip", "Writing code you can read in a year", "Gradients that don't look muddy", "How small teams make decisions"];
/** The list the Bundle shares: the Recipes collection and three links for the kitchen, named and described. */
const SHARE = {
  title: "Weekend cooking",
  description: "Five dishes for a slow Saturday and Sunday, and three things that make the kitchen nicer to be in.",
  links: ["Pour-over coffee without the fuss", "Handmade mugs and the potters behind them", "Starting herbs from seed on a windowsill"],
};
/** A text field of the bundle panel set as typing sets it. */
const BUNDLE_FIELD = (selector, proto, value) =>
  `(() => { const f = document.querySelector(${lit(`[data-bundle-panel] ${selector}`)}); if (!f) return false; Object.getOwnPropertyDescriptor(${proto}.prototype, "value").set.call(f, ${lit(value)}); f.dispatchEvent(new Event("input", { bubbles: true })); return true; })()`;
const OPEN_BUNDLE = `(() => { if (document.querySelector("[data-bundle-panel]")) return true; document.querySelector("[data-bundle-capsule] > button")?.click(); return false; })()`;
/** The reading mode's article, scrolled down to its text. */
const SCROLL_ARTICLE = `(() => { const e = [...document.querySelectorAll("div.pane-scroll")].find((e) => e.scrollHeight > e.clientHeight + 50); if (!e) return false; e.scrollTop = 660; return true; })()`;
const VIEW_STEPS = {
  grid: { mode: GRID, open: [ALL_ROW], ready: "document.querySelectorAll('[data-bookmark-id] img').length >= 6" },
  list: { mode: "list", open: [], ready: "document.querySelectorAll('[data-bookmark-id]').length >= 10" },
  reading: {
    open: [click(label("nav.reading")), click(label("readingMode.read"), true)],
    ready: `[...document.querySelectorAll("h1")].some((h) => h.textContent === ${lit(lib.bookmarks.find((b) => b.article).title)}) && [...document.querySelectorAll("article img, img")].some((i) => i.src.startsWith("data:") && i.complete)`,
  },
  feeds: {
    // The Feeds mode opens on All feeds, the post of feeds.last open.
    open: [],
    ready: `[...document.querySelectorAll("h1, h2")].some((h) => h.textContent === ${lit(feeds.posts[feeds.open].title)})`,
  },
  triage: {
    open: [click(label("nav.inbox")), `(document.querySelector(".inbox-pill-sort")?.click(), true)`],
    ready: `!!document.querySelector("[data-triage-card] img")`,
  },
  // The Mac App Store set's own (APPSTORE_SET). Search: a query typed into the toolbar's field.
  search: {
    // The list: a match's tag and address show beside its title, so the reason it matched is in view.
    mode: "list",
    open: [
      ALL_ROW,
      `(() => { const i = document.querySelector(${lit(`input[aria-label="${label("toolbar.searchLabel")}"]`)}); if (!i) return false; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(i, ${lit(SEARCH)}); i.dispatchEvent(new Event("input", { bubbles: true })); return true; })()`,
    ],
    ready: `document.querySelectorAll("[data-bookmark-id]").length > 0 && document.querySelectorAll("[data-bookmark-id]").length < ${lib.bookmarks.length}`,
  },
  // Candidates for the Mac App Store set (CANDIDATES).
  bulk: {
    mode: "grid",
    open: [ALL_ROW, SELECT(BULK), `document.querySelectorAll("[data-bookmark-id][data-selected]").length === ${BULK.length}`, NAMED(label("selection.move"))],
    ready: `[...document.querySelectorAll("[role=menuitem]")].length > 3`,
  },
  // Several cards ticked: the selection bar with its actions.
  selection: {
    open: [ALL_ROW, SELECT(BULK)],
    ready: `document.querySelectorAll("[data-bookmark-id][data-selected]").length === ${BULK.length} && !!document.querySelector(${lit(`[aria-label="${label("selection.label")}"]`)})`,
  },
  // The Inbox section: its pill (the count, how long sorting takes, Sort) over the new links.
  "inbox-pill": {
    open: [click(label("nav.inbox"))],
    ready: `!!document.querySelector(".inbox-pill") && document.querySelectorAll("[data-bookmark-id] img").length >= 3`,
  },
  // The Reading queue in large cards: progress, the offline copies.
  "reading-queue": {
    mode: "grid",
    open: [ROW(label("nav.reading"))],
    ready: `document.querySelectorAll("[data-bookmark-id] img").length >= 4`,
  },
  // The Offline section: the pages kept to read without the web.
  offline: {
    mode: "grid",
    open: [ROW(label("nav.offline"))],
    ready: `document.querySelectorAll("[data-bookmark-id] img").length >= 3`,
  },
  moved: {
    open: [ALL_ROW, SELECT(BULK), `document.querySelectorAll("[data-bookmark-id][data-selected]").length === ${BULK.length}`, NAMED(label("selection.move")), ITEM("Inspiration")],
    ready: `document.body.textContent.includes("moved to")`,
  },
  aa: {
    storage: { readerTheme: "dark" },
    open: [click(label("nav.reading")), click(label("readingMode.read"), true), `(() => { const b = document.querySelector("[data-reader-aa]"); if (!b) return false; b.click(); return true; })()`, SCROLL_ARTICLE],
    ready: `!!document.querySelector("[data-reader-panel]")`,
  },
  editor: {
    open: [ROW("Travel"), NAMED(label("card.actions").replace("{{title}}", "Mountain huts you can walk to")), ITEM(label("card.edit"))],
    ready: `!!document.querySelector(${lit(`[aria-label="${label("editor.close")}"]`)})`,
  },
  tags: {
    mode: "grid",
    storage: { "sidebar.tags": "open", "sidebar.collections": "folded" },
    open: [ALL_ROW, `(() => { const b = [...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "recipe"); if (!b) return false; b.click(); return true; })()`],
    ready: `document.querySelectorAll("[data-bookmark-id]").length >= 4 && document.querySelectorAll("[data-bookmark-id]").length < 10`,
  },
  collection: {
    mode: "grid",
    open: [ROW("Home & kitchen")],
    ready: "document.querySelectorAll('[data-bookmark-id] img').length >= 6",
  },
  duplicates: {
    open: [NAMED(label("toolbar.more")), ITEM(label("more.duplicates"))],
    ready: `document.querySelectorAll("[data-duplicate-group]").length >= 2`,
  },
  "link-check": {
    open: [ROW(label("nav.links"))],
    ready: `[...document.querySelectorAll("h2")].some((h) => h.textContent.trim() === ${lit(label("links.group_moved"))})`,
  },
  "share-list": {
    // A list to share: the bundle emptied (it outlives a reload), three kitchen links added from a
    // selection, the Recipes collection from the panel, a title and a description; the library behind.
    open: [
      OPEN_BUNDLE,
      `(() => { if (document.querySelectorAll("[data-bundle-panel] [data-bundle-row]").length) [...document.querySelectorAll("[data-bundle-panel] button")].find((b) => b.textContent.trim() === ${lit(label("bundle.clear"))})?.click(); return true; })()`,
      `!document.querySelector("[data-bundle-panel] [data-bundle-row]")`,
      NAMED(label("bundle.close")),
      ROW("Home & kitchen"),
      SELECT(SHARE.links),
      `document.querySelectorAll("[data-bookmark-id][data-selected]").length === ${SHARE.links.length}`,
      NAMED(label("selection.export")),
      ITEM(label("bundle.addToBundle")),
      NAMED(label("selection.clear")),
      `document.querySelector("[data-bundle-count]")?.textContent.trim() === "${SHARE.links.length}"`,
      ROW("Recipes"),
      OPEN_BUNDLE,
      `(() => { const b = [...document.querySelectorAll("[data-bundle-panel] button")].find((b) => b.textContent.trim().startsWith("Add Recipes")); if (!b) return false; b.click(); return true; })()`,
      `document.querySelectorAll("[data-bundle-panel] [data-bundle-row]").length === ${SHARE.links.length + 5}`,
      BUNDLE_FIELD("header input", "HTMLInputElement", SHARE.title),
      `(() => { const b = [...document.querySelectorAll("[data-bundle-panel] button[aria-expanded]")].find((b) => b.textContent.trim() === ${lit(label("bundle.addDetails"))}); if (!b) return false; if (b.getAttribute("aria-expanded") !== "true") b.click(); return true; })()`,
      BUNDLE_FIELD(`textarea[aria-label="${label("bundle.description")}"]`, "HTMLTextAreaElement", SHARE.description),
      // Folded again: the fields would push the links out of the panel.
      `(() => { const b = [...document.querySelectorAll("[data-bundle-panel] button[aria-expanded]")].find((b) => b.textContent.trim() === ${lit(label("bundle.addDetails"))}); if (!b) return false; if (b.getAttribute("aria-expanded") === "true") b.click(); return b.getAttribute("aria-expanded") === "false"; })()`,
      // The whole library behind the panel, not the collection's five cards.
      ALL_ROW,
      OPEN_BUNDLE,
    ],
    ready: `document.querySelectorAll("[data-bundle-panel] [data-bundle-row]").length === ${SHARE.links.length + 5} && document.querySelector("[data-bundle-panel] header input")?.value === ${lit(SHARE.title)} && document.querySelectorAll("[data-bookmark-id]").length > 10`,
  },
  // New link from the whole library, its grid behind the dialog.
  "new-link-all": { open: [ALL_ROW, ...HELP_VIEWS["new-link"].open], ready: HELP_VIEWS["new-link"].ready },
  "saved-feeds": {
    mode: "grid",
    storage: { mode: "feeds", "sidebar.feeds": "open", "sidebar.collections": "folded" },
    open: [ROW(label("feeds.savedFromFeeds"))],
    ready: `document.querySelectorAll("[data-bookmark-id]").length >= 6`,
  },
  "feeds-other": {
    storage: { mode: "feeds", "sidebar.feeds": "open", "sidebar.collections": "folded", "feeds.last": JSON.stringify({ feed: null, item: 3 }) },
    open: [],
    ready: `[...document.querySelectorAll("h1, h2")].some((h) => h.textContent === ${lit(feeds.posts[2].title)})`,
  },
  favorites: {
    mode: "list",
    open: [ROW(label("nav.favorites"))],
    ready: `document.querySelectorAll("[data-bookmark-id]").length >= 6`,
  },
  // Read in place: the reading sheet over the dimmed library, a travel article's offline copy (Reading
  // mode opens another article).
  sheet: { open: READ_IN_PLACE, ready: READ_IN_PLACE_READY },
  "sheet-dark": { storage: { readerTheme: "dark" }, open: READ_IN_PLACE, ready: READ_IN_PLACE_READY },
  ...HELP_VIEWS,
};

/** What keeps the page from settling, for the error when it never does. */
const UNSETTLED = `JSON.stringify({
  fonts: document.fonts.status,
  images: [...document.images].filter((i) => { const r = i.getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight && r.width > 0 && !(i.complete && i.naturalWidth > 0); }).map((i) => i.src.slice(0, 80)),
  animations: document.getAnimations().filter((a) => a.playState === "running").map((a) => (a.animationName ?? a.transitionProperty ?? "?") + " " + (a.effect?.target?.className ?? "")),
})`;

/** Waits until the page settles; says what it waits for when it never does. */
async function settled(driver, what) {
  try {
    await driver.until(SETTLED, what, 15000);
  } catch (error) {
    throw new Error(`${error.message}: ${await driver.js(UNSETTLED)}`);
  }
}

/** Opens a view of the app in a theme, from a reload, and leaves it ready for the shot. */
async function show(driver, theme, view) {
  const steps = VIEW_STEPS[view];
  // In front from the start: WebKit holds a covered window's animations, and the page would never settle.
  await driver.focus();
  await driver.until(`document.visibilityState === "visible"`, "the window uncovered (another window over it?)");
  const storage = {
    language: "en",
    theme,
    view: steps.mode ?? GRID,
    // The import offer of a new library (NP-117) is closed: the shots show the library itself.
    importBanner: "done",
    // A sidebar of 800 points fits the feeds or the collections: the feeds open on the Feeds page.
    "sidebar.feeds": view === "feeds" ? "open" : "folded",
    "sidebar.collections": view === "feeds" ? "folded" : "open",
    "sidebar.tags": "folded",
    // The cache is new: its posts' ids follow feeds.json's order from 1.
    "feeds.last": JSON.stringify({ feed: null, item: feeds.open + 1 }),
    // The window's mode (2.24.0) is remembered: Feeds for its view, Bookmarks for every other.
    mode: view === "feeds" ? "feeds" : "bookmarks",
    // The reading mode's look (readerLook.ts) outlives a reload: White unless the view asks, and
    // Dark for the site's reading view of the dark theme (the README's third shot).
    readerTheme: !appstore && theme === "dark" && view === "reading" ? "dark" : "white",
    ...steps.storage,
  };
  await driver.js(`(Object.entries(${lit(storage)}).forEach(([k, v]) => localStorage.setItem("koonapin." + k, v)), location.reload(), true)`);
  await sleep(300);
  await driver.until(`document.readyState === "complete" && document.querySelectorAll("[data-bookmark-id], [data-feed-item]").length > 0`, "the library or the feeds after a reload");
  // Opened once, the notifications are read: the bell has no badge.
  await driver.until(`(() => { const bell = document.querySelector("[data-notification-bell]"); if (!/\\d/.test(bell.textContent)) return true; bell.click(); setTimeout(() => bell.click(), 200); return false; })()`, "the bell read");
  // The store build's sidebar has its Supporter row once the plan is known: in every shot, or in none.
  if (appstore) await driver.until(`!!document.querySelector("[data-plan-row]")`, "the Supporter row of the sidebar");
  for (const step of steps.open) {
    await driver.until(step, step.slice(0, 80));
    await sleep(250);
  }
  await driver.until(steps.ready, `the ${view} view`);
  await settled(driver, `the ${view} view settled`);
  // The window is a real one: the system's pointer resting over it would leave a card in its hover
  // state. Nothing reacts to the pointer while the shot is taken, and nothing keeps the focus.
  await driver.js(`(document.documentElement.style.setProperty("pointer-events", "none", "important"), document.activeElement instanceof HTMLElement && document.activeElement.blur(), true)`);
  await driver.focus();
  await sleep(400);
  await settled(driver, `the ${view} view settled`);
}

/**
 * The window as the system draws it: `screencapture` of its window id, 2× on a Retina screen. The
 * system may keep another app in front, and an inactive window has grey traffic lights: it is brought
 * forward and shot again until they are lit.
 */
async function capture({ app, driver }, file, page, { shadow = false } = {}) {
  for (let attempt = 1; ; attempt++) {
    await driver.focus();
    await driver.until("document.hasFocus()", "the window in front", 5000).catch(() => {});
    await sleep(300);
    const [id] = windowOf(app.pid);
    // `shadow`: with the system's shadow around it (the store's set), else the window alone (-o).
    execFileSync("screencapture", ["-x", ...(shadow ? [] : ["-o"]), "-l", String(id), file]);
    const shot = await readFile(file);
    if ((await litLights(page, shot)) === 3) return shot;
    if (attempt === 5) throw new Error("The test window never came to the front: its traffic lights stay grey. Click it, or leave the Mac alone while the script runs.");
    await sleep(1000);
  }
}

async function save(name, shot, encode) {
  await writeFile(path.join(png, `${name}.png`), shot);
  await writeFile(path.join(out, `${name}.webp`), await encode(shot, { width: 1920 }));
  await writeFile(path.join(out, `${name}-1280.webp`), await encode(shot, { width: 1280 }));
  console.log(`${name}.webp`);
}

/** The plain backdrop the window lies on in the store's set, by theme. */
// The dark one lighter than the dark window, so its edge and shadow still show.
const BACKDROP = { light: "#e6e3de", dark: "#4a494d" };

/**
 * One image of the Mac App Store set: the window's shot with the system's shadow, the window itself
 * centred on a plain backdrop of its theme, exactly 2880 × 1800, written as PNG without an alpha
 * channel (App Store Connect refuses one; oxipng drops it without changing a pixel, as
 * scripts/appstore-shots.mjs does for the iPhone's). The window's place inside the shadowed shot is
 * where its pixels turn opaque: the middle column from the top, the middle row from the left.
 */
async function saveStore(file, shot, page) {
  const theme = APPSTORE_SET.find((s) => s.file === file).theme;
  const b64 = await page.evaluate(
    async ([src, store, size, fill]) => {
      const img = new Image();
      img.src = src;
      await img.decode();
      const source = Object.assign(document.createElement("canvas"), { width: img.width, height: img.height }).getContext("2d");
      source.drawImage(img, 0, 0);
      const { data } = source.getImageData(0, 0, img.width, img.height);
      const alpha = (x, y) => data[(y * img.width + x) * 4 + 3];
      let top = 0;
      while (top < img.height && alpha(img.width >> 1, top) < 255) top++;
      let left = 0;
      while (left < img.width && alpha(left, img.height >> 1) < 255) left++;
      const [w, h] = [store.width * 2, store.height * 2];
      const inner = [size.width * 2, size.height * 2];
      if (img.width - 2 * left !== inner[0]) throw new Error(`the window in the shot is ${img.width - 2 * left} pixels wide, not ${inner[0]}`);
      const canvas = Object.assign(document.createElement("canvas"), { width: w, height: h });
      const context = canvas.getContext("2d");
      context.fillStyle = fill;
      context.fillRect(0, 0, w, h);
      context.drawImage(img, (w - inner[0]) / 2 - left, (h - inner[1]) / 2 - top);
      return canvas.toDataURL("image/png").split(",")[1];
    },
    [`data:image/png;base64,${shot.toString("base64")}`, STORE, SIZE, BACKDROP[theme]],
  );
  await mkdir(appstoreOut, { recursive: true });
  const target = path.join(appstoreOut, `${file}.png`);
  await writeFile(target, Buffer.from(b64, "base64"));
  execFileSync("oxipng", ["-q", "-o", "2", "--strip", "safe", target]);
  console.log(path.relative(root, target));
}

/** The app's views in each theme; the first PNG of each theme is kept as the sync shot's frame. */
async function shootApp(base, encode, frames, page) {
  let app = await startApp(base);
  let failed = true;
  try {
    await fill(app, base);
    if (appstore) {
      await app.stop();
      // The picture cache (thumbs.rs) has the previews' local addresses as misses: net_guard refuses
      // them, and a miss shows a letter card after a restart. Instead it holds the pictures, as on a
      // Mac that saved those links: `thumbs/<aa>/<sha256 of the address>.jpg`, at most 640 px wide.
      const thumbs = path.join(app.data, "thumbs");
      await rm(thumbs, { recursive: true, force: true });
      for (const file of (await readdir(previews)).filter((f) => f.endsWith(".jpg"))) {
        const key = createHash("sha256").update(`${base}/${file}`).digest("hex");
        await mkdir(path.join(thumbs, key.slice(0, 2)), { recursive: true });
        execFileSync("sips", ["-s", "format", "jpeg", "--resampleWidth", "640", path.join(previews, file), "--out", path.join(thumbs, key.slice(0, 2), `${key}.jpg`)], { stdio: "ignore" });
      }
      app = await startApp(base, app.data);
    }
    await app.driver.size(SIZE.width, SIZE.height);
    await app.driver.until(`innerWidth === ${SIZE.width} && innerHeight === ${SIZE.height}`, "the window's size");
    if (appstore) {
      const only = args.view === VIEWS.join(",") ? null : args.view.split(",");
      for (const { file, theme, view } of args.candidates ? CANDIDATES : APPSTORE_SET) {
        if (only && !only.includes(file) && !only.includes(view)) continue;
        if (args.candidates) {
          // A candidate that will not show is reported, and the others are still shot.
          try {
            await show(app.driver, theme, view);
            await mkdir(CANDIDATES_DIR, { recursive: true });
            await capture(app, path.join(CANDIDATES_DIR, `${file}.png`), page);
            console.log(path.relative(root, path.join(CANDIDATES_DIR, `${file}.png`)));
          } catch (error) {
            console.error(`candidate ${file}: ${error.message}`);
          }
          continue;
        }
        await show(app.driver, theme, view);
        await saveStore(file, await capture(app, path.join(png, `${file}.png`), page, { shadow: true }), page);
      }
      failed = false;
      return;
    }
    for (const theme of themes) {
      const list = views.filter((v) => v !== "sync");
      if (views.includes("sync") && !list.length) list.push("grid");
      for (const view of list) {
        await show(app.driver, theme, view);
        const name = `app-en-${theme}-${view}`;
        const shot = await capture(app, path.join(png, `${name}.png`), page);
        frames[theme] ??= shot;
        if (views.includes(view)) await save(name, shot, encode);
      }
    }
    failed = false;
  } finally {
    if ((failed && args.keep) || args.hold) {
      // The socket serves one client at a time: let go of it, for a look from another.
      app.driver.close();
      console.error(`${args.hold ? "--hold" : "--keep"}: the app runs, pid ${app.app.pid}, socket ${app.socket}`);
    } else await app.stop();
  }
}

/**
 * The sync dialog, from the browser preview: the real one needs a plan and a second computer. The
 * preview lays the window out as on a Mac (`native_frame`), in WebKit at the window's size; the
 * real window's frame of the same theme gives it the traffic lights and the rounded corners.
 */
async function shootSync(base, encode, frames, encoderPage) {
  const { server, url } = await serveDist();
  const browser = await chromium.launch();
  try {
    const storage = await demoStorage(base, { anchor: ANCHOR, feeds, collectionIds });
    for (const theme of themes) {
      const page = await browser.newPage({ viewport: SIZE, deviceScaleFactor: 2, colorScheme: theme, locale: "en-US" });
      await page.addInitScript((entries) => {
        if (sessionStorage.getItem("shots")) return;
        sessionStorage.setItem("shots", "1");
        localStorage.clear();
        for (const [k, v] of entries) localStorage.setItem(k, v);
      }, Object.entries({
        ...storage,
        "koonapin.language": "en",
        "koonapin.theme": theme,
        "koonapin.view": GRID,
        "koonapin.importBanner": "done",
        "koonapin.sidebar.feeds": "folded",
        "koonapin.sidebar.collections": "open",
        "koonapin.sidebar.tags": "folded",
        "koonapin.notifications.seen": "[]",
        // This computer is Home iMac, the main one of three; a Supporter plan.
        "koonapin.demo.sync": "on",
        "koonapin.demo.supporter": "supporter",
        "koonapin.demo.capture": "connected",
        "koonapin.demo.desktop": JSON.stringify({ native_frame: true, linux: false, left: [], right: [], tray: true, appimage: false }),
      }));
      await page.goto(url);
      await page.locator("[data-bookmark-id] img").first().waitFor();
      // The room the app keeps for the traffic lights in a Mac window (WindowBar.tsx: Tauri only).
      await page.evaluate(() => (document.documentElement.dataset.macFrame = ""));
      // Read once, the notifications leave no badge.
      const bell = page.locator("[data-notification-bell]");
      if (/\d/.test(await bell.textContent())) {
        await bell.click();
        await page.keyboard.press("Escape");
      }
      // The Supporter row of the sidebar → the plan → its perk «Sync»: the dialog opens over the library.
      await page.locator("[data-plan-row]").click();
      await page.locator("li", { hasText: label("supporter.perk.sync") }).getByRole("button").click();
      await page.locator("[data-sync-hub]").waitFor();
      await page.waitForFunction(SETTLED);
      await page.mouse.move(SIZE.width / 2, 2);
      await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
      const shot = await page.screenshot({ scale: "device" });
      const frame = frames[theme];
      const name = `app-en-${theme}-sync`;
      await save(name, await framed(shot, frame, encoderPage), encode);
      await page.close();
    }
  } finally {
    await browser.close();
    server.close();
  }
}

/**
 * Defines `trafficLights(image)` in the encoder's page: the boxes of the coloured clusters in the top
 * left corner of a window's shot. An active window has three; an inactive one's are grey: none.
 */
async function defineLights(page) {
  await page.evaluate(() => {
    window.trafficLights = (image) => {
      // A shot with the system's shadow: the window starts where its pixels turn opaque.
      const whole = Object.assign(document.createElement("canvas"), { width: image.width, height: image.height }).getContext("2d");
      whole.drawImage(image, 0, 0);
      const opaque = (x, y) => whole.getImageData(x, y, 1, 1).data[3] === 255;
      let top = 0;
      while (top < image.height - 1 && !opaque(image.width >> 1, top)) top++;
      let left = 0;
      while (left < image.width - 1 && !opaque(left, image.height >> 1)) left++;
      const corner = Object.assign(document.createElement("canvas"), { width: 240, height: 120 }).getContext("2d");
      corner.drawImage(image, -left, -top);
      const { data } = corner.getImageData(0, 0, 240, 120);
      const lights = [];
      for (let x = 0; x < 240; x++)
        for (let y = 0; y < 120; y++) {
          const [r, g, b, alpha] = data.slice((y * 240 + x) * 4, (y * 240 + x) * 4 + 4);
          if (alpha < 200 || Math.max(r, g, b) - Math.min(r, g, b) < 80) continue;
          const light = lights.find((l) => x - l.x1 < 6);
          if (light) Object.assign(light, { x1: x, y0: Math.min(light.y0, y), y1: Math.max(light.y1, y) });
          else lights.push({ x0: x, x1: x, y0: y, y1: y });
        }
      return lights;
    };
  });
}

/** How many traffic lights of a shot are lit: 3 when the window was the active one. */
const litLights = (page, png) =>
  page.evaluate(async (src) => {
    const img = new Image();
    img.src = src;
    await img.decode();
    return window.trafficLights(img).length;
  }, `data:image/png;base64,${png.toString("base64")}`);

/**
 * The preview's shot inside the real window's frame: the traffic lights' corner of the real window
 * of the same theme over it, and the real window's alpha, so its corners are rounded the same way.
 */
async function framed(shot, frame, page) {
  const b64 = await page.evaluate(
    async ([shot, frame]) => {
      const load = async (src) => {
        const img = new Image();
        img.src = src;
        await img.decode();
        return img;
      };
      const [a, b] = await Promise.all([load(shot), load(frame)]);
      const canvas = Object.assign(document.createElement("canvas"), { width: b.width, height: b.height });
      const context = canvas.getContext("2d");
      // The real window's corners: its pixels as a mask.
      context.drawImage(b, 0, 0);
      context.globalCompositeOperation = "source-in";
      context.drawImage(a, 0, 0, b.width, b.height);
      // The traffic lights, from the real window (the preview leaves their place empty): each the
      // circle around a cluster of coloured pixels in its top left corner, over the dialog's veil too.
      const lights = window.trafficLights(b);
      context.globalCompositeOperation = "source-over";
      context.save();
      context.beginPath();
      for (const l of lights) {
        const r = Math.max(l.x1 - l.x0, l.y1 - l.y0) / 2 + 1;
        context.moveTo((l.x0 + l.x1) / 2 + r, (l.y0 + l.y1) / 2);
        context.arc((l.x0 + l.x1) / 2, (l.y0 + l.y1) / 2, r, 0, Math.PI * 2);
      }
      context.clip();
      context.drawImage(b, 0, 0);
      context.restore();
      return canvas.toDataURL("image/png").split(",")[1];
    },
    [`data:image/png;base64,${shot.toString("base64")}`, `data:image/png;base64,${frame.toString("base64")}`],
  );
  return Buffer.from(b64, "base64");
}

assertNoOtherApp({ sandboxed: appstore });
// A display gone to sleep stops WebKit's animations, and the page would never settle: awake while this runs.
spawn("caffeinate", ["-d", "-u", "-w", String(process.pid)], { stdio: "ignore" }).unref();
await mkdir(png, { recursive: true });
const { server, base } = await servePreviews();
const webp = await webpEncoder({ smooth: true });
await defineLights(webp.page);
/** The real window in each theme: the sync shot borrows its frame. */
const frames = {};
try {
  if (appstore) await shootApp(base, webp.encode, frames, webp.page);
  else if (views.length) await shootApp(base, webp.encode, frames, webp.page);
  if (!appstore && views.includes("sync")) await shootSync(base, webp.encode, frames, webp.page);
} finally {
  await webp.close();
  server.close();
}
