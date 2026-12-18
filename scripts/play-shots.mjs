// Fills Koona Pin on an Android emulator with the sample library of the site's shots, for the Google
// Play screenshots (src-tauri/store/play/README.md), as scripts/appstore-shots.mjs does for the iPhone.
// The screens are reached by hand afterwards (the emulator, or `adb shell input tap` from a tool).
//
//   bun scripts/play-shots.mjs                    restore the sample library, its pictures and the feeds
//   bun scripts/play-shots.mjs --demo             only the screen's size and the status bar (9:41, full battery and Wi-Fi)
//   bun scripts/play-shots.mjs --shoot <file.png> a screenshot of the screen as it is now
//   … --serial <id>                               another device of `adb devices` (default: the only one)
//
// Needs a running emulator with a debug build installed (`run-as` reads only a debuggable app's folder):
//   bun run tauri android build --debug --apk --target aarch64   (x86_64 on an Intel machine)
//   adb install -r src-tauri/gen/android/app/build/outputs/apk/universal/debug/app-universal-debug.apk
// The screen is set to 1080 × 2160: Play refuses a side more than twice the other, and the emulator's
// own 1080 × 2400 is. `adb shell wm size reset` puts it back.
// What it writes, with the app stopped (`am force-stop`): the library and the feeds, made on this
// machine by src-tauri/examples/shots_library.rs through the app's own restore and copied into the
// app's folder (/data/user/0/app.koona.pin), and the previews in its picture cache (thumbs.rs:
// cache/thumbs/<aa>/<sha256>.jpg) under the addresses the library names, so the made-up sites of the
// sample are never asked. The library that was on the emulator is replaced.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { root } from "./lib/paths.mjs";
import { copyOf, feedsSql, html, library, previews, q, shotsDir } from "./lib/shots.mjs";

const PACKAGE = "app.koona.pin";
const HOME = `/data/user/0/${PACKAGE}`;
const STAGE = "/data/local/tmp/koona-play-shots";
// Not fetched: the pictures are in the cache before the library names them.
const BASE = "https://koona.app/pin/shots";
const work = path.join(root, ".test-data", "play-shots");
// The posts' times read against the status bar's 9:41, as appstore-shots.mjs anchors its own.
const ANCHOR = (() => {
  const at = new Date();
  at.setHours(9, 41, 0, 0);
  if (Date.now() < at.getTime()) at.setDate(at.getDate() - 1);
  return at.getTime();
})();

const { values: args } = parseArgs({
  strict: true,
  options: { demo: { type: "boolean", default: false }, shoot: { type: "string" }, serial: { type: "string" } },
});

