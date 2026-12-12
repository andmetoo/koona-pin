import { describe, expect, it } from "vitest";
import type { ListPreview } from "../bindings/ListPreview";
import type { ListPreviewItem } from "../bindings/ListPreviewItem";
import { defaultChoices, downloadFailure, downloadShare, fileOf, FOLD_OVER, FOLDED, groupChoice, hostOf, importCounts, importOptions, nothingNew, otherAppName, previewRows, refusalOf, toggleGroup, toggleLink, TOP_FEEDS } from "./lists";

const preview = (over: Partial<ListPreview> = {}): ListPreview => ({
  meta: {
    title: "Rust blogs worth following",
    description: null,
    icon: null,
    author_name: "Koona",
    author_url: null,
    author_bio: null,
    author_links: [],
    authors: [],
    license: "CC0-1.0",
    language: "en",
    updated: "2026-10-18",
    homepage: null,
    origin: null,
    self_url: null,
    id: "rust-blogs",
    generator: null,
    version: "1.0",
  },
  source: "rust-blogs.kpin",
  newer: false,
  links: 3,
  feeds: 2,
  sections: 2,
  sectioned_links: 3,
  new_links: 2,
  already_saved: 1,
  in_trash: 0,
  repeated: 0,
  not_web: 0,
  invalid: 0,
  feeds_followed: 0,
  skipped_details: 0,
  skipped_items: 0,
  new_feeds: [
    { url: "https://blog.rust-lang.org/feed.xml", title: "Rust Blog", site: null, section: "Compiler and language" },
    { url: "https://without.boats/index.xml", title: null, site: null, section: "Async" },
  ],
  existing_collection: null,
  groups: [],
  ...over,
});

describe("the list dialog's choices", () => {
  it("start from the plan's defaults and count what will be added", () => {
    const p = preview();
    const choices = defaultChoices(p);
    expect(choices).toEqual({
      destination: { kind: "list" },
      toInbox: false,
      sectionsAsSubcollections: false,
      feeds: ["https://blog.rust-lang.org/feed.xml", "https://without.boats/index.xml"],
      leaveOut: [],
    });
    expect(importCounts(p, choices)).toEqual({ links: 2, feeds: 2 });
    expect(importCounts(p, { ...choices, leaveOut: ["https://example.com/a"] })).toEqual({ links: 1, feeds: 2 });
    expect(importCounts(p, { ...choices, feeds: [choices.feeds[1]] })).toEqual({ links: 2, feeds: 1 });
    expect(importCounts(p, { ...choices, feeds: [] })).toEqual({ links: 2, feeds: 0 });
  });

  it("become the options of import_list, reusing a collection of the list's name and leaving saved links", () => {
    const p = preview();
    const choices = defaultChoices(p);
    expect(importOptions(p, choices)).toEqual({
      collection: { kind: "new", name: "Rust blogs worth following" },
      to_inbox: false,
      sections_as_tags: true,
      sections_as_subcollections: false,
      existing_links: "leave",
      follow_feeds: ["https://blog.rust-lang.org/feed.xml", "https://without.boats/index.xml"],
      leave_out: [],
    });
    // Unchecked links are sent as they are, to be left out.
    expect(importOptions(p, { ...choices, leaveOut: ["https://example.com/a"] }).leave_out).toEqual(["https://example.com/a"]);
    const reused = preview({ existing_collection: { id: 7, name: "RUST blogs worth following" } });
    expect(importOptions(reused, choices).collection).toEqual({ kind: "existing", id: 7 });
    expect(importOptions(p, { ...choices, destination: { kind: "existing", id: 3 } })).toMatchObject({ collection: { kind: "existing", id: 3 }, sections_as_tags: true });
    expect(importOptions(p, { ...choices, destination: { kind: "none" } })).toMatchObject({ collection: { kind: "none" }, sections_as_tags: true });
    // «No collection, no section tags».
    expect(importOptions(p, { ...choices, destination: { kind: "bare" } })).toMatchObject({ collection: { kind: "none" }, sections_as_tags: false, sections_as_subcollections: false });
    // Sections as subcollections applies only when targeting a collection with sections.
    expect(importOptions(p, { ...choices, sectionsAsSubcollections: true })).toMatchObject({ sections_as_tags: false, sections_as_subcollections: true });
    expect(importOptions(p, { ...choices, destination: { kind: "existing", id: 3 }, sectionsAsSubcollections: true })).toMatchObject({ sections_as_tags: false, sections_as_subcollections: true });
    expect(importOptions(p, { ...choices, destination: { kind: "none" }, sectionsAsSubcollections: true })).toMatchObject({ sections_as_tags: true, sections_as_subcollections: false });
    expect(importOptions(preview({ sections: 0 }), { ...choices, sectionsAsSubcollections: true })).toMatchObject({ sections_as_tags: true, sections_as_subcollections: false });
    // Unchecked feeds are not followed; the list's order is kept.
    expect(importOptions(p, { ...choices, feeds: ["https://without.boats/index.xml", "https://blog.rust-lang.org/feed.xml"] }).follow_feeds).toEqual([
      "https://blog.rust-lang.org/feed.xml",
      "https://without.boats/index.xml",
    ]);
    expect(importOptions(p, { ...choices, feeds: [] }).follow_feeds).toEqual([]);
  });

  it("check and uncheck a group's new links and feeds together, and one link alone", () => {
    const choices = { ...defaultChoices(preview()), feeds: ["https://f.example/1"] };
    const row = { links: ["https://l.example/1", "https://l.example/2"], feeds: ["https://f.example/1"] };
    expect(groupChoice(row, choices)).toBe("on");
    expect(groupChoice({ links: [], feeds: [] }, choices)).toBeUndefined();
    const none = { ...choices, ...toggleGroup(row, choices) };
    expect(none).toMatchObject({ feeds: [], leaveOut: row.links });
    expect(groupChoice(row, none)).toBe("off");
    const one = { ...none, leaveOut: toggleLink("https://l.example/2", none) };
    expect(one.leaveOut).toEqual(["https://l.example/1"]);
    expect(groupChoice(row, one)).toBe("mixed");
    // Some checked: the click checks all.
    expect({ ...one, ...toggleGroup(row, one) }).toMatchObject({ feeds: row.feeds, leaveOut: [] });
  });

  it("know when nothing in the list is new", () => {
    expect(nothingNew(preview())).toBe(false);
    expect(nothingNew(preview({ new_links: 0 }))).toBe(false);
    // Saved links are left as they are, and links in the Trash stay there.
    expect(nothingNew(preview({ new_links: 0, new_feeds: [], already_saved: 3, in_trash: 2 }))).toBe(true);
  });

  it("follow all, none or some feeds of a group, keeping the others' choice", () => {
    const choices = { ...defaultChoices(preview()), feeds: ["b", "x"] };
    const row = { links: [], feeds: ["a", "b"] };
    expect(groupChoice(row, choices)).toBe("mixed");
    expect(toggleGroup(row, choices).feeds).toEqual(["x", "a", "b"]);
    expect(toggleGroup(row, { ...choices, feeds: ["a", "b", "x"] }).feeds).toEqual(["x"]);
    expect(groupChoice(row, { ...choices, feeds: ["x"] })).toBe("off");
  });
});

