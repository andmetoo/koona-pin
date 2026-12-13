// The third-party dependencies of the Apple builds, shared by `bun run licenses`
// (scripts/licenses.mjs) and `bun run notices` (scripts/notices.mjs).
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const root = realpathSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "../.."));
export const tauri = path.join(root, "src-tauri");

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

export function rust() {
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
    linked: ships.length > 0,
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

export function javascript() {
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
    found.set(key, { name: key, licence: info.license ?? "", where: "package.json dependencies", folder });
    for (const child of Object.keys(info.dependencies ?? {})) queue.push([child, folder, false]);
    for (const child of Object.keys(info.optionalDependencies ?? {})) queue.push([child, folder, true]);
  }
  return [...found.values()];
}

/** Changes whenever Cargo.lock gains, loses or bumps a third-party crate, not with the app's version. */
export function lockHash() {
  const crates = readFileSync(path.join(tauri, "Cargo.lock"), "utf8")
    .split(/^\[\[package\]\]$/m)
    .filter((block) => /^source = /m.test(block))
    .map((block) => `${/^name = "(.*)"/m.exec(block)[1]} ${/^version = "(.*)"/m.exec(block)[1]}`)
    .sort();
  return createHash("sha256").update(crates.join("\n")).digest("hex");
}
