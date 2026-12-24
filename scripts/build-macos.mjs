// Builds Koona Pin for macOS (#56) on a Mac or the macOS Actions runner; <arch> is this machine's
// (arm64 on Apple Silicon, x64 on Intel). Folders: scripts/lib/paths.mjs.
//   bun scripts/build-macos.mjs          release: --features public-release, `Koona Pin.app` in a ZIP and a .dmg
//                                        (dmgbuild, src-tauri/macos/dmg), with the Safari extension when it is
//                                        signed with a Developer ID, and then also the app in a .app.tar.gz
//                                        for the updater (release.yml signs it with the update key) →
//                                        release/publish/macos/<version>/<arch>/ with SHA256SUMS.txt
//   bun scripts/build-macos.mjs --test   experimental test .app without public-release, never published →
//                                        release/test/macos/<version>/<arch>/
//   bun scripts/build-macos.mjs --test --safari   the same with the Safari extension in Contents/PlugIns
//                                        (NP-119): Xcode, signed to run locally, no Apple Developer account
//   bun scripts/build-macos.mjs --appstore   the Mac App Store build (feature store-appstore, cfg(macstore)):
//                                        sandboxed, no updater, no koonapin-host or koonapin-mcp, Safari through
//                                        the App Group → release/test/macos-appstore/<version>/<arch>/, signed ad hoc.
//                                        Its build number is the commit count of HEAD, or --build <n>.
//   bun scripts/build-macos.mjs --appstore --export   then the .pkg, signed for the App Store by Xcode's export with
//                                        the App Store Connect API key (APPLE_STORE_KEY, _ISSUER, _KEY_PATH)
//   bun scripts/build-macos.mjs --appstore --export --validate   then App Store Connect's validation of the .pkg
//   bun scripts/build-macos.mjs --appstore --export --upload     then the upload to App Store Connect (TestFlight;
//                                        nothing is submitted for review), and `fastlane mac beta_notes` for the
//                                        build: without its export compliance answer no tester gets it. Only a
//                                        clean commit of origin/main is uploaded, as for the iPhone build →
//                                        release/publish/macos-appstore/<version>/<arch>/
//   bun scripts/build-macos.mjs --appstore --sandbox-test   the same under the id app.koona.pin.sandboxtest, without
//                                        the extensions and the App Group: runs beside an installed Koona Pin, in
//                                        its own container, to see the app work inside the sandbox; it asks for
//                                        no App Group, iCloud or push, so it starts signed ad hoc. The plain
//                                        --appstore bundle is made to be exported: signed ad hoc, macOS kills it
//                                        at launch, because no profile grants it iCloud and push
// Settings come from the environment or from .env in the repository root (.env.example); a variable
// already set in the environment wins. The release build needs KOONAPIN_FEEDBACK_URL (feedback.rs).
// Apple signing is optional: with APPLE_SIGNING_IDENTITY (a Developer ID Application identity in the
// keychain) Tauri signs the app, this script adds the Safari extension and signs it and the app again,
// and with APPLE_API_ISSUER/APPLE_API_KEY/APPLE_API_KEY_PATH or APPLE_ID/APPLE_PASSWORD/APPLE_TEAM_ID it
// notarizes and staples the app and the DMG. Without them the bundle is signed ad hoc, has no Safari
// extension (Safari loads an ad hoc one only with «Allow unsigned extensions»), and Gatekeeper needs the
// Mac owner's approval (NP-051).
// The DMG needs Python 3.10 or later for dmgbuild (see dmgbuild() below).
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { loadEnv } from "./lib/env.mjs";
import { cloudKey, icloudFailures, parseEntitlements } from "./lib/icloud-entitlements.mjs";
import { publish, root, test } from "./lib/paths.mjs";
import { buildNumber, cleanMain, option } from "./lib/store-build.mjs";

if (process.platform !== "darwin") throw new Error("Build this on a Mac or the macOS Actions runner");
const testBuild = process.argv.includes("--test");
const storeBuild = process.argv.includes("--appstore");
const sandboxTest = process.argv.includes("--sandbox-test");
if (sandboxTest && !storeBuild) throw new Error("--sandbox-test goes with --appstore");
if (storeBuild && testBuild) throw new Error("--appstore and --test are different builds");
const exportBuild = process.argv.includes("--export");
const validateBuild = process.argv.includes("--validate");
if ((exportBuild || validateBuild) && !storeBuild) throw new Error("--export and --validate go with --appstore");
if (validateBuild && !exportBuild) throw new Error("--validate goes with --export: it validates the exported .pkg");
const uploadBuild = process.argv.includes("--upload");
if (uploadBuild && !exportBuild) throw new Error("--upload goes with --appstore --export: it uploads the exported .pkg");
// The test id is not Apple's to know: an export would ask for an app id and a profile for it.
if (sandboxTest && exportBuild) throw new Error("--sandbox-test is a local build: it is never exported");
// A test build has Safari with --safari; a release build whenever it has a Developer ID (NP-119).
const safari = process.argv.includes("--safari");
if (safari && !testBuild) throw new Error("--safari is for a test build: a release build has Safari whenever APPLE_SIGNING_IDENTITY is set");
// The version of the bundle is the one in tauri.conf.json, as for the other platforms' builds.
const version = JSON.parse(readFileSync(path.join(root, "src-tauri", "tauri.conf.json"), "utf8")).version;
const arch = process.arch;
const run = (program, args, options = {}) => execFileSync(program, args, { cwd: root, stdio: "inherit", ...options });
const bundleDir = path.join(root, "src-tauri", "target", "release", "bundle");
const app = "Koona Pin.app";
const git = (...args) => spawnSync("git", args, { cwd: root, encoding: "utf8" }).stdout.trim();
const sha256 = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");