describe("the preview's rows", () => {
  const item = (url: string, over: Partial<ListPreviewItem> = {}): ListPreviewItem => ({
    kind: "link",
    url,
    title: null,
    note: null,
    site_name: null,
    host: new URL(url).host,
    site: null,
    status: "new",
    bookmark_id: null,
    feed_uid: null,
    ...over,
  });
  const links = (n: number) => Array.from({ length: n }, (_, i) => item(`https://example.com/${i}`));

  it("put a header over each group, the top level's only when there are others", () => {
    const groups = [
      { name: null, description: null, icon: null, tag: null, items: links(2) },
      { name: "Compiler and language", description: "Specs and articles", icon: "🦀", tag: "compiler-and-language", items: links(1) },
      {
        name: "Feeds",
        description: null,
        icon: null,
        tag: null,
        items: [item("https://a.example/feed", { kind: "feed" }), item("https://b.example/feed", { kind: "feed", status: "followed", feed_uid: "f1" })],
      },
    ];
    const rows = previewRows(preview({ groups }), new Set());
    expect(rows.map((r) => r.kind)).toEqual(["group", "item", "item", "group", "item", "group", "item", "item"]);
    expect(rows[3]).toMatchObject({ name: "Compiler and language", description: "Specs and articles", icon: "🦀", tag: "compiler-and-language", count: 1, feedsOnly: false, feeds: [] });
    // «Follow all» covers the new feeds only.
    expect(rows[5]).toMatchObject({ name: "Feeds", feedsOnly: true, feeds: ["https://a.example/feed"] });
    // The top level alone keeps a header for its checkbox while it has new links…
    expect(previewRows(preview({ groups: [groups[0]] }), new Set()).map((r) => r.kind)).toEqual(["group", "item", "item"]);
    expect(previewRows(preview({ groups: [groups[0]] }), new Set())[0]).toMatchObject({ links: ["https://example.com/0", "https://example.com/1"], feeds: [] });
    // …and has none with nothing new.
    const saved = { ...groups[0], items: groups[0].items.map((it) => ({ ...it, status: "saved" as const })) };
    expect(previewRows(preview({ groups: [saved] }), new Set()).map((r) => r.kind)).toEqual(["item", "item"]);
    // A newer MINOR: the notice first.
    expect(previewRows(preview({ groups: [saved], newer: true }), new Set())[0]).toEqual({ kind: "notice" });
  });

  it("give feeds outside any section a «Feeds» group with «Follow all»", () => {
    const feed = (url: string, over: Partial<ListPreviewItem> = {}) => item(url, { kind: "feed", ...over });
    // Feeds only, no sections: the one group still has its header.
    const only = previewRows(preview({ groups: [{ name: null, description: null, icon: null, tag: null, items: [feed("https://a.example/feed"), feed("https://b.example/feed")] }] }), new Set());
    expect(only[0]).toMatchObject({ kind: "group", group: TOP_FEEDS, name: null, feedsOnly: true, feeds: ["https://a.example/feed", "https://b.example/feed"] });
    // Mixed with links at the top level: the links, then the feeds apart.
    const mixed = previewRows(preview({ groups: [{ name: null, description: null, icon: null, tag: null, items: [feed("https://a.example/feed"), ...links(1)] }] }), new Set());
    expect(mixed.map((r) => (r.kind === "group" ? `group ${r.group}` : r.kind))).toEqual(["group 0", "item", `group ${TOP_FEEDS}`, "item"]);
    expect(mixed[0]).toMatchObject({ feedsOnly: false, feeds: [] });
    // Every feed followed, alone: nothing to follow, no header.
    expect(previewRows(preview({ groups: [{ name: null, description: null, icon: null, tag: null, items: [feed("https://a.example/feed", { status: "followed" })] }] }), new Set())[0].kind).toBe("item");
  });

  it("fold a group of more than 8 rows to 5 until it is opened", () => {
    const groups = [
      { name: "Eight", description: null, icon: null, tag: "eight", items: links(FOLD_OVER) },
      { name: "Nine", description: null, icon: null, tag: "nine", items: links(FOLD_OVER + 1) },
    ];
    const folded = previewRows(preview({ groups }), new Set());
    expect(folded.filter((r) => r.kind === "item" && r.group === 0)).toHaveLength(8);
    expect(folded.filter((r) => r.kind === "item" && r.group === 1)).toHaveLength(FOLDED);
    expect(folded.at(-1)).toEqual({ kind: "more", group: 1, count: 4 });
    const opened = previewRows(preview({ groups }), new Set([1]));
    expect(opened.filter((r) => r.kind === "item" && r.group === 1)).toHaveLength(9);
    expect(opened.some((r) => r.kind === "more")).toBe(false);
  });
});

