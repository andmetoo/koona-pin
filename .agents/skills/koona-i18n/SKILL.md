---
name: koona-i18n
description: Add, update, remove or audit Koona Pin interface strings across all 15 app locales, extension _locales, and native Android/iOS Share sheet catalogs without loading megabytes of JSON into context. Activate whenever UI text or locale keys change.
---

# Koona Pin Localization Workflow (`koona-i18n`)

Koona Pin ships in **15 languages**: `en` (source & fallback), `de`, `es`, `fr`, `it`, `ja`, `ko`, `pl`, `pt-BR`, `ru`, `sr` (Cyrillic), `sr-Latn` (generated), `tr`, `uk`, and `zh-CN`. Each catalog in `src/locales/*.json` is ~130–225 KB (~2.5 MB total).

## Golden rules

1. **Never read full `src/locales/*.json` files into your context window.** Use `bun run locales` (`scripts/locales.mjs`) to inspect, set, batch-apply or delete keys across all catalogs cleanly.
2. **Never edit generated files by hand:**
   - `src/locales/sr-Latn.json` is generated from `src/locales/sr.json` (`bun run locales:sr-latn`, run automatically by `bun run locales`).
   - `src-tauri/plugins/koona-share/android/src/main/res/values*/strings.xml` is generated from `phone.share.*` (`bun run locales:android`).
   - `src-tauri/plugins/koona-share/ios-extension/Strings/*.lproj` is generated from `phone.share.*` (`bun run locales:ios`).
3. **Follow the glossary, address forms and voice** in [`docs/translating.md`](../../../docs/translating.md) and [`docs/translation-review.md`](../../../docs/translation-review.md):
   - Plain, calm American English (`“…”` quotes, contractions like `Couldn’t`, sentence case for buttons and alert titles).
   - Capitalize place names (`Inbox`, `Reading`, `Favorites`, `Trash`, `Library`, `Collection`) consistently.
   - Keep `Sort` (inbox triage) and `Sort by` (list ordering) distinct verbs in every language.
   - Preserve placeholders (`{{name}}`, `{{count}}`) verbatim and provide **exact** `Intl.PluralRules` suffixes per locale (enforced by both `bun run locales` and `locales.test.ts`):
     - `ja`, `ko`, `zh-CN`: `_other` only (never `_one`)
     - `de`, `en`, `tr`: `_one`, `_other`
     - `sr` (and generated `sr-Latn`): `_one`, `_few`, `_other` (never `_many`)
     - `es`, `fr`, `it`, `pt-BR`: `_one`, `_many`, `_other`
     - `pl`, `ru`, `uk`: `_one`, `_few`, `_many`, `_other`
     - Where `_one` covers `21` (`ru`, `uk`, `sr`) or `0` (`fr`), include `{{count}}` in `_one`.
   - Use each language's required address (`de` Sie, `fr` vous, `es` tú, `it` tu, `pt-BR` você, `pl` ty, `ru`/`uk`/`sr` вы/ви, `tr` siz, `zh-CN` 你, `ja` です/ます, `ko` 해요체 for sentences and short verbs for buttons) and typography (`« … »` with NBSP in `fr`, `'` U+0027 in `uk`, spaces between CJK and Latin/digits).

## Commands (`bun run locales`)

```sh
# 1. Inspect an existing key (or prefix) across all languages (or specific ones)
bun run locales get empty.inbox
bun run locales get phone.share --lang en,ru,de

# 2. Apply a JSON patch of new/updated keys across all 14 editable locales
#    (automatically regenerates sr-Latn.json, and Android/iOS share strings if phone.share.* changed)
bun run locales apply <<'EOF'
{
  "editor.titleRequired": {
    "en": "Add a title",
    "de": "Titel eingeben",
    "es": "Añade un título",
    "fr": "Ajoutez un titre",
    "it": "Aggiungi un titolo",
    "ja": "タイトルを入力してください",
    "ko": "제목을 입력해 주세요",
    "pl": "Dodaj tytuł",
    "pt-BR": "Adicione um título",
    "ru": "Введите название",
    "sr": "Унесите наслов",
    "tr": "Başlık ekleyin",
    "uk": "Введіть назву",
    "zh-CN": "请输入标题"
  }
}
EOF

# 3. Remove obsolete keys (supports exact keys or prefix.*) across all 15 locales
bun run locales delete old.key another.obsolete.*

# 4. Check key parity across catalogs
bun run locales check
```

## Extension strings

If browser extension UI copy changed, update every `extension/src/_locales/<code>/messages.json` (note Chrome locale codes: `pt_BR`, `zh_CN`; no `sr-Latn`), keeping store name `<= 75` chars and description `<= 132` chars.

## Verification

1. `bun run test src/i18n/locales.test.ts src/i18n/nativeStrings.test.ts` (and `extension/src/packaging.test.js` if extension strings changed).
2. `bun run test:ui -- --grep @languages` whenever visible labels changed (catches overflow in German, French, Polish and fixed-width sidebar slots).
