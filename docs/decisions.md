# Key technical decisions

Short records of the choices that shape the code, and why they were made. Each ends with what would make us look again.

## A local SQLite library, and only SQLite

The library is one SQLite file on the person's computer, owned by the Rust side of the app. Bookmarks are relational data: tags, collections, unique URLs, bulk actions that must be atomic, a trash. SQLite gives transactions, a stable file format and decades of durability, and it runs everywhere the app might go later.

A NoSQL or key-value store was considered when search was slow. Measurement showed the problem was the query, not SQL: moving search to an FTS5 index took a worst-case query on 100 000 bookmarks from about two seconds to tens of milliseconds. Key-value stores would have meant writing search, relations, uniqueness and migrations by hand.

Durability settings follow from "never lose a confirmed save": `synchronous = FULL`, WAL, a read-only check of the file before any write, a copy before every migration, daily copies with rotation, and an integrity check that runs before the copy so a damaged file never displaces healthy copies.

*Revisit if* search needs typo tolerance, ranking or morphology. Then add a derived index (for example Tantivy) built from SQLite; SQLite stays the source.

## Search with FTS5 trigram

The `trigram` tokenizer finds any substring of three or more characters in any field and folds case, Cyrillic included, which `LIKE` and `lower()` in SQLite do not. The index stores no copy of the text (`content=''`) and is kept up to date by triggers in the same transaction as each write. Words shorter than three characters are matched by a small connection function over the rows the index left. "ё" is folded to "е" on both sides.

## Schema ready for sync, without choosing sync

From the first schema, records carry a UUIDv7 `uid` next to the local integer `id`, deletion is a flag (`deleted_at`) with tombstones after purge, all times are UTC strings with milliseconds, and each bookmark records its `source`. No sync protocol or server was chosen then; this only avoided a second migration of every library when one was. Sync came later on this schema (below).

## Sync through a relay that stores nothing

Supporter sync passes end-to-end encrypted changes between the person's computers through a relay (a Cloudflare Worker) that keeps only the list of devices, never the library, and drops what is sent to a computer that is offline. The server cannot read a library or lose one, and there is no copy of anyone's bookmarks to protect. The cost: changes travel only while Koona Pin runs on two computers at the same time; until then they wait where they were made. One computer is the main one, approves new ones with a 6-digit code and holds the library key. The protocol is `src-tauri/commercial/koona-sync/PROTOCOL.md`.

## Migrations: one transaction, never edit a released step

Migrations use `rusqlite_migration`, with the schema number in `PRAGMA user_version`. All pending steps and the new version are applied in one transaction, so a failure leaves the library exactly as it was. The library carries an `application_id`, and a build refuses a file with a newer schema instead of guessing. There is no automatic downgrade; a bad migration is fixed by the next version.

## Tauri 2 with React

Tauri uses the system WebView, so the installer stays small and the core is Rust with direct, safe access to SQLite, files and OS APIs. The interface is React 19 and TypeScript, built by Vite, styled with Tailwind 4 and tokens in one CSS file. Long lists are virtualised. Tauri's own risks for other platforms were probed early and found no blockers; macOS (Apple Silicon) ships too, signed and notarized since 1.2.1.

## IPC types generated from Rust

The TypeScript types of every command and event are generated from the Rust structs with ts-rs during `cargo test` and committed in `src/bindings`. A check fails when they differ from what is committed. Hand-written types had already drifted from Rust. ts-rs was chosen over tauri-specta because the latter was still a release candidate; command argument names stay hand-written and are covered by native tests.

Command errors are a closed set of machine codes plus an optional detail. Rust holds no user-facing text, so a new language never needs a Rust change.

## Native messaging instead of a local HTTP server

Early builds took links from the browser over HTTP on a fixed localhost port with a token. That needed the person to copy a token, collided with anything else on the port, told the app nothing about which browsers were connected, and left an endpoint any local program or web page could probe.

Now the extension uses the browser's native messaging. The browser itself starts a registered host program, and only for extension IDs listed in its manifest. The host is a tiny separate binary that forwards each message over a per-user named pipe (Windows) or a `0700`/`0600` Unix socket (Linux, macOS) to the running app, so one process writes the library and all checks stay in one place. If the app is closed, the host starts it in the tray. The cost: a new process per message (tens of milliseconds) and no fallback if an organisation's policy blocks native hosts. The app runs no server and listens on no port.

*Revisit if* enterprise policies or antivirus block it for many people.

## A capture queue in the extension

Every click is first written to the extension's own storage with a `request_id`, then sent. The item leaves the queue only after the app confirms a commit with a bookmark ID. Retries reuse the same `request_id`, and the app keeps receipts, so a lost answer never creates a duplicate and a retry never resurrects a bookmark the person has since deleted. This makes saving work when the app is closed, still starting, or its library failed to open.

