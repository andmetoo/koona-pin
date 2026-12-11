import { createContext, KeyboardEvent as ReactKeyboardEvent, ReactNode, RefObject, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { pageScrollInset, toolbarEndInset } from "../shell/PageTitle";
import { ArrowUpRight, BookOpen, BookX, Check, ChevronDown, LucideIcon, Menu as MenuIcon, PanelLeft } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Bookmark, Collection, OfflineCopy } from "../../types";
import { api } from "../../services/api";
import { composing } from "../../services/ime";
import { deleteKey, keyIs, shortcut } from "../../services/keys";
import { Article, cachedArticle, knownMinutes } from "../../services/reader";
import { useReadingList } from "../../hooks/useReadingList";
import { useReadingProgress } from "../../hooks/useReadingProgress";
import { Icon } from "../icons";
import { Button } from "../ui/Button";
import { Hint, Kbd } from "../ui/Hint";
import { Menu } from "../ui/Menu";
import { ReaderChoice, ReaderLook, readerStyle } from "../../services/readerLook";
import { AaButton } from "./AaPanel";
import { ArticleStatus, ArticleView, isNetworkFailure, OfflineBanner } from "./ArticleView";
import { BookmarkContext, OfflineCard, QuietChecking, WebPageCard } from "./BookmarkCardHeader";
import { OfflineButton, useOfflineCopies } from "./OfflineButton";

/** What the queue reads: Reading (the default) or the section the library shows. */
export type ReadingSource = "reading" | "section";

/** The current section of the library as the queue reads it: its name and loaded bookmarks. */
export interface SectionQueue {
  name: string;
  /** The section is Reading itself: the switch has nothing to offer. */
  reading: boolean;
  /** The trash is never read as a queue. */
  available: boolean;
  items: Bookmark[];
  hasMore: boolean;
  onMore: () => void;
}

/** The drop spreads over 260 ms (Р-69 point 1 said ≈ 200; the owner asked for a little slower,
 *  2026-10-15, then not as slow as 320); with reduced motion the mode fades in 150 ms. */
const DROP_MS = 260;
const FADE_MS = 150;
/** Close to the end of a section's loaded bookmarks the next page is asked for. */
const MORE_AHEAD = 3;


/**
 * The reading mode (NP-122, Р-69 point 1, frames B1–B9): the queue on the left,
 * the article in a column of 640 px, «Open in browser ↗» and «Read» on top, a
 * progress line. It drops from the toolbar's «Read» as a circle in the mode's
 * colour and folds back into it. `J`/`K` go through the queue, `O` opens the
 * page in the browser, `Esc` goes to the queue and from there to the library,
 * which waits underneath as it was. `Tab` goes between the queue and the article
 * (issue #319): the queue is one stop, its arrows pick the article to read, and
 * the article takes the arrows, Space and Page Down for scrolling; the toolbar
 * comes after the article. An article that cannot be shown leaves a
 * card with the browser, the next one, «Mark as read» and «Remove», never an
 * empty column. `⌫` or `Del` takes the current article out of Reading and goes
 * on as `J` does (#319); Ctrl Z, which App keeps, brings it back. «Save offline»
 * keeps the article on this computer (NP-126): a bookmark with a copy opens from
 * it, and without a connection a line under the bar says so.
 */
