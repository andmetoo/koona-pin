// The entitlements of iCloud sync (docs/decisions.md «iCloud sync»), checked on signed bundles: the App
// Store builds, Mac (build-macos.mjs --appstore) and iPhone (ios-checks.mjs), must carry CloudKit with the
// app's container and push for CloudKit's silent notifications; every other bundle must carry none of it.
// macOS kills at launch an app that asks for iCloud or push without a provisioning profile granting them
// (an App Group alone does not stop an ad hoc app), so the direct-download build, the test builds, the ad
// hoc sandbox test and the extensions must never ask for these.
import { execFileSync } from "node:child_process";

/** The app's one CloudKit container, as the app's code names it (commercial/koona-icloud). */
export const container = "iCloud.app.koona.pin";

const services = "com.apple.developer.icloud-services";
const containers = "com.apple.developer.icloud-container-identifiers";
/** The push entitlement under its name on each platform: macOS prefixes it, iOS does not. */
const push = { macos: "com.apple.developer.aps-environment", ios: "aps-environment" };

/** Keys of iCloud or push in any spelling, which a bundle outside the App Store builds must not have. */
export const cloudKey = (key) => key.startsWith("com.apple.developer.icloud") || key.startsWith("com.apple.developer.ubiquity")
  || key === push.macos || key === push.ios;

/**
 * Entitlements as an object, from a plist's text (codesign's --xml output, or an .entitlements file's
 * contents); an empty text (an unsigned or entitlement-free bundle) is no entitlements.
 */
export function parseEntitlements(text) {
  const source = String(text).trim();
  if (!source) return {};
  return JSON.parse(execFileSync("plutil", ["-convert", "json", "-o", "-", "-"], { input: source, encoding: "utf8" }));
}

/**
 * What is wrong with the iCloud entitlements of `entitlements` (an object) for a bundle named `what`.
 * `store`: whether it is the app of an App Store build, which must have them; anything else must not.
 * `platform`: macos or ios, for the name of the push key. One line per failure.
 */
export function icloudFailures(entitlements, { what, store, platform }) {
  const failures = [];
  if (!store) {
    const found = Object.keys(entitlements).filter(cloudKey);
    if (found.length > 0) failures.push(`${what} has ${found.join(", ")}: only the App Store app may ask for iCloud or push`);
    return failures;
  }
  const list = (key) => (Array.isArray(entitlements[key]) ? entitlements[key] : []);
  if (!list(services).includes("CloudKit")) failures.push(`${what} has no ${services} with CloudKit`);
  if (!list(containers).includes(container)) failures.push(`${what} has no ${containers} with ${container}`);
  const unknown = list(containers).filter((id) => id !== container);
  if (unknown.length > 0) failures.push(`${what} names other containers too: ${unknown.join(", ")}`);
  const environment = entitlements[push[platform]];
  if (environment !== "production" && environment !== "development") failures.push(`${what} has no ${push[platform]}`);
  const other = push[platform === "macos" ? "ios" : "macos"];
  if (other in entitlements) failures.push(`${what} has ${other}, the other platform's name for the push entitlement`);
  return failures;
}
