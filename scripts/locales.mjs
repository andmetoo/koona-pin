// Inspect, patch, delete or check keys across all 15 `src/locales/*.json` catalogs without loading
// 2.5 MB of locale JSON into an editor or AI agent context window.
//
// Usage:
//   bun run locales get <dotted.key|prefix.*|base_*> [--lang en,ru,de]
//   bun run locales apply <patch.json> [--partial]   (or pipe JSON on stdin)
//   bun run locales delete <dotted.key|prefix.*|base_*>...
//   bun run locales check
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { root } from "./lib/paths.mjs";

export const DEFAULT_LOCALES_DIR = path.join(root, "src", "locales");
export const GENERATED = "sr-Latn";
const PLURAL_RE = /^(.+)_(zero|one|two|few|many|other)$/;
const FORBIDDEN_SEGMENTS = new Set(["__proto__", "constructor", "prototype"]);

const pluralCache = new Map();
export function pluralCategories(code) {
  let cats = pluralCache.get(code);
  if (!cats) {
    cats = new Intl.PluralRules(code).resolvedOptions().pluralCategories;
    pluralCache.set(code, cats);
  }
  return cats;
}

export function validateDottedKey(dottedKey) {
  if (typeof dottedKey !== "string" || dottedKey.length === 0) {
    throw new Error("Locale key must be a non-empty string.");
  }
  const parts = dottedKey.split(".");
  for (const part of parts) {
    if (part.length === 0) {
      throw new Error(`Invalid locale key "${dottedKey}": empty path segment.`);
    }
    if (FORBIDDEN_SEGMENTS.has(part)) {
      throw new Error(`Invalid locale key "${dottedKey}": forbidden segment "${part}".`);
    }
  }
  return parts;
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function listCodes(dir) {
  return readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .map((f) => f.slice(0, -5))
    .sort();
}

function loadCatalog(dir, code) {
  return JSON.parse(readFileSync(path.join(dir, `${code}.json`), "utf8"));
}

function saveCatalog(dir, code, data) {
  writeFileSync(path.join(dir, `${code}.json`), JSON.stringify(data, null, 2) + "\n");
}

export function flatten(obj, prefix = "", out = new Map()) {
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (isPlainObject(v)) {
      flatten(v, key, out);
    } else {
      out.set(key, v);
    }
  }
  return out;
}

export function setNested(obj, dottedKey, value) {
  const parts = validateDottedKey(dottedKey);
  let cur = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    const p = parts[i];
    // validateDottedKey already refuses these; CodeQL only sees a guard next to the assignment.
    if (p === "__proto__" || p === "constructor" || p === "prototype") continue;
    if (!Object.prototype.hasOwnProperty.call(cur, p) || cur[p] === undefined) {
      cur[p] = {};
    } else if (!isPlainObject(cur[p])) {
      const prefix = parts.slice(0, i + 1).join(".");
      throw new Error(`Cannot set "${dottedKey}": "${prefix}" is already a leaf string.`);
    }
    cur = cur[p];
  }
  const last = parts[parts.length - 1];
  if (Object.prototype.hasOwnProperty.call(cur, last) && isPlainObject(cur[last])) {
    throw new Error(`Cannot set "${dottedKey}" to a string: it is already an object subtree.`);
  }
  cur[last] = value;
}

export function deleteNested(obj, dottedKey) {
  const parts = validateDottedKey(dottedKey);
  const trail = [];
  let cur = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    const p = parts[i];
    if (!isPlainObject(cur) || !Object.prototype.hasOwnProperty.call(cur, p)) return false;
    trail.push([cur, p]);
    cur = cur[p];
  }
  const last = parts[parts.length - 1];
  if (!isPlainObject(cur) || !Object.prototype.hasOwnProperty.call(cur, last)) return false;
  delete cur[last];
  for (let i = trail.length - 1; i >= 0; i--) {
    const [parent, key] = trail[i];
    if (Object.keys(parent[key]).length === 0) delete parent[key];
    else break;
  }
  return true;
}

function matchesPattern(key, pattern) {
  if (pattern.endsWith(".*")) {
    const prefix = pattern.slice(0, -2);
    return key.startsWith(`${prefix}.`);
  }
  if (pattern.endsWith("_*")) {
    const base = pattern.slice(0, -2);
    const m = key.match(PLURAL_RE);
    return Boolean(m && m[1] === base);
  }
  if (key === pattern || key.startsWith(`${pattern}.`)) return true;
  const m = key.match(PLURAL_RE);
  return Boolean(m && m[1] === pattern);
}

export function defaultRegenerate({ srChanged, shareChanged }) {
  const bun = process.execPath;
  if (srChanged) {
    execFileSync(bun, [path.join(root, "scripts", "sr-latn.mjs")], { stdio: "inherit" });
  }
  if (shareChanged) {
    execFileSync(bun, [path.join(root, "scripts", "android-strings.mjs")], { stdio: "inherit" });
    execFileSync(bun, [path.join(root, "scripts", "ios-strings.mjs")], { stdio: "inherit" });
  }
}

