import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { capabilities } from "../platform/capabilities";
import i18n from "../i18n";
import { api } from "../services/api";
import { describeError } from "../services/errors";
import {
  byTime,
  isAfter,
  isNews,
  ListOrder,
  listTime,
  matchesFilters,
  mergeBookmark,
  orderOf,
  sameFilters,
  sortByName,
} from "../services/library";
import { dayStarts, groupSizes, untilMidnight } from "../services/dateGroups";
import { savePreference } from "../services/preferences";
import { starterLinks } from "../services/starter";
import { applyMove, CollectionMove, inTreeOrder, scopeIds } from "../services/collectionTree";
import {
  Bookmark,
  BookmarkChange,
  BookmarkSort,
  Collection,
  DomainCount,
  FilterState,
  LibraryCounts,
  PageCursor,
  Tag,
} from "../types";

/** Changes within this time share one read of the catalog. */
const CATALOG_MS = 150;
/** Typing in search reads the list once it pauses this long; anything else reads at once. */
const SEARCH_MS = 150;
/** Up to this many changed bookmarks in collections not known yet are asked about one by one (2.19.0). */
const DOUBTFUL_ONE_BY_ONE = 8;

/**
 * «Title A–Z» and «Site A–Z» compare in the interface's language (NP-114):
 * the database writes its sort keys anew when the language is another than
 * theirs. Every call goes through here, the last one wins.
 */
let sortLanguageWork: Promise<boolean> | null = null;
function tellSortLanguage() {
  const work = api
    .setSortLanguage(i18n.language)
    .catch(() => false)
    .finally(() => {
      if (sortLanguageWork === work) sortLanguageWork = null;
    });
  sortLanguageWork = work;
  return work;
}

const FEED_LIMIT_FOLLOW_UPS = 5;

