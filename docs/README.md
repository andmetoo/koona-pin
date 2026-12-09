# Koona Pin documentation

- [Agent guide (`AGENTS.md`)](../AGENTS.md) — entry point, architecture invariants, fast check matrix and workflow rules for AI coding agents.
- [Architecture](architecture.md) — the desktop and phone shells, the native messaging host and the extension, IPC, the SQLite library, capture, reading mode, feeds, sync, backups, the updater and security boundaries.
- [Building](building.md) — prerequisites, running in development, the browser preview, desktop and phone builds and where outputs go.
- [Testing](testing.md) — fast targeted checks and full suites, the Linux matrix and visual baselines.
- [Release checklist](release-checklist.md) — end-to-end verification checklist across desktop, mobile and browser extensions before publishing a release.
- [macOS builds and testing](macos-test.md) — the test and release builds on a Mac, signing and notarization, the Safari extension inside the app and what was checked by hand.
- [iPhone builds in Xcode Cloud](xcode-cloud.md) — App Store and TestFlight builds in Xcode Cloud (`iphone-v*` tags and manual runs).
- [Browser extension](extension.md) — how capture works, supported browsers, where people install it, loading the extension unpacked, native host registration, store builds.
- [Translating](translating.md) — how locales work, adding a string or a language, and the glossary of interface terms.
- [Translation review](translation-review.md) — how the current copy should be corrected so it reads as a person wrote it, and so it follows Apple’s writing guidelines.
- [Desktop design basics](design.md) — desktop colour tokens (`--np-*`), typography, icons, themes and where they live in code.
- [Phone design: Paper & Glass](mobile-design.md) — mobile and foldable design system (`--ph-*`), glass levels, sheets, gestures, Fold rail and iPhone Duo column layout.
- [The `.kpin` list format](kpin/README.md) — the specification of shareable lists of links and feeds, its JSON Schema and examples (CC0).
- [Technical decisions](decisions.md) — the key choices and why they were made.
- [How it is built](how-it-is-built.md) — how the maintainer directs and reviews the AI coding agents that write most of the code.

See also, in the repository root: [README](../README.md), [CONTRIBUTING](../CONTRIBUTING.md), [SECURITY](../SECURITY.md), [LICENSING](../LICENSING.md), [TRADEMARKS](../TRADEMARKS.md), the [commercial license](../LICENSE-COMMERCIAL.md) and the [CLA](../CLA.md).
