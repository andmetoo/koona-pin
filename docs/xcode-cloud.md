# iPhone builds in Xcode Cloud

The App Store build of the iPhone app (the one `bun run build:ios -- --upload` makes on a Mac,
[building.md](building.md)) also builds in Xcode Cloud, started by hand or by a new tag `iphone-v…`,
and goes to App Store Connect and TestFlight. No GitHub Actions take part.

## The workflow

Product **Koona Pin** (the app `app.koona.pin`, repository `andmetoo/koona-pin`), two workflows as
Ko Notes has them: **iPhone Release** and **iPhone Manual Build**.

| Setting | Value |
| --- | --- |
| Project | `src-tauri/gen/apple/koonapin.xcodeproj` |
| Environment | Xcode and macOS «Latest Release» (27.2, 27B52, on macOS 27.2.1 in December 2026, what the local builds use); clean builds |
| Start conditions | iPhone Release: a new tag `iphone-v*`. iPhone Manual Build: by hand on `main` |
| Action | Archive, iOS, scheme `koonapin_iOS` |
| Distribution | iPhone Release: App Store Connect, TestFlight and App Store. iPhone Manual Build: TestFlight internal testing only |
| Environment variables | `KOONAPIN_SYNC_URL`, `KOONAPIN_FEEDBACK_URL`, `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `PADDLE_ENVIRONMENT`, as secrets, with the values of `.env` (`build.rs` bakes them in); `PADDLE_ENVIRONMENT` is `production` (a release build with `sandbox` has Supporter off, `service_of` in `billing.rs`); `KOONAPIN_TEAM_ID` (secret) only if Xcode Cloud's signing ever needs the team in the project |

A release: bump the version (`bun run version:bump`), merge, then push a new tag on the commit:

```bash
git tag iphone-v2.31.0 origin/main
```

```bash
git push origin iphone-v2.31.0
```

The tag only starts «iPhone Release». Its name is a label: what is built is the commit's version from
`tauri.conf.json`, numbered by Xcode Cloud's counter. A tag is made once and never moved or pushed
again: Xcode Cloud started nothing for a tag deleted and pushed again under a name it had built
before (08.12.2026), so a second try takes a new name (`iphone-v2.31.0-2`). A build for testers only,
not for the App Store, is «iPhone Manual Build» started by hand on `main` (App Store Connect › Koona
Pin › Xcode Cloud › iPhone Manual Build › Start Build, or Xcode's Report navigator).
Nothing is submitted for review: that stays a step in App Store Connect.

## Why the hooks: Tauri's CLI is not there

Locally `tauri ios build` runs xcodebuild, and the Xcode project's «Build Rust Code» phase calls back
into it: `tauri ios xcode-script` asks the running `tauri ios build` for its options (the Cargo
features, above all `store-appstore`, and `tauri/custom-protocol`, `--lib`, the `--config` merges)
over a WebSocket on 127.0.0.1 whose address and token it finds in `gen/apple/.tauri/cli-options-server.json`
(tauri-cli 2.12.5, `crates/tauri-cli/src/mobile/mod.rs`). Without it the phase fails («the `tauri ios
build` command must be running while Xcode builds the app»), and a build without `store-appstore`
would sell through Paddle, which App Review refuses. Xcode Cloud runs plain xcodebuild, so:

- **`ci_scripts/ci_post_clone.sh`** (next to the `.xcodeproj`, where Xcode Cloud looks for it) installs
  Bun of `.bun-version` and rustup with the channel of `rust-toolchain.toml`, `aarch64-apple-ios` and
  `llvm-tools` in the home folder (both checked against their published checksums), runs
  `bun scripts/xcode-cloud.mjs prepare`, `bun install --frozen-lockfile` and the web build. `prepare`
  does what `tauri ios build` does before xcodebuild: the app's `CFBundleShortVersionString`,
  `agvtool new-version -all <build>`, the team on both targets when it has one (`KOONAPIN_TEAM_ID`, else
  `CI_TEAM_ID` if it is a ten-character team id; in this product it is not, so the project keeps none
  and Xcode Cloud's automatic signing uses the product's team), the empty `assets`
  folder; it writes `.env` for `build.rs` from the workflow's variables and Tauri's options to
  `gen/apple/build/xcode-cloud-options.json`. It stops first if a variable is missing, or the Tauri configuration has something it does not take over
  (`bundle.resources`, file associations, extra Info.plist files).
- **The «Build Rust Code» phase** (`gen/apple/project.yml`) sees that options file only in Xcode
  Cloud. Then it runs `xcode-script` under `bun scripts/xcode-cloud.mjs serve`, which serves those
  options the way Tauri's CLI does. On a Mac the phase is as before.
- **`ci_scripts/ci_post_xcodebuild.sh`** runs `bun scripts/xcode-cloud.mjs check`: the checks of
  `build:ios` (`scripts/lib/ios-checks.mjs`) on the IPA Xcode Cloud exported for App Store Connect:
  bundle id, versions and build number, an Apple Distribution signature and App Store profiles of one
  team, the App Group `group.app.koona.pin` on the app and the share extension, iCloud sync's
  CloudKit container, `aps-environment` = `production` and the `remote-notification` background mode
  on the app and none of it on the extension, both privacy
  manifests, no export compliance key, StoreKit's commands and plugin in the binary (`store-appstore`)
  and every asset of the web build embedded. A failed check turns the run red, **but Xcode Cloud
  uploads the export anyway** (build 4 of 07.12.2026 reached App Store Connect after its check had
  failed). So what must never reach TestFlight is checked before the archive is finished: `prepare`
  (variables, build number, the entitlements files) and `serve`, which fails the «Build Rust Code» phase when the Rust
  library lacks StoreKit's side of `store-appstore` or any asset of the web build. The signing checks
  can only report afterwards: a red run's build is not one to submit.

Xcode Cloud signs the archive itself (cloud-managed certificates, automatic signing), so the app and
the extension are signed with their entitlements files and keep the App Group: `build:ios`'s ad hoc
re-signing for [tauri#15663](https://github.com/tauri-apps/tauri/issues/15663) is not needed there
(that issue comes from Tauri archiving with signing off), and `check` would catch it if it were.

When Tauri's CLI is updated, compare `write_options` and `CliOptions` in its `mobile/mod.rs` with
`scripts/xcode-cloud.mjs`; a changed protocol fails the phase with Tauri's own message. The scripts
never print the workflow's variables.

## Build numbers

Xcode Cloud numbers its builds itself: its export writes its own counter (`CI_BUILD_NUMBER`) into
`CFBundleVersion` of the app and the extension, whatever the archive says (build 4 of 07.12.2026
archived 757, the commit count, and shipped 4; Apple's «Setting the next build number for Xcode Cloud
builds»). So the cloud builds do not follow the commit count of `build:ios` and Android's
`versionCode`: they take Xcode Cloud's counter, which grows by one with every run of the product (failed
runs too), and `prepare` stamps the archive with it as well. The counter was started once above 2.30.0
(753), the last upload from a Mac (App Store Connect › Koona Pin › Xcode Cloud › Settings › Build
Number › Next Build Number); `prepare` refuses a number at or below 753. A build from a Mac for the same
version afterwards takes `bun run build:ios -- --upload --build <n>` with a number above Xcode Cloud's
latest.

## Setup (once, outside the repository)

1. In Xcode, open `src-tauri/gen/apple/koonapin.xcodeproj`, then Integrate › Create Workflow… (Xcode
   27; not the Product menu). Pick a Developer Team for the product: Xcode writes it into
   `project.pbxproj`, which must not be committed (the repository is public; `prepare` sets the team
   from `CI_TEAM_ID`). Grant the Xcode Cloud GitHub app access to `andmetoo/koona-pin` and choose the
   app Koona Pin. This made the product `koonapin_iOS` (07.12.2026) and
   `koonapin.xcodeproj/xcshareddata/xcodecloud/manifest.json`, committed. The wizard's «Default»
   workflow was turned into «iPhone Release» through the API; the build it started on `main` was
   cancelled (a commit without these hooks cannot build there).
2. The two workflows as in the table above (App Store Connect API: `ciWorkflows`); «iPhone Manual
   Build» is a duplicate of «iPhone Release» made in App Store Connect, so it has the same environment
   variables, which the API cannot set. A
   `PATCH` replaces the start conditions as a set: send all of them, or the ones left out are dropped.
3. Its environment variables: App Store Connect › Koona Pin › Xcode Cloud › Manage Workflows › iPhone
   Release › Environment › Environment Variables, the five names with the values of `.env`, each
   marked Secret (Xcode Cloud then shows asterisks in its logs). The API has no field for them.
4. For iCloud sync, in the developer account: iCloud (CloudKit, the container `iCloud.app.koona.pin`)
   and Push Notifications on `app.koona.pin`, and the CloudKit schema deployed to Production by the
   owner before the first TestFlight build with sync ([building.md](building.md#icloud-sync-in-the-app-store-builds)).
   Xcode Cloud's automatic signing makes the profiles with both capabilities itself; nothing in the
   workflow changes. A TestFlight build always uses CloudKit's Production environment, so without the
   deployed schema its first upload fails.