/** The list is read in pages of 100 (NP-011) in `sort`; the next one loads on scroll. */
export function useLibrary(
  filters: FilterState,
  sort: BookmarkSort,
  scrollRef: React.RefObject<HTMLDivElement | null>,
  { catalog = true, enabled = true, debounce = true }: { catalog?: boolean; enabled?: boolean; debounce?: boolean } = {},
) {
  const [bookmarks, setBookmarks] = useState<Bookmark[]>([]);
  /**
   * The filters the list was read for. Another section's list stays until the new one comes, so a
   * screen that has just opened on a section tells by this (`sameFilters`, services/library.ts) that the rows are
   * not its own yet.
   */
  const [shownFor, setShownFor] = useState<FilterState | null>(null);
  const [total, setTotal] = useState(0);
  /** The day boundaries of the list's date groups and the matches since each. */
  const [starts, setStarts] = useState(dayStarts);
  const [sinceCounts, setSinceCounts] = useState<number[] | null>(null);
  const startsRef = useRef(starts);
  const [next, setNext] = useState<PageCursor | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  /** A next page failed: no more automatic attempts until a refresh. */
  const [moreFailed, setMoreFailed] = useState(false);
  const [collections, setCollections] = useState<Collection[]>([]);
  const collectionsRef = useRef(collections);
  collectionsRef.current = collections;
  /** A changed bookmark belongs to a collection's list when it is anywhere inside it (2.19.0). */
  const scopeOf = (f: FilterState) => (f.collectionId === null ? undefined : scopeIds(collectionsRef.current, f.collectionId, f.onlyCollection));
  /**
   * A bookmark in a collection the catalog does not know yet (synced in a moment ago) may sit
   * inside the one shown: the database decides, as it does for search words.
   */
  const unsure = (b: Bookmark, f: FilterState) =>
    f.collectionId !== null && !f.onlyCollection && b.collection_id !== null && !collectionsRef.current.some((c) => c.id === b.collection_id);
  const [tags, setTags] = useState<Tag[]>([]);
  const [domains, setDomains] = useState<DomainCount[]>([]);
  const [counts, setCounts] = useState<LibraryCounts>({
    total: 0,
    favorites: 0,
    inbox: 0,
    inbox_newest: null,
    inbox_imported: 0,
  feed: 0,
    trash: 0,
    duplicates: 0,
    links: 0,
    reading: 0,
    reading_unread: 0,
    offline: 0,
  });
  const [loading, setLoading] = useState(true);
  const [catalogLoaded, setCatalogLoaded] = useState(false);
  /** This open made the starter set: the library is new (NP-117). */
  const [firstRun, setFirstRun] = useState(false);
  const [error, setError] = useState("");
  const [errorFor, setErrorFor] = useState<FilterState | null>(null);
  const [pending, setPending] = useState<Record<number, Bookmark>>({});
  const filtersRef = useRef(filters);
  filtersRef.current = filters;
  const sortRef = useRef(sort);
  sortRef.current = sort;
  /** The order the current list is read in: the trash and Reading keep their own. */
  const order = (): ListOrder => {
    const { onlyTrash, onlyReading } = filtersRef.current;
    return { sort: orderOf(sortRef.current, onlyTrash || onlyReading), language: i18n.language, reading: onlyReading };
  };
  /** Date groups only in the orders by time (NP-114), and not in Reading. */
  const grouped = () => byTime(order().sort) && !filtersRef.current.onlyReading;
  /** Grows with every first-page request; a page of an older list is dropped. */
  const seq = useRef(0);
  const eventVersion = useRef(0);
  const revisions = useRef(new Map<number, number>());
  const alive = useRef(true);
  const pendingRef = useRef(pending);
  pendingRef.current = pending;
  const nextRef = useRef(next);
  nextRef.current = next;
  const bookmarksRef = useRef(bookmarks);
  bookmarksRef.current = bookmarks;
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;
  /**
   * The newest version of changed bookmarks whose page has not been read
   * yet. A page requested before the change carries the old row; this one
   * replaces it.
   */
  const unread = useRef(new Map<number, Bookmark>());
  const loadMoreId = useRef(0);
  const activeLoadId = useRef(0);
  const moreFailedRef = useRef(false);
  const catalogSeq = useRef(0);
  const totalSeq = useRef(0);
  const totalTimer = useRef(0);
  const followUpTimer = useRef(0);
  const followUpTries = useRef(0);
  const invalidatingRef = useRef(false);
  const invalidatePendingRef = useRef(false);
  /** What the last list was read for: the search apart from the rest. */
  const lastList = useRef<{ search: string; others: string } | null>(null);
  const remember = (rows: Bookmark[]) =>
    rows.forEach((b) =>
      revisions.current.set(
        b.id,
        Math.max(revisions.current.get(b.id) ?? 0, b.revision ?? 0),
      ),
    );
  /** Rows older than a change already applied are not shown again. */
  const current = (b: Bookmark) =>
    (revisions.current.get(b.id) ?? 0) <= (b.revision ?? 0);
  const refreshCatalog = useCallback(async () => {
    const id = ++catalogSeq.current;
    try {
      const [c, t, d, n] = await Promise.all([
        api.getCollections(),
        api.getTags(),
        api.getDomains(),
        api.getCounts(),
      ]);
      if (alive.current && id === catalogSeq.current) {
        setCollections(inTreeOrder(c));
        setTags(sortByName(t, i18n.language, true));
        setDomains(d);
        setCounts(n);
        setCatalogLoaded(true);
      }
    } catch (err) {
      if (alive.current) {
        setError(describeError(err));
        setErrorFor(null);
      }
    }
  }, []);
  const catalogTimer = useRef(0);
  /**
   * The catalog after a change. Every read counts the whole library, so the
   * changes of a burst (triage keys, metadata arriving) share one: at most
   * one read per `CATALOG_MS`, the last change included.
   */
  const catalogSoon = useCallback(() => {
    if (!catalog || catalogTimer.current) return;
    catalogTimer.current = window.setTimeout(() => {
      catalogTimer.current = 0;
      void refreshCatalog();
    }, CATALOG_MS);
  }, [catalog, refreshCatalog]);
  const refreshingRef = useRef(0);
  const refresh = useCallback(async () => {
    window.clearTimeout(followUpTimer.current);
    followUpTimer.current = 0;
    activeLoadId.current = 0;
    setLoadingMore(false);
    if (!enabledRef.current) {
      seq.current++;
      refreshingRef.current = 0;
      setError("");
      setErrorFor(null);
      setLoading(false);
      return;
    }
    const id = ++seq.current;
    refreshingRef.current = id;
    const version = eventVersion.current;
    const asked = filtersRef.current;
    setError("");
    setErrorFor(null);
    setLoading(true);
    try {
      if (!byTime(order().sort) && sortLanguageWork) await sortLanguageWork;
      if (!alive.current || id !== seq.current) return;
      const since = dayStarts();
      const page = await api.getBookmarks(filtersRef.current, {
        since: grouped() ? since : undefined,
        sort: sortRef.current,
      });
      if (alive.current && id === seq.current) {
        if (version !== eventVersion.current) {
          const exhausted = followUpTries.current >= FEED_LIMIT_FOLLOW_UPS;
          const mustPaint = shownForRef.current === null || !sameFilters(shownForRef.current, asked) || exhausted;
          if (mustPaint) {
            remember(page.items);
            unread.current.clear();
            setBookmarks(page.items.filter((b) => !pendingRef.current[b.id]));
            setShownFor(asked);
            setTotal(page.total ?? 0);
            startsRef.current = since;
            setStarts(since);
            setSinceCounts(page.since_counts ?? null);
            nextRef.current = page.next;
            setNext(page.next);
            moreFailedRef.current = false;
            setMoreFailed(false);
            setError("");
            setErrorFor(null);
            setLoading(false);
          } else if (shownForRef.current !== null && sameFilters(shownForRef.current, asked)) {
            setLoading(false);
          }
          if (!exhausted && !followUpTimer.current) {
            followUpTries.current++;
            followUpTimer.current = window.setTimeout(() => {
              followUpTimer.current = 0;
              void refresh();
            }, 80);
          } else if (exhausted && !followUpTimer.current) {
            followUpTries.current = 0;
            followUpTimer.current = window.setTimeout(() => {
              followUpTimer.current = 0;
              void refresh();
            }, 300);
          } else {
            followUpTries.current = 0;
            setLoading(false);
          }
          return;
        }
        remember(page.items);
        followUpTries.current = 0;
        unread.current.clear();
        setBookmarks(page.items.filter((b) => !pendingRef.current[b.id]));
        setShownFor(asked);
        setTotal(page.total ?? 0);
        startsRef.current = since;
        setStarts(since);
        setSinceCounts(page.since_counts ?? null);
        nextRef.current = page.next;
        setNext(page.next);
        moreFailedRef.current = false;
        setMoreFailed(false);
        setError("");
        setErrorFor(null);
        setLoading(false);
      }
    } catch (err) {
      if (alive.current && id === seq.current) {
        followUpTries.current = 0;
        setError(describeError(err));
        setErrorFor(asked);
        setLoading(false);
      }
    } finally {
      if (refreshingRef.current === id) refreshingRef.current = 0;
    }
  }, []);
  const shownForRef = useRef(shownFor);
  shownForRef.current = shownFor;
  const loadMore = useCallback(async () => {
    const after = nextRef.current;
    if (!enabledRef.current || !after || activeLoadId.current !== 0 || moreFailedRef.current || refreshingRef.current === seq.current) return;
    const id = seq.current;
    const asked = filtersRef.current;
    const myLoad = ++loadMoreId.current;
    activeLoadId.current = myLoad;
    setLoadingMore(true);
    try {
      const page = await api.getBookmarks(filtersRef.current, { after, sort: sortRef.current });
      if (alive.current && id === seq.current && refreshingRef.current !== seq.current && nextRef.current === after) {
        remember(page.items);
        // A row older than a change applied meanwhile: the newer version if
        // it still belongs here, nothing if it was deleted or left the list.
        const rows = page.items.flatMap((b) => {
          const newer = unread.current.get(b.id);
          unread.current.delete(b.id);
          return current(b) ? [b] : newer ? [newer] : [];
        });
        setBookmarks((prev) => {
          const known = new Set(prev.map((b) => b.id));
          return [
            ...prev,
            ...rows.filter((b) => !known.has(b.id) && !pendingRef.current[b.id]),
          ];
        });
        nextRef.current = page.next;
        setNext(page.next);
      }
    } catch (err) {
      if (alive.current && id === seq.current) {
        // The sentinel stays visible; retrying at once would loop. «Retry»
        // in the error banner starts over with a refresh.
        moreFailedRef.current = true;
        setMoreFailed(true);
        setError(describeError(err));
        setErrorFor(asked);
      }
    } finally {
      if (activeLoadId.current === myLoad) {
        activeLoadId.current = 0;
        if (alive.current) setLoadingMore(false);
      }
    }
  }, []);
  /** After a change only the total is asked again: the rows are merged locally. */
  const refreshTotal = useCallback(() => {
    window.clearTimeout(totalTimer.current);
    totalTimer.current = 0;
    if (!enabledRef.current) return;
    totalTimer.current = window.setTimeout(async () => {
      totalTimer.current = 0;
      if (!enabledRef.current) return;
      const id = ++totalSeq.current;
      const list = seq.current;
      try {
        const since = grouped() ? startsRef.current : undefined;
        const page = await api.getBookmarks(filtersRef.current, { limit: 1, since, sort: sortRef.current });
        if (alive.current && enabledRef.current && id === totalSeq.current && list === seq.current) {
          setTotal(page.total ?? 0);
          setSinceCounts(page.since_counts ?? null);
        }
      } catch {
        /* The next refresh brings the total. */
      }
    }, 250);
  }, []);
  useEffect(() => {
    alive.current = true;
    if (catalog) {
      // A new library gets its first collections and the starter links in the
      // interface's language; the app makes them once, any later call gets
      // nothing (NP-085, NP-117). The first open also offers an import.
      const starters = ["starter.development", "starter.design", "starter.reading"] as const;
      void api
        .createStarterLibrary(
          starters.map((key) => i18n.t(key)),
          starterLinks(i18n.t, capabilities.purchase === "appstore"),
        )
        .then((made) => {
          if (made.links.length > 0 && alive.current) {
            savePreference("importBanner", "show");
            setFirstRun(true);
          }
        })
        .catch(() => {})
        .then(tellSortLanguage)
        .then(() => refreshCatalog());
    }
    return () => {
      alive.current = false;
      seq.current++;
      catalogSeq.current++;
      invalidatingRef.current = false;
      invalidatePendingRef.current = false;
      window.clearTimeout(totalTimer.current);
      window.clearTimeout(catalogTimer.current);
      window.clearTimeout(followUpTimer.current);
      catalogTimer.current = 0;
      followUpTimer.current = 0;
    };
  }, [catalog, refreshCatalog]);
  // Another language sorts names its own way (NP-089), and titles and sites
  // too: the database writes its keys anew, then the list is read again (NP-114).
  useEffect(() => {
    const resort = () => {
      if (catalog) setTags((t) => sortByName(t, i18n.language, true));
      const work = catalog ? tellSortLanguage() : (sortLanguageWork ?? Promise.resolve(false));
      void work.then(() => {
        if (!alive.current) return;
        // Collections come in the tree's order with siblings by the new keys (2.19.0).
        if (catalog) void refreshCatalog();
        if (enabledRef.current && !byTime(order().sort)) void refresh();
      });
    };
    i18n.on("languageChanged", resort);
    return () => i18n.off("languageChanged", resort);
  }, [catalog, refresh, refreshCatalog]);
  useEffect(() => {
    window.clearTimeout(followUpTimer.current);
    followUpTimer.current = 0;
    followUpTries.current = 0;
    setPending({});
    pendingRef.current = {};
    // The cursor belongs to the old list: no next page until the new one arrives.
    setNext(null);
    nextRef.current = null;
    activeLoadId.current = 0;
    refreshingRef.current = 0;
    setLoadingMore(false);
    seq.current++;
    if (!enabled) {
      window.clearTimeout(totalTimer.current);
      totalTimer.current = 0;
      totalSeq.current++;
      setBookmarks([]);
      setShownFor(null);
      setTotal(0);
      setSinceCounts(null);
      setMoreFailed(false);
      setError("");
      setErrorFor(null);
      setLoading(false);
      lastList.current = null;
      return;
    }
    // Only typing waits, so a word reads once; a section, a filter, the order
    // and the first open read at once.
    const { search } = filters;
    const others = JSON.stringify([
      filters.collectionId,
      filters.onlyCollection,
      filters.tag,
      filters.domain,
      filters.onlyFavorites,
      filters.onlyInbox,
      filters.onlyTrash,
      filters.onlyReading,
      filters.read,
      filters.onlyOffline,
      filters.onlyFeed,
      sort,
    ]);
    const before = lastList.current;
    lastList.current = { search, others };
    const typed = debounce && !!before && before.search !== search && before.others === others;
    if (!typed) {
      void refresh();
      return;
    }
    setError("");
    setErrorFor(null);
    const timeout = window.setTimeout(() => {
      void refresh();
    }, SEARCH_MS);
    return () => window.clearTimeout(timeout);
  }, [
    enabled,
    debounce,
    filters.search,
    filters.collectionId,
    filters.onlyCollection,
    filters.tag,
    filters.domain,
    filters.onlyFavorites,
    filters.onlyInbox,
    filters.onlyTrash,
    filters.onlyReading,
    filters.read,
    filters.onlyOffline,
    filters.onlyFeed,
    sort,
    refresh,
  ]);
  useEffect(() => {
    /**
     * `null`: whether the change moved the total is unknown, ask again. The
     * date-group counts move with the total when the bookmark's time is known.
     */
    const adjustTotal = (delta: number | null, createdAt?: string) => {
      if (delta === null || (delta !== 0 && createdAt === undefined)) return refreshTotal();
      if (delta === 0) return;
      setTotal((value) => Math.max(0, value + delta));
      setSinceCounts((counts) =>
        counts?.map((count, i) => (createdAt! >= startsRef.current[i] ? Math.max(0, count + delta) : count)) ?? null,
      );
    };
    /** One change into the list; `catalog` false when the caller refreshes the catalog once for many. */
    const apply = (change: BookmarkChange, matches: boolean, catalog = true) => {
      const b = change.bookmark;
      const known =
        bookmarksRef.current.find((row) => row.id === change.id) ??
        pendingRef.current[change.id];
      const shown = !!known;
      const unreadRow = unread.current.get(change.id);
      const unreadBefore = unreadRow !== undefined;
      // Where the list places it: when leaving the view (e.g. restored from Trash), use the row's prior position.
      const placedAt = !b || !matches ? (known ?? unreadRow ?? b) : (b ?? known ?? unreadRow);
      const createdAt = placedAt && listTime(placedAt);
      const listOrder = order();
      const beyond = !!b && isAfter(b, nextRef.current, listOrder);
      if (!b || !matches) {
        unread.current.delete(change.id);
        setBookmarks((prev) => prev.filter((row) => row.id !== change.id));
        if (change.id in pendingRef.current) {
          const next = { ...pendingRef.current };
          delete next[change.id];
          pendingRef.current = next;
          setPending(next);
        }
        // Counted before if it was shown or known on an unread page. Within
        // the read pages, a row that matched would have been shown.
        const counted = shown || unreadBefore;
        const certain = counted || nextRef.current === null || (!!b && !beyond);
        adjustTotal(counted ? -1 : certain ? 0 : null, createdAt);
      } else if (beyond) {
        // Its place is on a page not read yet; scrolling brings it there.
        unread.current.set(b.id, b);
        setBookmarks((prev) => prev.filter((row) => row.id !== b.id));
        if (b.id in pendingRef.current) {
          const next = { ...pendingRef.current };
          delete next[b.id];
          pendingRef.current = next;
          setPending(next);
        }
        adjustTotal(shown || unreadBefore ? 0 : change.kind === "created" ? 1 : null, createdAt);
      } else {
        unread.current.delete(b.id);
        // Newest first a new bookmark lands on top, out of sight while the list
        // is scrolled: it waits behind «N new». In the other orders it takes
        // its place among the rows.
        if (
          pendingRef.current[b.id] ||
          (listOrder.sort === "newest" && change.kind === "created" && (scrollRef.current?.scrollTop ?? 0) > 20)
        ) {
          const next = { ...pendingRef.current, [b.id]: b };
          pendingRef.current = next;
          setPending(next);
        } else {
          setBookmarks((prev) => mergeBookmark(prev, b, listOrder));
        }
        // Within the read pages: not shown (nor previously tracked as unread) means it did not match before.
        adjustTotal(shown || unreadBefore ? 0 : 1, createdAt);
      }
      if (catalog) catalogSoon();
    };
    const off = api.onBookmarkChanged((change) => {
      if (!enabledRef.current) {
        if (catalog) catalogSoon();
        return;
      }
      const shown = bookmarksRef.current.find((row) => row.id === change.id) ?? pendingRef.current[change.id];
      if (!isNews(change, revisions.current.get(change.id), shown)) return;
      revisions.current.set(change.id, change.revision);
      eventVersion.current++;
      const b = change.bookmark;
      const filters = filtersRef.current;
      const matches = !!b && matchesFilters(b, filters, scopeOf(filters));
      if (!b || (!matches && !unsure(b, filters))) return apply(change, false);
      if (matches && !filters.search.trim()) return apply(change, true);
      // Search words are matched by the database, the only copy of the rules.
      const list = seq.current;
      api.getBookmarks(filters, { id: b.id, limit: 1 }).then(
        (page) => {
          const latest = revisions.current.get(b.id) === change.revision;
          if (alive.current && enabledRef.current && list === seq.current && latest)
            apply(change, page.items.length > 0);
        },
        () => {
          if (alive.current && enabledRef.current && list === seq.current) void refresh();
        },
      );
    });
    /**
     * A bulk action or an undo of many (NP-029): each change goes through the
     * same `apply` as a single one, so the loaded pages and the scroll
     * position stay; under a search the database says once which of them
     * match, and the catalog is read once for all.
     */
    const offBatch = api.onBookmarksChanged(async (changes) => {
      if (!enabledRef.current) {
        if (catalog) catalogSoon();
        return;
      }
      const fresh = changes.filter((c) => (revisions.current.get(c.id) ?? 0) < c.revision);
      if (!fresh.length) return;
      for (const c of fresh) revisions.current.set(c.id, c.revision);
      eventVersion.current++;
      const filters = filtersRef.current;
      const list = seq.current;
      let found: Set<number> | null = null;
      // Under a search the database answers for the whole list; otherwise only for those in a
      // collection the catalog does not know yet: a few one by one, as a single change asks, many
      // in one answer for the list.
      const doubtful = filters.search.trim() ? [] : fresh.flatMap((c) => (c.bookmark && unsure(c.bookmark, filters) ? [c.bookmark.id] : []));
      if (doubtful.length) {
        try {
          found =
            doubtful.length > DOUBTFUL_ONE_BY_ONE
              ? new Set(await api.getBookmarkIds(filters))
              : new Set((await Promise.all(doubtful.map((id) => api.getBookmarks(filters, { id, limit: 1 })))).flatMap((page) => page.items.map((b) => b.id)));
        } catch {
          if (alive.current && enabledRef.current && list === seq.current) void refresh();
          return;
        }
        if (!alive.current || !enabledRef.current || list !== seq.current) return;
      }
      if (filters.search.trim()) {
        try {
          found = new Set(await api.getBookmarkIds(filters));
        } catch {
          if (alive.current && enabledRef.current && list === seq.current) void refresh();
          return;
        }
        if (!alive.current || !enabledRef.current || list !== seq.current) return;
      }
      // While the database answered, a newer event may have come for some of them
      // (a deletion, another edit) and been applied: this older change must not undo it.
      const latest = fresh.filter((c) => revisions.current.get(c.id) === c.revision);
      const listOrder = order();
      const shownMap = new Map(bookmarksRef.current.map((row) => [row.id, row]));
      const nextPending = { ...pendingRef.current };
      let pendingDirty = false;
      const removeIds = new Set<number>();
      const mergeRows: Bookmark[] = [];
      let totalDelta = 0;
      const bucketDeltas = startsRef.current.map(() => 0);
      let unknownTotal = false;
      const scrollTop = scrollRef.current?.scrollTop ?? 0;
      const addDelta = (delta: number, createdAt?: string) => {
        if (delta === 0) return;
        if (createdAt === undefined) {
          unknownTotal = true;
          return;
        }
        totalDelta += delta;
        for (let i = 0; i < startsRef.current.length; i++) {
          if (createdAt >= startsRef.current[i]) bucketDeltas[i] += delta;
        }
      };

      for (const c of latest) {
        const b = c.bookmark;
        const shown = !b
          ? false
          : unsure(b, filters)
            ? !!found?.has(b.id)
            : matchesFilters(b, filters, scopeOf(filters)) && (!filters.search.trim() || !!found?.has(b.id));
        const known = shownMap.get(c.id) ?? pendingRef.current[c.id];
        const wasShown = !!known;
        const unreadRow = unread.current.get(c.id);
        const unreadBefore = unreadRow !== undefined;
        const placedAt = !b || !shown ? (known ?? unreadRow ?? b) : (b ?? known ?? unreadRow);
        const createdAt = placedAt && listTime(placedAt);
        const beyond = !!b && isAfter(b, nextRef.current, listOrder);

        if (!b || !shown) {
          unread.current.delete(c.id);
          removeIds.add(c.id);
          if (c.id in nextPending) {
            delete nextPending[c.id];
            pendingDirty = true;
          }
          const certain = wasShown || unreadBefore || nextRef.current === null || (!!b && !beyond);
          addDelta(wasShown || unreadBefore ? -1 : 0, createdAt);
          if (!wasShown && !unreadBefore && !certain) unknownTotal = true;
        } else if (beyond) {
          unread.current.set(b.id, b);
          removeIds.add(b.id);
          if (b.id in nextPending) {
            delete nextPending[b.id];
            pendingDirty = true;
          }
          if (!unreadBefore && !wasShown) {
            if (c.kind === "created") addDelta(1, createdAt);
            else unknownTotal = true;
          }
        } else {
          unread.current.delete(b.id);
          if (
            nextPending[b.id] ||
            (listOrder.sort === "newest" && c.kind === "created" && scrollTop > 20)
          ) {
            nextPending[b.id] = b;
            pendingDirty = true;
          } else {
            mergeRows.push(b);
          }
          addDelta(wasShown || unreadBefore ? 0 : 1, createdAt);
        }
      }
      if (removeIds.size || mergeRows.length) {
        setBookmarks((prev) => {
          const hasRemoved = removeIds.size > 0 && prev.some((row) => removeIds.has(row.id));
          let listNext = hasRemoved ? prev.filter((row) => !removeIds.has(row.id)) : prev;
          for (const b of mergeRows) listNext = mergeBookmark(listNext, b, listOrder);
          return listNext;
        });
      }
      if (pendingDirty) {
        pendingRef.current = nextPending;
        setPending(nextPending);
      }
      if (unknownTotal) refreshTotal();
      else if (totalDelta !== 0 || bucketDeltas.some((d) => d !== 0)) {
        setTotal((value) => Math.max(0, value + totalDelta));
        setSinceCounts((counts) => counts?.map((count, i) => Math.max(0, count + bucketDeltas[i])) ?? null);
      }
      catalogSoon();
    });
    const runInvalidate = () => {
      if (invalidatingRef.current) {
        invalidatePendingRef.current = true;
        return;
      }
      invalidatingRef.current = true;
      // The library may have been replaced (a restore from a copy, NP-034):
      // its bookmarks keep their ids with older revisions, and new ones take
      // ids this list has already seen. What it remembers about them is void;
      // the list is read anew. New bookmarks held back stay so: `replaced`.
      // The copy's sort keys may be in another language (NP-114).
      window.clearTimeout(followUpTimer.current);
      followUpTimer.current = 0;
      followUpTries.current = 0;
      seq.current++;
      refreshingRef.current = 0;
      activeLoadId.current = 0;
      nextRef.current = null;
      setNext(null);
      moreFailedRef.current = false;
      setMoreFailed(false);
      setLoadingMore(false);
      revisions.current.clear();
      unread.current.clear();
      eventVersion.current++;
      const work = catalog ? tellSortLanguage() : (sortLanguageWork ?? Promise.resolve(false));
      void work
        .then(() => {
          if (!alive.current) return;
          if (catalog) void refreshCatalog();
          if (enabledRef.current) void refresh();
        })
        .finally(() => {
          invalidatingRef.current = false;
          if (alive.current && invalidatePendingRef.current) {
            invalidatePendingRef.current = false;
            runInvalidate();
          }
        });
    };
    const offInvalidate = api.onLibraryInvalidated(runInvalidate);
    // «Не дубликаты»: only the count of groups changes.
    const offDuplicates = catalog ? api.onDuplicatesChanged(catalogSoon) : () => {};
    // Back on a phone's screen (NP-151): shares, sync and feeds may have changed it meanwhile.
    const offResumed = api.onResumed(() => {
      if (catalog) void refreshCatalog();
      if (enabledRef.current) void refresh();
    });
    return () => {
      off();
      offBatch();
      offInvalidate();
      offDuplicates();
      offResumed();
    };
  }, [catalog, refresh, refreshCatalog, catalogSoon, refreshTotal, scrollRef]);
  // At midnight «today» becomes «yesterday»: read the list again.
  useEffect(() => {
    if (!enabled) return;
    const timer = window.setTimeout(() => enabledRef.current && void refresh(), untilMidnight() + 1000);
    return () => window.clearTimeout(timer);
  }, [enabled, starts, refresh]);
  /**
   * A change to the collections (2.19.0: a move, a new name, an icon), shown
   * at once and written behind; then the catalog is read again for the
   * places the database gave. A failure puts the old list back and is thrown
   * to the caller.
   */
  const changeCollections = useCallback(async (shown: (list: Collection[]) => Collection[], write: () => Promise<unknown>) => {
    const id = ++catalogSeq.current;
    const before = collectionsRef.current;
    setCollections(inTreeOrder(shown(before)));
    try {
      await write();
    } catch (err) {
      if (alive.current && id === catalogSeq.current) {
        setCollections(before);
        void refreshCatalog();
      }
      throw err;
    }
    await refreshCatalog();
  }, [refreshCatalog]);
  /** A drag, `Alt` + arrows or «Move to» in the sidebar (NP-114, 2.19.0). */
  const moveCollection = useCallback(
    (move: CollectionMove) => changeCollections((list) => applyMove(list, move), () => api.moveCollection(move.id, move.parent, move.before)),
    [changeCollections],
  );
  const renameCollection = useCallback(
    (id: number, name: string) =>
      changeCollections((list) => list.map((c) => (c.id === id ? { ...c, name: name.trim() } : c)), () => api.renameCollection(id, name)),
    [changeCollections],
  );
  /** «Icon and colour» (2.19.0): each pick is written as it is made. */
  const styleCollection = useCallback(
    (id: number, color: string | null, icon: string | null) =>
      changeCollections((list) => list.map((c) => (c.id === id ? { ...c, color, icon } : c)), () => api.setCollectionStyle(id, color, icon)),
    [changeCollections],
  );
  /** The library was replaced by a copy: new bookmarks held back belong to the old one. */
  const replaced = useCallback(() => {
    pendingRef.current = {};
    setPending({});
  }, []);
  const reveal = useCallback(() => {
    const incoming = Object.values(pendingRef.current);
    scrollRef.current?.scrollTo({ top: 0 });
    const listOrder = order();
    setBookmarks((prev) => incoming.reduce((list, b) => mergeBookmark(list, b, listOrder), prev));
    pendingRef.current = {};
    setPending({});
  }, [scrollRef]);
  const dateGroups = useMemo(() => ({ starts, sizes: sinceCounts ? groupSizes(total, sinceCounts) : null }), [starts, sinceCounts, total]);
  const pendingCount = useMemo(() => Object.keys(pending).length, [pending]);
  const hasMore = next !== null && !moreFailed;
  const visibleError = error && (!errorFor || sameFilters(errorFor, filters)) ? error : "";
  return useMemo(
    () => ({
      bookmarks,
      shownFor,
      /** Every bookmark that matches, loaded or not. */
      total,
      /** Date groups of the list: boundaries and sizes over all pages, when known. */
      dateGroups,
      hasMore,
      loadingMore,
      loadMore,
      collections,
      moveCollection,
      renameCollection,
      styleCollection,
      tags,
      domains,
      counts,
      loading,
      catalogLoaded,
      firstRun,
      error: visibleError,
      pendingCount,
      refresh,
      refreshCatalog,
      reveal,
      replaced,
    }),
    [
      bookmarks,
      shownFor,
      total,
      dateGroups,
      hasMore,
      loadingMore,
      loadMore,
      collections,
      moveCollection,
      renameCollection,
      styleCollection,
      tags,
      domains,
      counts,
      loading,
      catalogLoaded,
      firstRun,
      visibleError,
      pendingCount,
      refresh,
      refreshCatalog,
      reveal,
      replaced,
    ],
  );
}