export function ReadingMode({
  narrow,
  collections,
  origin,
  source: initialSource,
  start,
  section,
  onOpen,
  onMarkRead,
  onRemove,
  onClose,
  onCovers,
  onSaveOffline,
  onRemoveOffline,
  look,
  aa,
  windowBar,
  sidebarCollapsed = false,
  onToggleSidebar,
}: {
  /** How reading looks (NP-124): the theme, font, size and column of the Aa panel. */
  look: ReaderLook;
  /** The desktop's window bar above the article, as above the library; none on a phone (NP-072a). */
  windowBar?: ReactNode;
  /** Mirrors desktop sidebar collapse state so entering ReadingMode from collapsed sidebar feels seamless. */
  sidebarCollapsed?: boolean;
  onToggleSidebar?: () => void;
  aa: {
    choice: ReaderChoice;
    unlocked: boolean;
    onChoice: (choice: ReaderChoice) => void;
    onLocked: (wish: Pick<ReaderChoice, "theme">) => void;
    onSupporter: () => void;
  };
  narrow: boolean;
  /** Library collections for resolving the bookmark's collection badge. */
  collections: Collection[];
  /** Where the drop starts and folds back: the centre of the toolbar's «Read». */
  origin: () => { x: number; y: number } | null;
  source: ReadingSource;
  /** The bookmark to begin with (a link followed into the mode); otherwise the first unread one. */
  start: number | null;
  section: SectionQueue;
  onOpen: (url: string) => void;
  onMarkRead: (bookmark: Bookmark) => void;
  /** Out of Reading, with «Undo» in the notice; the bookmark stays in the library. */
  onRemove: (bookmark: Bookmark) => void;
  /** The mode folded back: the library takes over. */
  onClose: () => void;
  /**
   * The mode covers the whole window (after the drop in) or no longer does (as it folds
   * back): the library under it may stop painting. WKWebView on macOS draws a scroll
   * container's scrollbar above any fixed layer, whatever its z-index.
   */
  onCovers?: (covers: boolean) => void;
  /** An offline copy of the article on screen, or of the page read now when there is none (NP-126); `quiet`: no notice. */
  onSaveOffline: (bookmark: Bookmark, article?: Article, quiet?: boolean) => Promise<OfflineCopy | null>;
  onRemoveOffline: (bookmark: Bookmark) => Promise<boolean>;
}) {
  const { t } = useTranslation();
  const layer = useRef<HTMLDivElement>(null);
  /** The article's focus waiting for the next frame: a key that moves focus first cancels it. */
  const articleFocus = useRef(0);
  const queueRef = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const [scrolled, setScrolled] = useState(false);
  const [source, setSource] = useState<ReadingSource>(section.reading ? "section" : section.available ? initialSource : "reading");
  const reading = useReadingList(source === "reading");
  const live = source === "reading" ? reading.items : section.items;
  /** The order the queue had when it was opened: an article read meanwhile does not jump to the bottom. */
  const [order, setOrder] = useState<number[] | null>(null);
  const [currentId, setCurrentId] = useState<number | null>(null);
  const lastIndex = useRef(0);
  const [status, setStatus] = useState<{ id: number; status: ArticleStatus } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [queueOpen, setQueueOpen] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [online, setOnline] = useState(() => navigator.onLine);
  /** «Try live page»: the page itself, not the offline copy, until another article shows. */
  const [livePage, setLivePage] = useState(false);
  /** «Save articles I open in Reading» of Settings → Reading. */
  const [autoSave, setAutoSave] = useState(false);
  useEffect(() => {
    void api.getAppSettings().then((settings) => setAutoSave(settings.reading_save_offline), () => {});
  }, []);

  const items = useMemo(() => {
    if (!live || !order) return null;
    const byId = new Map(live.map((b) => [b.id, b]));
    const known = new Set(order);
    return [...order.flatMap((id) => byId.get(id) ?? []), ...live.filter((b) => !known.has(b.id))];
  }, [live, order]);

  useEffect(() => {
    if (live && order === null) setOrder(live.map((b) => b.id));
  }, [live, order]);

  // The first one to read, and a new current one when the current left the queue (removed elsewhere).
  useEffect(() => {
    if (!items || (currentId !== null && items.some((b) => b.id === currentId))) return;
    if (!items.length) return setCurrentId(null);
    if (currentId === null) {
      const first = items.find((b) => b.id === start) ?? (source === "reading" ? items.find((b) => !b.read_at) : null) ?? items[0];
      setCurrentId(first.id);
    } else setCurrentId(items[Math.min(lastIndex.current, items.length - 1)].id);
  }, [items, currentId, start, source]);

  const index = items && currentId !== null ? items.findIndex((b) => b.id === currentId) : -1;
  if (index >= 0) lastIndex.current = index;
  const current = index >= 0 ? items![index] : null;
  useEffect(() => {
    setScrolled(false);
  }, [current?.id]);
  const next = items && index >= 0 ? (items[index + 1] ?? null) : null;
  const previous = items && index > 0 ? items[index - 1] : null;

  // The section's queue reads on as it nears the end of what the library has loaded.
  useEffect(() => {
    if (source === "section" && items && index >= items.length - MORE_AHEAD && section.hasMore) section.onMore();
  }, [source, index, items, section]);

  useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);
  const currentStatus = current && status?.id === current.id ? status.status : null;
  const failed = currentStatus?.kind === "failed" ? currentStatus.failure : undefined;
  const offline = failed !== undefined && !online && (failed === null || isNetworkFailure(failed));
  const offlineBannerShown = !online && currentStatus?.kind === "article" && !!currentStatus.offlineAt;
  // Back online: the page that could not load is asked for again by itself.
  useEffect(() => {
    if (online && currentStatus?.kind === "failed" && (currentStatus.failure === null || isNetworkFailure(currentStatus.failure))) setAttempt((n) => n + 1);
    // Only the change of the connection, not every failure.
  }, [online]);

  // The next article is read ahead once the current one has settled, so `J` shows it at once
  // (owner, 2026-10-15): only the next one, never the whole queue, and only while the mode is open.
  // One with an offline copy opens from it: nothing to read ahead.
  const settled = currentStatus !== null && currentStatus.kind !== "loading";
  useEffect(() => {
    if (settled && next && !next.offline_at && online) void cachedArticle(next.url).catch(() => {});
  }, [settled, next?.url, next?.offline_at, online]);

  const { offlineAt, saving, save: saveCopy, remove: removeCopy } = useOfflineCopies({
    onSave: onSaveOffline,
    onRemove: onRemoveOffline,
    reset: live,
    onUpdated: () => {
      setLivePage(false);
      setAttempt((n) => n + 1);
    },
  });
  // «Save articles I open in Reading»: an article of Reading read from its page keeps a copy, once.
  const autoSaved = useRef(new Set<number>());
  const shownArticle = currentStatus?.kind === "article" ? currentStatus : null;
  useEffect(() => {
    if (!autoSave || !current || !shownArticle || shownArticle.offlineAt || !current.reading_at || offlineAt(current)) return;
    if (autoSaved.current.has(current.id)) return;
    autoSaved.current.add(current.id);
    void saveCopy(current, shownArticle.article, true);
  }, [autoSave, current?.id, shownArticle]);

  const show = useCallback((id: number, focus: "article" | "queue" = "article") => {
    setCurrentId(id);
    setAttempt(0);
    setLivePage(false);
    if (focus === "queue") {
      const item = queueRef.current?.querySelector<HTMLElement>(`[data-queue-item="${id}"]`);
      item?.focus({ preventScroll: true });
      // WebKit's focus() does not bring a row of the queue's own scroller into view (#319).
      item?.scrollIntoView({ block: "nearest" });
    }
    else if (focus === "article") {
      setQueueOpen(false);
      cancelAnimationFrame(articleFocus.current);
      articleFocus.current = requestAnimationFrame(() => quietFocus(scroller.current));
    }
  }, []);

  // The drop: a circle from the toolbar's «Read» to the farthest corner; a fade with reduced motion.
  const drop = useCallback(
    (direction: "in" | "out", done?: () => void) => {
      const element = layer.current;
      if (!element || typeof element.animate !== "function") return done?.();
      const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
      element.dataset.drop = reduce ? "fade" : "circle";
      let frames: Keyframe[];
      if (reduce) frames = [{ opacity: 0 }, { opacity: 1 }];
      else {
        const { innerWidth: w, innerHeight: h } = window;
        const { x, y } = origin() ?? { x: w - 60, y: 40 };
        const radius = Math.ceil(Math.hypot(Math.max(x, w - x), Math.max(y, h - y)));
        frames = [{ clipPath: `circle(0px at ${x}px ${y}px)` }, { clipPath: `circle(${radius}px at ${x}px ${y}px)` }];
      }
      if (direction === "out") frames.reverse();
      const animation = element.animate(frames, {
        duration: reduce ? FADE_MS : DROP_MS,
        easing: reduce ? "linear" : direction === "in" ? "cubic-bezier(0, 0, 0.2, 1)" : "cubic-bezier(0.4, 0, 1, 1)",
        fill: direction === "out" ? "forwards" : "none",
      });
      if (done) animation.onfinish = () => done();
      return animation;
    },
    [origin],
  );
  useLayoutEffect(() => {
    let alive = true;
    const animation = drop("in", () => {
      if (alive) onCovers?.(true);
    });
    quietFocus(scroller.current);
    return () => {
      alive = false;
      animation?.cancel();
    };
  }, []);
  const leave = useCallback(() => {
    if (leaving) return;
    setLeaving(true);
    onCovers?.(false);
    drop("out", onClose);
  }, [leaving, drop, onClose, onCovers]);

  // At once when the queue is on screen, so the next key already lands in it; a narrow window opens it first.
  const focusQueue = () => {
    // Esc right after J/K: the article must not take focus back a frame later.
    cancelAnimationFrame(articleFocus.current);
    const focus = () => {
      const list = queueRef.current;
      (list?.querySelector<HTMLElement>("[aria-selected=true]") ?? list?.querySelector<HTMLElement>("[data-queue-item], button"))?.focus();
    };
    if (queueRef.current) return focus();
    setQueueOpen(true);
    requestAnimationFrame(focus);
  };

  /** Taken out of Reading and still in the queue until Reading is read again (a quarter second). */
  const removed = useRef(new Set<number>());
  useEffect(() => removed.current.clear(), [live]);
  /** Out of Reading, then on as «Next» goes; the last one leaves its place to the one before. */
  const remove = (b: Bookmark, focus: "article" | "queue" = "article") => {
    onRemove(b);
    if (!items) return;
    // Reading's queue loses it: the next one still there, else the one before, the focus going with it.
    // A section's queue keeps it, so on as J goes.
    if (source === "reading") removed.current.add(b.id);
    const stays = (item: Bookmark) => !removed.current.has(item.id);
    const at = items.findIndex((item) => item.id === b.id);
    const to = items.slice(at + 1).find(stays) ?? (source === "reading" ? items.slice(0, Math.max(0, at)).reverse().find(stays) : undefined);
    if (to) show(to.id, focus);
  };

  const queuePinned = !narrow && !sidebarCollapsed;
  const latest = useRef({ current, next, previous, leave, focusQueue, show, queueOpen, narrow, sidebarCollapsed: !!sidebarCollapsed, onOpen, leaving, remove });
  latest.current = { current, next, previous, leave, focusQueue, show, queueOpen, narrow, sidebarCollapsed: !!sidebarCollapsed, onOpen, leaving, remove };
  useLayoutEffect(() => {
    if (!narrow) setQueueOpen(false);
    if (!narrow && sidebarCollapsed) {
      const active = document.activeElement;
      if (!active || active === document.body || queueRef.current?.contains(active)) {
        quietFocus(scroller.current);
      }
    }
  }, [narrow, sidebarCollapsed]);
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      const s = latest.current;
      if (composing(e) || e.defaultPrevented || s.leaving) return;
      // A menu open in the mode (the source switch) or a dialog over it (Ctrl N) takes its own keys.
      if (document.querySelector("[data-menu], dialog[open]")) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const target = e.target as HTMLElement;
      if (target.closest?.("input, textarea, [contenteditable=true]")) return;
      const inQueue = !!queueRef.current?.contains(target);
      if (e.key === "Escape") {
        e.preventDefault();
        if (inQueue || s.queueOpen || (!s.narrow && s.sidebarCollapsed)) s.leave();
        else s.focusQueue();
        return;
      }
      if (e.repeat && !(keyIs(e, "j") || keyIs(e, "k"))) return;
      const focus = inQueue ? "queue" : "article";
      if (keyIs(e, "j") && s.next) {
        e.preventDefault();
        s.show(s.next.id, focus);
      } else if (keyIs(e, "k") && s.previous) {
        e.preventDefault();
        s.show(s.previous.id, focus);
      } else if (keyIs(e, "o") && s.current) {
        e.preventDefault();
        s.onOpen(s.current.url);
      } else if ((e.key === "Backspace" || e.key === "Delete") && !e.shiftKey && s.current?.reading_at) {
        // ⌫ on a Mac's keyboard, Del elsewhere: the current article out of Reading (#319).
        e.preventDefault();
        s.remove(s.current, focus);
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, []);

  const unread = items?.filter((b) => !b.read_at) ?? [];
  const queue = (
    <Queue
      ref={queueRef}
      items={items}
      current={current}
      status={currentStatus}
      offline={offline}
      unread={unread.length}
      source={source}
      section={section}
      onSource={(next) => {
        if (next === source) return;
        setSource(next);
        setOrder(null);
        setCurrentId(null);
        setLivePage(false);
        lastIndex.current = 0;
      }}
      onPick={(id) => show(id)}
      onMove={(id) => show(id, "queue")}
      onCollapse={!narrow ? onToggleSidebar : undefined}
      onArticle={() => {
        // Tab from the queue: the article, also from the narrow window's queue, which closes.
        setQueueOpen(false);
        cancelAnimationFrame(articleFocus.current);
        scroller.current?.focus({ preventScroll: true });
      }}
    />
  );
  const empty = items !== null && items.length === 0;

  return (
    <div
      ref={layer}
      data-reading-mode
      role="region"
      aria-label={t("readingMode.label")}
      data-reader-look={look.theme}
      data-reader-font={look.font}
      style={readerStyle(look)}
      className="reading-mode fixed inset-0 z-40 flex flex-col bg-read text-read-text"
    >
      {/* A frameless window keeps its controls integrated on the top-right 52 px strip, or full-width above on left-button Linux. */}
      {windowBar}
      <div className="relative flex min-h-0 flex-1">
      {!narrow && (
        <div
          data-reading-queue-shell
          data-collapsed={sidebarCollapsed || undefined}
          aria-hidden={sidebarCollapsed || undefined}
          inert={sidebarCollapsed || undefined}
          style={{ width: sidebarCollapsed ? 0 : "clamp(228px, var(--sidebar-w, 240px), 340px)" }}
          className="reading-queue-shell flex h-full shrink-0 overflow-hidden"
        >
          {queue}
        </div>
      )}
      <div className="relative flex min-w-0 flex-1 flex-col">
        <div className="relative flex min-h-0 flex-1 flex-col">
        {current && (
          <ProgressLine key={current.id} bookmark={current} status={currentStatus} scroller={scroller} />
        )}
        {/* A stop for Tab with a ring of its own: the arrows, Space and Page Down scroll it. */}
        <div
          ref={scroller}
          tabIndex={0}
          role={current ? "region" : undefined}
          aria-label={current ? current.title || current.url : undefined}
          data-reader-scroll
          onScroll={(e) => setScrolled(e.currentTarget.scrollTop > 4)}
          onKeyDown={(e) => {
            // Shift+Tab from the article: the queue when it is on screen, past the window's own buttons.
            if (e.key !== "Tab" || !e.shiftKey || e.target !== e.currentTarget || !queuePinned || !queueRef.current) return;
            e.preventDefault();
            focusQueue();
          }}
          className={`min-h-0 flex-1 overflow-y-auto pane-scroll outline-offset-[-2px] ${pageScrollInset(narrow)} ${offlineBannerShown ? "scroll-pt-4 pt-5" : narrow ? "scroll-pt-[64px] pt-[68px]" : "scroll-pt-[68px] pt-[76px]"} pb-24`}
        >
          {current ? (
            <ArticleView
              key={current.id}
              url={current.url}
              title={current.title || current.url}
              domain={current.domain}
              saved={current.created_at}
              bookmarkId={current.id}
              offlineAt={offlineAt(current)}
              live={livePage}
              attempt={attempt}
              fallbackDescription={current.description}
              intro={<BookmarkContext bookmark={current} collections={collections} />}
              loadingView={<QuietChecking />}
              renderFailureInArticle
              onOpen={onOpen}
              onStatus={(next) => setStatus({ id: current.id, status: next })}
              onReady={() => restore(scroller, current)}
              failure={(failure) =>
                !online && (failure === null || isNetworkFailure(failure)) ? (
                  <OfflineCard
                    domain={current.domain}
                    title={t("readingMode.offlineTitle")}
                    text={t("readingMode.offlineText", { site: current.domain })}
                    actions={
                      <div data-reader-actions className="flex items-center gap-2.5">
                        <Button variant="primary" size="lg" onClick={() => setAttempt((n) => n + 1)}>
                          {t("common.retry")}
                        </Button>
                      </div>
                    }
                  />
                ) : online && isNetworkFailure(failure) ? (
                  <OfflineCard
                    domain={current.domain}
                    title={t("reader.failure.title")}
                    text={failure?.reason === "timeout" ? t("reader.failure.timeout") : t("reader.failure.network")}
                    actions={
                      <div data-reader-actions className="flex flex-wrap items-center gap-2.5">
                        <Button variant="primary" size="lg" onClick={() => setAttempt((n) => n + 1)}>
                          {t("common.retry")}
                        </Button>
                        <Button variant="outline" size="lg" onClick={() => onOpen(current.url)} className="bg-read-card text-read-text">
                          {t("reader.openInBrowser")}
                          <Icon icon={ArrowUpRight} size={13} />
                        </Button>
                      </div>
                    }
                  />
                ) : (
                  <WebPageCard
                    bookmark={current}
                    hint={t("reader.webpageQueueHint")}
                    dataFailureAttr="failed"
                    actions={
                      <ActionRow resetKey={current.id}>
                        <Button variant="primary" size="lg" onClick={() => onOpen(current.url)}>
                          {t("reader.openInBrowser")}
                          <Icon icon={ArrowUpRight} size={13} />
                        </Button>
                        {next && (
                          <Button variant="outline" size="lg" onClick={() => show(next.id)} className="bg-read text-read-text">
                            {t("readingMode.next")}
                            <Kbd className="bg-transparent text-read-muted">J</Kbd>
                          </Button>
                        )}
                        {!current.read_at && (
                          <Quiet
                            icon={Check}
                            label={t("readingMode.markRead")}
                            onClick={() => {
                              onMarkRead(current);
                              if (next) show(next.id);
                            }}
                          />
                        )}
                        {/* Quiet, not red: Ctrl Z takes it back, and the bookmark stays in the library. */}
                        {current.reading_at && (
                          <Quiet
                            icon={BookX}
                            label={t("readingMode.remove")}
                            name={t("card.fromReading")}
                            keys={deleteKey()}
                            keyshortcuts="Backspace Delete"
                            onClick={() => remove(current)}
                          />
                        )}
                      </ActionRow>
                    }
                  />
                )
              }
            />
          ) : (
            empty && (
              <div data-reading-empty className="mx-auto flex max-w-[400px] flex-col items-center pt-[calc(18vh)] text-center">
                <Icon icon={BookOpen} size={32} strokeWidth={1.25} className="text-read-muted" />
                <h2 className="read-serif mt-6 text-[30px] leading-[38px] font-semibold text-read-ink">
                  {source === "reading" ? t("readingMode.empty") : t("readingMode.emptySection", { section: section.name })}
                </h2>
                {source === "reading" && <p className="mt-3 text-sm text-read-text/80">{t("readingMode.emptyHint")}</p>}
                <Button variant="outline" size="lg" onClick={leave} className="mt-5 bg-read-card text-read-text">
                  {t("readingMode.back")}
                </Button>
              </div>
            )
          )}
        </div>
        {/* After the article in the document, above it on screen: Tab goes from the queue straight
            to the article (issue #319), then on through its links to these buttons. The bar is glass
            laid over the article, which starts below it and scrolls under it (2026-10-16). */}
        <div
          data-scrolled={scrolled || undefined}
          className={`toolbar-glass absolute inset-x-0 top-0 z-[5] flex h-[52px] items-start gap-2 pt-[9px] ${narrow ? "mac-lights-gap pl-4" : `${sidebarCollapsed ? "mac-lights-gap " : ""}pl-8`} ${toolbarEndInset(narrow, true)}`}
          data-tauri-drag-region
        >
          {narrow && !empty && (
            <Button
              variant="outline"
              size="lg"
              aria-expanded={queueOpen}
              onClick={() => (queueOpen ? setQueueOpen(false) : focusQueue())}
              className="text-read-text"
            >
              <Icon icon={MenuIcon} size={14} />
              {t("readingMode.queueButton", { count: unread.length })}
            </Button>
          )}
          {!narrow && sidebarCollapsed && onToggleSidebar && (
            <Hint label={t("sidebar.expand")} keys={shortcut("\\")} align="start">
              <button
                type="button"
                data-reading-queue-toggle="expand"
                aria-label={t("sidebar.expand")}
                onClick={() => {
                  onToggleSidebar();
                  quietFocus(scroller.current);
                }}
                className="mt-px flex size-8 shrink-0 items-center justify-center rounded-[9px] text-read-muted transition-colors duration-150 hover:bg-read-track hover:text-read-ink"
              >
                <Icon icon={PanelLeft} size={16} />
              </button>
            </Hint>
          )}
          <span className="flex-1 self-stretch" data-tauri-drag-region />
          {/* «Save offline» left of Aa (NP-126, frames O3 and O4). */}
          {current && (
            <OfflineButton
              saved={!!offlineAt(current)}
              busy={saving === current.id}
              narrow={narrow}
              disabled={currentStatus?.kind !== "article"}
              onSave={() => currentStatus?.kind === "article" && void saveCopy(current, currentStatus.article)}
              onUpdate={() => void saveCopy(current)}
              onRemove={() => void removeCopy(current)}
            />
          )}
          {/* The Aa panel (NP-124, frame B8): size, column, theme, font. */}
          <AaButton choice={aa.choice} look={look} unlocked={aa.unlocked} narrow={narrow} onChoice={aa.onChoice} onLocked={aa.onLocked} onSupporter={aa.onSupporter} />
          {current &&
            (narrow ? (
              <Hint label={t("reader.openInBrowser")}>
                <button
                  type="button"
                  aria-label={t("reader.openInBrowser")}
                  onClick={() => onOpen(current.url)}
                  className="flex size-[34px] items-center justify-center rounded-lg border border-read-border text-read-text transition-colors duration-150 hover:bg-read-track"
                >
                  <Icon icon={ArrowUpRight} size={15} />
                </button>
              </Hint>
            ) : (
              <Button variant="outline" size="lg" onClick={() => onOpen(current.url)} className="rounded-lg text-read-text">
                {t("reader.openInBrowser")}
                <Icon icon={ArrowUpRight} size={13} />
              </Button>
            ))}
          {/* The toolbar's «Read» in the same place and size, pressed (owner, 2026-10-15): opening
              the mode moves nothing under the pointer; in a narrow window the book alone with its hint. */}
          <Hint label={t("readingMode.read")} show={narrow}>
            <Button
              variant="outline"
              size="lg"
              aria-pressed
              aria-label={narrow ? t("readingMode.read") : undefined}
              onClick={leave}
              className={`rounded-lg bg-read-track text-ink ${narrow ? "w-[34px] !px-0" : "ml-6"}`}
            >
              <Icon icon={BookOpen} size={15} className="shrink-0" />
              {!narrow && t("readingMode.read")}
            </Button>
          </Hint>
        </div>
        {/* Under the bar (frame O4): no connection, and the offline copy is what shows. */}
        {offlineBannerShown && (
          <OfflineBanner
            savedAt={offlineAt(current!) ?? currentStatus.offlineAt!}
            className="order-first mt-[52px]"
            onLive={() => {
              setLivePage(true);
              setAttempt((n) => n + 1);
            }}
          />
        )}
        </div>
      </div>
      </div>
      {narrow && queueOpen && (
        <div className="absolute inset-0 z-10 flex">
          <div className="flex h-full animate-appear shadow-menu">{queue}</div>
          <button type="button" aria-label={t("common.close")} tabIndex={-1} className="flex-1 bg-scrim" onClick={() => setQueueOpen(false)} />
        </div>
      )}
    </div>
  );
}

