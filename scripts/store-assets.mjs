// Store listing images (NP-017, NP-046): four screenshots at 1280×800 in English, made of the
// real extension connected to a test Koona Pin through the real host — the note after a save on an article,
// the editor of the saved link, the quick search over the library, the app's library (the site's
// screenshot) — plus the promo tile (440×280) and the Edge logo (300×300). Writes extension/store/en/ and the logo beside it.
//
//   bun scripts/store-assets.mjs
// On Windows or a Mac. Koona Pin must be closed: one instance per user, the test app would hand over to it.
// The library screenshot is the site's: bun run site:shots (Windows) or site:shots:mac first.
import { chromium } from "@playwright/test";
import { execFileSync, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { appendFile, cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { buildExtension } from "./build-extension.mjs";
import { appBinary, assertNoOtherApp, hostBinary, hostMessage, pipeReady, startedSince, testPipe } from "./lib/native-host.mjs";
import { release } from "./lib/paths.mjs";

assertNoOtherApp();

const windows = process.platform === "win32";
const HOST = "app.koona.pin.test";
const KEY = `HKCU\\Software\\Chromium\\NativeMessagingHosts\\${HOST}`;
const out = path.resolve("extension/store");
const en = path.join(out, "en");
const directory = path.resolve(".test-data", `store-assets-${Date.now()}`);
await mkdir(directory, { recursive: true });
const built = await buildExtension({ log: () => {} });
const extension = path.join(directory, "unpacked-extension");
await cp(built.unpacked.chrome, extension, { recursive: true });
// Test hooks: a save without a click, and the note's code and arguments instead of injecting it — the
// note is then drawn by the same function on the demo article.
await appendFile(
  path.join(extension, "worker.js"),
  `
globalThis.__captureForTest = captureTab;
globalThis.__noteForTest = async (state) => {
  let note;
  const inject = ext.scripting.executeScript;
  ext.scripting.executeScript = async ({ func, args }) => { note = { source: func.toString(), args }; return []; };
  try { await tell({ id: 1 }, state, false, "store"); } finally { ext.scripting.executeScript = inject; }
  return note;
};
`,
);
const version = path.join(extension, "version.js");
await writeFile(version, (await readFile(version, "utf8")).replace('"app.koona.pin"', JSON.stringify(HOST)));
const manifest = path.join(directory, `${HOST}.json`);
await writeFile(
  manifest,
  JSON.stringify({
    name: HOST,
    description: "Koona Pin test",
    path: hostBinary(),
    type: "stdio",
    allowed_origins: [`chrome-extension://${built.devId}/`],
  }),
);
// Chrome finds the host through the registry on Windows; on a Mac, in the profile's own
// NativeMessagingHosts folder.
const profile = path.join(directory, "profile");
if (windows) execFileSync("reg", ["add", KEY, "/ve", "/t", "REG_SZ", "/d", manifest, "/f"], { stdio: "ignore" });
else {
  await mkdir(path.join(profile, "NativeMessagingHosts"), { recursive: true });
  await cp(manifest, path.join(profile, "NativeMessagingHosts", `${HOST}.json`));
}

const env = {
  ...process.env,
  KOONAPIN_DATA_DIR: directory,
  WEBVIEW2_USER_DATA_FOLDER: path.join(directory, "webview"),
  KOONAPIN_PIPE: testPipe("store"),
};
const apps = startedSince();
// The host starts the app on a save; on a Mac only an app inside its bundle, so the test build is
// started here, on the run's own pipe, and the host finds it running.
const macApp = windows ? null : spawn(appBinary(), [], { env, stdio: "ignore" });
if (macApp)
  for (const end = Date.now() + 60000; !(await pipeReady(env.KOONAPIN_PIPE, env)); ) {
    if (Date.now() > end) throw new Error("The test app did not open its pipe");
    await new Promise((r) => setTimeout(r, 300));
  }

const font = async (name) =>
  `data:font/woff2;base64,${(await readFile(path.join(built.unpacked.chrome, "fonts", name))).toString("base64")}`;
const [latin, cyrillic] = [await font("onest-latin-wght-normal.woff2"), await font("onest-cyrillic-wght-normal.woff2")];
const fontFace = `
  @font-face { font-family: Onest; src: url("${latin}") format("woff2"); font-weight: 100 900; }
  @font-face { font-family: Onest; src: url("${cyrillic}") format("woff2"); font-weight: 100 900; unicode-range: U+0400-04FF; }
  * { margin: 0; box-sizing: border-box; }
  body { font-family: Onest, sans-serif; }`;

/** What is in the library before the shots, and the article the note appears on. */
const content = {
  links: [
    ["https://blog.example/how-rust-compiles-generics", "How Rust compiles generics"],
    ["https://design.example/grids", "Grids that hold up on every screen"],
    ["https://notes.example/sqlite-wal", "SQLite WAL mode, explained"],
    ["https://kitchen.example/sourdough", "A sourdough starter in five days"],
    ["https://travel.example/lisbon", "Three quiet days in Lisbon"],
    ["https://docs.example/rust-traits", "Rust traits and generic bounds"],
    ["https://news.example/webgpu", "WebGPU arrives in every browser"],
    ["https://blog.example/rust-async", "Async Rust without the confusion"],
    ["https://learn.example/rust-iterators", "Rust iterators you will use every day"],
    ["https://blog.example/rust-errors", "Error handling in Rust, step by step"],
    ["https://video.example/rust-ownership", "Ownership in Rust, drawn on a whiteboard"],
  ],
  /** Sorted already, by the part of the address after the site: tags and a collection of the starter set. */
  sorted: {
    grids: [["layout", "patterns"], "Design & UI"],
    "sqlite-wal": [["databases", "performance"], "Development"],
    "rust-traits": [["rust", "types"], "Development"],
    webgpu: [["graphics", "performance"], "Development"],
    "rust-async": [["rust", "async", "patterns"], "Development"],
    "rust-iterators": [["rust"], "Articles / To read"],
    "rust-errors": [["rust", "patterns"], "Development"],
  },
  /** What the person adds in the editor. */
  edit: { collection: "Development", tags: ["rust", "compilers"], typing: "p", note: "Why generics cost nothing at run time: one copy per type." },
  query: "rust",
  site: "blog.example",
  kicker: "Engineering",
  title: "How Rust compiles generics",
  byline: "8 min read",
  body: [
    "When you write a generic function in Rust, the compiler does not keep one copy of it. It makes a separate copy for every type you call it with — a process called monomorphization.",
    "That is why generic code in Rust is as fast as code written by hand for each type: every call goes straight to a function made for exactly that type, with nothing to look up at run time.",
    "The price is in the binary. Each copy takes space, and a generic used with many types can make a program noticeably larger. Trait objects trade a little speed for one shared copy.",
  ],
};

/** The browser's bar drawn above a frame with the article: the note lands in the page, under the bar, as in a browser. */
const browserFrame = (c, icon) => `<!doctype html><html><head><meta charset="utf-8"><style>${fontFace}
  body { width: 1280px; height: 800px; overflow: hidden; background: #ffffff; display: flex; flex-direction: column; }
  .chrome { flex: none; height: 52px; background: #f1f3f4; border-bottom: 1px solid #dadce0; display: flex; align-items: center; gap: 12px; padding: 0 16px; }
  .dots { display: flex; gap: 8px; } .dots i { width: 12px; height: 12px; border-radius: 50%; background: #c4c7c5; display: block; }
  .url { flex: 1; height: 34px; border-radius: 17px; background: #ffffff; display: flex; align-items: center; padding: 0 16px; font-size: 15px; color: #444746; }
  .btn { width: 34px; height: 34px; border-radius: 8px; display: grid; place-items: center; background: #ffffff; box-shadow: inset 0 0 0 2px #2f6b4f; }
  .btn img { width: 22px; height: 22px; }
  iframe { flex: 1; border: 0; width: 100%; }
</style></head><body>
<div class="chrome"><span class="dots"><i></i><i></i><i></i></span><span class="url">${c.site}/${c.title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-")}</span><span class="btn"><img src="${icon}" alt=""></span></div>
<iframe name="page"></iframe>
</body></html>`;

/** The article in the frame. */
const article = (c) => `<!doctype html><html><head><meta charset="utf-8"><style>${fontFace}
  body { background: #ffffff; color: #1d1d1b; overflow: hidden; }
  main { width: 680px; margin: 48px auto 0; }
  .kicker { font-size: 14px; font-weight: 600; letter-spacing: .04em; text-transform: uppercase; color: #8a5a00; }
  h1 { margin-top: 14px; font-size: 44px; line-height: 1.15; font-weight: 700; letter-spacing: -.02em; }
  .by { margin-top: 14px; font-size: 15px; color: #6b6b61; }
  .hero { margin-top: 28px; height: 150px; border-radius: 12px; background: linear-gradient(120deg, #e8eef9, #f6e9dd); }
  p { margin-top: 22px; font-size: 18px; line-height: 1.65; color: #333330; }
</style></head><body>
<main><p class="kicker">${c.kicker}</p><h1>${c.title}</h1><p class="by">${c.byline}</p><div class="hero"></div>${c.body.map((p) => `<p>${p}</p>`).join("")}</main>
</body></html>`;

async function shots() {
  const c = content;
  const browser = await chromium.launchPersistentContext(profile, {
    channel: "chromium",
    headless: true,
    env,
    ignoreDefaultArgs: ["--disable-extensions"],
    args: ["--enable-unsafe-extension-debugging", "--lang=en"],
    viewport: { width: 1280, height: 800 },
  });
  try {
    const cdp = await browser.browser().newBrowserCDPSession();
    const { id } = await cdp.send("Extensions.loadUnpacked", { path: extension });
    const worker =
      browser.serviceWorkers().find((w) => w.url().includes(id)) ??
      (await browser.waitForEvent("serviceworker", { predicate: (w) => w.url().includes(id) }));
    // Real saves through the host, so the search and the editor find them.
    for (const [url, title] of c.links) await worker.evaluate(async (tab) => globalThis.__captureForTest(tab), { url, title });
    const app = async (message) => (await hostMessage({ protocol: 2, version: "store", browser: "chrome", ...message }, { env })).reply;
    for (const [url] of c.links) {
      const [tags, collection] = c.sorted[new URL(url).pathname.slice(1)] ?? [[], null];
      if (!tags.length) continue;
      const { bookmark, collections } = await app({ type: "get_bookmark", url });
      const collection_id = collections.find((x) => x.name === collection)?.id;
      if (!collection_id) throw new Error(`No collection «${collection}» in the starter set`);
      const { ok } = await app({ type: "update_bookmark", url, revision: bookmark.revision, tags, collection_id });
      if (!ok) throw new Error(`${url} was not sorted`);
    }
    await mkdir(en, { recursive: true });
    const icon = `data:image/png;base64,${(await readFile(path.join(built.unpacked.chrome, "icons", "32.png"))).toString("base64")}`;
    // A persistent context keeps its own viewport: each page gets its size after it opens.
    const page = await browser.newPage();
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.setContent(browserFrame(c, icon));
    const frame = page.frame({ name: "page" });
    await frame.setContent(article(c));
    await page.evaluate(() => document.fonts.ready);
    await frame.evaluate(() => document.fonts.ready);
    const plain = await page.screenshot();

    // 1 · The note after a save, drawn by the extension's own function in the page.
    const note = await worker.evaluate(async () => globalThis.__noteForTest("saved"));
    await frame.evaluate(({ source, args }) => new Function(`return (${source})`)()(args[0]), note);
    await page.waitForTimeout(900);
    await page.screenshot({ path: path.join(en, "1-save-1280x800.png") });

    // 2 · The editor of that link, as it opens from «Edit»: its page (420×532, shown at 1.25×) in a window over the article.
    const zoom = 1.25;
    const editor = await browser.newPage();
    await editor.setViewportSize({ width: 420 * zoom, height: 532 * zoom });
    await worker.evaluate((url) => chrome.storage.session.set({ "editor-store": { url } }), c.links[0][0]);
    await editor.goto(`chrome-extension://${id}/editor.html?for=editor-store`);
    await editor.locator("#title").waitFor();
    await editor.evaluate((z) => (document.documentElement.style.zoom = String(z)), zoom);
    await editor.locator("#collection").selectOption({ label: c.edit.collection });
    await editor.locator("#notes").fill(c.edit.note);
    for (const tag of c.edit.tags) {
      await editor.locator("#tag").fill(tag);
      await editor.locator("#tag").press("Enter");
    }
    await editor.locator("#tag").pressSequentially(c.edit.typing);
    await editor.locator("#suggestions button").first().waitFor();
    await editor.waitForTimeout(300);
    const form = await editor.screenshot({ caret: "hide" });
    await editor.close();
    await page.setContent(`<style>${fontFace}
      body { width: 1280px; height: 800px; position: relative; overflow: hidden; }
      .back { position: absolute; inset: 0; }
      .win { position: absolute; top: 68px; left: ${(1280 - 420 * zoom) / 2}px; width: ${420 * zoom}px; border-radius: 12px; overflow: hidden; background: #f1f3f4;
        box-shadow: 0 0 0 1px rgba(0,0,0,.12), 0 4px 12px rgba(0,0,0,.16), 0 24px 64px rgba(0,0,0,.28); }
      .bar { height: 38px; display: flex; align-items: center; gap: 8px; padding: 0 14px; font-size: 14px; font-weight: 500; color: #444746; }
      .bar i { width: 12px; height: 12px; border-radius: 50%; background: #c4c7c5; } .bar span { flex: 1; text-align: center; padding-right: 52px; }
      .win img { display: block; width: 100%; }
      </style><img class="back" src="data:image/png;base64,${plain.toString("base64")}"><div class="win"><div class="bar"><i></i><i></i><i></i><span>Edit link</span></div><img src="data:image/png;base64,${form.toString("base64")}"></div>`);
    await page.screenshot({ path: path.join(en, "2-edit-1280x800.png") });

    // 3 · The quick search: the extension's popup (420×520, shown at 1.25×) over the article, under the button.
    const search = await browser.newPage();
    await search.setViewportSize({ width: 420 * zoom, height: 520 * zoom });
    await search.goto(`chrome-extension://${id}/search.html`);
    await search.evaluate((z) => (document.documentElement.style.zoom = String(z)), zoom);
    await search.locator("input").first().fill(c.query);
    await search.waitForTimeout(1200);
    const popup = await search.screenshot();
    await search.close();
    await page.setContent(`<style>${fontFace}
      body { width: 1280px; height: 800px; position: relative; overflow: hidden; }
      .back { position: absolute; inset: 0; }
      .pop { position: absolute; top: 48px; right: 14px; width: ${420 * zoom}px; height: ${520 * zoom}px; border-radius: 10px; overflow: hidden;
        box-shadow: 0 2px 6px rgba(0,0,0,.18), 0 16px 48px rgba(0,0,0,.22); }
      </style><img class="back" src="data:image/png;base64,${plain.toString("base64")}"><img class="pop" src="data:image/png;base64,${popup.toString("base64")}">`);
    await page.screenshot({ path: path.join(en, "3-search-1280x800.png") });

    // 4 · The app's library: the screenshot of the real app (bun run site:shots writes release/shots/).
    const shots = path.join(release, "shots");
    if (!existsSync(path.join(shots, "app-en-light-grid-1280.webp"))) throw new Error(`${shots} has no screenshots: bun run site:shots first`);
    const shot = path.join(shots, "app-en-light-grid-1280.webp");
    await page.setContent(`<style>body{margin:0}</style><img src="data:image/webp;base64,${(await readFile(shot)).toString("base64")}" width="1280" height="800">`);
    await page.locator("img").evaluate((img) => img.decode());
    await page.screenshot({ path: path.join(en, "4-library-1280x800.png") });
  } finally {
    await browser.close();
  }
}

// On envy green the mascot has the cream body (design/brand/pin-spirit-flat, NP-081).
const spirit = `data:image/svg+xml;base64,${(await readFile(path.resolve("design/brand/pin-spirit-flat/pin-spirit-cream.svg"))).toString("base64")}`;
const mark = (size) => `<img src="${spirit}" width="${Math.round((size * 880) / 916)}" height="${size}" alt="">`;
const tagline = "Save the page in one click";

async function images() {
  const browser = await chromium.launch({ channel: "chromium", headless: true });
  try {
    const page = await browser.newPage({ deviceScaleFactor: 1 });
    await page.setViewportSize({ width: 440, height: 280 });
    await page.setContent(`<style>${fontFace}
      body { width: 440px; height: 280px; background: #2f6b4f; color: #fffefa; display: flex; flex-direction: column; justify-content: center; padding: 0 40px; gap: 18px; }
      .brand { display: flex; align-items: center; gap: 16px; font-size: 40px; font-weight: 600; letter-spacing: -0.5px; }
      p { font-size: 20px; color: #e2eee6; }
      </style><div class="brand">${mark(84)}koona pin</div><p>${tagline}</p>`);
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: path.join(en, "promo-440x280.png") });
    await page.setViewportSize({ width: 300, height: 300 });
    await page.setContent(`<style>${fontFace}
      body { width: 300px; height: 300px; background: #2f6b4f; display: grid; place-items: center; }
      </style>${mark(240)}`);
    await page.screenshot({ path: path.join(out, "logo-300x300.png") });
  } finally {
    await browser.close();
  }
}

try {
  // The set of 0.12.0 had the options page and other numbers.
  for (const old of ["2-search", "3-library", "4-options"]) await rm(path.join(en, `${old}-1280x800.png`), { force: true });
  await shots();
  await images();
  console.log(`Store images: ${out}`);
} finally {
  apps.stop();
  macApp?.kill();
  if (windows) execFileSync("reg", ["delete", KEY, "/f"], { stdio: "ignore" });
}
