import { CSSProperties, useEffect, useLayoutEffect, useRef, useState } from "react";
import { panelScrollInset } from "../shell/PageTitle";
import { ArrowUpRight, Heart, Maximize2, Pencil } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Bookmark, Collection, OfflineCopy } from "../../types";
import { Article } from "../../services/reader";
import { useReadingProgress } from "../../hooks/useReadingProgress";
import { Icon } from "../icons";
import { Button } from "../ui/Button";
import { Hint, Kbd } from "../ui/Hint";
import { ReaderChoice, ReaderLook, readerStyle } from "../../services/readerLook";
import { AaButton } from "./AaPanel";
import { ArticleStatus, ArticleView, isNetworkFailure, OfflineBanner } from "./ArticleView";
import { BookmarkContext, OfflineCard, QuietChecking, WebPageCard } from "./BookmarkCardHeader";
import { OfflineButton, useOfflineCopies } from "./OfflineButton";
import { useBack } from "../../platform/useBack";
import { reducedMotion } from "../../platform/motion";

/** The fall of the sheet as it closes: a little quicker than its rise (`--animate-sheet`, 200 ms). */
const SHEET_OUT_MS = 160;

/**
 * Reading over the list (Р-69 variant A, frame A): a sheet 760 px wide over
 * the dimmed library with the article of the selected bookmark. `↑`/`↓` go
 * through the selection, `Esc` or a click beside it closes it; focus returns
 * to where it was. «Open in browser» and the heart act on the bookmark shown;
 * «Save offline» keeps its article on this computer (NP-126).
 */