/**
 * The Safari app extension (src-tauri/macos/safari, NP-119) into Contents/PlugIns of the app at `bundle`.
 * Xcode signs to run locally (no team, no profile); the .appex is signed again with its own entitlements,
 * the sandbox only, then the app around it, without --deep, keeping what Tauri gave the app. `identity`
 * is a Developer ID (with a secure timestamp, as notarization requires) or "-", ad hoc. No provisioning
 * profile either way: the sandbox is the extension's only entitlement.
 */
function embedSafari(bundle, identity = "-", store = false, build = version) {
  const sign = ["--force", "--sign", identity, ...(identity === "-" ? [] : ["--timestamp"])];
  const project = path.join(root, "src-tauri", "macos", "safari");
  const work = path.join(root, "src-tauri", "target", "safari");
  // The handler's envelope and socket exchange, without Safari (Tests/RelayCheck.swift).
  const check = path.join(work, "relay-check");
  mkdirSync(work, { recursive: true });
  run("xcrun", ["swiftc", "-swift-version", "5", "-parse-as-library", "-o", check,
    path.join(project, "Extension", "Relay.swift"), path.join(project, "Tests", "RelayCheck.swift")]);
  run(check);
  // The web part comes from release/dev/safari (bun run extension:build) through the project's copy phase;
  // the .appex carries the app's version, as Apple requires of an app extension.
  run("xcodebuild", ["-quiet", "-project", path.join(project, "KoonaPinSafari.xcodeproj"), "-target", "KoonaPinSafari",
    "-configuration", "Release", `SYMROOT=${path.join(work, "Build", "Products")}`, `OBJROOT=${path.join(work, "Build", "Intermediates")}`,
    `MARKETING_VERSION=${version}`, `CURRENT_PROJECT_VERSION=${build}`, "CODE_SIGN_IDENTITY=-", "DEVELOPMENT_TEAM=",
    // The Mac App Store build meets the app in the App Group's container (Relay.swift).
    ...(store ? ["SWIFT_ACTIVE_COMPILATION_CONDITIONS=MACSTORE"] : []), "build"]);
  const built = path.join(work, "Build", "Products", "Release", "Koona Pin Safari.appex");
  // The app opens the Safari socket only when this path exists in its bundle.
  const appex = path.join(bundle, "Contents", "PlugIns", "Koona Pin Safari.appex");
  rmSync(appex, { recursive: true, force: true });
  mkdirSync(path.dirname(appex), { recursive: true });
  run("ditto", [built, appex]);
  // Its privacy manifest, before the signature seals the bundle.
  mkdirSync(path.join(appex, "Contents", "Resources"), { recursive: true });
  cpSync(path.join(project, "Extension", "PrivacyInfo.xcprivacy"), path.join(appex, "Contents", "Resources", "PrivacyInfo.xcprivacy"));
  run("codesign", [...sign, "--options", "runtime",
    "--entitlements", path.join(project, "Extension", store ? "KoonaPinSafari.appstore.entitlements" : "KoonaPinSafari.entitlements"), appex]);
  if (!store) seal(bundle, sign);
}

/**
 * Signs the app at `bundle` again around an .appex just put in it: inside out, never --deep, which would
 * sign the .appex again without its entitlements. The app keeps the entitlements and flags it had (none
 * today, the hardened runtime in a release; a Tauri setting may add some).
 */
