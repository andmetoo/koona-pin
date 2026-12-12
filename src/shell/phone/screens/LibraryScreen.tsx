import { type CSSProperties, type MutableRefObject, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { BookCheck, BookOpen, CornerDownRight, Heart, LayoutGrid, List, Plus, RefreshCw, Search, Share2, TriangleAlert } from "lucide-react";
import { selection } from "../../../platform/haptics";
import { buildTree } from "../../../services/collectionTree";
import { collectionTint } from "../../../services/collections";
import { groupOf } from "../../../services/dateGroups";
import { byTime, listTime, sameFilters } from "../../../services/library";
import type { Bookmark, Collection } from "../../../types";
import { BookmarkCard, BookmarkRow } from "../library/BookmarkTiles";
import { chipRows } from "../library/chipRows";
import { Empty } from "../library/Empty";
import { ShelfList } from "../library/ShelfList";
import { scaledSizes, shelfEntries } from "../library/shelfEntries";
import { usePullToRefresh } from "../library/usePullToRefresh";
import { useTextScale } from "../library/useTextScale";
import "../library/library.css";
import { usePhone } from "../PhoneContext";
import { Button, CircleButton } from "../ui/buttons";
import type { ShareListScope } from "../sheets/ShareListSheet";
import { Chip, Segmented } from "../ui/controls";
import { CollectionGlyph } from "../ui/CollectionGlyph";
import { PhIcon } from "../ui/icons";
import { Screen, Header } from "../ui/Screen";
import { useChipInView, useFilterSwipe } from "../ui/useFilterSwipe";

/** Grid cards: at least this wide (two columns on a phone and in the Fold's list pane, more where wider), 12 apart. */
const CARD_MIN = 160;
const CARD_GAP = 12;
/** L2's card as the desktop's: the picture edge to edge at 16 × 10; meta and title below it (scaledSizes). */
const PICTURE_RATIO = 10 / 16;
/** A pull refreshes the previews of this many rows at the top that have no picture yet. */
const PREVIEW_ROWS = 30;

/** The sections' labels: the desktop's date groups. */
const LABELS = {
  today: "groups.today",
  yesterday: "groups.yesterday",
  week: "groups.week",
  earlier: "groups.earlier",
} as const;

type ChipValue = "all" | "favorites" | number;
/** Reading's two pages (owner, 20 October 2026): what is still to read, and what was finished. */
type Page = "unread" | "read";

/**
 * L1/L2 Library (NP-072b): All bookmarks, and the Reading tab with `section="reading"`. The header
 * with the count and the account cluster; the search field, which opens Search; the list/grid
 * switch (the desktop's view preference: its compact grid shows as the list here); filter chips —
 * All, Favorites, the collections — narrowing the tab's section; the bookmarks on shelves by day
 * (the desktop's date groups). A collection with children opens a second row of chips under the
 * first (N8): "All" of it and its children, a level at a time. Reading has no chips: its two pages, To read and Read, on a switch.
 * A swipe on the list moves to the neighbouring chip or page (SW1, SW3–SW4). Virtualized and paged
 * as on the desktop; pull to refresh at the top.
 */
/** No rows yet: one array, so the list's memo keeps it. */
const NO_ROWS: Bookmark[] = [];

export function LibraryScreen({ section, hidden }: { section: "all" | "reading"; hidden: boolean }) {
  const { app, stack, sheets, selected } = usePhone();
  const { t, i18n, library, filters, counts, sort, view, setView, navigate } = app;
  const reading = section === "reading";
  const title = reading ? t("phone.nav.reading") : t("phone.library.title");
  const [scroller, setScroller] = useState<HTMLElement | null>(null);
  const width = useWidth(scroller, hidden);
  const probe = useRef<HTMLSpanElement>(null);
  const scale = useTextScale(probe, !hidden);
  const sizes = scaledSizes(scale);

  // The app's list keeps its scroll here (a new link while scrolled waits behind "N new"; another
  // section starts at the top), while this screen is the one on top.
  const scrollRef = app.scrollRef as MutableRefObject<HTMLElement | null>;
  useEffect(() => {
    if (!scroller || hidden) return;
    scrollRef.current = scroller;
    return () => {
      if (scrollRef.current === scroller) scrollRef.current = null;
    };
  }, [scroller, hidden, scrollRef]);

  // All bookmarks with a chip's narrowing on top: All, Favorites or a collection.
  const chip: ChipValue = filters.onlyFavorites ? "favorites" : (filters.collectionId ?? "all");
  const choose = (value: ChipValue) => {
    if (value === chip) return;
    void selection();
    navigate({ onlyFavorites: value === "favorites", collectionId: typeof value === "number" ? value : null });
  };
  // The tree of collections; row 1 holds the top level, row 2 the level under the chosen one (2.19.0).
  const tree = useMemo(() => buildTree(library.collections), [library.collections]);
  const { branch, parent: sub } = chipRows(tree, typeof chip === "number" ? chip : null);
  const chipValues = useMemo<ChipValue[]>(() => ["all", "favorites", ...tree.map((n) => n.item.id)], [tree]);
  const page: Page = filters.read ? "read" : "unread";
  const unread = counts.reading_unread;
  const done = Math.max(0, counts.reading - unread);
  const turn = (value: Page) => {
    if (value === page) return;
    void selection();
    navigate({ onlyReading: true, read: value === "read" });
  };
  // A swipe moves along row 1: from a collection deeper down, from its top-level branch.
  const chipIndex = chipValues.indexOf(branch ?? chip);
  // The list once loaded: a new one lets the swiped-to filter in; a failed load leaves the old one.
  const content = library.loading ? null : library.bookmarks;
  // The rows are this section's only once it has been read: until then the list still holds the
  // section shown before (another tab's, as this screen opens), which must neither flash here nor
  // take a tap or a long press meant for this one. A failed read keeps the old rows, as it says.
  const rows = sameFilters(library.shownFor, filters) || library.error ? library.bookmarks : NO_ROWS;
  const failed = !!library.error;
  const swipe = useFilterSwipe(
    reading
      ? { index: page === "read" ? 1 : 0, count: 2, onChange: (i) => turn(i === 1 ? "read" : "unread"), content, failed, enabled: !hidden }
      : { index: chipIndex, count: chipValues.length, onChange: (i) => choose(chipValues[i]), content, failed, enabled: !hidden && chipIndex >= 0 },
  );
  const chipRow = useRef<HTMLDivElement>(null);
  const subRow = useRef<HTMLDivElement>(null);
  useChipInView(chipRow, branch ?? chip);
  useChipInView(subRow, chip);

  const grid = view === "grid";
  const columns = Math.max(2, Math.floor((width - 32 + CARD_GAP) / (CARD_MIN + CARD_GAP)));
  const cardWidth = (width - 32 - CARD_GAP * (columns - 1)) / columns;
  const cardHeight = Math.round(cardWidth * PICTURE_RATIO) + sizes.cardText;
  const { starts } = library.dateGroups;
  const grouping = !reading && byTime(sort) ? "time" : "none";
  const entries = useMemo(
    () =>
      shelfEntries(rows, {
        groupOf: grouping === "time" ? (b) => groupOf(listTime(b), starts) : () => null,
        keyOf: (b) => b.id,
        columns: grid ? columns : null,
        cardHeight,
        rowHeight: sizes.row,
        labelHeight: sizes.label,
      }),
    [rows, grouping, starts, grid, columns, cardHeight, sizes.row, sizes.label],
  );

  const collections = useMemo(() => new Map(library.collections.map((c) => [c.id, c])), [library.collections]);
  const stackRef = useRef(stack);
  stackRef.current = stack;
  const onOpen = useCallback((b: Bookmark) => stackRef.current.openBookmark(b.id), []);
  const onMenu = useCallback((b: Bookmark) => sheets.open({ kind: "bookmarkMenu", props: { bookmarkId: b.id, bookmark: b } }), [sheets]);
  const dotOf = (b: Bookmark) => {
    const c = b.collection_id === null ? undefined : collections.get(b.collection_id);
    return c ? collectionTint(c) : null;
  };
  const favorite = t("phone.library.favorite");

  // Pull to refresh: the list and the counts read again, as when the app comes back to the screen,
  // and the previews of the rows at the top that have no picture yet, as "Refresh previews" does.
  const indicator = useRef<HTMLDivElement>(null);
  const libraryRef = useRef(library);
  libraryRef.current = library;
  const previews = app.previews;
  const refresh = useCallback(async () => {
    const lib = libraryRef.current;
    if (lib.pendingCount) lib.reveal();
    const missing = lib.bookmarks.slice(0, PREVIEW_ROWS).filter((b) => !b.image_url || !b.site_name);
    await Promise.all([lib.refresh(), lib.refreshCatalog(), missing.length ? previews.start({ ids: missing.map((b) => b.id) }).catch(() => {}) : null]);
  }, [previews]);
  const refreshing = usePullToRefresh(scroller, indicator, refresh, !hidden);

  const empty = !library.loading && library.bookmarks.length === 0;
  const shareScope: ShareListScope | null = useMemo(() => {
    if (reading || empty || rows.length === 0) return null;
    if (typeof chip === "number") {
      const collection = collections.get(chip);
      return collection ? { kind: "collection", collection, only: !!filters.onlyCollection } : null;
    }
    if (chip === "favorites") return { kind: "favorites" };
    return { kind: "all" };
  }, [reading, empty, rows.length, chip, collections, filters.onlyCollection]);
  return (
    <Screen label={title} hidden={hidden} scrollRef={setScroller} className="lib-screen">
      <div className="lib-pull" aria-hidden={!refreshing}>
        <div ref={indicator} className="lib-pull-disc" role={refreshing ? "status" : undefined} aria-label={refreshing ? t("phone.library.refreshing") : undefined}>
          <PhIcon icon={RefreshCw} at="field" />
        </div>
      </div>
      <span ref={probe} className="ph-meta lib-probe" aria-hidden="true">
        Ag
      </span>
      {/* Reading counts the page it shows, as its switch does. */}
      <Header
        title={title}
        meta={t("phone.library.count", { count: reading ? (page === "read" ? done : unread) : app.sectionCount })}
        actions={
          shareScope ? (
            <CircleButton
              icon={Share2}
              label={t("phone.shareList.open")}
              onClick={() => sheets.open({ kind: "shareList", props: { scope: shareScope } })}
            />
          ) : undefined
        }
      />
      <div className="lib-tools">
        <button type="button" className="ph-search ph-hit lib-search" onClick={() => stack.push({ name: "search" })}>
          <PhIcon icon={Search} at="field" />
          <span>{t("phone.library.search", { count: counts.total })}</span>
        </button>
        <Segmented
          className="lib-segmented"
          label={t("phone.library.view")}
          value={grid ? "grid" : "list"}
          options={[
            { value: "list", label: t("phone.library.list"), icon: List },
            { value: "grid", label: t("phone.library.grid"), icon: LayoutGrid },
          ]}
          onChange={setView}
        />
      </div>
      {reading ? (
        <div className="lib-pages">
          <Segmented<Page>
            className="lib-segmented lib-pages-switch"
            label={t("phone.library.pages")}
            value={page}
            options={[
              { value: "unread", label: t("phone.library.toRead", { count: unread }) },
              { value: "read", label: t("phone.library.readPage", { count: done }) },
            ]}
            onChange={turn}
          />
        </div>
      ) : (
        <div ref={chipRow} className="ph-chips lib-chips" role="group" aria-label={t("phone.library.filters")}>
          <Chip active={chip === "all"} onClick={() => choose("all")}>
            {t("phone.library.all")}
          </Chip>
          <Chip active={chip === "favorites"} icon={Heart} onClick={() => choose("favorites")}>
            {t("nav.favorites")}
          </Chip>
          {tree.map(({ item: c }) => (
            <Chip key={c.id} active={branch === c.id} glyph={<CollectionGlyph collection={c} />} onClick={() => choose(c.id)}>
              {c.name}
            </Chip>
          ))}
        </div>
      )}
      {!reading && sub && (
        <div ref={subRow} className="ph-chips lib-chips lib-chips-sub" role="group" aria-label={t("phone.library.inside", { name: sub.item.name })}>
          <PhIcon icon={CornerDownRight} at="chip" className="lib-chips-arrow" />
          <Chip data-all active={chip === sub.item.id} aria-label={t("phone.library.allIn", { name: sub.item.name })} onClick={() => choose(sub.item.id)}>
            {t("phone.library.all")} <span className="lib-chip-count">{sub.total}</span>
          </Chip>
          {sub.children.map((n) => (
            <Chip key={n.item.id} active={chip === n.item.id} glyph={<CollectionGlyph collection={n.item} />} onClick={() => choose(n.item.id)}>
              {n.item.name} <span className="lib-chip-count">{n.total}</span>
            </Chip>
          ))}
        </div>
      )}
      {library.pendingCount > 0 && (
        <div className="lib-new">
          <button type="button" className="lib-new-pill" onClick={library.reveal}>
            {t("phone.library.newLinks", { count: library.pendingCount })}
          </button>
        </div>
      )}
      <div className="ph-swipe" {...swipe.bind}>
        <div ref={swipe.page} className="ph-swipe-page">
          {empty ? (
            library.error ? (
              <Empty icon={TriangleAlert} title={library.error}>
                <Button kind="clear" icon={RefreshCw} onClick={() => void library.refresh()}>
                  {t("common.retry")}
                </Button>
              </Empty>
            ) : (
              <EmptySection reading={reading} page={page} chip={chip} collection={typeof chip === "number" ? collections.get(chip) : undefined} />
            )
          ) : rows.length === 0 ? (
            app.slowLoading && <Skeleton label={t("library.loading")} />
          ) : (
            <ShelfList
              entries={entries}
              scrollElement={scroller}
              hasMore={library.hasMore}
              loadingMore={library.loadingMore}
              hidden={hidden}
              onMore={library.loadMore}
              renderLabel={(group) => <h2 className="lib-label">{t(LABELS[group as keyof typeof LABELS])}</h2>}
              renderRow={(b, entry) => (
                <BookmarkRow
                  bookmark={b}
                  dot={dotOf(b)}
                  language={i18n.language}
                  favorite={favorite}
                  onOpen={onOpen}
                  onMenu={onMenu}
                  first={entry.first}
                  selected={b.id === selected.bookmarkId}
                  last={entry.last}
                />
              )}
              renderCards={(entry) => (
                <div className="lib-cards" style={{ "--columns": columns, "--lib-scale": scale, height: cardHeight } as CSSProperties}>
                  {entry.items.map((b) => (
                    <BookmarkCard key={b.id} bookmark={b} dot={dotOf(b)} language={i18n.language} favorite={favorite} onOpen={onOpen} onMenu={onMenu} selected={b.id === selected.bookmarkId} />
                  ))}
                </div>
              )}
              footer={
                <p className="lib-more ph-meta" role="status">
                  {library.loadingMore ? t("library.loadingMore") : ""}
                </p>
              }
            />
          )}
        </div>
      </div>
    </Screen>
  );
}

/** What the tab shows with nothing in it: the section's own words, and a way to add a link. */
function EmptySection({ reading, page, chip, collection }: { reading: boolean; page: Page; chip: ChipValue; collection: Collection | undefined }) {
  const { app, sheets } = usePhone();
  const { t } = app;
  const add = (
    <Button kind="ink" icon={Plus} onClick={() => sheets.open({ kind: "newLink", props: {} })}>
      {t("phone.nav.new")}
    </Button>
  );
  if (collection) return <Empty title={t("empty.emptyCollection", { name: collection.name })} text={t("phone.library.empty.collectionHint")} />;
  if (chip === "favorites") return <Empty icon={Heart} title={t("empty.noFavorites")} text={t("phone.library.empty.favoritesHint")} />;
  if (reading && page === "read") return <Empty icon={BookCheck} title={t("phone.library.empty.read")} text={t("phone.library.empty.readHint")} />;
  if (reading) return <Empty icon={BookOpen} title={t("empty.reading")} text={t("phone.library.empty.readingHint")} />;
  return (
    <Empty title={t("empty.library")} text={t("phone.library.empty.libraryHint")}>
      {add}
    </Empty>
  );
}

/** A slow first read: a shelf of empty rows in the well's colour. */
function Skeleton({ label }: { label: string }) {
  return (
    <div className="lib-skeleton" role="status" aria-label={label}>
      {Array.from({ length: 5 }, (_, i) => (
        <span key={i} className="lib-skeleton-row">
          <span className="lib-skeleton-text">
            <span />
            <span />
          </span>
          <span className="lib-skeleton-thumb" />
        </span>
      ))}
    </div>
  );
}

/** The width of the screen, for the grid's columns. */
function useWidth(el: HTMLElement | null, hidden: boolean) {
  const [width, setWidth] = useState(393);
  useLayoutEffect(() => {
    if (!el || hidden) return;
    const read = () => {
      const next = el.clientWidth;
      if (next > 0) setWidth((now) => (now === next ? now : next));
    };
    read();
    const observer = new ResizeObserver(read);
    observer.observe(el);
    return () => observer.disconnect();
  }, [el, hidden]);
  return width;
}
