import { describe, expect, it } from "vitest";
import { addTags, changes, collectionOptions, collectionTint, merge, shownAddress, suggest } from "./editor-model.js";

const shown = { title: "FTS5", collection_id: 1, tags: ["sqlite", "search"], notes: "a\r\nb" };
const same = { title: "FTS5", collection_id: 1, tags: ["search", "sqlite"], notes: "a\nb" };

describe("the editor's fields", () => {
  it("sends only what the person changed", () => {
    expect(changes(shown, same)).toEqual({});
    expect(changes(shown, { ...same, title: " SQLite FTS5 " })).toEqual({ title: "SQLite FTS5" });
    expect(changes(shown, { ...same, collection_id: null, tags: [], notes: "" })).toEqual({ collection_id: null, tags: [], tags_before: shown.tags, notes: "" });
  });
  it("does not take a title's line breaks for an edit", () => {
    expect(changes({ ...shown, title: "FTS5\n  Extension" }, { ...same, title: "FTS5 Extension" })).toEqual({});
  });
  it("never sends a note it could not show", () => {
    expect(changes({ ...shown, notes: null }, { ...same, notes: "" })).toEqual({});
  });
  it("keeps tags lower case, each once, and ends one at a comma of any script", () => {
    expect(addTags(["sqlite"], "SQLite, Search，数据、 ", "en")).toEqual(["sqlite", "search", "数据"]);
    expect(addTags([], "IŞIK", "tr")).toEqual(["ışık"]);
  });
  it("suggests tags that begin with the text, then those that hold it, without the chosen ones", () => {
    const known = ["metadata", "database", "data-viz", "rust"];
    expect(suggest(known, ["data-viz"], "DATA", "en")).toEqual(["database", "metadata"]);
    expect(suggest(known, [], " ", "en")).toEqual([]);
  });
});

describe("a change made in the app meanwhile", () => {
  const now = { ...shown, title: "From the app", revision: 5 };
  it("leaves the person's edits of other fields to be sent again", () => {
    expect(merge(shown, { tags: ["new"], tags_before: shown.tags }, now)).toEqual({ values: { ...shown, title: "From the app", tags: ["new"] }, lost: [] });
  });
  it("wins over an edit of the same field, and says so", () => {
    const { values, lost } = merge(shown, { title: "Mine", notes: "c" }, now);
    expect([values.title, values.notes, lost]).toEqual(["From the app", "c", ["title"]]);
    expect(merge(shown, { title: "From the app" }, now).lost).toEqual([]);
  });
  it("adds and takes off tags among the ones there now", () => {
    const { values, lost } = merge(shown, { tags: ["sqlite", "new"] }, { ...now, tags: ["sqlite", "search", "from the phone"] });
    expect([values.tags, lost]).toEqual([["sqlite", "from the phone", "new"], []]);
  });
  it("does not take the site's own title over a typed one", () => {
    expect(merge(shown, { title: "Mine" }, { ...now, untouched: true })).toMatchObject({ values: { title: "Mine" }, lost: [] });
    expect(merge(shown, { tags: [] }, { ...now, untouched: true }).values.title).toBe("From the app");
  });
  it("drops a chosen collection that is gone", () => {
    expect(merge(shown, { collection_id: 9 }, shown, [{ id: 1 }])).toMatchObject({ values: { collection_id: 1 }, lost: ["collection_id"] });
    expect(merge(shown, { collection_id: null }, shown, []).lost).toEqual([]);
  });
});

describe("names and colours", () => {
  it("lists a nested collection after its parent, moved in", () => {
    const list = [{ id: 1, name: "Dev", parent_id: null }, { id: 2, name: "Home", parent_id: null }, { id: 3, name: "Rust", parent_id: 1 }, { id: 4, name: "Lost", parent_id: 99 }];
    expect(collectionOptions(list).map((c) => c.label)).toEqual(["Dev", "\u2003Rust", "Home", "Lost"]);
  });
  it("paints a collection as the app does", () => {
    expect(collectionTint({ id: 7, color: "green" })).toBe("#5b8a72");
    expect(collectionTint({ id: 7, color: null })).toMatch(/^#|^hsl|^rgb/);
  });
  it("shows an address without its scheme, and a broken one as it is", () => {
    expect(shownAddress("https://www.example.com/")).toBe("example.com");
    expect(shownAddress("https://example.com/%D0%B0?q=1")).toBe("example.com/а?q=1");
    expect(shownAddress("https://example.com/100%")).toBe("https://example.com/100%");
  });
});
