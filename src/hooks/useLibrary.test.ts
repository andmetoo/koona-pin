// @vitest-environment jsdom
import { createElement } from "react";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Bookmark, BookmarkChange, Collection, FilterState } from "../types";

// The list's event handling against a fake backend: the events are delivered by hand.
const handlers: { one?: (c: BookmarkChange) => void; many?: (c: BookmarkChange[]) => void; invalidate?: () => void } = {};
const fake = vi.hoisted(() => ({
  getBookmarks: vi.fn(),
  getBookmarkIds: vi.fn(),
  getCollections: vi.fn(async (): Promise<Collection[]> => []),
  getTags: vi.fn(async () => []),
  getDomains: vi.fn(async () => []),
  getCounts: vi.fn(async () => ({})),
  createStarterLibrary: vi.fn(async () => ({ collections: [], links: [] })),
  setSortLanguage: vi.fn(async () => true),
  moveCollection: vi.fn(async () => ({})),
  reorderCollections: vi.fn(async () => {}),
  onBookmarkChanged: vi.fn(),
  onBookmarksChanged: vi.fn(),
  onLibraryInvalidated: vi.fn((_fn: () => void) => () => {}),
  onDuplicatesChanged: vi.fn(() => () => {}),
  onResumed: vi.fn(() => () => {}),
}));
vi.mock("../services/api", () => ({ api: fake }));
vi.mock("../i18n", () => ({ default: { language: "en", t: (key: string) => key, on: () => {}, off: () => {} } }));

import { useLibrary } from "./useLibrary";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const row: Bookmark = {
  id: 1,
  url: "https://example.com/",
  title: "Example words",
  description: null,
  image_url: null,
  favicon_url: null,
  site_name: null,
  notes: null,
  domain: "example.com",
  is_favorite: false,
  reading_at: null,
  reading_progress: 0,
  read_at: null,
  offline_at: null,
  collection_id: null,
  created_at: "2026-10-01T00:00:00Z",
  updated_at: "2026-10-01T00:00:00Z",
  revision: 1,
  tags: [],
  triaged_at: "2026-10-01T00:00:00Z",
  deleted_at: null,
  source: "app",
};
const filters: FilterState = {
  search: "words",
  collectionId: null,
  onlyCollection: false,
  tag: null,
  domain: null,
  onlyFavorites: false,
  onlyInbox: false,
  onlyTrash: false,
  onlyReading: false,
  read: null,
  onlyOffline: false,
  onlyFeed: false,
};

let root: Root;
let state: ReturnType<typeof useLibrary>;
function Probe() {
  state = useLibrary(filters, "newest", { current: null });
  return null;
}

