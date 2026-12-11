import { describe, expect, it } from "vitest";
import { filtersFromPlace, parseBookmarksPlace, sectionFromFilters, type SavedBookmarksPlace } from "./bookmarksPlace";
import { initialFilters } from "./sections";

describe("bookmarksPlace", () => {
  it("round-trips every Bookmarks section kind and strips transient filters", () => {
    const cases: SavedBookmarksPlace[] = [
      { kind: "all" },
      { kind: "inbox" },
      { kind: "favorites" },
      { kind: "reading" },
      { kind: "offline" },
      { kind: "trash" },
      { kind: "collection", id: 7 },
      { kind: "collection", id: 42, only: true },
    ];
    for (const place of cases) {
      const filters = { ...filtersFromPlace(place), search: "typography", tag: "design", domain: "vitsoe.com", read: true };
      const stripped = sectionFromFilters(filters);
      expect(stripped).toEqual(place);
      expect(parseBookmarksPlace(JSON.stringify(stripped))).toEqual(place);
      const restored = filtersFromPlace(stripped!);
      expect(restored.search).toBe("");
      expect(restored.tag).toBeNull();
      expect(restored.domain).toBeNull();
      expect(restored.read).toBeNull();
    }
  });

  it("normalizes legacy reading payloads without keeping desktop-hidden read subfilters", () => {
    const parsed = parseBookmarksPlace(JSON.stringify({ kind: "reading", read: true }));
    expect(parsed).toEqual({ kind: "reading" });
    expect(filtersFromPlace(parsed!).read).toBeNull();
  });

  it("ignores Feeds view filters", () => {
    expect(sectionFromFilters({ ...initialFilters, onlyFeed: true })).toBeNull();
  });

  it("rejects malformed or invalid payloads", () => {
    for (const bad of [
      null,
      "",
      "{broken",
      "null",
      "[]",
      "{}",
      JSON.stringify({ kind: "settings" }),
      JSON.stringify({ kind: "collection" }),
      JSON.stringify({ kind: "collection", id: 0 }),
      JSON.stringify({ kind: "collection", id: -3 }),
      JSON.stringify({ kind: "collection", id: 1.5 }),
      JSON.stringify({ kind: "collection", id: "5" }),
      JSON.stringify({ kind: "collection", id: 5, only: "yes" }),
    ]) {
      expect(parseBookmarksPlace(bad)).toBeNull();
    }
  });
});
