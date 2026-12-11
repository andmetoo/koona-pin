import "../reader/reader.css";
import { type CSSProperties, useEffect, useMemo, useRef, useState } from "react";
import { ALargeSmall, Ellipsis, ExternalLink, Hash, Heart, Pencil } from "lucide-react";
import type { Route } from "../navigation/stack";
import { useBottomLift, usePhone } from "../PhoneContext";
import { CircleButton } from "../ui/buttons";
import { Chip } from "../ui/controls";
import { CollectionGlyph } from "../ui/CollectionGlyph";
import { PhIcon, ReadingToggleIcon } from "../ui/icons";
import { Screen } from "../ui/Screen";
import { savedLine } from "../fold/savedLine";
import { ReaderBar, ReaderOfflineCard, ReaderWebPageCard } from "../reader/parts";
import { LiquidProgress } from "../reader/LiquidProgress";
import { ColumnActions, ColumnThumb } from "../ui/ColumnActions";
import { phoneReaderLook, useScreenLook } from "../reader/look";
import { ArticleView, isNetworkFailure, type ArticleStatus } from "../../../components/reader/ArticleView";
import { SiteMark } from "../../../components/library/Bookmarks";
import { usePicture } from "../../../hooks/usePicture";
import { useReadingProgress, type ReadingProgressControl } from "../../../hooks/useReadingProgress";
import { api } from "../../../services/api";
import { coverOf, siteName } from "../../../services/cover";
import { knownMinutes, readingMinutes } from "../../../services/reader";
import type { Bookmark, BookmarkChange } from "../../../types";

/**
 * R1 Reader (NP-072b): one bookmark, full bleed, pushed over its tab. Glass circles over the top
 * edge's fade (Back; Aa, the reading look as a sheet; more, the bookmark's menu); the hero picture
 * with the site and a big title; the source line, the title, the authors, a short rule and the
 * page's text in Literata (`ArticleView`, the reader's extraction; no offline copy: the text
 * comes from the page). A floating action pill: favourite, open original, Reading (into it or
 * out) and how far it is read, a pie (owner, 19 October: no Done). Pulling the pie up out of the
 * pill finishes the reading (it is marked read and moves to Reading's Read page, one Undo); a tap
 * asks first, and the ⋯ menu's "Mark as read" does the same. Reaching the article's end marks it
 * read by itself (owner, 20 October 2026: no button there). On iPhone Duo's outer display the
 * pill gives way to the column (DO2): the actions on a slab under the status block, the
 * navigation, and the progress as a drop to pull up in the rail's "+" slot with the time left
 * above it. A page that cannot be read shows why and opens
 * the original. There is no Share: the app has no way to share on a phone yet.
 */
export function ReaderScreen({ route, hidden, staticRoute = false }: { route: Extract<Route, { name: "reader" }>; hidden: boolean; staticRoute?: boolean }) {
  const { app, stack, sheets } = usePhone();
  const { t } = app;
  const bookmark = useRouteBookmark(route.bookmarkId, app.library.bookmarks);
  if (!bookmark)
    return (
      <Screen label={t("phone.reader.title")} hidden={hidden} route staticRoute={staticRoute} className="rd-screen">
        <ReaderBar
          onBack={stack.back}
          actions={<CircleButton icon={Ellipsis} size={44} label={t("phone.reader.more")} onClick={() => sheets.open({ kind: "bookmarkMenu", props: { bookmarkId: route.bookmarkId } })} />}
        />
        <div className="rd-column rd-loading" role="status" aria-label={t("reader.loading")} />
      </Screen>
    );
  return <Reader key={bookmark.id} bookmark={bookmark} hidden={hidden} staticRoute={staticRoute} />;
}

