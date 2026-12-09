---
name: koona-ui-check
description: Verify desktop (--np-*) and phone/foldable (--ph-*, Paper & Glass) UI changes in Koona Pin across light/dark themes, narrow windows, Fold, iPhone Duo, large text scales, locales, and visual baselines. Activate whenever modifying React components or CSS.
---

# Koona Pin UI Verification Workflow (`koona-ui-check`)

Koona Pin has two isolated UI shells sharing `src/app/` state (`src/shell/boundaries.test.ts`):
- **Desktop shell** (`src/shell/desktop/`, `src/components/`, `src/styles/app.css`, tokens `--np-*`) — governed by [`docs/design.md`](../../../docs/design.md).
- **Phone & foldable shell** (`src/shell/phone/`, `src/styles/phone.css`, tokens `--ph-*`, scoped under `.phone`) — governed by [`docs/mobile-design.md`](../../../docs/mobile-design.md) and [`src/shell/phone/README.md`](../../../src/shell/phone/README.md).

> **Important:** Koona Pin's own design tokens (`--np-*` and `--ph-*`), typography (**Onest** + **Literata**) and layout geometry take precedence over generic external UI templates. Never hard-code hex colours in components.

## 1. Pre-check invariant rules

- **Desktop:**
  - Cards and thumbnails never move or scale on hover (`120–160 ms` colour/border transitions only; no `transition: all`).
  - Dialogs keep one fixed height across tabs and states via `TabPanels` / `StatePanels`.
  - Page headings align through `PageTitle` and `pageScrollInset` / `panelScrollInset` / `articleScrollInset`.
  - Works down to `800 × 550` (narrow 56 px sidebar strip) and from the keyboard (`:focus-visible`, `Escape` restores focus).
- **Phone & foldables:**
  - `backdrop-filter` glass is allowed **only** on floating chrome (`NavPill`, `DecisionPill`, header circles, `AccountCluster`, reader pill, `Rail`, `Sheet`, `Snackbar`), never on list rows, shelves, cards or chips, and must stay legible under `data-glass="flat"`.
  - Touch targets are `>= 48 px` (`.ph-hit`). Containers holding text use `min-height` (never fixed `height`) so Android font scales `1.3` and `2.0` (`data-text-large` at `>= 1.6`) do not clip copy.
  - Check compact phone (`393 × 852`), unfolded Fold (`1088 × 821`, right/left `Rail` handedness), and iPhone Duo (`DUO_OUTER` `466 × 678`, `DUO_INNER` `951 × 669` with right hardware column) if layout or navigation changed.
- **Both shells:**
  - Red (`--np-danger` / `--ph-danger`) is for errors only — never for Trash or warnings.
  - Under `prefers-reduced-motion: reduce`, animations drop to instant or cross-fade.

## 2. Targeted Playwright checks

`playwright.config.ts` starts the Vite demo server (`http://127.0.0.1:1420` with `src/services/demo.ts`) automatically and runs tests in parallel without touching any real SQLite library:

```sh
# Desktop UI specs (excluding machine-dependent @visual snapshots)
bun run test:ui -- --project desktop --grep-invert @visual

# Single desktop spec
bun run test:ui -- --project desktop tests/ui/dialogs.spec.ts

# Phone, Fold and iPhone Duo specs
bun run test:ui -- --project phone
bun run test:ui -- --project phone tests/phone/fold.spec.ts tests/phone/duo.spec.ts tests/phone/large-text.spec.ts

# Multi-language overflow check (15 languages at 800x550 & 1600x800 on desktop + long locales on phone)
bun run test:ui -- --grep @languages
```

## 3. Visual baselines (`@visual`)

`tests/ui/visual.spec.ts` compares against macOS baselines (`*-darwin.png`). Never blindly overwrite snapshots to hide an unintended layout shift. Update snapshots only when an intentional design change was visually verified in both light and dark themes:

```sh
bun run test:ui -- --project desktop --grep "@visual"
# Only after inspecting diffs for an intentional visual change:
bun run test:ui -- --project desktop --grep "@visual" --update-snapshots=all
```
