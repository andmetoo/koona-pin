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
import { readFileSync } from "node:fs";
import path from "node:path";
import { javascript, rust, tauri } from "./lib/dependencies.mjs";

const all = process.argv.includes("--all");
const allowed = new Set(Bun.TOML.parse(readFileSync(path.join(tauri, "deny.toml"), "utf8")).licenses.allow);
// Worth a look even when allowed.
const notable = /GPL|MPL|EPL|CDDL|CDLA/;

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