## One extension source for every browser

Chrome, Edge, Firefox and Safari share `extension/src`; a build script writes each browser's manifest (service worker for Chromium, an event page for Firefox and Safari) and the packages. The version and protocol number live in one file. A fixed development key gives the unpacked build the same ID on every machine, so a development build of the app can admit it, while release builds admit only the store IDs.

## Inbox and trash as flags

The inbox is `triaged_at IS NULL`, the trash is `deleted_at IS NOT NULL`; there are no separate tables to move rows between. A bookmark keeps its collection, tags and notes through both, any decision about a bookmark takes it out of the inbox, and saving a URL that is in the trash brings it back. URLs stay unique across the trash.

## Undo by comparing fields, in memory

The undo journal lives in memory for the current run. An undo restores only the fields the command wrote, and only if they still hold what it wrote. Background changes (a late preview image) do not block undo, and later edits by the person are never silently overwritten; a real conflict is reported instead.

## Network guard for anything a saved link triggers

Fetching a page's title and preview is a request the app makes because of data it did not choose. So those requests may reach only public addresses: names are resolved by a guarded resolver, every redirect is rechecked, no proxy is used, sizes and times are capped. A saved link cannot make the app touch a router, printer or dev server on the local network.

## Feeds fetched by the app, kept apart from the library

The app fetches and parses RSS, Atom and JSON Feed itself, through the same network guard as metadata, with conditional requests and an honest User-Agent; no server sits in between. Parsing uses `feed-rs` (MIT), pinned to an exact version, with a thin layer of our own for the pictures and broken feeds it misses.

Subscriptions are library data: a `feeds` table (schema 14) that is backed up and, with Supporter, synced. Posts are a cache: a separate `feeds.db` beside the library holds them, their read state and the fetch state, with no backups, export or sync. Unsaved posts expire after 30 days. Kept in the library, they would add tens of megabytes to every backup copy and queue every refresh behind the library's single writer. A post becomes an ordinary bookmark only when it is saved.

*Revisit if* people want read state on all their computers, which would mean syncing posts, or if the cache grows well beyond what is expected.

## Bun instead of Node and npm

Bun installs dependencies and runs every script, Vite, Vitest, Playwright and the Tauri CLI; Node.js is not needed on a developer machine or in CI. One runtime, one lock file (`bun.lock`), one version file (`.bun-version`). Bun does not load `.env` by itself here (`bunfig.toml`), so secrets reach only the scripts that read them, and dependency install scripts are not trusted.

*Revisit if* a tool does not work on Bun; then run only that tool on Node.

## Updates served from the project's site

The updater reads `latest.json` from koona.app and downloads packages from the same site. The update feed must be reachable without signing in anywhere, and keeping it with the site keeps one place to publish. The release workflow deploys this release data (`latest.json`, the packages, `release.json`) itself, apart from the site's pages: the server accepts only files signed with the update key, so only a tag's run can change what the updater offers. Packages are signed with a separate update key and the signature is bound to the version. The updater is driven from Rust only; the interface has no permission to download or install. Updates install only after the person agrees. A rollback is not offered because an older build cannot open a newer schema; a bad release is fixed by the next one.

## English as source, locales as plain files

English is the source language and the default for a new install. Each language is one JSON file in `src/locales`; adding a file adds the language, with no code change. Tests check keys, plural forms and placeholders against English. Serbian Latin is generated from Cyrillic rather than translated twice.

## The data folder

The library lives in `<data dir>/Koona/Pin`, a brand folder with a product subfolder, so future Koona apps sit beside it instead of scattering folders at the top level. The app writes and removes only its own subfolder. The file is named `koonapin.db` so a copy is recognisable without its path.

## Linux packages built on the oldest glibc

Linux binaries are compiled once, on Void Linux with glibc 2.41, the same floor as Debian 13, the oldest glibc of the supported set. A check fails the build when a binary needs a newer glibc, so an update of the rolling Void image cannot quietly break Debian. That very binary is then packed and tested on each distribution: Debian, Ubuntu and Fedora. The `.deb`, `.rpm` and AppImage share it. Every job runs in a prebuilt image, and a local `bun run build:linux` uses the same images in Docker.

## A static site with no scripts