function Reader({ bookmark: b, hidden, staticRoute }: { bookmark: Bookmark; hidden: boolean; staticRoute: boolean }) {
  const { app, stack, sheets, bar, fold } = usePhone();
  const { t, i18n, readerLook } = app;
  const collection = app.library.collections.find((c) => c.id === b.collection_id);
  const edit = () => app.setEditing(b);
  const scroller = useRef<HTMLElement | null>(null);
  const progressControl = useRef<ReadingProgressControl | null>(null);
  const restoreFrame = useRef(0);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      window.cancelAnimationFrame(restoreFrame.current);
    };
  }, []);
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
  const [status, setStatus] = useState<ArticleStatus | null>(null);
  const [ready, setReady] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (online && status?.kind === "failed" && (status.failure === null || isNetworkFailure(status.failure))) {
      setAttempt((n) => n + 1);
    }
    // Only the change of the connection, not every failure.
  }, [online]);
  const progress = useReadingProgress(b, scroller, ready && status?.kind === "article", { active: !hidden, controlRef: progressControl });
  const article = status?.kind === "article" ? status.article : null;
  const minutes = article ? readingMinutes(article.words) : knownMinutes(b.url);
  const percent = Math.round(progress * 100);
  const look = useMemo(() => phoneReaderLook(readerLook.look, readerLook.choice), [readerLook.look, readerLook.choice]);
  useScreenLook(scroller, look, !fold && !hidden);

  // Where reading stopped: the article, once on the page, scrolls there; from then on scrolling counts.
  const restore = () => {
    window.cancelAnimationFrame(restoreFrame.current);
    restoreFrame.current = requestAnimationFrame(() => {
      restoreFrame.current = 0;
      const element = scroller.current;
      if (element && b.reading_progress > 0 && b.reading_progress < 1)
        element.scrollTo({ top: b.reading_progress * (element.scrollHeight - element.clientHeight) });
      if (alive.current) setReady(true);
    });
  };

  // Finishing marks the bookmark read to the end, so it moves to Reading's Read page; one command
  // with one Undo (app/actions.ts `readingChange`); the reader stays. Once only: a snap and a tap,
  // or the pie and the menu's "Mark as read", finish it once. A read one in Reading (read to the end, or marked
  // read) is finished already: it is on the Read page. Undone (unread again), it can be finished anew.
  const inReading = !!b.reading_at;
  const read = !!b.read_at;
  const [finishedNow, setFinished] = useState(false);
  const finishing = useRef(false);
  // Unread again, or out of Reading (the book next to the heart): nothing is finished here now.
  useEffect(() => {
    if (!read || !inReading) setFinished(false);
  }, [read, inReading]);
  const finished = finishedNow || (inReading && read);
  const finish = () => {
    if (!b.reading_at || finished || finishing.current) return;
    finishing.current = true;
    setFinished(true);
    const prev = progressControl.current?.markFinished();
    void app
      .readingChange(b, { action: "finish" })
      .then((done) => {
        if (!done && alive.current) {
          setFinished(false);
          if (prev) progressControl.current?.restore(prev);
        }
      })
      .catch(() => {
        if (alive.current) {
          setFinished(false);
          if (prev) progressControl.current?.restore(prev);
        }
      })
      .finally(() => {
        finishing.current = false;
      });
  };
  const ask = () => sheets.open({ kind: "finishReading", props: { onFinish: finish } });
  const left = minutes !== null && progress < 1 ? Math.max(1, Math.ceil(minutes * (1 - progress))) : null;
  const value = finished
    ? t("phone.reader.finishedState")
    : left !== null
      ? t("phone.reader.readLeft", { percent, count: left })
      : t("phone.reader.readValue", { percent });
  const outer = !!bar && !fold;
  // "Finished · Undo" and the other notices sit above the pill, not over it.
  useBottomLift(72, !hidden && !outer && !fold);
  const progressProps = {
    progress,
    label: t("phone.reader.progress"),
    value,
    finishLabel: inReading ? t("phone.reader.finish") : null,
    finished,
    onFinish: finish,
    onAsk: ask,
  };
  const favorite = (
    <button
      type="button"
      className="rd-action ph-hit"
      aria-label={b.is_favorite ? t("card.unfavorite") : t("card.favorite")}
      aria-pressed={b.is_favorite}
      onClick={() => app.actions.favorite(b)}
    >
      <PhIcon icon={Heart} className={b.is_favorite ? "rd-filled" : undefined} />
    </button>
  );
  const original = (
    <button type="button" className="rd-action ph-hit" aria-label={t("phone.reader.openOriginal")} onClick={() => app.open(b.url)}>
      <PhIcon icon={ExternalLink} />
    </button>
  );
  // Into Reading or out of it, next to the heart (issue #414, RD1–RD2): one name, "Send to
  // Reading" (not the Reading tab's), with aria-pressed for whether it is there; on in the active
  // tab's accent-soft well; once in Reading the progress can finish it.
  const reading = (
    <button
      type="button"
      className="rd-action rd-reading ph-hit"
      aria-label={t("card.toReading")}
      aria-pressed={inReading}
      onClick={() => app.actions.reading(b)}
    >
      <PhIcon icon={ReadingToggleIcon} />
    </button>
  );

  return (
    <Screen label={b.title || b.url} hidden={hidden} route staticRoute={staticRoute} className="rd-screen" scrollRef={scroller}>
      <>
        <ReaderBar
          onBack={stack.back}
          actions={
            <>
              <CircleButton icon={ALargeSmall} size={44} label={t("readerAa.label")} onClick={() => sheets.open({ kind: "readerLook", props: {} })} />
              <CircleButton
                icon={Ellipsis}
                size={44}
                label={t("phone.reader.more")}
                onClick={() => sheets.open({ kind: "bookmarkMenu", props: { bookmarkId: b.id, onFinish: finish } })}
              />
            </>
          }
        />
        <div className="rd-column">
          <Hero b={b} articleTitle={article?.title ?? null} />
          <ArticleView
            url={b.url}
            title={b.title || b.url}
            domain={b.domain}
            bookmarkId={b.id}
            offlineAt={null}
            attempt={attempt}
            fallbackDescription={b.description}
            renderFailureInArticle
            onOpen={app.open}
            onStatus={setStatus}
            onReady={restore}
            header={
              <p className="rd-source">
                <SiteMark b={b} size={20} />
                <span className="min-w-0 break-words">
                  {[b.domain, savedLine(b.created_at, t, i18n.language), minutes !== null && t("reader.minutes", { count: minutes })]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
              </p>
            }
            intro={
              (collection || (b.tags?.length ?? 0) > 0 || b.notes?.trim()) && (
                <>
                  {(collection || (b.tags?.length ?? 0) > 0) && (
                    <div className="rd-bookmark-chips">
                      {collection && (
                        <Chip
                          glyph={<CollectionGlyph collection={collection} />}
                          onClick={() => sheets.open({ kind: "collectionPicker", props: { bookmarkIds: [b.id] } })}
                        >
                          {collection.name}
                        </Chip>
                      )}
                      {b.tags?.map((tag) => (
                        <Chip key={tag} icon={Hash} onClick={edit}>
                          {tag}
                        </Chip>
                      ))}
                    </div>
                  )}
                  {b.notes?.trim() && (
                    <button type="button" className="rd-bookmark-note" onClick={edit}>
                      <span className="rd-bookmark-note-label">
                        <PhIcon icon={Pencil} size={14} strokeWidth={1.5} />
                        {t("phone.edit.noteField")}
                      </span>
                      <span className="rd-bookmark-note-text">{b.notes.trim()}</span>
                    </button>
                  )}
                </>
              )
            }
            loadingView={
              <div className="rd-checking" role="status" data-reader-checking>
                <span className="rd-checking-bar" aria-hidden />
                <span>{t("reader.loading")}</span>
              </div>
            }
            byline={
              article ? (
                <>
                  {article.author && <p className="rd-authors">{article.author}</p>}
                  <hr className="rd-rule" />
                </>
              ) : null
            }
            failure={(failure) =>
              !online && (failure === null || isNetworkFailure(failure)) ? (
                <ReaderOfflineCard
                  domain={b.domain}
                  title={t("readingMode.offlineTitle")}
                  text={t("reader.failure.network")}
                  onOpen={() => app.open(b.url)}
                  onRetry={() => setAttempt((n) => n + 1)}
                />
              ) : online && isNetworkFailure(failure) ? (
                <ReaderOfflineCard
                  domain={b.domain}
                  title={t("reader.failure.title")}
                  text={failure?.reason === "timeout" ? t("reader.failure.timeout") : t("reader.failure.network")}
                  onOpen={() => app.open(b.url)}
                  onRetry={() => setAttempt((n) => n + 1)}
                />
              ) : (
                <ReaderWebPageCard hint={t("reader.webpageHint")} onOpen={() => app.open(b.url)} />
              )
            }
          />
        </div>
      </>
      {outer ? (
        // DO2: the actions on a slab under the status block, the progress as the drop in the rail's "+" slot.
        <>
          <div className="rd-dock">
            <div className="rd-fade-bottom" aria-hidden="true" />
          </div>
          <ColumnActions rank={0} active={!hidden}>
            <div role="toolbar" aria-label={t("phone.reader.actions")} className="ph-vbar-slab ph-glass">
              {favorite}
              {original}
              {reading}
            </div>
          </ColumnActions>
          {/* Nothing to read (loading, a page that cannot be shown): no drop, the navigation stays low. */}
          <ColumnThumb active={!hidden && !!article}>
            <LiquidProgress
              variant="drop"
              threshold={120}
              caption={finished ? t("phone.reader.finishedState") : left !== null ? t("phone.reader.minLeft", { count: left }) : undefined}
              {...progressProps}
            />
          </ColumnThumb>
        </>
      ) : (
        <div className="rd-dock">
          <div className="rd-fade-bottom" aria-hidden="true" />
          <div role="toolbar" aria-label={t("phone.reader.actions")} className="rd-actions ph-glass">
            {favorite}
            {original}
            {reading}
            <span className="rd-divider" aria-hidden="true" />
            <LiquidProgress variant="pie" threshold={80} {...progressProps} />
          </div>
        </div>
      )}
    </Screen>
  );
}

