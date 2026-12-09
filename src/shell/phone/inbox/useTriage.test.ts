// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppState } from "../../../app/appState";
import type { Bookmark, BookmarkChange, Undo } from "../../../types";

const fake = vi.hoisted(() => ({
  getBookmarks: vi.fn(),
  suggestCollection: vi.fn(async () => null),
  updateBookmark: vi.fn(),
  trashBookmark: vi.fn(),
  bulkUpdate: vi.fn(),
  undo: vi.fn(),
  bookmarkChanged: null as ((c: BookmarkChange) => void) | null,
  bookmarksChanged: null as ((c: BookmarkChange[]) => void) | null,
}));

vi.mock("../../../services/api", () => ({
  api: {
    getBookmarks: fake.getBookmarks,
    suggestCollection: fake.suggestCollection,
    updateBookmark: fake.updateBookmark,
    trashBookmark: fake.trashBookmark,
    bulkUpdate: fake.bulkUpdate,
    undo: fake.undo,
    onBookmarkChanged: (cb: (c: BookmarkChange) => void) => {
      fake.bookmarkChanged = cb;
      return () => {
        if (fake.bookmarkChanged === cb) fake.bookmarkChanged = null;
      };
    },
    onBookmarksChanged: (cb: (c: BookmarkChange[]) => void) => {
      fake.bookmarksChanged = cb;
      return () => {
        if (fake.bookmarksChanged === cb) fake.bookmarksChanged = null;
      };
    },
  },
}));

vi.mock("../../../platform/haptics", () => ({
  impactMedium: vi.fn(async () => {}),
}));

