import { inflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { buildTabsKpin, collectHttpTabs, packTabsViewerUrl } from "./kpin-tabs.js";

describe("extension open tabs to .kpin export", () => {
  it("filters to http/https tabs, strips credentials, and deduplicates preserving order", () => {
    const items = collectHttpTabs([
      { url: "chrome://extensions/", title: "Extensions" },
      { url: "https://user:pass@rust-lang.org/learn", title: "  Learn   Rust " },
      { url: "https://rust-lang.org/learn", title: "Duplicate URL after cred strip" },
      { url: "file:///tmp/secret.html", title: "Local" },
      { url: "http://example.com/docs", title: "" },
    ]);
    expect(items).toEqual([
      { type: "link", url: "https://rust-lang.org/learn", title: "Learn Rust" },
      { type: "link", url: "http://example.com/docs" },
    ]);
  });

  it("builds a valid .kpin 1.1 JSON document and slugified filename", () => {
    const out = buildTabsKpin(
      [{ url: "https://example.org/one", title: "One" }],
      { title: "Открытые вкладки", language: "ru", version: "0.9.0", today: "2026-12-12" },
    );
    expect(out.count).toBe(1);
    expect(out.filename).toBe("otkrytye-vkladki.kpin");
    expect(out.tooBig).toBe(false);
    const parsed = JSON.parse(out.json);
    expect(parsed).toMatchObject({
      format: "koona",
      app: "pin",
      kind: "list",
      version: "1.1",
      generator: "Koona Pin Extension 0.9.0",
      id: "otkrytye-vkladki",
      title: "Открытые вкладки",
      license: "CC0-1.0",
      language: "ru",
      updated: "2026-12-12",
      items: [{ type: "link", url: "https://example.org/one", title: "One" }],
    });
  });

  it("minifies JSON into addme.dev viewer #pack=1. URLs within 3800 chars and enforces limits", async () => {
    const small = buildTabsKpin([{ url: "https://example.org/", title: "Example" }], { today: "2026-12-12" });
    const viewerUrl = await packTabsViewerUrl(small.json);
    expect(viewerUrl).toMatch(/^https:\/\/addme\.dev\/pin\/open#pack=1\.[A-Za-z0-9_-]+$/);
    expect(viewerUrl.length).toBeLessThanOrEqual(3800);
    const encoded = viewerUrl.split("#pack=1.")[1];
    const b64 = encoded.replace(/-/g, "+").replace(/_/g, "/");
    const restored = inflateRawSync(Buffer.from(b64, "base64")).toString("utf8");
    expect(restored).toBe(JSON.stringify(JSON.parse(small.json)));
    expect(restored).not.toContain("\n");

    const hugeTabs = Array.from({ length: 250 }, (_, i) => ({
      url: `https://example.org/path/${i}/alpha-beta-gamma-delta-${i}`,
      title: `Tab ${i} with unique randomish content ${Math.sin(i)}`,
    }));
    const large = buildTabsKpin(hugeTabs, { today: "2026-12-12" });
    expect(await packTabsViewerUrl(large.json)).toBeNull();

    // Repetitive >256 KiB payload would compress under 3800 chars, so pre-compression cap rejects it.
    const compressibleOverCap = JSON.stringify({
      format: "koona",
      app: "pin",
      kind: "list",
      version: "1.1",
      title: "Large",
      items: [{ type: "link", url: "https://example.org/", description: "a".repeat(260 * 1024) }],
    });
    expect(await packTabsViewerUrl(compressibleOverCap)).toBeNull();
    expect(await packTabsViewerUrl("not-json")).toBeNull();
  });
});
