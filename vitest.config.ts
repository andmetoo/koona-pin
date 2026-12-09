import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const repoRoot = path.dirname(fileURLToPath(import.meta.url));

function compareSemver(a: string, b: string): number {
  const pa = a.split("-")[0].split(".").map(Number);
  const pb = b.split("-")[0].split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

// Guard against stale global `~/.bun/bin/bun` (< 1.4.4) when sandboxed shells hide mise:
// jsdom 31 crashes inside Bun worker_threads before Bun 1.4.4 with an opaque EventTarget TypeError.
const bunVersion = (process.versions as Record<string, string | undefined>).bun;
if (bunVersion) {
  const minBun = readFileSync(path.join(repoRoot, ".bun-version"), "utf8").trim();
  if (compareSemver(bunVersion, minBun) < 0) {
    throw new Error(
      `Bun ${bunVersion} (${process.execPath}) is older than .bun-version (${minBun}); ` +
        `jsdom worker_threads crash before Bun ${minBun}. Use mise's Bun >= ${minBun} or upgrade ~/.bun/bin/bun.`,
    );
  }
}

// Explicit fast lists + automatic header/content detection so newly added tests never silently
// fail in the shared `node-fast` worker context (`isolate: false`, Node environment).
const explicitJsdomFiles = new Set([
  "extension/src/search.test.js",
  "src/components/feeds/useFeeds.test.ts",
  "src/hooks/useLibrary.test.ts",
  "src/hooks/usePicture.test.ts",
  "src/hooks/useReadingProgress.test.ts",
  "src/platform/useBack.test.ts",
  "src/services/articlePictures.test.ts",
  "src/services/feedsView.test.ts",
  "src/services/offline.test.ts",
  "src/services/reader.test.ts",
  "src/shell/phone/inbox/useSwipe.test.ts",
  "src/shell/phone/inbox/useTriage.test.ts",
  "src/shell/phone/navigation/screenDrag.test.ts",
  "src/shell/phone/screens/FeedsSearchRegression.test.ts",
  "src/shell/phone/sheets/useSheets.test.ts",
  "src/shell/phone/supporter/usePlayFlow.test.ts",
  "src/shell/phone/ui/Sheet.test.ts",
  "src/shell/phone/ui/useFilterSwipe.test.ts",
  "src/shell/phone/ui/useLongPress.test.ts",
]);

const explicitIsolatedFiles = new Set([
  "src/components/bundle/actions.test.ts",
  "src/platform/haptics.test.ts",
  "src/platform/bridge.test.ts",
  "src/services/api.test.ts",
  "src/services/pictures.test.ts",
]);

function findTests(relDir: string, matcher: RegExp, acc: string[] = []): string[] {
  const absDir = path.join(repoRoot, relDir);
  let entries: string[];
  try {
    entries = readdirSync(absDir);
  } catch {
    return acc;
  }
  for (const name of entries) {
    if (name === "node_modules" || name === "dist" || name.startsWith(".")) continue;
    const full = path.join(absDir, name);
    if (statSync(full).isDirectory()) {
      findTests(path.join(relDir, name), matcher, acc);
    } else if (matcher.test(name)) {
      acc.push(path.relative(repoRoot, full).replace(/\\/g, "/"));
    }
  }
  return acc;
}

const ENV_JSDOM_RE = /^\s*(?:\/\/|\/\*+)\s*@vitest-environment\s+jsdom\b/m;
const ENV_NODE_RE = /^\s*(?:\/\/|\/\*+)\s*@vitest-environment\s+node\b/m;
const ISOLATED_RE = /^\s*(?:\/\/|\/\*+)\s*@vitest-isolated\b/m;
const MOCK_CALL_RE = /\bvi\.(?:mock|doMock|resetModules|unstubAllGlobals|stubGlobal)\s*\(/;

const jsdomFiles = new Set(explicitJsdomFiles);
const nodeIsolatedFiles = new Set<string>([...explicitIsolatedFiles, "supabase/**/*.test.ts"]);

for (const file of [
  ...findTests("src", /\.test\.tsx?$/),
  ...findTests("extension", /\.test\.js$/),
]) {
  if (jsdomFiles.has(file) || nodeIsolatedFiles.has(file)) continue;
  const source = readFileSync(path.join(repoRoot, file), "utf8");
  if (ENV_JSDOM_RE.test(source) || (file.endsWith(".test.tsx") && !ENV_NODE_RE.test(source))) {
    jsdomFiles.add(file);
  } else if (ISOLATED_RE.test(source) || MOCK_CALL_RE.test(source)) {
    nodeIsolatedFiles.add(file);
  }
}

const jsdomList = [...jsdomFiles];
const isolatedList = [...nodeIsolatedFiles];

export default defineConfig({
  test: {
    // Worker threads, not forks: since Vitest 5.1 the forks pool calls `child.channel.unref()`,
    // which Bun's child_process does not have (Bun 1.4.4), and every fork fails to start.
    pool: "threads",
    projects: [
      {
        test: {
          name: "node-fast",
          include: ["src/**/*.test.{ts,tsx}", "extension/**/*.test.js"],
          exclude: [...jsdomList, ...isolatedList],
          environment: "node",
          isolate: false,
          pool: "threads",
        },
      },
      {
        test: {
          name: "node-isolated",
          include: isolatedList,
          environment: "node",
          isolate: true,
          pool: "threads",
        },
      },
      {
        test: {
          name: "jsdom",
          include: jsdomList,
          environment: "jsdom",
          isolate: true,
          pool: "threads",
        },
      },
    ],
  },
});
