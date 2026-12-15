# Building from source

Koona Pin builds on Windows 11, on macOS 15 or later on Apple Silicon, and on current Linux distributions (Ubuntu, Debian, Fedora, Arch). The Mac's test build, release build and Safari extension are described in [macos-test.md](macos-test.md).

## Prerequisites

All platforms:

- **Bun**, the exact version in `.bun-version`. Node.js is not needed: scripts, Vite, Vitest, Playwright and the Tauri CLI all run on Bun.
- **Rust** through rustup. `rust-toolchain.toml` pins the version and rustup installs it on first use. Do not set `RUSTUP_TOOLCHAIN`, it overrides the file.

Windows:

- Microsoft C++ Build Tools (the "Desktop development with C++" workload).
- WebView2 Runtime (part of Windows 11).

Linux:

```bash
bash scripts/linux/deps.sh                                       # Tauri 2 system packages, uses sudo
curl -sSf https://sh.rustup.rs | sh -s -- -y --profile minimal   # rust-toolchain.toml picks the version
curl -fsSL https://bun.sh/install | bash -s "bun-v$(cat .bun-version)"
```

`deps.sh` knows Ubuntu, Debian, Fedora and Arch.

## Install and run

```powershell
bun install
bun run tauri dev
```

`tauri dev` starts Vite on `localhost:1420` and the app with hot reload. It opens your real library (`%APPDATA%\Koona\Pin`, `~/Library/Application Support/Koona/Pin` or `~/.local/share/Koona/Pin`). To keep a separate one while developing, point `KOONAPIN_DATA_DIR` at another folder:

```powershell
$env:KOONAPIN_DATA_DIR = "$PWD\.test-data\dev"; bun run tauri dev
```

```bash
KOONAPIN_DATA_DIR=$PWD/.test-data/dev bun run tauri dev
```

The app is single-instance per user: if an installed Koona Pin is running, a development build hands over to it and exits. Quit the installed one from its tray menu first.

On Linux with NVIDIA under Wayland, an empty or black window is a known WebKitGTK issue; `WEBKIT_DISABLE_DMABUF_RENDERER=1` works around it.

Always run scripts as `bun run <script>`. Bun is configured (`bunfig.toml`) not to load `.env` by itself; the scripts and `src-tauri/build.rs` read it where needed.

## Browser preview with demo data

```powershell
bun run dev
```

This serves the interface alone at `http://localhost:1420` in any browser. Without Tauri, the interface uses a demo adapter (`src/services/demo.ts`) with its own sample library in `localStorage`, in the language of the interface. It never touches a real SQLite library. The demo library is recreated on reload until you change something.

This is the fastest way to work on layout, and it is what the Playwright UI tests drive.

## Screenshots for the site and the stores

```bash
bun run site:shots:mac
bun scripts/store-assets.mjs
```

On a Mac, the first command shoots the real window of a debug build: the sample library of `scripts/shots/library.json` and the feeds of `scripts/shots/feeds.json`, in grid, list, reading, feeds, triage and sync views, light and dark, in English only. It writes `release/shots/app-en-<theme>-<view>.webp` (1920 px) and `-1280.webp`; copy them to koona-site's `pin/src/shots/` and the three README ones to `docs/shots/`. The script drives the page through `KOONAPIN_SHOTS_SOCKET` (`src-tauri/src/shots.rs`), which exists only in builds without `public-release`. Quit your own Koona Pin first, and allow Screen Recording for the terminal. The sync dialog comes from the browser preview, since the real one needs a plan and a second computer. `--view` and `--theme` take a list, to shoot only some (`bun scripts/site-screenshots-macos.mjs --view bundle,settings`). The second command makes the store images in `extension/store/en/`.

The help pages (koona.app/pin/help) also use four views, defined once in `scripts/lib/shots.mjs` (`HELP_VIEWS`) and shot by both scripts, all from the grid:

| View | What it shows |
| --- | --- |
| `bundle` | Three bookmarks added to the bundle (Ctrl-click, Export → Add to bundle), the «Bundle» capsule with «3» at the bottom right |
| `bundle-open` | The same bundle opened: its panel with the three rows, Copy as Markdown and Save .kpin… |
| `new-link` | New link with `https://earlytrail.org/coastal-walks` pasted, its preview, and Follow turned on with the feed's rate |
| `settings` | Settings at the top, its first section (General) |

The sample's sites do not exist, so the page pasted into New link and its feed answer from a file the scripts write and name in `KOONAPIN_SHOTS_PREVIEWS` (`src-tauri/src/shot_previews.rs`), read only by builds without `public-release`; its picture is one of `scripts/shots/previews`.

The Mac App Store screenshots come from the same script:

```bash
bun run store:shots:mac
```

