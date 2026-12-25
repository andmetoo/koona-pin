// The checks of an App Store IPA, the same for the local build (build-ios.mjs) and Xcode Cloud's
// (xcode-cloud.mjs check, docs/xcode-cloud.md): what App Store Connect and App Review would refuse, and
// what the store build must carry. Only facts are printed, never the signing identity or the team.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { icloudFailures, parseEntitlements } from "./icloud-entitlements.mjs";
import { app, appEntitlements, appGroup, bundleId, extensions } from "./ios.mjs";

/** A key of a property list file, as PlistBuddy prints it; undefined when the key is missing. */
export const plist = (file, key) => {
  const result = spawnSync("/usr/libexec/PlistBuddy", ["-c", `Print :${key}`, file], { encoding: "utf8" });
  return result.status === 0 ? result.stdout.trim() : undefined;
};

/** The App Groups of an entitlements file. PlistBuddy prints the array as «Array {», one group per line, «}». */
const groups = (file) =>
  (plist(file, "com.apple.security.application-groups") ?? "")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && line !== "Array {" && line !== "}");

/**
 * The property list inside a provisioning profile (a signed CMS message that carries it as it is), read
 * without `security cms`, which needs a default keychain that a build machine may lack.
 */
function profilePlist(file) {
  const bytes = readFileSync(file);
  const start = bytes.indexOf("<?xml");
  const end = bytes.indexOf("</plist>", start);
  if (start < 0 || end < 0) return "";
  return bytes.subarray(start, end + "</plist>".length);
}

/** The entitlements a signed bundle carries, as an object (iCloud's checks). */
const signedEntitlements = (bundle) =>
  parseEntitlements(execFileSync("codesign", ["-d", "--entitlements", "-", "--xml", bundle],
    { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }));

/**
 * The entitlements files the iPhone build signs with, before any build: the app's must ask for iCloud sync
 * (CloudKit, the container, push), the extensions' for none of it (scripts/lib/icloud-entitlements.mjs).
 */
export function entitlementsFileFailures() {
  return [
    ...icloudFailures(parseEntitlements(readFileSync(appEntitlements, "utf8")), { what: path.basename(appEntitlements), store: true, platform: "ios" }),
    ...extensions.flatMap(({ entitlements }) =>
      icloudFailures(parseEntitlements(readFileSync(entitlements, "utf8")), { what: path.basename(entitlements), store: false, platform: "ios" })),
  ];
}

/**
 * Strings of the App Store build in the app's binary: the commands and the StoreKit plugin that exist
 * only with the feature store-appstore (cfg(appstore), ipc.rs and commercial/koona-appstore). Without
 * them the build sells through Paddle, which App Review refuses.
 */
const storeMarkers = ["start_appstore_purchase", "restore_appstore_purchases", "init_plugin_koona_appstore"];

/**
 * What the app's code must carry, checked on the app's executable or on the Rust library before it is
 * linked (xcode-cloud.mjs serve): StoreKit's side of store-appstore, and every asset of the web build
 * `dist` embedded by its hashed name (Tauri's custom-protocol, not a devUrl build). One line per failure.
 */
export function contentFailures(file, dist) {
  const failures = [];
  const bytes = readFileSync(file);
  const name = path.basename(file);
  const missing = storeMarkers.filter((marker) => !bytes.includes(marker));
  if (missing.length > 0) failures.push(`${name} lacks ${missing.join(", ")}: not built with the feature store-appstore`);
  const assets = existsSync(path.join(dist, "assets")) ? readdirSync(path.join(dist, "assets")) : [];
  if (assets.length === 0) failures.push(`${dist}/assets is empty: the web build the binary should embed is missing`);
  const absent = assets.filter((asset) => !bytes.includes(`/assets/${asset}`));
  if (absent.length > 0) failures.push(`${name} does not embed ${absent.length} of the web build's ${assets.length} assets (${absent.slice(0, 3).join(", ")})`);
  return failures;
}

/**
 * Checks the IPA's app and its extensions; `work` is an empty folder to unpack into, `dist` the web build the
 * binary must embed (Tauri's custom-protocol assets, by their hashed names). Returns the failures, one line
 * each, and a summary of what was checked.
 */
