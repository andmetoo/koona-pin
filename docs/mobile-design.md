# Phone design: Paper & Glass

Visual language for Koona Pin on phones and foldables (Android and iOS on Tauri 2). The phone shell lives in [`src/shell/phone/`](../src/shell/phone/README.md) with its CSS and `--ph-*` tokens scoped under `.phone` in [`src/styles/phone.css`](../src/styles/phone.css), completely isolated from the desktop shell ([`docs/design.md`](design.md)).

## Core principles

1. **Three layers with real depth:** a warm static mesh background, opaque paper surfaces for content, and floating glass chrome that content scrolls beneath. Navigation is a floating pill (or a vertical rail on foldables and iPhone Duo), sheets are detached with corners concentric to the device, and top/bottom edges fade content with gradients instead of opaque bars.
2. **Flat controls on flat glass:** glass is a calm frosted slab with a 1 px rim brighter at the top, a subtle sheen and a soft shadow — no convex bevels. Controls sitting on glass are flat: the primary action uses a flat accent fill, secondary and dismiss controls are transparent with a hairline rim.
3. **Koona identity:** warm neutrals (paper `#fffefa`, base `#faf9f6`, ink `#2e302b`), the envy-green / mint accent family, **Onest** for interface text and **Literata** for reading, Lucide-geometry icons with Koona Pin's paperclip (`ClipIcon`) and inbox tray (`InboxTray`), and collection colours used only as small dots and edges. Trash stays neutral; red is reserved strictly for errors.
4. **Organic touch geometry:** buttons, chips, segmented switches, search fields, single-line inputs, icon buttons, toggles and checkboxes are pills or circles; multiline fields use `20 px` radius; tiles and cards `18–28 px`; thumbnails `14 px`; sheets `34 px`. Touch targets are at least `48 px` (`.ph-hit`).

## Colour and surface tokens (`--ph-*`)

Defined in `src/styles/phone.css` on `.phone` (light) and `[data-theme="dark"] .phone` (never on `:root`, so mobile tokens cannot leak into the desktop shell):

| Token | Light | Dark | Role |
| --- | --- | --- | --- |
| `bg` | `#faf9f6` | `#141413` | Page base |
| `mesh` | apricot `#f5d9c0` (62%), sage `#cfe5d8` (55%), sand `#efe3cf` (55%) | green `#1f3329` (90%), warm `#2a221b` (80%), ink-blue `#1c1e2b` (70%) | Static radial glows painted once behind content |
| `paper` | `#fffefa` | `#1d1d1b` | Opaque cards, shelves, fields |
| `raised` | `#fffefa` | `#262624` | Segmented thumb, raised states |
| `well` | `#edebe4` | `rgb(255 255 255 / 0.06)` | Troughs, icon wells, resting search field |
| `ink` | `#2e302b` | `#ecebe6` | Primary titles and labels |
| `body` | `#45473f` | `#cfcec7` | Reading text, secondary labels |
| `icon` | `#5f6057` | `#a3a29a` | Icons |
| `meta` | `#66665d` | `#9a9990` | Domains, times, captions (minimum readable text contrast) |
| `faint` | `#9a998e` | `#6e6d67` | Decoration only (sheet grabber, disabled ring) — never text |
| `line` / `hairline` | `#e8e6df` / ink 7% | white 6% / white 8% | Dividers / card and chip edges |
| `accent` | `#2f6b4f` | `#8fd0ae` | Primary action, active tab icon, progress |
| `accent-hi` | `#3b8060` | `#a6ddc0` | End stop of progress and primary sheen |
| `on-accent` | `#ffffff` | `#141413` | Text on accent |
| `accent-soft` / `on-accent-soft` | `#e2eee6` / `#1f4a36` | `#20302a` / `#8fd0ae` | Active nav pill indicator, selected option, Suggested badge |
| `ink-button` / `on-ink-button` | `#24251f` / `#fbfaf6` | `#ecebe6` / `#161615` | The `+` disc in the nav pill ("New link") |
| `danger` | `#af3838` | `#e99797` | Errors only; never Trash |
| `scrim` | ink 24% | black 55% | Backdrop behind sheets |
| Collections | coral `#e8714f`, teal `#27997f`, indigo `#6b78ea`, amber `#e09a2e`, violet `#b06ad8` | `#ef957b`, `#58c0aa`, `#9099ef`, `#e9b763`, `#c490df` | `8 px` dots, suggested chip edge and glow |