export function getKeysInDir(query, { dir = DEFAULT_LOCALES_DIR, langs = null } = {}) {
  if (!query) throw new Error("Missing query key or prefix.");
  const allCodes = listCodes(dir);
  const picked = langs ?? allCodes;
  for (const code of picked) {
    if (!allCodes.includes(code)) {
      throw new Error(`Unknown locale "${code}". Available: ${allCodes.join(", ")}`);
    }
  }
  const result = {};
  for (const code of picked) {
    const flat = flatten(loadCatalog(dir, code));
    for (const [k, v] of flat) {
      if (matchesPattern(k, query)) {
        (result[k] ??= {})[code] = v;
      }
    }
  }
  return result;
}

export function applyPatchToDir(
  patch,
  { dir = DEFAULT_LOCALES_DIR, partial = false, regenerate = defaultRegenerate } = {},
) {
  if (!isPlainObject(patch) || Object.keys(patch).length === 0) {
    throw new Error('Patch must be a non-empty JSON object: { "dotted.key": { "en": "...", ... } }');
  }

  const allCodes = listCodes(dir);
  const editableCodes = allCodes.filter((c) => c !== GENERATED);
  const catalogs = new Map(editableCodes.map((c) => [c, loadCatalog(dir, c)]));
  const flatByLang = new Map(editableCodes.map((c) => [c, flatten(catalogs.get(c))]));
  const pluralBasesInPatch = new Set();

  for (const [key, translations] of Object.entries(patch)) {
    validateDottedKey(key);
    if (!isPlainObject(translations) || Object.keys(translations).length === 0) {
      throw new Error(`Key "${key}" must map to a non-empty { <lang>: <string> } object.`);
    }
    if (Object.prototype.hasOwnProperty.call(translations, GENERATED)) {
      throw new Error(`Key "${key}" includes "${GENERATED}", which is generated from "sr". Omit "${GENERATED}".`);
    }

    const pluralMatch = key.match(PLURAL_RE);
    if (pluralMatch) pluralBasesInPatch.add(pluralMatch[1]);

    for (const [lang, val] of Object.entries(translations)) {
      if (!editableCodes.includes(lang)) {
        throw new Error(`Key "${key}" names unknown locale "${lang}". Editable: ${editableCodes.join(", ")}`);
      }
      if (typeof val !== "string" || val.trim().length === 0) {
        throw new Error(`Key "${key}" has empty or whitespace-only value for "${lang}".`);
      }
      if (pluralMatch) {
        const cat = pluralMatch[2];
        const allowed = pluralCategories(lang);
        if (!allowed.includes(cat)) {
          throw new Error(
            `Key "${key}" uses plural form "_${cat}" for "${lang}", which requires [${allowed.map((c) => `_${c}`).join(", ")}].`,
          );
        }
      }
    }

    if (!partial && !pluralMatch) {
      const missing = editableCodes.filter((c) => !Object.prototype.hasOwnProperty.call(translations, c));
      if (missing.length > 0) {
        throw new Error(
          `Key "${key}" is missing locales: ${missing.join(", ")} (pass --partial to update a subset).`,
        );
      }
    }
  }

  if (!partial) {
    for (const base of pluralBasesInPatch) {
      const missingForms = [];
      for (const lang of editableCodes) {
        for (const cat of pluralCategories(lang)) {
          const fullKey = `${base}_${cat}`;
          const inPatch = isPlainObject(patch[fullKey]) && Object.prototype.hasOwnProperty.call(patch[fullKey], lang);
          const inExisting = flatByLang.get(lang)?.has(fullKey);
          if (!inPatch && !inExisting) {
            missingForms.push(`${lang}:${fullKey}`);
          }
        }
      }
      if (missingForms.length > 0) {
        throw new Error(
          `Plural group "${base}_*" is missing required Intl.PluralRules forms: ${missingForms.join(", ")} (pass --partial to update a subset).`,
        );
      }
    }
  }

  const touchedLangs = new Set();
  let shareChanged = false;

  for (const [key, translations] of Object.entries(patch)) {
    if (key === "phone.share" || key.startsWith("phone.share.")) shareChanged = true;
    for (const [lang, text] of Object.entries(translations)) {
      setNested(catalogs.get(lang), key, text);
      touchedLangs.add(lang);
    }
  }

  for (const lang of touchedLangs) {
    saveCatalog(dir, lang, catalogs.get(lang));
  }
  regenerate({ srChanged: touchedLangs.has("sr"), shareChanged });
  return { updatedKeys: Object.keys(patch).length, touchedLangs: touchedLangs.size };
}

