#!/bin/bash
# Koona Pin Commercial License (LICENSE-COMMERCIAL.md, see NOTICE.md in `commercial`).
#
# Runs examples/cloudkit_check.rs against the real container in its Development environment, in a
# bundle signed as the Mac App Store build is: App Sandbox and the shipped sandbox entitlements,
# plus iCloud (CloudKit) with the container. It is signed for development, with the Xcode-managed
# Mac development profile of app.koona.pin (made by Xcode's automatic signing), embedded in the
# bundle. Nothing is uploaded and nothing in the developer account changes.
#
#   src-tauri/commercial/koona-icloud/scripts/cloudkit-check.sh [--no-sandbox] [--no-network]
#   src-tauri/commercial/koona-icloud/scripts/cloudkit-check.sh driver [--automatic|--mixed]
#   src-tauri/commercial/koona-icloud/scripts/cloudkit-check.sh cases [--at-once]
#   src-tauri/commercial/koona-icloud/scripts/cloudkit-check.sh all      every check above, one after the other
#                                                                        (`bun run test:icloud`)
#
# It ends with status 1 when a check's last line is not `result: ok`.
#
# `KOONA_ICLOUD_TRACE=1` in the environment prints every event and command of the transport.
#
# The team is read from the profile and never printed.
set -euo pipefail
here="$(cd "$(dirname "$0")/.." && pwd)"
tauri="$(cd "$here/../.." && pwd)"
out="$tauri/target/cloudkit-check"
sandbox=true
network=true
example=cloudkit_check
pass=()
for arg in "$@"; do
  case "$arg" in
    --no-sandbox) sandbox=false ;;
    --no-network) network=false ;;
    # The driver over the real container (examples/driver_check.rs): two libraries as two devices.
    driver) example=driver_check ;;
    # The driver's harder cases (examples/driver_cases.rs); --at-once: two devices open at the same moment.
    cases) example=driver_cases ;;
    all) example=all ;;
    --automatic|--mixed|--at-once) pass+=("$arg") ;;
    *) echo "unknown argument $arg" >&2; exit 2 ;;
  esac
done
if [ "$example" = all ] && [ $# -ne 1 ]; then
  echo "all takes no other argument: it runs every check as it is" >&2
  exit 2
fi

profiles="$HOME/Library/Developer/Xcode/UserData/Provisioning Profiles"
profile=""
for candidate in "$profiles"/*.provisionprofile; do
  [ -e "$candidate" ] || continue
  name="$(security cms -D -i "$candidate" 2>/dev/null | plutil -extract Name raw -o - - 2>/dev/null || true)"
  if [ "$name" = "Mac Team Provisioning Profile: app.koona.pin" ]; then profile="$candidate"; fi
done
[ -n "$profile" ] || { echo "No Mac development profile for app.koona.pin: let Xcode's automatic signing make one." >&2; exit 1; }
mkdir -p "$out"
security cms -D -i "$profile" >"$out/profile.plist"
team="$(plutil -extract Entitlements.com\\.apple\\.developer\\.team-identifier raw -o - "$out/profile.plist")"
identity="$(security find-identity -v -p codesigning | awk -F'"' '/Apple Development/ {print $2; exit}')"
[ -n "$identity" ] || { echo "No Apple Development signing identity in the keychain." >&2; exit 1; }

# Builds an example, puts it into a signed bundle and runs it with the arguments that follow its name.
check() {
local example="$1"; shift
(cd "$tauri" && MACOSX_DEPLOYMENT_TARGET=15.0 cargo build --quiet --release -p tauri-plugin-koona-icloud --example "$example")

app="$out/KoonaPinCloudKitCheck.app"
rm -rf "$app"
mkdir -p "$app/Contents/MacOS"
cp "$tauri/target/release/examples/$example" "$app/Contents/MacOS/cloudkit-check"
cp "$profile" "$app/Contents/embedded.provisionprofile"
cat >"$app/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleIdentifier</key><string>app.koona.pin</string>
  <key>CFBundleExecutable</key><string>cloudkit-check</string>
  <key>CFBundleName</key><string>Koona Pin CloudKit check</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>0.0.1</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>LSMinimumSystemVersion</key><string>15.0</string>
</dict>
</plist>
PLIST

# The Mac App Store build's sandbox (src-tauri/macos/KoonaPin.appstore.entitlements) and the iCloud
# entitlements iCloud sync adds, in the Development environment.
entitlements="$out/check.entitlements"
cat >"$entitlements" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>com.apple.application-identifier</key><string>$team.app.koona.pin</string>
  <key>com.apple.developer.team-identifier</key><string>$team</string>
  <key>com.apple.developer.icloud-container-identifiers</key><array><string>iCloud.app.koona.pin</string></array>
  <key>com.apple.developer.icloud-services</key><array><string>CloudKit</string></array>
  <key>com.apple.developer.icloud-container-environment</key><string>Development</string>
  <key>com.apple.security.app-sandbox</key><$sandbox/>
  <key>com.apple.security.network.client</key><$network/>
  <key>com.apple.security.files.user-selected.read-write</key><true/>
  <key>com.apple.security.files.bookmarks.app-scope</key><true/>
  <key>com.apple.security.application-groups</key><array><string>group.app.koona.pin</string></array>
</dict>
</plist>
PLIST
codesign --force --sign "$identity" --entitlements "$entitlements" --options runtime "$app" 2>&1 | sed "s/$team/<team>/g" | grep -v ": replacing existing signature$" || true
codesign --verify --strict "$app"
# What the bundle is signed with, the team masked.
codesign -d --entitlements - --xml "$app" 2>/dev/null | plutil -convert xml1 -o - - | sed "s/$team/<team>/g" >"$out/signed.entitlements"
echo "signed: sandbox=$sandbox network.client=$network ($(grep -c '<key>' "$out/signed.entitlements") entitlements, see target/cloudkit-check/signed.entitlements)"
"$app/Contents/MacOS/cloudkit-check" "$@" 2>&1 | sed "s/$team/<team>/g" | tee "$out/last.log"
[ "$(tail -n 1 "$out/last.log")" = "result: ok" ]
}

if [ "$example" != all ]; then
  check "$example" ${pass[@]+"${pass[@]}"}
  exit
fi
failed=()
for run in "cloudkit_check" "driver_check" "driver_cases" "driver_cases --at-once"; do
  echo "--- $run ---"
  # In a subshell of its own, and not on the left of `||`: there bash ignores `set -e` in the whole
  # function, and a build that failed would go on to run the example built before.
  set +e
  # shellcheck disable=SC2086
  (set -e; check $run)
  status=$?
  set -e
  [ "$status" -eq 0 ] || failed+=("$run")
done
if [ ${#failed[@]} -gt 0 ]; then
  printf 'failed: %s\n' "${failed[@]}"
  exit 1
fi
echo "every check against the real container passed"