const adb = (...a) => execFileSync("adb", [...(args.serial ? ["-s", args.serial] : []), ...a], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
const shell = (command) => adb("shell", command);
const asApp = (command) => shell(`run-as ${PACKAGE} sh -c '${command}'`);

/** The screen of the shots and its status bar: 9:41, full Wi-Fi, a full battery, no notifications. */
function demoMode() {
  shell("wm size 1080x2160");
  shell("settings put global sysui_demo_allowed 1");
  const demo = (command) => shell(`am broadcast -a com.android.systemui.demo -e command ${command}`);
  demo("enter");
  demo("clock -e hhmm 0941");
  demo("battery -e level 100 -e plugged false");
  demo("network -e wifi show -e level 4");
  demo("network -e mobile hide");
  demo("notifications -e visible false");
  demo("status -e location hide -e alarm hide -e sync hide -e volume hide -e bluetooth hide");
}

/** The library and the feeds in a folder of this machine, written by the app's own code (examples/shots_library.rs). */
async function fill(data) {
  const now = Date.now();
  const sample = JSON.parse(await readFile(path.join(shotsDir, "feeds.json"), "utf8"));
  const sql = await feedsSql(sample, { now, anchor: ANCHOR });
  const files = { copy: path.join(work, "library.json"), library: path.join(work, "library.sql"), cache: path.join(work, "feeds.sql") };
  await writeFile(files.copy, JSON.stringify(copyOf(BASE, now)));
  // One collection inside another, for the nested chips, as on the iPhone: Inspiration inside Design.
  // The articles to read are offline copies (offline.rs), so the reader shows them without the web,
  // as site-screenshots-macos.mjs writes them: the row here, the files below once the ids are known.
  const articles = [...library.bookmarks.entries()].filter(([, b]) => b.article);
  const stamp = (ms) => new Date(ms).toISOString();
  const copies = [];
  for (const [k, [i, b]] of articles.entries()) {
    const picture = await readFile(path.join(previews, b.preview));
    const body = `<figure><img src="koona-offline:01.jpg" alt=""></figure>\n${html(b.article.paragraphs)}`;
    const words = b.article.paragraphs.join(" ").split(/\s+/).length;
    const id = `(SELECT id FROM bookmarks WHERE uid = 'site-bookmark-${i}')`;
    copies.push({ i, b, picture, body, words });
    sql.library += `\nINSERT OR REPLACE INTO offline_copies (bookmark_id, saved_at, url, bytes, images, words) VALUES (${id}, ${q(stamp(now - 2 * 86400e3))}, ${q(b.url)}, ${picture.length + body.length}, 1, ${words});
UPDATE bookmarks SET reading_at = ${q(stamp(now - 3600e3 - k * 600e3))}, reading_progress = 0 WHERE id = ${id};`;
  }
  await writeFile(files.library, `${sql.library}\nUPDATE collections SET parent_id = (SELECT id FROM collections WHERE uid = 'site-collection-0') WHERE uid = 'site-collection-2';\n`);
  await writeFile(files.cache, sql.cache);
  execFileSync(
    "cargo",
    ["run", "--quiet", "--example", "shots_library", "--manifest-path", path.join(root, "src-tauri", "Cargo.toml"), "--", data, files.copy, files.library, files.cache],
    { cwd: root, stdio: "inherit" },
  );
  for (const { i, b, picture, body, words } of copies) {
    const id = execFileSync("sqlite3", [path.join(data, "koonapin.db"), `SELECT id FROM bookmarks WHERE uid = 'site-bookmark-${i}'`], { encoding: "utf8" }).trim();
    const folder = path.join(data, "offline", id);
    await mkdir(path.join(folder, "images"), { recursive: true });
    await writeFile(path.join(folder, "images", "01.jpg"), picture);
    await writeFile(path.join(folder, "article.html"), body);
    const a = b.article;
    const meta = { url: b.url, title: b.title, author: a.author, site: a.site, published: a.published, description: a.description, language: "en", words };
    await writeFile(path.join(folder, "article.json"), JSON.stringify(meta, null, 2));
  }
}

/** The sample's previews as the picture cache keeps them, under the addresses the restored library names. */
async function pictures(thumbs) {
  for (const b of library.bookmarks) {
    const key = createHash("sha256").update(`${BASE}/${b.preview}`).digest("hex");
    await mkdir(path.join(thumbs, key.slice(0, 2)), { recursive: true });
    await copyFile(path.join(previews, b.preview), path.join(thumbs, key.slice(0, 2), `${key}.jpg`));
  }
}

if (args.demo) {
  demoMode();
  process.exit(0);
}
if (args.shoot) {
  const file = path.resolve(args.shoot);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, execFileSync("adb", [...(args.serial ? ["-s", args.serial] : []), "exec-out", "screencap", "-p"], { maxBuffer: 64 * 1024 * 1024 }));
  console.log(execFileSync("sips", ["-g", "pixelWidth", "-g", "pixelHeight", file], { encoding: "utf8" }).trim());
  process.exit(0);
}

if (!shell(`pm list packages ${PACKAGE}`).includes(PACKAGE)) throw new Error(`${PACKAGE} is not on the device: install a debug build first`);
await rm(work, { recursive: true, force: true });
const data = path.join(work, "data");
const thumbs = path.join(work, "thumbs");
await mkdir(data, { recursive: true });
await fill(data);
await pictures(thumbs);

shell(`am force-stop ${PACKAGE}`);
shell(`rm -rf ${STAGE}`);
adb("push", data, `${STAGE}/data`);
adb("push", thumbs, `${STAGE}/thumbs`);
shell(`chmod -R a+rX ${STAGE}`);
// A fresh library and feed cache: nothing of an earlier fill or of a session by hand stays.
asApp(`cd ${HOME} && rm -rf koonapin.db* feeds.db* offline && cp ${STAGE}/data/koonapin.db ${STAGE}/data/feeds.db . && cp -r ${STAGE}/data/offline offline && rm -rf cache/thumbs && mkdir -p cache && cp -r ${STAGE}/thumbs cache/thumbs`);
shell(`rm -rf ${STAGE}`);
demoMode();
shell(`monkey -p ${PACKAGE} -c android.intent.category.LAUNCHER 1`);
console.log("Filled. Reach each screen, then: bun scripts/play-shots.mjs --shoot <file.png>");
