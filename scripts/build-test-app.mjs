// The app that the native tests and the site screenshots drive: a debug build with the interface
// embedded (Tauri's custom-protocol feature), as in the release, so the CSP and the tauri.localhost
// origin are the real ones. A plain `cargo build`, and the `cargo test` of `bun run check`, write the
// same src-tauri/target/debug/koonapin.exe without it: that one loads the Vite server on
// localhost:1420 and has no CSP at all (Tauri applies it to embedded pages only).
// bun runs this before test:native, test:perf, site:shots and site:shots:mac (the same build on a Mac:
// src-tauri/target/debug/koonapin). With KOONAPIN_TEST_BINARY set (a release binary) there is nothing to build.
//   bun scripts/build-test-app.mjs
//   bun scripts/build-test-app.mjs --appstore   (with the Mac App Store build's feature `store-appstore`,
//     for the store's screenshots: no updater, no assistants, Safari alone; same path, so the next
//     plain run builds it again without)
import { execSync } from "node:child_process";
import { root } from "./lib/paths.mjs";

if (process.env.KOONAPIN_TEST_BINARY) {
  console.log(`build-test-app: KOONAPIN_TEST_BINARY=${process.env.KOONAPIN_TEST_BINARY}, nothing to build`);
} else {
  // The interface first: the binary embeds dist/ as it is at compile time.
  execSync("bun run build", { cwd: root, stdio: "inherit" });
  const features = process.argv.includes("--appstore") ? "custom-protocol,store-appstore" : "custom-protocol";
  execSync(`cargo build --features ${features} --locked --manifest-path src-tauri/Cargo.toml`, { cwd: root, stdio: "inherit" });
}
