// Checks the licences of third-party dependencies against the allow-list of src-tauri/deny.toml
// (docs/testing.md, «Dependency licences»). Needs only cargo and `bun install`.
//   bun run licenses            the counts, and every dependency under a copyleft or unusual licence
//   bun run licenses -- --all   every dependency
// Rust: the crates of the targets and features in deny.toml's [graph] (`cargo tree`, without
// dev-dependencies), judged with its allow-list, exceptions and clarifications. JavaScript: the
// `dependencies` of package.json with all they and their required peers pull in, more than the
// bundle really takes, and the build tools whose code it carries. Exits with 1 if anything is not
// covered.
// It reads what packages declare, not the files inside them.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = realpathSync(path.join(path.dirname(fileURLToPath(import.meta.url)), ".."));
const tauri = path.join(root, "src-tauri");
const all = process.argv.includes("--all");
const toml = (name) => Bun.TOML.parse(readFileSync(path.join(tauri, name), "utf8"));
const { graph, licenses } = toml("deny.toml");
const allowed = new Set(licenses.allow);
// The project's own crates. A third-party crate vendored into the repository is not one of them.
const members = new Set(toml("Cargo.toml").workspace.members.map((member) => path.resolve(tauri, member)));
// Worth a look even when allowed.
const notable = /GPL|MPL|EPL|CDDL|CDLA/;
// Shipped from outside `dependencies`: Tailwind's CSS and Vite's module preload helper. Their own
// dependencies run at build time only.
const shippedTools = ["tailwindcss", "vite"];

/** Whether deny.toml's rule (`crate = "name"` or `"name@version"`) is about `name vVERSION`. */
function about(rule, spec) {
  const [name, version = rule.version] = (rule.crate ?? rule.name).split("@");
  const [crate, locked] = spec.split(" ");
  return crate === name && (!version || locked === `v${version}`);
}

/** Whether an SPDX expression can be met with allowed licences only: OR takes one side, AND both. */
function satisfied(expression, excepted = []) {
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
    return allowed.has(id) || excepted.includes(id);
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
    const [printed, licence] = line.replace(/ \(\*\)$/, "").split("|");
    if (!printed) continue;
    let spec = printed.replace(" (proc-macro)", "");
    // A crate from a folder carries its path.
    const folder = spec.match(/ \(((?:\/|[A-Za-z]:\\).*)\)$/);
    if (folder) {
      if (members.has(path.resolve(folder[1]))) continue;
      spec = spec.slice(0, folder.index);
    }
    crates.set(spec, licence);
  }
  return crates;
}

function rust() {
  const found = new Map();
  for (const entry of graph.targets) {
    const { triple, features: own = [] } = typeof entry === "string" ? { triple: entry } : entry;
    const system = triple.endsWith("apple-ios") ? "iOS" : triple.endsWith("apple-darwin") ? "macOS" : triple;
    const wanted = [...(graph.features ?? []), ...own];
    const features = wanted.length ? ["--features", wanted.join(",")] : [];
    const linked = tree(triple, features, "normal,no-proc-macro");
    for (const [name, licence] of tree(triple, features, "normal,build")) {
      const entry = found.get(name) ?? { name, licence, ships: [], build: [] };
      (linked.has(name) ? entry.ships : entry.build).push(system);
      found.set(name, entry);
    }
  }
  return [...found.values()].map(({ name, licence, ships, build }) => ({
    name,
    licence: licenses.clarify?.find((rule) => about(rule, name))?.expression ?? licence,
    excepted: (licenses.exceptions ?? []).filter((rule) => about(rule, name)).flatMap((rule) => rule.allow),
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

/** A package's licence as one SPDX expression, the old object and list forms included. */
function declared({ license, licenses: list }) {
  const ids = [license ?? list ?? []].flat().map((item) => (typeof item === "string" ? item : item?.type)).filter(Boolean);
  // The old list is a choice.
  return ids.length > 1 ? ids.map((id) => `(${id})`).join(" OR ") : (ids[0] ?? "");
}

function javascript() {
  const manifest = (folder) => JSON.parse(readFileSync(path.join(folder, "package.json"), "utf8"));
  const queue = [...Object.keys(manifest(root).dependencies), ...shippedTools].map((name) => [name, root, false]);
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
    const tool = from === root && shippedTools.includes(name);
    found.set(key, { name: key, licence: declared(info), where: tool ? "build tool with code in the app" : "package.json dependencies" });
    if (tool) continue;
    for (const child of Object.keys(info.dependencies ?? {})) queue.push([child, folder, false]);
    for (const child of Object.keys(info.optionalDependencies ?? {})) queue.push([child, folder, true]);
    // Bun installs required peers, so they can be in the bundle without being listed anywhere else.
    for (const child of Object.keys(info.peerDependencies ?? {}))
      if (!info.peerDependenciesMeta?.[child]?.optional) queue.push([child, folder, false]);
  }
  return [...found.values()];
}

let failed = 0;
for (const [title, list] of [["Rust crates", rust()], ["JavaScript packages", javascript()]]) {
  const rejected = list.filter((d) => !satisfied(d.licence, d.excepted));
  failed += rejected.length;
  console.log(`\n${title}: ${list.length} third-party, ${rejected.length} not allowed`);
  for (const d of list.sort((a, b) => a.name.localeCompare(b.name))) {
    const ok = satisfied(d.licence, d.excepted);
    if (all || !ok || notable.test(d.licence))
      console.log(`  ${ok ? "  " : "✗ "}${d.name}  ${d.licence || "no licence declared"}  (${d.where})`);
  }
}
if (failed) process.exit(1);