The site (its own repository, `andmetoo/koona-site`) is built with Astro into static files. The built pages carry no JavaScript of their own. The few pages that show the current release (downloads, changelog, the landing's download block) are filled at request time by the web server's templates from the deployed `release.json`, so a release needs no site build and the browser runs nothing. The update feed and the Firefox update manifest are served alongside the pages.

## Local MCP server over the app channel

AI assistants on the same computer (`Claude Desktop`, `Claude Code`, `Cursor`, `Codex`) connect to `koonapin-mcp`, a separate stdio binary built on the official Rust `rmcp` SDK that shares `mcp_tools.rs` and `channel_client.rs` with the app. It opens no network port, forwards calls over the per-user pipe/socket, is `off` by default (`read` and `read_and_add` modes in Settings → Connections, never delete), strips control/bidi characters, caps output sizes, and saves new links into the Inbox with `source = 'mcp'`.

## Reading mode in the WebView, offline copies on disk

Pages opened in Reading mode are fetched by Rust through `net_guard` (no proxy, no `Referer`, public IPs only), decoded and extracted in the WebView with Defuddle + DOMPurify (`src/services/reader.ts`). Opening a bookmark shows an immediate Bookmark Card (metadata, preview, notes and browser action) while extraction runs quietly so extractable articles reveal in place without resizing the sheet and ordinary webpages remain on the card without jarring fallback banners. Optional offline copies (`offline/<bookmark id>/` + `offline_copies`, schema 12) store sanitized HTML and images locally under GPL without syncing or exporting them.

## Local cache of previews and icons (`kpimg`)

Relying on the WebView's HTTP cache lost favicons and previews offline and re-requested third-party URLs with WebView state. Instead, Rust downloads previews (640 px JPEG) and icons (96 px PNG/SVG) once through `net_guard` into `thumbs/` (capped at 1 GB, swept against live bookmarks and feed items) and serves them exclusively through the custom `kpimg` scheme keyed by database ID.

## Shareable `.kpin` lists (CC0) and a session-only bundle

Library JSON backups carry internal UIDs, timestamps, Inbox and Trash flags, so they are unsuitable for publishing curated lists. Shareable lists use an open UTF-8 JSON envelope (`format: "koona"`, `.kpin`, specification and conformance suite dedicated to CC0 in `docs/kpin/`) containing content only (links, sections and feeds) and always preview before importing. Users assemble lists by dragging items into a session-only in-memory Bundle (never persisted or synced), and unified file import (`importFile.sniff`) detects `.kpin`, full JSON backups, OPML and Netscape HTML by content rather than file extension.

## Phone apps on Tauri 2 with a dedicated shell and capability flags

Android and iOS run on the same Tauri 2 Rust core, SQLite schema and `src/app/` hooks as desktop, avoiding three separate codebases while giving touch devices a purpose-built interface (`src/shell/phone/`, "Paper & Glass", [`mobile-design.md`](mobile-design.md)). Small native Swift/Kotlin plugins handle only OS bridges (`koona-mobile` for WebView lifecycle, insets, Back, system signals and iPhone Duo column geometry; `koona-share` for zero-Rust queue-file Share extensions; `koona-secrets` for Keychain/Keystore). Shared UI branches on Rust-injected `capabilities` (`window.__KOONA__`), never on `isMobile` (`src/shell/boundaries.test.ts`).

## Two sidebar modes: Bookmarks and Feeds

Placing Feeds inside the main library sidebar crowded long collection trees and conflated "New link" with "Follow a site". The desktop sidebar splits into two modes (`Bookmarks` and `Feeds`, switched at the top or via `⌘1`/`Ctrl 1` and `⌘2`/`Ctrl 2`), each with its own primary key (`New link` vs `Follow a site`) and sections, connected by `Saved from feeds`.

## Integrated desktop chrome, calm motion and desktop cursors

The desktop window integrates `WindowBar`, the sidebar header and the toolbar on one shared `52 px` row (`WindowBar integrated`), pairs a `228–340 px` resizable and collapsible sidebar (`240 px` default, `Ctrl+\`) with `ReadingMode`'s queue panel, uses calm non-bouncy directional enter/exit motion (`--ease-decel`/`--ease-accel`), sliding segmented thumbs (`useSlidingThumb`) and flat non-tilting covers, and sets `cursor: pointer` across enabled interactive controls while keeping `default` on disabled items, drag regions and marquee-selectable card/row backgrounds.

*Revisit if* a future platform requires native OS vibrancy materials that constrain integrated top-right window controls or sidebar resize behavior.

## Desktop window placement (`window.json`) and remembered Bookmarks section

Desktop window geometry lives in `src-tauri/src/desktop/window_place.rs` (`window.json` beside the library) rather than SQLite or third-party plugin state: Windows stores physical pixels across DPI grids (preserving maximized `rcNormalPosition`), macOS stores logical points (flushing on `⌘Q` / `RunEvent::Exit`), Linux separates X11 (full restore), Wayland (size-only restore without `set_position`) and Hyprland (no-op), and unplugged external monitors keep their saved coordinates untouched until the user moves the window. Closing to the tray flushes visible bounds before hiding. On desktop, `useNavigation` also stores the active Bookmarks section (`koonapin.bookmarks.last`, stripped of transient search/tag/domain filters) and safely falls back to `All` whenever a remembered collection is missing on startup, deleted (including during Triage), removed via Sync, or replaced from a backup/restore.