export function deleteKeysInDir(
  patterns,
  { dir = DEFAULT_LOCALES_DIR, regenerate = defaultRegenerate } = {},
) {
  if (!Array.isArray(patterns) || patterns.length === 0) {
    throw new Error("At least one key or pattern is required for delete.");
  }
  const allCodes = listCodes(dir);
  let removedTotal = 0;
  let srChanged = false;
  let shareChanged = false;
  const matchedPatterns = new Set();

  for (const code of allCodes) {
    if (code === GENERATED) continue;
    const cat = loadCatalog(dir, code);
    const flat = flatten(cat);
    let changed = false;
    for (const pattern of patterns) {
      for (const k of flat.keys()) {
        if (matchesPattern(k, pattern)) {
          matchedPatterns.add(pattern);
          if (deleteNested(cat, k)) {
            changed = true;
            removedTotal++;
            if (k.startsWith("phone.share.")) shareChanged = true;
          }
        }
      }
    }
    if (changed) {
      saveCatalog(dir, code, cat);
      if (code === "sr") srChanged = true;
    }
  }

  const unmatched = patterns.filter((p) => !matchedPatterns.has(p));
  if (unmatched.length > 0) {
    throw new Error(`No keys matched delete pattern(s): ${unmatched.join(", ")}`);
  }

  regenerate({ srChanged, shareChanged });
  return { removedTotal };
}

export function checkDir({ dir = DEFAULT_LOCALES_DIR } = {}) {
  const allCodes = listCodes(dir);
  const enKeys = [...flatten(loadCatalog(dir, "en")).keys()];
  const plainKeys = [];
  const pluralBases = new Set();

  for (const k of enKeys) {
    const m = k.match(PLURAL_RE);
    if (m) pluralBases.add(m[1]);
    else plainKeys.push(k);
  }

  const problems = [];
  for (const code of allCodes) {
    const expected = new Set(plainKeys);
    for (const base of pluralBases) {
      for (const cat of pluralCategories(code)) {
        expected.add(`${base}_${cat}`);
      }
    }
    const actual = new Set(flatten(loadCatalog(dir, code)).keys());
    const missing = [...expected].filter((k) => !actual.has(k));
    const extra = [...actual].filter((k) => !expected.has(k));
    if (missing.length || extra.length) {
      problems.push({ code, missing, extra });
    }
  }
  return { allCodes, enKeyCount: enKeys.length, problems };
}

if (import.meta.main) {
  const [cmd, ...rest] = process.argv.slice(2);

  if (!cmd || cmd === "--help" || cmd === "-h") {
    console.log(`Usage:
  bun run locales get <key|prefix.*|base_*> [--lang en,ru,...]
  bun run locales apply <patch.json> [--partial]   (or pipe JSON via stdin)
  bun run locales delete <key|prefix.*|base_*>...
  bun run locales check`);
    process.exit(0);
  }

  try {
    if (cmd === "get") {
      let langs = null;
      const positional = [];
      for (let i = 0; i < rest.length; i++) {
        if (rest[i] === "--lang") {
          langs = (rest[++i] ?? "").split(",").filter(Boolean);
          if (langs.length === 0) throw new Error("--lang requires a comma-separated list of locale codes.");
        } else {
          positional.push(rest[i]);
        }
      }
      const query = positional[0];
      if (!query) throw new Error("Usage: bun run locales get <key|prefix.*|base_*> [--lang en,ru,...]");
      const result = getKeysInDir(query, { langs });
      if (Object.keys(result).length === 0) {
        throw new Error(`No keys matching "${query}"`);
      }
      console.log(JSON.stringify(result, null, 2));
      process.exit(0);
    }

    if (cmd === "apply") {
      const partial = rest.includes("--partial");
      const file = rest.find((a) => !a.startsWith("--"));
      if (!file && process.stdin.isTTY) {
        throw new Error("Usage: bun run locales apply <patch.json> [--partial] (or pipe JSON on stdin).");
      }
      const raw = file ? readFileSync(file, "utf8") : readFileSync(0, "utf8");
      const patch = JSON.parse(raw);
      const { updatedKeys, touchedLangs } = applyPatchToDir(patch, { partial });
      console.log(`Updated ${updatedKeys} key(s) across ${touchedLangs} locale file(s).`);
      process.exit(0);
    }

    if (cmd === "delete") {
      const patterns = rest.filter((a) => !a.startsWith("--"));
      if (patterns.length === 0) {
        throw new Error("Usage: bun run locales delete <key|prefix.*|base_*>...");
      }
      const { removedTotal } = deleteKeysInDir(patterns);
      console.log(`Removed ${removedTotal} localized entry(ies).`);
      process.exit(0);
    }

    if (cmd === "check") {
      const { allCodes, enKeyCount, problems } = checkDir();
      if (problems.length > 0) {
        for (const { code, missing, extra } of problems) {
          console.error(`${code}.json:`);
          if (missing.length) {
            console.error(
              `  missing: ${missing.slice(0, 15).join(", ")}${missing.length > 15 ? ` (+${missing.length - 15} more)` : ""}`,
            );
          }
          if (extra.length) {
            console.error(
              `  extra:   ${extra.slice(0, 15).join(", ")}${extra.length > 15 ? ` (+${extra.length - 15} more)` : ""}`,
            );
          }
        }
        process.exit(1);
      }
      console.log(`OK: ${allCodes.length} locale catalogs (${enKeyCount} keys in en.json) match.`);
      process.exit(0);
    }

    throw new Error(`Unknown subcommand "${cmd}". Run "bun run locales --help".`);
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}
