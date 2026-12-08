// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FeedItem, FeedItemPage, FeedItemQuery } from "../../types";

// The list against a fake backend that, like Rust, answers at most 500 posts per call.
const fake = vi.hoisted(() => ({
  listFeedItems: vi.fn(),
  listFeeds: vi.fn(async () => []),
  onFeedsChanged: vi.fn(() => () => {}),
  onFeedsRefresh: vi.fn(() => () => {}),
}));
vi.mock("../../services/feeds", () => fake);
vi.mock("../../services/api", () => ({ api: { onBookmarkChanged: () => () => {}, onBookmarksChanged: () => () => {} } }));

import { RETRY_MS, useFeedItems } from "./useFeeds";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const TOTAL = 1200;
const posts = Array.from({ length: TOTAL }, (_, i) => ({ id: TOTAL - i, bookmark_id: null }) as FeedItem);
const answer = (query: FeedItemQuery): FeedItemPage => {
  const start = query.after ? posts.findIndex((p) => p.id === Number(query.after)) + 1 : 0;
  const page = posts.slice(start, start + Math.min(query.limit || 50, 500));
  return { items: page, next: start + page.length < posts.length ? String(page[page.length - 1].id) : null };
};

type Hook = ReturnType<typeof useFeedItems>;
let hook: Hook;
let root: Root;
let container: HTMLDivElement;
const Probe = ({ changed, feedUid = null }: { changed: number; feedUid?: string | null }) => {
  hook = useFeedItems(feedUid, "", changed);
  return null;
};
const flush = () => act(async () => {});
async function render(changed: number, feedUid: string | null = null) {
  await act(async () => root.render(createElement(Probe, { changed, feedUid })));
  await flush();
}
async function scrollTo(rows: number) {
  for (let pages = 0; hook.items.length < rows; pages++) {
    if (pages > rows / 50) throw new Error(`stuck at ${hook.items.length} rows`);
    await act(async () => void (await hook.loadMore()));
  }
}

beforeEach(() => {
  fake.listFeedItems.mockReset();
  fake.listFeedItems.mockImplementation(async (q: FeedItemQuery) => answer(q));
  container = document.createElement("div");
  root = createRoot(container);
});
afterEach(async () => {
  await act(() => root.unmount());
  vi.useRealTimers();
});

describe("useFeedItems past 500 posts", () => {
  it("keeps every row scrolled to when the feeds change", async () => {
    await render(0);
    await scrollTo(550);
    await render(1);
    expect(hook.items).toHaveLength(550);
    expect(hook.items[549].id).toBe(TOTAL - 549);
    expect(hook.hasMore).toBe(true);
  });

  it("keeps the rows shown when a reload fails", async () => {
    await render(0);
    await scrollTo(100);
    fake.listFeedItems.mockRejectedValue(new Error("busy"));
    await render(1);
    expect(hook.items).toHaveLength(100);
  });

  it("keeps a page loaded while a reload is on its way", async () => {
    await render(0);
    await scrollTo(500);
    let release!: () => void;
    // The reload's first page waits; the page loaded meanwhile answers at once.
    fake.listFeedItems.mockImplementationOnce((q: FeedItemQuery) => new Promise((done) => (release = () => done(answer(q)))));
    await render(1);
    await act(async () => void (await hook.loadMore()));
    expect(hook.items).toHaveLength(550);
    await act(async () => release());
    await flush();
    expect(hook.items).toHaveLength(550);
    expect(new Set(hook.items.map((p) => p.id)).size).toBe(550);
  });

  it("tries a failed reload once more a moment later", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await render(0);
    await scrollTo(100);
    fake.listFeedItems.mockRejectedValueOnce(new Error("busy")).mockRejectedValueOnce(new Error("busy"));
    await render(1);
    const calls = fake.listFeedItems.mock.calls.length;
    await act(async () => void vi.advanceTimersByTime(RETRY_MS));
    await flush();
    expect(fake.listFeedItems.mock.calls.length).toBe(calls + 1);
    // Once more only: a second failure waits for the next change.
    await act(async () => void vi.advanceTimersByTime(RETRY_MS * 3));
    await flush();
    expect(fake.listFeedItems.mock.calls.length).toBe(calls + 1);
    expect(hook.items).toHaveLength(100);
  });

  it("says a page it did not show brought nothing", async () => {
    await render(0);
    await scrollTo(100);
    let release!: () => void;
    fake.listFeedItems.mockImplementationOnce((q: FeedItemQuery) => new Promise((done) => (release = () => done(answer(q)))));
    let pending!: Promise<boolean>;
    await act(async () => void (pending = hook.loadMore()));
    // A post goes (read, in Unread): the reload's list ends at another post than the page asked after.
    const [gone] = posts.splice(10, 1);
    try {
      await render(1);
      let added = true;
      await act(async () => {
        release();
        added = await pending;
      });
      expect(added).toBe(false);
      expect(hook.items).toHaveLength(100);
    } finally {
      posts.splice(10, 0, gone);
    }
  });

  it("does not return a stale in-flight loadMore promise after switching feed key away and back (A -> B -> A)", async () => {
    await render(0, null);
    await scrollTo(100);
    let release1!: () => void;
    fake.listFeedItems.mockImplementationOnce((q: FeedItemQuery) => new Promise((done) => (release1 = () => done(answer(q)))));
    let first!: Promise<boolean>;
    await act(async () => void (first = hook.loadMore()));

    // Switch to another feed ("other") and back to null before the first loadMore settles.
    await render(0, "other");
    await render(0, null);
    let second!: Promise<boolean>;
    await act(async () => void (second = hook.loadMore()));
    expect(second).not.toBe(first);

    await act(async () => release1());
    await flush();
    expect(await first).toBe(false);
    expect(await second).toBe(true);
  });
});
