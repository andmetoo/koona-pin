import type { FeedItemPage, FeedItemQuery } from "../../types";

/** The most posts one `list_feed_items` answers (`feeds::cache::list_items`). */
export const FEED_PAGE_MAX = 500;

/**
 * The first `count()` posts of the query, asked a page of at most `FEED_PAGE_MAX` at a time,
 * so a list scrolled past that many keeps all its rows when it is read again. `from`: the
 * posts read so far, to go on after them.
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
  from?: FeedItemPage,
): Promise<FeedItemPage> {
  const items: FeedItemPage["items"] = [...(from?.items ?? [])];
  const seen = new Set(items.map((item) => item.id));
  let next: string | null = from?.next ?? null;
  // Without `from` the first page is asked for; after it, only while a next one is named. A
  // count already met asks nothing, so a page size is never 0 or less.
  for (let first = !from; (first || next) && items.length < count(); first = false) {
    const page: FeedItemPage = await list({ ...query, limit: Math.min(count() - items.length, FEED_PAGE_MAX), after: next ?? undefined });
    for (const item of page.items) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      items.push(item);
    }
    next = page.next;
    // A page with no posts moved no cursor: asking again would ask the same.
    if (!page.items.length) break;
  }
  return { items, next };
}
