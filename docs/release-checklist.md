# Release checklist

Verification checklist for a Koona Pin release candidate. Automated gates run in `.github/workflows/ci.yml` and `.github/workflows/release.yml` ([`building.md`](building.md#releases), [`testing.md`](testing.md)); items below cover end-to-end release readiness across desktop, mobile and browser extensions.

## 1. Scope, versions and reproducibility

- [ ] App version matches across all six files (`bun run version:bump` prints one version for `package.json`, `src-tauri/Cargo.toml`, `src-tauri/Cargo.lock`, `src-tauri/tauri.conf.json`, `src-tauri/gen/apple/koonapin_iOS/Info.plist` and `src-tauri/gen/apple/project.yml`).
- [ ] `changelog/<version>.md` exists with valid front matter (`date: YYYY-MM-DD`) and user-facing bullet items in plain English.
- [ ] If `extension/src/` changed, `VERSION` in `extension/src/version.js` is bumped (`ext-v<version>` releases each number once on AMO and the web stores).
- [ ] Toolchains and lockfiles are clean (`.bun-version`, `bun.lock`, `rust-toolchain.toml`, `src-tauri/Cargo.lock`), `bun run check` and `bun run check:bindings` pass, and CI on `main` is green.
- [ ] No test data, local `.env` values or signing secrets are tracked or bundled into deliverables.

## 2. Library safety and core scenarios

- [ ] Save a link from the app and from the browser extension, search for it (including Cyrillic / CJK and 1–2 character terms), edit fields, undo (`Ctrl Z` / `⌘Z`) and restart.
- [ ] Repeated capture delivery (`request_id`) neither creates duplicates nor resurrects a deleted bookmark.
- [ ] Import (Netscape HTML, OPML, `.kpin` list, full JSON backup) does not silently overwrite user edits and previews `.kpin` contents before importing.
- [ ] Schema migrations from earlier `SCHEMA_VERSION` test libraries (`bun scripts/open-test-libraries.mjs`) preserve all records and create `backups/koonapin.before-vN.db` before migrating.
- [ ] Automatic WAL-safe backup (`VACUUM INTO`) and restore from a backup copy work end to end on a non-empty test library.
- [ ] Error handling on locked, read-only, damaged or newer-schema SQLite files leaves the file untouched byte-for-byte and shows a clear error code screen.

## 3. Interface, accessibility and locales

- [ ] Changed screens follow [`design.md`](design.md) (desktop `--np-*`) and [`mobile-design.md`](mobile-design.md) (phone `--ph-*`) in both light and dark themes.
- [ ] Keyboard navigation, visible focus rings, `Escape` layer dismissal, `Cmd`/`Ctrl` shortcuts and `prefers-reduced-motion: reduce` work on changed views.
- [ ] `bun run test` (locale key/plural/placeholder parity) and `bun run test:ui -- --grep @languages` pass without truncated UI labels at `800×550` and `1600×800` (desktop) and large text scales `1.3` / `2.0` (phone).
- [ ] Bundled fonts (Onest and Literata) render offline with zero external font requests.

## 4. Platform packages

### Desktop (Windows, macOS, Linux)

- [ ] **Windows 11 (`x64`):** signed NSIS per-user installer (`koonapin_<version>_x64-setup.exe`) installs without admin rights, registers Native Messaging manifests in `HKCU`, updates cleanly over the previous release, and removes host keys on uninstall.
- [ ] **macOS 15+ (`arm64`):** Developer ID signed, notarized and stapled `.dmg` and `.app.tar.gz`; native traffic lights align with the toolbar; Quick Look `.kpin` thumbnail extension and embedded Safari extension (`Koona Pin Safari.appex`) pass `codesign --verify --strict --deep`.
- [ ] **Linux (`x86_64`):** `.deb` (Debian 13, Ubuntu 26.04), `.rpm` (Fedora 44) and AppImage pass `check-glibc.sh` (`<= 2.39`), the AppImage also starts on Ubuntu 24.04 with its window drawn; all start under Wayland and X11, hand over on second launch, render cleanly in WebKitGTK (with CJK/Cyrillic IME composition), and register native messaging manifests.

### Phones (Android, iOS)

- [ ] **Android:** `bun run build:android -- --play` passes package, version, SDK level, upload-key signature, `bundletool validate`, 16 KB page alignment (`zipalign -P 16` + ELF LOAD) and `check-apk-billing.mjs` checks; Share sheet queues links when the app is closed; system Back, rotation, Fold two-pane rail and process restart preserve the library.
- [ ] **iOS:** `bun run build:ios` passes bundle ID, version, Apple Distribution signature, App Store profiles, `PrivacyInfo.xcprivacy` and `group.app.koona.pin` App Group checks on both the app and `KoonaPinShare.appex`; Share from Safari works with the app closed; edge-swipe Back, Dynamic Type, VoiceOver and iPhone Duo layout work in Simulator / TestFlight.

## 5. Extension, security boundaries and updater

- [ ] Unpacked dev extension ID is excluded from `--features public-release` builds; store extension IDs (`Chrome`, `Edge`, `Firefox`, `Safari` appex) connect over the per-user pipe/socket.
- [ ] Capture queue survives browser and app restarts; no local HTTP port (`127.0.0.1:28765`) is open.
- [ ] `net_guard` blocks loopback, private/link-local IPs (IPv4 and IPv6) and redirects to local addresses across metadata, reader, offline images, link check and feed fetches.
- [ ] `latest.json`, `release.json` and update packages carry valid minisign `.sig` files bound to `<version>`, and upgrading from the previous published release succeeds.