describe("refusals and downloads", () => {
  it("map a list's refusal to a state of the dialog", () => {
    expect(refusalOf({ outcome: "needs_newer_app" })).toEqual({ state: "newer" });
    expect(refusalOf({ outcome: "other_app", app: "note" })).toEqual({ state: "otherApp", app: "note" });
    expect(refusalOf({ outcome: "too_big" })).toEqual({ state: "notList", reason: "too_big" });
    expect(refusalOf({ outcome: "empty" })).toEqual({ state: "notList", reason: "empty" });
    expect(otherAppName("note")).toBe("Koona Note");
    expect(otherAppName("<b>x</b>")).toBe("Koona B x b");
    expect(otherAppName("")).toBe("Koona");
  });

  it("give a failed download its reason", () => {
    expect(downloadFailure({ outcome: "status", status: 404 })).toEqual({ key: "status", status: 404 });
    expect(downloadFailure({ outcome: "timeout" })).toEqual({ key: "timeout" });
    expect(downloadFailure({ outcome: "not_https" })).toEqual({ key: "not_https" });
    expect(downloadFailure({ outcome: "done", text: "{}", url: "https://koona.app/x.kpin" })).toBeNull();
    expect(downloadFailure({ outcome: "cancelled" })).toBeNull();
  });

  it("name where a list comes from", () => {
    expect(hostOf("https://koona.app/pin/lists/rust-blogs.kpin")).toBe("koona.app");
    expect(fileOf("https://koona.app/pin/lists/rust%20blogs.kpin?x=1")).toBe("rust blogs.kpin");
    expect(fileOf("https://koona.app/")).toBe("");
    expect(downloadShare(512, 1024)).toBe(0.5);
    expect(downloadShare(512, null)).toBeNull();
  });
});
