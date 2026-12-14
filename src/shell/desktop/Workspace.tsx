import { ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { ArrowDownToLine, BookmarkCheck, BookOpen, ChevronDown, ChevronRight, CircleArrowDown, Heart, Link, PanelLeft, Plus, Search, Trash2, X } from "lucide-react";
import type { AppState } from "../../app/appState";
import type { Notice } from "../../app/notices";
import { inboxLine } from "../../app/notifications";
import { noSection } from "../../app/sections";
import { capabilities } from "../../platform/capabilities";
import { supporterUnlocked } from "../../services/readerLook";
import { reducedMotion } from "../../platform/motion";
import { destinationOf } from "../../services/addLink";
import { api, desktopApi, desktopOnly } from "../../services/api";
import { bulkNotice } from "../../services/bulk";
import { bundle, bundleView, itemCount } from "../../services/bundle";
import { mergedNotice } from "../../services/duplicates";
import { describeError } from "../../services/errors";
import { shortcut } from "../../services/keys";
import { byTime } from "../../services/library";
import { openRequests } from "../../services/openRequests";
import { savePreference } from "../../services/preferences";
import { offer } from "../../services/update";
import { BackupRestoreDialog, copyTime } from "../../components/BackupRestoreDialog";
import { addedText, addView } from "../../components/bundle/actions";
import { Bundle, openBundle } from "../../components/bundle/Bundle";
import { SyncSurface } from "../../components/commercial/IcloudSyncDialog";
import { IcloudOffNote } from "../../components/IcloudOffNote";
import { askTurnOnSync } from "../../components/storeFlow";
import { FeedbackDialog } from "../../components/FeedbackDialog";
import { FeedsPage } from "../../components/feeds/FeedsPage";
import { ClipIcon, Icon, InboxTray } from "../../components/icons";
import { AddSheet } from "../../components/library/AddSheet";
import { BookmarkEditor } from "../../components/library/BookmarkEditor";
import { BookmarkList } from "../../components/library/BookmarkList";
import { Preview } from "../../components/library/Bookmarks";
import { CollectionDialog, ConfirmDialog, ConnectDialog, ImportDialog, RestoreDialog } from "../../components/library/Dialogs";
import { CollectionHeader } from "../../components/library/CollectionHeader";
import { findNode } from "../../services/collectionTree";
import { childrenMoveUp } from "../../services/collections";
import type { Collection } from "../../types";
import { DragStack } from "../../components/library/DragStack";
import { DuplicatesPage } from "../../components/library/DuplicatesPage";
import { LinkCheckPage } from "../../components/library/LinkCheckPage";
import { SelectionBar } from "../../components/library/SelectionBar";
import { Triage } from "../../components/library/Triage";
import { ListImportDialog } from "../../components/ListImportDialog";
import { ReadingMode } from "../../components/reader/ReadingMode";
import { ReadingSheet } from "../../components/reader/ReadingSheet";
import { SettingsPage } from "../../components/settings/SettingsPage";
import { PlanDialog, SignInDialog, SupporterDialog } from "../../components/SupporterDialog";
import { AccountDeletionDialog } from "../../components/AccountDeletionDialog";
import { Button } from "../../components/ui/Button";
import { Dialog } from "../../components/ui/Dialog";
import { Hint, Kbd } from "../../components/ui/Hint";
import { Banner, Toast, ToastGhost } from "../../components/ui/Notices";
import { DropZone } from "../../components/shell/DropZone";
import { Sidebar } from "../../components/shell/Sidebar";
import { Toolbar } from "../../components/shell/Toolbar";
import { PageTitle, pageInsetStart, pageRow, pageScrollInset, pageTop, panelScrollInset, toolbarEndInset } from "../../components/shell/PageTitle";
import { HelpLink } from "../../components/ui/HelpLink";
import { useSidebarLayout } from "./useSidebarLayout";

/**
 * Today's library window (NP-072a): the sidebar, the toolbar over the list, the pages, the editor,
 * the reading sheet and mode, the notices and the dialogs, over the state of `useAppState`.
 *
 * Both shells render it for now: the desktop shell with its window bar and its own dialogs in
 * `windowBar` and `overlays`, the phone shell as it was after NP-151. NP-072b gives the phone its own
 * screens; this then belongs to the desktop shell alone.
 */
export function Workspace({ app, windowBar, overlays }: { app: AppState; windowBar?: ReactNode; overlays?: ReactNode }) {
  const {
    actions,
    addRowToBundle,
    announcement,
    arrowsRef,
    badge,
    bulkBusy,
    capture,
    changeFilters,
    clearNotifications,
    closeEditor,
    closeReading,
    collection,
    compact,
    copy,
    counts,
    damaged,
    dataVersion,
    deleteEdit,
    deletingCollection,
    desktop,
    dragging,
    dropFile,
    droppedFile,
    editHooks,
    editing,
    editorFocus,
    endImportOffer,
    exportFeeds,
    exportLibrary,
    feedActions,
    feedbackDraft,
    feedMenu,
    feedPlace,
    feeds,
    feedsRefreshing,
    filters,
    finishTriage,
    fresh,
    headHeight,
    headRef,
    i18n,
    importOffer,
    inboxBanner,
    inboxThumbs,
    latestCopy,
    library,
    linkTarget,
    list,
    listOpen,
    mainRef,
    measureHead,
    movedAside,
    collectionDialogIds,
    naming,
    narrow,
    narrowed,
    navigate,
    fieldRequest,
    requestedField,
    notice,
    notifications,
    offeredName,
    open,
    openDuplicates,
    openFeeds,
    mode,
    switchMode,
    openInbox,
    openLinks,
    openReading,
    openTriage,
    page,
    previews,
    purging,
    readButton,
    readerLook,
    reading,
    readingChange,
    readingCovers,
    readingOrigin,
    removeOfflineCopy,
    resetBookmarksPlace,
    runBulk,
    saveBackupCopy,
    saveEdit,
    saveLink,
    saveOfflineCopy,
    say,
    sayAlert,
    scrollRef,
    searchRef,
    section,
    sectionCount,
    selecting,
    selection,
    selectionActions,
    selectionDrag,
    selectionRef,
    setAnnouncement,
    setBadge,
    setDataVersion,
    setDeletingCollection,
    setDroppedFile,
    setEditing,
    setFeedbackDraft,
    setFeedPlace,
    setLinkTarget,
    setMovedAside,
    setCollectionDialogIds,
    setNaming,
    setNotice,
    setPage,
    setPurging,
    setReadingCovers,
    setSettings,
    setSheet,
    setSort,
    setSurface,
    setIcloud,
    setSync,
    setTheme,
    settings,
    setTriage,
    setUpgradeFrom,
    setView,
    sheet,
    sheetBookmarks,
    slowLoading,
    sort,
    startDrag,
    supporter,
    surface,
    icloud,
    icloudRestore,
    sync,
    t,
    theme,
    triage,
    undoing,
    unsave,
    update,
    upgradeFrom,
    veil,
    veilHint,
    view,
    wide,
  } = app;
  /** The bundle's size (share-bundle.md): «Share as list…» shows it; the window renders again only when it changes. */
  const bundleCount = useSyncExternalStore(bundle.subscribe, () => itemCount(bundle.get()));
  /** «New collection inside» (2.19.0): the parent the name dialog makes it in. */
  const [newInside, setNewInside] = useState<Collection | null>(null);
  const { collectionTree } = app;
  const collectionNode = filters.collectionId === null ? undefined : findNode(collectionTree, filters.collectionId);
  const editor = editing && (
    <BookmarkEditor
      key={editing.id}
      bookmark={editing}
      fieldRequest={fieldRequest}
      field={requestedField}
      collections={library.collections}
      onOpen={actions.open}
      onCancel={closeEditor}
      onDelete={deleteEdit}
      onSave={saveEdit}
    />
  );

  const empty = (() => {
    if (narrowed) {
      // Frame 09: what was searched and where, the whole library one click away.
      const query = filters.search.trim();
      const inSection = !!collection || filters.onlyFavorites || filters.onlyInbox || filters.onlyTrash || filters.onlyReading || filters.onlyOffline || filters.onlyFeed;
      const title = query
        ? inSection
          ? t("empty.noResultsInFor", { section, query })
          : t("empty.noResultsFor", { query })
        : inSection
          ? t("empty.noResultsIn", { section })
          : t("empty.noResults");
      return {
        icon: Search,
        title,
        text: query ? t("empty.searchHint") : t("empty.noResultsHint"),
        actions: (
          <>
            {inSection && (
              <Button variant="primary" onClick={() => changeFilters(noSection)}>
                {t("empty.searchEverywhere")}
              </Button>
            )}
            <Button onClick={() => changeFilters({ search: "", tag: null, domain: null })}>
              {query ? t("empty.resetSearch") : t("empty.resetFilters")}
              {query && (
                <span aria-hidden>
                  <Kbd>Esc</Kbd>
                </span>
              )}
            </Button>
          </>
        ),
      };
    }
    if (filters.onlyTrash) return { icon: Trash2, title: t("empty.trash"), text: t("empty.trashHint"), actions: null };
    if (filters.onlyInbox) return { icon: InboxTray, title: t("empty.inbox"), text: t("empty.inboxHint"), actions: null };
    if (filters.onlyFavorites)
      return { icon: Heart, title: t("empty.noFavorites"), text: t("empty.noFavoritesHint"), actions: null };
    if (filters.onlyReading) return { icon: BookOpen, title: t("empty.reading"), text: t("empty.readingHint"), actions: null };
    if (filters.onlyOffline) return { icon: CircleArrowDown, title: t("empty.offline"), text: t("empty.offlineHint"), actions: null };
    if (filters.onlyFeed)
      return {
        icon: BookmarkCheck,
        title: t("empty.feedSaved"),
        text: t("empty.feedSavedHint"),
        actions: <Button onClick={() => openFeeds(null)}>{t("empty.feedSavedAction")}</Button>,
      };
    if (collection)
      return {
        icon: Plus,
        title: t("empty.emptyCollection", { name: collection.name }),
        text: t("empty.emptyCollectionHint"),
        actions: <Button onClick={() => setSurface("add")}>{t("toolbar.add")}</Button>,
      };
    return {
      icon: null,
      title: t("empty.library"),
      text: t("empty.libraryHint"),
      actions: (
        <>
          <Button variant="primary" size="lg" onClick={() => setSurface("import")}>
            <Icon icon={ArrowDownToLine} size={15} />
            {t("empty.importBrowser")}
          </Button>
          <Button size="lg" onClick={() => setSurface("connect")}>
            <Icon icon={Link} size={15} />
            {t("empty.connect")}
          </Button>
          <Button size="lg" onClick={() => setSurface("add")}>
            {t("toolbar.add")}
          </Button>
        </>
      ),
      note: t("empty.local"),
    };
  })();


  const draggedIds = useMemo(() => (dragging ? new Set(dragging.ids) : null), [dragging?.ids]);

  const content = library.bookmarks.length === 0 ? (
    library.loading || (filters.collectionId !== null && !library.catalogLoaded) ? (
      slowLoading ? (
        <div role="status" aria-label={t("library.loading")} className={view === "list" ? "flex flex-col gap-0.5" : gridClass(narrow, view === "dense")}>
          {Array.from({ length: 8 }, (_, i) =>
            view !== "list" ? (
              <div key={i} className={`flex flex-col ${view === "dense" ? "gap-2" : "gap-2.5"}`}>
                <div className="aspect-[16/10] rounded-xl bg-hover" />
                <div className="h-3 w-1/2 rounded-xs bg-hover" />
                <div className="h-3.5 w-4/5 rounded-xs bg-hover" />
              </div>
            ) : (
              <div key={i} className="h-[60px] rounded-xl bg-hover" />
            ),
          )}
        </div>
      ) : null
    ) : (
      <div className="mx-auto flex max-w-[480px] flex-col items-center gap-3 py-16 text-center">
        <span className="flex size-12 items-center justify-center rounded-full bg-secondary text-icon">
          {empty.icon ? <Icon icon={empty.icon} size={20} /> : <Icon icon={ClipIcon} size={22} />}
        </span>
        <h2 className="text-xl font-semibold">{empty.title}</h2>
        <p className="text-sm text-muted">{empty.text}</p>
        {empty.actions && <div className="mt-2 flex flex-wrap justify-center gap-2">{empty.actions}</div>}
        {"note" in empty && <p className="mt-4 text-xs text-subtle">{empty.note}</p>}
      </div>
    )
  ) : (
    <BookmarkList
      view={view}
      bookmarks={library.bookmarks}
      collections={library.collections}
      actions={actions}
      narrow={narrow}
      compact={compact}
      scrollRef={scrollRef}
      dateGroups={library.dateGroups}
      grouped={!filters.onlyReading && (filters.onlyTrash || byTime(sort))}
      hasMore={library.hasMore}
      loadingMore={library.loadingMore}
      onMore={library.loadMore}
      selected={selection.ids}
      onSelect={selection.update}
      onClearSelection={selection.clear}
      // In the trash bookmarks are not dragged; while an action runs, nothing starts.
      onDragStart={filters.onlyTrash || bulkBusy ? undefined : startDrag}
      dragging={!!dragging}
      draggedIds={draggedIds}
      arrowsRef={arrowsRef}
      fresh={fresh}
    />
  );
  const toastDocked = selecting && !reading;
  const noticeIdRef = useRef(0);
  const lastShownRef = useRef<{ id: number; notice: NonNullable<Notice>; docked: boolean } | null>(null);
  const [fadingNotice, setFadingNotice] = useState<{ id: number; notice: NonNullable<Notice>; docked: boolean } | null>(null);
  useLayoutEffect(() => {
    if (notice) {
      if (lastShownRef.current?.notice !== notice) noticeIdRef.current++;
      lastShownRef.current = { id: noticeIdRef.current, notice, docked: toastDocked };
      setFadingNotice(null);
      return;
    }
    const outgoing = lastShownRef.current;
    if (!outgoing) return;
    lastShownRef.current = null;
    if (!movedAside && !reducedMotion()) setFadingNotice(outgoing);
  }, [notice, toastDocked, movedAside]);
  useEffect(() => {
    if (!fadingNotice) return;
    const id = fadingNotice.id;
    const timer = window.setTimeout(() => setFadingNotice((now) => (now?.id === id ? null : now)), 220);
    return () => window.clearTimeout(timer);
  }, [fadingNotice]);

  const toast = notice?.glass ? (
    <Toast
      key="glass-toast"
      glass
      docked={toastDocked}
      raise={notice}
      action={
        // A post saved from Feeds has both (2.24.0): «Show» takes it to Bookmarks, «Undo» takes it back.
        (notice.show || notice.undo) && (
          <>
            {notice.show && (
              <button type="button" onClick={notice.show}>
                {t("add.show")}
              </button>
            )}
            {notice.undo && (
              <button type="button" onClick={notice.undo}>
                {t("notice.undo")}
              </button>
            )}
          </>
        )
      }
    >
      {notice.text}
    </Toast>
  ) : notice ? (
    <Toast
      key="status-toast"
      docked={toastDocked}
      raise={notice}
      tone={notice.alert ? "alert" : "status"}
      action={
        notice.undo ? (
          <button type="button" onClick={notice.undo} className="flex items-center gap-2 font-semibold text-[var(--np-toast-accent)]">
            {t("notice.undo")}
            <kbd className="rounded-xs bg-white/15 px-1.5 font-sans text-2xs font-normal text-white/80">{shortcut("Z")}</kbd>
          </button>
        ) : notice.show ? (
          <button type="button" onClick={notice.show} className="font-semibold text-[var(--np-toast-accent)]">
            {t("export.show")}
          </button>
        ) : (
          (notice.alert || notice.long) && (
            <span className="flex items-center gap-3">
              {notice.retry && (
                <button
                  type="button"
                  onClick={() => {
                    setNotice(null);
                    notice.retry?.();
                  }}
                  className="font-semibold text-[var(--np-toast-accent)]"
                >
                  {t("common.retry")}
                </button>
              )}
              <button type="button" aria-label={t("common.close")} onClick={() => setNotice(null)} className="text-white/70 hover:text-white">
                <Icon icon={X} size={14} />
              </button>
            </span>
          )
        )
      }
    >
      {notice.text}
    </Toast>
  ) : movedAside ? (
    <Toast
      key="moved-aside"
      docked={toastDocked}
      raise={movedAside}
      action={
        <button type="button" onClick={() => setMovedAside("")} className="font-semibold text-[var(--np-toast-accent)]">
          {t("common.ok")}
        </button>
      }
    >
      {t("library.movedAside", { path: movedAside })}
    </Toast>
  ) : null;
  const editorDocked = !!editing && wide && !sheet;
  const editorDrawer = !!editing && (!wide || !!sheet);
  const dialogOpen = surface !== null || listOpen || !!deletingCollection || !!purging || !!sheet || editorDrawer || !!feedMenu.dialogs;
  const fadingAction = fadingNotice ? noticeGhostAction(fadingNotice.notice, t) : null;
  const toastGhost = !toast && fadingNotice ? (
    <ToastGhost
      key={`toast-out-${fadingNotice.id}`}
      glass={fadingNotice.notice.glass}
      tone={fadingNotice.notice.alert ? "alert" : "status"}
      docked={fadingNotice.docked}
      action={fadingAction}
      onDone={() => setFadingNotice((now) => (now?.id === fadingNotice.id ? null : now))}
    >
      {fadingNotice.notice.text}
    </ToastGhost>
  ) : null;


  // The bundle (share-bundle.md, piece B): bottom right of the library and the feeds; gone under a
  // modal dialog, the reading mode or triage. In the tab order after the list, before the bulk bar.
  const bundleHere = (
    <Bundle
      view={bundleView({ page, filters, collections: library.collections, section, feeds, feedUid: feedPlace.feed, t })}
      viewCount={
        page === "feeds"
          ? feedPlace.feed === null
            ? (feeds?.length ?? 0)
            : 1
          : filters.tag && !filters.collectionId && !filters.search.trim() && !filters.domain
            ? (library.tags.find((tag) => tag.name === filters.tag)?.count ?? library.total)
            : narrowed
              ? library.total
              : sectionCount
      }
      barShown={selecting}
      headHeight={headHeight}
      blocked={!!reading || !!triage || surface !== null || listOpen || editorDrawer || !!purging || !!deletingCollection || !!sheet}
      drag={dragging ? { count: dragging.count, over: dragging.target?.kind === "bundle" } : null}
      collections={library.collections}
      isSupporter={!!supporter?.plan}
      storeOwner={capabilities.icloud_sync && !supporter?.plan && !!supporter?.store_entitled}
      onOpenSupporter={
        supporter?.available
          ? () => {
              // The App Store's owner without an account goes straight to the optional email.
              if (capabilities.icloud_sync && !supporter.plan && supporter.store_entitled) askTurnOnSync();
              setSurface("supporter");
            }
          : undefined
      }
      onOpen={actions.open}
      announce={setAnnouncement}
    />
  );
  const padding = pageInsetStart(narrow);
  const scrollPadding = pageScrollInset(narrow);
  const sidebar = useSidebarLayout(narrow, false);
  const [scrolled, setScrolled] = useState(false);
  const [settingsScrolled, setSettingsScrolled] = useState(false);
  const hasCollectionChildren = !!collectionNode && collectionNode.children.length > 0;
  const hasTrashNote = filters.onlyTrash && counts.trash > 0;
  const hasPending = library.pendingCount > 0;
  useLayoutEffect(
    () => measureHead(),
    [
      measureHead,
      page,
      narrow,
      wide,
      editorDocked,
      triage,
      sidebar.collapsed,
      sidebar.width,
      hasCollectionChildren,
      damaged,
      !!library.error,
      inboxBanner,
      hasTrashNote,
      filters.domain,
      filters.tag,
      hasPending,
    ],
  );
  useLayoutEffect(() => {
    setScrolled((scrollRef.current?.scrollTop ?? 0) > 4);
    if (page !== "settings") setSettingsScrolled(false);
  }, [page, filters, triage, scrollRef]);
  const prevCollapsedRef = useRef(sidebar.collapsed);
  useLayoutEffect(() => {
    const was = prevCollapsedRef.current;
    prevCollapsedRef.current = sidebar.collapsed;
    if (reading || narrow || was === sidebar.collapsed) return;
    const active = document.activeElement as HTMLElement | null;
    if (sidebar.collapsed) {
      if (!active || active === document.body || active.closest("[data-sidebar]")) {
        document.querySelector<HTMLElement>('[data-sidebar-toggle="expand"]')?.focus({ preventScroll: true });
      }
    } else if (!active || active === document.body || active.hasAttribute("data-sidebar-toggle")) {
      document.querySelector<HTMLElement>('[data-sidebar-toggle="collapse"]')?.focus({ preventScroll: true });
    }
  }, [sidebar.collapsed, narrow, reading]);
  const sidebarExpand = !narrow && sidebar.collapsed ? (
    <Hint label={t("sidebar.expand")} keys={shortcut("\\")} align="start">
      <button
        type="button"
        data-sidebar-toggle="expand"
        aria-label={t("sidebar.expand")}
        onClick={sidebar.toggleCollapsed}
        className="flex size-8 shrink-0 items-center justify-center rounded-[9px] text-icon transition-colors duration-150 hover:bg-hover hover:text-ink"
      >
        <Icon icon={PanelLeft} size={16} />
      </button>
    </Hint>
  ) : undefined;
  /** The second paragraph of «Delete collection?» when it has children (2.19.0, frame N6): they move up. */
  const deleteChildren = (c: Collection) =>
    childrenMoveUp(t, i18n.language, (findNode(collectionTree, c.id)?.children ?? []).map((n) => n.item.name));
  return (
    <div className="flex h-full flex-col bg-bg text-ink">
      {windowBar}
      <div className="flex min-h-0 flex-1">
      {/* Under the reading mode the library waits as it was (scroll, selection) and takes no focus;
          once the mode covers the window it is hidden too, or WKWebView paints its scrollbars on top. */}
      <div className={`contents ${reading && readingCovers ? "invisible" : ""}`} inert={!!reading}>
      <Sidebar
        narrow={narrow}
        filters={filters}
        settingsOpen={page === "settings"}
        duplicatesOpen={page === "duplicates"}
        counts={library.counts}
        collections={library.collections}
        tags={library.tags}
        capture={capture}
        update={update}
        onUpdate={() => setSurface("update")}
        plan={supporter?.available ? (supporterUnlocked(supporter) ? "supporter" : "free") : null}
        onSupport={() => setSurface("supporter")}
        // A store purchase without an account has no plan to show yet: its own dialog says so.
        onPlan={() => setSurface(supporter?.plan ? "plan" : "supporter")}
        badge={badge}
        onInbox={openInbox}
        onAll={() => navigate()}
        onFavorites={() => navigate({ onlyFavorites: true })}
        onReading={() => navigate({ onlyReading: true })}
        onOffline={() => navigate({ onlyOffline: true })}
        onTrash={() => navigate({ onlyTrash: true })}
        onCollection={(id) => navigate({ collectionId: id })}
        onTag={(name) => changeFilters({ tag: filters.tag === name ? null : name })}
        onSettings={() => {
          setTriage(null);
          setPage("settings");
        }}
        onDuplicates={openDuplicates}
        linksOpen={page === "links"}
        onLinks={openLinks}
        onConnect={() => setSurface("connect")}
        onNewCollection={() => {
          setNewInside(null);
          setSurface("collection");
        }}
        onNewLink={() => setSurface("add")}
        onFollowSite={() => setSurface("follow")}
        onDeleteCollection={setDeletingCollection}
        onMoveCollection={library.moveCollection}
        onRenameCollection={library.renameCollection}
        onStyleCollection={library.styleCollection}
        onNewCollectionInside={(parent) => {
          setNewInside(parent);
          setSurface("collection");
        }}
        onShareCollection={(collection) => {
          void addView({ kind: "collection", collection }).then(
            (added) => {
              setAnnouncement(addedText(t, added));
              openBundle(null);
            },
            (err) => say(describeError(err), true),
          );
        }}
        onCollectionFailed={(err) => say(describeError(err), true)}
        naming={
          naming !== null && naming.ids.length > 0
            ? {
                suggested: naming.suggested,
                count: naming.ids.length,
                color: naming.color,
                onCreate: (name) => {
                  const ids = naming.ids;
                  setNaming(null);
                  runBulk({ action: "new_collection", name }, ids);
                },
                onCancel: () => setNaming(null),
              }
            : null
        }
        dropping={dragging && { target: dragging.target }}
        onAddToBundle={addRowToBundle}
        notifications={notifications}
        onClearNotifications={clearNotifications}
        onOpenUrl={actions.open}
        feeds={feeds}
        feedsOpen={page === "feeds"}
        feedUid={feedPlace.feed}
        onFeed={openFeeds}
        mode={mode}
        onMode={switchMode}
        feedsToday={!!feedPlace.today}
        onFeedsToday={() => openFeeds(null, { today: true })}
        onFeedsSaved={() => navigate({ onlyFeed: true })}
        feedActions={feedActions}
        width={sidebar.width}
        collapsed={sidebar.collapsed}
        resizing={sidebar.resizing}
        onCollapse={sidebar.toggleCollapsed}
        onResizeStart={sidebar.startResize}
        onResizeReset={sidebar.resetWidth}
        onResizeStep={sidebar.stepWidth}
      />
      {dragging && <DragStack drag={dragging} collections={library.collections} stack={selectionDrag.stack} place={selectionDrag.place} />}
      <div className="relative flex min-w-0 flex-1 flex-col">
        <div className="flex min-h-0 flex-1">
          <main ref={mainRef} className="relative flex min-w-0 flex-1 flex-col">
            {page === "settings" ? (
              <>
                <div
                  data-drop-head
                  data-tauri-drag-region
                  data-scrolled={settingsScrolled || undefined}
                  className={`toolbar-glass relative ${padding} ${toolbarEndInset(narrow, !editorDocked)} ${sidebar.collapsed && !narrow ? "mac-lights-gap" : ""} ${pageTop} pb-2`}
                >
                  <div className={`${pageRow} gap-2`} data-tauri-drag-region>
                    {sidebarExpand}
                    <PageTitle title={t("nav.settings")} />
                  </div>
                </div>
                {/* The groups fade in under the title as the sidebar's middle does (2.17.1), not cut at a hard edge. */}
                <div
                  data-drop-area
                  onScroll={(e) => setSettingsScrolled(e.currentTarget.scrollTop > 4)}
                  className={`scroll-fade pane-scroll min-h-0 flex-1 overflow-y-auto pt-3.5 ${scrollPadding}`}
                >
                  <SettingsPage
                    theme={theme}
                    onTheme={setTheme}
                    settings={settings}
                    capture={capture}
                    onSettings={setSettings}
                    onCapture={(status) => desktop?.setCapture(status)}
                    onConnect={() => setSurface("connect")}
                    onConnectAssistant={() => setSurface("assistant")}
                    onCopy={(text) => void copy(text)}
                    onNotice={say}
                    onSaveCopy={saveBackupCopy}
                    onRestoreBackup={() => setSurface("backup")}
                    onFeedback={() => setSurface("feedback")}
                    onWelcome={() => setSurface("welcome")}
                    update={update}
                    onUpdate={() => setSurface("update")}
                    onCheckUpdates={async () => desktop?.setUpdate(await desktopOnly().checkForUpdates())}
                    dataVersion={dataVersion}
                    supporter={supporter}
                    sync={sync}
                    icloud={icloud}
                    onSync={() => setSurface("sync")}
                    onSupporter={() => setSurface("supporter")}
                    onImportFeeds={() => setSurface("importFeeds")}
                    onExportFeeds={exportFeeds}
                    previews={previews.run}
                    onRefreshPreviews={(scope) => void previews.start({ scope }).catch((err) => say(describeError(err), true))}
                    onStopPreviews={() => void previews.stop()}
                    openLinks={linkTarget}
                    onOpenLinks={(target) => {
                      setLinkTarget(target);
                      savePreference("openLinks", target);
                    }}
                  />
                </div>
              </>
            ) : page === "feeds" ? (
              <>
              <FeedsPage
                feeds={feeds ?? []}
                refreshing={feedsRefreshing}
                feedUid={feedPlace.feed}
                today={!!feedPlace.today}
                itemId={feedPlace.item}
                onFeed={openFeeds}
                onItem={(item) => setFeedPlace((place) => ({ ...place, item }))}
                narrow={narrow}
                sidebarCollapsed={sidebar.collapsed}
                leading={sidebarExpand}
                blocked={!!editing || surface !== null || !!reading || !!purging || !!deletingCollection}
                look={readerLook.look}
                aa={{
                  choice: readerLook.choice,
                  unlocked: readerLook.unlocked,
                  onChoice: readerLook.setChoice,
                  onLocked: (wish) => {
                    readerLook.wish(wish);
                    setSurface("supporter");
                  },
                  onSupporter: () => setSurface("supporter"),
                }}
                onOpen={open}
                onNotice={({ text, alert = false, undo, glass = false, show }) => setNotice({ text, alert, undo, glass, show })}
                onUnsave={(id) => unsave(id, false)}
                onUndo={undoing}
                onFollowSite={() => setSurface("follow")}
                onShowBookmark={(id) => {
                  // «Show» of a post just saved: Bookmarks, All, with the new bookmark open in the editor.
                  switchMode("bookmarks");
                  navigate();
                  void api
                    .getBookmarks({}, { id })
                    .then((found) => found.items[0] && setEditing(found.items[0]))
                    .catch(() => {});
                }}
              />
              {bundleHere}
              </>
            ) : page === "duplicates" ? (
              <DuplicatesPage
                collections={library.collections}
                narrow={narrow}
                sidebarCollapsed={sidebar.collapsed}
                leading={sidebarExpand}
                showCount={narrow || sidebar.collapsed}
                onMerged={(merged) => setNotice({ text: mergedNotice(t, merged), alert: false, undo: undoing(merged.command) })}
                onHidden={(key, ids) =>
                  setNotice({
                    text: t("duplicates.hidden", { key }),
                    alert: false,
                    undo: () => {
                      setNotice(null);
                      void api.undismissDuplicates(key, ids).catch((err) => say(describeError(err), true));
                    },
                  })
                }
                onFailed={sayAlert}
              />
            ) : page === "links" ? (
              <LinkCheckPage
                collections={library.collections}
                narrow={narrow}
                sidebarCollapsed={sidebar.collapsed}
                leading={sidebarExpand}
                showCount={narrow || sidebar.collapsed}
                onOpen={actions.open}
                onDone={(text, alert, command) => setNotice({ text, alert, undo: alert ? undefined : undoing(command) })}
                onFailed={sayAlert}
              />
            ) : triage ? (
              <Triage
                collections={library.collections}
                narrow={narrow}
                sidebarCollapsed={sidebar.collapsed}
                dockedEditor={editorDocked}
                leading={sidebarExpand}
                blocked={!!editing || surface !== null || !!purging || !!deletingCollection}
                notify={(next) => setNotice(next && { alert: false, ...next })}
                onOpen={actions.open}
                onEdit={(b, hooks) => {
                  editorFocus.current = document.activeElement as HTMLElement;
                  editHooks.current = hooks;
                  setEditing(b);
                }}
                onFinish={finishTriage}
                onLibrary={() => navigate()}
                noticeUp={!!notice || !!movedAside}
              />
            ) : (
              <>
                {/* The toolbar is glass over the list (2026-10-16); 13 + 7 px under it: room for the selection ring of the first row. */}
                <div
                  ref={headRef}
                  data-drop-head
                  data-tauri-drag-region
                  data-scrolled={scrolled || undefined}
                  className={`toolbar-glass absolute inset-x-0 top-0 z-20 flex flex-col gap-4 ${padding} ${toolbarEndInset(narrow, !editorDocked)} ${pageTop} pb-[13px]`}
                >
                  <Toolbar
                    ref={searchRef}
                    title={section}
                    count={narrowed ? t("toolbar.found", { count: library.total, total: sectionCount }) : narrow || sidebar.collapsed ? sectionCount : undefined}
                    countLive={narrowed}
                    narrow={narrow}
                    leading={sidebarExpand}
                    macLightsOffset={sidebar.collapsed && !narrow}
                    search={filters.search}
                    view={view}
                    sort={filters.onlyTrash || filters.onlyReading ? null : sort}
                    onSearch={(search) => changeFilters({ search })}
                    onView={setView}
                    onSort={setSort}
                    onImportFile={() => setSurface("importFile")}
                    onExport={exportLibrary}
                    duplicates={library.counts.duplicates}
                    onDuplicates={openDuplicates}
                    links={library.counts.links}
                    onLinks={openLinks}
                    onRead={() => openReading()}
                    readRef={readButton}
                    onShareList={openBundle}
                    bundleCount={bundleCount}
                  />
                  {collectionNode && collectionNode.children.length > 0 && (
                    <CollectionHeader
                      node={collectionNode}
                      only={filters.onlyCollection}
                      onOnly={(onlyCollection) => changeFilters({ onlyCollection })}
                      onOpen={(id) => navigate({ collectionId: id })}
                    />
                  )}
                  {damaged && (
                    <Banner
                      action={
                        <span className="flex shrink-0 gap-2">
                          <Button variant="onDanger" onClick={() => setSurface("backup")}>
                            {t("library.restore")}
                          </Button>
                          {capabilities.file_manager && (
                            <Button variant="onDanger" onClick={() => void desktopApi?.revealLibraryPlace("backups").catch((err) => say(describeError(err), true))}>
                              {t("library.openBackups")}
                            </Button>
                          )}
                        </span>
                      }
                    >
                      {latestCopy
                        ? t("library.damagedLatest", { when: copyTime(latestCopy.created_at, t, i18n.language, true) })
                        : t("library.damaged")}{" "}
                      <HelpLink topic="libraryMessages" look="inherit" onOpen={actions.open} />
                    </Banner>
                  )}
                  {library.error && (
                    <Banner
                      action={
                        <Button
                          variant="onDanger"
                          onClick={() => {
                            void library.refresh();
                            void library.refreshCatalog();
                          }}
                        >
                          {t("common.retry")}
                        </Button>
                      }
                    >
                      {library.error}
                    </Banner>
                  )}
                  {inboxBanner && (
                    // The Inbox section's way into triage (2026-10-16): a raised pill, not a banner across the
                    // page; it cannot be hidden here and goes when the inbox is empty. Elsewhere the bell tells.
                    <section aria-label={t("inbox.bannerLabel")} className="inbox-pill">
                      {inboxThumbs.length > 0 && (
                        <span className="nt-thumbs" aria-hidden>
                          {inboxThumbs.slice(0, 3).map((b) => (
                            <span key={b.id} className="nt-thumb">
                              <Preview b={b} small />
                            </span>
                          ))}
                        </span>
                      )}
                      <p className="inbox-pill-text">
                        <b>{t("notifications.inboxTitle", { count: counts.inbox })}</b>
                        <span>{inboxLine(counts, t)}</span>
                      </p>
                      <button type="button" onClick={openTriage} className="inbox-pill-sort">
                        {t("inbox.sort")}
                        <Icon icon={ChevronRight} size={13} />
                      </button>
                    </section>
                  )}
                  {filters.onlyTrash && counts.trash > 0 && (
                    // Frame 25: how long the trash keeps things, what restoring brings back, and emptying it.
                    <div className="flex items-center gap-3 rounded-xl bg-panel py-1.5 pr-1.5 pl-3 text-sm text-icon">
                      <p className="min-w-0 flex-1 py-1">{t("trash.note")}</p>
                      <button
                        type="button"
                        onClick={() => setPurging("all")}
                        className="flex h-[27px] shrink-0 items-center rounded-md border border-border bg-card px-2.5 text-xs font-medium text-ink transition-colors duration-150 hover:bg-hover"
                      >
                        {t("trash.empty")}
                      </button>
                    </div>
                  )}
                  {(filters.tag || filters.domain || library.pendingCount > 0) && (
                    <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
                      {filters.domain && (
                        <button
                          type="button"
                          onClick={() => changeFilters({ domain: null })}
                          className="flex items-center gap-1 rounded-sm bg-accent-soft px-2 py-0.5 text-on-accent-soft"
                          aria-label={t("toolbar.clearDomain", { domain: filters.domain })}
                        >
                          {t("toolbar.domainChip", { domain: filters.domain })}
                          <Icon icon={X} size={12} />
                        </button>
                      )}
                      {filters.tag && (
                        <button
                          type="button"
                          onClick={() => changeFilters({ tag: null })}
                          className="flex items-center gap-1 rounded-sm bg-accent-soft px-2 py-0.5 text-on-accent-soft"
                          aria-label={t("toolbar.clearTag", { tag: filters.tag })}
                        >
                          #{filters.tag}
                          <Icon icon={X} size={12} />
                        </button>
                      )}
                      {library.pendingCount > 0 && (
                        <button
                          type="button"
                          onClick={library.reveal}
                          className="flex items-center gap-1 rounded-sm bg-accent px-2 py-0.5 font-medium text-on-accent"
                        >
                          {t("library.newBookmarks", { count: library.pendingCount })}
                          <Icon icon={ChevronDown} size={12} />
                        </button>
                      )}
                    </div>
                  )}
                </div>
                <div
                  ref={scrollRef}
                  data-scroll="main"
                  data-drop-area
                  onScroll={(e) => setScrolled(e.currentTarget.scrollTop > 4)}
                  style={{ paddingTop: headHeight + 7, scrollPaddingTop: headHeight + 8 }}
                  className={`min-h-0 flex-1 overflow-y-auto pane-scroll ${scrollPadding} ${selecting ? "pb-[120px]" : "pb-8"}`}
                >
                  {content}
                </div>
                {bundleHere}
                {selecting && (
                  // Frames 04 and 27: the bar 24 px above the bottom, a message under it when there is one, notices above it.
                  <div
                    className="pointer-events-none absolute inset-x-0 bottom-6 z-30 flex flex-col items-center gap-2 px-4 *:pointer-events-auto"
                  >
                    {toastDocked && (toast ?? (toastGhost && fadingNotice?.docked ? toastGhost : null))}
                    <SelectionBar
                      count={selection.ids.size}
                      hidden={selection.hidden}
                      narrowed={narrowed}
                      trash={filters.onlyTrash}
                      allStarred={selection.allStarred}
                      inReading={filters.onlyReading}
                      busy={bulkBusy}
                      collections={library.collections}
                      tags={library.tags}
                      actions={selectionActions}
                      onClear={selection.clear}
                      dragging={!!dragging}
                    />
                  </div>
                )}
              </>
            )}
          </main>
          {editorDocked && (
            <aside className={`w-[380px] shrink-0 editor-dock-in overflow-y-auto pane-scroll border-l border-border bg-card pt-0 pb-6 ${panelScrollInset}`} aria-label={t("editor.label")}>
              <header
                className="sticky top-0 z-10 -ml-6 -mr-[max(0px,calc(1.5rem_-_var(--scrollbar-room)))] mb-4 flex h-[52px] shrink-0 items-center justify-between bg-card pl-6 pr-[max(24px,calc(var(--win-controls-end,0px)_-_var(--scrollbar-room)))]"
                data-tauri-drag-region
              >
                <h2 className="select-none text-lg font-semibold" data-tauri-drag-region>{t("editor.label")}</h2>
                <span className="flex items-center gap-1.5">
                  <button
                    type="button"
                    aria-label={t("editor.close")}
                    onClick={closeEditor}
                    className="flex size-[30px] items-center justify-center rounded-md text-icon hover:bg-hover hover:text-ink"
                  >
                    <Icon icon={X} />
                  </button>
                  <span aria-hidden>
                    <Kbd>Esc</Kbd>
                  </span>
                </span>
              </header>
              {editor}
            </aside>
          )}
        </div>
      </div>
      </div>
      </div>

      {editorDrawer && (
        <Dialog title={t("editor.label")} drawer back={false} onClose={closeEditor}>
          {editor}
        </Dialog>
      )}
      {(surface === "add" || surface === "follow") && (
        <AddSheet
          toFollow={surface === "follow"}
          collections={library.collections}
          destination={destinationOf(filters)}
          collectionId={filters.collectionId}
          onClose={() => setSurface(null)}
          onDropFile={(files) => {
            setSurface(null);
            dropFile(files);
          }}
          onShow={(b) => {
            setSurface(null);
            editorFocus.current = null;
            setEditing(b);
          }}
          onShowFeed={(uid) => {
            setSurface(null);
            openFeeds(uid);
          }}
          onImportList={(url) => {
            setSurface(null);
            if (!openRequests.push({ kind: "kpin-url", url })) say(t("add.dropImportBusy"), true);
          }}
          onSave={async (link) => {
            const added = await saveLink(link);
            if (added.existing) return added.bookmark;
            setSurface(null);
            return null;
          }}
        />
      )}
      {(surface === "import" || surface === "importFeeds" || surface === "importFile") && (
        <ImportDialog
          // A new surface or a new dropped file is a new dialog: its first state is the file.
          key={`${surface}:${droppedFile?.surface === surface ? droppedFile.name : ""}`}
          kind={surface === "importFeeds" ? "feeds" : surface === "importFile" ? "any" : "bookmarks"}
          file={droppedFile?.surface === surface ? droppedFile : undefined}
          onClose={() => setSurface(null)}
          onList={(file) => {
            setSurface(null);
            if (!openRequests.push({ kind: "kpin", ...file })) say(t("add.dropImportBusy"), true);
          }}
          onRestore={(file) => {
            setDroppedFile({ ...file, surface: "restore" });
            setSurface("restore");
          }}
          onImport={async (content, toInbox) => {
            const summary = await api.importHtmlBookmarks(content, toInbox);
            if (importOffer) endImportOffer();
            await Promise.all([library.refresh(), library.refreshCatalog()]);
            return summary;
          }}
          onOpenInbox={() => {
            setSurface(null);
            openInbox();
          }}
        />
      )}
      {listOpen && list.request && (
        <ListImportDialog
          key={list.id}
          request={list.request}
          onBusy={openRequests.setBusy}
          collections={library.collections}
          onClose={() => openRequests.done()}
          onImported={async () => {
            await Promise.all([library.refresh(), library.refreshCatalog()]);
          }}
          onShowCollection={(id) => {
            openRequests.done();
            setTriage(null);
            setPage("library");
            navigate({ collectionId: id });
          }}
          onCheckUpdates={() => {
            // As «Update» of the sync dialog: the version on offer, or Settings → Updates.
            if (offer(update)) return setSurface("update");
            setTriage(null);
            setPage("settings");
          }}
          onOpen={actions.open}
        />
      )}
      {surface === "restore" && (
        <RestoreDialog
          after={icloudRestore.turnedOff ? <IcloudOffNote onTurnOn={() => setSurface("sync")} /> : undefined}
          key={droppedFile?.surface === "restore" ? droppedFile.name : ""}
          file={droppedFile?.surface === "restore" ? droppedFile : undefined}
          onClose={() => setSurface(null)}
          onRestore={async (content, mode) => {
            const outcome = await api.restoreLibrary(content, mode);
            if (outcome.outcome === "restored") {
              void icloudRestore.restored();
              // After a replace no open editor or selection points at a bookmark that is gone.
              closeEditor();
              selection.clear();
              let reset = false;
              if (mode === "replace") {
                library.replaced();
                // The bundle holds ids: in another library they would be other bookmarks.
                bundle.clear();
                reset = resetBookmarksPlace();
              }
              await Promise.all([...(reset ? [] : [library.refresh()]), library.refreshCatalog()]);
            }
            return outcome;
          }}
          onShowBackups={!capabilities.file_manager ? undefined : () => void desktopApi?.revealLibraryPlace("backups").catch((err) => say(describeError(err), true))}
        />
      )}
      {surface === "backup" && (
        <BackupRestoreDialog
          after={icloudRestore.turnedOff ? <IcloudOffNote onTurnOn={() => setSurface("sync")} /> : undefined}
          current={counts.total}
          onClose={() => setSurface(null)}
          onRestored={async () => {
            void icloudRestore.restored();
            // The whole library changed: nothing open may point at what is gone.
            closeEditor();
            selection.clear();
            library.replaced();
            bundle.clear();
            const reset = resetBookmarksPlace();
            setDataVersion((version) => version + 1);
            await Promise.all([...(reset ? [] : [library.refresh()]), library.refreshCatalog()]);
          }}
        />
      )}
      {surface === "feedback" && (
        <FeedbackDialog draft={feedbackDraft} onDraft={setFeedbackDraft} onClose={() => setSurface(null)} />
      )}
      {surface === "collection" && (
        <CollectionDialog
          title={newInside ? t("collection.titleInside", { name: newInside.name }) : undefined}
          onClose={() => setSurface(null)}
          onCreate={async (name) => {
            await api.createCollection(name, newInside?.id ?? null);
            await library.refreshCatalog();
            setSurface(null);
          }}
        />
      )}
      {surface === "selectionCollection" && (
        <CollectionDialog
          initial={offeredName(collectionDialogIds ?? undefined)}
          onClose={() => {
            setCollectionDialogIds(null);
            setSurface(null);
          }}
          onCreate={async (name) => {
            const ids = collectionDialogIds ?? [...selection.ids];
            const result = await api.bulkUpdate(ids, { action: "new_collection", name });
            await library.refreshCatalog();
            setCollectionDialogIds(null);
            setSurface(null);
            say(bulkNotice(t, { action: "new_collection", name }, result.count), false, undoing(result.command));
          }}
        />
      )}
      {surface === "supporter" && (
        <SupporterDialog
          sandbox={!!supporter?.sandbox}
          email={supporter?.email ?? null}
          awaitingSignIn={!!supporter?.awaiting_sign_in}
          paidAgain={!!supporter?.paid_again}
          paid={!!supporter?.plan}
          planUnknown={!!supporter?.plan_unknown}
          supporter={supporter}
          icloud={icloud}
          onSync={() => setSurface("sync")}
          onClose={() => setSurface(null)}
          onSignIn={() => setSurface("signIn")}
          pendingEmail={supporter?.deletion_pending ?? null}
          onDelete={(supporter?.email && !supporter.plan) || supporter?.deletion_pending ? () => setSurface("deleteAccount") : undefined}
        />
      )}
      {surface === "signIn" && (
        <SignInDialog onClose={() => setSurface(null)} onPlans={() => setSurface("supporter")} onDelete={() => setSurface("deleteAccount")} />
      )}
      {/* Kept open after the account is gone: it says so, signed out. */}
      {surface === "deleteAccount" && supporter && <AccountDeletionDialog supporter={supporter} onClose={() => setSurface(null)} />}
      {surface === "plan" && supporter?.plan && (
        <PlanDialog
          supporter={supporter}
          badge={badge}
          onBadge={(shown) => {
            setBadge(shown);
            savePreference("supporterBadge", shown ? "on" : "off");
          }}
          onClose={() => setSurface(null)}
          onUpgrade={() => {
            setUpgradeFrom(supporter.plan);
            setSurface("upgrade");
          }}
          onDelete={() => setSurface("deleteAccount")}
          sync={sync}
          icloud={icloud}
          onSync={() => setSurface("sync")}
        />
      )}
      {surface === "sync" && (sync || icloud || capabilities.icloud_sync) && (
        <SyncSurface
          icloud={icloud}
          onIcloud={setIcloud}
          supporter={supporter}
          onAddEmail={() => {
            askTurnOnSync();
            setSurface("supporter");
          }}
          onShowBookmark={(bookmark) => {
            setSurface(null);
            setEditing(bookmark, "notes");
          }}
          status={sync}
          plan={supporter?.plan ?? null}
          onStatus={setSync}
          onClose={() => setSurface(null)}
          onCopy={(text) => void copy(text)}
          onOpen={actions.open}
          onUpdate={() => {
            // No version on offer yet: Settings → Updates, where it is checked for.
            if (offer(update)) return setSurface("update");
            setSurface(null);
            setTriage(null);
            setPage("settings");
          }}
          onRenew={() => setSurface(supporter?.plan ? "plan" : "supporter")}
          onSignIn={() => setSurface("signIn")}
        />
      )}
      {/* Supporter → the one-time purchase from a subscription (sheet 45): the plans dialog with it only,
          about the subscription as it was when the switch was chosen. */}
      {surface === "upgrade" && supporter && upgradeFrom && (
        <SupporterDialog
          sandbox={!!supporter.sandbox}
          email={supporter.email ?? null}
          paid
          upgrade={upgradeFrom}
          onClose={() => setSurface(null)}
          onSignIn={() => setSurface("signIn")}
        />
      )}
      {overlays}
      {surface === "connect" && (
        <ConnectDialog capture={capture} onOpen={actions.open} onClose={() => setSurface(null)} />
      )}
      {deletingCollection && (
        <ConfirmDialog
          title={t("confirm.deleteCollection")}
          text={t("confirm.deleteCollectionText", { name: deletingCollection.name })}
          more={deleteChildren(deletingCollection)}
          confirm={t("confirm.delete")}
          onClose={() => setDeletingCollection(null)}
          onConfirm={async () => {
            await api.deleteCollection(deletingCollection.id);
            if (filters.collectionId === deletingCollection.id) navigate();
            await Promise.all([library.refresh(), library.refreshCatalog()]);
            setDeletingCollection(null);
            say(t("notice.deleted"));
          }}
        />
      )}

      {purging && (
        // Frame 26: deleting for good is confirmed every time and cannot be undone.
        <ConfirmDialog
          title={purging === "all" ? t("confirm.emptyTrash") : t("confirm.deleteForever")}
          text={
            purging === "all"
              ? t("confirm.emptyTrashText", { count: counts.trash })
              : "selected" in purging
                ? t("confirm.emptyTrashText", { count: purging.selected.length })
                : t("confirm.deleteForeverText", { title: purging.title || purging.url })
          }
          confirm={t("confirm.deleteForeverButton")}
          onClose={() => setPurging(null)}
          onConfirm={async () => {
            if (purging === "all") {
              const count = await api.emptyTrash();
              say(t("notice.emptied", { count }));
            } else if ("selected" in purging) {
              const count = await api.deleteForeverMany(purging.selected);
              selection.clear();
              say(t("bulk.purged", { count }));
            } else {
              await api.deleteForever(purging.id);
              say(t("notice.purged"));
            }
            setPurging(null);
          }}
        />
      )}

      {sheet && page === "library" && !triage && sheetBookmarks.length > 0 && (
        <ReadingSheet
          bookmarks={sheetBookmarks}
          collections={library.collections}
          index={Math.min(sheet.index, sheetBookmarks.length - 1)}
          section={section}
          narrow={narrow}
          aa={{
            choice: readerLook.choice,
            unlocked: readerLook.unlocked,
            onChoice: readerLook.setChoice,
            onLocked: (wish) => {
              readerLook.wish(wish);
              setSurface("supporter");
            },
            onSupporter: () => setSurface("supporter"),
          }}
          onIndex={(index) => {
            setSheet({ ...sheet, index });
            const b = sheetBookmarks[index];
            if (selectionRef.current.ids.has(b.id)) selectionRef.current.setLast(b.id);
          }}
          onOpen={open}
          onEdit={actions.edit}
          onExpand={filters.onlyTrash ? undefined : (b) => openReading(b.id)}
          onFavorite={actions.favorite}
          onClose={() => setSheet(null)}
          onSaveOffline={saveOfflineCopy}
          onRemoveOffline={removeOfflineCopy}
          look={readerLook.look}
        />
      )}
      {reading && (
        <ReadingMode
          narrow={narrow}
          collections={library.collections}
          origin={readingOrigin}
          source={reading.source}
          start={reading.start}
          section={{
            name: section,
            reading: filters.onlyReading,
            available: !filters.onlyTrash,
            items: library.bookmarks,
            hasMore: library.hasMore,
            onMore: library.loadMore,
          }}
          onOpen={open}
          onMarkRead={(b) => readingChange(b, { action: "read", read: true })}
          onRemove={(b) => readingChange(b, { action: "reading", reading: false })}
          onClose={closeReading}
          onCovers={setReadingCovers}
          onSaveOffline={saveOfflineCopy}
          onRemoveOffline={removeOfflineCopy}
          look={readerLook.look}
          windowBar={windowBar}
          sidebarCollapsed={sidebar.collapsed}
          onToggleSidebar={sidebar.toggleCollapsed}
          aa={{
            choice: readerLook.choice,
            unlocked: readerLook.unlocked,
            onChoice: readerLook.setChoice,
            onLocked: (wish) => {
              readerLook.wish(wish);
              setSurface("supporter");
            },
            onSupporter: () => setSurface("supporter"),
          }}
        />
      )}
      {feedMenu.dialogs}
      {/* NP-123: a click that selects or unselects is said, not only shown; not a status, so notices stay apart. */}
      <p aria-live="polite" data-announcer className="sr-only">
        {announcement}
      </p>
      {!toastDocked && (toast ?? (!dialogOpen && toastGhost && !fadingNotice?.docked ? toastGhost : null))}
      {veil && <DropZone state={veil.file ?? { link: true, hint: veilHint(veil.inbox) }} area={veil.area} />}
    </div>
  );
}

function noticeGhostAction(notice: NonNullable<Notice>, t: AppState["t"]) {
  if (notice.glass) {
    return (
      <>
        {notice.show && <span>{t("add.show")}</span>}
        {notice.undo && <span>{t("notice.undo")}</span>}
      </>
    );
  }
  if (notice.undo) {
    return (
      <span className="flex items-center gap-2 font-semibold text-[var(--np-toast-accent)]">
        {t("notice.undo")}
        <kbd className="rounded-xs bg-white/15 px-1.5 font-sans text-2xs font-normal text-white/80">{shortcut("Z")}</kbd>
      </span>
    );
  }
  if (notice.show) return <span className="font-semibold text-[var(--np-toast-accent)]">{t("export.show")}</span>;
  if (notice.alert || notice.long) {
    return (
      <span className="flex items-center gap-3">
        {notice.retry && <span className="font-semibold text-[var(--np-toast-accent)]">{t("common.retry")}</span>}
        <Icon icon={X} size={14} className="text-white/70" />
      </span>
    );
  }
  return undefined;
}

function gridClass(narrow: boolean, dense: boolean) {
  if (dense) return `grid gap-x-4 gap-y-[22px] ${narrow ? "grid-cols-[repeat(auto-fill,minmax(136px,1fr))]" : "grid-cols-[repeat(auto-fill,minmax(172px,1fr))]"}`;
  return `grid gap-x-6 gap-y-7 ${narrow ? "grid-cols-[repeat(auto-fill,minmax(190px,1fr))]" : "grid-cols-[repeat(auto-fill,minmax(240px,1fr))]"}`;
}