export function checkIpa(ipa, { team, version, build, work, dist }) {
  const unpacked = path.join(work, "ipa");
  execFileSync("ditto", ["-x", "-k", ipa, unpacked]);
  const bundle = path.join(unpacked, "Payload", app);
  const info = path.join(bundle, "Info.plist");
  const failures = [];
  const expect = (what, actual, wanted) => {
    if (actual !== wanted) failures.push(`${what} is ${actual ?? "missing"}, not ${wanted}`);
  };
  expect("CFBundleIdentifier", plist(info, "CFBundleIdentifier"), bundleId);
  expect("CFBundleShortVersionString", plist(info, "CFBundleShortVersionString"), version);
  expect("CFBundleVersion", plist(info, "CFBundleVersion"), build);
  expect("MinimumOSVersion", plist(info, "MinimumOSVersion"), "18.0");
  expect("ITSAppUsesNonExemptEncryption", plist(info, "ITSAppUsesNonExemptEncryption"), undefined);
  // Every app with document types must answer it (ITMS-90737): the app reads a copy of a list.
  expect("LSSupportsOpeningDocumentsInPlace", plist(info, "LSSupportsOpeningDocumentsInPlace"), "false");
  const privacy = path.join(bundle, "PrivacyInfo.xcprivacy");
  if (!existsSync(privacy)) failures.push("PrivacyInfo.xcprivacy is missing");
  else if (spawnSync("plutil", ["-lint", "-s", privacy]).status !== 0) failures.push("PrivacyInfo.xcprivacy is not a valid plist");

  // The binary: the App Store build's StoreKit side, and the web build embedded (not a devUrl build).
  const executable = plist(info, "CFBundleExecutable");
  const binary = executable && path.join(bundle, executable);
  if (!binary || !existsSync(binary)) failures.push("the app's executable is missing");
  else failures.push(...contentFailures(binary, dist));

  if (spawnSync("codesign", ["--verify", "--deep", "--strict", bundle]).status !== 0) failures.push("the signature does not verify");
  // codesign -dv writes to stderr; only facts are printed below, never the identity or the team.
  const signature = spawnSync("codesign", ["-dv", "--verbose=4", bundle], { encoding: "utf8" }).stderr;
  if (!/^Authority=Apple Distribution: /m.test(signature)) failures.push("it is not signed with an Apple Distribution certificate");
  // Without a team given (Xcode Cloud may not say), the signature's: the profile and both bundles must agree on it.
  const given = Boolean(team);
  team ||= signature.match(/^TeamIdentifier=([A-Z0-9]{10})$/m)?.[1];
  if (!team) failures.push("the signature names no team");
  else if (!signature.includes(`TeamIdentifier=${team}\n`)) failures.push("it is signed by another team");
  const entitlementsFile = path.join(work, "entitlements.plist");
  writeFileSync(entitlementsFile, execFileSync("codesign", ["-d", "--entitlements", ":-", bundle]));
  expect("application-identifier", plist(entitlementsFile, "application-identifier"), `${team}.${bundleId}`);
  if (plist(entitlementsFile, "get-task-allow") === "true") failures.push("get-task-allow is on (a development signature)");
  expect("beta-reports-active", plist(entitlementsFile, "beta-reports-active"), "true");
  const profileFile = path.join(work, "profile.plist");
  writeFileSync(profileFile, profilePlist(path.join(bundle, "embedded.mobileprovision")));
  if (plist(profileFile, "ProvisionedDevices") !== undefined) failures.push("the profile lists devices: it is not an App Store profile");
  expect("the profile's team", plist(profileFile, "TeamIdentifier:0"), team);
  // The App Group on the app and the extension (koona-share's queue), and the extension signed and versioned as the app.
  if (!groups(entitlementsFile).includes(appGroup)) failures.push(`the app's entitlements have no App Group ${appGroup}`);
  // iCloud sync: CloudKit with the app's container, and push signed for production by the App Store profile.
  failures.push(...icloudFailures(signedEntitlements(bundle), { what: "the app", store: true, platform: "ios" }));
  const pushEnvironment = plist(entitlementsFile, "aps-environment");
  if (pushEnvironment !== undefined) expect("aps-environment", pushEnvironment, "production");
  if (plist(info, "UIBackgroundModes:0") !== "remote-notification" || plist(info, "UIBackgroundModes:1") !== undefined) {
    failures.push(`UIBackgroundModes is ${plist(info, "UIBackgroundModes")?.replace(/\s+/g, " ") ?? "missing"}, not remote-notification alone`);
  }
  for (const { appex, id } of extensions) {
    const extension = path.join(bundle, "PlugIns", appex);
    if (!existsSync(extension)) {
      failures.push(`PlugIns/${appex} is missing`);
      continue;
    }
    const extensionInfo = path.join(extension, "Info.plist");
    expect(`${appex}'s CFBundleIdentifier`, plist(extensionInfo, "CFBundleIdentifier"), id);
    expect(`${appex}'s CFBundleShortVersionString`, plist(extensionInfo, "CFBundleShortVersionString"), version);
    expect(`${appex}'s CFBundleVersion`, plist(extensionInfo, "CFBundleVersion"), build);
    if (!existsSync(path.join(extension, "PrivacyInfo.xcprivacy"))) failures.push(`${appex} has no PrivacyInfo.xcprivacy`);
    const extensionSignature = spawnSync("codesign", ["-dv", "--verbose=4", extension], { encoding: "utf8" }).stderr;
    if (!/^Authority=Apple Distribution: /m.test(extensionSignature)) failures.push(`${appex} is not signed with an Apple Distribution certificate`);
    const extensionEntitlements = path.join(work, `${appex}.entitlements.plist`);
    writeFileSync(extensionEntitlements, execFileSync("codesign", ["-d", "--entitlements", ":-", extension]));
    expect(`${appex}'s application-identifier`, plist(extensionEntitlements, "application-identifier"), `${team}.${id}`);
    if (!groups(extensionEntitlements).includes(appGroup)) failures.push(`${appex}'s entitlements have no App Group ${appGroup} (tauri#15663)`);
    if (plist(extensionEntitlements, "get-task-allow") === "true") failures.push(`${appex}'s get-task-allow is on`);
    failures.push(...icloudFailures(signedEntitlements(extension), { what: appex, store: false, platform: "ios" }));
    if (!existsSync(path.join(extension, "embedded.mobileprovision"))) failures.push(`${appex} has no provisioning profile`);
  }
  const summary = `${bundleId} ${version} (${build}), Apple Distribution, ${given ? "the expected team" : "one team throughout"}, an App Store profile, `
    + "no export compliance key, the privacy manifest present, StoreKit's commands and plugin (store-appstore), the web build "
    + "embedded, iCloud sync's CloudKit container and production push with the remote-notification background mode; "
    + `the share extension signed alike, with the App Group ${appGroup} and without iCloud`;
  return { failures, summary };
}
