import { describe, expect, it } from "vitest";
import type { Bookmark } from "../types";
import { changesOf } from "./bookmarkChanges";

const opened = { id: 1, title: "FTS5 ", description: null, notes: null, collection_id: null, tags: ["sqlite", "search"] } as unknown as Bookmark;
const draft = { title: "FTS5", description: "", notes: "", collection_id: null, tags: ["search", "sqlite"] };

describe("what an editor's save sends", () => {
  it("is nothing when nothing changed", () => {
    expect(changesOf(opened, draft)).toEqual({});
  });
  it("is only the changed fields, so what another editor wrote meanwhile stays", () => {
    expect(changesOf(opened, { ...draft, title: " New " })).toEqual({ title: "New" });
    expect(changesOf(opened, { ...draft, collection_id: 3, notes: "n" })).toEqual({ collection_id: 3, notes: "n" });
    expect(changesOf({ ...opened, collection_id: 3 }, draft)).toEqual({ collection_id: null });
  });
  it("sends the tags with the ones the editor opened with", () => {
    expect(changesOf(opened, { ...draft, tags: ["sqlite", "new"] })).toEqual({ tags: ["sqlite", "new"], tags_before: ["sqlite", "search"] });
  });
});
