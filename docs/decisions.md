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

## iCloud sync: a second driver over the same engine

The App Store builds, on the Mac and the iPhone, are getting a second way to sync: the person's own iCloud account, with no Koona account, no pairing and no other computer that has to be running. The relay stays, as an optional mode beside it there and as the only mode everywhere else.

iCloud is a second transport under the engine that already syncs libraries (`koona-sync`), not a second sync. The engine keeps a per-field clock on every record and joins two states field by field, so a record's state is all that has to travel; CloudKit's `CKSyncEngine` carries those states between the person's devices instead of the relay. Conflicts, merges of the same address saved twice, tombstones and the rules of what is synced stay in one place and are tested once, for both drivers.

*Revisit if* CloudKit's limits (records per request, rate limits on a first upload of a large library) turn out too tight in Production.

### One generic record type, fixed for good

CloudKit's Production schema can only grow: a record type or field, once deployed, can never be renamed, retyped or removed. So the schema is chosen once and never changed: one record type `Entity` with three encrypted fields, `k` (the kind: bookmark, collection, tag, feed, library), `n` (the model version of the build that wrote it) and `s` (the record's whole state as deflated JSON, with its per-field clocks). A bookmark's tags travel inside the bookmark's record. A new synced field, kind or section is a change of `s` that the engine reads, never a schema deploy. The record's name is its `uid`.

The cost is that an edit uploads the record's whole state, not the changed field. A typical bookmark is about half a kilobyte deflated; a note is capped at about 500 KB of text so that a long note does not make every favourite toggle a large upload. Typed fields per table would save that and buy nothing else: CloudKit never merges fields, so they would need the same clocks, and encrypted fields cannot be queried anyway.

### A zone per library

Each library has its own zone in the person's private database, named by the library's id, which the first device to turn iCloud on makes and the others find in the zone list. One account could then hold more than one library, and a library can move to a fresh zone without touching another. Two devices turning sync on at the same moment each make a zone; the older id wins and the other device merges into it and closes its own.

### Every record versioned, unknowns kept, a minimum reader

Builds of different ages share one zone, so every record says which model version wrote it (`n`), and a build keeps what it does not understand instead of dropping it: fields of a known kind it has no column for, sections of `s` it has no name for, and whole records of a kind it does not know. They are stored beside the library and sent on unchanged with the build's own edits, so an older device never erases what a newer one wrote.

Keeping bytes is not enough for a change whose meaning an older build cannot know: a field that is read differently, a rule between two fields. For those a record carries a minimum reader: a newer build marks a record only it may change, and an older build keeps that record whole, applies none of it, never writes over it, and asks to be updated. The marker is in the first build that syncs through iCloud, because an older build can honour only what it knew when it shipped. The rule that goes with it: never change the meaning of an existing field or kind; add a new one.

### A `Library` record that can close a zone

Each zone holds one `Library` record (the kind `Library`), which can say that the zone is closed and the library has moved to another zone. A device still syncing into a closed zone stops and follows. Without it, devices that missed a move would keep writing into a zone no one reads, and those edits would be lost. The container's id lives in one constant in the app's code, and a full re-upload puts a library into an empty zone, another zone or another container with everything it keeps, unknown records included; nothing is ever migrated on the server. A move to another container needs an app update anyway (the entitlements list the containers a build may use): a transition build lists both, uploads to the new one and closes the old zone, and older builds see it closed and ask to be updated.

### A `Library` record that can ask for a newer build

The zone's `Library` record can also name the lowest model version a build needs to sync with the zone at all. A build below it stops: it sends nothing, fetches nothing more, keeps the library as it is and asks to be updated. The per-record minimum reader protects one record; this protects the zone. Some changes cannot be rolled out record by record (compacting tombstones, deleting records in CloudKit, a rule that spans records), and builds already installed would go on writing the old way and undo them. A build cannot be taught this after it shipped, so it is in the first build that syncs with real data, although no build sets the minimum yet. The driver's README has the order of a release that uses it.

### Deletes as tombstone records