It first builds the debug app with the Mac App Store feature (`bun scripts/build-test-app.mjs --appstore`, so the window has no update row, no AI assistants, Safari as its only browser and no backup folder), then shoots the ten images of `fastlane/screenshots/macos/en-US/01-library.png` … `10-bookmark.png` for `fastlane deliver`, in a story from keeping to finding: the library, a travel article read in place in the reading sheet over it, Sort inbox, Feeds on a post with a picture, New link with a pasted page and its feed offered, five cards selected in the large-card grid with the Move menu, the Bundle panel with a list of eight links ("Weekend cooking": three kitchen links and the Recipes collection) over the library, Reading mode in the free Dark theme with its text panel (the set's dark image), a search for "home" in the list (a title, tags, an address and a note match it), and a bookmark's editor (description, note, tags) in Travel (`APPSTORE_SET` in `scripts/site-screenshots-macos.mjs`; the bundle and Reading mode are shot last, as they change the library for the views after them). Each is the 1280 × 800 point window with the system's shadow, centred on a plain backdrop of 1440 × 900 points: 2880 × 1800 pixels, PNG without alpha (oxipng), no caption. The window keeps 1280 × 800 because a 1440 × 900 one does not fit under the menu bar and the Dock of a 14-inch MacBook. The store build opens no capture pipe and no Safari socket, so a sandboxed Koona Pin from TestFlight or the Mac App Store may stay open while it runs; Safari's connection is written into the sample library, and the app is started a second time to read it. `--view 03-inbox,04-feeds` shoots only those; `--hold` leaves the test app open after the shots. Retake the set when a shown screen changes, and look at every image before it is uploaded.

The store's sample is larger than the site's: `library.json`'s `more` adds 22 links (recipes, home, travel, the nested collections Home & kitchen › Recipes and Travel › Europe, six more links in the Inbox, notes, two duplicates, posts saved from the feeds, three more offline articles), and the script writes a link check of this morning into the library (two pages gone, three moved). To choose what goes into the set, `bun run store:shots:mac -- --candidates` shoots every view the store build can show, as the window alone, into `.test-data/store-shots/<name>.png` (`CANDIDATES`; `--view a,b` takes some of them by file or view name). Each view sets up its own state through the shots socket (clicks, typed text, SQL into the throwaway library) and waits for its own `ready` condition and for the page to settle (pictures loaded, no animation running):

| Candidate | What it shows |
| --- | --- |
| `library`, `library-dark` | All bookmarks in the compact grid |
| `inbox-pill` | The Inbox with its pill: nine new links, "about a minute", Sort |
| `triage`, `inbox-dark` | Sort inbox, light and dark |
| `read-in-place`, `read-in-place-dark` | An article on night trains read in the reading sheet over the dimmed library, White and Dark |
| `reading`, `aa` | Reading mode; the same in the Dark theme with the text panel (Aa) open |
| `feeds`, `feeds-light` | Feeds with a post open, dark and light |
| `saved-feeds` | Saved from feeds in large cards |
| `selection`, `bulk`, `moved` | Five cards selected: the selection bar; its Move menu in the large-card grid; the move done |
| `search` | A search for "home" in the list |
| `editor` | Travel with a bookmark's editor open (description, note, tags) |
| `tags` | The tag cloud and the library filtered by #recipe |
| `collection` | Home & kitchen in large cards, its sub-collection, the nested tree |
| `new-link` | New link opened from All, with the page's title and picture and its feed offered |
| `duplicates`, `link-check` | The two duplicate groups; the link check's gone and moved pages |
| `reading-queue`, `offline`, `favorites` | Reading and Offline in large cards; Favorites in the list |
| `share-list` | The Bundle panel over the library: "Weekend cooking", three kitchen links and the Recipes collection, eight in all |

The views that change the library (a move, the bundle, the place read to) run last. Paper and Sepia, the Supporter reading themes, cannot be shown: the test build has no StoreKit entitlement, so they stay locked.

On Windows, `bun run site:shots` shoots grid, list and the help's views through WebView2, with the same `--view` and `--theme`. The site's shots come from the Mac (its window has the traffic lights), so the Windows ones are for checking the views.

## The browser extension

```powershell
bun run extension:build
```

This writes unpacked extensions to `release/dev/chrome`, `release/dev/edge` and `release/dev/firefox`. Loading them and connecting them to a development build of the app is described in [extension.md](extension.md).

## Local builds without signing

| What | Command | Output |
| --- | --- | --- |
| App executable only | `bun run tauri build` | `src-tauri/target/release/` |
| Windows installer (NSIS), unsigned | `bun run build:installer` | `release/test/windows/<version>/`, installer and `SHA256SUMS.txt` |
| macOS test `.app` in a ZIP (on a Mac) | `bun run build:macos:test` | `release/test/macos/<version>/<arch>/`, ZIP, checksums and build metadata |
| macOS release `.app` in a ZIP and a `.dmg` (on a Mac) | `bun run build:macos` | `release/publish/macos/<version>/<arch>/` with `SHA256SUMS.txt`; the DMG by dmgbuild (Python 3.10+) |
| Linux `.deb`, `.rpm` and AppImage | `bun run build:linux` | `release/publish/linux/<version>/` with `SHA256SUMS.txt` |
| Android App Bundle for Google Play, signed with the upload key | `bun run build:android` | `release/publish/android/<version>/`: `koona-pin-<version>-<build>.aab`, `SHA256SUMS.txt` |
| Android App Bundle and arm64 APK for testing (debug key, a branch or changes) | `bun run build:android` | `release/test/android/<version>/` with `SHA256SUMS.txt` |
| The site's arm64 APK, signed with the site's own key (release.yml builds it into the GitHub Release) | `bun run build:android -- --site` | `release/publish/android/<version>/site/`: `koonapin-<version>-android-arm64.apk`, `SHA256SUMS.txt` (`release/test/…/site/` when not a clean commit of `origin/main`) |
| iOS Simulator `.app` (Apple Silicon) | `bun run build:ios:sim` | `release/test/ios-simulator/<version>/` |
| iPhone build for the App Store and TestFlight, signed for distribution | `bun run build:ios` | `release/publish/ios/<version>/`: `KoonaPin-<version>-<build>.ipa`, its dSYMs in a ZIP, `SHA256SUMS.txt` |
| Extension store packages | `bun run extension:build` | `release/publish/chrome/<version>/`, `release/publish/edge/<version>/` |
| Updater feed and release data | `bun run build:latest`, `bun scripts/build-release-data.mjs` | `release/publish/updates/<version>/`: packages with `.sig`, `latest.json`, `SHA256SUMS.txt`, `release.json`, and the macOS DMG with its `.sig` when `release/publish/macos/<version>/arm64/` has it |

Notes:

- `tauri.conf.json` keeps bundling off, so `bun run tauri build` makes no installer. Only `build:installer` makes one.
- `build:installer`, `build:linux` and `build:macos` compile with `--features public-release`, which requires `KOONAPIN_FEEDBACK_URL` at build time (the address the feedback dialog posts to). Copy `.env.example` to `.env` and set it, or set it in the environment; the environment wins. A public-release build accepts only the store builds of the extension, not the development build.
- `build:linux` compiles the binaries once on Void Linux and packs them per system, as CI does ([testing.md](testing.md#linux-compile-once-test-everywhere)). On macOS or Windows it runs each stage in Docker, in the CI's own images from GHCR: compile in `void`, the `.deb` in `debian`, the `.rpm` in `fedora`. That needs Docker; the images are amd64, so on Apple Silicon they run emulated and the compile stage takes a long while. Node modules, Cargo's target and download caches live in Docker volumes (`koona-build-*`), apart from the host's. On Linux it runs the stages directly, without Docker, and then needs the tools of all of them (`rpmbuild`, `dpkg-shlibdeps`, `objdump`) besides the packages of `deps.sh`.
- `bun run build:linux -- --from-ci <run id|v<version>>` builds nothing: it downloads the `koonapin-linux-x86_64` artifact of a CI run (for a tag, the newest `release.yml` run of it) with `gh`, checks it against its `SHA256SUMS.txt` and puts it in `release/publish/linux/<version>/`.
- `build:macos` makes an ad hoc signed bundle, which Gatekeeper asks the Mac owner to approve. With `APPLE_SIGNING_IDENTITY` (a Developer ID Application identity in the keychain) Tauri signs it and the script adds the Safari extension, signed the same way, and with `APPLE_API_ISSUER`, `APPLE_API_KEY`, `APPLE_API_KEY_PATH` (or `APPLE_ID`, `APPLE_PASSWORD`, `APPLE_TEAM_ID`) the script notarizes and staples the app. The DMG is made by dmgbuild with the window of `src-tauri/macos/dmg` ([macos-test.md](macos-test.md#release-build)), which needs Python 3.10 or later; with an identity it is signed with `codesign`, and with the notarization variables notarized and stapled as well.
- `bun scripts/build-macos.mjs --appstore` makes the sandboxed Mac App Store build (feature `store-appstore`: `cfg(macstore)` and `cfg(appstore)`, Supporter through StoreKit 2; its Swift bridge is compiled by `commercial/koona-appstore/build.rs` with Xcode's `swiftc`), `--export` its `.pkg` signed for the App Store, `--validate` App Store Connect's validation of it; `--sandbox-test` a copy under a test id, without the App Group and iCloud sync's entitlements, to run locally ([macos-test.md](macos-test.md#mac-app-store), [iCloud sync](#icloud-sync-in-the-app-store-builds)). It goes to `release/test/macos-appstore/`. `--export --upload` uploads the `.pkg` of a clean commit of `origin/main` to App Store Connect (TestFlight; `release/publish/macos-appstore/`), then runs `fastlane mac beta_notes` for that build number: App Store Connect holds an uploaded build back from every tester until it has the export compliance answer, and the lane waits for the build to be processed, gives the answer and sets «What to Test». If that step fails (no fastlane, no connection) the script says so and prints the command; the upload itself stands.
- The phone builds (NP-151) use the projects Tauri generated, committed in `src-tauri/gen/android` and `src-tauri/gen/apple`; Gradle and Xcode call `bun run tauri` of the root `package.json`. `build:android` needs the Android SDK with platform 37 and an NDK r28 or newer (`ANDROID_HOME`, `NDK_HOME`), JDK 17 or newer and the Rust target `aarch64-linux-android`; it checks that the APK keeps Android's 16 KB pages (`zipalign -P 16`, ELF LOAD alignment) and that the AAB carries the Rust library's symbol table for Play Console's crash stacks (Gradle's `debugSymbolLevel`); Gradle strips the library and takes the table out with the NDK of `NDK_HOME`, whose version it is given. `build:ios:sim` needs Xcode with the Simulator runtime of its own SDK (the Tauri CLI refuses an older one), XcodeGen, CocoaPods and the target `aarch64-apple-ios-sim`; its release build also rustup's `llvm-tools` (swift-rs keeps the plugins' Swift entry points exported with it), which `rust-toolchain.toml` does not list, so other builds don't download it: `rustup component add llvm-tools` (the script names the toolchain). The Android build also checks that the plugin forwards every callback of wry's WebViewClient. On Android a WebView older than 111 gets a native «Update Android System WebView» screen instead of the interface. The Simulator's build is signed for nothing.
- `build:android` signs for Google Play with the upload key of `.env` (`ANDROID_UPLOAD_KEYSTORE`, a PKCS12 file outside the repository; `ANDROID_UPLOAD_KEYSTORE_PASSWORD`, the key's password too; `ANDROID_UPLOAD_KEY_ALIAS`): the script passes them to Gradle in the environment (with Gradle's configuration cache and daemon off, so the password is neither stored in `gen/android/.gradle` nor kept by a process that outlives the build), `app/build.gradle.kts` signs the release with them, and Play signs what it delivers with the app signing key it keeps (Play App Signing). The upload key signs only a build of a clean commit of `origin/main` (the script fetches it first); any other build, and any build without the key, is signed with the debug key, which Play refuses. `--sign-test` signs a test build with the upload key and checks it, to try the signing path, and copies nothing. `versionName` is the app's version and `versionCode` the commit count of `HEAD`, as iOS's build number, or `--build <n>` for a second upload of the same commit (Play refuses a `versionCode` it has seen). The script checks both files (the package and the SDK levels as `app/build.gradle.kts` sets them, both versions, not debuggable, one signer for both, the upload key's when it is set, `bundletool validate` with the jar of `BUNDLETOOL` in `.env`, required for Play, and the 16 KB pages). Only a build of a clean commit of `origin/main` with the upload key goes to `release/publish/android/<version>/`, and only the AAB: phones refuse Play's updates over an APK of the upload key, so no such APK is copied anywhere. A build for Play refuses to overwrite an AAB of the same number there: pass `--build` with a higher one, or delete the file if it was never uploaded. Anything else goes to `release/test/android/<version>/` and is not for Play. `gradlew` is kept LF (`.gitattributes`), because Tauri rewrites it on every build; a Windows checkout made before that rule shows it changed until `git checkout -- src-tauri/gen/android/gradlew`. The AAB is uploaded in Play Console by hand.
- **Google Play's keys.** Play App Signing keeps the app signing key, and Play generates it: a new app is enrolled in quantum-ready hybrid signing with Google-generated keys (a classical key for Android 16 and older, a classical and an ML-DSA key for Android 17 and newer), and an own key cannot take part in that yet. So nothing is uploaded for it: the first release keeps Google's key, and Play Console → Test and release → App integrity → App signing shows its certificates. The owner makes only the upload key, once, outside the repository, with a backup kept apart from the build machine; keytool asks for the password (not on the command line), and a PKCS12 key has the store's password. Its path, alias and password go into `.env` as `ANDROID_UPLOAD_*` (`.env.example`):

  ```sh
  keytool -genkeypair -keystore <folder>/koona-pin-upload.p12 -storetype PKCS12 -alias upload -keyalg RSA -keysize 4096 -validity 10000 -dname "CN=Koona Pin upload"
  ```

  The first AAB uploaded registers the upload key; the App signing page then lists it under «Upload key». A lost upload key is replaced there with «Request upload key reset», which takes the certificate of a new one (`keytool -export -rfc -keystore <new>.p12 -alias upload -file upload_certificate.pem`). An APK for the site cannot carry Google's key: it is signed with a key of its own (`ANDROID_SITE_KEYSTORE`, `ANDROID_SITE_KEYSTORE_PASSWORD`, `ANDROID_SITE_KEY_ALIAS` in `.env`, a PKCS12 file outside the repository), so a phone moves between the Play build and the site's APK by reinstalling. `build:android -- --site` builds that APK only, refuses to run without the key and checks that the APK's signer is that key's certificate. `bun run ci:secrets ANDROID_SITE_` puts the keystore (as `ANDROID_SITE_KEYSTORE_BASE64`), its password and alias into the environment «release», where release.yml's `android` job signs the APK of every release with it and the draft gets `koonapin-<version>-android-arm64.apk` and `SHA256SUMS-android.txt`; without the secret a release goes without an APK, with a warning. Keep a copy of the keystore safe: without it no later APK installs over the one people have. koona.app does not offer the APK yet.
- **App Store screenshots** (`fastlane/screenshots/ios/en-US/`, described in `src-tauri/store/appstore/README.md`): `bun scripts/appstore-shots.mjs --app "release/test/ios-simulator/<version>/Koona Pin.app"` makes an iPhone 17 Pro Max Simulator when there is none (English (U.S.)), installs that build, writes the sample library of the site's shots, its previews and the feeds into the app's data container with the app stopped (through `src-tauri/examples/shots_library.rs`, the app's own restore) and sets the status bar to 9:41; `--shoot <file>` takes a screenshot without alpha (oxipng). The screens are reached by hand, and the Supporter sheet's prices come from a Debug Run from Xcode (the scheme's `Supporter.storekit`); the script's header says how.
- `build:ios` makes the App Store build (the same build runs in Xcode Cloud, by hand or on a tag `iphone-v<version>`: [xcode-cloud.md](xcode-cloud.md)): Tauri's CLI archives `aarch64-apple-ios` (and puts back the team and build number it writes into `gen/apple`), then `xcodebuild -exportArchive` signs it with `method` `app-store-connect` through Xcode's automatic, cloud-managed signing: no certificate or profile in the repository or the keychain. It needs what `build:ios:sim` needs with the target `aarch64-apple-ios`, and a separate App Store Connect API key of `.env` (`APPLE_STORE_KEY`, `APPLE_STORE_ISSUER`, `APPLE_STORE_KEY_PATH`; the `APPLE_API_*` key of notarization and CI stays a Developer key) with access to cloud-managed distribution certificates, which only the Admin role has, and `APPLE_TEAM_ID` (else the team in `APPLE_SIGNING_IDENTITY`). The build number (`CFBundleVersion`) is the commit count of `HEAD`, or `--build <n>` for a second upload of the same commit of main; the script fetches `origin/main` first (or warns that its copy may be out of date), and `--upload` refuses a worktree with changes or new files Git does not ignore, and a commit that is not on `origin/main`, with or without `--build`. The script checks the IPA (`scripts/lib/ios-checks.mjs`: the bundle id, both versions, an Apple Distribution signature of the team, an App Store profile, no `ITSAppUsesNonExemptEncryption`, `PrivacyInfo.xcprivacy`, StoreKit's commands and plugin in the binary, every asset of the web build embedded; for the share extension `PlugIns/KoonaPinShare.appex` its id, the app's versions, the same signature, its own profile and privacy manifest, and the App Group on both). Before the export it signs the archived extension ad hoc with its entitlements file, because Tauri's archive with an API key leaves it unsigned and the export would drop its App Group ([tauri#15663](https://github.com/tauri-apps/tauri/issues/15663)); the developer account needs the App Group `group.app.koona.pin`, the extension's id `app.koona.pin.share` and the App Groups capability on both ids with that group, made once in the developer portal: an App Store Connect API key cannot reach App Groups (Xcode's request answers 401), while it can make the profiles afterwards. The extension's versions are the app's, copied in by its build phase «The app's version»; `--validate` runs App Store Connect's validation (also of an IPA built already, `--ipa <file>`) and `--upload` uploads the IPA it has just built (`xcrun altool`). A build that is not a clean commit of `origin/main` goes to `release/test/ios/<version>/` and cannot be uploaded. While Tauri's edits are on disk Git skips `project.pbxproj` and the app's and the extension's `Info.plist` (skip-worktree), so the team cannot be staged; a build that was killed (SIGKILL, a closed terminal) cannot put them back: the next `build:ios` says so, clears skip-worktree and refuses to build while `DEVELOPMENT_TEAM` or `CFBundleVersion` differ from `HEAD`. Recover with `git checkout -- src-tauri/gen/apple`, or by hand `git update-index --no-skip-worktree` on those files; `git ls-files -v src-tauri/gen/apple | grep '^S'` lists what Git still skips. The privacy manifest is `gen/apple/koonapin_iOS/PrivacyInfo.xcprivacy` (the required-reason APIs of the release binary; the first upload's warnings complete it), and there is no export compliance key: the app uses standard algorithms outside the system's (rustls, ring), `YES` without an approved compliance code fails validation, and App Store Connect asks per build (standard algorithms; the French declaration only if the app is sold in France).
- `.kpin` lists and `koonapin://import?url=…` links open the app only where a package registered them. On macOS and Windows the bundler does it from `bundle.fileAssociations` and `plugins.deep-link` in `tauri.conf.json` (the macOS UTI is `app.koona.pin.list`, conforming to `public.json`); macOS registers the scheme only for an installed or opened `.app` bundle, so `bun run tauri dev` cannot test it. The `.deb` and the `.rpm` install `koonapin.desktop` with `MimeType=application/vnd.koona.list+json;x-scheme-handler/koonapin;` and `Exec=koonapin %U`, and `src-tauri/linux/koonapin-mime.xml` as `/usr/share/mime/packages/koonapin.xml` for `*.kpin`. The AppImage registers nothing unless AppImageLauncher (or a similar tool) integrates it: there a list is opened with **Import…** or by dropping the file on the window, and a `koonapin://` link does nothing. Whatever the system passes, the app takes only an existing `.kpin` file or a `koonapin://import?url=https://…` link (`src-tauri/src/open_requests.rs`) and asks before it reads or downloads anything.

Official releases are signed (Windows code signing, the update key and Firefox add-on signing); none of that is needed for local builds. An unsigned Windows installer works but triggers a SmartScreen warning. `bun run build:installer -- --sign` makes the signed installer in `release/publish/windows/<version>/`; it needs `SIGN_CERT_SHA1`, `signtool` and Certum SimplySign Desktop signed in, so it runs only on the maintainer's Windows computer.

**The version and its changelog go together.** The PR that bumps the app's version (`package.json`, `src-tauri/Cargo.toml`, the `koonapin` package in `src-tauri/Cargo.lock`, `src-tauri/tauri.conf.json`, `src-tauri/gen/apple/koonapin_iOS/Info.plist`, `src-tauri/gen/apple/project.yml`) also adds `changelog/<version>.md`: a `date` in the front matter and a few lines in plain English about what changed for people, the way the earlier files read. `bun run version:bump <x.y.z>` writes the number to all six places and starts the changelog file; `bun run release:tag` refuses to tag without it, the release's notes are taken from it, `release.json` carries it to the site's changelog page, and the update dialog shows it as «What's new».

## iCloud sync in the App Store builds

The Mac App Store build and the iPhone app carry the entitlements of iCloud sync ([architecture.md](architecture.md#icloud-app-store-builds)); no other build does.

| Build | File | iCloud sync's entitlements |
| --- | --- | --- |
| Mac App Store (`build-macos.mjs --appstore`) | `src-tauri/macos/KoonaPin.appstore.entitlements` | `com.apple.developer.icloud-services` = `CloudKit`, `com.apple.developer.icloud-container-identifiers` = `iCloud.app.koona.pin`, `com.apple.developer.aps-environment` = `production` |
| iPhone (`build:ios`, Xcode Cloud) | `src-tauri/gen/apple/koonapin_iOS/koonapin_iOS.entitlements` (from `gen/apple/project.yml`) | the same two iCloud keys and `aps-environment` = `development`, which the App Store export signs as `production`; `UIBackgroundModes` = `remote-notification` in its `Info.plist` |
| Everything else: the direct-download and test Mac builds, `--appstore --sandbox-test`, the share, Safari and thumbnail extensions | | none |

Push is there for CloudKit's silent notifications, which are meant to wake the other device to fetch; they show nothing and need no notification permission, so the app never asks for one. The engine runs manual ([architecture.md](architecture.md#icloud-app-store-builds), «When it syncs»), so on the iPhone the app takes the push from its delegate and runs a sync for it; the Mac App Store build registers for none and syncs on its timer. The checks hold both sides: `build-macos.mjs` refuses a Mac App Store bundle without the three keys and any other bundle (the app or an extension, of any Mac build) with an iCloud or push key, because macOS kills at launch an app that asks for iCloud or push without a profile granting them; `scripts/lib/ios-checks.mjs` refuses entitlements files that differ before the iPhone build starts (`build:ios`, Xcode Cloud's `prepare`) and, on the exported IPA, an app without CloudKit, the container, `aps-environment` = `production` and the background mode, or a share extension with any of them. So the plain `--appstore` bundle, signed ad hoc for the export, is killed at launch on a Mac; `--sandbox-test` drops the App Group, iCloud and push and starts.

What the developer account needs, once, before the first build with sync:

1. The container `iCloud.app.koona.pin` (Certificates, Identifiers & Profiles › Identifiers › iCloud Containers).
2. On the app id `app.koona.pin`: iCloud with CloudKit and that container, and Push Notifications. The extensions' ids need neither. Turning a capability on invalidates the profiles made before it; automatic signing (`--export` on the Mac, `build:ios`'s export and Xcode Cloud) makes new ones with the App Store Connect API key. The checks above, not the export, are what catch a signed build without the keys.
3. The CloudKit schema deployed to Production, once, by the owner, in CloudKit Console (Schema › Deploy Schema Changes), before the first TestFlight build with sync: the record type `Entity` with the encrypted fields `k` (String), `n` (Int64) and `s` (Bytes). TestFlight and App Store builds use the Production environment, which rejects a record type it does not know. A development build creates the type in the Development environment on its first save; deploy only once that is exactly the three fields, because a deployed type or field can never be renamed or removed.

## Phone builds: how the code is split

The phone builds (NP-151) share the Rust core and the React interface with the desktop. These rules keep the two apart as phone features are added:

- **Desktop-only is left out, not stubbed.** Desktop-only crates sit in the non-mobile target section of `src-tauri/Cargo.toml`; desktop-only modules and commands are behind `#[cfg(desktop)]` and registered only on desktop. A phone never gets a command that pretends to work.
- **Two Rust modules, one `run()`.** What only a desktop has lives in `src-tauri/src/desktop/` (the window and tray, updates, autostart, the AppImage, the browser host and its pipe, MCP, the desktop's commands); what only a phone has in `src-tauri/src/mobile/` (its folders, the end of its run). Both export the same functions (`hand_over`, `plugins`, `library_paths`, `prepare`, `setup`, `on_window_event`, `on_run_event`), picked at compile time as `platform`; `run()` in `lib.rs` calls those and the shared starts. Commands are registered in `src-tauri/src/ipc.rs`, the shared ones first and the desktop block last: per-item `cfg` lives there only. Commercial code stays in `commercial` folders, so Supporter's folder picker stays in `commercial/backup_folder.rs` behind `cfg(desktop)`.
- **`plugins/koona-mobile` hosts the WebView, nothing else:** system Back and the iOS edge swipe, the safe-area insets (on iOS the keyboard's height, with the WebView's own scroll pinned so a focused field never lifts the page), renderer loss, the WebView version check, the system's signals for the look (battery saver or Low Power Mode, low RAM, the text scale, iOS's Reduce Transparency; `src/platform/system.ts`), iOS 27.1's vertical bar on iPhone Duo (`src/platform/verticalBar.ts`), the status bar following the page's theme on iOS, the haptics as the system's own touch feedback (`src/platform/haptics.ts`), and later memory warnings and the iOS background task. Share intake, secure storage and store purchases get plugins of their own (`koona-share`, `koona-secrets`, and `commercial/koona-play`, Play Billing behind the Cargo feature `store-play`, so the site's APK carries no Play Billing and no `BILLING` permission). The Play build is `bun run build:android -- --play` (`tauri android build --features store-play`); in Rust the feature on Android is `cfg(play)` (build.rs), which gates the plugin and the commands of `billing/play.rs`, while their types stay exported for everyone. The App Store build sells through StoreKit 2 the same way: `commercial/koona-appstore` behind the feature `store-appstore`, `cfg(appstore)` on iOS and in the Mac App Store build (`billing/appstore.rs`), always on in `bun run build:ios` and behind `--appstore` in `bun run build:ios:sim`; the scheme's `Supporter.storekit` (`src-tauri/gen/apple`) gives its products to a Debug Run from Xcode in the Simulator, never to an archive.
- **`plugins/koona-share` is the phones' share sheet.** On Android `ShareActivity`, in its own process `:share` with no WebView and no Rust, writes each shared link as one JSON file to `filesDir/share-queue/`; on iOS the share extension `app.koona.pin.share` (the Xcode target `koonapin_Share` of `gen/apple/project.yml`, its Swift in `plugins/koona-share/ios-extension`, no WebView, no Rust, no network) writes the same file to `share-queue/` in the App Group container `group.app.koona.pin`, which the app and the extension both carry in their entitlements; the library stays in the app's own container. The file is `<request_id>.json`, written as `.tmp`, synced and renamed; the examples in `queue-fixtures` are tested from Rust, Kotlin and Swift (`swift test` in `ios-extension`). The words are made from `phone.share` of `src/locales` by `bun run locales:android` and `bun run locales:ios`. The app crate's `share_queue.rs` takes the queue in when the library opens, on every resume and, as soon as a share lands while the app runs (Android: the plugin's watch on the folder; iOS: the extension's Darwin notification `app.koona.pin.share.queued`), through the capture path with the share's `request_id`, so a file read twice stays one bookmark.
- **Types that cross IPC are never `cfg`-gated.** `src/bindings` are written by `cargo test` on a desktop; a `#[ts(export)]` type behind `cfg(mobile)` would never be exported. Only commands and native glue are gated.
- **No new files "beside the library" on phones.** On a phone the app's data folder is backed up nowhere and its cache folder may be cleared by the system; anything new goes through an explicit place (the planned `AppDirs`, NP-153), and secrets go to the Keystore or the Keychain, not to files.
- **Shared interface code asks what the app can do, not which system it is on.** Rust reports the build's capabilities (`src-tauri/src/capabilities.rs`: file manager, tray, autostart, updates, browser capture, MCP, quit, folder picker, share intake, haptics, purchase, the in-app third-party notices) with the platform, injected as `window.__KOONA__` before the page's scripts and read in `src/platform/`. Shared components check `capabilities`; the desktop's own calls are `desktopApi` in `src/services/api.ts`, null without them. `isMobile` and `platform` are used only in `src/platform/` and in `src/main.tsx`, which picks the shell by platform, not by width.
- **Two shells that never import each other.** `src/shell/desktop/` holds the desktop's window (the window bar, the update, capture status, its dialogs and keys), `src/shell/phone/` the phone's; the state both show lives in `src/app/` by concern, and components both use stay in `src/components/`. `src/shell/boundaries.test.ts` checks the imports (no ESLint here). Since NP-072b the phone has its own screens, sheets, navigation pill and Fold rail (`src/shell/phone/README.md`); the desktop's library window is `src/shell/desktop/Workspace.tsx`.
- **Nothing leaves the phone through Android backup or device transfer** (`allowBackup="false"` and `res/xml/data_extraction_rules.xml`): the app's folder holds the sync identity and the account, and a copy would clone the device.
- **Hand edits in the generated projects** (`src-tauri/gen`): edge to edge in `MainActivity.kt`, the SDK levels and the upload key's signing in `app/build.gradle.kts`, `windowSoftInputMode`, `fontScale` and `fontWeightAdjustment` (Bold text) in the activity's `configChanges` (a recreated activity gets a WebView without the koona-mobile plugin; a display size change, `density`, still recreates it: taking it in needs the WebView to follow the new density), `allowBackup` and the extraction rules in the manifest, the `bun` pre-build script, iOS 18 and the iPhone-only device family (`TARGETED_DEVICE_FAMILY: 1`; an iPad opens the app in compatibility mode) in `gen/apple/project.yml`, with `koonapin_iOS/PrivacyInfo.xcprivacy`, and Xcode Cloud's hooks in `gen/apple/ci_scripts` with the Xcode Cloud branch of the pre-build script ([xcode-cloud.md](xcode-cloud.md)). Port them when Tauri regenerates the projects.

## Releases

A release is the tag `v<version>` on a commit of `main`, a GitHub Release built from it, and its data deployed to koona.app. `bun run release` shows where the release of this checkout's version stands and the next step; it changes nothing.

1. `bun run version:bump 0.12.0` in a branch, write `changelog/0.12.0.md`, open the pull request and merge it.
2. `bun run release:tag` on `main` (equal to `origin/main`, nothing uncommitted): checks the version and the changelog, then creates and pushes `v0.12.0`. `-- --dry-run` only checks.
3. The tag starts `.github/workflows/release.yml`. It checks the tag again and waits for the commit's CI on `main` (the check `CI`), refusing a commit whose CI is not green, because the release does not test again: the Linux pipeline with `release: true` only compiles and packs (the packages are then signed for the updater). It builds macOS for Apple Silicon (`build:macos`), and puts it all in a **draft** GitHub Release whose notes come from the changelog file.
4. On the Windows computer, `git switch --detach v0.12.0`, then `bun run release:windows`: builds and signs the installer, uploads it to the draft as `koonapin_<version>_x64-setup.exe` with `SHA256SUMS-windows.txt`, and starts `release.yml`'s finalize from the tag (`gh workflow run release.yml --ref v0.12.0 -f tag=v0.12.0`: the environment holding the update key lets in tags only). `-- --no-build` uploads an installer already built from the tag's commit; `-- --no-finalize` leaves finalize for later. Do not publish the draft by hand: finalize publishes it. One published too early has no `latest.json` and is not on koona.app; `bun run release:windows -- --redraft` turns it back into a draft and goes on.
5. Finalize signs the installer for the updater, writes `latest.json` (`build:latest`) and `release.json` signed with the update key (`scripts/build-release-data.mjs`), attaches them and publishes the release. `build-release-data.mjs` also takes the draft's macOS DMG (`release/publish/macos/<version>/arm64/`), signs it with the update key bound to the version and lists it as `files.macos` of `release.json`, so the site offers it at `/pin/downloads/<version>/koonapin-<version>-macos-arm64.dmg`. The Mac's `.app.tar.gz`, made by a Developer ID build and signed for the updater in the draft, goes into `latest.json` as `macos-aarch64` (the key Koona Pin 1.2.2 and later read; earlier versions read `darwin-aarch64` and cannot install, so they get nothing) and into `release.json` as `files.macosUpdate`, so koona-deploy serves it. Run by hand with `only: linux`, it publishes without a new Windows installer.
6. Its job «Deploy to koona.app» streams the release data (`release.json`, `latest.json`, `SHA256SUMS.txt`, and every file `release.json` lists with its `.sig`: the packages, the Mac's update and the macOS DMG) over SSH to the server's `koona-deploy` (`ssh deploy@<host> app v0.12.0`), which checks every signature against the update key's public half before it serves them: updates come from koona.app, not from GitHub (Р-60). Without `DEPLOY_HOST` it is skipped with a warning; a failed deploy reruns alone (`gh run rerun <run> --failed`).

The site itself (the pages of koona.app and koona.app/pin, its Caddy configuration and the server's `koona-deploy`) lives in its own repository, `andmetoo/koona-site`, and is released from there. Its release-dependent pages (the landing's download block, `/pin/downloads/`, `/pin/changelog/`) read `release.json` at request time, so a new app release needs no site build. The addresses this repository relies on (`ORIGIN`, `BASE`, the site's languages) are in `scripts/lib/site.mjs`.

**Why the Windows installer is built on the maintainer's computer.** Tauri signs while it bundles: first `koonapin.exe`, `koonapin-host.exe`, `koonapin-mcp.exe` and the uninstaller, then it packs them into the NSIS installer. Signing a finished `setup.exe` afterwards would leave the programs inside it unsigned, and NSIS cannot be repacked without rebuilding. Certum signs only through SimplySign on that computer, so the release installer is built there, and the Windows job of `ci.yml` runs only the Rust tests.

The GitHub release has, for version `<v>`: `koonapin_<v>_amd64.deb`, `koonapin-<v>-1.x86_64.rpm`, `koonapin-<v>-x86_64.AppImage` with their `.sig`, `koonapin-<v>-macos-arm64.zip` and `.dmg` (the DMG with its `.sig` from finalize), `koonapin_<v>_x64-setup.exe` with its `.sig`, `SHA256SUMS-linux.txt`, `SHA256SUMS-macos.txt`, `SHA256SUMS-windows.txt`, `SHA256SUMS.txt`, `latest.json` and `release.json` with its `.sig` of the updates.

### Repository secrets

Set once from `.env` with `bun run ci:secrets` (`scripts/ci-secrets.mjs`: each value goes to `gh secret set` on its standard input, `--dry-run` only lists them), or one by one with `gh secret set <name>`:

| Secret | Used for |
| --- | --- |
| `KOONAPIN_FEEDBACK_URL` | The feedback address compiled into release builds. Without it a pull request build uses a placeholder; a release fails. |
| `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `PADDLE_ENVIRONMENT` | Supporter sign-in and payments. Without them the build turns Supporter off, except a store's release build (Google Play, the App Store): without the first two it does not compile, since it would sell nothing and offer no Restore purchases. |
| `TAURI_SIGNING_PRIVATE_KEY`, `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | The updater's signatures (`.sig`) of the packages and the installer. Secrets of the **environment `release`**, not of the repository (`ci:secrets` puts them there): it lets in jobs started from a tag `v*` only, and only `release.yml`'s draft and finalize declare it, so no pull request, branch or run on `main` can read the key. |
| `APPLE_CERTIFICATE`, `APPLE_CERTIFICATE_PASSWORD`, `APPLE_SIGNING_IDENTITY`, `APPLE_API_ISSUER`, `APPLE_API_KEY`, `APPLE_API_PRIVATE_KEY` | Developer ID signing and notarization of the macOS build, and its Safari extension (the certificate as base64 `.p12`, the App Store Connect key as the text of its `.p8`). Environment `release`, like the update key: only the macOS job of `release.yml` declares it. `bun run ci:secrets APPLE_` sets just these, reading the `.p12` from `APPLE_CERTIFICATE_PATH` and the `.p8` from `APPLE_API_KEY_PATH`, and prints names only. Without them macOS is signed ad hoc, without Safari. |

The CI images in GHCR (`koona-ci-*`) should be public, so `build:linux` pulls them without logging in.

Besides the environment, the repository guards releases with two rulesets on tags `v*`: only administrators create them, and nobody moves or deletes one. Workflows of pull requests from forks run only after a maintainer approves them (Settings → Actions → «Require approval for all external contributors»).

## Where outputs go

Everything meant to leave the repository goes under `release/`, which Git ignores. One file defines the folders: [`scripts/lib/paths.mjs`](../scripts/lib/paths.mjs).

- `release/publish/` — for people and stores.
- `release/test/` — for a test machine only, never published.
- `release/dev/` — for this computer only (unpacked extensions).

Tool working folders are not outputs and nothing should be taken from them by hand: `src-tauri/target` (Cargo and Tauri) and `dist/` (the built interface that Tauri embeds).

## Cleaning test leftovers

Each test run and smoke script keeps its own folder in `.test-data`, and Rust tests leave `koonapin-*` folders in the system temp folder. They add up quickly.

```powershell
bun run clean                 # .test-data (except libraries), test-results, playwright-report, koonapin-* in temp
bun run clean -- --list       # show what the generated folders take; removes nothing
bun run clean -- --cargo      # also the Cargo build folders: the next build starts from scratch
```

Anything changed in the last 30 minutes is kept, so a test running in another terminal keeps its folder. `release/` is never touched. `bun run clean` runs by itself before `check`, `test:native`, `test:host`, `test:extension`, `test:extension:firefox`, `build:installer` and `build:linux`.

## Troubleshooting

- After moving the project folder, if `cargo test` cannot find files under `target\...\tauri-*\out`: `cargo clean -p tauri --manifest-path src-tauri/Cargo.toml`.

Checks before sending a change are in [testing.md](testing.md).

## Store listings

The texts and pictures of the App Store and Google Play listings are files in [`fastlane/`](../fastlane/), sent with [fastlane](https://fastlane.tools) (`mise` or Homebrew; 2.243 was used). The builds are not: `scripts/build-ios.mjs` and `scripts/build-macos.mjs` upload those. Nothing here submits a version for review.

| Command | What it does |
| --- | --- |
| `fastlane check` | Every text against the stores' length limits, the Mac texts against words a store refuses (other systems, prices), every screenshot's pixel size and alpha channel. Sends nothing |
| `fastlane mac listing` | The same for the Mac App Store listing of the version in `tauri.conf.json`, as a dry run. With `upload:true`: texts, screenshots and review information to App Store Connect |
| `fastlane ios listing version:<x.y.z>` | The iPhone listing of the version being prepared; `upload:true` sends it. The version is always named: the iPhone app is live, and without one fastlane would make a version |
| `fastlane mac beta_notes build:<n>` | «What to Test» (`fastlane/testflight/what_to_test.txt`) and the export compliance answer for a TestFlight build (it waits until the build is processed); the internal group has the build once the answer is given, and nobody is notified. `scripts/build-macos.mjs --upload` runs it for the build it uploads. `external:true group:<name>` also submits it to beta review for a group of outside testers |
| `fastlane android listing` | Google Play: validated without a change; `upload:true` sends texts and pictures. Needs `PLAY_JSON_KEY_PATH`, the JSON key of a Play Console service account |
| `fastlane pull` | The live App Store texts back into `fastlane/metadata`, to compare with git. Refuses while that folder has changes that are not committed (`force:true` loses them) |
| `fastlane android pull` | The live Google Play texts and pictures into `fastlane/metadata/android`. Run it once before the first `upload:true`: those files were written from the first release's notes and never compared with the live listing |

- **Layout.** `fastlane/metadata/ios` and `fastlane/metadata/macos` (one folder per language, `en-US` only: English is the listing's only language), `fastlane/screenshots/ios` and `fastlane/screenshots/macos`, `fastlane/metadata/android/en-US` with `images/` as `supply` names them. The name, the subtitle, the privacy URL, the copyright and the categories are the app's, shared by both Apple platforms: they are kept once, under `metadata/ios`, and the Mac lane lays them in when it sends. The description, keywords, promotional text and «What's New» are each platform's own.
- **«What's New».** With the key at hand the lanes ask App Store Connect what is released: a platform's first version has no «What's New» (a `release_notes.txt` there is refused, so the Mac listing has none until its second version), and a new version whose `release_notes.txt` still equals the released one's is refused too.
- **A text goes out with the build it describes.** A sentence about something a build does (asking the icon service, a new feature) is added to the description in the change that ships that build, not earlier: an upload in between would describe an app nobody has.
- **The key** is the upload's: `APPLE_STORE_KEY`, `APPLE_STORE_ISSUER`, `APPLE_STORE_KEY_PATH` of `.env`.
- **Review information** (a contact's name and phone, the review account, the notes for App Review) is private and never in this repository: the lanes read it from `KOONA_STORE_REVIEW_DIR`, by default `doc/appstore/fastlane/<platform>/review_information/` with one file per field (`first_name.txt`, `last_name.txt`, `phone_number.txt`, `email_address.txt`, `demo_user.txt`, `demo_password.txt`, `notes.txt`). Without the folder App Store Connect keeps what it has. `fastlane pull` moves what it downloads there.
- **What fastlane cannot fill**, so it stays by hand: App Privacy (its action signs in with an Apple ID and a second factor, not the API key), the in-app purchases and their review screenshot (`fastlane/iap-review/supporter.png`), content rights, availability and pricing, agreements; on Play, data safety, the content rating, target audience and app access. The answers are in `src-tauri/store/appstore/README.md` and `src-tauri/store/play/README.md`.

