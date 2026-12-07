#!/bin/sh
# Xcode Cloud, after xcodebuild (docs/xcode-cloud.md): build:ios's checks on the IPA Xcode Cloud exported
# for App Store Connect (bundle id, versions and build number, Apple Distribution and App Store profiles,
# the App Group on the app and the share extension, both privacy manifests, StoreKit's side of
# store-appstore, the web build embedded). A failed check fails the run.
set -eu
if [ "${CI_XCODE_CLOUD:-}" != "TRUE" ] || [ -z "${CI_PRIMARY_REPOSITORY_PATH:-}" ]; then
  echo "ci_post_xcodebuild: not in Xcode Cloud; nothing to check" >&2
  exit 0
fi
. "$(cd "$(dirname "$0")" && pwd)/tools.sh"
cd "$CI_PRIMARY_REPOSITORY_PATH"
install_bun
bun scripts/xcode-cloud.mjs check
