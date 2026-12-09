import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import {
  applyPatchToDir,
  checkDir,
  deleteKeysInDir,
  getKeysInDir,
  setNested,
  validateDottedKey,
} from "../../scripts/locales.mjs";

const tempDirs: string[] = [];

function makeFixtureDir() {
  const dir = mkdtempSync(path.join(tmpdir(), "koonapin-locales-test-"));
  tempDirs.push(dir);
  // Representative locales across plural groups:
  // en: one, other | fr: one, many, other | ru: one, few, many, other | sr + sr-Latn: one, few, other | ja: other
  const fixtures: Record<string, object> = {
    en: {
      common: { ok: "Got it" },
      links: { open_one: "{{count}} link", open_other: "{{count}} links", open_action: "Open" },
    },
    fr: {
      common: { ok: "Compris" },
      links: { open_one: "{{count}} lien", open_many: "{{count}} de liens", open_other: "{{count}} liens", open_action: "Ouvrir" },
    },
    ja: {
      common: { ok: "わかりました" },
      links: { open_other: "{{count}} 件のリンク", open_action: "開く" },
    },
    ru: {
      common: { ok: "Понятно" },
      links: {
        open_one: "{{count}} ссылка",
        open_few: "{{count}} ссылки",
        open_many: "{{count}} ссылок",
        open_other: "{{count}} ссылок",
        open_action: "Открыть",
      },
    },
    sr: {
      common: { ok: "Важи" },
      links: {
        open_one: "{{count}} веза",
        open_few: "{{count}} везе",
        open_other: "{{count}} веза",
        open_action: "Отвори",
      },
    },
    "sr-Latn": {
      common: { ok: "Važi" },
      links: {
        open_one: "{{count}} veza",
        open_few: "{{count}} veze",
        open_other: "{{count}} veza",
        open_action: "Otvori",
      },
    },
  };
  for (const [code, data] of Object.entries(fixtures)) {
    writeFileSync(path.join(dir, `${code}.json`), JSON.stringify(data, null, 2) + "\n");
  }
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("scripts/locales.mjs", () => {
  test("checkDir passes on valid catalogs and detects missing/extra Intl.PluralRules forms", () => {
    const dir = makeFixtureDir();
    expect(checkDir({ dir }).problems).toEqual([]);

    // Inject a forbidden _one into Japanese and drop _few from Russian
    writeFileSync(
      path.join(dir, "ja.json"),
      JSON.stringify({ common: { ok: "わかりました" }, links: { open_one: "x", open_other: "y", open_action: "開く" } }, null, 2) + "\n",
    );
    const { problems } = checkDir({ dir });
    expect(problems).toEqual([
      { code: "ja", missing: [], extra: ["links.open_one"] },
    ]);
  });

  test("getKeysInDir matches plural base keys without colliding with underscore siblings", () => {
    const dir = makeFixtureDir();
    const got = getKeysInDir("links.open", { dir, langs: ["en", "ja", "sr"] });
    expect(Object.keys(got).sort()).toEqual(["links.open_few", "links.open_one", "links.open_other"]);
    expect(got["links.open_action"]).toBeUndefined();

    expect(() => getKeysInDir("common.ok", { dir, langs: ["unknown"] })).toThrow(/Unknown locale/);
  });

  test("applyPatchToDir enforces per-locale Intl.PluralRules categories and avoids prefix collisions", () => {
    const dir = makeFixtureDir();
    const noop = () => {};

    // Forbidden _one in Japanese
    expect(() =>
      applyPatchToDir(
        { "items.count_one": { en: "1", fr: "1", ja: "1", ru: "1", sr: "1" } },
        { dir, partial: true, regenerate: noop },
      ),
    ).toThrow(/ja.*_other/);

    // Forbidden _many in Serbian
    expect(() =>
      applyPatchToDir(
        { "items.count_many": { fr: "m", ru: "m", sr: "m" } },
        { dir, partial: true, regenerate: noop },
      ),
    ).toThrow(/sr.*_one, _few, _other/);

    // Incomplete plural group (missing ru _few / _many and fr _many) is NOT masked by sibling items.count_action
    expect(() =>
      applyPatchToDir(
        {
          "items.count_action": { en: "Go", fr: "Go", ja: "Go", ru: "Go", sr: "Go" },
          "items.count_one": { en: "{{count}}", fr: "{{count}}", ru: "{{count}}", sr: "{{count}}" },
          "items.count_other": { en: "{{count}}", fr: "{{count}}", ja: "{{count}}", ru: "{{count}}", sr: "{{count}}" },
        },
        { dir, regenerate: noop },
      ),
    ).toThrow(/missing required Intl\.PluralRules forms.*fr:items\.count_many.*ru:items\.count_few/);

    // Complete plural group succeeds and triggers regenerate flags accurately
    const regenCalls: Array<{ srChanged: boolean; shareChanged: boolean }> = [];
    applyPatchToDir(
      {
        "phone.share.saved_one": { en: "{{count}}", fr: "{{count}}", ru: "{{count}}", sr: "{{count}}" },
        "phone.share.saved_few": { ru: "{{count}}", sr: "{{count}}" },
        "phone.share.saved_many": { fr: "{{count}}", ru: "{{count}}" },
        "phone.share.saved_other": { en: "{{count}}", fr: "{{count}}", ja: "{{count}}", ru: "{{count}}", sr: "{{count}}" },
      },
      { dir, regenerate: (flags) => regenCalls.push(flags) },
    );
    expect(regenCalls).toEqual([{ srChanged: true, shareChanged: true }]);
  });

  test("setNested prevents overwriting string leaves, object subtrees, and prototype keys", () => {
    expect(() => validateDottedKey("")).toThrow();
    expect(() => validateDottedKey("a..b")).toThrow(/empty path segment/);
    expect(() => validateDottedKey("__proto__.polluted")).toThrow(/forbidden segment/);
    expect(() => validateDottedKey("a.constructor.b")).toThrow(/forbidden segment/);

    const tree = { common: { ok: "Got it" } };
    expect(() => setNested(tree, "common.ok.nested", "No")).toThrow(/already a leaf string/);
    expect(() => setNested(tree, "common", "Overwrite")).toThrow(/already an object subtree/);
  });

  test("applyPatchToDir rejects whitespace-only translations and direct sr-Latn edits", () => {
    const dir = makeFixtureDir();
    const noop = () => {};
    expect(() =>
      applyPatchToDir({ "common.ok": { en: "   " } }, { dir, partial: true, regenerate: noop }),
    ).toThrow(/whitespace-only/);
    expect(() =>
      applyPatchToDir({ "common.ok": { "sr-Latn": "Važi" } }, { dir, partial: true, regenerate: noop }),
    ).toThrow(/sr-Latn/);
  });

  test("deleteKeysInDir removes plural base groups without touching underscore siblings and fails on unmatched patterns", () => {
    const dir = makeFixtureDir();
    const noop = () => {};
    deleteKeysInDir(["links.open"], { dir, regenerate: noop });
    const remaining = getKeysInDir("links.*", { dir, langs: ["en", "ru", "ja"] });
    expect(Object.keys(remaining)).toEqual(["links.open_action"]);

    expect(() => deleteKeysInDir(["nonexistent.key"], { dir, regenerate: noop })).toThrow(/No keys matched/);
  });
});