## Glass levels and restraint rules

| Level | Light | Dark | Used for |
| --- | --- | --- | --- |
| `chrome` | `paper` 70% + top sheen, `blur(20px) saturate(150%)`, 1 px rim, soft shadow | `#262624` 70%, sheen white 5%, `blur(20px) saturate(150%)` | Nav pill, decision pill, header circles, account cluster, reader action pill, Fold rail |
| `sheet` | `paper` 95%, `blur(30px) saturate(140%)`, top rim | `#1f1f1d` 95%, rim white 20% | Bottom sheets |
| `toast` | `#2a2c27` 90%, `blur(20px)` | `#3a3a37` 94% | Snackbar |
| `flat` fallback | Opaque `paper` + hairline, same radius and shadow | Opaque `#262624` + white 8% edge | `prefers-reduced-transparency`, iOS Reduce Transparency, Android battery saver / iOS Low Power Mode, low-RAM devices (`data-glass="flat"`) |

**Glass discipline:**
1. **Floating chrome only:** never apply `backdrop-filter` to cards, shelves, list rows or chips (at most ~4 blurred layers on screen at once).
2. **No glass on glass:** controls inside a glass container (`NavPill`, `DecisionPill`, `Rail`, `AccountCluster`) are flat fills or hairline outlines, never nested blurred capsules.
3. **Tint only the primary:** at most one tinted primary control per screen; secondary actions stay clear.
4. **WebKit compatibility:** always include `-webkit-backdrop-filter` with literal values alongside `backdrop-filter`, and never use SVG filter refraction in WebViews.

## Elevation, radii, spacing and typography

- **Elevation:** `e0` flat (wells) · `e1` card/shelf (`0 1px 2px` ink 4% + `0 10px 24px -12px` ink 18%) · `e2` lifted triage card / Fold detail sheet (`0 1px 3px` ink 6% + `0 24px 48px -16px` ink 28%) · `e3` chrome glass · `e4` sheet. In dark mode, cards add a `1 px` inner top highlight (white 5%).
- **Radii:** `14 px` thumbnails · `18 px` tiles and grid pictures · `22 px` grid cards and tip cards · `24 px` shelves and reader hero · `28 px` triage card and Fold detail sheet · `34 px` detached sheets (`8 pt` from screen edges) · `9999 px` (pill) for single-line controls.
- **Spacing:** 4/8 grid; screen side margin `20 px` for content and `16 px` for shelves and floating chrome; `16–20 px` card padding; `20–24 px` section gaps; list rows `88 px` tall with a `64 px` thumbnail.
- **Type scale (Onest; reading body in Literata):**
  - `.ph-display`: `32 / 38` SemiBold (`28 / 34` in triage) — top-level screen titles
  - `.ph-title1`: `24 / 30` SemiBold — empty and done states
  - `.ph-title2`: `20 / 26` SemiBold (`21 / 27` triage card) — sheet titles, triage card title
  - `.ph-headline`: `17 / 22` SemiBold — compact headers, Share sheet title
  - `.ph-row`: `16 / 21` SemiBold (`15 / 20` in grid) — list and grid titles
  - `.ph-body`: `16 / 24` Regular — fields, descriptions
  - `.ph-callout`: `15 / 20` Medium — buttons, pills, decision labels
  - `.ph-subhead`: `14 / 20` Regular / Medium — chips, secondary text
  - `.ph-meta`: `13 / 18` Regular — domain · time
  - `.ph-caption`: `12 / 16` Medium — section labels, "Suggested"
  - `.ph-eyebrow`: `11 / 14` SemiBold uppercase — cover labels
  - `.ph-reading`: Literata `19 / 30` Regular (title Onest `28 / 34`) — reader and feed posts
- **Dynamic Type / Android font scale:** Android's system font scale (up to `2.0`) drives WebView text zoom and `--ph-text-scale`. At accessibility sizes (`>= 1.6`, `data-text-large`), shelf values stack below labels and floating pills stack labels under icons. Use `min-height` rather than fixed `height` on text containers.
- **Icons:** Lucide geometry at `24 px` (stroke `2`) in nav pill/rail, `20 px` (`1.75`) in buttons, `18 px` (`1.6`) in fields, `16 px` (`1.5`) in chips.

## Components and interactions

