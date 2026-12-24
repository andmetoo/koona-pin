// Known vulnerabilities in what the app ships (docs/testing.md, «Known vulnerabilities»):
//   bun run audit
// JavaScript only: `bun audit` against the packages the interface carries, the same list the licence
// check reads. `bun audit --prod` alone goes by the package's name, so a copy that only web-ext or
// another tool uses would fail it for good. Rust is cargo-deny's part, with src-tauri/deny.audit.toml.
import { spawnSync } from "node:child_process";
import { javascript } from "./lib/dependencies.mjs";

const run = spawnSync("bun", ["audit", "--json"], { encoding: "utf8" });
let advisories;
try {
  advisories = JSON.parse(run.stdout);
} catch {
  console.error(`bun audit gave no answer:\n${run.stderr || run.stdout}`);
  process.exit(1);
}

// defuddle's DOM for Node: the interface gives it the WebView's own, and Vite leaves linkedom out.
const shipped = javascript(["linkedom"]);
let failed = 0;
for (const { name: key } of shipped) {
  // The list's names are «name version».
  const [name, version] = key.split(" ");
  for (const { title, severity, url, vulnerable_versions: range } of advisories[name] ?? []) {
    if (!Bun.semver.satisfies(version, range)) continue;
    failed++;
    console.error(`${severity}: ${name} ${version}: ${title} (${range}) ${url}`);
  }
}
const tools = Object.keys(advisories).length;
console.log(`${shipped.length} shipped packages, ${failed} vulnerable. Packages with an advisory anywhere, build tools included: ${tools} (bun audit).`);
if (failed || !shipped.length) process.exit(1);