/** Where reading stopped: the article, once on the page, scrolls there. */
function restore(scroller: RefObject<HTMLDivElement | null>, b: Bookmark) {
  const element = scroller.current;
  if (element && b.reading_progress > 0 && b.reading_progress < 1)
    element.scrollTo({ top: b.reading_progress * (element.scrollHeight - element.clientHeight) });
}

/**
 * The line along the top of the article (frame B3): how far it is read, saved
 * through `useReadingProgress`; a running segment while the page loads (B4).
 */
function ProgressLine({ bookmark, status, scroller }: { bookmark: Bookmark; status: ArticleStatus | null; scroller: RefObject<HTMLDivElement | null> }) {
  const loading = status === null || status.kind === "loading";
  const isArticle = status?.kind === "article";
  const [ready, setReady] = useState(false);
  // The article is on the page and scrolled where reading stopped: from here on scrolling counts.
  useEffect(() => {
    if (!isArticle) return setReady(false);
    const frame = requestAnimationFrame(() => setReady(true));
    return () => cancelAnimationFrame(frame);
  }, [isArticle]);
  useLayoutEffect(() => {
    scroller.current?.scrollTo({ top: 0 });
  }, [bookmark.id]);
  const progress = useReadingProgress(bookmark, scroller, ready);
  return (
    <div aria-hidden className="absolute inset-x-0 top-0 z-10 h-[3px] overflow-hidden bg-read-track">
      {status?.kind === "failed" ? null : loading ? (
        <div data-reading-running className="read-running h-full w-1/5 bg-accent/70" />
      ) : (
        <div data-reading-progress className="h-full bg-accent" style={{ width: `${Math.round(progress * 100)}%` }} />
      )}
    </div>
  );
}

