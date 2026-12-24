# Koona Pin

Your bookmarks, reading list, feeds and curated link lists, in one file on your device. Koona Pin is a local-first bookmark library and feed reader for Windows, macOS, Linux, Android and iPhone. Save any page in one click from Chrome, Edge, Firefox or Safari (or from your phone's Share sheet), read articles later in a calm serif column, follow sites through their feeds, and share curated `.kpin` lists. It works offline.

- **Where your data lives:** in a SQLite file on your device, with free automatic daily backups next to it ([paths](#privacy-and-where-your-data-lives)). No Koona server holds a copy of your library.
- **What the app sends out:** no analytics, telemetry or crash reports. It connects to the sites you save, read and follow; to Google's favicon service for missing site icons; on desktop, to `koona.app` once a day for updates; only when you explicitly publish or manage a shared list, to `addme.dev`; with Supporter, to the Koona server about your plan, to the zero-storage end-to-end encrypted sync relay, and to your own S3-compatible storage ([full list](#privacy-and-where-your-data-lives)).
- **What it costs:** nothing. Everything in [What it does](#what-it-does) is free, local backups included. [Supporter](#supporter), optional ($1.49 a month, $9.99 a year or $29.99 once), adds sync between devices, automatic backup folders, S3-compatible archives, two extra reading themes, and up to 5 Author lists on `addme.dev/pin`.

**[Download for Windows, macOS and Linux](https://koona.app/pin/downloads/)** · [Android on Google Play](https://play.google.com/store/apps/details?id=app.koona.pin) · [iPhone on the App Store](https://apps.apple.com/app/id6824566988) · [Curated lists (`addme.dev/pin`)](https://addme.dev/pin/) · [koona.app/pin](https://koona.app/pin/)

![Koona Pin in the light theme: bookmarks in a compact grid with pictures, site names and titles; the Bookmarks and Feeds tabs, Inbox, Reading, collections and tags in the sidebar](docs/shots/app-en-light-grid-1280.webp)

![Feeds in three columns: the Feeds mode's sidebar with All, Today, Saved from feeds and the followed feeds, a list of posts with unread ones marked, and the open post on a card on the right](docs/shots/app-en-light-feeds-1280.webp)

![Reading mode in the dark theme: the Reading queue on the left, an article in one serif column on the right](docs/shots/app-en-dark-reading-1280.webp)

## What it does

### Capture & organize

- **One-button capture.** The browser extension saves the current page to Koona Pin even when the app window is closed. On desktop, «New link» (`⌘N` / `Ctrl N`) previews the page's title, cover image and feed before saving; paste a link anywhere (`⌘V` / `Ctrl V`) or drop it onto the window to save at once. On Android and iPhone, paste a link or save from any app's Share sheet.
- **Inbox card stack.** New links arrive in Inbox as a stack of cards: `←` moves to Trash, `→` keeps, the heart adds to Favorites, and the collection where links from that site usually go is suggested.
- **Collections, tags & views.** Nest collections up to three levels deep, add tags, favorites and personal notes on every link, and switch between grid, compact grid and list views in light or dark theme. Drag bookmark cards directly from anywhere on the card onto a collection, tag, Favorites, Reading, Trash or a bundle; use arrow keys + Shift for keyboard multi-select.
- **Fast search & housekeeping.** Filter titles, sites and tags as you type (`⌘K` / `Ctrl K` from anywhere). Find and merge duplicates, check for broken links, refresh previews, undo with `⌘Z` / `Ctrl Z`, review sidebar notifications in one place, and restore deleted links from the 30-day Trash.

### Reading mode & feeds

- **Reading mode & unlimited Reading list.** Send links to Reading with `R`, the card menu, or «Save to Reading» in the extension (`Alt+Shift+L`). Opening a link shows its Bookmark Card right away while the article loads quietly into one serif column beside the Reading queue (`J`/`K` between articles, `Tab` between queue and article, `⌫` removes from Reading). The `Aa` panel adjusts text size, column width, font and theme, and Reading remembers where you stopped.
- **Offline copies.** «Save for offline» keeps an article's text and pictures on your device for reading without a connection (or enable it automatically for every article opened from Reading in Settings). Offline copies are never uploaded or synced.
- **Three-column feed reader.** Switch between Bookmarks (`⌘1` / `Ctrl 1`) and Feeds (`⌘2` / `Ctrl 2`) to follow RSS, Atom and JSON feeds directly from their sites (no Koona server). Read in three columns with Today and «Saved from feeds», navigate with `S` (save), `R` (Reading), `F` (Favorites) and `O` (open in browser). Unsaved posts are kept for 30 days; feeds import and export as OPML.

### Shareable lists (`.kpin` 1.1 & `addme.dev/pin`)

- **Open `.kpin` 1.1 format.** Share curated collections of links and RSS feeds with per-link curator notes, author profiles (URL, bio and links), section icons and descriptions, and your choice of reuse license (`CC-BY-4.0`, `CC0-1.0`, or all rights reserved). Backwards compatible with `.kpin` 1.0 and public domain: [koona-project/kpin](https://github.com/koona-project/kpin) ([docs/kpin](docs/kpin/README.md)).
- **Persistent multi-draft Bundles.** Open the Bundles drawer to keep multiple named local drafts in SQLite. Drag bookmarks, collections, tags or feeds into a draft—or right-click single or selected bookmarks and choose «Add to bundle»—write curator notes inline, and export as `.kpin`, Markdown or JSON.
- **Publish & manage on `addme.dev/pin`.** Publish any bundle to [addme.dev/pin](https://addme.dev/pin/) in three tiers:
  - **Unlisted** — anonymous, cookie-free, hidden from search (`noindex`), with optional client-side end-to-end encryption (`#k=`) and an instant delete token.
  - **Community** — optional 6-digit email-code sign-in, 7-day search-indexing quarantine, public catalog listing.
  - **Author** (Supporter) — immediate search indexing, verified badge, public `/pin/u/<handle>` profile, up to 5 active lists.
- **My lists & one-click import.** Manage published lists from the **My lists** tab in the Bundles drawer (view aggregate stats, reopen into a draft, update in place or delete anytime). Open any `addme.dev/p/…` link or `koonapin://import` URL to preview and import selectively in one click, or build and edit lists right in the browser at [addme.dev/pin/new](https://addme.dev/pin/new).

### Import, export & AI assistants

- **Auto-detecting import & export.** Drop or choose a browser `bookmarks.html` file (keeping folders up to three levels deep as collections, deeper folders as tags), an OPML feed file, a `.kpin` list or a full JSON backup. Export to HTML, JSON, CSV, OPML, `.kpin` or Markdown.
- **Local AI assistants (MCP).** Claude, Cursor and other local assistants can search your library, build `.kpin` lists (`build_kpin_list`), and—when you allow it—save, tag, file and star links through MCP. Off by default, local-only, and never deletes ([how it works](docs/architecture.md#ai-assistants-mcp)).

### Local-first across platforms

- **Works offline & stays out of the way.** Your library is a single SQLite file with free automatic daily backups next to it. On desktop, Koona Pin remembers window placement and your last section, offers a collapsible/resizable sidebar synced with Reading mode, lives in the tray / menu bar, and checks for updates once a day (installing only when you agree).
- **15 interface languages** across desktop and mobile (**14** in the browser extension, see [Translations](#translations)).

### Supporter

Koona Pin is free, and everything above stays free. **Supporter**, an optional subscription ($1.49 or €1.49 a month, $9.99 or €9.99 a year, or $29.99 or €29.99 as a one-time purchase), funds the project and adds:

- **Sync between your devices:** bookmarks, collections, tags, the Reading list and where you stopped reading, and the feeds you follow. Posts and read marks stay on each device. Sync is end-to-end encrypted and passes through a relay that stores nothing, so **it works only while Koona Pin is running on both devices at the same time**: changes wait on a device until another one is online. One device is the main one; another joins when you confirm a 6-digit code on the main one. Keep every device up to date: after some updates sync pauses until all of them have the new version.
- **Automatic backups to folders you choose**, such as a cloud drive, an external disk or a network share.
- **Archives in S3-compatible storage of your own:** the whole library, offline articles included, uploaded with every automatic backup to a bucket you set up, encrypted on your computer by default, and restorable on a new computer.
- **Author lists on `addme.dev/pin`:** publish up to 5 active Author lists with immediate search indexing, a verified badge and a public `/pin/u/<handle>` profile while a monthly or yearly subscription is active (with a 10-day grace buffer), or permanently with the one-time Supporter Lifetime purchase. If a monthly or yearly subscription expires, published links remain readable and deletable in Community while the verified badge and Author placement pause until renewed; creating or editing Author lists requires a Supporter check within 40 days.
- **The Paper and Sepia reading themes** and a Supporter badge.

See [pricing](https://koona.app/pin/pricing/).

## Download

Get the current version from **[koona.app/pin/downloads](https://koona.app/pin/downloads/)**, which also lists SHA-256 checksums and install commands.

| Platform | Package | Notes |
| --- | --- | --- |
| Windows 11, 64-bit | Installer (`-setup.exe`) | Signed; no administrator rights needed |
| macOS 15 or later, Apple Silicon | `.dmg` | Signed and notarized, updates itself; the Safari extension comes inside the app |
| Ubuntu 26.04, Debian 13 | `.deb` | `sudo apt install ./<file>.deb` |
| Fedora 44 | `.rpm` | `sudo dnf install ./<file>.rpm` |
| Other Linux distributions with glibc 2.39 or newer (Ubuntu 24.04 and later) | AppImage | Runs without installing |
| Android 10 or later | [Google Play](https://play.google.com/store/apps/details?id=app.koona.pin) | Same library; sync with your computers through Supporter |
| iPhone, iOS 18 or later | [App Store](https://apps.apple.com/app/id6824566988) | Same library; save from any app's Share; sync with your computers through Supporter |

Linux builds are 64-bit (x86_64) and target GNOME or KDE Plasma on Wayland.

## Browser extension

The extension works in Chrome or Edge 120+, Firefox 140+ (including ESR 140) and Safari 18.4+. Install the app first; the extension talks only to Koona Pin on the same computer.

- **Chrome:** [Koona Pin in the Chrome Web Store](https://chromewebstore.google.com/detail/dedcgklilbgbieabgpklellnaccpjhpc).
- **Edge:** [Koona Pin in Edge Add-ons](https://microsoftedge.microsoft.com/addons/detail/ocdkndgdeagephdnlmofffbapdifhkho).
- **Firefox:** "Add to Firefox" on the [downloads page](https://koona.app/pin/downloads/#extension).
- **Safari:** comes with the Mac app; turn it on in Safari → Settings → Extensions and allow it on websites.

The toolbar button saves the page you are on, «Save to Reading» (right-click, or `Alt+Shift+L`) sends it straight to Reading, the search popup searches your library, «Edit» changes the title, collection, tags and note of a saved page without leaving the browser, and the toolbar button's right-click menu (and extension Options) exports the current window's open tabs as a `.kpin` list (Chrome, Edge and Firefox). Every browser is built from one source in [`extension/src`](extension/src).

## Privacy and where your data lives

Your library is a SQLite file on your device:

| OS | Library file |
| --- | --- |
| Windows | `%APPDATA%\Koona\Pin\koonapin.db` |
| macOS | `~/Library/Application Support/Koona/Pin/koonapin.db` |
| Linux | `~/.local/share/Koona/Pin/koonapin.db` (or `$XDG_DATA_HOME/Koona/Pin/`) |

Automatic backups go to a `backups` folder next to it (including an automatic backup before any schema upgrade). Feed posts are kept in `feeds.db` and offline copies in an `offline` folder in the same place; neither is synced or exported. Uninstalling the Linux package keeps the library.

The app sends **no analytics, telemetry or crash reports**. Network requests happen only in these cases:

- **Library & updates:** fetches the title and preview from the website of a link you save or paste into «New link» (plus its home page if the page names no feed); asks Google's favicon service for missing site icons; on desktop, checks `koona.app` once a day for app updates. The extension reads only the address and title of the tab(s) you save or export.
- **Reading & feeds:** requests the article you open (and preloads the next article in the Reading queue), fetches pictures when you save an article for offline, tests links during link check, and polls the feeds you follow directly from their websites about once an hour (never through a Koona server).
- **Optional list sharing (`addme.dev`):** nothing from your library is published on its own. Only when you explicitly publish a bundle does the app send that `.kpin` file to `addme.dev`. Unlisted links are anonymous, cookie-free, `noindex`, and expire after 180 days of inactivity; browser-encrypted links (`#k=`) keep their key strictly in the URL fragment. Public Community/Author publishing and editing use optional 6-digit email-code sign-in; site icons shown on `addme.dev/pin` are cached server-side, and anti-spam/stats use short-lived salted HMAC hashes with no raw IP storage.
- **Optional Supporter & feedback:** checks your plan status with the Koona server and requests a sign-in token for the zero-storage end-to-end encrypted sync relay while sync is on; uploads encrypted archives only to your own S3-compatible bucket with your own keys (your passphrase is never kept). Feedback reaches the developer only if you choose to send it; a Supporter purchase sends them the email you paid with.

Details: [privacy policy](https://koona.app/pin/privacy) and [addme.dev/pin terms](https://addme.dev/pin/terms).

## Building from source

Koona Pin is a [Tauri 2](https://v2.tauri.app/) app: a Rust core with SQLite and a React 19 + TypeScript interface built with Vite.

### Prerequisites

- **[Bun](https://bun.sh/)**, the version in [`.bun-version`](.bun-version). Node.js is not needed; run every script with `bun run …`.
- **Rust** via [rustup](https://rustup.rs/). [`rust-toolchain.toml`](rust-toolchain.toml) pins the version and rustup installs it on first build.
- **Windows:** Microsoft C++ Build Tools and the WebView2 Runtime.
- **Linux:** the system packages for Tauri, installed by `bash scripts/linux/deps.sh` (Ubuntu, Debian, Fedora, Arch).

### Run

```sh
bun install
bun run tauri dev    # the desktop app with hot reload
bun run dev          # the interface alone in a browser, with demo data; it never touches your library
```

`bun run dev` starts the interface without the Rust core, which is handy for UI work.

### Checks

```sh
bun run check            # Rust tests, type check and build, Vitest; run before every commit
bun run check:bindings   # TypeScript bindings generated from Rust are committed
bun run test:ui          # Playwright tests of the interface
bun run test:native      # Playwright tests of the real app window (Windows, WebView2)
bun run test:extension   # the extension end to end against the app
bun run extension:lint   # web-ext lint of the Firefox build
```

Before the Playwright tests run `bunx --bun playwright install chromium` once. Native and extension tests use their own temporary libraries and browser profiles, not yours; close a running Koona Pin first. The full list of checks and their requirements is in [docs/testing.md](docs/testing.md).

Build output that leaves the repository (installers, packages, extension builds, release data) goes to `release/`, which Git ignores. `bun run clean` removes what tests leave behind.

## Repository layout

| Folder | What is in it |
| --- | --- |
| [`src/`](src) | The app interface: React 19, TypeScript, Tailwind CSS, interface strings in `src/locales` |
| [`src-tauri/`](src-tauri) | The Rust core: SQLite library, capture from the browser, feeds, reading mode, `.kpin` bundles, import and export, backups, updates; sync, backup folders and archives in `commercial` directories |
| [`extension/`](extension) | The browser extension for Chrome, Edge, Firefox and Safari (`extension/src`) and store assets |
| [`changelog/`](changelog) | What changed in each version: the release notes, the update dialog and the site's changelog page. The website [koona.app/pin](https://koona.app/pin/) itself lives in its own repository |
| [`supabase/`](supabase) | The backend that receives feedback sent from the app and the website |
| [`scripts/`](scripts) | Build, packaging, release and test scripts run by `bun run` |
| [`tests/`](tests) | Playwright tests of the interface and the native app, WebKitGTK tests for Linux, and fixtures |
| [`docs/`](docs) | Documentation: architecture, building, testing, the extension, translating, design and decisions; the `.kpin` list format in [`docs/kpin`](docs/kpin/README.md) |

## Translations

Interface strings live in [`src/locales/<code>.json`](src/locales). [`en.json`](src/locales/en.json) is the source and the fallback; every other file has the same keys, and a new file is picked up as a new language without code changes.

Languages: English, Chinese (Simplified), French, German, Italian, Japanese, Korean, Polish, Portuguese (Brazil), Russian, Serbian (Cyrillic and Latin), Spanish, Turkish and Ukrainian. `sr-Latn.json` is generated from `sr.json` with `bun run locales:sr-latn`.

## Contributing

Bug reports, ideas and questions go to [GitHub issues](https://github.com/andmetoo/koona-pin/issues/new/choose). Please open an issue before working on anything bigger than a fix. Pull requests need a signed [Contributor License Agreement](CLA.md): on your first one, CLA assistant asks you to sign it on cla-assistant.io with your GitHub account; authors keep their copyright. See [CONTRIBUTING.md](CONTRIBUTING.md).

[![CLA assistant](https://cla-assistant.io/readme/badge/andmetoo/koona-pin)](https://cla-assistant.io/andmetoo/koona-pin)

## Security

Please don't report vulnerabilities in public issues. Use [private vulnerability reporting](https://github.com/andmetoo/koona-pin/security/advisories/new); see [SECURITY.md](SECURITY.md).

## License

Koona Pin is open core. Unless an applicable notice says otherwise, the community code — the app, the extension, the website, scripts, tests and documentation — is licensed under the [GNU General Public License v3.0 only](LICENSE) (`GPL-3.0-only`). Designated commercial code may be published in `commercial` directories under the separate [Koona Pin Commercial License](LICENSE-COMMERCIAL.md): public source is available for review and contributions, while production use requires an active subscription or another express permission. The price, currency and monthly or annual billing period are shown in Paddle checkout. This repository does not grant access to hosted services.

The names "Koona" and "Koona Pin", the mascot, the logo and the wordmark are used as trademarks; project-owned brand artwork, including the screenshots above, is excluded from the GPL. [TRADEMARKS.md](TRADEMARKS.md) permits local development, contribution forks, truthful references and redistribution of unmodified official community releases. A modified product distributed to end users must use its own branding. Third-party material, such as the Unsplash photos used in the screenshots, stays under its own terms.

Details: [LICENSING.md](LICENSING.md) and [TRADEMARKS.md](TRADEMARKS.md).

---

How the app is built, tested and translated, and the decisions behind it, are in [`docs/`](docs/README.md).