const plain = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

/**
 * R1's hero (r 24), and FL1's in the Fold's detail sheet: the page's picture, or the site's
 * gradient when it has none, with the site (and the collection) as its eyebrow. A picture keeps
 * only its eyebrow: pages' pictures often carry words of their own, and a title over them cannot be
 * read. A gradient shows the saved title, or the site's name (as the desktop's poster covers do)
 * when the title is the article's own.
 */
export function Hero({ b, articleTitle }: { b: Bookmark; articleTitle: string | null }) {
  const { app } = usePhone();
  const picture = usePicture("bookmark-image", b.id, b.image_url);
  const cover = useMemo(() => coverOf(b.domain, b.url), [b.domain, b.url]);
  const site = siteName(b);
  const collection = app.library.collections.find((c) => c.id === b.collection_id)?.name;
  const own = b.title || b.url;
  const repeats = plain(own) === plain(articleTitle ?? own);
  const overlay = picture.src ? null : !repeats ? own : site;
  const eyebrow = [overlay === site ? b.domain : site, collection].filter(Boolean).join(" · ");
  return (
    <figure
      className="rd-hero"
      data-picture={picture.src ? "" : undefined}
      style={{ "--from": cover.from, "--to": cover.to, "--angle": `${cover.angle}deg` } as CSSProperties}
    >
      {picture.src && (
        <img key={picture.src} src={picture.src} alt="" decoding="async" referrerPolicy="no-referrer" onError={picture.onError} onLoad={picture.onLoad} />
      )}
      <figcaption>
        <span className="ph-eyebrow">{eyebrow}</span>
        {overlay && <span className="rd-hero-title">{overlay}</span>}
      </figcaption>
    </figure>
  );
}

