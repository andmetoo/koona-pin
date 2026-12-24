// The third-party dependencies of the Apple builds, shared by `bun run licenses`
// (scripts/licenses.mjs) and `bun run notices` (scripts/notices.mjs).
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const root = realpathSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "../.."));
export const tauri = path.join(root, "src-tauri");
/** The fonts' npm packages, by the names the notices give them. */
export const fonts = { "@fontsource-variable/onest": "Onest", "@fontsource-variable/literata": "Literata" };

const toml = (name) => Bun.TOML.parse(readFileSync(path.join(tauri, name), "utf8"));
// Shipped from outside `dependencies`: Tailwind's CSS and Vite's module preload helper. Their own
// dependencies run at build time only.
export const shippedTools = ["tailwindcss", "vite"];

/** Whether deny.toml's rule (`crate = "name"` or `"name@version"`) is about `name vVERSION`. */
function about(rule, spec) {
  const [name, version = rule.version] = (rule.crate ?? rule.name).split("@");
  const [crate, locked] = spec.split(" ");
  return crate === name && (!version || locked === `v${version}`);
}

/** `name version` → licence, for the third-party crates of one `cargo tree`. */
function tree(target, features, edges) {
  // The project's own crates. A third-party crate vendored into the repository is not one of them.
  const members = new Set(toml("Cargo.toml").workspace.members.map((member) => path.resolve(tauri, member)));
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

export function rust() {
  const { graph, licenses } = toml("deny.toml");
  const found = new Map();
  for (const entry of graph.targets) {
    const { triple, features: own = [] } = typeof entry === "string" ? { triple: entry } : entry;
    const system = triple.endsWith("apple-ios") ? "iOS" : triple.endsWith("apple-darwin") ? "macOS" : triple;
    const wanted = [...(graph.features ?? []), ...own];
    const features = wanted.length ? ["--features", wanted.join(",")] : [];
    const linked = tree(triple, features, "normal,no-proc-macro");
    for (const [name, licence] of tree(triple, features, "normal,build")) {
      const entry = found.get(name) ?? { name, licence, ships: new Set(), build: new Set() };
      (linked.has(name) ? entry.ships : entry.build).add(system);
      found.set(name, entry);
    }
  }
  return [...found.values()].map(({ name, licence, ships, build }) => ({
    name,
    licence: licenses.clarify?.find((rule) => about(rule, name))?.expression ?? licence,
    linked: ships.size > 0,
    excepted: (licenses.exceptions ?? []).filter((rule) => about(rule, name)).flatMap((rule) => rule.allow),
    where: ships.size ? `linked: ${[...ships].join(", ")}` : `build only: ${[...build].join(", ")}`,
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

/** `without` leaves packages out, with whatever only they pull in. */
export function javascript(without = []) {
  const manifest = (folder) => JSON.parse(readFileSync(path.join(folder, "package.json"), "utf8"));
  const queue = [...Object.keys(manifest(root).dependencies), ...shippedTools].map((name) => [name, root, false]);
  const found = new Map();
  while (queue.length) {
    const [name, from, optional] = queue.shift();
    if (without.includes(name)) continue;
    const folder = locate(name, from);
    if (!folder) {
      if (optional) continue;
      throw new Error(`${name} is not installed: run bun install --frozen-lockfile`);
    }
    const info = manifest(folder);
    const key = `${info.name} ${info.version}`;
    if (found.has(key)) continue;
    const tool = from === root && shippedTools.includes(name);
    found.set(key, { name: key, licence: declared(info), where: tool ? "build tool with code in the app" : "package.json dependencies", folder });
    if (tool) continue;
    for (const child of Object.keys(info.dependencies ?? {})) queue.push([child, folder, false]);
    for (const child of Object.keys(info.optionalDependencies ?? {})) queue.push([child, folder, true]);
    // Bun installs required peers, so they can be in the bundle without being listed anywhere else.
    for (const child of Object.keys(info.peerDependencies ?? {}))
      if (!info.peerDependenciesMeta?.[child]?.optional) queue.push([child, folder, false]);
  }
  return [...found.values()];
}

/** The workspace's manifests: the app's and its plugins'. */
function manifests(folder = tauri) {
  return readdirSync(folder, { withFileTypes: true }).flatMap((e) => {
    if (e.isDirectory()) return e.name === "target" ? [] : manifests(path.join(folder, e.name));
    return e.name === "Cargo.toml" ? [path.join(folder, e.name)] : [];
  });
}

/**
 * Changes whenever the crates of a build may have: Cargo.lock gains, loses or bumps a third-party
 * crate, or a manifest or deny.toml changes outside `[package]` (a feature or a target can link a crate already
 * locked). The app's version does not change it.
 */
export function graphHash() {
  const read = (file) => readFileSync(file, "utf8").replace(/\r\n?/g, "\n");
  const crates = read(path.join(tauri, "Cargo.lock"))
    .split(/^\[\[package\]\]$/m)
    .filter((block) => /^source = /m.test(block))
    .map((block) => `${/^name = "(.*)"/m.exec(block)[1]} ${/^version = "(.*)"/m.exec(block)[1]}`)
    .sort();
  // deny.toml names the targets, the features and the clarified licences.
  const declared = [...manifests().sort(), path.join(tauri, "deny.toml")]
    .map((file) =>
      read(file)
        .split(/^(?=\[)/m)
        .filter((table) => !/^\[(workspace\.)?package\]/.test(table))
        .join("")
        // Comments and blank lines say nothing to cargo.
        .replace(/^\s*(#.*)?\n/gm, ""),
    );
  return createHash("sha256").update([...crates, ...declared].join("\n")).digest("hex");
}
