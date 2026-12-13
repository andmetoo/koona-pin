// Checks the licences of third-party dependencies against the allow-list of src-tauri/deny.toml
// (docs/testing.md, «Dependency licences»). Needs only cargo and `bun install`.
//   bun run licenses            the counts, and every dependency under a copyleft or unusual licence
//   bun run licenses -- --all   every dependency
// Rust: the crates of the Apple builds (`cargo tree`, without dev-dependencies). JavaScript: the
// `dependencies` of package.json with all they pull in, more than the bundle really takes, and
// tailwindcss, whose CSS it carries. Exits with 1 if anything is not covered by the allow-list.
// It reads what packages declare, not the files inside them.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = realpathSync(path.join(path.dirname(fileURLToPath(import.meta.url)), ".."));
const tauri = path.join(root, "src-tauri");
const all = process.argv.includes("--all");
const allowed = new Set(Bun.TOML.parse(readFileSync(path.join(tauri, "deny.toml"), "utf8")).licenses.allow);
// Worth a look even when allowed.
const notable = /GPL|MPL|EPL|CDDL|CDLA/;

/** Whether an SPDX expression can be met with allowed licences only: OR takes one side, AND both. */
function satisfied(expression) {
  // Old Cargo manifests write «MIT/Apache-2.0» for OR.
  const tokens = expression.replace(/\//g, " OR ").match(/\(|\)|[^\s()]+/g) ?? [];
  let at = 0;
  const atom = () => {
    if (tokens[at] === "(") {
      at++;
      const value = either();
      at++;
      return value;
    }
    let id = tokens[at++];
    if (tokens[at] === "WITH") {
      id += ` WITH ${tokens[at + 1]}`;
      at += 2;
    }
    return allowed.has(id);
  };
  const both = () => {
    let value = atom();
    while (tokens[at] === "AND") {
      at++;
      value = atom() && value;
    }
    return value;
  };
  const either = () => {
    let value = both();
    while (tokens[at] === "OR") {
      at++;
      value = both() || value;
    }
    return value;
  };
  return tokens.length > 0 && either();
}

/** `name version` → licence, for the third-party crates of one `cargo tree`. */
function tree(target, features, edges) {
  const out = execFileSync(
    "cargo",
    ["tree", "--locked", "--manifest-path", path.join(tauri, "Cargo.toml"), "-p", "koonapin",
      "--target", target, ...features, "-e", edges, "--prefix", "none", "-f", "{p}|{l}"],
    { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );
  const crates = new Map();
  for (const line of out.split("\n")) {
    const [spec, licence] = line.replace(/ \(\*\)$/, "").split("|");
    // The project's own crates carry their folder's path.
    if (!spec || spec.includes(`(${root}`)) continue;
    crates.set(spec.replace(" (proc-macro)", ""), licence);
  }
  return crates;
}

function rust() {
  const found = new Map();
  for (const [system, target, features] of [
    ["macOS", "aarch64-apple-darwin", []],
    ["iOS", "aarch64-apple-ios", ["--features", "store-appstore"]],
  ]) {
    const linked = tree(target, features, "normal,no-proc-macro");
    for (const [name, licence] of tree(target, features, "normal,build")) {
      const entry = found.get(name) ?? { name, licence, ships: [], build: [] };
      (linked.has(name) ? entry.ships : entry.build).push(system);
      found.set(name, entry);
    }
  }
  return [...found.values()].map(({ name, licence, ships, build }) => ({
    name,
    licence,
    where: ships.length ? `linked: ${ships.join(", ")}` : `build only: ${build.join(", ")}`,
  }));
}

/** The folder of `name` as a package in `from` would resolve it. */
function locate(name, from) {
  for (let folder = from; ; folder = path.dirname(folder)) {
    const candidate = path.join(folder, "node_modules", name);
    if (existsSync(path.join(candidate, "package.json"))) return realpathSync(candidate);
    if (folder === path.dirname(folder)) return null;
  }
}

function javascript() {
  const manifest = (folder) => JSON.parse(readFileSync(path.join(folder, "package.json"), "utf8"));
  const queue = [...Object.keys(manifest(root).dependencies), "tailwindcss"].map((name) => [name, root, false]);
  const found = new Map();
  while (queue.length) {
    const [name, from, optional] = queue.shift();
    const folder = locate(name, from);
    if (!folder) {
      if (optional) continue;
      throw new Error(`${name} is not installed: run bun install --frozen-lockfile`);
    }
    const info = manifest(folder);
    const key = `${info.name} ${info.version}`;
    if (found.has(key)) continue;
    found.set(key, { name: key, licence: info.license ?? "", where: "package.json dependencies" });
    for (const child of Object.keys(info.dependencies ?? {})) queue.push([child, folder, false]);
    for (const child of Object.keys(info.optionalDependencies ?? {})) queue.push([child, folder, true]);
  }
  return [...found.values()];
}

let failed = 0;
for (const [title, list] of [["Rust crates", rust()], ["JavaScript packages", javascript()]]) {
  const rejected = list.filter((d) => !satisfied(d.licence));
  failed += rejected.length;
  console.log(`\n${title}: ${list.length} third-party, ${rejected.length} not allowed`);
  for (const d of list.sort((a, b) => a.name.localeCompare(b.name))) {
    const ok = satisfied(d.licence);
    if (all || !ok || notable.test(d.licence))
      console.log(`  ${ok ? "  " : "✗ "}${d.name}  ${d.licence || "no licence declared"}  (${d.where})`);
  }
}
if (failed) process.exit(1);