/**
 * The bookmark of the route: the library's copy while the list has it, else read once by id (a
 * bookmark the list has not paged in, or one moved out of the section meanwhile), kept up to
 * date by the library's change events. Null until known.
 */
export function useRouteBookmark(id: number, loaded: Bookmark[]): Bookmark | null {
  const listed = loaded.find((b) => b.id === id) ?? null;
  const [own, setOwn] = useState<{ id: number; bookmark: Bookmark | null }>({ id, bookmark: null });
  useEffect(() => {
    if (listed) return;
    let alive = true;
    api.getBookmarks({}, { id, limit: 1 }).then(
      (page) => alive && page.items[0] && setOwn({ id, bookmark: page.items[0] }),
      () => {},
    );
    return () => {
      alive = false;
    };
  }, [id, !!listed]);
  useEffect(() => {
    const take = (change: BookmarkChange) => change.id === id && change.bookmark && setOwn({ id, bookmark: change.bookmark });
    const offs = [api.onBookmarkChanged(take), api.onBookmarksChanged((changes) => changes.forEach(take))];
    return () => offs.forEach((off) => off());
  }, [id]);
  // The last one known stays on screen: a bookmark moved to the Trash from its menu is still read.
  const last = useRef<Bookmark | null>(null);
  if (last.current?.id !== id) last.current = null;
  const currentOwn = own.id === id ? own.bookmark : null;
  last.current = listed ?? currentOwn ?? last.current;
  return last.current;
}
