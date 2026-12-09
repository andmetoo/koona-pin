// Inspect, patch, delete or check keys across all 15 `src/locales/*.json` catalogs without loading
// 2.5 MB of locale JSON into an editor or AI agent context window.
//
// Usage:
//   bun run locales get <dotted.key.or.prefix> [--lang en,ru,de]
//   bun run locales apply [patch.json] [--partial]   (reads stdin when no file is given)
//   bun run locales delete <dotted.key|prefix.*>...
//   bun run locales check
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { root } from "./lib/paths.mjs";

const localesDir = path.join(root, "src", "locales");
const GENERATED = "sr-Latn";

function listCodes() {
  return readdirSync(localesDir)
    .filter((f) => f.endsWith(".json"))
    .map((f) => f.slice(0, -5))
    .sort();
}

function loadCatalog(code) {
  return JSON.parse(readFileSync(path.join(localesDir, `${code}.json`), "utf8"));
}

function saveCatalog(code, data) {
  writeFileSync(path.join(localesDir, `${code}.json`), JSON.stringify(data, null, 2) + "\n");
}

function flatten(obj, prefix = "", out = new Map()) {
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v !== null && typeof v === "object" && !Array.isArray(v)) {
      flatten(v, key, out);
    } else {
      out.set(key, v);
    }
  }
  return out;
}

function setNested(obj, dottedKey, value) {
  const parts = dottedKey.split(".");
  let cur = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    const p = parts[i];
    if (cur[p] === undefined || cur[p] === null || typeof cur[p] !== "object") {
      cur[p] = {};
    }
    cur = cur[p];
  }
  cur[parts[parts.length - 1]] = value;
}

function deleteNested(obj, dottedKey) {
  const parts = dottedKey.split(".");
  const trail = [];
  let cur = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    const p = parts[i];
    if (!cur || typeof cur[p] !== "object" || cur[p] === null) return false;
    trail.push([cur, p]);
    cur = cur[p];
  }
  const last = parts[parts.length - 1];
  if (!cur || !(last in cur)) return false;
  delete cur[last];
  for (let i = trail.length - 1; i >= 0; i--) {
    const [parent, key] = trail[i];
    if (Object.keys(parent[key]).length === 0) delete parent[key];
    else break;
  }
  return true;
}

function regenerateDerived({ srChanged, shareChanged }) {
  const bun = process.execPath;
  if (srChanged) {
    execFileSync(bun, [path.join(root, "scripts", "sr-latn.mjs")], { stdio: "inherit" });
  }
  if (shareChanged) {
    execFileSync(bun, [path.join(root, "scripts", "android-strings.mjs")], { stdio: "inherit" });
    execFileSync(bun, [path.join(root, "scripts", "ios-strings.mjs")], { stdio: "inherit" });
  }
}

const [cmd, ...rest] = process.argv.slice(2);
const allCodes = listCodes();
const editableCodes = allCodes.filter((c) => c !== GENERATED);

if (!cmd || cmd === "--help" || cmd === "-h") {
  console.log(`Usage:
  bun run locales get <key-or-prefix> [--lang en,ru,...]
  bun run locales apply [patch.json] [--partial]
  bun run locales delete <key|prefix.*>...
  bun run locales check`);
  process.exit(0);
}

if (cmd === "get") {
  const langIdx = rest.indexOf("--lang");
  let picked = allCodes;
  const positional = [];
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === "--lang") {
      picked = (rest[++i] ?? "").split(",").filter(Boolean);
    } else {
      positional.push(rest[i]);
    }
  }
  const query = positional[0];
  if (!query) {
    console.error("Usage: bun run locales get <key-or-prefix> [--lang en,ru,...]");
    process.exit(1);
  }
  const prefix = query.endsWith(".*") ? query.slice(0, -2) : query;
  const result = {};
  for (const code of picked) {
    const flat = flatten(loadCatalog(code));
    for (const [k, v] of flat) {
      if (k === prefix || k.startsWith(`${prefix}.`)) {
        (result[k] ??= {})[code] = v;
      }
    }
  }
  if (Object.keys(result).length === 0) {
    console.error(`No keys matching "${query}"`);
    process.exit(1);
  }
  console.log(JSON.stringify(result, null, 2));
  process.exit(0);
}

