import { describe, expect, it, vi } from "vitest";
import type { FeedItem, FeedItemPage, FeedItemQuery } from "../../types";
import { FEED_PAGE_MAX, listFeedRange } from "./feedRange";

const post = (id: number) => ({ id }) as FeedItem;

/** A list of `total` posts that, like Rust, answers at most `FEED_PAGE_MAX` per call. */
function fakeList(total: number, onCall?: (call: number) => void) {
  const posts = Array.from({ length: total }, (_, i) => post(total - i));
  let calls = 0;
  const list = vi.fn(async (query: FeedItemQuery): Promise<FeedItemPage> => {
    onCall?.(calls++);
    const start = query.after ? posts.findIndex((p) => p.id === Number(query.after)) + 1 : 0;
    const page = posts.slice(start, start + Math.min(query.limit, FEED_PAGE_MAX));
    const more = start + page.length < posts.length;
    return { items: page, next: more ? String(page[page.length - 1].id) : null };
  });
  return { list, posts };
}

describe("listFeedRange", () => {
  const query = { unread_only: false };

  it("reads a range past the per-call limit in pages, keeping every row and the cursor", async () => {
    const { list } = fakeList(1200);
    const page = await listFeedRange(list, query, () => 550);
    expect(page.items).toHaveLength(550);
    expect(page.items[549].id).toBe(1200 - 549);
    expect(page.next).toBe(String(1200 - 549));
    expect(list.mock.calls.map(([q]) => [q.limit, q.after])).toEqual([
      [500, undefined],
      [50, String(1200 - 499)],
    ]);
  });

  it("asks once for a range within the limit", async () => {
    const { list } = fakeList(120);
    const page = await listFeedRange(list, query, () => 50);
    expect(page.items).toHaveLength(50);
    expect(page.next).toBe("71");
    expect(list).toHaveBeenCalledTimes(1);
  });

  it("stops at the end of the posts with no next page", async () => {
    const { list } = fakeList(620);
    const page = await listFeedRange(list, query, () => 700);
    expect(page.items).toHaveLength(620);
    expect(page.next).toBeNull();
    expect(list).toHaveBeenCalledTimes(2);
  });

  it("also reads a page loaded while it was reading", async () => {
    let count = 500;
    // loadMore lands while the first page is on its way: the range grows to 550.
    const { list } = fakeList(1200, (call) => call === 0 && (count = 550));
    const page = await listFeedRange(list, query, () => count);
    expect(page.items).toHaveLength(550);
    expect(page.next).toBe(String(1200 - 549));
  });

  it("stops once the count drops to 0", async () => {
    let count = 1500;
    const { list } = fakeList(2000, () => (count = 0));
    const page = await listFeedRange(list, query, () => count);
    expect(list).toHaveBeenCalledTimes(1);
    expect(page.items).toHaveLength(500);
  });

  it("stops at a page with no posts even when it names a next one", async () => {
    const list = vi.fn(async (): Promise<FeedItemPage> => ({ items: [], next: "7" }));
    const page = await listFeedRange(list, query, () => 600);
    expect(list).toHaveBeenCalledTimes(1);
    expect(page.items).toHaveLength(0);
  });

  it("goes on after the posts it was given", async () => {
    const { list } = fakeList(1200);
    const first = await listFeedRange(list, query, () => 500);
    const page = await listFeedRange(list, query, () => 550, first);
    expect(page.items).toHaveLength(550);
    expect(list.mock.calls[1][0]).toMatchObject({ limit: 50, after: first.next });
  });

  it("asks nothing once the count is met, so no page size is 0 or less", async () => {
    const { list } = fakeList(1200);
    const first = await listFeedRange(list, query, () => 600);
    list.mockClear();
    expect(await listFeedRange(list, query, () => 550, first)).toEqual(first);
    expect(await listFeedRange(list, query, () => 0)).toEqual({ items: [], next: null });
    expect(list).not.toHaveBeenCalled();
  });

  it("lists a post that came in two pages once", async () => {
    const { list } = fakeList(700);
    const moved = vi.fn(async (q: FeedItemQuery) => {
      const page = await list(q);
      // Post 650 was in the first page, then its date moved it below the cursor.
      return q.after ? { ...page, items: [post(650), ...page.items] } : page;
    });
    const page = await listFeedRange(moved, query, () => 600);
    expect(page.items.filter((p) => p.id === 650)).toHaveLength(1);
    expect(new Set(page.items.map((p) => p.id)).size).toBe(page.items.length);
  });
});
