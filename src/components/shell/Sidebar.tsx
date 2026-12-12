import { KeyboardEvent, PointerEvent, ReactNode, TransitionEvent, useEffect, useId, useMemo, useRef, useState } from "react";
import { BookmarkCheck, BookOpen, ChevronDown, CircleArrowDown, CircleArrowUp, Copy, Heart, Link, MoreHorizontal, PanelLeft, Plus, Rss, Settings, Sun, Trash2, TriangleAlert, Unlink } from "lucide-react";
import type { Mode } from "../../app/navigation";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { CaptureStatus, Collection, Feed, FilterState, LibraryCounts, Tag, UpdateStatus } from "../../types";
import { Offer, offer, percent } from "../../services/update";
import { DropTarget, dropAttribute, RowDragItem, sameDrop } from "../../services/drag";
import { buildTree, CollectionMove, flatten, TreeDrop, treeDrop } from "../../services/collectionTree";
import { rowAt, useCollectionReorder } from "../../hooks/useCollectionReorder";
import { CollectionIcon } from "../ui/CollectionIcon";
import { CollectionTree } from "./CollectionTree";
import { CollectionStyle } from "./CollectionStyle";
import { Drop, dropLook, FadeLabel, hotOutline, LandingLine } from "./sidebarParts";
import { useRowDrag } from "../../hooks/useRowDrag";
import { RowStack } from "../library/DragStack";
import { statusColor, statusLabel } from "../../services/capture";
import { capabilities } from "../../platform/capabilities";
import { shortcut } from "../../services/keys";
import { savePreference, storedValue } from "../../services/preferences";
import { useSlidingThumb } from "../../hooks/useSlidingThumb";
import { ClipIcon, Icon, InboxTray, Mascot } from "../icons";
import { Dot, rovingKey } from "../ui/Controls";
import { Hint } from "../ui/Hint";
import { AppNotification, NotificationCenter } from "./NotificationCenter";
import { Menu } from "../ui/Menu";
import { feedName } from "../../services/feeds";
import { healthLine } from "../../services/feedsView";
import { FeedIcon } from "../feeds/FeedIcon";
import { FeedActions, feedMenu } from "../feeds/FeedMenu";

export interface SidebarProps {
  narrow: boolean;
  filters: FilterState;
  settingsOpen: boolean;
  /** The section «Дубликаты» is open (NP-035, sheet 34). */
  duplicatesOpen: boolean;
  /** The section «Проверка ссылок» is open (NP-036, sheet 35). */
  linksOpen: boolean;
  counts: LibraryCounts;
  collections: Collection[];
  tags: Tag[];
  capture: CaptureStatus | null;
  /** The app's own update (NP-038, sheet 42): a row above the browser status while one is in play. */
  update: UpdateStatus | null;
  onUpdate: () => void;
  /**
   * Above the browser status (NP-066, sheet 45), in a build that sells Supporter: «Support Koona
   * Pin», or the Supporter badge, a filled heart in the colour of the season. Null: no row.
   */
  plan: "free" | "supporter" | null;
  onSupport: () => void;
  /** The Supporter badge opens the dialog of the plan and its perks. */
  onPlan: () => void;
  /** The badge's heart in the colour of the season; off, the row stays with a plain heart. */
  badge: boolean;
  onInbox: () => void;
  onTrash: () => void;
  onAll: () => void;
  onFavorites: () => void;
  /** The Reading list (NP-121, sheet R0). */
  onReading: () => void;
  /** Bookmarks with an offline copy (NP-126, frame O1): under Reading. */
  onOffline: () => void;
  onCollection: (id: number) => void;
  onTag: (name: string) => void;
  onSettings: () => void;
  onDuplicates: () => void;
  onLinks: () => void;
  onConnect: () => void;
  onNewCollection: () => void;
  /** «New link» (2026-10-16): the ink button under the logo, a round «+» in the strip; `⌘N` too. */
  onNewLink: () => void;
  /** «Follow a site»: New link that says it is for following (review 2026-11-16). */
  onFollowSite: () => void;
  onDeleteCollection: (collection: Collection) => void;
  /** A collection moved by a drag, `Alt` + arrows or «Move to» (NP-114, 2.19.0); shown at once. */
  onMoveCollection: (move: CollectionMove) => Promise<void>;
  /** «Rename» or `F2` in the row (2.19.0). */
  onRenameCollection: (id: number, name: string) => Promise<void>;
  /** A pick in «Icon and colour» (2.19.0), written at once. */
  onStyleCollection: (id: number, color: string | null, icon: string | null) => Promise<void>;
  /** «New collection inside» of a row's menu (2.19.0). */
  onNewCollectionInside: (parent: Collection) => void;
  /** «Share as list…» from a collection's row menu. */
  onShareCollection?: (collection: Collection) => void;
  /** A change to a collection was refused: say why. */
  onCollectionFailed: (err: unknown) => void;
  /** «Новая коллекция из выбранного» (Р-27): the name field at the end of the collections. */
  naming?: NewCollectionField | null;
  /**
   * The selection is being dragged (NP-030, frame 05, sheet 32): collections,
   * every tag, «Корзина» and «Новая коллекция из выбранного» become targets;
   * `target` is the one under the pointer.
   */
  dropping?: { target: DropTarget | null } | null;
  /** The notification centre's bell (2026-10-16): right of the wordmark, under the spirit in the strip. */
  notifications: AppNotification[];
  onClearNotifications: () => void;
  /** Opens a link in the browser: the help of a notification (NP-092). */
  onOpenUrl: (url: string) => void;
  /** The subscriptions (NP-132): the Feeds section above Collections; null until known. */
  feeds: Feed[] | null;
  /** The Feeds page is open, on `feedUid` (null: All feeds). */
  feedsOpen: boolean;
  feedUid: string | null;
  onFeed: (uid: string | null) => void;
  /**
   * The window's mode (2.24.0): Bookmarks shows the library's sections, Collections and Tags;
   * Feeds shows All, Today, «Saved from feeds» and the feeds. The switch under the logo changes it.
   */
  mode: Mode;
  onMode: (mode: Mode) => void;
  /** «Today» of the Feeds mode is open. */
  feedsToday: boolean;
  onFeedsToday: () => void;
  /** «Saved from feeds»: the library's posts saved from feeds, in the Feeds mode. */
  onFeedsSaved: () => void;
  /** A feed's row menu: Rename, Where new posts go, Mark all read, Copy, Open site, Unfollow. */
  feedActions: FeedActions;
  /**
   * A collection, a tag chip, a feed row or All feeds dropped on the bundle (share-bundle.md,
   * piece C), with where the pointer let go.
   */
  onAddToBundle: (item: RowDragItem, at: { x: number; y: number }) => void;
  /** Resizable/collapsible sidebar props on desktop (Stage 2). */
  width?: number;
  collapsed?: boolean;
  resizing?: boolean;
  onCollapse?: () => void;
  onResizeStart?: (e: PointerEvent) => void;
  onResizeReset?: () => void;
  onResizeStep?: (delta: number) => void;
}

export interface NewCollectionField {
  /** The offered name, selected so typing replaces it. */
  suggested: string;
  /** Selected bookmarks that will move there: the count on the right (sheet 27). */
  count: number;
  /** The colour the new collection will get. */
  color: string;
  /** Enter: create the collection and move the selection into it, one action. */
  onCreate: (name: string) => void;
  /** Esc or leaving the field: nothing is created. */
  onCancel: () => void;
}

const VISIBLE_TAGS = 6;
/** Hovering a folded section's header this long while dragging the selection opens it. */
const DRAG_OPEN_MS = 600;

