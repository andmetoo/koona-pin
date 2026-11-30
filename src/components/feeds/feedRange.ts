import type { FeedItemPage, FeedItemQuery } from "../../types";

/** The most posts one `list_feed_items` answers (`feeds::cache::list_items`). */
export const FEED_PAGE_MAX = 500;

/**
 * The first `count` posts of the query, asked a page of at most `FEED_PAGE_MAX` at a time,
 * so a list scrolled past that many keeps all its rows when it is read again.
 */
export async function listFeedRange(
  list: (query: FeedItemQuery) => Promise<FeedItemPage>,
  query: Omit<FeedItemQuery, "limit" | "after">,
  count: number,
): Promise<FeedItemPage> {
  const items: FeedItemPage["items"] = [];
  let next: string | null = null;
  do {
    const page: FeedItemPage = await list({ ...query, limit: Math.min(count - items.length, FEED_PAGE_MAX), after: next ?? undefined });
    items.push(...page.items);
    next = page.next;
  } while (next && items.length < count);
  return { items, next };
}
