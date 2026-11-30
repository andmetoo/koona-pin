import type { FeedItemPage, FeedItemQuery } from "../../types";

/** The most posts one `list_feed_items` answers (`feeds::cache::list_items`). */
export const FEED_PAGE_MAX = 500;

/**
 * The first `count()` posts of the query, asked a page of at most `FEED_PAGE_MAX` at a time,
 * so a list scrolled past that many keeps all its rows when it is read again.
 *
 * `count` is asked again after every page: a page loaded meanwhile (`loadMore`) is read too
 * instead of being dropped by this answer, and a count of 0 stops a read no longer wanted.
 * The pages are separate queries, so a post whose date changed between two of them can come
 * twice; it is listed once, where it came first (the change that moved it reads the list again).
 */
export async function listFeedRange(
  list: (query: FeedItemQuery) => Promise<FeedItemPage>,
  query: Omit<FeedItemQuery, "limit" | "after">,
  count: () => number,
): Promise<FeedItemPage> {
  const items: FeedItemPage["items"] = [];
  const seen = new Set<number>();
  let next: string | null = null;
  do {
    const page: FeedItemPage = await list({ ...query, limit: Math.min(count() - items.length, FEED_PAGE_MAX), after: next ?? undefined });
    for (const item of page.items) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      items.push(item);
    }
    next = page.next;
  } while (next && items.length < count());
  return { items, next };
}