type Fold = "feeds" | "collections" | "tags";
const FOLDS: Fold[] = ["feeds", "collections", "tags"];
const storedFolds = () => new Set(FOLDS.filter((name) => storedValue(`sidebar.${name}`) === "folded"));

/**
 * Whether more of the sidebar's middle lies under its footer: then the footer draws a hairline on
 * top, so the rows cut by it read as a list that scrolls, not as a drawing fault (review 2026-11-16).
 */
function useMoreBelow(narrow: boolean | undefined) {
  const ref = useRef<HTMLDivElement>(null);
  const [below, setBelow] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    // Measured once a frame at most: reading the heights forces a layout.
    let frame = 0;
    const check = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        setBelow(el.scrollTop + el.clientHeight < el.scrollHeight - 1);
      });
    };
    // Every section's height (a fold opening, «+ N more» tags), the sections that come later (Tags
    // once the library has tags) included; the container itself for the window's height.
    const sizes = new ResizeObserver(check);
    sizes.observe(el);
    for (const child of Array.from(el.children)) sizes.observe(child);
    // Sections that come and go (Tags with the first tag, gone with the last): watched while there.
    const sections = new MutationObserver((records) => {
      for (const record of records) {
        record.addedNodes.forEach((node) => node instanceof Element && sizes.observe(node));
        record.removedNodes.forEach((node) => node instanceof Element && sizes.unobserve(node));
      }
      check();
    });
    sections.observe(el, { childList: true });
    el.addEventListener("scroll", check, { passive: true });
    check();
    return () => {
      cancelAnimationFrame(frame);
      el.removeEventListener("scroll", check);
      sizes.disconnect();
      sections.disconnect();
    };
  }, [narrow]);
  return { ref, below };
}

/**
 * The folded sections of the sidebar (2026-10-16), each remembered. While the
 * selection is dragged, hovering a folded header opens it for that drag.
 */
function useFolds(dragging: boolean) {
  const [folded, setFolded] = useState(storedFolds);
  const [opened, setOpened] = useState<Set<Fold>>(new Set());
  const headers = useRef<Partial<Record<Fold, HTMLElement | null>>>({});
  const set = (name: Fold, fold: boolean) => {
    savePreference(`sidebar.${name}`, fold ? "folded" : "open");
    setFolded((current) => {
      const next = new Set(current);
      if (fold) next.add(name);
      else next.delete(name);
      return next;
    });
  };
  useEffect(() => {
    if (!dragging) return setOpened(new Set());
    let over: Fold | null = null;
    let timer = 0;
    const move = (e: globalThis.PointerEvent) => {
      const under = FOLDS.find((name) => {
        const box = headers.current[name]?.getBoundingClientRect();
        return box && e.clientX >= box.left && e.clientX <= box.right && e.clientY >= box.top && e.clientY <= box.bottom;
      }) ?? null;
      if (under === over) return;
      over = under;
      window.clearTimeout(timer);
      if (under) timer = window.setTimeout(() => setOpened((current) => new Set(current).add(under)), DRAG_OPEN_MS);
    };
    window.addEventListener("pointermove", move);
    return () => {
      window.removeEventListener("pointermove", move);
      window.clearTimeout(timer);
    };
  }, [dragging]);
  const isFolded = (name: Fold) => folded.has(name) && !opened.has(name);
  return {
    isFolded,
    toggle: (name: Fold) => {
      const fold = !isFolded(name);
      if (fold)
        setOpened((current) => {
          const next = new Set(current);
          next.delete(name);
          return next;
        });
      set(name, fold);
    },
    open: (name: Fold) => set(name, false),
    header: (name: Fold) => (element: HTMLElement | null) => {
      headers.current[name] = element;
    },
  };
}

