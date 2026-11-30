import { describe, expect, it, vi } from "vitest";
import type { FeedItem, FeedItemPage, FeedItemQuery } from "../../types";
import { FEED_PAGE_MAX, listFeedRange } from "./feedRange";

const post = (id: number) => ({ id }) as FeedItem;

/** A list of `total` posts that, like Rust, answers at most `FEED_PAGE_MAX` per call. */
function fakeList(total: number) {
  const posts = Array.from({ length: total }, (_, i) => post(total - i));
  return vi.fn(async (query: FeedItemQuery): Promise<FeedItemPage> => {
    const start = query.after ? posts.findIndex((p) => p.id === Number(query.after)) + 1 : 0;
    const page = posts.slice(start, start + Math.min(query.limit, FEED_PAGE_MAX));
    const more = start + page.length < posts.length;
    return { items: page, next: more ? String(page[page.length - 1].id) : null };
  });
}

describe("listFeedRange", () => {
  const query = { unread_only: false };

  it("reads a range past the per-call limit in pages, keeping every row and the cursor", async () => {
    const list = fakeList(1200);
    const page = await listFeedRange(list, query, 550);
    expect(page.items).toHaveLength(550);
    expect(page.items[549].id).toBe(1200 - 549);
    expect(page.next).toBe(String(1200 - 549));
    expect(list.mock.calls.map(([q]) => [q.limit, q.after])).toEqual([
      [500, undefined],
      [50, String(1200 - 499)],
    ]);
  });

  it("asks once for a range within the limit", async () => {
    const list = fakeList(120);
    const page = await listFeedRange(list, query, 50);
    expect(page.items).toHaveLength(50);
    expect(page.next).toBe("71");
    expect(list).toHaveBeenCalledTimes(1);
  });

  it("stops at the end of the posts with no next page", async () => {
    const list = fakeList(620);
    const page = await listFeedRange(list, query, 700);
    expect(page.items).toHaveLength(620);
    expect(page.next).toBeNull();
    expect(list).toHaveBeenCalledTimes(2);
  });
});