function seal(bundle, sign) {
  const entitlements = () => execFileSync("codesign", ["-d", "--entitlements", "-", "--xml", bundle],
    { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  const before = entitlements();
  run("codesign", [...sign, "--preserve-metadata=entitlements,flags,runtime", bundle]);
  if (entitlements() !== before) throw new Error(`Signing ${app} again changed its entitlements`);
  run("codesign", ["--verify", "--strict", "--deep", "--verbose=2", bundle]);
}

/**
 * The Quick Look thumbnail extension (src-tauri/macos/thumbnail, 2.18.1) into Contents/PlugIns of the
 * app at `bundle`, in every build: a `.kpin` conforms to plain text for Quick Look, so without it Finder
 * draws the list's text in place of its icon. swiftc builds it for this machine's architecture, as
 * Tauri builds the app; the .appex carries the app's version and the sandbox, which Quick Look requires.
 */
function embedThumbnail(bundle, identity = "-", store = false, build = version) {
  const sign = ["--force", "--sign", identity, ...(identity === "-" ? [] : ["--timestamp"])];
  const source = path.join(root, "src-tauri", "macos", "thumbnail");
  const appex = path.join(bundle, "Contents", "PlugIns", "Koona Pin Thumbnail.appex");
  rmSync(appex, { recursive: true, force: true });
  mkdirSync(path.join(appex, "Contents", "MacOS"), { recursive: true });
  mkdirSync(path.join(appex, "Contents", "Resources"), { recursive: true });
  const target = `${arch === "arm64" ? "arm64" : "x86_64"}-apple-macos15.0`;
  run("xcrun", ["swiftc", "-swift-version", "5", "-parse-as-library", "-O", "-target", target,
    "-module-name", "KoonaPinThumbnail", "-framework", "QuickLookThumbnailing", "-Xlinker", "-e", "-Xlinker", "_NSExtensionMain",
    // The program carries the bundle's name, as App Store Connect requires (error 90362).
    "-o", path.join(appex, "Contents", "MacOS", "Koona Pin Thumbnail"), path.join(source, "ThumbnailProvider.swift")]);
  const plist = path.join(appex, "Contents", "Info.plist");
  cpSync(path.join(source, "Info.plist"), plist);
  run("plutil", ["-replace", "CFBundleShortVersionString", "-string", version, plist]);
  run("plutil", ["-replace", "CFBundleVersion", "-string", build, plist]);
  cpSync(path.join(root, "src-tauri", "macos", "kpin.icns"), path.join(appex, "Contents", "Resources", "kpin.icns"));
  cpSync(path.join(source, "PrivacyInfo.xcprivacy"), path.join(appex, "Contents", "Resources", "PrivacyInfo.xcprivacy"));
  run("codesign", [...sign, "--options", "runtime", "--entitlements", path.join(source, "KoonaPinThumbnail.entitlements"), appex]);
  if (!store) seal(bundle, sign);
}

/** The entitlements codesign reports for `target`, as a plist's text; empty when it has none. */
const entitlementsOf = (target) => execFileSync("codesign", ["-d", "--entitlements", "-", "--xml", target],
  { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });

/** The bundles of the app at `bundle`: the app and each .appex in its PlugIns, by name. */
const bundlesOf = (bundle) => {
  const plugins = path.join(bundle, "Contents", "PlugIns");
  const appexes = existsSync(plugins) ? readdirSync(plugins).filter((name) => name.endsWith(".appex")) : [];
  return [[app, bundle], ...appexes.map((name) => [name, path.join(plugins, name)])];
};

/**
 * Stops a build outside the App Store whose app or extensions ask for iCloud or push
 * (scripts/lib/icloud-entitlements.mjs): no profile grants them there, and macOS would kill it at launch.
 */
function noCloud(bundle) {
  const failures = bundlesOf(bundle).flatMap(([what, target]) =>
    icloudFailures(parseEntitlements(entitlementsOf(target)), { what, store: false, platform: "macos" }));
  if (failures.length > 0) throw new Error(`Only the Mac App Store build may ask for iCloud:\n- ${failures.join("\n- ")}`);
}

// Steps for the person testing Safari (NP-119, docs/macos-test.md «Safari»).
const safariReadme = `
Safari (NP-119): Koona Pin.app/Contents/PlugIns/Koona Pin Safari.appex, signed to run locally.
Try it with a test library, never the everyday one. Safari starts a closed app without your Terminal's
variables, so set the library for every app started from the Dock, Finder or Safari, and unset it after:
  launchctl setenv KOONAPIN_DATA_DIR ~/KoonaPinTest      (afterwards: launchctl unsetenv KOONAPIN_DATA_DIR)
While it is set, every Koona Pin opens that library; an installed older Koona Pin refuses it once this
build has updated it.
1. Safari > Settings > Advanced: turn on "Show features for web developers".
2. Develop > "Allow unsigned extensions".
3. Then start Koona Pin (quit it first if it runs): Safari lists an unsigned extension only when macOS
   registers it while unsigned extensions are allowed, and Safari turns that setting off every time it
   starts. So after every Safari start: step 2, then step 3 again.
4. Safari > Settings > Extensions: turn on Koona Pin, then allow it on websites.
If Safari does not list Koona Pin, see what macOS registered:
  pluginkit -mAvvv -p com.apple.Safari.web-extension
Quick search (Option+Shift+D or the button's menu) opens in a small window: Safari opens no popover for it.
`;

if (testBuild) {
  const output = test.macos(version, arch);
  if (safari) run("bun", ["run", "extension:build"]);
  run("bun", ["run", "tauri", "build", "--config", "src-tauri/tauri.macos-test.conf.json", "--bundles", "app"]);
  mkdirSync(output, { recursive: true });
  // An .appex of an earlier Safari build must not stay in a plain one.
  rmSync(path.join(output, app), { recursive: true, force: true });
  cpSync(path.join(bundleDir, "macos", app), path.join(output, app), { recursive: true });
  embedThumbnail(path.join(output, app));
  if (safari) embedSafari(path.join(output, app));
  noCloud(path.join(output, app));
  const archive = `koonapin-${version}-macos-${arch}-test.zip`;
  run("ditto", ["-c", "-k", "--sequesterRsrc", "--keepParent", app, archive], { cwd: output });
  writeFileSync(path.join(output, "SHA256SUMS.txt"), `${sha256(path.join(output, archive))}  ${archive}\n`);
  const commit = git("rev-parse", "HEAD");
  writeFileSync(path.join(output, "build.json"), JSON.stringify({ version, commit, arch, platform: process.platform,
    os: execFileSync("sw_vers", ["-productVersion"], { encoding: "utf8" }).trim(), features: ["custom-protocol"],
    signedRelease: false, notarized: false, safari }, null, 2));
  writeFileSync(path.join(output, "README.txt"), `Koona Pin ${version}, macOS ${arch}, test build from ${commit}\n\nExtract the ZIP preserving the .app directory and open Koona Pin.app.\nThis is an experimental test bundle, without Developer ID signing or notarization.\nIt is not a public release; Gatekeeper may require the Mac owner's explicit approval.\nBrowser capture is new on macOS and not yet tested with real browsers; in-app updates are not implemented.\nSupported macOS versions, native window/menu/shortcuts and release signing remain #56.\n${safari ? safariReadme : ""}`);
  console.log(output);
  process.exit(0);
}

// Cargo (option_env! in feedback.rs) and Tauri's signing inherit these.
const env = loadEnv();

/**
 * The .pkg for App Store Connect, as build-ios.mjs makes the IPA: the app goes into an archive by hand
 * (Xcode did not build it), and Xcode's export signs it and the extensions with the team's cloud-managed
 * Apple Distribution certificate and App Store profiles it makes or renews with the App Store Connect API
 * key, keeping the entitlements of the ad hoc signatures, then wraps it in a signed installer package.
 * With --validate, App Store Connect's validation of the package follows.
 */
function exportForStore(bundle, output, build) {
  for (const name of ["APPLE_STORE_KEY", "APPLE_STORE_ISSUER", "APPLE_STORE_KEY_PATH"]) {
    if (!env[name]) throw new Error(`${name} is not set: the App Store Connect API key signs the build (docs/building.md)`);
  }
  const team = env.APPLE_TEAM_ID || env.APPLE_SIGNING_IDENTITY?.match(/\(([A-Z0-9]{10})\)$/)?.[1];
  if (!team) throw new Error("APPLE_TEAM_ID is not set (and APPLE_SIGNING_IDENTITY names no team)");
  const work = path.join(root, "src-tauri", "target", "appstore");
  rmSync(work, { recursive: true, force: true });
  const archive = path.join(work, "KoonaPin.xcarchive");
  mkdirSync(path.join(archive, "Products", "Applications"), { recursive: true });
  run("ditto", [bundle, path.join(archive, "Products", "Applications", app)]);
  const info = path.join(bundle, "Contents", "Info.plist");
  const read = (key) => execFileSync("/usr/libexec/PlistBuddy", ["-c", `Print :${key}`, info], { encoding: "utf8" }).trim();
  writeFileSync(path.join(archive, "Info.plist"), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>ApplicationProperties</key>
  <dict>
    <key>ApplicationPath</key><string>Applications/${app}</string>
    <key>Architectures</key><array><string>${arch === "arm64" ? "arm64" : "x86_64"}</string></array>
    <key>CFBundleIdentifier</key><string>${read("CFBundleIdentifier")}</string>
    <key>CFBundleShortVersionString</key><string>${read("CFBundleShortVersionString")}</string>
    <key>CFBundleVersion</key><string>${read("CFBundleVersion")}</string>
  </dict>
  <key>ArchiveVersion</key><integer>2</integer>
  <key>CreationDate</key><date>${new Date().toISOString().replace(/\.\d+Z$/, "Z")}</date>
  <key>Name</key><string>Koona Pin</string>
  <key>SchemeName</key><string>Koona Pin</string>
</dict>
</plist>
`);
  const exportOptions = path.join(work, "ExportOptions.plist");
  writeFileSync(exportOptions, `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>method</key><string>app-store-connect</string>
  <key>destination</key><string>export</string>
  <key>signingStyle</key><string>automatic</string>
  <key>teamID</key><string>${team}</string>
  <key>manageAppVersionAndBuildNumber</key><false/>
</dict>
</plist>
`);
  const exported = path.join(work, "export");
  const exportRun = spawnSync("xcodebuild", ["-exportArchive", "-archivePath", archive, "-exportPath", exported,
    "-exportOptionsPlist", exportOptions, "-allowProvisioningUpdates",
    "-authenticationKeyPath", path.resolve(env.APPLE_STORE_KEY_PATH),
    "-authenticationKeyID", env.APPLE_STORE_KEY, "-authenticationKeyIssuerID", env.APPLE_STORE_ISSUER],
  { stdio: "inherit" });
  if (exportRun.status !== 0) throw new Error(`The export failed with status ${exportRun.status}`);
  const built = execFileSync("ls", [exported], { encoding: "utf8" }).split("\n").find((name) => name.endsWith(".pkg"));
  if (!built) throw new Error("The export left no .pkg");
  // Every build number of the version side by side, as the iPhone's IPAs.
  const pkg = path.join(output, `KoonaPin-${version}-${build}-macos-${arch}-appstore.pkg`);
  cpSync(path.join(exported, built), pkg);
  /** altool with the API key, which it looks for under its own name (AuthKey_<id>.p8) in a folder of its own. */
  const altool = (command) => {
    const keys = path.join(work, "private_keys");
    mkdirSync(keys, { recursive: true });
    cpSync(path.resolve(env.APPLE_STORE_KEY_PATH), path.join(keys, `AuthKey_${env.APPLE_STORE_KEY}.p8`));
    const result = spawnSync("xcrun", ["altool", command, pkg, "--type", "macos",
      "--api-key", env.APPLE_STORE_KEY, "--api-issuer", env.APPLE_STORE_ISSUER],
    { stdio: "inherit", env: { ...env, API_PRIVATE_KEYS_DIR: keys } });
    rmSync(keys, { recursive: true, force: true });
    if (result.status !== 0) throw new Error(`altool ${command} failed with status ${result.status}`);
  };
  if (validateBuild) altool("--validate-app");
  // To App Store Connect, where the build appears in TestFlight once processed. Nothing is submitted for review.
  if (uploadBuild) {
    altool("--upload-package");
    betaNotes(build);
  }
  return pkg;
}

/**
 * An uploaded build is held back from every tester until App Store Connect has its export compliance
 * answer. `fastlane mac beta_notes` waits for the build to be processed, gives that answer and sets
 * «What to Test»; the internal group has the build then, and nobody is written to. The upload has
 * succeeded by now, so a failure here (no fastlane, no connection) is reported and does not fail the build.
 */
function betaNotes(build) {
  const command = ["fastlane", "mac", "beta_notes", `build:${build}`, `version:${version}`];
  const result = spawnSync(command[0], command.slice(1), { cwd: root, stdio: "inherit", env });
  if (result.status === 0) return;
  console.error(`\nThe build is uploaded, but its export compliance answer was not set (${result.error?.code ?? `status ${result.status}`}):`
    + ` testers do not get it until this runs:\n  ${command.join(" ")}`);
}

/**
 * The Mac App Store build. Tauri makes the app with the feature `store-appstore` (cfg(macstore), build.rs)
 * and signs nothing that lasts: the helpers the sandbox has no use for leave the bundle, the extensions go
 * in, and the app is signed last with its own entitlements (the sandbox, the network as a client, files the
 * person picks and the bookmarks that keep a picked folder, the App Group, CloudKit with the app's container and push for iCloud sync). Then the bundle
 * is checked for what App Review refuses.
 */
if (storeBuild) {
  if (!env.KOONAPIN_FEEDBACK_URL) {
    console.error("KOONAPIN_FEEDBACK_URL is not set: the release build does not compile without it (supabase/README.md).");
    process.exit(1);
  }
  const macos = path.join(root, "src-tauri", "macos");
  // Whether this commit may reach App Store Connect, as for the iPhone build (scripts/lib/store-build.mjs):
  // only a clean commit of origin/main, so the build numbers of main keep rising. Anything else is a test build.
  const { dirty, clean: publishable } = cleanMain();
  if (uploadBuild && !publishable) {
    throw new Error(dirty ? "The worktree has changes or new files: an upload is built from a commit as it is"
      : "Upload builds of main only: HEAD is not on origin/main (--build is for a second upload of a commit of main)");
  }
  const output = publishable && exportBuild ? publish.macosAppstore(version, arch) : test.macosAppstore(version, arch);
  const overrides = { bundle: { macOS: { signingIdentity: "-" } }, ...(sandboxTest ? { identifier: "app.koona.pin.sandboxtest" } : {}) };
  rmSync(path.join(bundleDir, "macos", app), { recursive: true, force: true });
  if (!sandboxTest) run("bun", ["run", "extension:build"]);
  run("bun", ["run", "tauri", "build", "--features", "public-release,store-appstore", "--bundles", "app",
    "--config", "src-tauri/tauri.macos-release.conf.json", "--config", JSON.stringify(overrides)],
    // Tauri must not sign with the Developer ID or notarize: this bundle is signed here, for another channel.
    { env: Object.fromEntries(Object.entries(env).filter(([name]) => !name.startsWith("APPLE_"))) });
  rmSync(output, { recursive: true, force: true });
  mkdirSync(output, { recursive: true });
  const bundle = path.join(output, app);
  run("ditto", [path.join(bundleDir, "macos", app), bundle]);
  // App Store Connect takes a build number once per version: the commit count, as the iPhone build's
  // (scripts/lib/store-build.mjs), in the app and in both extensions, which must carry the app's.
  const build = buildNumber(option("--build"));
  run("plutil", ["-replace", "CFBundleVersion", "-string", build, path.join(bundle, "Contents", "Info.plist")]);
  // Programs other apps start (the browsers' host, the assistants' MCP server): not in a sandboxed bundle.
  for (const helper of ["koonapin-host", "koonapin-mcp"]) rmSync(path.join(bundle, "Contents", "MacOS", helper), { force: true });
  // The privacy manifest App Review reads (5.1.1), before the app is signed.
  cpSync(path.join(macos, "PrivacyInfo.xcprivacy"), path.join(bundle, "Contents", "Resources", "PrivacyInfo.xcprivacy"));
  let entitlements = path.join(macos, "KoonaPin.appstore.entitlements");
  if (sandboxTest) {
    // Ad hoc, no provisioning profile: the App Group would not be granted, and macOS kills an app that
    // asks for iCloud or push without a profile granting them, so this build asks for none of them.
    entitlements = path.join(root, "src-tauri", "target", "sandbox-test.entitlements");
    cpSync(path.join(macos, "KoonaPin.appstore.entitlements"), entitlements);
    const present = Object.keys(parseEntitlements(readFileSync(entitlements, "utf8")));
    for (const key of present.filter((name) => name === "com.apple.security.application-groups" || cloudKey(name))) {
      run("plutil", ["-remove", key.replaceAll(".", "\\."), entitlements]);
    }
  } else {
    embedThumbnail(bundle, "-", true, build);
    embedSafari(bundle, "-", true, build);
  }
  run("codesign", ["--force", "--sign", "-", "--options", "runtime", "--entitlements", entitlements, bundle]);
  run("codesign", ["--verify", "--strict", "--deep", "--verbose=2", bundle]);
  // What App Review refuses, checked on the finished bundle.
  const problems = [];
  const programs = execFileSync("ls", [path.join(bundle, "Contents", "MacOS")], { encoding: "utf8" }).trim().split("\n");
  if (programs.length !== 1) problems.push(`Contents/MacOS has ${programs.join(", ")}: only the app itself belongs there`);
  const granted = entitlementsOf(bundle);
  // The last two keep a Supporter's backup folder open after a restart (commercial/backup_folder/access.rs):
  // the folder the person picks, and the security-scoped bookmark made of it.
  for (const key of ["com.apple.security.app-sandbox", "com.apple.security.network.client",
    "com.apple.security.files.user-selected.read-write", "com.apple.security.files.bookmarks.app-scope"]) {
    if (!granted.includes(`<key>${key}</key><true/>`)) problems.push(`the app is signed without ${key}`);
  }
  if (!existsSync(path.join(bundle, "Contents", "Resources", "PrivacyInfo.xcprivacy"))) problems.push("the app has no privacy manifest");
  // iCloud sync: CloudKit, the container and push on the app; on the sandbox test (ad hoc) and the extensions, none.
  const signed = parseEntitlements(granted);
  problems.push(...icloudFailures(signed, { what: "the app", store: !sandboxTest, platform: "macos" }));
  // Exported only with an App Store profile, which grants push for production alone.
  const push = signed["com.apple.developer.aps-environment"];
  if (!sandboxTest && push !== undefined && push !== "production") problems.push(`the app's com.apple.developer.aps-environment is ${push}, not production`);
  if (!sandboxTest) {
    for (const appex of ["Koona Pin Safari.appex", "Koona Pin Thumbnail.appex"]) {
      const inside = path.join(bundle, "Contents", "PlugIns", appex);
      if (!existsSync(inside)) problems.push(`${appex} is missing`);
      else if (!existsSync(path.join(inside, "Contents", "Resources", "PrivacyInfo.xcprivacy"))) problems.push(`${appex} has no privacy manifest`);
      else if (!entitlementsOf(inside).includes("<key>com.apple.security.app-sandbox</key><true/>")) problems.push(`${appex} is not sandboxed`);
      else problems.push(...icloudFailures(parseEntitlements(entitlementsOf(inside)), { what: appex, store: false, platform: "macos" }));
    }
  }
  const binary = readFileSync(path.join(bundle, "Contents", "MacOS", programs[0]));
  for (const [text, why] of [["NativeMessagingHosts", "the browsers' host registration"], ["latest.json", "the updater's endpoint"]]) {
    if (binary.includes(text)) console.warn(`Note: the program still contains "${text}" (${why}); it is not used in this build.`);
  }
  if (problems.length) {
    console.error(`\nNot a Mac App Store bundle:\n- ${problems.join("\n- ")}`);
    process.exit(1);
  }
  const pkg = exportBuild ? exportForStore(bundle, output, build) : null;
  console.log(`\n${path.relative(root, bundle)}\n${version} (${build}), sandboxed, signed ad hoc${sandboxTest ? ", id app.koona.pin.sandboxtest, no extensions" : ", with Safari and thumbnails"}`);
  console.log(pkg
    ? `${path.relative(root, pkg)}\nsigned for the App Store${validateBuild ? ", validated by App Store Connect" : ", not validated (--validate)"}; ${uploadBuild ? "uploaded to App Store Connect (TestFlight)" : "not uploaded (--upload)"}`
    : "not signed for the App Store (--export)");
  process.exit(0);
}
if (!env.KOONAPIN_FEEDBACK_URL) {
  console.error("KOONAPIN_FEEDBACK_URL is not set: the release build does not compile without it (supabase/README.md).");
  process.exit(1);
}
const identity = env.APPLE_SIGNING_IDENTITY;
const notarize = Boolean(identity) && Boolean(
  (env.APPLE_API_ISSUER && env.APPLE_API_KEY && env.APPLE_API_KEY_PATH) || (env.APPLE_ID && env.APPLE_PASSWORD && env.APPLE_TEAM_ID));
if (!identity) console.warn("APPLE_SIGNING_IDENTITY is not set: an unsigned (ad hoc) build without Safari; Gatekeeper needs the Mac owner's approval.");
else if (!notarize) console.warn("No notarization credentials (APPLE_API_* or APPLE_ID/APPLE_PASSWORD/APPLE_TEAM_ID): signed, not notarized.");

// A bundle left from an earlier build must not pass for this one.
rmSync(path.join(bundleDir, "macos", app), { recursive: true, force: true });

// Bundle settings live in tauri.macos-release.conf.json, not tauri.macos.conf.json, which Tauri
// merges into every macOS build including `cargo test` and dev. Without an identity "-" seals the
// bundle ad hoc (the linker alone signs only the executable); Tauri never notarizes an ad hoc one.
// Tauri makes the app only: its DMG gets a styled window only from Finder by AppleScript, which a
// CI runner (and a Terminal without Automation access) skips, so dmgbuild makes the image below.
const args = ["run", "tauri", "build", "--features", "public-release", "--bundles", "app",
  "--config", "src-tauri/tauri.macos-release.conf.json"];
if (!identity) args.push("--config", JSON.stringify({ bundle: { macOS: { signingIdentity: "-" } } }));
// Tauri signs but does not notarize: the Safari extension goes in after it, and that seals the app again,
// so this script notarizes the finished app itself. Without these variables Tauri skips notarization.
const notaryVars = new Set(["APPLE_API_ISSUER", "APPLE_API_KEY", "APPLE_API_KEY_PATH", "APPLE_ID", "APPLE_PASSWORD", "APPLE_TEAM_ID"]);
if (identity) run("bun", ["run", "extension:build"]);
run("bun", args, { env: Object.fromEntries(Object.entries(env).filter(([name]) => !notaryVars.has(name))) });

/**
 * dmgbuild (src-tauri/macos/dmg/requirements.txt, pinned by hash) in a virtual environment under
 * src-tauri/target, made again when the requirements change. It needs Python 3.10 or later; macOS's
 * own python3 is 3.9, so a newer one comes from PYTHON, mise, Homebrew or python.org.
 */
function dmgbuild() {
  const requirements = path.join(root, "src-tauri", "macos", "dmg", "requirements.txt");
  const venv = path.join(root, "src-tauri", "target", "dmgbuild");
  const stamp = path.join(venv, "requirements.sha256");
  const bin = path.join(venv, "bin", "dmgbuild");
  if (existsSync(bin) && existsSync(stamp) && readFileSync(stamp, "utf8") === sha256(requirements)) return bin;
  const candidates = [env.PYTHON, ...["3.14", "3.13", "3.12", "3.11", "3.10"].map((v) => `python${v}`), "python3"].filter(Boolean);
  const python = candidates.find((candidate) =>
    spawnSync(candidate, ["-c", "import sys; sys.exit(sys.version_info < (3, 10))"], { stdio: "ignore" }).status === 0);
  if (!python) throw new Error("dmgbuild needs Python 3.10 or later: `mise use -g python@3.13` (or Homebrew), or PYTHON=<path>");
  rmSync(venv, { recursive: true, force: true });
  run(python, ["-m", "venv", venv]);
  run(path.join(venv, "bin", "pip"), ["install", "--quiet", "--disable-pip-version-check", "--require-hashes",
    "--only-binary", ":all:", "-r", requirements]);
  writeFileSync(stamp, sha256(requirements));
  return bin;
}

/** notarytool's credentials: the App Store Connect API key, else the Apple ID (as Tauri picks them). */
const notaryCredentials = () => env.APPLE_API_KEY_PATH
  ? ["--key", env.APPLE_API_KEY_PATH, "--key-id", env.APPLE_API_KEY, "--issuer", env.APPLE_API_ISSUER]
  : ["--apple-id", env.APPLE_ID, "--password", env.APPLE_PASSWORD, "--team-id", env.APPLE_TEAM_ID];
/**
 * notarytool with the credentials. A failure names the subcommand and its exit status only: Node's own
 * error would print the whole command line, credentials included, into the terminal or the CI log.
 */
function notarytool(args, options = {}) {
  const result = spawnSync("xcrun", ["notarytool", ...args, ...notaryCredentials()], { encoding: "utf8", ...options });
  if (result.status !== 0) throw new Error(`notarytool ${args[0]} failed with status ${result.status}${result.stderr ? `: ${result.stderr.trim()}` : ""}`);
  return result.stdout;
}
/** Notarizes `file` (a DMG, or a ZIP of an app) and staples the ticket to `target`; Apple's log when it is not accepted. */
function notarizeAndStaple(file, target = file) {
  const result = JSON.parse(notarytool(["submit", file, "--wait", "--output-format", "json"]));
  if (result.status !== "Accepted") {
    try { notarytool(["log", result.id], { stdio: ["ignore", "inherit", "pipe"] }); } catch (error) { console.error(error.message); }
    throw new Error(`Notarization of ${path.basename(file)}: ${result.status} (${result.id})`);
  }
  console.log(`Notarized ${path.basename(file)} (${result.id})`);
  staple(target);
}

/** Tries of `stapler staple` and the wait before each next one. */
const STAPLE_TRIES = 5;
const STAPLE_WAIT_MS = 30_000;

/**
 * Staples the ticket, again after a pause when Apple's ticket service does not answer: right after
 * notarization the ticket may not be served yet, and a dropped connection to CloudKit (-1005,
 * stapler's error 68) failed the v2.0.0 build although Apple had accepted it.
 */
function staple(target) {
  for (let attempt = 1; ; attempt++) {
    try {
      run("xcrun", ["stapler", "staple", target]);
      return;
    } catch (error) {
      if (attempt >= STAPLE_TRIES) throw error;
      console.warn(`stapler staple failed (try ${attempt} of ${STAPLE_TRIES}); again in ${STAPLE_WAIT_MS / 1000} s`);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, STAPLE_WAIT_MS);
    }
  }
}

const output = publish.macos(version, arch);
rmSync(output, { recursive: true, force: true });
mkdirSync(output, { recursive: true });
const base = `koonapin-${version}-macos-${arch}`;
const built = path.join(bundleDir, "macos", app);
const dmg = path.join(output, `${base}.dmg`);
// The thumbnail extension, and Safari, signed with the app's Developer ID (the thumbnails ad hoc without one);
// then the app is notarized as a ZIP and the ticket stapled to it.
embedThumbnail(built, identity);
if (identity) embedSafari(built, identity);
noCloud(built);
if (notarize) {
  const submission = path.join(root, "src-tauri", "target", "notarize", `${base}.zip`);
  rmSync(path.dirname(submission), { recursive: true, force: true });
  mkdirSync(path.dirname(submission), { recursive: true });
  run("ditto", ["-c", "-k", "--sequesterRsrc", "--keepParent", built, submission]);
  notarizeAndStaple(submission, built);
}
// The ZIP: Koona Pin.app at its top. ditto keeps the bundle's metadata, signature and stapled ticket.
run("ditto", ["-c", "-k", "--sequesterRsrc", "--keepParent", built, path.join(output, `${base}.zip`)]);
// The updater's package (NP-051): the finished app in a gzipped tar with «Koona Pin.app» at its top, as
// the plugin unpacks it; no extended attributes or AppleDouble files, which the app does not need (its
// signature is in its files). Only a Developer ID build has one: an update must not install an ad hoc app.
const update = `${base}.app.tar.gz`;
if (identity) run("tar", ["--no-xattrs", "--no-mac-metadata", "-czf", path.join(output, update), "-C", path.dirname(built), app],
  { env: { ...env, COPYFILE_DISABLE: "1" } });
// The DMG: the app, a link to Applications, the window and volume icon of src-tauri/macos/dmg.
const dmgSettings = path.join(root, "src-tauri", "macos", "dmg");
run(dmgbuild(), ["-s", path.join(dmgSettings, "settings.py"), "-D", `app=${built}`, "-D", `here=${dmgSettings}`, "Koona Pin", dmg]);
// The image is signed, then notarized and stapled itself: Gatekeeper checks a downloaded DMG before the app inside.
if (identity) run("codesign", ["--force", "--sign", identity, "--timestamp", dmg]);
if (notarize) notarizeAndStaple(dmg);
const files = [`${base}.zip`, `${base}.dmg`, ...(identity ? [update] : [])];
const sums = files.map((file) => `${sha256(path.join(output, file))}  ${file}`);
const dirty = git("status", "--porcelain", "--untracked-files=no") ? " with uncommitted changes" : "";
const signature = identity ? `signed with Developer ID, ${notarize ? "notarized" : "not notarized"}, with Safari` : "unsigned (ad hoc), not notarized, without Safari";
writeFileSync(path.join(output, "SHA256SUMS.txt"),
  `${sums.join("\n")}\n\n${signature}; commit ${git("rev-parse", "--short", "HEAD")}${dirty}; built ${new Date().toISOString()}\n`);
console.log(`\n${sums.map((line) => line.replace(/^\S+ {2}/, `${path.relative(root, output)}/`)).join("\n")}\n${identity ? signature : "UNSIGNED (ad hoc): Gatekeeper needs the Mac owner's approval"}`);