import { useTriage, type Triage } from "./useTriage";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const makeBookmark = (id: number, fields: Partial<Bookmark> = {}): Bookmark =>
  ({
    id,
    url: `https://example.com/${id}`,
    title: `Title ${id}`,
    description: null,
    image_url: null,
    favicon_url: null,
    site_name: null,
    domain: "example.com",
    notes: null,
    is_favorite: false,
    collection_id: null,
    created_at: "2026-10-18T10:00:00.000Z",
    updated_at: "2026-10-18T10:00:00.000Z",
    tags: [],
    revision: 1,
    triaged_at: null,
    deleted_at: null,
    source: "app",
    reading_at: null,
    reading_progress: 0,
    read_at: null,
    offline_at: null,
    ...fields,
  }) as Bookmark;

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("useTriage races", () => {
  let root: Root | null = null;
  let result!: Triage;
  const setNotice = vi.fn();
  const say = vi.fn();
  const fakeApp = {
    t: (k: string) => k,
    setNotice,
    say,
    library: { collections: [] },
  } as unknown as AppState;

  function mount() {
    const Probe = () => {
      result = useTriage(fakeApp);
      return null;
    };
    root = createRoot(document.createElement("div"));
    return act(async () => {
      root!.render(createElement(Probe));
    });
  }

  beforeEach(() => {
    fake.getBookmarks.mockReset();
    fake.suggestCollection.mockReset().mockResolvedValue(null);
    fake.updateBookmark.mockReset();
    fake.trashBookmark.mockReset();
    fake.bulkUpdate.mockReset();
    fake.undo.mockReset();
    setNotice.mockReset();
    say.mockReset();
  });

  afterEach(() => {
    act(() => root?.unmount());
    root = null;
  });

  it("ignores stale load() responses when a newer reload() completes first", async () => {
    const first = deferred<{ items: Bookmark[]; next: null }>();
    const second = deferred<{ items: Bookmark[]; next: null }>();
    fake.getBookmarks.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);

    await mount();
    let reloadPromise!: Promise<void>;
    await act(async () => {
      reloadPromise = result.reload();
    });

    await act(async () => {
      second.resolve({ items: [makeBookmark(99)], next: null });
      await reloadPromise;
    });
    expect(result.current?.id).toBe(99);

    await act(async () => {
      first.resolve({ items: [makeBookmark(1)], next: null });
      await first.promise;
    });
    expect(result.current?.id).toBe(99);
  });

  it("makes snackbar undo single-shot per decision and toggles favorite from live queued state", async () => {
    const tick = async (n = 4) => {
      for (let i = 0; i < n; i++) await Promise.resolve();
    };
    fake.getBookmarks.mockResolvedValue({ items: [makeBookmark(1), makeBookmark(2), makeBookmark(3)], next: null });
    await mount();

    const fav1 = deferred<{ bookmark: Bookmark; command: number }>();
    const fav2 = deferred<{ bookmark: Bookmark; command: number }>();
    fake.updateBookmark.mockReturnValueOnce(fav1.promise).mockReturnValueOnce(fav2.promise);

    // Rapid double tap favorite while queued: second update sees updated is_favorite=true -> false.
    await act(async () => {
      result.favorite();
      result.favorite();
    });
    expect(fake.updateBookmark).toHaveBeenCalledTimes(1);
    expect(fake.updateBookmark).toHaveBeenNthCalledWith(1, 1, { is_favorite: true });

    await act(async () => {
      fav1.resolve({ bookmark: makeBookmark(1, { is_favorite: true, revision: 2 }), command: 10 });
      await tick();
    });
    expect(fake.updateBookmark).toHaveBeenCalledTimes(2);
    expect(fake.updateBookmark).toHaveBeenNthCalledWith(2, 1, { is_favorite: false });

    await act(async () => {
      fav2.resolve({ bookmark: makeBookmark(1, { is_favorite: false, revision: 3 }), command: 11 });
      await tick();
    });

    // Now decide twice quickly (cards 1 and 2), then invoke snackbar undo rapidly.
    fake.updateBookmark
      .mockResolvedValueOnce({ bookmark: makeBookmark(1, { triaged_at: "now" }), command: 101 })
      .mockResolvedValueOnce({ bookmark: makeBookmark(2, { triaged_at: "now" }), command: 102 });
    await act(async () => {
      result.decide("keep");
      result.decide("keep");
      await tick();
    });
    const calls = setNotice.mock.calls.map((c) => c[0] as { undo?: () => void });
    expect(calls.length).toBeGreaterThanOrEqual(2);
    const firstNotice = calls.at(-2)!;
    const secondNotice = calls.at(-1)!;
    // Stale snackbar undo for card 1 must not undo card 2's step on top.
    await act(async () => {
      firstNotice.undo?.();
      await tick();
    });
    expect(fake.undo).not.toHaveBeenCalled();

    // Concurrent snackbar `undoOnce` and `triage.undo()` only runs undo(102) once without "Nothing to undo".
    const sayCallsBefore = say.mock.calls.length;
    const concurrentUndo = deferred<Undo>();
    fake.undo.mockReturnValueOnce(concurrentUndo.promise);
    await act(async () => {
      secondNotice.undo?.();
      result.undo();
      await tick();
    });
    expect(fake.undo).toHaveBeenCalledTimes(1);
    expect(fake.undo).toHaveBeenCalledWith(102);
    await act(async () => {
      concurrentUndo.resolve({ outcome: "undone", action: "keep", bookmarks: [makeBookmark(2)] });
      await tick();
    });
    expect(say.mock.calls.slice(sayCallsBefore).map((c) => c[0])).not.toContain("undo.nothing");

    // Failed decision retry is a no-op if the active card changed meanwhile.
    fake.trashBookmark.mockRejectedValueOnce(new Error("network"));
    await act(async () => {
      result.decide("trash");
      await tick();
    });
    const failedNotice = setNotice.mock.calls.at(-1)?.[0] as { retry?: () => void };
    await act(async () => {
      fake.bookmarkChanged?.({ kind: "deleted", id: 2, revision: 5, bookmark: null });
      await tick();
    });
    expect(result.current?.id).toBe(3);
    fake.trashBookmark.mockClear();
    await act(async () => {
      failedNotice.retry?.();
      await tick();
    });
    expect(fake.trashBookmark).not.toHaveBeenCalled();
    expect(result.current?.id).toBe(3);

    // decide() called while undoStep() is still in flight is ignored and cannot pop/corrupt the wrong step.
    fake.updateBookmark.mockResolvedValueOnce({ bookmark: makeBookmark(3, { triaged_at: "now" }), command: 103 });
    await act(async () => {
      result.decide("keep");
      await tick();
    });
    const inFlightUndo = deferred<Undo>();
    fake.undo.mockReturnValueOnce(inFlightUndo.promise);
    await act(async () => {
      void result.undo();
      await tick();
    });
    const prevKeepCalls = fake.bulkUpdate.mock.calls.length;
    await act(async () => {
      result.decide("keep");
      await tick();
    });
    expect(fake.bulkUpdate).toHaveBeenCalledTimes(prevKeepCalls);
    await act(async () => {
      inFlightUndo.resolve({ outcome: "undone", action: "keep", bookmarks: [makeBookmark(3)] });
      await tick();
    });
    expect(result.current?.id).toBe(3);
  });
});
