import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";

/**
 * Open-core licensing guardrails (LICENSING.md, LICENSE-COMMERCIAL.md):
 * 1. Every `commercial/` root holds a NOTICE.md linking to LICENSE-COMMERCIAL.md.
 * 2. Every Rust / TypeScript source file under `commercial/` carries the
 *    `Koona Pin Commercial License` header so license boundaries are explicit in every file.
 * 3. Every top-level module or crate inside a `commercial/` root is named in its NOTICE.md.
 */

const COMMERCIAL_ROOTS = [
  "src/components/commercial",
  "src-tauri/src/commercial",
  "src-tauri/commercial",
];

function walkSources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "target" || name === "build" || name === ".build" || name === "node_modules" || name.startsWith(".")) {
      continue;
    }
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      walkSources(full, out);
    } else if (/\.(?:ts|tsx|rs)$/.test(name)) {
      out.push(full.replace(/\\/g, "/"));
    }
  }
  return out;
}

describe("commercial code boundaries (LICENSING.md)", () => {
  test("every commercial directory has a NOTICE.md linking LICENSE-COMMERCIAL.md", () => {
    for (const root of COMMERCIAL_ROOTS) {
      const notice = join(root, "NOTICE.md");
      expect(existsSync(notice), `${notice} must exist`).toBe(true);
      expect(readFileSync(notice, "utf8")).toContain("LICENSE-COMMERCIAL.md");
    }
  });

  test("every .ts, .tsx and .rs file in commercial directories carries the commercial license header", () => {
    const missingHeader = COMMERCIAL_ROOTS.flatMap((root) => walkSources(root)).filter((file) => {
      const head = readFileSync(file, "utf8").slice(0, 400);
      return !head.includes("Koona Pin Commercial License");
    });
    expect(missingHeader).toEqual([]);
  });

  test("every top-level commercial entry is documented in its NOTICE.md", () => {
    const unlisted: string[] = [];
    for (const root of COMMERCIAL_ROOTS) {
      const noticeText = readFileSync(join(root, "NOTICE.md"), "utf8");
      for (const entry of readdirSync(root)) {
        if (
          entry === "NOTICE.md" ||
          entry === "mod.rs" ||
          entry.endsWith(".test.ts") ||
          entry.endsWith(".test.tsx") ||
          entry.startsWith(".")
        ) {
          continue;
        }
        const stem = entry.replace(/\.(?:rs|tsx?)$/, "");
        if (!noticeText.includes(entry) && !noticeText.includes(`${stem}/`)) {
          unlisted.push(`${root}/${entry}`);
        }
      }
    }
    expect(unlisted).toEqual([]);
  });
});