/** Sidebar 232 px (frame 01); a 56 px strip of icons in a narrow window (frame 16). */
export function Sidebar(props: SidebarProps) {
  const { t, i18n } = useTranslation();
  const { filters, settingsOpen, counts, collections, tags, capture, narrow } = props;
  const [allTags, setAllTags] = useState(false);
  const duplicatesOpen = props.duplicatesOpen;
  const linksOpen = props.linksOpen;
  const feedsOpen = props.feedsOpen;
  const library = !settingsOpen && !duplicatesOpen && !linksOpen && !feedsOpen;
  /** Shown while there are groups, or while the section is open. */
  const duplicates = counts.duplicates > 0 || duplicatesOpen;
  /** Shown while a check found links to decide on, or while the section is open. */
  const links = counts.links > 0 || linksOpen;
  const inbox = library && filters.onlyInbox;
  const trash = library && filters.onlyTrash;
  const all =
    library && !filters.collectionId && !filters.onlyFavorites && !filters.onlyInbox && !filters.onlyTrash && !filters.onlyReading && !filters.onlyOffline && !filters.onlyFeed;
  const feedsMode = props.mode === "feeds";
  const savedOpen = library && filters.onlyFeed;
  const feedsAll = feedsOpen && props.feedUid === null && !props.feedsToday;
  const todayOpen = feedsOpen && props.feedsToday;
  /** The main button: «New link» in Bookmarks, «Follow a site» in Feeds; `Ctrl N` follows it. */
  // The button's own short form where «Follow a site» is long («Подписаться»): «Ctrl N» beside it on Linux.
  const primary = feedsMode ? { label: t("feeds.followButton"), onClick: props.onFollowSite } : { label: t("sidebar.newLink"), onClick: props.onNewLink };
  const favorites = library && filters.onlyFavorites;
  const reading = library && filters.onlyReading;
  const offlineOpen = library && filters.onlyOffline;
  /** Shown while there are copies, or while the section is open. */
  const offline = counts.offline > 0 || offlineOpen;
  // No browser yet: the row says what it does, «Connect browser», not the state (review 2026-11-16).
  const status = { color: statusColor(capture), label: capture?.state === "none" ? t("browser.connectRow") : statusLabel(capture, t) };
  const update = offer(props.update);
  const { dropping } = props;
  /** While dragging: the element's `data-drop` and whether the pointer is over it. */
  const drop = (target: DropTarget): Drop | undefined =>
    dropping ? { attr: dropAttribute(target), hot: sameDrop(dropping.target, target) } : undefined;
  const trashDrop = drop({ kind: "trash" });
  const favoritesDrop = drop({ kind: "favorites" });
  const readingDrop = drop({ kind: "reading" });
  const folds = useFolds(!!dropping);
  const { ref: scrollRef, below } = useMoreBelow(narrow);
  const collectionsId = useId();
  const tagsId = useId();
  // The name field of «New collection from selection» is never hidden in a folded section.
  const collectionsFolded = folds.isFolded("collections") && !props.naming;
  const tagsFolded = folds.isFolded("tags");
  const feedsId = useId();
  const feedsFolded = folds.isFolded("feeds");
  /** The mode's sections, the tab panel of the mode switch. */
  const sectionsPanel = useId();
  const feeds = props.feeds ?? [];
  const unread = feeds.reduce((sum, f) => sum + f.unread, 0);
  /** A feed's row menu, from its «…» only: the sidebar has no right-click menus (share-bundle.md, M6). */
  const [feedMenuAt, setFeedMenuAt] = useState<{ feed: Feed; anchor: DOMRect; trigger: Element } | null>(null);

  // Tag chips, feed rows and All feeds: dragged, they go to the bundle only.
  const rowDrag = useRowDrag(props.onAddToBundle);
  const pressRow = (item: () => RowDragItem) => (e: PointerEvent) => {
    if (e.button !== 0 || dropping || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
    rowDrag.start(e, item());
  };
  const rowStack = rowDrag.drag && <RowStack item={rowDrag.drag.item} over={rowDrag.drag.over} stack={rowDrag.stack} place={rowDrag.place} />;
  /** «Icon and colour» of a row (2.19.0): the collection is read live, so each pick shows. */
  const [styling, setStyling] = useState<{ id: number; anchor: DOMRect } | null>(null);
  const styled = styling && collections.find((c) => c.id === styling.id);
  const current = library ? filters.collectionId : null;

  // The strip shows the top level only (2.19.0): a dot moves among those, before or after another.
  const list = useRef<HTMLDivElement>(null);
  const roots = useMemo(() => buildTree(collections), [collections]);
  const tops = useMemo(() => flatten(roots, new Set(collections.map((c) => c.id))), [roots, collections]);
  const [moved, setMoved] = useState("");
  const moveTop = (change: CollectionMove) => {
    const name = collections.find((c) => c.id === change.id)?.name ?? "";
    const order = tops.map((n) => n.item.id).filter((id) => id !== change.id);
    const position = change.before === null ? order.length + 1 : order.indexOf(change.before) + 1;
    setMoved(t("sidebar.movedTop", { name, position, count: tops.length }));
    props.onMoveCollection(change).catch(props.onCollectionFailed);
  };
  // Out of the sidebar a moved collection goes to the bundle (share-bundle.md, piece C).
  const reorder = useCollectionReorder<TreeDrop>(
    (box, from, x, y) => {
      const hit = rowAt(box, x, y);
      return hit && treeDrop(roots, tops, from, hit.index, hit.at < 0.5 ? "top" : "bottom");
    },
    (from, to) => moveTop({ id: from, parent: null, before: to.before }),
    {
      item: (from) => ({ kind: "collection", collection: collections.find((c) => c.id === from)! }),
      onDrop: (from, at) => props.onAddToBundle({ kind: "collection", collection: collections.find((c) => c.id === from)! }, at),
    },
  );
  const moving = reorder.move;
  const press = (id: number) => (e: PointerEvent) => {
    if (e.button !== 0 || dropping || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
    reorder.start(e, id, list.current);
  };
  const keys = (id: number) => (e: KeyboardEvent) => {
    if (!e.altKey || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
    e.preventDefault();
    const at = tops.findIndex((n) => n.item.id === id);
    if (at < 0 || (e.key === "ArrowUp" && at === 0) || (e.key === "ArrowDown" && at === tops.length - 1)) return;
    moveTop({ id, parent: null, before: tops[at + (e.key === "ArrowUp" ? -1 : 2)]?.item.id ?? null });
    // The dot keeps the focus at its new place.
    requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-collection-row="${id}"] [data-collection]`)?.focus());
  };
  const movedCollection = moving && collections.find((c) => c.id === moving.from);
  const ghost = movedCollection && (moving.outside ? (
    <RowStack item={{ kind: "collection", collection: movedCollection }} over={moving.bundle} stack={reorder.ghost} place={reorder.place} />
  ) : (
    <div
      ref={(element) => {
        reorder.ghost.current = element;
        reorder.place();
      }}
      aria-hidden
      className="pointer-events-none fixed top-0 left-0 z-50 flex max-w-[200px] items-center gap-2 rounded-md bg-card px-2.5 py-1.5 text-sm text-ink shadow-menu"
    >
      <CollectionIcon collection={movedCollection} size={14} />
      <span className="truncate">{movedCollection.name}</span>
    </div>
  ));
  const styleDialog = styled && styling && (
    <CollectionStyle
      collection={styled}
      anchor={styling.anchor}
      onStyle={(color, icon) => void props.onStyleCollection(styled.id, color, icon).catch(props.onCollectionFailed)}
      onClose={() => setStyling(null)}
    />
  );

  if (narrow)
    return (
      <aside data-sidebar className="sidebar-strip flex w-14 shrink-0 flex-col items-center gap-0.5 border-r border-line bg-panel py-3" aria-label={t("sidebar.label")}>
        <div className="mac-lights self-stretch" data-tauri-drag-region />
        <div className="mb-2 text-accent" data-tauri-drag-region>
          <button type="button" tabIndex={-1} aria-label="koona pin" data-window-drag-click onClick={props.onAll} className="block select-none">
            <Mascot size={30} className="pointer-events-none" />
          </button>
        </div>
        <div className="mb-2">
          <NotificationCenter items={props.notifications} place="right" onClearAll={props.onClearNotifications} onOpen={props.onOpenUrl} />
        </div>
        <ModeSwitch mode={props.mode} unread={unread} onMode={props.onMode} strip />
        <div className="mb-2">
          <Hint label={primary.label} keys={shortcut("N")} side="right">
            <button
              type="button"
              aria-label={primary.label}
              aria-keyshortcuts="Control+N Meta+N"
              data-new-link={feedsMode ? undefined : true}
              data-follow-site={feedsMode || undefined}
              onClick={primary.onClick}
              // The same key, round; it keeps the «+»: the mode button above shows the other mode's icon.
              className="sidebar-key flex size-9 items-center justify-center rounded-full"
            >
              <Icon icon={Plus} size={17} strokeWidth={2} />
            </button>
          </Hint>
        </div>
        {feedsMode ? (
          <>
            <StripButton label={unread > 0 ? `${t("nav.allRow")}: ${t("feeds.newCount", { count: unread })}` : t("nav.allRow")} active={feedsAll} onClick={() => props.onFeed(null)}>
              <span className="relative" data-strip-feeds>
                <Icon icon={Rss} />
                {unread > 0 && <span className="absolute -top-0.5 -right-1 size-1.5 rounded-full bg-ink" />}
              </span>
            </StripButton>
            <StripButton label={t("groups.today")} active={todayOpen} onClick={props.onFeedsToday}>
              <Icon icon={Sun} />
            </StripButton>
            <StripButton label={t("feeds.savedFromFeeds")} active={savedOpen} onClick={props.onFeedsSaved}>
              <Icon icon={BookmarkCheck} />
            </StripButton>
            <div className="my-1.5 h-px w-6 bg-line" />
            <div className="sidebar-scroll -mx-2 flex min-h-0 flex-1 flex-col items-center gap-0.5 overflow-y-auto px-2 pb-3" data-strip-feed-list>
              {feeds.map((feed) => (
                <StripButton key={feed.uid} label={feed.unread > 0 ? `${feedName(feed)}: ${feed.unread}` : feedName(feed)} active={feedsOpen && props.feedUid === feed.uid} onClick={() => props.onFeed(feed.uid)}>
                  <FeedIcon feed={feed} size={16} />
                </StripButton>
              ))}
            </div>
          </>
        ) : (
          <>
        <StripButton label={t("nav.allRow")} active={all} onClick={props.onAll}>
          <Icon icon={ClipIcon} />
        </StripButton>
        <StripButton
          label={counts.inbox > 0 ? t("nav.inboxWaiting", { count: counts.inbox }) : t("nav.inbox")}
          active={inbox}
          onClick={props.onInbox}
        >
          <span className="relative">
            <Icon icon={InboxTray} />
            {counts.inbox > 0 && <span className="absolute -top-0.5 -right-1 size-1.5 rounded-full bg-accent" />}
          </span>
        </StripButton>
        <StripButton label={t("nav.favorites")} active={favorites} onClick={props.onFavorites} drop={favoritesDrop}>
          <Icon icon={Heart} />
        </StripButton>
        <StripButton label={t("nav.reading")} active={reading} onClick={props.onReading} drop={readingDrop}>
          <Icon icon={BookOpen} />
        </StripButton>
        {offline && (
          <StripButton label={t("nav.offline")} active={offlineOpen} onClick={props.onOffline}>
            <Icon icon={CircleArrowDown} />
          </StripButton>
        )}
        <StripButton label={t("nav.trash")} active={trash} onClick={props.onTrash} drop={trashDrop && { ...trashDrop, danger: true }}>
          <Icon icon={Trash2} />
        </StripButton>
        {duplicates && (
          <StripButton label={`${t("nav.duplicates")} ${counts.duplicates}`} active={duplicatesOpen} onClick={props.onDuplicates}>
            <span className="relative">
              <Icon icon={Copy} />
              {counts.duplicates > 0 && <span className="absolute -top-0.5 -right-1 size-1.5 rounded-full bg-subtle" />}
            </span>
          </StripButton>
        )}
        {links && (
          <StripButton label={`${t("nav.links")} ${counts.links}`} active={linksOpen} onClick={props.onLinks}>
            <span className="relative">
              <Icon icon={Unlink} />
              {counts.links > 0 && <span className="absolute -top-0.5 -right-1 size-1.5 rounded-full bg-subtle" />}
            </span>
          </StripButton>
        )}
        <div className="my-1.5 h-px w-6 bg-line" />
        {/* The collections scroll in a short window, not the sections above them (800 × 550, 2.24.0). */}
        <div ref={list} className="sidebar-scroll -mx-2 flex min-h-0 flex-1 flex-col items-center gap-0.5 overflow-y-auto px-2 pb-3">
          {tops.map(({ item: c }) => (
            <div key={c.id} data-collection-row={c.id} className={`relative ${moving?.from === c.id ? "opacity-45" : ""}`}>
              {moving?.over?.row === c.id && <LandingLine at={moving.over.edge === "before" ? "top" : "bottom"} />}
              <StripButton
                label={c.name}
                active={current === c.id}
                onClick={() => props.onCollection(c.id)}
                drop={drop({ kind: "collection", id: c.id })}
                onPointerDown={press(c.id)}
                onKeyDown={keys(c.id)}
                collection
              >
                <CollectionIcon collection={c} />
              </StripButton>
            </div>
          ))}
        </div>
          </>
        )}
        {ghost}
        <span aria-live="polite" className="sr-only">
          {moved}
        </span>
        {styleDialog}
        {/* No spacer: the list above (collections, or feeds) takes the room and scrolls. */}
        {update && (
          <StripButton label={updateLabel(t, update)} onClick={props.onUpdate}>
            <span className={`relative ${update.state === "failed" ? "text-amber" : "text-update"}`}>
              <Icon icon={update.state === "failed" ? TriangleAlert : CircleArrowUp} />
              <span className={`absolute -top-0.5 -right-1 size-1.5 rounded-full ${update.state === "failed" ? "bg-amber" : "bg-update"}`} />
            </span>
          </StripButton>
        )}
        {props.plan && (
          <StripButton
            label={props.plan === "free" ? t("supporter.rowHint") : t("supporter.badge")}
            onClick={props.plan === "free" ? props.onSupport : props.onPlan}
          >
            <span className={props.plan === "supporter" && !props.badge ? "" : "text-season"}>
              <Heart size={16} strokeWidth={1.5} fill={props.plan === "supporter" && props.badge ? "currentColor" : "none"} aria-hidden />
            </span>
          </StripButton>
        )}
        {/* The browsers' status: a phone has no browser extension (NP-151). */}
        {capabilities.browser_capture && (
          <StripButton label={status.label} onClick={props.onConnect}>
            <span className="relative">
              <Icon icon={Link} />
              <span className="absolute -top-0.5 -right-1 size-1.5 rounded-full" style={{ background: status.color }} />
            </span>
          </StripButton>
        )}
        <StripButton label={t("nav.settings")} active={settingsOpen} onClick={props.onSettings}>
          <Icon icon={Settings} />
        </StripButton>
      </aside>
    );

  // The logo, «New link» and the sections stay put; Feeds, Collections and Tags scroll under the
  // footer's glass (2026-10-16). No scrollbar: one that came and went cut long labels in WebKitGTK
  // (NP-132), and WKWebView flashed it over the reading mode as the mode opened.
  const sidebarWidth = props.width ?? 240;
  return (
    <aside
      data-sidebar
      data-collapsed={props.collapsed || undefined}
      data-resizing={props.resizing || undefined}
      aria-label={t("sidebar.label")}
      aria-hidden={props.collapsed || undefined}
      inert={props.collapsed || undefined}
      style={{ width: props.collapsed ? 0 : sidebarWidth }}
      className={`sidebar-shell relative flex shrink-0 overflow-hidden bg-panel ${props.collapsed ? "" : "border-r border-line"}`}
    >
      <div style={{ width: sidebarWidth }} className="flex h-full shrink-0 flex-col gap-0.5 pr-3 pl-3">
      <div className="mac-lights" data-tauri-drag-region />
      <div className="flex h-[52px] shrink-0 items-center pr-0 pl-1 text-accent" data-tauri-drag-region>
        {/* The logo goes home, to Bookmarks (2026-10-16); the keyboard has the row below. */}
        <button type="button" tabIndex={-1} aria-label="koona pin" data-window-drag-click onClick={props.onAll} className="flex shrink-0 select-none items-center gap-2">
          <Mascot className="pointer-events-none" />
          <span className="whitespace-nowrap text-lg font-semibold">koona pin</span>
        </button>
        <span className="min-w-2 flex-1 self-stretch" data-tauri-drag-region />
        <div className="flex shrink-0 items-center gap-1">
          <NotificationCenter items={props.notifications} place="below" onClearAll={props.onClearNotifications} onOpen={props.onOpenUrl} />
          {props.onCollapse && (
            <Hint label={t("sidebar.collapse")} keys={shortcut("\\")} align="end">
              <button
                type="button"
                data-sidebar-toggle="collapse"
                aria-label={t("sidebar.collapse")}
                onClick={props.onCollapse}
                className="flex size-[30px] shrink-0 items-center justify-center rounded-[9px] text-icon transition-colors duration-150 hover:bg-hover hover:text-ink"
              >
                <Icon icon={PanelLeft} size={16} />
              </button>
            </Hint>
          )}
        </div>
      </div>
      <ModeSwitch mode={props.mode} unread={unread} onMode={props.onMode} panel={sectionsPanel} />
      <button
        type="button"
        aria-keyshortcuts="Control+N Meta+N"
        data-new-link={feedsMode ? undefined : true}
        data-follow-site={feedsMode || undefined}
        onClick={primary.onClick}
        // The key (2026-11-17): green ink, the app's own clip (a feed's arcs in Feeds) for a «+». Its icon and
        // label stand in the rows' columns below, 10 px and 36 px in (2.25.2).
        className="sidebar-key mb-2.5 flex h-9 w-full shrink-0 items-center justify-between gap-2 rounded-[10px] pr-[7px] pl-2.5 text-left text-sm font-semibold"
      >
        <span className="flex min-w-0 items-center gap-2.5">
          <Icon icon={feedsMode ? Rss : ClipIcon} size={16} className="shrink-0" />
          <span className="truncate">{primary.label}</span>
        </span>
        <kbd aria-hidden className="key-cap shrink-0 font-sans text-2xs font-semibold">
          {shortcut("N")}
        </kbd>
      </button>
      {/* The panel the mode's tab controls: its sections and, in the scroll under them, its feeds or its
          collections and tags. A box of its own (a `contents` panel drops out of older WebKit's tree)
          that takes the column's rest as the scroll did. */}
      <div role="tabpanel" id={sectionsPanel} aria-labelledby={`${sectionsPanel}-${props.mode}`} className="flex min-h-0 flex-1 flex-col gap-0.5">
      {feedsMode ? (
        <nav aria-label={t("sidebar.sections")} className="flex flex-col gap-0.5">
          <NavRow
            icon={
              <span className="flex size-4 items-center justify-center rounded-[4.5px] bg-ink-btn text-on-ink-btn">
                <Icon icon={Rss} size={10} strokeWidth={2.5} />
              </span>
            }
            label={t("nav.allRow")}
            active={feedsAll}
            onClick={() => props.onFeed(null)}
            onPointerDown={pressRow(() => ({ kind: "feeds", label: t("feeds.all"), feeds }))}
            trailing={<CountPill count={unread} current={feedsAll} />}
          />
          <NavRow icon={<Icon icon={Sun} />} label={t("groups.today")} active={todayOpen} onClick={props.onFeedsToday} />
          <NavRow icon={<Icon icon={BookmarkCheck} />} label={t("feeds.savedFromFeeds")} count={counts.feed} active={savedOpen} onClick={props.onFeedsSaved} />
        </nav>
      ) : (
      <nav aria-label={t("sidebar.sections")} className="flex flex-col gap-0.5">
        {/* All first, then Inbox (owner, 2026-11-16): the library is the home the logo opens. */}
        <NavRow icon={<Icon icon={ClipIcon} />} label={t("nav.allRow")} count={counts.total} active={all} onClick={props.onAll} />
        <NavRow
          icon={<Icon icon={InboxTray} />}
          label={t("nav.inbox")}
          badge={counts.inbox}
          active={inbox}
          onClick={props.onInbox}
        />
        <NavRow
          icon={<Icon icon={Heart} />}
          label={t("nav.favorites")}
          count={counts.favorites}
          active={favorites}
          onClick={props.onFavorites}
          drop={favoritesDrop}
        />
        <NavRow
          icon={<Icon icon={BookOpen} />}
          label={t("nav.reading")}
          count={counts.reading_unread}
          active={reading}
          onClick={props.onReading}
          drop={readingDrop}
        />
        {offline && (
          <NavRow icon={<Icon icon={CircleArrowDown} />} label={t("nav.offline")} count={counts.offline} active={offlineOpen} onClick={props.onOffline} />
        )}
        <NavRow
          icon={<Icon icon={Trash2} />}
          label={t("nav.trash")}
          count={counts.trash}
          active={trash}
          onClick={props.onTrash}
          drop={trashDrop && { ...trashDrop, danger: true }}
        />
        {duplicates && (
          <NavRow icon={<Icon icon={Copy} />} label={t("nav.duplicates")} count={counts.duplicates} active={duplicatesOpen} onClick={props.onDuplicates} />
        )}
        {links && <NavRow icon={<Icon icon={Unlink} />} label={t("nav.links")} count={counts.links} active={linksOpen} onClick={props.onLinks} />}
      </nav>
      )}

      <div ref={scrollRef} className="sidebar-scroll -mx-3 flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-3" data-drop-scroll>
      {/* Feeds (NP-132), in the Feeds mode (2.24.0): the followed sites, folding like Collections. */}
      {feedsMode && (
      <>
      <div ref={folds.header("feeds")} className="flex items-center pt-[22px] pr-2 pb-1.5 pl-2.5">
        <SectionHeader label={t("feeds.title")} count={unread} folded={feedsFolded} controls={feedsId} onToggle={() => folds.toggle("feeds")} />
      </div>
      <Folding id={feedsId} folded={feedsFolded}>
        <nav aria-label={t("feeds.title")} data-sidebar-feeds className="flex flex-col gap-0.5">
          {props.feeds && feeds.length === 0 ? (
            <button
              type="button"
              onClick={props.onFollowSite}
              className="flex h-8 items-center gap-2.5 rounded-[9px] px-2.5 text-left text-sm text-subtle transition-colors duration-150 hover:bg-hover hover:text-ink"
            >
              <Icon icon={Plus} size={14} className="mx-px shrink-0" />
              <span className="truncate">{t("feeds.follow")}</span>
            </button>
          ) : (
            props.feeds && (
              <>
                {feeds.map((feed) => {
                  const problem = healthLine(feed, t, i18n.language);
                  const current = feedsOpen && props.feedUid === feed.uid;
                  return (
                    <div
                      key={feed.uid}
                      data-feed-row={feed.uid}
                      className="group relative"
                    >
                      <NavRow
                        icon={<FeedIcon feed={feed} size={16} />}
                        label={feedName(feed)}
                        title={problem ?? undefined}
                        active={current}
                        plain
                        onClick={() => props.onFeed(feed.uid)}
                        onPointerDown={pressRow(() => ({ kind: "feeds", label: feedName(feed), feeds: [feed] }))}
                        trailing={
                          <>
                            {problem && <span data-feed-problem role="img" aria-label={problem} className="size-1.5 shrink-0 rounded-full bg-amber" />}
                            <CountPill count={feed.unread} current={current} />
                          </>
                        }
                      />
                      <button
                        type="button"
                        aria-label={t("feeds.menu.label", { name: feedName(feed) })}
                        aria-haspopup="menu"
                        onClick={(e) => setFeedMenuAt({ feed, anchor: e.currentTarget.getBoundingClientRect(), trigger: e.currentTarget })}
                        className="absolute top-1.5 right-9 flex size-5 items-center justify-center rounded-xs text-faint opacity-0 group-hover:opacity-100 hover:text-ink focus-visible:opacity-100"
                      >
                        <Icon icon={MoreHorizontal} size={14} />
                      </button>
                    </div>
                  );
                })}
              </>
            )
          )}
        </nav>
      </Folding>
      </>
      )}
      {feedMenuAt && (
        <Menu
          entries={feedMenu(feedMenuAt.feed, t, props.feedActions)}
          anchor={feedMenuAt.anchor}
          align="start"
          label={t("feeds.menu.label", { name: feedName(feedMenuAt.feed) })}
          trigger={feedMenuAt.trigger}
          width={232}
          onClose={() => setFeedMenuAt(null)}
        />
      )}

      {/* Collections and Tags, in the Bookmarks mode. */}
      {!feedsMode && (
      <>
      <div ref={folds.header("collections")} className="flex items-center pt-[22px] pr-2 pb-1.5 pl-2.5">
        <SectionHeader
          label={t("sidebar.collections")}
          count={collections.length}
          folded={collectionsFolded}
          controls={collectionsId}
          onToggle={() => folds.toggle("collections")}
        />
        <button
          type="button"
          aria-label={t("sidebar.newCollection")}
          title={t("sidebar.newCollection")}
          onClick={() => {
            // A new collection's place is in the open section.
            if (collectionsFolded) folds.open("collections");
            props.onNewCollection();
          }}
          className="flex size-5 items-center justify-center rounded-sm text-subtle hover:bg-hover hover:text-ink"
        >
          <Icon icon={Plus} size={14} />
        </button>
      </div>
      <Folding id={collectionsId} folded={collectionsFolded}>
      <nav aria-label={t("sidebar.collections")} className="flex flex-col gap-0.5">
        {collections.length === 0 && !props.naming && <p className="px-2.5 py-1 text-xs text-subtle">{t("sidebar.noCollections")}</p>}
        <CollectionTree
          collections={collections}
          current={current}
          onCollection={props.onCollection}
          onMove={props.onMoveCollection}
          onRename={props.onRenameCollection}
          onStyle={(c, anchor) => setStyling({ id: c.id, anchor })}
          onNewInside={props.onNewCollectionInside}
          onShare={props.onShareCollection}
          onDelete={props.onDeleteCollection}
          drop={dropping ? drop : undefined}
          dropping={!!dropping}
          onAddToBundle={props.onAddToBundle}
          onFailed={props.onCollectionFailed}
        />
        {styleDialog}
        {dropping && <NewCollectionTarget hot={sameDrop(dropping.target, { kind: "new" })} />}
        {props.naming && <NameField key={props.naming.suggested} {...props.naming} />}
      </nav>
      </Folding>

      {tags.length > 0 && (
        <>
          <div ref={folds.header("tags")} className="flex items-center pt-[22px] pr-2 pb-1.5 pl-2.5">
            <SectionHeader
              label={dropping && !tagsFolded ? t("sidebar.tagsDrop") : t("sidebar.tags")}
              plain={!!dropping && !tagsFolded}
              count={tags.length}
              folded={tagsFolded}
              controls={tagsId}
              onToggle={() => folds.toggle("tags")}
            />
          </div>
          <Folding id={tagsId} folded={tagsFolded}>
          <div className="flex flex-wrap gap-1.5 px-2 py-2">
            {/* While dragging every tag is a target, not only the first six (sheet 32). */}
            {(allTags || dropping ? tags : tags.slice(0, VISIBLE_TAGS)).map((tag) => {
              const target = drop({ kind: "tag", name: tag.name });
              const look = target
                ? target.hot
                  ? `bg-accent-soft text-on-accent-soft ${hotOutline}`
                  : "text-muted outline-1 -outline-offset-1 outline-faint outline-dashed"
                : filters.tag === tag.name
                  ? "bg-accent-soft text-on-accent-soft"
                  : "text-muted shadow-[inset_0_0_0_1px_var(--np-line)] hover:bg-hover hover:text-ink";
              return (
                <button
                  key={tag.id}
                  type="button"
                  aria-pressed={filters.tag === tag.name}
                  data-drop={target?.attr}
                  onClick={() => props.onTag(tag.name)}
                  onPointerDown={pressRow(() => ({ kind: "tag", name: tag.name, count: tag.count ?? 0 }))}
                  className={`max-w-full truncate rounded-sm px-1.5 py-0.5 text-2xs transition-colors duration-150 ${look}`}
                >
                  {tag.name}
                </button>
              );
            })}
            {tags.length > VISIBLE_TAGS && !dropping && (
              <button
                type="button"
                onClick={() => setAllTags(!allTags)}
                className="px-1 py-0.5 text-2xs text-subtle hover:text-ink"
              >
                {allTags ? t("sidebar.fewerTags") : t("sidebar.moreTags", { count: tags.length - VISIBLE_TAGS })}
              </button>
            )}
          </div>
          </Folding>
        </>
      )}
      </>
      )}

      {/* The card of a dragged row (a portal): in both modes, feeds and tags alike. */}
      {rowStack}

      <div className="sidebar-foot mt-auto flex flex-col gap-0.5 pb-3.5" data-below={below || undefined}>
      {update && <UpdateRow update={update} percent={percent(props.update)} onClick={props.onUpdate} />}
      {props.plan && <PlanRow plan={props.plan} badge={props.badge} onClick={props.plan === "free" ? props.onSupport : props.onPlan} />}
      {capabilities.browser_capture && (
        <NavRow
          icon={<Icon icon={Link} />}
          label={status.label}
          title={status.label}
          onClick={props.onConnect}
          trailing={<Dot color={status.color} className="size-1.5" />}
          plain
          danger={capture?.state === "failing"}
        />
      )}
      <NavRow icon={<Icon icon={Settings} />} label={t("nav.settings")} active={settingsOpen} onClick={props.onSettings} plain />
      </div>
      </div>
      </div>
      </div>
      {!props.collapsed && props.onResizeStart && (
        <div
          role="separator"
          tabIndex={0}
          aria-orientation="vertical"
          aria-label={t("sidebar.resize")}
          aria-valuenow={sidebarWidth}
          aria-valuemin={228}
          aria-valuemax={340}
          data-sidebar-resizer
          data-resizing={props.resizing || undefined}
          onPointerDown={props.onResizeStart}
          onDoubleClick={props.onResizeReset}
          onKeyDown={(e) => {
            if (e.key === "ArrowLeft") {
              e.preventDefault();
              props.onResizeStep?.(-16);
            } else if (e.key === "ArrowRight") {
              e.preventDefault();
              props.onResizeStep?.(16);
            } else if (e.key === "Home") {
              e.preventDefault();
              props.onResizeStep?.(-1000);
            } else if (e.key === "End") {
              e.preventDefault();
              props.onResizeStep?.(1000);
            } else if (e.key === "Enter") {
              e.preventDefault();
              props.onResizeReset?.();
            }
          }}
          className="sidebar-resizer"
        />
      )}
    </aside>
  );
}

/**
 * The header of a section that folds (2026-10-16): a button with the section's
 * name, its count while folded, and a chevron that turns.
 */
function SectionHeader({
  label,
  count,
  folded,
  controls,
  onToggle,
  plain = false,
}: {
  label: string;
  count: number;
  folded: boolean;
  controls: string;
  onToggle: () => void;
  /** «Tags — drop on a tag to add it» while dragging: a sentence, not a capitalised label. */
  plain?: boolean;
}) {
  return (
    <h2 className="flex min-w-0 flex-1">
      <button
        type="button"
        aria-expanded={!folded}
        aria-controls={controls}
        onClick={onToggle}
        className={`-my-1 -ml-1.5 flex min-w-0 items-center gap-1 rounded-sm py-1 pr-1 pl-1.5 text-left text-2xs font-semibold text-subtle transition-colors duration-150 hover:text-ink ${plain ? "" : "tracking-[0.08em] uppercase"}`}
      >
        <span>{label}</span>
        {folded && <span className="font-medium tracking-normal text-faint tabular-nums">{count}</span>}
        <Icon icon={ChevronDown} size={12} strokeWidth={2} className="side-fold-chevron shrink-0 text-faint" />
      </button>
    </h2>
  );
}

/** A section's content that folds to nothing; folded, it takes no focus. */
function Folding({ id, folded, children }: { id: string; folded: boolean; children: ReactNode }) {
  // Open and still, the content may draw outside its box (rings, hints); while it moves it is clipped.
  const [settled, setSettled] = useState(!folded);
  useEffect(() => {
    if (folded) return setSettled(false);
    // Without motion no transition ends.
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) setSettled(true);
  }, [folded]);
  return (
    <div
      id={id}
      className="side-fold"
      data-folded={folded || undefined}
      data-settled={settled || undefined}
      inert={folded}
      onTransitionEnd={(e: TransitionEvent) => e.target === e.currentTarget && !folded && setSettled(true)}
    >
      <div>{children}</div>
    </div>
  );
}

/** A feed's unread count (NP-132): a small well pill, ink on the current row, a quiet 0 when nothing is new. */
function CountPill({ count, current }: { count: number; current: boolean }) {
  if (count === 0) return <span className="w-[18px] text-right text-xs text-subtle">0</span>;
  return (
    <span
      className={`flex h-[18px] min-w-[18px] items-center justify-center rounded-full px-[5px] text-2xs font-semibold tabular-nums ${current ? "bg-ink-btn text-on-ink-btn" : "bg-well text-ink"}`}
    >
      {count}
    </span>
  );
}

/** What the update row and its strip icon say (sheet 42); the hint of the strip carries all of it. */
function updateLabel(t: TFunction, update: Offer, short = false): string {
  switch (update.state) {
    case "available":
      return short ? t("update.available") : t("update.title", { version: update.version });
    case "downloading":
      return t("update.downloading");
    case "installing":
      return t("update.restarting");
    case "failed":
      return t("update.failed");
  }
}

/**
 * «Update available» above the browser status (NP-038, sheet 42): collection blue with a glow that
 * breathes twice when it appears; the download draws a bar along the bottom; a failure is ochre.
 */
function UpdateRow({ update, percent, onClick }: { update: Offer; percent: number | null; onClick: () => void }) {
  const { t } = useTranslation();
  const failed = update.state === "failed";
  const right = update.state === "available" ? update.version : update.state === "downloading" && percent !== null ? `${percent}%` : failed ? t("update.retry") : "";
  return (
    <button
      // A new version breathes again.
      key={update.state === "available" ? update.version : update.state}
      type="button"
      onClick={onClick}
      title={updateLabel(t, update)}
      data-update={update.state}
      className={`relative flex h-8 w-full shrink-0 items-center gap-2.5 overflow-hidden rounded-[9px] px-2.5 text-left text-sm font-semibold ${
        failed
          ? "bg-amber-soft text-on-amber-soft hover:brightness-[0.97]"
          : `bg-update-soft text-on-update-soft hover:brightness-[0.97] ${update.state === "available" ? "animate-update-pulse shadow-[0_0_8px_var(--np-update-glow)]" : ""}`
      }`}
    >
      <span className={`flex shrink-0 ${failed ? "text-amber" : "text-update"}`}>
        <Icon icon={failed ? TriangleAlert : CircleArrowUp} />
      </span>
      <span className="min-w-0 flex-1 truncate">{updateLabel(t, update, true)}</span>
      {right && <span className={`text-xs font-medium ${failed ? "text-amber" : "text-update"}`}>{right}</span>}
      {update.state === "downloading" && (
        <span aria-hidden className="absolute right-2.5 bottom-[3px] left-2.5 h-0.5 overflow-hidden rounded-full bg-update-track">
          <span className="block h-full rounded-full bg-update" style={{ width: `${percent ?? 0}%` }} />
        </span>
      )}
    </button>
  );
}

/**
 * The plan above the browser status (NP-066, sheet 45), quiet and without a fill. Free: an outlined
 * heart in the colour of the season and «Support Koona Pin» in the accent, the title of the dialog it
 * opens; «Free version» is left to the hint, since next to «Support» it did not fit the sidebar in
 * most languages. Supporter: the badge — a filled heart and «Supporter»;
 * it opens the dialog of the plan and its perks. With the badge turned off there, the heart stays
 * plain: the row is still the way to that dialog.
 */
function PlanRow({ plan, badge, onClick }: { plan: "free" | "supporter"; badge: boolean; onClick: () => void }) {
  const { t } = useTranslation();
  const free = plan === "free";
  const filled = !free && badge;
  return (
    <button
      type="button"
      onClick={onClick}
      title={free ? t("supporter.rowHint") : t("supporter.badge")}
      data-plan-row={plan}
      {...(free ? { "data-free-version": true } : {})}
      className="flex h-8 w-full shrink-0 items-center gap-2.5 rounded-[9px] px-2.5 text-left text-sm text-icon transition-colors duration-150 hover:bg-hover"
    >
      <span className={`flex shrink-0 ${free || filled ? "text-season" : ""}`}>
        <Heart size={16} strokeWidth={1.5} fill={filled ? "currentColor" : "none"} aria-hidden />
      </span>
      {free ? (
        <span className="min-w-0 flex-1 truncate font-medium text-accent">{t("supporter.title")}</span>
      ) : (
        <span className="min-w-0 flex-1 truncate">Supporter</span>
      )}
    </button>
  );
}
/** «Новая коллекция из выбранного» as a target (frame 05): a dashed row under the collections. */
function NewCollectionTarget({ hot }: { hot: boolean }) {
  const { t } = useTranslation();
  return (
    <div
      data-drop="new"
      className={`flex min-h-[43px] items-center gap-2.5 rounded-[10px] py-1.5 pr-2.5 pl-[11px] text-xs ${hot ? dropLook({ attr: "new", hot }) : "text-subtle outline-1 -outline-offset-1 outline-faint outline-dashed"}`}
    >
      <Icon icon={Plus} size={12} className="shrink-0" />
      <span>{t("sidebar.dropNewCollection")}</span>
    </div>
  );
}

/** The new collection's row (sheet 27): its dot, the name field in focus with the name selected, the count, keys under it. */
function NameField({ suggested, count, color, onCreate, onCancel }: NewCollectionField) {
  const { t } = useTranslation();
  const [name, setName] = useState(suggested);
  const done = useRef(false);
  const finish = (create: boolean) => {
    if (done.current) return;
    done.current = true;
    if (create && name.trim()) onCreate(name.trim());
    else onCancel();
  };
  return (
    <div className="flex flex-col gap-1 pb-1">
      <form
        className="flex h-8 items-center gap-2.5 rounded-[9px] border-[1.5px] border-accent bg-card pr-2.5 pl-1.5 shadow-[0_0_0_3px_color-mix(in_srgb,var(--np-accent)_25%,transparent)]"
        onSubmit={(e) => {
          e.preventDefault();
          finish(true);
        }}
      >
        <span className="flex size-4 shrink-0 items-center justify-center">
          <Dot color={color} />
        </span>
        <input
          autoFocus
          onFocus={(e) => e.currentTarget.select()}
          aria-label={t("sidebar.newCollectionName")}
          value={name}
          onChange={(e) => setName(e.target.value)}
          onBlur={() => finish(false)}
          onKeyDown={(e) => {
            if (e.key !== "Escape") return;
            e.preventDefault();
            e.stopPropagation();
            finish(false);
          }}
          className="min-w-0 flex-1 bg-transparent text-sm text-ink outline-none selection:bg-accent/20"
        />
        <span className="text-xs text-subtle">{count}</span>
      </form>
      {/* Two keys, each whole: the sidebar is narrower than the line of frame 27 in Russian. */}
      <p className="flex flex-wrap gap-x-1.5 px-2.5 text-2xs text-subtle">
        <span className="whitespace-nowrap">{t("sidebar.newCollectionCreate")}</span>
        <span aria-hidden>·</span>
        <span className="whitespace-nowrap">{t("sidebar.newCollectionCancel")}</span>
      </p>
    </div>
  );
}

/**
 * The mode switch (2.24.0): Bookmarks and Feeds as two tabs in a well under the logo, the chosen one
 * raised; in the narrow strip, one button to the other mode. The Feeds tab has a dot for new posts while
 * Bookmarks is shown. `Ctrl 1` and `Ctrl 2` press them (app/shortcuts.ts); in the tablist ← → Home End
 * move between them as tabs do (2026-11-17), with one tab in the Tab order.
 */
function ModeSwitch({
  mode,
  unread,
  onMode,
  strip = false,
  panel,
}: {
  mode: Mode;
  unread: number;
  onMode: (mode: Mode) => void;
  strip?: boolean;
  /** The id of the mode's sections, the panel the tabs control (`${panel}-${mode}` names each tab). */
  panel?: string;
}) {
  const { t, i18n } = useTranslation();
  const { containerRef, thumbRef, measured } = useSlidingThumb<HTMLDivElement>(
    '[role="tab"][aria-selected="true"]',
    [mode],
    [i18n.language, strip],
  );
  const tabs = [
    { id: "bookmarks" as const, icon: ClipIcon, label: t("nav.all"), key: "1" },
    { id: "feeds" as const, icon: Rss, label: t("feeds.title"), key: "2" },
  ];
  // The 56 px strip of an 800 × 550 window has no room for two: one button goes to the other mode
  // (its icon, a dot for new posts); the sections under it say which mode this is.
  if (strip) {
    const other = tabs.find((tab) => tab.id !== mode)!;
    const waiting = other.id === "feeds" && unread > 0;
    return (
      <div className="mb-2" data-mode-switch={mode}>
        <Hint label={waiting ? `${other.label}: ${t("feeds.newCount", { count: unread })}` : other.label} keys={shortcut(other.key)} side="right">
          <button
            type="button"
            aria-label={other.label}
            aria-keyshortcuts={`Control+${other.key} Meta+${other.key}`}
            data-mode-other={other.id}
            onClick={() => onMode(other.id)}
            className="relative flex size-9 items-center justify-center rounded-[10px] bg-well text-icon transition-colors duration-150 hover:text-ink"
          >
            <Icon icon={other.icon} size={16} />
            {waiting && <span data-mode-new className="absolute top-1.5 right-1.5 size-1.5 rounded-full bg-ink" />}
          </button>
        </Hint>
      </div>
    );
  }
  return (
    <div
      ref={containerRef}
      role="tablist"
      aria-label={t("mode.label")}
      data-mode-switch={mode}
      // The tabs share the well by their labels' length («Bookmarks» is the longer); each sits in its
      // Hint's wrapper, so the wrappers grow and the buttons fill them.
      className="relative mb-2.5 flex shrink-0 gap-0.5 rounded-[10px] bg-well p-[3px] [&>span]:min-w-0 [&>span]:flex-auto"
    >
      <div
        ref={thumbRef}
        aria-hidden="true"
        data-seg-thumb
        className="seg-thumb pointer-events-none absolute top-[3px] bottom-[3px] left-0 rounded-[7px] bg-raised shadow-segment"
      />
      {tabs.map((tab, index) => {
        const on = mode === tab.id;
        const waiting = tab.id === "feeds" && !on && unread > 0;
        return (
          <Hint
            key={tab.id}
            label={waiting ? `${tab.label}: ${t("feeds.newCount", { count: unread })}` : tab.label}
            keys={shortcut(tab.key)}
            side="bottom"
            align={tab.id === "feeds" ? "end" : "center"}
          >
            <button
              type="button"
              role="tab"
              id={panel && `${panel}-${tab.id}`}
              aria-selected={on}
              aria-controls={panel}
              aria-keyshortcuts={`Control+${tab.key} Meta+${tab.key}`}
              tabIndex={on ? 0 : -1}
              onClick={() => onMode(tab.id)}
              onKeyDown={(e) => {
                const to = rovingKey(e, index, tabs.length);
                // Home on the first tab, End on the last: nothing to choose. Choosing the chosen mode
                // would take Settings or Duplicates back to the library (switchMode).
                if (to === null || to === index) return;
                onMode(tabs[to].id);
                e.currentTarget.closest('[role="tablist"]')?.querySelectorAll<HTMLElement>('[role="tab"]')[to]?.focus();
              }}
              className={`relative z-[1] flex h-7 w-full min-w-0 items-center justify-center rounded-[7px] px-2 text-[13px] transition-colors duration-150 ${
                on ? `${measured ? "" : "bg-raised shadow-segment "}font-semibold text-ink` : "font-medium text-muted hover:text-ink"
              }`}
            >
              {/* Text alone: an icon beside «Обележивачи» left no room. The label never moves when the
                  mode changes (2026-11-17): it always takes its semibold width (a hidden semibold copy
                  under it), and the dot sits beside it out of the flow, so neither tab's share of the
                  well depends on which one is chosen. The Feeds label keeps 12 px on each side in both
                  states, counted in its tab's share, and the dot lies in the right one: it never leaves
                  the tab and never cuts «フィード» or «Фидови» short. */}
              <span className={`relative grid min-w-0 text-center ${tab.id === "feeds" ? "px-3" : ""}`}>
                <span aria-hidden className="invisible col-start-1 row-start-1 truncate font-semibold">
                  {tab.label}
                </span>
                <span className="col-start-1 row-start-1 truncate">{tab.label}</span>
                {/* New posts: a dot, as in the strip; the number is in the hint and on Feeds' «All». A count
                    pill left no room for «Обележивачи» or «ブックマーク» beside it. */}
                {waiting && <span data-mode-new className="absolute top-1/2 right-0 size-1.5 -translate-y-1/2 rounded-full bg-ink" />}
              </span>
            </button>
          </Hint>
        );
      })}
    </div>
  );
}

function NavRow({
  icon,
  label,
  count,
  badge,
  active = false,
  onClick,
  title,
  plain = false,
  trailing,
  danger = false,
  drop,
  onPointerDown,
}: {
  icon: ReactNode;
  label: string;
  count?: number;
  /** An accent counter, shown when above zero: bookmarks waiting in the inbox. */
  badge?: number;
  active?: boolean;
  onClick?: () => void;
  title?: string;
  /** Regular weight: collections and the bottom items. */
  plain?: boolean;
  trailing?: ReactNode;
  danger?: boolean;
  /** A drop target while the selection is dragged (NP-030). */
  drop?: Drop;
  onPointerDown?: (e: PointerEvent) => void;
}) {
  const hot = drop?.hot;
  const look = hot
    ? `${dropLook(drop)} ${plain ? "" : "font-medium"}`
    : `${active ? "bg-raised font-semibold shadow-raised" : `${plain ? "" : "font-medium"} hover:bg-hover`} ${danger ? "text-danger" : "text-ink"}`;
  return (
    <button
      type="button"
      onClick={onClick}
      onPointerDown={onPointerDown}
      aria-current={active ? "page" : undefined}
      title={title}
      data-drop={drop?.attr}
      className={`flex h-8 w-full shrink-0 items-center gap-2.5 rounded-[9px] px-2.5 text-left text-sm transition-[background-color,color,box-shadow] duration-150 ${look}`}
    >
      <span className={`flex shrink-0 ${hot ? (drop.danger ? "text-danger" : "") : active ? "text-accent" : "text-icon"}`}>{icon}</span>
      <FadeLabel text={label} />
      {count !== undefined && (
        <span className={`text-xs font-normal ${hot ? (drop.danger ? "text-danger" : "text-accent-muted") : "text-subtle"}`}>{count}</span>
      )}
      {!!badge && (
        <span className="flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-accent px-[7px] text-2xs font-semibold text-on-accent">
          {badge}
        </span>
      )}
      {trailing}
    </button>
  );
}

function StripButton({
  label,
  children,
  active = false,
  onClick,
  drop,
  onPointerDown,
  onKeyDown,
  collection = false,
}: {
  label: string;
  children: ReactNode;
  active?: boolean;
  onClick?: () => void;
  /** Collections and «Корзина» are drop targets in the strip too (sheet 32). */
  drop?: Drop;
  onPointerDown?: (e: PointerEvent) => void;
  onKeyDown?: (e: KeyboardEvent) => void;
  /** A collection's dot, moved by a drag and `Alt ↑` / `Alt ↓` (NP-114). */
  collection?: boolean;
}) {
  const look = drop?.hot
    ? `${dropLook(drop)} ${drop.danger ? "text-danger" : "text-icon"}`
    : active
      ? "bg-raised text-accent shadow-raised"
      : "text-icon hover:bg-hover";
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-current={active ? "page" : undefined}
      aria-keyshortcuts={collection ? "Alt+ArrowUp Alt+ArrowDown" : undefined}
      data-collection={collection || undefined}
      onClick={onClick}
      onPointerDown={onPointerDown}
      onKeyDown={onKeyDown}
      data-drop={drop?.attr}
      className={`flex h-8 w-9 shrink-0 items-center justify-center rounded-[9px] transition-[background-color,color,box-shadow] duration-150 ${look}`}
    >
      {children}
    </button>
  );
}