A purge or a merge overwrites the record with its tombstone, which keeps its clock and the record it was merged into. A CloudKit deletion would lose both, so a device that was offline could bring a deleted bookmark back, and deletions are slow to replay on a new device. A tombstone is about a hundred bytes. Deleting the zone itself is kept for «turn off iCloud sync and delete the iCloud copy», and for when iCloud reports the zone gone (the person deleted the app's data in Settings, or Advanced Data Protection keys were reset), each handled without touching the library on the device.

### One sync mode per library

A library syncs through the relay or through iCloud, never both: two drivers each deciding what the other side already has would echo changes and upload twice. Switching keeps the device's replica id and every clock, so moving a library from the relay to iCloud (or back) uploads or fetches it once and duplicates nothing.

The app refuses the second mode instead of choosing for the person: turning iCloud sync on while the relay's is on is refused (`relay_sync_on`), and so is the relay's while iCloud's is on (`conflict`). A switch is two steps on each device, turn one off and the other on. Turning either off leaves the library a replica with its clocks, and iCloud's «off» keeps the copy in iCloud unless the person asks to delete it, so the order of devices does not matter and a switch can be undone. Should both ever be on for one library (files moved between devices by hand), iCloud waits and the relay runs.

### One Sync dialog, and the choice is made there

Where the build has iCloud sync, «Sync» opens one surface (`SyncSurface` in `src/components/commercial/IcloudSyncDialog.tsx`, the same on the Mac and the iPhone): with neither mode on, the choice between iCloud (the person's Apple devices, no account) and the relay (every platform, an email account); with one on, that mode's own dialog. Turning either off leads back to the choice. Turning iCloud on first asks the account which libraries it holds: none turns sync on at once, otherwise the person joins one (the oldest first, by the day its first device made it) or starts a new one; with several, nothing is preselected. «Turn off» keeps the iCloud copy unless asked, and deleting it is asked once more, because it stops sync on every device. Every pause, notice and refusal is worded in `icloudText.ts`; Rust still sends codes only. In a build without the capability nothing of this is shown.

A relay prompt (a computer to approve, or the main computer asked for) takes the surface once, with the relay's own screen, which stays until the dialog closes; opened again while the prompt still waits, the surface is iCloud's dialog, which says the relay is on too and leads to it. A prompt that arrives while iCloud's dialog is open waits for that dialog to close, so a command under way is never cut off.

### A restored or copied library starts with iCloud sync off

What iCloud sync keeps in the library file (its zone, the transport's state, the change tags) is one device's place in one account. A restore from a copy, or a copy opened as a library, clears it with the engine's own state, and the app reads the library again: iCloud sync is off, nothing of the restored library is sent anywhere, and the copy in iCloud is as it was. Turning it on again joins the library with the one in iCloud (or makes a new one), the person's choice. The alternative, going on in the same zone, would upload an old copy over what the other devices hold without anyone having asked.

### App Store builds only

iCloud is in the Mac App Store build and the iPhone app, both signed by the App Store with a profile that grants CloudKit, the container `iCloud.app.koona.pin` and push for CloudKit's silent notifications. The direct-download Mac build, Windows, Linux and Android keep the relay. A Developer ID build could use CloudKit only with an embedded provisioning profile, a new step in its release for little gain while it has the relay; and an app that reaches CloudKit without the entitlement is killed, so the iCloud code is compiled only into the App Store builds and the build checks refuse iCloud entitlements on any other bundle.

### Supporter from the App Store, checked on the device

iCloud sync is a Supporter feature. A Supporter purchase made in the App Store is read on the device (StoreKit verifies it) and on its own unlocks the reading themes, the heart and iCloud sync: no account, no email, no request to the licence server. A purchase on the same Apple Account unlocks every Mac and iPhone signed in to it. Adding an email is an explicit, optional step that confirms the purchase with the licence server; only then do the features that need our servers open: relay sync and the verified-author lists on addme.dev/pin. The gate of iCloud sync is one rule read from the device's own state, `the plan as the app shows it OR StoreKit's entitlement` (`billing::icloud_allowed`), and it is asked again on every sync. Losing both pauses sync and deletes nothing, on the device or in iCloud; it goes on by itself when Supporter is back, and it can always be turned off, with or without deleting the iCloud copy. The two reasons: an App Store customer should not need a second account for what they bought there, and the relay is the one feature where our server does work on their behalf, so it is the one that needs to know who they are.

### Working with our servers unreachable

Nothing in the App Store build waits on koona.app or the licence server. The purchase is checked on the device, iCloud sync talks only to Apple, and the library is local. With our servers down or blocked, everything works except what needs them by nature: relay sync, the verified-author lists, feedback, and the icon service.

*Revisit if* App Review asks for something else, or if the email step turns out to be needed for support cases more often than expected.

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

## Built-in certificate roots, not the system's

Every request of the app and the sync relay's connection trust Mozilla's roots compiled into the program (`webpki-roots`) with rustls and ring. reqwest 0.13 would trust the system's store by default; the app hands it a TLS setup of its own instead (`src-tauri/src/http.rs`, the one place a client starts from, which a test checks). The same sites open on every system, Android needs no verifier set up in Kotlin, no C library (aws-lc) joins the builds, and a root added to the computer cannot be used to read the app's requests. The price: on a network whose proxy or antivirus re-signs HTTPS with its own certificate, the app's requests fail, as they always have. What does not go through that client goes by the system's store: pages and pictures the WebView loads itself, Apple's and Google's own frameworks (iCloud, purchases), and the in-app updater, Tauri's plugin, whose packages are checked by their signature whatever the connection.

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

Linux binaries are compiled once, on Void Linux, and may need glibc 2.39 at most: the version of Ubuntu 24.04, the oldest system the AppImage is meant to start on. The `.deb` and `.rpm` are for newer systems, from Debian 13 (glibc 2.41). A check fails the build when a binary, or a library inside the AppImage, needs a newer glibc, so an update of the rolling Void image cannot quietly break them. Ubuntu 22.04 (2.35) and Debian 12 (2.36) are not supported: they would need a second release build on an older system. That very binary is then packed and tested on each distribution: Debian, Ubuntu and Fedora. The `.deb`, `.rpm` and AppImage share it. Every job runs in a prebuilt image, and a local `bun run build:linux` uses the same images in Docker.

The AppImage brings its own WebKitGTK from Void, and with it two things linuxdeploy does not collect. ICU's data file, which Void keeps apart from the library: without it the window stays blank on other distributions. And libgpg-error, which goes together with the libgcrypt inside: Ubuntu 24.04's own is older than that libgcrypt needs. The build fails if either is missing, and the CI starts the AppImage on Ubuntu 24.04, Debian, Ubuntu 26.04 and Fedora and checks that the window is drawn.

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
