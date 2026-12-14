// The iPhone App Store build in Xcode Cloud (docs/xcode-cloud.md): what `bun run build:ios` gets from
// Tauri's CLI on a Mac, for an archive that Xcode Cloud runs with plain xcodebuild. Called by the hooks in
// src-tauri/gen/apple/ci_scripts; refuses to run outside Xcode Cloud, where it would edit the project.
//   bun scripts/xcode-cloud.mjs prepare            after the clone: the checks that need no build, then
//                                                   the version, build number, team and .env for the archive
//   bun scripts/xcode-cloud.mjs serve -- <command>  in the «Build Rust Code» phase: Tauri's options server
//                                                   for `tauri ios xcode-script`, while <command> runs
//   bun scripts/xcode-cloud.mjs check              after xcodebuild: the App Store IPA's checks
//
// `tauri ios build` (tauri-cli 2.12.5, crates/tauri-cli/src/mobile/ios/build.rs) does five things before
// xcodebuild: it merges the app's Info.plist (CFBundleShortVersionString from tauri.conf.json), runs
// `agvtool new-version -all <bundleVersion>`, writes the team into the iOS target, makes gen/apple/assets
// (bundle.resources), and runs the web build (beforeBuildCommand); then it serves its options (features,
// cargo args, config) on a WebSocket on 127.0.0.1 whose address and token it writes to
// gen/apple/.tauri/cli-options-server.json. `xcode-script` refuses to build without them («the `tauri ios
// build` command must be running while Xcode builds the app»). `prepare` does the first four (the web build
// is ci_post_clone.sh's) and writes the options to gen/apple/build/xcode-cloud-options.json; `serve` serves
// them the same way. If a Tauri update changes that protocol, the phase fails there with Tauri's message.
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { appleProject, requireLlvmTools, version } from "./lib/ios.mjs";
import { checkIpa, contentFailures, entitlementsFileFailures, plist } from "./lib/ios-checks.mjs";
import { root } from "./lib/paths.mjs";
import { buildNumber } from "./lib/store-build.mjs";

const [command, ...rest] = process.argv.slice(2);
const optionsFile = path.join(appleProject, "build", "xcode-cloud-options.json");
const fail = (message) => {
  console.error(`error: xcode-cloud ${command}: ${message}`);
  process.exit(1);
};
if (process.env.CI_XCODE_CLOUD !== "TRUE" && !(command === "serve" && existsSync(optionsFile))) {
  fail("runs in Xcode Cloud only (CI_XCODE_CLOUD=TRUE): it edits the Xcode project and writes .env");
}


/** 2.30.0 (753), the last build uploaded from a Mac (build:ios): Xcode Cloud's numbers start above it. */
const lastMacBuild = 753;

/**
 * The build number: Xcode Cloud's own (CI_BUILD_NUMBER). Its export writes that number into the IPA
 * whatever the archive says (seen in build 4, 07.12.2026, and Apple's «Setting the next build number for
 * Xcode Cloud builds»), so the archive gets it too. It counts every run of the product; the owner set its
 * start above lastMacBuild once (docs/xcode-cloud.md, Build numbers).
 */
function theBuildNumber() {
  const build = buildNumber(process.env.CI_BUILD_NUMBER ?? "");
  if (Number(build) <= lastMacBuild) {
    fail(`Xcode Cloud's build number ${build} is not above ${lastMacBuild}, the last upload from a Mac: set the Next Build Number `
      + "(App Store Connect › Koona Pin › Xcode Cloud › Settings › Build Number) higher");
  }
  return build;
}

/** tauri.conf.json under tauri.ios.conf.json, as Tauri merges them for iOS (JSON Merge Patch, RFC 7396). */
function iosConfig() {
  const merge = (target, patch) => {
    if (patch === null || typeof patch !== "object" || Array.isArray(patch)) return patch;
    const out = target && typeof target === "object" && !Array.isArray(target) ? { ...target } : {};
    for (const [key, value] of Object.entries(patch)) {
      if (value === null) delete out[key];
      else out[key] = merge(out[key], value);
    }
    return out;
  };
  const read = (name) => JSON.parse(readFileSync(path.join(root, "src-tauri", name), "utf8"));
  return merge(read("tauri.conf.json"), read("tauri.ios.conf.json"));
}