/** The card's actions do not fit one row in words: the quiet ones show their icons. */
const IconsOnly = createContext(false);

/**
 * Single-row action container for web-page cards in ReadingMode: when words do not fit on
 * one row, quiet buttons collapse to icons with hints, re-measured on width changes.
 */
function ActionRow({ resetKey, children }: { resetKey: number; children: ReactNode }) {
  const row = useRef<HTMLDivElement>(null);
  const [icons, setIcons] = useState(false);
  useEffect(() => setIcons(false), [resetKey]);
  useEffect(() => {
    const element = row.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    let width = element.clientWidth;
    const observer = new ResizeObserver(() => {
      if (element.clientWidth === width) return;
      width = element.clientWidth;
      setIcons(false);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    const element = row.current;
    if (element && !icons && element.scrollWidth > element.clientWidth) setIcons(true);
  });
  return (
    <div ref={row} data-reader-actions className="flex items-center gap-2.5">
      <IconsOnly.Provider value={icons}>{children}</IconsOnly.Provider>
    </div>
  );
}

/**
 * A quiet action of the card, as «Mark as read» is drawn: its words and key,
 * or, in a row too narrow for them, its icon with words and key in the hint.
 * `name`, when given, is the whole name the short label stands for.
 */
function Quiet({ icon, label, name, keys, keyshortcuts, onClick }: { icon: LucideIcon; label: string; name?: string; keys?: string; keyshortcuts?: string; onClick: () => void }) {
  const icons = useContext(IconsOnly);
  return (
    <Hint label={name ?? label} keys={icons ? keys : undefined} show={icons || !!name}>
      <Button
        variant="ghost"
        size="lg"
        aria-label={icons ? (name ?? label) : name}
        aria-keyshortcuts={keyshortcuts}
        onClick={onClick}
        // Without a border a quiet button needs less room around its words: the four fit 560 px in English.
        className={`text-read-text ${icons ? "w-[34px] !px-0" : "!px-2.5"}`}
      >
        {icons ? <Icon icon={icon} size={15} /> : label}
        {!icons && keys && <Kbd className="bg-transparent text-read-muted">{keys}</Kbd>}
      </Button>
    </Hint>
  );
}

/**
 * The queue (frame B3): what reads next, a switch between Reading and the
 * library's section, each item with its site, minutes and progress, the read
 * ones dimmed. A list box with one stop for Tab (the current item): `↑`/`↓`,
 * `Home`/`End` pick the article and show it while the queue keeps focus;
 * `Enter` reads it and `Tab` goes to the article (issue #319).
 */
const Queue = function Queue({
  ref,
  items,
  current,
  status,
  offline,
  unread,
  source,
  section,
  onSource,
  onPick,
  onMove,
  onCollapse,
  onArticle,
}: {
  ref: RefObject<HTMLDivElement | null>;
  items: Bookmark[] | null;
  current: Bookmark | null;
  status: ArticleStatus | null;
  offline: boolean;
  unread: number;
  source: ReadingSource;
  section: SectionQueue;
  onSource: (source: ReadingSource) => void;
  /** Read it: the article takes focus. */
  onPick: (id: number) => void;
  /** Show it: the queue keeps focus. */
  onMove: (id: number) => void;
  /** Collapse the desktop queue rail. */
  onCollapse?: () => void;
  /** Tab from the queue's item: the article takes focus. */
  onArticle: () => void;
}) {
  const { t } = useTranslation();
  const switcher = useRef<HTMLButtonElement>(null);
  const [menu, setMenu] = useState<DOMRect | null>(null);
  const name = source === "reading" ? t("nav.reading") : section.name;
  const switchable = !section.reading && section.available;
  const read = (items?.length ?? 0) - unread;
  const minutes = items?.filter((b) => !b.read_at).map((b) => knownMinutes(b.url));
  const allKnown = !!minutes?.length && minutes.every((m) => m !== null);
  const summary = !items
    ? ""
    : items.length === 0
      ? t("readingMode.nothing")
      : [
          t("readingMode.toRead", { count: unread }),
          allKnown && t("readingMode.about", { count: minutes!.reduce((sum, m) => sum + m!, 0) }),
          read > 0 && t("readingMode.readCount", { count: read }),
        ]
          .filter(Boolean)
          .join(" · ");

  const onKeyDown = (e: ReactKeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === "Tab") {
      if (e.shiftKey || !(e.target as HTMLElement).closest("[data-queue-item]")) return;
      e.preventDefault();
      return onArticle();
    }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp" && e.key !== "Home" && e.key !== "End") return;
    if (!items) return;
    const at = items.findIndex((b) => String(b.id) === (e.target as HTMLElement).dataset.queueItem);
    if (at < 0) return;
    e.preventDefault();
    const to = e.key === "Home" ? 0 : e.key === "End" ? items.length - 1 : at + (e.key === "ArrowDown" ? 1 : -1);
    const item = items[Math.max(0, Math.min(items.length - 1, to))];
    if (item.id !== items[at].id) onMove(item.id);
  };
  /** The one item Tab stops at: the current one, or the first. */
  const stop = items?.some((b) => b.id === current?.id) ? current!.id : items?.[0]?.id;

  return (
    <div ref={ref} data-reading-queue className="flex h-full w-[clamp(228px,var(--sidebar-w,240px),340px)] shrink-0 flex-col border-r border-read-edge bg-read-queue">
      <div className="mac-lights" data-tauri-drag-region />
      <div className="reading-queue-head shrink-0 pb-3.5" data-tauri-drag-region>
        <div className="flex h-[52px] items-center justify-between gap-2 pr-3 pl-6" data-tauri-drag-region>
          {switchable ? (
            <button
              ref={switcher}
              type="button"
              aria-haspopup="menu"
              aria-expanded={!!menu}
              aria-label={t("readingMode.sourceLabel", { source: name })}
              onClick={() => setMenu(menu ? null : switcher.current!.getBoundingClientRect())}
              className="read-serif flex min-w-0 items-center gap-1.5 rounded-md text-[20px] leading-[28px] font-semibold text-read-ink"
            >
              <span className="truncate">{name}</span>
              <Icon icon={ChevronDown} size={14} className="mt-0.5 shrink-0" />
            </button>
          ) : (
            <h2 className="read-serif min-w-0 select-none truncate text-[20px] leading-[28px] font-semibold text-read-ink" data-tauri-drag-region>
              {name}
            </h2>
          )}
          {onCollapse && (
            <Hint label={t("sidebar.collapse")} keys={shortcut("\\")} align="end">
              <button
                type="button"
                data-reading-queue-toggle="collapse"
                aria-label={t("sidebar.collapse")}
                onClick={onCollapse}
                className="flex size-[30px] shrink-0 items-center justify-center rounded-[9px] text-read-muted transition-colors duration-150 hover:bg-read-track hover:text-read-ink"
              >
                <Icon icon={PanelLeft} size={16} />
              </button>
            </Hint>
          )}
        </div>
        <div className="-mt-1 flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5 px-6 text-xs leading-[16px] text-read-muted" data-tauri-drag-region>
          <span className="shrink-0 select-none text-2xs font-semibold tracking-[0.04em] uppercase" data-tauri-drag-region>
            {t("readingMode.queue")}
          </span>
          {summary && (
            <span aria-hidden className="select-none" data-tauri-drag-region>
              ·
            </span>
          )}
          <span data-reading-summary data-tauri-drag-region className="select-none">
            {summary}
          </span>
        </div>
      </div>
      {menu && (
        <Menu
          label={t("readingMode.source")}
          anchor={menu}
          width={240}
          trigger={switcher.current}
          onClose={() => setMenu(null)}
          entries={[
            { heading: t("readingMode.source") },
            { id: "source-reading", label: t("nav.reading"), radio: true, checked: source === "reading", onSelect: () => onSource("reading") },
            { id: "source-section", label: section.name, radio: true, checked: source === "section", onSelect: () => onSource("section") },
          ]}
        />
      )}
      <ol role="listbox" className="min-h-0 flex-1 overflow-y-auto" aria-label={name} onKeyDown={onKeyDown}>
        {items?.map((b) => {
          const isCurrent = b.id === current?.id;
          const minutesOf = knownMinutes(b.url);
          const state = isCurrent
            ? status === null || status.kind === "loading"
              ? t("readingMode.opening")
              : status.kind === "failed"
                ? offline
                  ? t("readingMode.waiting")
                  : `↗ ${t("readingMode.opensInBrowser")}`
                : null
            : null;
          const percent = !b.read_at && b.reading_progress > 0 ? Math.round(b.reading_progress * 100) : 0;
          const meta = [
            b.read_at && `✓ ${t("readingMode.done")}`,
            b.domain,
            state ?? (minutesOf !== null && t("readingMode.minutes", { count: minutesOf })),
            !state && percent > 0 && t("readingMode.percent", { percent }),
          ]
            .filter(Boolean)
            .join(" · ");
          return (
            <li key={b.id} role="none">
              <button
                type="button"
                role="option"
                tabIndex={b.id === stop ? 0 : -1}
                data-queue-item={b.id}
                data-read={b.read_at ? "true" : undefined}
                aria-selected={isCurrent}
                onClick={() => onPick(b.id)}
                className={`relative flex w-full flex-col px-6 pt-3.5 text-left outline-offset-[-2px] transition-colors duration-150 ${isCurrent ? "h-20 bg-read-current" : "h-[72px] hover:bg-read-current/60"} ${b.read_at ? "text-read-dim" : ""}`}
              >
                {isCurrent && <span aria-hidden className="absolute inset-y-0 left-0 w-[3px] bg-accent" />}
                <span
                  className={`read-serif w-full truncate text-[15px] leading-[23px] font-semibold ${b.read_at ? "" : isCurrent ? "text-read-ink" : "text-read-text"}`}
                >
                  {b.title || b.url}
                </span>
                <span className={`mt-px w-full truncate text-xs leading-[15px] ${b.read_at ? "" : "text-read-muted"}`}>{meta}</span>
                {isCurrent && (
                  <span aria-hidden className="mt-[9px] h-[3px] w-full overflow-hidden rounded-xs bg-read-edge">
                    <span className="block h-full rounded-xs bg-accent" style={{ width: `${Math.round((b.read_at ? 1 : b.reading_progress) * 100)}%` }} />
                  </span>
                )}
              </button>
            </li>
          );
        })}
      </ol>
      {/* One hint a line (2.17.1): wrapped in a row, a «·» was left hanging at the end of each line. */}
      <p className="flex shrink-0 flex-col gap-0.5 px-6 pt-3 pb-[25px] text-xs leading-[15px] text-read-muted">
        <span>{t("readingMode.keys")}</span>
        <span>{t("readingMode.keysEsc")}</span>
        <span>{t("readingMode.keysTab")}</span>
        <span>{t("readingMode.keysRemove", { key: deleteKey() })}</span>
      </p>
    </div>
  );
};

/**
 * The article takes the focus by itself (opening, J, K): no ring around the whole page for that.
 * The mark goes with the focus, so Tab back onto it rings it again; the window losing focus
 * (Alt Tab) keeps it, as the article still has the focus when the window comes back.
 */
function quietFocus(element: HTMLElement | null) {
  if (!element) return;
  if (!("quietFocus" in element.dataset)) {
    element.dataset.quietFocus = "";
    const blur = () => {
      if (!document.hasFocus()) return;
      delete element.dataset.quietFocus;
      element.removeEventListener("blur", blur);
    };
    element.addEventListener("blur", blur);
  }
  element.focus({ preventScroll: true });
  // Not focused after all (hidden, gone): no mark left behind to swallow a later Tab's ring.
  if (document.activeElement !== element) delete element.dataset.quietFocus;
}
