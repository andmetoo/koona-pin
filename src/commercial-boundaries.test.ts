import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, test } from "vitest";

/**
 * Open-core licensing guardrails (LICENSING.md, LICENSE-COMMERCIAL.md):
 * 1. Every `commercial/` root holds a NOTICE.md linking to LICENSE-COMMERCIAL.md.
 * 2. Every Rust, TypeScript, Swift, Kotlin, and trigger SQL source file under `commercial/`
 *    (plus commercial MinIO integration tests) carries the `Koona Pin Commercial License` header.
 *    (`koona-sync/tests/schema1*.sql` are excluded because they mirror GPL `migrations::SCHEMA_*` columns.)
 * 3. Every top-level module/crate and every nested module in `src-tauri/src/commercial/**`
 *    is documented in its directory's NOTICE.md.
 */

const repoRoot = path.resolve(import.meta.dirname, "..");

const COMMERCIAL_ROOTS = [
  "src/components/commercial",
  "src-tauri/src/commercial",
  "src-tauri/commercial",
];

const COMMERCIAL_INTEGRATION_TESTS = [
  "src-tauri/tests/archive_minio.rs",
  "src-tauri/tests/s3_minio.rs",
];

function walkSources(absDir: string, out: string[] = []): string[] {
  for (const name of readdirSync(absDir)) {
    if (name === "target" || name === "build" || name === ".build" || name === "node_modules" || name.startsWith(".")) {
      continue;
    }
    const full = path.join(absDir, name);
    if (statSync(full).isDirectory()) {
      walkSources(full, out);
    } else {
      const rel = path.relative(repoRoot, full).replace(/\\/g, "/");
      if (/\.(?:ts|tsx|rs|swift|kt)$/.test(name)) {
        out.push(rel);
      } else if (name.endsWith(".sql") && !/\/tests\/schema\d+\.sql$/.test(rel)) {
        out.push(rel);
      }
    }
  }
  return out;
}

describe("commercial code boundaries (LICENSING.md)", () => {
  test("every commercial directory has a NOTICE.md linking LICENSE-COMMERCIAL.md", () => {
    for (const root of COMMERCIAL_ROOTS) {
      const notice = path.join(repoRoot, root, "NOTICE.md");
      expect(existsSync(notice), `${root}/NOTICE.md must exist`).toBe(true);
      expect(readFileSync(notice, "utf8")).toContain("LICENSE-COMMERCIAL.md");
    }
  });

  test("every commercial source file and commercial integration test carries the commercial license header", () => {
    const files = [
      ...COMMERCIAL_ROOTS.flatMap((root) => walkSources(path.join(repoRoot, root))),
      ...COMMERCIAL_INTEGRATION_TESTS,
    ];
    const missingHeader = files.filter((relFile) => {
      const head = readFileSync(path.join(repoRoot, relFile), "utf8").slice(0, 500);
      return !head.includes("Koona Pin Commercial License");
    });
    expect(missingHeader).toEqual([]);
  });

  test("every commercial module and crate is documented in its NOTICE.md", () => {
    const unlisted: string[] = [];
    for (const root of COMMERCIAL_ROOTS) {
      const absRoot = path.join(repoRoot, root);
      const noticeText = readFileSync(path.join(absRoot, "NOTICE.md"), "utf8");
      for (const entry of readdirSync(absRoot)) {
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

    // Also check nested `.rs` files inside `src-tauri/src/commercial/<subdir>/*.rs`
    const appCommercial = path.join(repoRoot, "src-tauri/src/commercial");
    const appNotice = readFileSync(path.join(appCommercial, "NOTICE.md"), "utf8");
    for (const sub of readdirSync(appCommercial)) {
      const subFull = path.join(appCommercial, sub);
      if (!statSync(subFull).isDirectory() || sub.startsWith(".")) continue;
      for (const child of readdirSync(subFull)) {
        if (!child.endsWith(".rs") || child === "mod.rs") continue;
        if (!appNotice.includes(`${sub}/${child}`) && !appNotice.includes(`\`${child}\``)) {
          unlisted.push(`src-tauri/src/commercial/${sub}/${child}`);
        }
      }
    }

    for (const testRel of COMMERCIAL_INTEGRATION_TESTS) {
      if (!appNotice.includes(testRel)) {
        unlisted.push(testRel);
      }
    }

    expect(unlisted).toEqual([]);
  });
});
