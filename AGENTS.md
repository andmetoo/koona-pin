# AGENTS.md — Koona Pin

Koona Pin is an open-core, local-first bookmark library and feed reader built with **Tauri 2** (Rust + bundled SQLite) and **React 19 + TypeScript + Vite + Tailwind CSS 4** for Windows, macOS, Linux, Android and iOS, plus a shared Manifest V3 browser extension (`extension/src`).

## 1. Sources of truth

Read only the documents relevant to your task instead of scanning the whole repository:

- **Architecture, IPC, SQLite & security boundaries:** [`docs/architecture.md`](docs/architecture.md) and [`docs/decisions.md`](docs/decisions.md)
- **Builds, platforms & phone/desktop split:** [`docs/building.md`](docs/building.md), [`docs/macos-test.md`](docs/macos-test.md) and [`docs/xcode-cloud.md`](docs/xcode-cloud.md)
- **Checks, Playwright projects & CI matrix:** [`docs/testing.md`](docs/testing.md) and [`docs/release-checklist.md`](docs/release-checklist.md)
- **Desktop design system (`--np-*`):** [`docs/design.md`](docs/design.md) and [`src/styles/app.css`](src/styles/app.css)
- **Phone & foldable design system (`--ph-*`, "Paper & Glass"):** [`docs/mobile-design.md`](docs/mobile-design.md), [`src/shell/phone/README.md`](src/shell/phone/README.md) and [`src/styles/phone.css`](src/styles/phone.css)
- **Browser extension:** [`docs/extension.md`](docs/extension.md)
- **Locales & glossary:** [`docs/translating.md`](docs/translating.md) and [`docs/translation-review.md`](docs/translation-review.md)
- **Development workflow & licensing:** [`docs/how-it-is-built.md`](docs/how-it-is-built.md) and [`LICENSING.md`](LICENSING.md)

> **Private notes (`doc/`):** If a git-ignored `doc/` directory is present locally, it holds private commercial/store-review notes and HTML concept frames only. Never let anything in `doc/` override `docs/` or the shipped tokens in `src/styles/{app,phone}.css`.

## 2. Hard architectural & design invariants

1. **Shell isolation & capability flags (`src/shell/boundaries.test.ts`):**
   - `src/shell/desktop/` and `src/shell/phone/` must never import each other; shared code in `src/` (`src/app/`, `src/components/`, `src/services/`) must never import from `src/shell/`.
   - Never check `isMobile` or `platform` outside `src/platform/` and `src/main.tsx`. Branch on Rust-injected `capabilities` (`window.__KOONA__`, `src-tauri/src/capabilities.rs`) and `desktopApi` (`src/services/api.ts`).
   - Desktop-only Rust crates, modules (`src-tauri/src/desktop/`) and commands sit behind `#[cfg(desktop)]`, never stubbed on mobile.
2. **Project design systems win over generic UI templates:**
   - Desktop UI uses `--np-*` tokens (`src/styles/app.css`), **Onest** (UI) + **Literata** (reading), integrated `52 px` chrome with a `228–340 px` collapsible/resizable sidebar synced with `ReadingMode`, fixed-height `StatePanels`/`TabPanels` dialogs, steady `760 px` `ReadingSheet` with an instant Bookmark Card, calm non-bouncy motion without 3D cover tilt/scaling, and `@layer base` `cursor: pointer` on enabled interactive controls ([`docs/design.md`](docs/design.md) and [`.agents/skills/koona-ui-check/SKILL.md`](.agents/skills/koona-ui-check/SKILL.md)).
   - Mobile/foldable UI uses `.phone` and `--ph-*` tokens (`src/styles/phone.css`, [`docs/mobile-design.md`](docs/mobile-design.md)): opaque paper `Shelf` lists, glass strictly on floating chrome (with `data-glass="flat"` opaque fallback), `>= 48 px` `.ph-hit` targets, Fold `Rail` (`>= 840 dp` wide and `>= 600 dp` tall), and iPhone Duo vertical column slots. Do not overwrite Koona Pin tokens or layouts with external design systems (such as `matter-app` or `matter-mobile`).
3. **Typed IPC contract (`ts-rs`):**
   - All frontend-to-Rust calls go through `src/services/api.ts`.
   - TypeScript bindings in `src/bindings/` are generated from Rust by `cargo test` (`.cargo/config.toml`) and committed to Git. Never put `#[cfg(mobile)]` or `#[cfg(desktop)]` on `#[ts(export)]` types. Run `bun run check:bindings` after changing IPC structs.
4. **No user-facing text in Rust & 15-locale parity:**
   - Rust commands return machine error codes (`src-tauri/src/error.rs`). Cyrillic literals in Rust fail the `english_source` test in `src-tauri/src/lib.rs`.
   - Every UI string lives in all 15 `src/locales/*.json` files (`en.json` is the source; `sr-Latn.json` is generated). **Do not read all 15 ~160 KB locale JSON files into context** — use `bun run locales` (`scripts/locales.mjs`) and follow `.agents/skills/koona-i18n/SKILL.md`.