export function ReadingSheet({
  bookmarks,
  collections,
  index,
  section,
  narrow,
  aa,
  onIndex,
  onOpen,
  onEdit,
  onExpand,
  onFavorite,
  onClose,
  onSaveOffline,
  onRemoveOffline,
  look,
}: {
  /** The theme, font and size of the Aa panel (NP-124): the sheet reads as the mode does. */
  look: ReaderLook;
  /** What `↑`/`↓` go through: the selected in list order, or the one bookmark. */
  bookmarks: Bookmark[];
  /** Library collections for resolving the bookmark's collection badge. */
  collections: Collection[];
  index: number;
  /** The name of the section under the sheet: «Back to …». */
  section: string;
  narrow: boolean;
  aa: {
    choice: ReaderChoice;
    unlocked: boolean;
    onChoice: (choice: ReaderChoice) => void;
    onLocked: (wish: Pick<ReaderChoice, "theme">) => void;
    onSupporter: () => void;
  };
  onIndex: (index: number) => void;
  onOpen: (url: string) => void;
  onEdit: (bookmark: Bookmark, field?: "notes" | "tags") => void;
  onExpand?: (bookmark: Bookmark) => void;
  onFavorite: (bookmark: Bookmark) => void;
  onClose: () => void;
  /** As the reading mode's (NP-126). */
  onSaveOffline: (bookmark: Bookmark, article?: Article, quiet?: boolean) => Promise<OfflineCopy | null>;
  onRemoveOffline: (bookmark: Bookmark) => Promise<boolean>;
}) {
  const { t } = useTranslation();
  const dialog = useRef<HTMLDialogElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const b = bookmarks[index];
  const [ready, setReady] = useState<number | null>(null);
  const [status, setStatus] = useState<{ id: number; status: ArticleStatus } | null>(null);
  const shownStatus = status?.id === b.id ? status.status : null;
  const progress = useReadingProgress(b, scroller, ready === b.id && shownStatus?.kind === "article");
  const [attempt, setAttempt] = useState(0);
  /** «Try live page»: the page itself, not the offline copy, until another bookmark shows. */
  const [livePage, setLivePage] = useState(false);
  const [online, setOnline] = useState(() => navigator.onLine);
  useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);
  // Back online: the page that could not load is asked for again by itself.
  useEffect(() => {
    if (online && shownStatus?.kind === "failed" && (shownStatus.failure === null || isNetworkFailure(shownStatus.failure))) {
      setAttempt((n) => n + 1);
    }
    // Only the change of the connection, not every failure.
  }, [online]);
  const offline = useOfflineCopies({
    onSave: onSaveOffline,
    onRemove: onRemoveOffline,
    // The list makes a new array each time: what counts is the copies it carries.
    reset: bookmarks.map((item) => `${item.id}:${item.offline_at}`).join(),
    onUpdated: () => {
      setLivePage(false);
      setAttempt((n) => n + 1);
    },
  });
  const latest = useRef({ index, count: bookmarks.length, onIndex, onClose, close: () => {} });
  /** The sheet goes as it came: it falls and fades with its scrim, then leaves the list's state. */
  const [leaving, setLeaving] = useState(false);
  const closing = useRef(false);
  const leaveTimer = useRef(0);
  const close = () => {
    if (closing.current) return;
    closing.current = true;
    if (reducedMotion()) return latest.current.onClose();
    // The fall starts where the rise is now: closed mid-rise, it does not jump up first.
    const element = dialog.current;
    const panel = element?.firstElementChild;
    if (element && panel) {
      const style = getComputedStyle(panel);
      element.style.setProperty("--sheet-from-opacity", style.opacity);
      element.style.setProperty("--sheet-from-y", `${style.transform === "none" ? 0 : new DOMMatrixReadOnly(style.transform).m42}px`);
      element.style.setProperty("--scrim-from-opacity", getComputedStyle(element, "::backdrop").opacity);
    }
    setLeaving(true);
    // The end of the fall closes it; the timer when the animation never ends (a hidden window).
    leaveTimer.current = window.setTimeout(() => latest.current.onClose(), SHEET_OUT_MS + 80);
  };
  useEffect(() => () => window.clearTimeout(leaveTimer.current), []);
  latest.current = { index, count: bookmarks.length, onIndex, onClose, close };
  // A phone's Back closes it as Escape does (NP-151).
  useBack(() => latest.current.close());

  const shown = useRef(b.id);
  shown.current = b.id;
  useLayoutEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const first = shown.current;
    const element = dialog.current!;
    element.showModal();
    scroller.current?.focus({ preventScroll: true });
    return () => {
      element.close();
      // After ↑/↓ the list continues from the one read last, as Space does; otherwise focus goes back.
      const last = shown.current !== first && document.querySelector<HTMLElement>(`[data-bookmark-id="${shown.current}"]`);
      if (last) last.focus();
      else previous?.focus({ preventScroll: true });
    };
  }, []);

  // Each bookmark starts at its top; the article, once loaded, where reading stopped.
  useLayoutEffect(() => {
    setLivePage(false);
    scroller.current?.scrollTo({ top: 0 });
  }, [b.id]);
  useLayoutEffect(() => {
    setReady(null);
  }, [b.id, attempt, livePage]);

  const restore = () => {
    const element = scroller.current;
    if (element && b.reading_progress > 0 && b.reading_progress < 1)
      element.scrollTo({ top: b.reading_progress * (element.scrollHeight - element.clientHeight) });
    setReady(b.id);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    const { index, count, onIndex } = latest.current;
    // Esc is taken here, not from `cancel`: Chromium skips the `cancel` of a second Esc after a
    // prevented one and closes the dialog itself, which would cut the fall. A menu or a picture
    // viewer inside keeps its own Esc.
    if (e.key === "Escape" && !e.defaultPrevented && (e.target as Element).closest("dialog") === e.currentTarget) {
      e.preventDefault();
      return latest.current.close();
    }
    // Falling, it is no longer the sheet: Enter or Space on its buttons and ↑/↓ do nothing. The
    // focus stays inside, so a second Esc still comes here and not to the browser's own close.
    if (leaving) return e.preventDefault();
    if ((e.key !== "ArrowDown" && e.key !== "ArrowUp") || count < 2 || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    if ((e.target as HTMLElement).closest("input, textarea")) return;
    e.preventDefault();
    const next = index + (e.key === "ArrowDown" ? 1 : -1);
    if (next < 0 || next >= count) return;
    onIndex(next);
  };
  const backdropDown = useRef(false);

  return (
    <dialog
      ref={dialog}
      aria-label={b.title || b.url}
      data-reading-sheet
      data-reader-look={look.theme}
      data-reader-font={look.font}
      data-leaving={leaving || undefined}
      style={{ ...readerStyle(look), "--sheet-out": `${SHEET_OUT_MS}ms` } as CSSProperties}
      // `overflow-hidden`: the sheet rising from 24 px below (and falling back) reaches past the
      // dialog's bottom; with the browser's `overflow: auto` the dialog grew a scrollbar for those
      // 200 ms and the centred sheet stood 4 px to the left, then jumped right as the rise ended.
      className="reading-sheet reading-look fixed inset-0 m-0 h-full max-h-none w-full max-w-none overflow-hidden bg-transparent p-0"
      onCancel={(e) => {
        e.preventDefault();
        latest.current.close();
      }}
      // Closed by the browser after all (a close request that skipped `cancel`): gone at once. A
      // `close` that comes late, the dialog open again (StrictMode's second mount), is not that.
      onClose={(e) => {
        if (!e.currentTarget.open) latest.current.onClose();
      }}
      onKeyDown={onKeyDown}
      onPointerDown={(e) => {
        backdropDown.current = e.target === e.currentTarget;
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget && backdropDown.current) latest.current.close();
        backdropDown.current = false;
      }}
    >
      <div
        className={`reading-sheet-panel absolute inset-x-0 mx-auto flex max-w-[calc(100%-32px)] ${leaving ? "reading-sheet-out pointer-events-none" : "animate-sheet"} flex-col overflow-hidden bg-sheet text-sheet-ink shadow-[0_12px_40px_rgb(0_0_0/0.19)]`}
        // Falling, its heart, buttons and links take no late click (`pointer-events-none`); not
        // `inert`, which would push the focus out of the dialog and Esc to the browser.
        onClick={(e) => e.stopPropagation()}
        onAnimationEnd={(e) => {
          if (e.target !== e.currentTarget || e.animationName !== "reading-sheet-out") return;
          window.clearTimeout(leaveTimer.current);
          latest.current.onClose();
        }}
      >
        <div aria-hidden className="h-[3px] shrink-0 bg-sheet-line">
          <div data-reading-progress className="h-full rounded-r-xs bg-accent" style={{ width: `${Math.round(progress * 100)}%` }} />
        </div>
        <header className="flex h-[52px] shrink-0 items-center gap-2.5 border-b border-sheet-line px-6">
          <button type="button" onClick={close} className="flex min-w-0 items-center gap-2.5 text-sm text-muted hover:text-ink">
            <Kbd className="shrink-0 border border-border bg-secondary px-2 text-2xs font-medium text-muted">Esc</Kbd>
            <span className="truncate">{t("reader.back", { section })}</span>
          </button>
          {bookmarks.length > 1 && (
            <span data-reader-position className="flex shrink-0 items-center gap-1.5 text-xs text-subtle">
              <span aria-hidden className="font-medium">↑ ↓</span>
              {t("reader.position", { current: index + 1, total: bookmarks.length })}
            </span>
          )}
          <span className="flex-1" />
          <OfflineButton
            saved={!!offline.offlineAt(b)}
            busy={offline.saving === b.id}
            narrow
            disabled={shownStatus?.kind !== "article"}
            onSave={() => shownStatus?.kind === "article" && void offline.save(b, shownStatus.article)}
            onUpdate={() => void offline.save(b)}
            onRemove={() => void offline.remove(b)}
            className="!size-8 border-read-border"
          />
          <AaButton
            choice={aa.choice}
            look={look}
            unlocked={aa.unlocked}
            narrow={narrow}
            align="end"
            buttonClassName="!size-8 border-read-border"
            onChoice={aa.onChoice}
            onLocked={aa.onLocked}
            onSupporter={aa.onSupporter}
          />
          <Hint label={t("card.edit")}>
            <button
              type="button"
              aria-label={t("card.edit")}
              onClick={() => onEdit(b)}
              className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-read-border text-read-text transition-colors duration-150 hover:bg-read-track"
            >
              <Icon icon={Pencil} size={15} />
            </button>
          </Hint>
          {onExpand && (
            <Hint label={t("reader.expandToReading")}>
              <button
                type="button"
                data-reader-expand
                aria-label={t("reader.expandToReading")}
                onClick={() => onExpand(b)}
                className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-read-border text-read-text transition-colors duration-150 hover:bg-read-track"
              >
                <Icon icon={Maximize2} size={15} />
              </button>
            </Hint>
          )}
          <button
            type="button"
            onClick={() => onOpen(b.url)}
            className="flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-read-border px-3 text-sm font-medium text-read-text transition-colors duration-150 hover:bg-read-track"
          >
            {t("reader.openInBrowser")}
            <Icon icon={ArrowUpRight} size={14} />
          </button>
          <button
            type="button"
            aria-label={b.is_favorite ? t("card.unfavorite") : t("card.favorite")}
            aria-pressed={b.is_favorite}
            onClick={() => onFavorite(b)}
            className={`flex size-8 shrink-0 items-center justify-center rounded-lg border border-read-border transition-colors duration-150 hover:bg-read-track ${b.is_favorite ? "text-accent" : "text-read-text"}`}
          >
            <Icon icon={Heart} size={16} className={b.is_favorite ? "fill-accent" : ""} />
          </button>
        </header>
        {!online && shownStatus?.kind === "article" && shownStatus.offlineAt && (
          <OfflineBanner
            savedAt={offline.offlineAt(b) ?? shownStatus.offlineAt}
            onLive={() => {
              setLivePage(true);
              setAttempt((n) => n + 1);
            }}
          />
        )}
        <div ref={scroller} tabIndex={-1} data-reader-scroll className={`min-h-0 flex-1 overflow-y-auto outline-none pane-scroll ${panelScrollInset} pt-10 pb-24`}>
          <ArticleView
            key={b.id}
            url={b.url}
            title={b.title || b.url}
            domain={b.domain}
            saved={b.created_at}
            bookmarkId={b.id}
            offlineAt={offline.offlineAt(b)}
            live={livePage}
            attempt={attempt}
            fallbackDescription={b.description}
            intro={<BookmarkContext bookmark={b} collections={collections} onEditNote={() => onEdit(b, "notes")} />}
            loadingView={<QuietChecking />}
            renderFailureInArticle
            failure={(failure) =>
              !online && (failure === null || isNetworkFailure(failure)) ? (
                <OfflineCard
                  domain={b.domain}
                  title={t("readingMode.offlineTitle")}
                  text={t("readingMode.offlineText", { site: b.domain })}
                  onRetry={() => setAttempt((n) => n + 1)}
                />
              ) : online && isNetworkFailure(failure) ? (
                <OfflineCard
                  domain={b.domain}
                  title={t("reader.failure.title")}
                  text={failure?.reason === "timeout" ? t("reader.failure.timeout") : t("reader.failure.network")}
                  actions={
                    <div data-reader-actions className="flex flex-wrap items-center gap-2.5">
                      <Button variant="primary" size="lg" onClick={() => setAttempt((n) => n + 1)}>
                        {t("common.retry")}
                      </Button>
                      <Button variant="outline" size="lg" onClick={() => onOpen(b.url)} className="bg-read-card text-read-text">
                        {t("reader.openInBrowser")}
                        <Icon icon={ArrowUpRight} size={13} />
                      </Button>
                    </div>
                  }
                />
              ) : (
                <WebPageCard
                  bookmark={b}
                  layout="inline"
                  hint={t("reader.webpageHint")}
                  actions={
                    <Button variant="primary" size="lg" onClick={() => onOpen(b.url)}>
                      {t("reader.openInBrowser")}
                      <Icon icon={ArrowUpRight} size={14} />
                    </Button>
                  }
                />
              )
            }
            onOpen={onOpen}
            onReady={restore}
            onStatus={(next) => setStatus({ id: b.id, status: next })}
          />
        </div>
      </div>
    </dialog>
  );
}