beforeEach(() => {
  vi.useFakeTimers();
  fake.onBookmarkChanged.mockImplementation((fn: (c: BookmarkChange) => void) => ((handlers.one = fn), () => {}));
  fake.onBookmarksChanged.mockImplementation((fn: (c: BookmarkChange[]) => void) => ((handlers.many = fn), () => {}));
  fake.onLibraryInvalidated.mockImplementation((fn: () => void) => ((handlers.invalidate = fn), () => {}));
  fake.getBookmarks.mockImplementation(async (_f: FilterState, cursor: { id?: number; limit?: number }) =>
    cursor.limit === 1 ? { items: [], total: 0, next: null } : { items: [row], total: 1, next: null },
  );
});
afterEach(() => {
  act(() => root.unmount());
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("useLibrary events", () => {
  it("a batch answered after a newer deletion does not bring the row back", async () => {
    root = createRoot(document.createElement("div"));
    await act(async () => root.render(createElement(Probe)));
    await act(() => vi.advanceTimersByTimeAsync(200));
    expect(state.bookmarks.map((b) => b.id)).toEqual([1]);
    expect(state.total).toBe(1);

    // A bulk edit: under a search the database is asked which rows still match…
    let answer!: (ids: number[]) => void;
    fake.getBookmarkIds.mockImplementation(() => new Promise<number[]>((resolve) => (answer = resolve)));
    await act(async () => {
      void handlers.many!([{ kind: "updated", id: 1, revision: 2, bookmark: { ...row, revision: 2, title: "Example words, edited" } }]);
    });
    // …and before it answers the bookmark is deleted.
    await act(async () => handlers.one!({ kind: "deleted", id: 1, revision: 3, bookmark: null }));
    expect(state.bookmarks).toEqual([]);
    expect(state.total).toBe(0);

    // The answer was read before the deletion: the row matched then.
    await act(async () => answer([1]));
    await act(() => vi.advanceTimersByTimeAsync(500));
    expect(state.bookmarks).toEqual([]);
    expect(state.total).toBe(0);
  });

  it("reads the first list and a section at once, and waits only for typing", async () => {
    let current = filters;
    function Switching() {
      state = useLibrary(current, "newest", { current: null });
      return null;
    }
    // First pages only: no cursor to continue from, not the total alone.
    const reads = () => fake.getBookmarks.mock.calls.filter(([, cursor]) => !cursor.limit && !cursor.after).map(([f]) => f as FilterState);
    root = createRoot(document.createElement("div"));
    await act(async () => root.render(createElement(Switching)));
    expect(reads()).toHaveLength(1);

    current = { ...filters, onlyInbox: true };
    await act(async () => root.render(createElement(Switching)));
    expect(reads()).toHaveLength(2);
    expect(reads()[1].onlyInbox).toBe(true);

    current = { ...current, search: "word" };
    await act(async () => root.render(createElement(Switching)));
    current = { ...current, search: "wor" };
    await act(async () => root.render(createElement(Switching)));
    expect(reads()).toHaveLength(2);
    await act(() => vi.advanceTimersByTimeAsync(200));
    // The pause read the last word once.
    expect(reads()).toHaveLength(3);
    expect(reads()[2].search).toBe("wor");
  });

  it("does not run loadMore against a stale cursor while refresh is in flight", async () => {
    fake.getBookmarks.mockResolvedValueOnce({ items: [row], total: 4, next: "cursor-1" });
    root = createRoot(document.createElement("div"));
    await act(async () => root.render(createElement(Probe)));
    expect(state.hasMore).toBe(true);

    let settleRefresh!: (page: { items: Bookmark[]; total: number; next: string | null }) => void;
    fake.getBookmarks.mockImplementationOnce(
      () => new Promise((resolve) => (settleRefresh = resolve)),
    );

    let pendingRefresh!: Promise<void>;
    await act(async () => {
      pendingRefresh = state.refresh();
    });
    const callsDuringRefresh = fake.getBookmarks.mock.calls.length;

    await act(async () => {
      await state.loadMore();
    });
    expect(fake.getBookmarks).toHaveBeenCalledTimes(callsDuringRefresh);

    const freshRow = { ...row, id: 2, title: "Refreshed row" };
    fake.getBookmarks.mockResolvedValueOnce({ items: [{ ...row, id: 3 }], total: 4, next: null });
    await act(async () => {
      settleRefresh({ items: [freshRow], total: 4, next: "cursor-2" });
      await pendingRefresh;
    });

    await act(async () => {
      await state.loadMore();
    });
    const lastCall = fake.getBookmarks.mock.calls.at(-1);
    expect(lastCall?.[1]).toEqual({ after: "cursor-2", sort: "newest" });
    expect(state.bookmarks.map((b) => b.id)).toEqual([2, 3]);
  });

  it("drops in-flight pre-invalidation refresh/loadMore revisions before setSortLanguage settles", async () => {
    fake.getBookmarks.mockResolvedValueOnce({ items: [{ ...row, id: 1, revision: 1 }], total: 2, next: "c-1" });
    root = createRoot(document.createElement("div"));
    await act(async () => root.render(createElement(Probe)));

    let resolvePreLoadMore!: (p: { items: Bookmark[]; total: number; next: string | null }) => void;
    fake.getBookmarks.mockImplementationOnce(() => new Promise((r) => (resolvePreLoadMore = r)));
    let loadPromise!: Promise<void>;
    await act(async () => {
      loadPromise = state.loadMore();
    });

    let resolvePreRefresh!: (p: { items: Bookmark[]; total: number; next: string | null }) => void;
    fake.getBookmarks.mockImplementationOnce(() => new Promise((r) => (resolvePreRefresh = r)));
    let preRefresh!: Promise<void>;
    await act(async () => {
      preRefresh = state.refresh();
    });

    let resolveSort!: (v: boolean) => void;
    fake.setSortLanguage.mockImplementationOnce(() => new Promise<boolean>((r) => (resolveSort = r)));
    await act(async () => {
      handlers.invalidate!();
    });

    // Pre-restore responses with high revisions resolve before setSortLanguage settles: must be ignored.
    await act(async () => {
      resolvePreLoadMore({ items: [{ ...row, id: 99, revision: 80 }], total: 2, next: null });
      resolvePreRefresh({ items: [{ ...row, id: 1, revision: 50 }], total: 1, next: null });
      await Promise.all([loadPromise, preRefresh]);
    });

    // Post-restore refresh returns bookmark id 1 with lower revision 2, then revision 3 event arrives.
    fake.getBookmarks.mockResolvedValue({ items: [{ ...row, id: 1, revision: 2, title: "Restored" }], total: 1, next: null });
    await act(async () => {
      resolveSort(true);
      await vi.advanceTimersByTimeAsync(0);
      await Promise.resolve();
    });
    expect(state.bookmarks.map((b) => ({ id: b.id, title: b.title }))).toEqual([{ id: 1, title: "Restored" }]);

    await act(async () => {
      handlers.one!({
        kind: "updated",
        id: 1,
        revision: 3,
        bookmark: { ...row, id: 1, revision: 3, title: "Post-restore edit" },
      });
    });
    expect(state.bookmarks[0].title).toBe("Post-restore edit");
  });

  it("scopes errors to matching filters, supports debounce:false, and reconciles double collection failures", async () => {
    let cur = { ...filters, search: "alpha" };
    let debounceOpt = false;
    function Custom() {
      state = useLibrary(cur, "newest", { current: null }, { debounce: debounceOpt });
      return null;
    }

    fake.getBookmarks.mockRejectedValueOnce(new Error("alpha failed"));
    root = createRoot(document.createElement("div"));
    await act(async () => root.render(createElement(Custom)));
    expect(state.error).toBe("errors.code.internal");

    // Switching search immediately clears/scopes away the stale error even before fetch settles, and debounce:false fetches immediately.
    let settleBeta!: (p: { items: Bookmark[]; total: number; next: string | null }) => void;
    fake.getBookmarks.mockImplementationOnce(() => new Promise((r) => (settleBeta = r)));
    cur = { ...filters, search: "beta" };
    await act(async () => root.render(createElement(Custom)));
    expect(state.error).toBe("");
    expect(fake.getBookmarks.mock.calls.at(-1)?.[0]).toMatchObject({ search: "beta" });

    await act(async () => {
      settleBeta({ items: [row], total: 1, next: null });
    });
    expect(state.error).toBe("");

    // Overlapping failed collection moves must trigger refreshCatalog() to clear intermediate optimistic snapshot.
    const c1: Collection = { id: 1, name: "A", parent_id: null, position: 0, color: null, icon: null, count: 0, created_at: "2026-10-01T00:00:00Z" };
    const c2: Collection = { id: 2, name: "B", parent_id: null, position: 1, color: null, icon: null, count: 0, created_at: "2026-10-01T00:00:00Z" };
    fake.getCollections.mockResolvedValueOnce([c1, c2]);
    await act(async () => {
      await state.refreshCatalog();
    });

    let rejectFirst!: (err: Error) => void;
    let rejectSecond!: (err: Error) => void;
    fake.moveCollection
      .mockImplementationOnce(() => new Promise((_, rej) => (rejectFirst = rej)))
      .mockImplementationOnce(() => new Promise((_, rej) => (rejectSecond = rej)));
    fake.getCollections.mockResolvedValue([c1, c2]);

    const p1 = act(async () => {
      await expect(state.moveCollection({ id: 2, parent: 1, before: null })).rejects.toThrow("first failed");
    });
    const p2 = act(async () => {
      await expect(state.moveCollection({ id: 1, parent: null, before: null })).rejects.toThrow("second failed");
    });

    await act(async () => {
      rejectFirst(new Error("first failed"));
    });
    await p1;
    await act(async () => {
      rejectSecond(new Error("second failed"));
    });
    await p2;
    expect(state.collections.map((c) => c.id)).toEqual([1, 2]);
  });
});
