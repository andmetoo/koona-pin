// Writes the third-party notices the app shows offline: every crate linked into the macOS and iOS
// builds, every package the `dependencies` of package.json pull in (with tailwindcss and Vite, and the
// Onest and Literata fonts among them), each with its licence texts and, under the MPL, where its source
// is. Needs cargo and `bun install` (docs/testing.md, «Dependency licences»).
//   bun run notices            writes src/data/third-party-notices.json
//   bun run notices -- --check exits with 1 if the file is out of date
// The texts are the packages' own files. A package published without one gets the standard text of
// its licence (scripts/lib/license-texts) with the authors its manifest names.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fonts, graphHash, javascript, root, rust, tauri } from "./lib/dependencies.mjs";

const output = path.join(root, "src/data/third-party-notices.json");
const licenceFile = /^(licen[cs]e|copying|copyright|notice|unlicense)([-._].*)?$/i;
const sourceCode = /\.(rs|c|h|js|ts)$/i;
/** Which standard text stands in for a missing file, the first the expression offers. */
const standard = ["MIT", "Apache-2.0", "BSD-3-Clause", "MPL-2.0"];

const clean = (text) => text.replace(/\r\n?/g, "\n").replace(/[ \t]+$/gm, "").trim();

/** Licence and notice files of a package, those of code it carries in subfolders included. */
function licenceTexts(folder, inside = "") {
  const found = [];
  for (const name of readdirSync(path.join(folder, inside)).sort()) {
    const relative = path.join(inside, name);
    if (statSync(path.join(folder, relative)).isDirectory()) {
      if (name !== "node_modules" && name !== "target") found.push(...licenceTexts(folder, relative));
    } else if (licenceFile.test(name) && !sourceCode.test(name)) {
      found.push(clean(readFileSync(path.join(folder, relative), "utf8")));
    }
  }
  return found;
}

function standardText(name, licence, authors) {
  // Every side of an AND has to be met, and one standard text would meet only one.
  if (/\bAND\b/.test(licence)) throw new Error(`${name}: no licence file, and ${licence} asks for several texts`);
  const id = standard.find((candidate) => licence.includes(candidate));
  if (!id) throw new Error(`${name}: no licence file and no standard text for ${licence}`);
  const holder = authors.length
    ? authors.map((a) => a.replace(/\s*<[^>]*>/, "")).join(", ")
    : `the ${name} authors`;
  const template = readFileSync(path.join(root, "scripts/lib/license-texts", `${id}.txt`), "utf8");
  return clean(template.replace("{holder}", () => `Copyright (c) ${holder}`));
}

const texts = [];
const at = new Map();
const index = (text) => {
  if (!at.has(text)) at.set(text, texts.push(text) - 1);
  return at.get(text);
};

function entry({ name, version, licence, authors, folder, ...rest }) {
  // Vite's file goes on with the licences of what its own tools bundle; only its helper ships.
  const own = licenceTexts(folder).map((text) => (name === "vite" ? text.split(/^# Licenses of bundled dependencies$/m)[0].trim() : text));
  const list = own.length ? own : [standardText(name, licence, authors)];
  return { name, version, licence, ...rest, texts: [...new Set(list.map(index))] };
}

const metadata = JSON.parse(
  execFileSync(
    "cargo",
    ["metadata", "--format-version", "1", "--locked", "--manifest-path", path.join(tauri, "Cargo.toml"),
      "--all-features"],
    { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 },
  ),
);
const manifests = new Map(metadata.packages.map((p) => [`${p.name} v${p.version}`, p]));

const crates = rust()
  .filter((d) => d.linked)
  .map((d) => {
    const info = manifests.get(d.name);
    if (!info) throw new Error(`${d.name} is not in cargo metadata`);
    const { name, version } = info;
    return entry({
      name,
      version,
      licence: d.licence,
      authors: info.authors,
      folder: path.dirname(info.manifest_path),
      kind: "crate",
      url: info.repository ?? `https://crates.io/crates/${name}`,
      // MPL-2.0 3.2: say where the source of the version shipped can be had.
      ...(d.licence.includes("MPL") && { source: `https://crates.io/api/v1/crates/${name}/${version}/download` }),
    });
  });

const packages = javascript().map((d) => {
  const info = JSON.parse(readFileSync(path.join(d.folder, "package.json"), "utf8"));
  const repository = typeof info.repository === "string" ? info.repository : info.repository?.url;
  const author = typeof info.author === "string" ? info.author : info.author?.name;
  // A dependency under «MPL-2.0 OR …» is used under the other licence (LICENSING.md).
  const mplOnly = d.licence.includes("MPL") && !d.licence.includes(" OR ");
  return entry({
    name: fonts[info.name] ?? info.name,
    version: info.version,
    licence: d.licence,
    authors: author ? [author] : [],
    folder: d.folder,
    kind: fonts[info.name] ? "font" : "npm",
    url: repository?.replace(/^git\+/, "").replace(/\.git$/, "") ?? `https://www.npmjs.com/package/${info.name}`,
    ...(mplOnly && { source: `https://www.npmjs.com/package/${info.name}/v/${info.version}` }),
  });
});

const order = (a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase(), "en") || a.version.localeCompare(b.version, "en");
const sorted = [...crates, ...packages].sort(order);
// Numbered in the order of the list, so that the file does not depend on the order of the walk.
const used = [];
const renumbered = new Map();
for (const item of sorted) {
  item.texts = item.texts.map((i) => {
    if (!renumbered.has(i)) renumbered.set(i, used.push(texts[i]) - 1);
    return renumbered.get(i);
  });
}
const json = `${JSON.stringify({ graphHash: graphHash(), packages: sorted, texts: used }, null, 1)}\n`;

if (process.argv.includes("--check")) {
  let current = "";
  try {
    current = readFileSync(output, "utf8");
  } catch {}
  if (current !== json) {
    console.error("src/data/third-party-notices.json is out of date: run `bun run notices`");
    process.exit(1);
  }
} else {
  mkdirSync(path.dirname(output), { recursive: true });
  writeFileSync(output, json);
  console.log(`${sorted.length} packages, ${used.length} licence texts, ${(json.length / 1024).toFixed(0)} KB`);
}