/**
 * The ten-character team id for the project and the checks: KOONAPIN_TEAM_ID of the workflow, else
 * CI_TEAM_ID when it is one (Apple documents it so; Xcode Cloud has given other values). Without one the
 * project keeps no team and Xcode Cloud's automatic signing uses the product's, and `check` takes the
 * team from the IPA's signature. Only the shape of a value that is not a team id is printed.
 */
function teamId() {
  const isTeam = (value) => /^[A-Z0-9]{10}$/.test(value ?? "");
  const shape = (value) => {
    if (!value) return "unset";
    const kinds = [[/[A-Z]/, "capitals"], [/[a-z]/, "small letters"], [/[0-9]/, "digits"], [/-/, "dashes"], [/[^A-Za-z0-9-]/, "other characters"]]
      .filter(([pattern]) => pattern.test(value)).map(([, name]) => name);
    return `${value.length} characters (${kinds.join(", ")})`;
  };
  if (process.env.KOONAPIN_TEAM_ID) {
    if (!isTeam(process.env.KOONAPIN_TEAM_ID)) fail(`KOONAPIN_TEAM_ID is not a team id: ${shape(process.env.KOONAPIN_TEAM_ID)}`);
    return process.env.KOONAPIN_TEAM_ID;
  }
  if (isTeam(process.env.CI_TEAM_ID)) return process.env.CI_TEAM_ID;
  if (command === "prepare") {
    console.log(`xcode-cloud prepare: CI_TEAM_ID is ${shape(process.env.CI_TEAM_ID)}, Apple's internal team id, not the `
      + "ten-character Team ID: fine, Xcode Cloud signs with the product's team (no action needed)");
  }
  return undefined;
}

/** The values the app is built with (build.rs reads them from .env): the workflow's environment variables. */
const buildValues = ["KOONAPIN_SYNC_URL", "KOONAPIN_FEEDBACK_URL", "SUPABASE_URL", "SUPABASE_PUBLISHABLE_KEY", "PADDLE_ENVIRONMENT"];