5. **SQLite safety & network guard:**
   - Never edit a released migration step in `src-tauri/src/migrations.rs`; append a new step and bump `SCHEMA_VERSION` (see `.agents/skills/koona-sqlite-migration/SKILL.md`).
   - Inbox (`triaged_at IS NULL`), Trash (`deleted_at IS NOT NULL`) and Reading (`reading_at IS NOT NULL`) are column flags on `bookmarks` — every query and index must respect them.
   - Every outgoing HTTP request triggered by user-supplied URLs (metadata, reader, offline images, feeds, link check, `.kpin` URL import) must go through `net_guard`.
6. **Open-core & commercial code boundaries (`src/commercial-boundaries.test.ts`):**
   - Community code is `GPL-3.0-only`. Paid Supporter code lives exclusively in `commercial/` directories (`src-tauri/commercial/`, `src-tauri/src/commercial/`, `src/components/commercial/`, plus commercial integration tests) under `LICENSE-COMMERCIAL.md`.
   - Every new file under a `commercial/` directory must carry the `Koona Pin Commercial License` header comment and be listed in that directory's `NOTICE.md`. Never move existing GPL code into `commercial/`.

## 3. Tooling, tests & common pitfalls

- **Runtime:** Always use **Bun** (`.bun-version`, `mise.toml` `>= 1.4.4`): `bun install`, `bun run <script>`, `bunx --bun <tool>`. Never use `npm`, `pnpm` or `yarn`. If a sandboxed shell hides `~/.local/share/mise` and falls back to an older `~/.bun/bin/bun` (`< 1.4.4`), `vitest.config.ts` reports it immediately (`jsdom` worker threads require Bun `>= 1.4.4`). If `node_modules/` is missing in a fresh worktree, run `bun install --frozen-lockfile` first.
- **Vitest routing (`vitest.config.ts`) & `tsconfig.app.json`:**
  - Tests default to `node-fast` (`environment: "node"`, `isolate: false`). Add `// @vitest-environment jsdom` at the top of tests needing a DOM, or `// @vitest-isolated` when mutating module/process globals (`vi.mock()` and `vi.resetModules()` are auto-isolated).
  - Test-only helpers under `src/` must include `.test` in their filename (e.g. `foo.test-helpers.ts`), otherwise `tsconfig.app.json` compiles them as WebView code without Node types.
- **Version numbers & changelogs:**
  - **Do not bump the app version or touch `changelog/`** unless your task explicitly asks for it (parallel wave branches must leave versions untouched to avoid merge conflicts).
  - When asked to bump the app version, always run `bun run version:bump <x.y.z>` (updates all **6** version files), never edit version fields by hand. Extension changes bump `VERSION` in `extension/src/version.js` when requested.
- **Library safety & macOS loopback aliases:**
  - Never run `tauri dev` or manual probes against the user's real library; set `KOONAPIN_DATA_DIR=$PWD/.test-data/dev`. Close any running Koona Pin instance before `test:native`, `test:host`, `test:mcp` or `test:extension`.
  - On macOS, local Rust HTTP tests bind `127.0.0.2`..`127.0.0.11`. If `cargo test` fails with `AddrNotAvailable` after a reboot, ask the user to re-add the `lo0` aliases (`for i in {2..11}; do sudo ifconfig lo0 alias "127.0.0.$i" up; done`) — do not alter network code.

## 4. Check matrix (fast loop vs final gate)

Use fast targeted checks while iterating, then run the full gate matching your change once before reporting done:

| Change area | Fast check while iterating | Final gate before finishing |
| --- | --- | --- |
| TypeScript / React logic | `bun x tsc --noEmit && bun x tsc -p tsconfig.app.json --noEmit` + `bun run test <path>` | `bun run check` |
| Desktop or phone UI | `bun run test:ui -- --project desktop <spec>` or `--project phone <spec>` (see `koona-ui-check` skill) | `bun run check` + relevant `test:ui` specs (`@languages` if copy/layout changed) |
| Locales (`src/locales/`, `extension/src/_locales/`) | `bun run locales check` + `bun run test src/i18n/locales.test.ts src/i18n/nativeStrings.test.ts` | `bun run test` + `bun run test:ui -- --grep @languages` |
| Rust core / SQLite / IPC | `cargo test --manifest-path src-tauri/Cargo.toml <filter>` | `bun run check` + `bun run check:bindings` |
| Browser extension (`extension/src/`) | `bun run test extension/` | `bun run check` + `bun run extension:lint` |

## 5. Reporting back

Stop and report contradictions instead of guessing product behaviour. Every completion report must state:
1. What the user can now do (observable behaviour).
2. Which files changed.
3. Which checks actually ran and their results (and what could not be checked in this environment).
4. Any open product or design decisions left for the maintainer.