if (cmd === "apply") {
  const partial = rest.includes("--partial");
  const file = rest.find((a) => !a.startsWith("--"));
  const raw = file ? readFileSync(file, "utf8") : readFileSync(0, "utf8");
  const patch = JSON.parse(raw);
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) {
    console.error("Patch must be a JSON object: { \"dotted.key\": { \"en\": \"...\", ... } }");
    process.exit(1);
  }

  for (const [key, translations] of Object.entries(patch)) {
    if (!translations || typeof translations !== "object" || Array.isArray(translations)) {
      console.error(`Key "${key}" must map to a { <lang>: <string> } object.`);
      process.exit(1);
    }
    if (GENERATED in translations) {
      console.error(`Key "${key}" includes "${GENERATED}", which is generated from "sr". Omit "${GENERATED}".`);
      process.exit(1);
    }
    for (const lang of Object.keys(translations)) {
      if (!editableCodes.includes(lang)) {
        console.error(`Key "${key}" names unknown locale "${lang}". Editable: ${editableCodes.join(", ")}`);
        process.exit(1);
      }
      if (typeof translations[lang] !== "string" || translations[lang].length === 0) {
        console.error(`Key "${key}" has empty or non-string value for "${lang}".`);
        process.exit(1);
      }
    }
    if (!partial) {
      // Plural suffixes (_one, _few, _many, _other) legitimately vary per language, so only
      // enforce all 14 locales on non-plural keys when no sibling plural form covers that language.
      const pluralMatch = key.match(/^(.+)_(zero|one|two|few|many|other)$/);
      if (!pluralMatch) {
        const missing = editableCodes.filter((c) => !(c in translations));
        if (missing.length > 0) {
          console.error(`Key "${key}" is missing locales: ${missing.join(", ")} (pass --partial to update a subset).`);
          process.exit(1);
        }
      } else {
        const base = pluralMatch[1];
        const covered = new Set();
        for (const [otherKey, otherTrans] of Object.entries(patch)) {
          if (otherKey.startsWith(`${base}_`) && otherTrans && typeof otherTrans === "object") {
            for (const c of Object.keys(otherTrans)) covered.add(c);
          }
        }
        const missing = editableCodes.filter((c) => !covered.has(c));
        if (missing.length > 0) {
          console.error(`Plural key group "${base}_*" is missing locales: ${missing.join(", ")} (pass --partial to update a subset).`);
          process.exit(1);
        }
      }
    }
  }

  const touchedLangs = new Set();
  let shareChanged = false;
  const catalogs = new Map(editableCodes.map((c) => [c, loadCatalog(c)]));

  for (const [key, translations] of Object.entries(patch)) {
    if (key.startsWith("phone.share.")) shareChanged = true;
    for (const [lang, text] of Object.entries(translations)) {
      setNested(catalogs.get(lang), key, text);
      touchedLangs.add(lang);
    }
  }

  for (const lang of touchedLangs) {
    saveCatalog(lang, catalogs.get(lang));
  }
  console.log(`Updated ${Object.keys(patch).length} key(s) across ${touchedLangs.size} locale file(s).`);
  regenerateDerived({ srChanged: touchedLangs.has("sr"), shareChanged });
  process.exit(0);
}

if (cmd === "delete") {
  const patterns = rest.filter((a) => !a.startsWith("--"));
  if (patterns.length === 0) {
    console.error("Usage: bun run locales delete <key|prefix.*>...");
    process.exit(1);
  }
  let removedTotal = 0;
  let srChanged = false;
  let shareChanged = false;

  for (const code of allCodes) {
    if (code === GENERATED) continue;
    const cat = loadCatalog(code);
    const flat = flatten(cat);
    let changed = false;
    for (const pattern of patterns) {
      const isPrefix = pattern.endsWith(".*");
      const prefix = isPrefix ? pattern.slice(0, -2) : pattern;
      for (const k of flat.keys()) {
        if (isPrefix ? k.startsWith(`${prefix}.`) : k === pattern) {
          if (deleteNested(cat, k)) {
            changed = true;
            removedTotal++;
            if (k.startsWith("phone.share.")) shareChanged = true;
          }
        }
      }
    }
    if (changed) {
      saveCatalog(code, cat);
      if (code === "sr") srChanged = true;
    }
  }
  console.log(`Removed ${removedTotal} localized entry(ies).`);
  regenerateDerived({ srChanged, shareChanged });
  process.exit(0);
}

if (cmd === "check") {
  const enKeys = new Set(flatten(loadCatalog("en")).keys());
  const stripPlural = (k) => k.replace(/_(zero|one|two|few|many|other)$/, "_*");
  const enNormalized = new Set([...enKeys].map(stripPlural));
  let errors = 0;

  for (const code of allCodes) {
    const keys = new Set(flatten(loadCatalog(code)).keys());
    const normalized = new Set([...keys].map(stripPlural));
    const missing = [...enNormalized].filter((k) => !normalized.has(k));
    const extra = [...normalized].filter((k) => !enNormalized.has(k));
    if (missing.length || extra.length) {
      errors++;
      console.error(`${code}.json:`);
      if (missing.length) console.error(`  missing: ${missing.slice(0, 15).join(", ")}${missing.length > 15 ? ` (+${missing.length - 15} more)` : ""}`);
      if (extra.length) console.error(`  extra:   ${extra.slice(0, 15).join(", ")}${extra.length > 15 ? ` (+${extra.length - 15} more)` : ""}`);
    }
  }
  if (errors > 0) process.exit(1);
  console.log(`OK: ${allCodes.length} locale catalogs (${enKeys.size} keys in en.json) match.`);
  process.exit(0);
}

console.error(`Unknown subcommand "${cmd}". Run "bun run locales --help".`);
process.exit(1);