function prepare() {
  // 1. What can fail without a build: Tauri's inputs this script does not take over, the values. A tag's
  // name is only what started the run: the version is tauri.conf.json's, the build number Xcode Cloud's.
  const config = iosConfig();
  const unhandled = [
    config.bundle?.resources && "bundle.resources",
    config.bundle?.fileAssociations && "bundle.fileAssociations",
    config.bundle?.iOS?.infoPlist && "bundle.iOS.infoPlist",
    ...["Info.plist", "Info.ios.plist"].filter((name) => existsSync(path.join(root, "src-tauri", name))).map((name) => `src-tauri/${name}`),
  ].filter(Boolean);
  if (unhandled.length > 0) fail(`Tauri merges ${unhandled.join(", ")} into the iOS build and this script does not: add it here`);
  const missing = buildValues.filter((name) => !process.env[name]);
  if (missing.length > 0) fail(`the workflow sets no ${missing.join(", ")} (Environment variables of the workflow, docs/xcode-cloud.md)`);
  // build.rs's .env reader: a value ends at its first #, quotes are taken off; only plain values pass.
  const odd = buildValues.filter((name) => /[\s#"'\\]/.test(process.env[name]));
  if (odd.length > 0) fail(`${odd.join(", ")} hold spaces, #, quotes or backslashes, which .env cannot carry as they are`);
  // A release build with sandbox turns Supporter's account service off (service_of in billing.rs).
  if (process.env.PADDLE_ENVIRONMENT !== "production") fail("PADDLE_ENVIRONMENT must be production for the App Store build");
  // iCloud sync's entitlements on the app and none on the share extension (scripts/lib/icloud-entitlements.mjs).
  const entitlementProblems = entitlementsFileFailures();
  if (entitlementProblems.length > 0) fail(`the entitlements files are wrong: ${entitlementProblems.join("; ")}`);
  const team = teamId();
  const build = theBuildNumber();
  console.log(`xcode-cloud prepare: Koona Pin ${version} (${build})${process.env.CI_TAG ? `, started by the tag ${process.env.CI_TAG}` : ""}`);

  // 2. .env in the repository root, which build.rs reads (gitignored; the clone is thrown away).
  const dotenv = path.join(root, ".env");
  if (existsSync(dotenv)) fail(".env exists in a fresh clone");
  writeFileSync(dotenv, buildValues.map((name) => `${name}=${process.env[name]}\n`).join(""), { mode: 0o600 });

  // 3. The project as `tauri ios build` leaves it for xcodebuild: the version, the build number of the app
  // and the share extension (agvtool, as Tauri), the team on every target (Tauri sets the app's; Xcode
  // Cloud signs the extension too), and the assets folder Xcode copies (no bundle.resources).
  const infoPlist = path.join(appleProject, "koonapin_iOS", "Info.plist");
  execFileSync("/usr/libexec/PlistBuddy", ["-c", `Set :CFBundleShortVersionString ${version}`, infoPlist]);
  execFileSync("xcrun", ["agvtool", "new-version", "-all", build], { cwd: appleProject, stdio: ["ignore", "ignore", "inherit"] });
  for (const [file, key] of [[infoPlist, "CFBundleVersion"], [path.join(appleProject, "koonapin_Share", "Info.plist"), "CFBundleVersion"]]) {
    if (plist(file, key) !== build) fail(`agvtool left ${key} of ${path.relative(root, file)} at ${plist(file, key)}`);
  }
  const pbxproj = path.join(appleProject, "koonapin.xcodeproj", "project.pbxproj");
  const project = readFileSync(pbxproj, "utf8");
  if (project.includes("DEVELOPMENT_TEAM")) fail("the committed project names a team");
  if (team) {
    const lines = project.split("\n");
    const signed = lines.filter((line) => /^\s*CODE_SIGN_ENTITLEMENTS = /.test(line)).length;
    if (signed !== 4) fail(`the project has ${signed} configurations with entitlements, not 4 (the app and the extension, debug and release)`);
    writeFileSync(pbxproj, lines.flatMap((line) => {
      const match = line.match(/^(\s*)CODE_SIGN_ENTITLEMENTS = /);
      return match ? [line, `${match[1]}DEVELOPMENT_TEAM = ${team};`] : [line];
    }).join("\n"));
  }
  mkdirSync(path.join(appleProject, "assets"), { recursive: true });

  // 4. Tauri's options, as `tauri ios build --features store-appstore --config {bundleVersion}` serves
  // them (CliOptions of crates/tauri-cli/src/mobile/mod.rs): the CLI adds tauri/custom-protocol (the web
  // build embedded, not devUrl) and --lib (interface/rust.rs, build_options). No variables: Xcode's
  // environment is this run's already.
  mkdirSync(path.dirname(optionsFile), { recursive: true });
  writeFileSync(optionsFile, `${JSON.stringify({
    dev: false,
    features: ["store-appstore", "tauri/custom-protocol"],
    args: ["--lib"],
    noise_level: "Polite",
    vars: {},
    config: [{ bundle: { iOS: { bundleVersion: build } } }],
    target_device: null,
  }, null, 2)}\n`);
}

/** Tauri's options server for xcode-script (write_options of crates/tauri-cli/src/mobile/mod.rs), while `run` runs. */
async function serve(run) {
  if (run[0] !== "--" || run.length < 2) fail("usage: serve -- <command>");
  if (!existsSync(optionsFile)) fail(`${path.relative(root, optionsFile)} is missing: ci_post_clone.sh did not prepare the build`);
  const options = JSON.parse(readFileSync(optionsFile, "utf8"));
  // swift-rs keeps the plugins' Swift entry points exported with llvm-objcopy (scripts/lib/ios.mjs).
  requireLlvmTools();
  const token = randomBytes(24).toString("hex");
  const reply = (ws, id, body) => ws.send(JSON.stringify({ jsonrpc: "2.0", id, ...body }));
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request, server) {
      // As Tauri's server: a browser's WebSocket carries an Origin, the CLI's client never does.
      if (request.headers.has("origin")) return new Response("Forbidden", { status: 403 });
      return server.upgrade(request) ? undefined : new Response("WebSocket only", { status: 400 });
    },
    websocket: {
      message(ws, message) {
        let call;
        try {
          call = JSON.parse(String(message));
        } catch {
          return reply(ws, null, { error: { code: -32700, message: "Parse error" } });
        }
        if (call.method !== "options") return reply(ws, call.id ?? null, { error: { code: -32601, message: "Method not found" } });
        if (!Array.isArray(call.params) || call.params[0] !== token) {
          return reply(ws, call.id ?? null, { error: { code: -32001, message: "invalid options server token" } });
        }
        reply(ws, call.id, { result: options });
      },
    },
  });
  const folder = path.join(appleProject, ".tauri");
  const serverFile = path.join(folder, "cli-options-server.json");
  mkdirSync(folder, { recursive: true });
  if (!existsSync(path.join(folder, ".gitignore"))) writeFileSync(path.join(folder, ".gitignore"), "*\n");
  rmSync(serverFile, { force: true });
  writeFileSync(serverFile, JSON.stringify({ addr: `127.0.0.1:${server.port}`, token }), { mode: 0o600, flag: "wx" });
  console.log(`xcode-cloud serve: Tauri's options (features ${options.features.join(", ")}) on 127.0.0.1:${server.port}`);
  const child = spawn(run[1], run.slice(2), { cwd: root, stdio: "inherit" });
  const code = await new Promise((resolve) => {
    child.on("error", (error) => {
      console.error(`error: xcode-cloud serve: ${run[1]}: ${error.message}`);
      resolve(1);
    });
    child.on("exit", (status, signal) => resolve(status ?? (signal ? 1 : 0)));
  });
  rmSync(serverFile, { force: true });
  server.stop(true);
  if (code !== 0) process.exit(code);
  // The gate: Xcode Cloud uploads the App Store export even when ci_post_xcodebuild.sh fails (build 4,
  // 07.12.2026), so what must never reach TestFlight fails the archive here, before the app is linked.
  const failures = (process.env.ARCHS ?? "").split(/\s+/).filter(Boolean).flatMap((arch) => {
    const library = path.join(appleProject, "Externals", arch, process.env.CONFIGURATION ?? "", "libapp.a");
    return existsSync(library) ? contentFailures(library, path.join(root, "dist")) : [`${path.relative(root, library)} is missing`];
  });
  if (failures.length === 0) failures.push(...(process.env.ARCHS ? [] : ["ARCHS is not set: the Rust library was not checked"]));
  if (failures.length > 0) fail(`the Rust library fails its checks:\n- ${failures.join("\n- ")}`);
  console.log("xcode-cloud serve: the Rust library has StoreKit's side of store-appstore and every asset of the web build");
  process.exit(0);
}

