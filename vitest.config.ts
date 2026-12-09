import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { defineConfig } from "vitest/config";

// Guard against stale global `~/.bun/bin/bun` (< 1.4.4) when sandboxed shells hide mise:
// jsdom 31 crashes inside Bun worker_threads before Bun 1.4.4 with an opaque EventTarget TypeError.
if (process.versions.bun) {
  const minBun = readFileSync(".bun-version", "utf8").trim();
  if (Bun.semver.order(process.versions.bun, minBun) < 0) {
    throw new Error(
      `Bun ${process.versions.bun} (${process.execPath}) is older than .bun-version (${minBun}); ` +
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
  "src/shell/phone/ui/useLongPress.test.ts",
]);

const explicitIsolatedFiles = new Set([
  "src/components/bundle/actions.test.ts",
  "src/platform/haptics.test.ts",
  "src/platform/bridge.test.ts",
  "src/services/pictures.test.ts",
]);

function findTests(dir: string, matcher: RegExp, acc: string[] = []): string[] {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return acc;
  }
  for (const name of entries) {
    if (name === "node_modules" || name === "dist" || name.startsWith(".")) continue;
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) {
      findTests(full, matcher, acc);
    } else if (matcher.test(name)) {
      acc.push(full.replace(/\\/g, "/"));
    }
  }
  return acc;
}

const jsdomFiles = new Set(explicitJsdomFiles);
const nodeIsolatedFiles = new Set<string>([...explicitIsolatedFiles, "supabase/**/*.test.ts"]);

for (const file of [
  ...findTests("src", /\.test\.tsx?$/),
  ...findTests("extension", /\.test\.js$/),
]) {
  if (jsdomFiles.has(file) || nodeIsolatedFiles.has(file)) continue;
  const source = readFileSync(file, "utf8");
  if (/@vitest-environment\s+jsdom\b/.test(source) || file.endsWith(".test.tsx")) {
    jsdomFiles.add(file);
  } else if (/@vitest-isolated\b|\bvi\.(?:mock|doMock|resetModules|unstubAllGlobals|stubGlobal)\s*\(/.test(source)) {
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
          include: ["src/**/*.test.ts", "extension/**/*.test.js"],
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
