import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Feed, FeedItem, FeedItemPage } from "../../types";
import { api } from "../../services/api";
import { listFeedItems, listFeeds, onFeedsChanged, onFeedsRefresh } from "../../services/feeds";
import { listFeedRange } from "./feedRange";

/**
 * The subscriptions and their counts, live (NP-132): `feeds-changed` after every fetch,
 * read mark, save or subscription change; `feeds-refresh` while a check runs. Null until
 * the first answer; a build without feeds answers an empty list.
 */
export function useFeeds() {
  const [feeds, setFeeds] = useState<Feed[] | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  useEffect(() => {
    let alive = true;
    listFeeds().then(
      (list) => alive && setFeeds((now) => now ?? list),
      () => alive && setFeeds((now) => now ?? []),
    );
    const stopChanged = onFeedsChanged(({ feeds }) => setFeeds(feeds));
    const stopRefresh = onFeedsRefresh((progress) => setRefreshing(progress.running));
    return () => {
      alive = false;
      stopChanged();
      stopRefresh();
    };
  }, []);
  return { feeds, refreshing };
}

const PAGE = 50;

type List = { key: string; items: FeedItem[]; next: string | null; loaded: boolean };
/** How long typing settles before the search asks. */
const SEARCH_MS = 250;
/** How long a failed reload waits before it is tried once more. */
export const RETRY_MS = 2000;

/**
 * The posts of one feed or of all (NP-132), newest first, a page at a time. Every change of
 * the feeds (`changed`) reads the loaded range again, a page of at most 500 at a time
 * (`listFeedRange`), so read marks and saves show at once and a long list keeps its rows.
 * `unreadOnly`: only the posts not read yet (the Unread | All switch). `keep`: posts opened from
 * the list, listed by the query among the unread once read (2.17.0); a reload asks with the ones
 * kept then, so a post no longer kept goes at the next change.
 */
export function useFeedItems(feedUid: string | null, typed: string, changed: unknown, unreadOnly = false, keep: readonly number[] = [], since?: string) {
  // The search waits for typing to settle: a query per keystroke would reload the list each time.
  const [search, setSearch] = useState(typed);
  useEffect(() => {
    if (!typed) return setSearch("");
    const timer = window.setTimeout(() => setSearch(typed), SEARCH_MS);
    return () => window.clearTimeout(timer);
  }, [typed]);
  const key = `${feedUid ?? ""}\n${search}\n${unreadOnly}\n${since ?? ""}`;
  const [state, setState] = useState<List>({ key, items: [], next: null, loaded: false });
  // The list as last set, at once: a reload and a page arriving together decide on it, not on a
  // render that may not have happened yet.
  const shown = useRef(state);
  const show = (list: List) => {
    shown.current = list;
    setState(list);
  };
  // The view on screen: set when a render commits, not by one React may throw away.
  const keyNow = useRef(key);
  useLayoutEffect(() => {
    keyNow.current = key;
  }, [key]);
  /** How many posts the list holds: what a reload reads again. Grows only with a page shown. */
  const loaded = useRef(PAGE);
  // The posts kept are not part of the key: opening one must not reload the list.
  const kept = useRef(keep);
  kept.current = keep;
  const query = () => ({
    feed_uid: feedUid ?? undefined,
    unread_only: unreadOnly,
    keep: unreadOnly && kept.current.length ? [...kept.current] : undefined,
    search: search.trim() || undefined,
    since,
  });
  const loadingMore = useRef<{ key: string; after: unknown; promise: Promise<boolean> } | null>(null);
  // Reload when a bookmark linked to a displayed post (including Undo after trashing) or sharing its URL changes.
  const [bookmarks, setBookmarks] = useState(0);
  const knownBookmarkIds = useRef(new Set<number>());
  const shownUrls = useRef(new Set<string>());
  useEffect(() => {
    const bump = () => setBookmarks((n) => n + 1);
    const matchesChange = (c: { id: number; bookmark?: { url?: string } | null }) =>
      knownBookmarkIds.current.has(c.id) || (!!c.bookmark?.url && shownUrls.current.has(c.bookmark.url));
    const offs = [
      api.onBookmarkChanged((change) => matchesChange(change) && bump()),
      api.onBookmarksChanged((changes) => changes.some(matchesChange) && bump()),
    ];
    return () => offs.forEach((off) => off());
  }, []);
  const visitSeq = useRef(0);

  useEffect(() => {
    visitSeq.current += 1;
    loaded.current = PAGE;
    loadingMore.current = null;
    knownBookmarkIds.current.clear();
  }, [key]);
  useEffect(() => {
    let alive = true;
    const asked = query();
    // The count is read after each page, and once more before the answer is shown: a page
    // `loadMore` added meanwhile is read too, and a reload superseded by the next change stops
    // at the page it is on.
    let wanted = 0;
    const count = () => (wanted = alive ? loaded.current : 0);
    const read = (from?: FeedItemPage): Promise<void> =>
      listFeedRange(listFeedItems, asked, count, from).then((page) => {
        if (!alive) return;
        if (page.next && loaded.current > wanted) return read(page);
        show({ key, items: page.items, next: page.next, loaded: true });
      });
    // A reload that fails keeps the rows shown (the list is empty only when it had none yet)
    // and is tried once more a moment later, so read marks and saves do not wait for the next change.
    let retry = 0;
    const attempt = (again: boolean) =>
      read().catch(() => {
        if (!alive) return;
        if (shown.current.key !== key) show({ key, items: [], next: null, loaded: true });
        if (again) retry = window.setTimeout(() => attempt(false), RETRY_MS);
      });
    attempt(true);
    return () => {
      alive = false;
      window.clearTimeout(retry);
    };
  }, [key, changed, bookmarks]);
  const current = state.key === key ? state : { key, items: [], next: null, loaded: false };
  useEffect(() => {
    const urls = new Set<string>();
    for (const item of state.items) {
      if (item.bookmark_id !== null) knownBookmarkIds.current.add(item.bookmark_id);
      if (item.url) urls.add(item.url);
    }
    shownUrls.current = urls;
  }, [state.items]);
  /** The next page; true once it brought posts, false when there were none or it failed. */
  const loadMore = useCallback((): Promise<boolean> => {
    if (!current.next) return Promise.resolve(false);
    const after = current.next;
    const visit = visitSeq.current;
    if (loadingMore.current?.key === key && loadingMore.current.after === after) return loadingMore.current.promise;
    let entry!: { key: string; after: unknown; promise: Promise<boolean> };
    const promise = listFeedItems({ ...query(), limit: PAGE, after })
      .then((page) => {
        // A reload that answered meanwhile moved the end of the list: this page is not its next.
        // A page not shown brought nothing: the caller waiting on it (moving on) stops waiting.
        const prev = shown.current;
        if (visit !== visitSeq.current || key !== keyNow.current || prev.key !== key || prev.next !== after) return false;
        loaded.current = Math.max(loaded.current, prev.items.length + page.items.length);
        show({ key, items: [...prev.items, ...page.items], next: page.next, loaded: true });
        return page.items.length > 0;
      })
      .catch(() => false)
      .finally(() => {
        if (loadingMore.current === entry) loadingMore.current = null;
      });
    entry = { key, after, promise };
    loadingMore.current = entry;
    return promise;
  }, [current.next, key]);
  return { items: current.items, hasMore: !!current.next, loaded: current.loaded, loadMore };
}