- **Nav pill (`NavPill`):** floating chrome glass (`361 × 60`, `16 px` from sides), five equal slots: Inbox (with count badge), Bookmarks, Reading, Feeds, and `+` New link (`44 px` ink disc). Active tab slides on an `accent-soft` pill (`66 × 52`). Hidden on pushed routes (`reader`, `post`, `search`, `settings`) and while the on-screen keyboard is open.
- **Account cluster (`AccountCluster`):** top right of top-level headers. Supporters see a seasonal heart + sync status disc; free users see a `40 px` glass gear button. Tapping opens the **You & sync** sheet.
- **Shelves (`Shelf`, `ShelfRow`):** one opaque paper surface per section (`r 24`, `e1`) with inset hairlines between rows — one shadow per section instead of per row, keeping scrolling fast on low-end phones.
- **Sheets (`Sheet`, `SheetBar`):** compact menus/pickers use `variant="detached"`; full-height forms (`EditSheet`, `NewLinkSheet`) use `variant="attached"` with primary actions in `SheetBar` so buttons remain visible above the keyboard.
- **Inbox triage gestures:** `←` Move to Trash, `↑` Keep & Send to Reading (only when the drag starts on the card), `→` Keep, ignoring touches starting within `24 dp` of screen edges (system Back gestures). `DecisionPill` offers tap equivalents (`Trash | Reading | Keep`) and custom accessibility actions.
- **Horizontal filter swipes (`useFilterSwipe`):** sideways swipe across the list switches neighbouring chips in Library (`All ↔ Favorites ↔ collections`), Feeds (`All ↔ feeds`) and Reading (`To read ↔ Read`), animating with `transform` only and yielding to vertical scroll, `24 dp` edge Back gestures, chip-row scroll and row long-presses.
- **Liquid reading progress (`LiquidProgress`):** `26 pt` progress pie in the reader pill (`ColumnThumb` drop on iPhone Duo) with no separate Done button. Pulling the pie/drop upward stretches and snaps past the threshold with haptic feedback to mark the article read (moving it to Reading's **Read** tab with Undo); scrolling to the end of an article marks it read automatically.
- **Instant hero & quiet reader (`ReaderScreen`):** opening a bookmark renders its steady `Hero` cover, domain, metadata, collection/tag chips and note (`.rd-source`, `.rd-bookmark-chips`, `.rd-bookmark-note`) immediately while article extraction runs quietly (`rd-checking`). Extractable articles reveal in place; non-article pages remain calmly on `ReaderWebPageCard` (**Open in browser**) without an error banner, while network/offline failures render `ReaderOfflineCard` (**Retry** + **Open in browser**) and automatically retry when connectivity returns.

## Foldables and iPhone Duo

- **Unfolded foldables (`>= 840 dp` width and `>= 600 dp` height, `fold`):**
  - The height gate keeps phones held sideways (about `891 × 411 dp`) on the phone layout with the nav pill: the rail's column (up to `471 px` with a Supporter's account and a primary action) would otherwise climb under the status bar. The keyboard arrives as an inset, so typing never drops the Fold layout.
  - Replaces `NavPill` with a vertical `72 px` chrome-glass `Rail` on the **right edge by default** (clear of the `24 dp` system back-gesture zone), holding the four destinations above and the context primary action + `+` ink disc in the lower thumb zone.
  - **Handedness (`foldHand`):** Settings → Layout (or long-pressing the rail) mirrors the rail and panes to the left edge (`data-hand="left"`), stored per device.
  - **Two panes:** list pane next to the rail, raised paper detail sheet (`r 28`, `e2`) on the far side (`bookmark`, `reader`, `post`, `settings`, or `DetailEmpty`). Folding/unfolding preserves mounted screens and unsaved sheet drafts.
- **iPhone Duo (iOS 27.1 vertical hardware column, `useVerticalBar`):**
  - `koona-mobile` reports the hardware status column (`84 pt` on the right edge) and inner fold geometry.
  - `Rail` docks inside the hardware column on both outer (`466 × 678 pt`) and inner (`951 × 669 pt`) displays; secondary actions move into `38 pt` circles (`ColumnActions`) beneath the status block; content stops cleanly at the column boundary, and handedness switching is disabled because the column is fixed in hardware.

## Performance invariants

1. Animate `transform` and `opacity` only; under `prefers-reduced-motion: reduce`, switch to instant states or cross-fades.
2. Keep cards opaque with at most two small glyphs and one shadow per `Shelf`, never per row.
3. Keep blur radii capped (`20 px` chrome, `30 px` sheet) and verify `data-glass="flat"` fallback legibility in both themes.