/** The App Store IPA Xcode Cloud exported: the checks of build:ios (scripts/lib/ios-checks.mjs). */
function check() {
  if (process.env.CI_XCODEBUILD_ACTION !== "archive") {
    console.log(`xcode-cloud check: the action is ${process.env.CI_XCODEBUILD_ACTION ?? "unknown"}, not archive; nothing to check`);
    return;
  }
  if (process.env.CI_XCODEBUILD_EXIT_CODE !== "0") fail(`xcodebuild exited ${process.env.CI_XCODEBUILD_EXIT_CODE ?? "with an unknown code"}; nothing to check`);
  const exported = process.env.CI_APP_STORE_SIGNED_APP_PATH;
  if (!exported || !existsSync(exported)) {
    fail("there is no App Store export (CI_APP_STORE_SIGNED_APP_PATH): the archive action must distribute to App Store Connect");
  }
  const ipa = statSync(exported).isDirectory()
    ? readdirSync(exported).filter((name) => name.endsWith(".ipa")).map((name) => path.join(exported, name))[0]
    : exported;
  if (!ipa) fail(`no .ipa in the App Store export (${readdirSync(exported).join(", ") || "empty"})`);
  const build = theBuildNumber();
  const work = mkdtempSync(path.join(os.tmpdir(), "koonapin-check-"));
  const { failures, summary } = checkIpa(ipa, { team: teamId(), version, build, work, dist: path.join(root, "dist") });
  rmSync(work, { recursive: true, force: true });
  if (failures.length > 0) fail(`the IPA fails its checks:\n- ${failures.join("\n- ")}`);
  console.log(`xcode-cloud check: ${summary}`);
}

if (command === "prepare") prepare();
else if (command === "serve") await serve(rest);
else if (command === "check") check();
else fail("usage: bun scripts/xcode-cloud.mjs prepare | serve -- <command> | check");
