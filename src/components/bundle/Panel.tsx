import { KeyboardEvent, ReactNode, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, Code2, Copy, Download, ExternalLink, FileText, Globe, Link2, Pencil, Plus, Sparkles, Trash2, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { api } from "../../services/api";
import {
  ADDME_TERMS_URL,
  AUTHOR_LINKS_MAX,
  bundle,
  BUNDLE_PREFS,
  bundleLicenseShort,
  BundleSnapshot,
  BundleState,
  EditingPublished,
  hydrateDraft,
  isBundleLicense,
  itemCount,
  nextDraftId,
  parseSavedDraft,
  parseStoredAuthorLinks,
  serializeDraft,
  TITLE_LEN,
  titleOf,
  toModel,
} from "../../services/bundle";
import {
  bundleApi,
  type AddmeAuthStatus,
  type BundleDraftRecord,
  type BundleModel,
  type PublishedListRecord,
  type PublishVisibility,
} from "../../services/bundleApi";
import { capabilities } from "../../platform/capabilities";
import { describeError, toCommandError } from "../../services/errors";
import { composing } from "../../services/ime";
import { listMarkdown, MAX_BYTES, readDraft, slugify, titleFileName } from "../../services/listText";
import { savePreference, storedValue } from "../../services/preferences";
import { Icon } from "../icons";
import { Button } from "../ui/Button";
import { Menu } from "../ui/Menu";
import { pruneBundle, viewBookmarks } from "./actions";
import { EmptyState } from "./EmptyState";
import { Section } from "./Section";

/** The bundle is built again this long after its last change while the panel is open. */
const BUILD_DELAY = 250;
/** Above this the footer shows the size, in ochre; over `MAX_BYTES` it is an error. */
const SIZE_SHOWN = 1.6 * 1024 * 1024;
const NOTICE_MS = 8000;

/** Track whether remembered author/license preferences have been seeded into the live bundle store this session. */
let prefsSeeded = false;

type Notice = { text: string; actions: { label: string; run: () => void }[]; alert?: boolean; persist?: boolean };
/** The last build: its text and size, or, past a limit, the size it would have and no text; or why it failed. */
type Built = { text: string; bytes: number; over: boolean } | { error: string };
type PendingAuthAction =
  | { kind: "publish"; visibility: PublishVisibility }
  | { kind: "update" }
  | { kind: "delete"; record: PublishedListRecord };

/**
 * The bundle panel (K7a, K7b): 380 px, non-modal, its bottom 12 px above the capsule in every
 * state. The header holds the inline title, the meta line, «Add description and author», Clear
 * and ×; «Add {view} · N» sits under the meta line; the middle scrolls the sections; the footer
 * has Copy as Markdown and Save .kpin…, with the notices of Save, Copy and Clear above them.
 */
export function Panel({
  id,
  state,
  bottom,
  height,
  dragging,
  over,
  add,
  isSupporter = false,
  storeOwner = false,
  onOpenSupporter,
  onOpen,
  onFlushDraft,
  onDeleteDraft,
  onClose,
}: {
  id: string;
  state: BundleState;
  bottom: number;
  height: number;
  dragging: boolean;
  over: boolean;
  /** «Add {view} · N», while the view on screen can be added. */
  add: { label: string; onAdd: () => void } | null;
  isSupporter?: boolean;
  /** An App Store purchase without an account: Supporter is theirs, and Author lists still need the email that verifies the author. */
  storeOwner?: boolean;
  onOpenSupporter?: () => void;
  /** Opens a created shortlink in the browser. */
  onOpen?: (url: string) => void;
  onFlushDraft?: (current?: BundleState) => Promise<void>;
  onDeleteDraft?: (id: string) => Promise<void>;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const titleId = useId();
  const editorTabId = useId();
  const listsTabId = useId();
  const panelBodyId = useId();
  const root = useRef<HTMLDivElement>(null);
  const editorTabRef = useRef<HTMLButtonElement>(null);
  const listsTabRef = useRef<HTMLButtonElement>(null);
  const emptyButton = useRef<HTMLButtonElement>(null);
  const shareButton = useRef<HTMLButtonElement>(null);
  const footerActions = useRef<HTMLDivElement>(null);
  const authInputRef = useRef<HTMLInputElement>(null);
  const [tab, setTab] = useState<"editor" | "lists">("editor");
  const tabIntentRef = useRef<"editor" | "lists">("editor");
  const [drafts, setDrafts] = useState<BundleDraftRecord[]>([]);
  const [publishedLists, setPublishedLists] = useState<PublishedListRecord[]>([]);
  const [details, setDetails] = useState(false);
  const [openRow, setOpenRow] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [shareMenu, setShareMenu] = useState<DOMRect | null>(null);
  const [busy, setBusy] = useState(false);
  const [built, setBuilt] = useState<Built | null>(null);
  const [addmeAuth, setAddmeAuth] = useState<AddmeAuthStatus | null>(null);
  const [authPrompt, setAuthPrompt] = useState<{ step: "email" | "code"; email: string; code: string; busy: boolean; error: string } | null>(null);
  const pendingAuthActionRef = useRef<PendingAuthAction | null>(null);
  const title = titleOf(state, t);
  const count = itemCount(state);
  const empty = count === 0;
  const savedCount = drafts.length + publishedLists.length;
  const canUpdateInPlace = Boolean(state.editing && state.editing.visibility !== "unlisted");

  // Seed remembered author identity and license once before first paint for fresh empty drafts
  // (never overwriting hydrated saved drafts or later edits/Undo).
  useLayoutEffect(() => {
    if (prefsSeeded) return;
    prefsSeeded = true;
    const current = bundle.get();
    if (itemCount(current) > 0 || current.titleEdited || current.description || current.editing !== null) return;
    const savedName = storedValue(BUNDLE_PREFS.authorName);
    const savedUrl = storedValue(BUNDLE_PREFS.authorUrl);
    const savedBio = storedValue(BUNDLE_PREFS.authorBio);
    const savedLinks = parseStoredAuthorLinks(storedValue(BUNDLE_PREFS.authorLinks));
    const savedLicense = storedValue(BUNDLE_PREFS.license);
    if (!current.author && savedName) bundle.setAuthor(savedName);
    if (!current.authorUrl && savedUrl) bundle.setAuthorUrl(savedUrl);
    if (!current.authorBio && savedBio) bundle.setAuthorBio(savedBio);
    if (current.authorLinks.length === 0 && savedLinks.length > 0) bundle.setAuthorLinks(savedLinks);
    if (isBundleLicense(savedLicense) && savedLicense !== current.license) bundle.setLicense(savedLicense);
  }, []);
  useEffect(() => {
    const op = authOpRef.current;
    void bundleApi
      .getAuthStatus()
      .then((st) => alive.current && authOpRef.current === op && setAddmeAuth(st))
      .catch(() => {});
  }, [isSupporter]);
  const authStep = authPrompt?.step ?? null;
  useEffect(() => {
    if (authStep) authInputRef.current?.focus();
  }, [authStep]);
  // Opening focuses the first row, or the empty state's button.
  useLayoutEffect(() => {
    const first = root.current?.querySelector<HTMLElement>("[data-bundle-row] button") ?? emptyButton.current;
    (first ?? root.current?.querySelector<HTMLElement>("button"))?.focus();
  }, []);
  useEffect(() => {
    if (!notice || notice.persist) return;
    const timer = window.setTimeout(() => setNotice(null), NOTICE_MS);
    return () => window.clearTimeout(timer);
  }, [notice]);

  // The model changes only with what goes into the list, not with the panel's own state.
  const model = useMemo(
    () => toModel(state, t),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [state.sections, state.title, state.titleEdited, state.description, state.icon, state.author, state.authorUrl, state.authorBio, state.authorLinks, state.homepage, state.license, t],
  );
  // The background build drives the size line; `BUILD_DELAY` waits out typing. Save and Copy
  // always build anew.
  const runs = useRef(0);
  const pending = useRef(0);
  useEffect(() => {
    if (empty) return setBuilt(null);
    const run = ++runs.current;
    const timer = window.setTimeout(() => void build(model).then((next) => alive.current && run === runs.current && setBuilt(next)), BUILD_DELAY);
    pending.current = timer;
    return () => {
      window.clearTimeout(timer);
      runs.current++;
    };
  }, [model, empty]);
  /** Builds the list; items gone from the library leave the bundle with their meta line. */
  const build = async (next: BundleModel): Promise<Built> => {
    try {
      const result = await bundleApi.build(next);
      if (result.left > 0) void pruneBundle();
      if (result.too_big !== null) return { text: "", bytes: result.too_big, over: true };
      if (result.items === 0) return { error: t("bundle.nothingToShare") };
      return { text: result.text, bytes: new TextEncoder().encode(result.text).length, over: false };
    } catch (err) {
      return { error: describeError(err) };
    }
  };
  const bytes = built && "text" in built ? built.bytes : 0;
  const tooBig = !!built && "over" in built && built.over;
  const megabytes = (n: number) => new Intl.NumberFormat(i18n.language, { style: "unit", unit: "megabyte", maximumFractionDigits: 1 }).format(n / 1024 / 1024);
  const sizeLine = tooBig
    ? bytes > MAX_BYTES
      ? t("bundle.tooBig", { size: megabytes(bytes) })
      : t("bundle.tooBigNoSize")
    : built && "error" in built
      ? built.error
      : bytes > SIZE_SHOWN
        ? t("bundle.size", { size: megabytes(bytes) })
        : "";
  const blocked = empty || tooBig || busy || Boolean(authPrompt?.busy);
  useEffect(() => {
    if (blocked) setShareMenu(null);
  }, [blocked]);

  /**
   * The text for what is on screen now, always built anew: a bookmark trashed since the last build
   * is never written, whatever the model says.
   */
  const fresh = async (): Promise<string | null> => {
    // This build stands for the pending background one: no second build follows it.
    window.clearTimeout(pending.current);
    const run = ++runs.current;
    const result = await build(model);
    if (alive.current && run === runs.current) setBuilt(result);
    return "text" in result && !result.over ? result.text : null;
  };
  // A second click before the first one's dialog is up would open another: the guard is a ref,
  // set at once, not `busy`, which only changes on the next render.
  const inFlight = useRef(false);
  const authOpRef = useRef(0);
  const authBusyRef = useRef(false);
  const alive = useRef(true);
  const dismissAuthPrompt = () => {
    const wasInAuth = Boolean(document.activeElement?.closest("[data-bundle-addme-auth]"));
    authOpRef.current += 1;
    authBusyRef.current = false;
    pendingAuthActionRef.current = null;
    if (wasInAuth) {
      const target =
        shareButton.current && !shareButton.current.disabled
          ? shareButton.current
          : root.current?.querySelector<HTMLElement>("button:not([disabled]):not([tabindex='-1'])");
      target?.focus();
    }
    setAuthPrompt(null);
  };
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const refreshSaved = useCallback(async () => {
    try {
      const [nextDrafts, nextPublished] = await Promise.all([bundleApi.listDrafts(), bundleApi.listPublished()]);
      if (!alive.current) return;
      setDrafts(nextDrafts);
      setPublishedLists(nextPublished);
    } catch {
      // Ignore transient local DB errors.
    }
  }, []);
  useEffect(() => {
    void refreshSaved();
  }, [refreshSaved]);

  const hydrateLibrary = async () => {
    const [allBookmarks, cols, feeds] = await Promise.all([viewBookmarks({}), api.getCollections(), api.listFeeds()]);
    return {
      bookmarksById: new Map(allBookmarks.map((b) => [b.id, b])),
      collectionsById: new Map(cols.map((c) => [c.id, c])),
      feedsByUid: new Map(feeds.map((f) => [f.uid, f])),
    };
  };

  const openEditorTab = () => {
    tabIntentRef.current = "editor";
    setTab("editor");
  };

  const openListsTab = async () => {
    tabIntentRef.current = "lists";
    setShareMenu(null);
    await onFlushDraft?.();
    await refreshSaved();
    if (alive.current && tabIntentRef.current === "lists") setTab("lists");
  };

  const onTabKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "ArrowLeft" || e.key === "ArrowRight" || e.key === "Home" || e.key === "End") {
      e.preventDefault();
      const next: "editor" | "lists" =
        e.key === "Home" ? "editor" : e.key === "End" ? "lists" : tabIntentRef.current === "editor" ? "lists" : "editor";
      if (next === "editor") {
        openEditorTab();
        editorTabRef.current?.focus();
      } else {
        void openListsTab();
        listsTabRef.current?.focus();
      }
    }
  };

  const createNewDraft = async () => {
    if (inFlight.current || authBusyRef.current) return;
    dismissAuthPrompt();
    inFlight.current = true;
    setBusy(true);
    try {
      await onFlushDraft?.();
      if (!alive.current) return;
      bundle.newDraft();
      setOpenRow(null);
      setNotice(null);
      await refreshSaved();
      if (alive.current) {
        openEditorTab();
        requestAnimationFrame(() => (emptyButton.current ?? root.current?.querySelector<HTMLElement>("input"))?.focus());
      }
    } finally {
      inFlight.current = false;
      if (alive.current) setBusy(false);
    }
  };

  const openDraftRecord = async (rec: BundleDraftRecord) => {
    if (inFlight.current || authBusyRef.current) return;
    dismissAuthPrompt();
    inFlight.current = true;
    setBusy(true);
    try {
      await onFlushDraft?.();
      const parsed = parseSavedDraft(rec.model_json);
      if (!parsed) {
        if (alive.current) setNotice({ text: t("lists.notList"), actions: [], alert: true });
        return;
      }
      const { bookmarksById, collectionsById, feedsByUid } = await hydrateLibrary();
      if (!alive.current) return;
      const matched = rec.editing_id ? publishedLists.find((p) => p.id === rec.editing_id) : undefined;
      const editing: EditingPublished | null = matched
        ? {
            id: matched.id,
            url: matched.url,
            visibility: (matched.visibility === "author" || matched.visibility === "community" ? matched.visibility : "unlisted") as PublishVisibility,
            tier: matched.tier,
            deleteToken: matched.delete_token ?? "",
            publishedAt: matched.published_at,
          }
        : null;
      const { snapshot, left } = hydrateDraft(parsed, bookmarksById, collectionsById, feedsByUid, editing);
      bundle.loadDraft(snapshot, left, rec.id);
      await onFlushDraft?.(bundle.get());
      await refreshSaved();
      if (alive.current) {
        setOpenRow(null);
        setNotice(null);
        openEditorTab();
      }
    } catch (err) {
      if (alive.current) setNotice({ text: describeError(err), actions: [], alert: true });
    } finally {
      inFlight.current = false;
      if (alive.current) setBusy(false);
    }
  };

  const deleteDraftRecord = async (id: string) => {
    if (inFlight.current || authBusyRef.current) return;
    inFlight.current = true;
    setBusy(true);
    try {
      await (onDeleteDraft ? onDeleteDraft(id) : bundleApi.deleteDraft(id));
      if (!alive.current) return;
      if (bundle.get().draftId === id) {
        bundle.newDraft();
      }
      await refreshSaved();
    } catch (err) {
      if (alive.current) setNotice({ text: describeError(err), actions: [], alert: true });
    } finally {
      inFlight.current = false;
      if (alive.current) setBusy(false);
    }
  };

  const reopenPublishedRecord = async (rec: PublishedListRecord) => {
    if (inFlight.current || authBusyRef.current) return;
    dismissAuthPrompt();
    inFlight.current = true;
    setBusy(true);
    try {
      await onFlushDraft?.();
      const parsed = parseSavedDraft(rec.model_json);
      if (!parsed) {
        if (alive.current) setNotice({ text: t("lists.notList"), actions: [], alert: true });
        return;
      }
      const { bookmarksById, collectionsById, feedsByUid } = await hydrateLibrary();
      if (!alive.current) return;
      const editing: EditingPublished = {
        id: rec.id,
        url: rec.url,
        visibility: (rec.visibility === "author" || rec.visibility === "community" ? rec.visibility : "unlisted") as PublishVisibility,
        tier: rec.tier,
        deleteToken: rec.delete_token ?? "",
        publishedAt: rec.published_at,
      };
      const { snapshot, left } = hydrateDraft(parsed, bookmarksById, collectionsById, feedsByUid, editing);
      const editDraftId = `edit-${rec.id}`;
      bundle.loadDraft(snapshot, left, editDraftId);
      await onFlushDraft?.(bundle.get());
      await refreshSaved();
      if (alive.current) {
        setOpenRow(null);
        setNotice(null);
        openEditorTab();
      }
    } catch (err) {
      if (alive.current) setNotice({ text: describeError(err), actions: [], alert: true });
    } finally {
      inFlight.current = false;
      if (alive.current) setBusy(false);
    }
  };

  const deletePublishedRecord = async (rec: PublishedListRecord) => {
    if (inFlight.current || authBusyRef.current) return;
    inFlight.current = true;
    setBusy(true);
    setNotice(null);
    try {
      await bundleApi.deletePublished(rec.id, rec.delete_token ?? "");
      if (!alive.current) return;
      if (bundle.get().editing?.id === rec.id) {
        bundle.setEditing(null);
      }
      await refreshSaved();
      if (alive.current) setNotice({ text: t("bundle.linkDeleted"), actions: [] });
    } catch (err) {
      if (!alive.current) return;
      const cmdErr = toCommandError(err);
      if (cmdErr.detail === "publish_auth_required") {
        pendingAuthActionRef.current = { kind: "delete", record: rec };
        setAddmeAuth({ signed_in: false, email: null, source: "none", is_supporter: isSupporter });
        setAuthPrompt({ step: "email", email: addmeAuth?.email ?? "", code: "", busy: false, error: "" });
        return;
      }
      setNotice({ text: describeError(err), actions: [], alert: true });
    } finally {
      inFlight.current = false;
      if (alive.current) setBusy(false);
    }
  };

  const copyPublishedUrl = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      if (alive.current) setNotice({ text: t("bundle.linkCreated", { url }), actions: [] });
    } catch {
      if (alive.current) setNotice({ text: t("notice.copyFailed"), actions: [], alert: true });
    }
  };
  const save = async () => {
    if (blocked || inFlight.current || authBusyRef.current) return;
    inFlight.current = true;
    setBusy(true);
    setNotice(null);
    try {
      const text = await fresh();
      if (!text || !alive.current) return;
      const result = await bundleApi.save(text, slugify(title), titleFileName(title));
      if (!alive.current || result.outcome === "cancelled") return;
      if (result.outcome === "saved")
        return setNotice({
          text: t("bundle.saved", { name: result.file_name }),
          actions: [
            // «Show» needs a file manager: a phone has none (importExport.ts does the same).
            ...(capabilities.file_manager
              ? [{ label: t("export.show"), run: () => void bundleApi.reveal().catch((err) => alive.current && setNotice({ text: describeError(err), actions: [], alert: true })) }]
              : []),
            { label: t("bundle.clear"), run: clear },
          ],
        });
      const { file_name: name, folder, detail } = result;
      setNotice({
        alert: true,
        actions: [],
        text:
          result.problem === "disk_full"
            ? t("export.diskFull", { name })
            : result.problem === "no_permission"
              ? t("export.noPermission", { folder })
              : result.problem === "in_use"
                ? t("export.inUse", { name })
                : t("export.other", { name, detail }),
      });
    } catch (err) {
      if (alive.current) setNotice({ text: describeError(err), actions: [], alert: true });
    } finally {
      inFlight.current = false;
      if (alive.current) setBusy(false);
    }
  };
  const copy = async () => {
    if (blocked || inFlight.current || authBusyRef.current) return;
    inFlight.current = true;
    try {
      const text = await fresh();
      if (!text || !alive.current) return;
      const draft = readDraft(text);
      await navigator.clipboard.writeText(listMarkdown(draft, t("bundle.feedWord")));
      if (alive.current) setNotice({ text: t("bundle.copied", { count: draft.links + draft.feeds }), actions: [] });
    } catch {
      if (alive.current) setNotice({ text: t("notice.copyFailed"), actions: [], alert: true });
    } finally {
      inFlight.current = false;
    }
  };
  const copyJson = async () => {
    if (blocked || inFlight.current || authBusyRef.current) return;
    inFlight.current = true;
    try {
      const text = await fresh();
      if (!text || !alive.current) return;
      await navigator.clipboard.writeText(text);
      if (alive.current) setNotice({ text: t("bundle.copiedJson"), actions: [] });
    } catch {
      if (alive.current) setNotice({ text: t("notice.copyFailed"), actions: [], alert: true });
    } finally {
      inFlight.current = false;
    }
  };
  const publish = async (visibility: PublishVisibility) => {
    if (blocked || inFlight.current || authBusyRef.current) return;
    inFlight.current = true;
    setBusy(true);
    setNotice(null);
    const snapshotDraft = serializeDraft(bundle.get());
    const snapshotTitle = titleOf(bundle.get(), t);
    try {
      const text = await fresh();
      if (!text || !alive.current) return;
      const published = await bundleApi.publish(text, visibility);
      if (!alive.current) return;
      if (bundle.get().editing?.visibility === "unlisted") {
        bundle.setEditing(null);
      }
      await bundleApi
        .savePublished({
          id: published.id,
          url: published.url,
          kpin_url: published.kpin_url,
          visibility: published.visibility,
          tier: published.tier ?? (published.visibility === "author" ? "author" : "community"),
          title: snapshotTitle,
          delete_token: published.delete_token || null,
          model_json: JSON.stringify(snapshotDraft),
          published_at: "",
          updated_at: "",
        })
        .catch(() => {});
      void refreshSaved();
      const copyPublished = async () => {
        try {
          await navigator.clipboard.writeText(published.url);
          if (!alive.current) return;
          setNotice((prev) =>
            prev ? { ...prev, text: t("bundle.linkCreated", { url: published.url }), alert: false } : prev,
          );
        } catch {
          if (!alive.current) return;
          setNotice((prev) =>
            prev ? { ...prev, text: `${t("notice.copyFailed")} · ${published.url}`, alert: true } : prev,
          );
        }
      };
      const removePublished = async () => {
        if (inFlight.current || authBusyRef.current) return;
        inFlight.current = true;
        setBusy(true);
        try {
          await bundleApi.deletePublished(published.id, published.delete_token);
          if (alive.current) {
            if (bundle.get().editing?.id === published.id) bundle.setEditing(null);
            void refreshSaved();
            setNotice({ text: t("bundle.linkDeleted"), actions: [] });
          }
        } catch (err) {
          if (alive.current) setNotice({ text: describeError(err), actions: [], alert: true });
        } finally {
          inFlight.current = false;
          if (alive.current) setBusy(false);
        }
      };
      const copied = (await navigator.clipboard?.writeText(published.url).then(() => true, () => false)) ?? false;
      if (!alive.current) return;
      setNotice({
        text: t(copied ? "bundle.linkCreated" : "bundle.linkCreatedNoCopy", { url: published.url }),
        persist: true,
        actions: [
          { label: t("common.copy"), run: () => void copyPublished() },
          ...(onOpen ? [{ label: t("bundle.openLink"), run: () => onOpen(published.url) }] : []),
          ...(published.delete_token ? [{ label: t("bundle.deleteLink"), run: () => void removePublished() }] : []),
          { label: t("bundle.clear"), run: clear },
        ],
      });
    } catch (err) {
      if (!alive.current) return;
      const cmdErr = toCommandError(err);
      if (cmdErr.detail === "publish_auth_required" && visibility === "community") {
        pendingAuthActionRef.current = { kind: "publish", visibility: "community" };
        setAddmeAuth({ signed_in: false, email: null, source: "none", is_supporter: isSupporter });
        setAuthPrompt({ step: "email", email: addmeAuth?.email ?? "", code: "", busy: false, error: "" });
        return;
      }
      if (cmdErr.detail === "publish_supporter_required" && onOpenSupporter) {
        setNotice({
          text: t(storeOwner ? "icloud.supporter.authorHint" : "bundle.supporterHint"),
          actions: [{ label: t(storeOwner ? "icloud.supporter.addEmail" : "bundle.openSupporter"), run: onOpenSupporter }],
        });
        return;
      }
      setNotice({ text: describeError(err), actions: [], alert: true });
    } finally {
      inFlight.current = false;
      if (alive.current) setBusy(false);
    }
  };
  const updatePublished = async () => {
    const editing = bundle.get().editing;
    if (!editing || editing.visibility === "unlisted" || blocked || inFlight.current || authBusyRef.current) return;
    inFlight.current = true;
    setBusy(true);
    setNotice(null);
    const snapshotDraft = serializeDraft(bundle.get());
    const snapshotTitle = titleOf(bundle.get(), t);
    try {
      const text = await fresh();
      if (!text || !alive.current) return;
      const updated = await bundleApi.update(editing.id, text, editing.visibility);
      if (!alive.current) return;
      await bundleApi
        .savePublished({
          id: updated.id,
          url: updated.url,
          kpin_url: updated.kpin_url,
          visibility: updated.visibility,
          tier: updated.tier ?? editing.tier,
          title: snapshotTitle,
          delete_token: updated.delete_token || editing.deleteToken || null,
          model_json: JSON.stringify(snapshotDraft),
          published_at: editing.publishedAt,
          updated_at: "",
        })
        .catch(() => {});
      void refreshSaved();
      void navigator.clipboard?.writeText(updated.url).catch(() => {});
      if (!alive.current) return;
      setNotice({
        text: t("bundle.linkUpdated", { url: updated.url }),
        persist: true,
        actions: [
          { label: t("common.copy"), run: () => void copyPublishedUrl(updated.url) },
          ...(onOpen ? [{ label: t("bundle.openLink"), run: () => onOpen(updated.url) }] : []),
        ],
      });
    } catch (err) {
      if (!alive.current) return;
      const cmdErr = toCommandError(err);
      if (cmdErr.detail === "publish_auth_required") {
        pendingAuthActionRef.current = { kind: "update" };
        setAddmeAuth({ signed_in: false, email: null, source: "none", is_supporter: isSupporter });
        setAuthPrompt({ step: "email", email: addmeAuth?.email ?? "", code: "", busy: false, error: "" });
        return;
      }
      if (cmdErr.detail === "publish_supporter_required" && onOpenSupporter) {
        setNotice({
          text: t(storeOwner ? "icloud.supporter.authorHint" : "bundle.supporterHint"),
          actions: [{ label: t(storeOwner ? "icloud.supporter.addEmail" : "bundle.openSupporter"), run: onOpenSupporter }],
        });
        return;
      }
      setNotice({ text: describeError(err), actions: [], alert: true });
    } finally {
      inFlight.current = false;
      if (alive.current) setBusy(false);
    }
  };
  const sendAddmeCode = async () => {
    if (!authPrompt || authBusyRef.current || inFlight.current || !authPrompt.email.trim()) return;
    const op = ++authOpRef.current;
    authBusyRef.current = true;
    const targetEmail = authPrompt.email;
    setAuthPrompt({ ...authPrompt, busy: true, error: "" });
    try {
      await bundleApi.sendAuthCode(targetEmail);
      if (alive.current && authOpRef.current === op)
        setAuthPrompt((p) => (p ? { ...p, email: targetEmail, step: "code", busy: false, error: "" } : null));
    } catch (err) {
      if (alive.current && authOpRef.current === op) setAuthPrompt((p) => (p ? { ...p, busy: false, error: describeError(err) } : null));
    } finally {
      if (authOpRef.current === op) authBusyRef.current = false;
    }
  };
  const latestActionsRef = useRef({ publish, updatePublished, deletePublishedRecord });
  latestActionsRef.current = { publish, updatePublished, deletePublishedRecord };

  const verifyAddmeAndResume = async () => {
    if (!authPrompt || authBusyRef.current || inFlight.current || !authPrompt.code.trim()) return;
    const op = ++authOpRef.current;
    authBusyRef.current = true;
    const { email: targetEmail, code: targetCode } = authPrompt;
    setAuthPrompt({ ...authPrompt, busy: true, error: "" });
    try {
      const status = await bundleApi.verifyAuthCode(targetEmail, targetCode);
      if (!alive.current || authOpRef.current !== op) return;
      setAddmeAuth(status);
      authBusyRef.current = false;
      const resume = pendingAuthActionRef.current;
      pendingAuthActionRef.current = null;
      setAuthPrompt(null);
      window.setTimeout(() => {
        if (!alive.current || authOpRef.current !== op) return;
        const actions = latestActionsRef.current;
        if (resume?.kind === "update") void actions.updatePublished();
        else if (resume?.kind === "delete") void actions.deletePublishedRecord(resume.record);
        else void actions.publish(resume?.visibility ?? "community");
      }, 0);
    } catch (err) {
      if (alive.current && authOpRef.current === op) setAuthPrompt((p) => (p ? { ...p, busy: false, error: describeError(err) } : null));
    } finally {
      if (authOpRef.current === op) authBusyRef.current = false;
    }
  };
  const signOutAddme = async () => {
    if (inFlight.current || authBusyRef.current) return;
    const op = ++authOpRef.current;
    await bundleApi.signOutAuth().catch(() => {});
    if (alive.current && authOpRef.current === op) setAddmeAuth({ signed_in: false, email: null, source: "none", is_supporter: isSupporter });
  };
  const noted = state.sections
    .flatMap((s) => s.entries)
    .filter((e): e is Extract<typeof e, { kind: "bookmark" }> => e.kind === "bookmark" && !!e.bookmark.notes?.trim() && !e.customNote?.trim());
  const notedOn = noted.filter((e) => e.useNote).length;
  const allNotesState: "on" | "off" | "mixed" | null = noted.length === 0 ? null : notedOn === 0 ? "off" : notedOn === noted.length ? "on" : "mixed";
  const clear = () => {
    if (inFlight.current || authBusyRef.current) return;
    dismissAuthPrompt();
    const snapshot: BundleSnapshot = bundle.clear();
    if (snapshot.draftId !== bundle.get().draftId) {
      void (onDeleteDraft ? onDeleteDraft(snapshot.draftId) : bundleApi.deleteDraft(snapshot.draftId)).then(() => refreshSaved(), () => {});
    }
    setOpenRow(null);
    setNotice({
      text: t("bundle.cleared"),
      actions: [
        {
          label: t("notice.undo"),
          run: () => {
            bundle.restore(snapshot);
            setNotice(null);
          },
        },
      ],
    });
    requestAnimationFrame(() => (emptyButton.current ?? root.current?.querySelector<HTMLElement>("button"))?.focus());
  };
  /** A removed row hands the focus to the next one, else the one before. */
  const removeEntry = (entryKey: string) => {
    const rows = [...(root.current?.querySelectorAll<HTMLElement>("[data-bundle-row] > button[aria-expanded]") ?? [])];
    const at = rows.findIndex((row) => row === document.activeElement || Boolean(row.closest("[data-bundle-row]")?.contains(document.activeElement)));
    bundle.removeEntry(entryKey);
    if (at < 0) return;
    requestAnimationFrame(() => {
      const next = [...(root.current?.querySelectorAll<HTMLElement>("[data-bundle-row] > button[aria-expanded]") ?? [])];
      (next[Math.min(at, next.length - 1)] ?? emptyButton.current ?? root.current?.querySelector<HTMLElement>("button"))?.focus();
    });
  };
  const keys = (e: KeyboardEvent) => {
    if (e.key !== "Escape") return;
    e.preventDefault();
    e.stopPropagation();
    if (authPrompt) {
      dismissAuthPrompt();
      return;
    }
    onClose();
  };

  const onlyLinks = state.sections.length === 1 && state.sections[0].origin.kind === "links";
  const licenseShort = bundleLicenseShort(state.license, t);
  const meta = empty ? licenseShort : `${t("bundle.items", { count })} · ${licenseShort}`;
  return (
    <div
      ref={root}
      id={id}
      role="dialog"
      aria-modal="false"
      aria-labelledby={titleId}
      data-bundle-panel
      data-drop={dragging ? "bundle" : undefined}
      data-over={over || undefined}
      onKeyDown={keys}
      style={{ bottom, height }}
      className={`bundle-panel absolute right-6 z-40 flex w-[380px] max-w-[calc(100%-48px)] animate-appear flex-col overflow-hidden rounded-3xl text-ink ${over ? "outline-2 outline-accent" : ""}`}
    >
      <header className="flex shrink-0 flex-col gap-1 border-b border-divider px-4 pt-2.5 pb-2">
        <div className="flex items-center gap-1.5">
          <div role="tablist" aria-label={t("bundle.name")} onKeyDown={onTabKeyDown} className="flex items-center gap-0.5 rounded-lg bg-hover p-0.5">
            <button
              ref={editorTabRef}
              id={editorTabId}
              type="button"
              role="tab"
              aria-selected={tab === "editor"}
              aria-controls={panelBodyId}
              tabIndex={tab === "editor" ? 0 : -1}
              data-bundle-tab="editor"
              onClick={openEditorTab}
              className={`h-6.5 rounded-md px-2.5 text-xs font-medium whitespace-nowrap transition-colors ${tab === "editor" ? "bg-card text-ink shadow-[0_1px_2px_rgb(0_0_0/0.08)]" : "text-muted hover:text-ink"}`}
            >
              {t("bundle.tabEditor")}
            </button>
            <button
              ref={listsTabRef}
              id={listsTabId}
              type="button"
              role="tab"
              aria-selected={tab === "lists"}
              aria-controls={panelBodyId}
              tabIndex={tab === "lists" ? 0 : -1}
              data-bundle-tab="lists"
              onClick={() => void openListsTab()}
              className={`flex h-6.5 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium whitespace-nowrap transition-colors ${tab === "lists" ? "bg-card text-ink shadow-[0_1px_2px_rgb(0_0_0/0.08)]" : "text-muted hover:text-ink"}`}
            >
              <span>{t("bundle.tabMyLists")}</span>
              {savedCount > 0 && (
                <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-accent-soft px-1 text-[10px] font-semibold text-on-accent-soft tabular-nums">
                  {savedCount}
                </span>
              )}
            </button>
          </div>
          <span className="flex-1" />
          {tab === "editor" && !empty && (
            <button
              type="button"
              disabled={busy || Boolean(authPrompt?.busy)}
              onClick={clear}
              className="h-7 shrink-0 rounded-md px-2 text-sm text-icon hover:bg-hover hover:text-ink disabled:opacity-50"
            >
              {t("bundle.clear")}
            </button>
          )}
          <button
            type="button"
            aria-label={t("bundle.close")}
            title={t("bundle.close")}
            onClick={onClose}
            className="flex size-7 shrink-0 items-center justify-center rounded-md text-icon hover:bg-hover hover:text-ink"
          >
            <Icon icon={X} size={15} />
          </button>
        </div>
        {tab === "editor" ? (
          <>
            <div className="flex items-center gap-1">
              <h2 id={titleId} className="sr-only">
                {title}
              </h2>
              <label className="group/title flex min-w-0 flex-1 items-center gap-1.5">
                <span className="sr-only">{t("bundle.titleLabel")}</span>
                {/* As wide as its text, so the pencil follows the title: the input over a hidden copy of it. */}
                <span className="-ml-1 grid min-w-0 text-md font-semibold">
                  <span aria-hidden className="invisible col-start-1 row-start-1 truncate px-1 py-0.5 whitespace-pre">
                    {title || " "}
                  </span>
                  <input
                    value={title}
                    maxLength={TITLE_LEN}
                    onChange={(e) => bundle.setTitle(e.target.value)}
                    size={1}
                    className={`peer col-start-1 row-start-1 w-full min-w-0 truncate rounded-md bg-transparent px-1 py-0.5 outline-none hover:bg-hover focus:bg-hover focus-visible:ring-1 focus-visible:ring-border ${empty && !state.titleEdited ? "text-muted" : ""}`}
                  />
                </span>
                <Icon icon={Pencil} size={13} className="shrink-0 text-subtle opacity-60 group-hover/title:opacity-100 group-focus-within/title:opacity-100" />
              </label>
            </div>
            <p data-bundle-meta className="text-xs leading-snug text-muted">
              {meta}
              {state.left > 0 && <span className="text-ochre"> · {t("bundle.left", { count: state.left })}</span>}
            </p>
            <button
              type="button"
              aria-expanded={details}
              onClick={() => setDetails(!details)}
              className="inline-flex items-center gap-1 self-start text-xs font-medium text-accent hover:underline"
            >
              {t("bundle.addDetails")}
              <Icon icon={ChevronDown} size={12} className={`transition-transform duration-150 ${details ? "rotate-180" : ""}`} />
            </button>
            {!empty && add && (
              <button
                type="button"
                data-bundle-add
                onClick={add.onAdd}
                className="mt-0.5 -ml-1.5 flex h-8 items-center gap-1.5 self-start rounded-md px-1.5 text-sm font-medium text-ink hover:bg-hover"
              >
                <Icon icon={Plus} size={15} className="text-accent" />
                {add.label}
              </button>
            )}
          </>
        ) : (
          <h2 id={titleId} className="sr-only">
            {t("bundle.tabMyLists")}
          </h2>
        )}
      </header>
      <div
        id={panelBodyId}
        role="tabpanel"
        aria-labelledby={tab === "editor" ? editorTabId : listsTabId}
        className="flex min-h-0 flex-1 flex-col overflow-y-auto px-2 py-1.5"
        data-bundle-list
      >
        {tab === "lists" ? (
          <div data-bundle-my-lists className="flex flex-col gap-3 px-1.5 py-1">
            <section className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-2xs font-semibold tracking-wider text-subtle uppercase">{t("bundle.draftsHeading")}</h3>
                <button
                  type="button"
                  data-bundle-new-draft
                  disabled={busy || Boolean(authPrompt?.busy)}
                  onClick={() => void createNewDraft()}
                  className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-accent hover:bg-hover disabled:opacity-50"
                >
                  <Icon icon={Plus} size={13} />
                  {t("bundle.newDraft")}
                </button>
              </div>
              {drafts.map((d) => {
                const active = d.id === state.draftId;
                return (
                  <div
                    key={d.id}
                    data-bundle-draft-id={d.id}
                    className={`flex items-center gap-1.5 rounded-xl border px-2.5 py-2 transition-colors ${active ? "border-accent/40 bg-accent-soft/30" : "border-divider bg-card hover:bg-hover"}`}
                  >
                    <button
                      type="button"
                      disabled={busy || Boolean(authPrompt?.busy)}
                      onClick={() => void openDraftRecord(d)}
                      className="flex min-w-0 flex-1 flex-col items-start gap-0.5 text-left disabled:opacity-50"
                    >
                      <span className="flex w-full items-center gap-1.5 text-sm font-medium text-ink">
                        <span className="truncate" data-user-text>
                          {d.title || t("bundle.untitled")}
                        </span>
                        {active && (
                          <span className="shrink-0 rounded-full bg-accent-soft px-1.5 py-0.5 text-[10px] font-semibold text-on-accent-soft">
                            {t("bundle.activeDraft")}
                          </span>
                        )}
                      </span>
                      <span className="text-2xs text-muted">{t("bundle.items", { count: d.item_count })}</span>
                    </button>
                    <button
                      type="button"
                      disabled={busy || Boolean(authPrompt?.busy)}
                      aria-label={t("bundle.deleteDraft")}
                      title={t("bundle.deleteDraft")}
                      onClick={() => void deleteDraftRecord(d.id)}
                      className="flex size-7 shrink-0 items-center justify-center rounded-md text-subtle hover:bg-hover hover:text-danger disabled:opacity-50"
                    >
                      <Icon icon={Trash2} size={13} />
                    </button>
                  </div>
                );
              })}
            </section>
            {publishedLists.length > 0 && (
              <section className="flex flex-col gap-1.5">
                <h3 className="text-2xs font-semibold tracking-wider text-subtle uppercase">{t("bundle.publishedHeading")}</h3>
                {publishedLists.map((rec) => {
                  const tierLabel =
                    rec.visibility === "author" || rec.tier === "author"
                      ? t("bundle.tierAuthor")
                      : rec.visibility === "community"
                        ? t("bundle.tierCommunity")
                        : t("bundle.tierUnlisted");
                  return (
                    <div
                      key={rec.id}
                      data-bundle-published-id={rec.id}
                      className="flex flex-col gap-1.5 rounded-xl border border-divider bg-card p-2.5"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <span className="min-w-0 flex-1 truncate text-sm font-medium text-ink" data-user-text>
                          {rec.title || rec.id}
                        </span>
                        <span className="shrink-0 rounded-full bg-accent-soft px-2 py-0.5 text-[10px] font-semibold text-on-accent-soft">
                          {tierLabel}
                        </span>
                      </div>
                      <p className="truncate font-mono text-2xs text-muted" data-user-text>
                        {rec.url.replace(/^https?:\/\//, "")}
                      </p>
                      <div className="flex flex-wrap items-center gap-1 pt-0.5">
                        <button
                          type="button"
                          disabled={busy || Boolean(authPrompt?.busy)}
                          onClick={() => void reopenPublishedRecord(rec)}
                          className="inline-flex h-7 items-center gap-1 rounded-md bg-hover px-2 text-xs font-medium text-ink hover:bg-accent-soft hover:text-on-accent-soft disabled:opacity-50"
                        >
                          <Icon icon={Pencil} size={12} />
                          {t("bundle.reopenPublished")}
                        </button>
                        <button
                          type="button"
                          onClick={() => void copyPublishedUrl(rec.url)}
                          className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs font-medium text-muted hover:bg-hover hover:text-ink"
                        >
                          <Icon icon={Copy} size={12} />
                          {t("common.copy")}
                        </button>
                        {onOpen && (
                          <button
                            type="button"
                            onClick={() => onOpen(rec.url)}
                            className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs font-medium text-muted hover:bg-hover hover:text-ink"
                          >
                            <Icon icon={ExternalLink} size={12} />
                            {t("bundle.openLink")}
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={busy || Boolean(authPrompt?.busy)}
                          aria-label={t("bundle.deleteFromAddme")}
                          title={t("bundle.deleteFromAddme")}
                          onClick={() => void deletePublishedRecord(rec)}
                          className="ml-auto inline-flex size-7 items-center justify-center rounded-md text-subtle hover:bg-hover hover:text-danger disabled:opacity-50"
                        >
                          <Icon icon={Trash2} size={13} />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </section>
            )}
            {drafts.length === 0 && publishedLists.length === 0 && (
              <p className="px-1 py-4 text-center text-xs text-muted">{t("bundle.noSavedLists")}</p>
            )}
          </div>
        ) : (
          <>
            {state.editing && (
              <div
                data-bundle-editing
                className={`mx-1 mb-2 flex items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-xs ${
                  state.editing.visibility === "unlisted" ? "bg-hover text-muted" : "bg-accent-soft text-on-accent-soft"
                }`}
              >
                {state.editing.visibility === "unlisted" ? (
                  <span className="min-w-0 flex-1 leading-snug">{t("bundle.editingUnlistedHint")}</span>
                ) : (
                  <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="font-medium leading-tight">{t("bundle.editingPublished")}</span>
                    <span className="truncate font-mono text-2xs opacity-80" data-user-text>
                      {state.editing.url.replace(/^https?:\/\//, "")}
                    </span>
                  </div>
                )}
                <button
                  type="button"
                  disabled={busy || Boolean(authPrompt?.busy)}
                  onClick={() => {
                    if (inFlight.current || authBusyRef.current) return;
                    dismissAuthPrompt();
                    const prevId = bundle.get().draftId;
                    bundle.setEditing(null);
                    bundle.setDraftId(nextDraftId());
                    if (prevId.startsWith("edit-")) {
                      void (onDeleteDraft ? onDeleteDraft(prevId) : bundleApi.deleteDraft(prevId)).then(() => refreshSaved(), () => {});
                    }
                  }}
                  className="shrink-0 rounded-md border border-line/60 bg-card/85 px-2.5 py-1 text-xs font-medium text-ink shadow-[0_1px_1px_rgb(0_0_0/0.06)] hover:bg-card disabled:opacity-50"
                >
                  {t("bundle.stopEditing")}
                </button>
              </div>
            )}
            {details && (
          <div className="mx-1 mb-2 flex flex-col gap-1.5 border-b border-divider pb-2.5">
            <label className="field flex items-center gap-2 text-sm has-[input:focus-visible]:border-accent has-[input:focus-visible]:shadow-[inset_0_0_0_0.5px_var(--np-accent),0_0_0_3px_color-mix(in_srgb,var(--np-accent)_25%,transparent)]">
              <span className="max-w-[115px] shrink-0 truncate text-xs text-muted">{t("bundle.icon")}</span>
              <input
                aria-label={t("bundle.icon")}
                placeholder={t("bundle.iconPlaceholder")}
                maxLength={16}
                value={state.icon}
                onChange={(e) => bundle.setIcon(e.target.value)}
                className="min-w-0 flex-1 bg-transparent text-ink outline-none placeholder:text-subtle"
              />
            </label>
            <textarea
              aria-label={t("bundle.description")}
              placeholder={t("bundle.description")}
              rows={2}
              maxLength={2000}
              value={state.description}
              onChange={(e) => bundle.setDescription(e.target.value)}
              className="field resize-none text-sm"
            />
            <label className="field flex items-center gap-2 text-sm has-[input:focus-visible]:border-accent has-[input:focus-visible]:shadow-[inset_0_0_0_0.5px_var(--np-accent),0_0_0_3px_color-mix(in_srgb,var(--np-accent)_25%,transparent)]">
              <span className="max-w-[115px] shrink-0 truncate text-xs text-muted">{t("bundle.author")}</span>
              <input
                aria-label={t("bundle.author")}
                maxLength={120}
                value={state.author}
                onChange={(e) => {
                  bundle.setAuthor(e.target.value);
                  savePreference(BUNDLE_PREFS.authorName, e.target.value);
                }}
                className="min-w-0 flex-1 bg-transparent text-ink outline-none placeholder:text-subtle"
              />
            </label>
            <label className="field flex items-center gap-2 text-sm has-[input:focus-visible]:border-accent has-[input:focus-visible]:shadow-[inset_0_0_0_0.5px_var(--np-accent),0_0_0_3px_color-mix(in_srgb,var(--np-accent)_25%,transparent)]">
              <span className="max-w-[115px] shrink-0 truncate text-xs text-muted">{t("bundle.authorUrl")}</span>
              <input
                type="url"
                aria-label={t("bundle.authorUrl")}
                placeholder="https://…"
                maxLength={500}
                value={state.authorUrl}
                onChange={(e) => {
                  bundle.setAuthorUrl(e.target.value);
                  savePreference(BUNDLE_PREFS.authorUrl, e.target.value);
                }}
                className="min-w-0 flex-1 bg-transparent text-ink outline-none placeholder:text-subtle"
              />
            </label>
            <label className="field flex items-center gap-2 text-sm has-[input:focus-visible]:border-accent has-[input:focus-visible]:shadow-[inset_0_0_0_0.5px_var(--np-accent),0_0_0_3px_color-mix(in_srgb,var(--np-accent)_25%,transparent)]">
              <span className="max-w-[115px] shrink-0 truncate text-xs text-muted">{t("bundle.homepage")}</span>
              <input
                type="url"
                aria-label={t("bundle.homepage")}
                placeholder="https://…"
                maxLength={500}
                value={state.homepage}
                onChange={(e) => bundle.setHomepage(e.target.value)}
                className="min-w-0 flex-1 bg-transparent text-ink outline-none placeholder:text-subtle"
              />
            </label>
            <label className="field flex items-center gap-2 text-sm has-[input:focus-visible]:border-accent has-[input:focus-visible]:shadow-[inset_0_0_0_0.5px_var(--np-accent),0_0_0_3px_color-mix(in_srgb,var(--np-accent)_25%,transparent)]">
              <span className="max-w-[115px] shrink-0 truncate text-xs text-muted">{t("bundle.authorBio")}</span>
              <input
                aria-label={t("bundle.authorBio")}
                maxLength={200}
                value={state.authorBio}
                onChange={(e) => {
                  bundle.setAuthorBio(e.target.value);
                  savePreference(BUNDLE_PREFS.authorBio, e.target.value);
                }}
                className="min-w-0 flex-1 bg-transparent text-ink outline-none placeholder:text-subtle"
              />
            </label>
            <label className="field flex items-center gap-2 text-sm has-[select:focus-visible]:border-accent has-[select:focus-visible]:shadow-[inset_0_0_0_0.5px_var(--np-accent),0_0_0_3px_color-mix(in_srgb,var(--np-accent)_25%,transparent)]">
              <span className="max-w-[115px] shrink-0 truncate text-xs text-muted">{t("bundle.license")}</span>
              <span className="relative flex min-w-0 flex-1 items-center">
                <select
                  aria-label={t("bundle.license")}
                  value={state.license}
                  onChange={(e) => {
                    const next = e.target.value;
                    if (!isBundleLicense(next)) return;
                    bundle.setLicense(next);
                    savePreference(BUNDLE_PREFS.license, next);
                  }}
                  className="w-full min-w-0 appearance-none bg-transparent pr-5 text-ink outline-none [&_option]:bg-card [&_option]:text-ink"
                >
                  <option value="CC-BY-4.0">{t("bundle.licenseCcBy")}</option>
                  <option value="CC0-1.0">{t("bundle.licenseCc0")}</option>
                  <option value="">{t("bundle.licenseNone")}</option>
                </select>
                <Icon icon={ChevronDown} size={13} className="pointer-events-none absolute right-0 text-subtle" />
              </span>
            </label>
            <div className="flex flex-col gap-1 pt-0.5">
              <div className="flex items-center justify-between">
                <span className="text-xs text-muted">{t("bundle.authorLinks")}</span>
                {state.authorLinks.length < AUTHOR_LINKS_MAX && (
                  <button
                    type="button"
                    onClick={() => {
                      const next = [...state.authorLinks, { label: "", url: "" }];
                      bundle.setAuthorLinks(next);
                    }}
                    className="text-xs font-medium text-accent hover:underline"
                  >
                    + {t("bundle.addAuthorLink")}
                  </button>
                )}
              </div>
              {state.authorLinks.map((link, idx) => (
                <div key={idx} className="flex items-center gap-1">
                  <input
                    aria-label={t("bundle.authorLinkLabel")}
                    placeholder={t("bundle.authorLinkLabel")}
                    maxLength={40}
                    value={link.label}
                    onChange={(e) => {
                      const next = state.authorLinks.map((item, i) => (i === idx ? { ...item, label: e.target.value } : item));
                      bundle.setAuthorLinks(next);
                      savePreference(BUNDLE_PREFS.authorLinks, JSON.stringify(next.filter((l) => l.label.trim() || l.url.trim())));
                    }}
                    className="field w-24 shrink-0 py-1 text-xs"
                  />
                  <input
                    type="url"
                    aria-label={t("bundle.authorLinkUrl")}
                    placeholder="https://…"
                    maxLength={500}
                    value={link.url}
                    onChange={(e) => {
                      const next = state.authorLinks.map((item, i) => (i === idx ? { ...item, url: e.target.value } : item));
                      bundle.setAuthorLinks(next);
                      savePreference(BUNDLE_PREFS.authorLinks, JSON.stringify(next.filter((l) => l.label.trim() || l.url.trim())));
                    }}
                    className="field min-w-0 flex-1 py-1 text-xs"
                  />
                  <button
                    type="button"
                    aria-label={t("bundle.remove")}
                    onClick={() => {
                      const next = state.authorLinks.filter((_, i) => i !== idx);
                      bundle.setAuthorLinks(next);
                      savePreference(BUNDLE_PREFS.authorLinks, JSON.stringify(next.filter((l) => l.label.trim() || l.url.trim())));
                    }}
                    className="flex size-6 shrink-0 items-center justify-center rounded-md text-subtle hover:bg-hover hover:text-ink"
                  >
                    <Icon icon={X} size={12} />
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}
        {empty ? (
          <EmptyState ref={emptyButton} add={add} />
        ) : (
          state.sections.map((section, secIdx) => {
            const isNamed = section.origin.kind !== "links" && section.origin.kind !== "feeds";
            const prevIsNamed = secIdx > 0 && state.sections[secIdx - 1].origin.kind !== "links" && state.sections[secIdx - 1].origin.kind !== "feeds";
            const nextIsNamed =
              secIdx < state.sections.length - 1 &&
              state.sections[secIdx + 1].origin.kind !== "links" &&
              state.sections[secIdx + 1].origin.kind !== "feeds";
            return (
              <Section
                key={section.key}
                section={section}
                name={section.origin.kind === "links" ? t("bundle.links") : section.origin.kind === "feeds" ? t("bundle.feeds") : section.name}
                header={!onlyLinks}
                flash={state.flash?.key === section.key ? state.flash.nonce : null}
                openRow={openRow}
                canMoveUp={isNamed && prevIsNamed}
                canMoveDown={isNamed && nextIsNamed}
                onOpenRow={setOpenRow}
                onRemove={() => bundle.removeSection(section.key)}
                onMoveSection={(delta) => bundle.moveSection(section.key, delta)}
                onSectionMeta={(patch) => bundle.setSectionMeta(section.key, patch)}
                onRemoveEntry={removeEntry}
                onMoveEntry={(entry, delta) => bundle.moveEntry(section.key, entry, delta)}
                onUseNote={(entry, use) => bundle.setUseNote(entry, use)}
                onCustomNote={(entry, note) => bundle.setCustomNote(entry, note)}
                onCustomDescription={(entry, desc) => bundle.setCustomDescription(entry, desc)}
              />
            );
          })
        )}
          </>
        )}
      </div>
      {(tab === "editor" || authPrompt || notice || (addmeAuth?.signed_in && addmeAuth.source === "addme" && addmeAuth.email)) && (
      <footer className="flex shrink-0 flex-col gap-2 border-t border-divider px-4 py-3">
        {tab === "editor" && allNotesState && (
          <label className="flex items-center gap-2 self-start text-xs text-muted">
            <input
              type="checkbox"
              data-bundle-all-notes
              checked={allNotesState === "on"}
              ref={(el) => {
                if (el) el.indeterminate = allNotesState === "mixed";
              }}
              onChange={() => bundle.setAllUseNote(allNotesState !== "on")}
              className="size-4 shrink-0 accent-accent"
            />
            {t("bundle.includeAllNotes")}
          </label>
        )}
        {authPrompt && (
          <div data-bundle-addme-auth className="flex flex-col gap-1.5 rounded-xl bg-hover p-2.5 text-xs">
            <div className="flex items-center justify-between gap-2">
              <span className="font-medium text-ink">{t("bundle.addmeAuthLead")}</span>
              <button
                type="button"
                aria-label={t("bundle.close")}
                onClick={dismissAuthPrompt}
                className="flex size-5 items-center justify-center rounded text-subtle hover:text-ink"
              >
                <Icon icon={X} size={12} />
              </button>
            </div>
            {authPrompt.step === "email" ? (
              <div className="flex flex-wrap items-center gap-1.5">
                <input
                  ref={authInputRef}
                  type="email"
                  disabled={authPrompt.busy}
                  aria-label={t("bundle.addmeEmailPlaceholder")}
                  placeholder={t("bundle.addmeEmailPlaceholder")}
                  value={authPrompt.email}
                  onChange={(e) => setAuthPrompt({ ...authPrompt, email: e.target.value })}
                  onKeyDown={(e) => e.key === "Enter" && !composing(e) && void sendAddmeCode()}
                  className="field min-w-0 flex-1 py-1 text-xs"
                />
                <Button size="md" variant="primary" disabled={authPrompt.busy || !authPrompt.email.trim()} onClick={() => void sendAddmeCode()}>
                  {t("bundle.addmeSendCode")}
                </Button>
              </div>
            ) : (
              <div className="flex flex-col gap-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <input
                    ref={authInputRef}
                    type="text"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    disabled={authPrompt.busy}
                    aria-label={t("bundle.addmeCodePlaceholder")}
                    placeholder={t("bundle.addmeCodePlaceholder")}
                    maxLength={10}
                    value={authPrompt.code}
                    onChange={(e) => setAuthPrompt({ ...authPrompt, code: e.target.value })}
                    onKeyDown={(e) => e.key === "Enter" && !composing(e) && void verifyAddmeAndResume()}
                    className="field min-w-0 flex-1 py-1 text-xs"
                  />
                  <Button size="md" variant="primary" disabled={authPrompt.busy || !authPrompt.code.trim()} onClick={() => void verifyAddmeAndResume()}>
                    {t("bundle.addmeVerifyPublish")}
                  </Button>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    authOpRef.current += 1;
                    authBusyRef.current = false;
                    setAuthPrompt((p) => (p ? { ...p, step: "email", code: "", busy: false, error: "" } : null));
                  }}
                  className="self-start text-2xs font-medium text-accent hover:underline"
                >
                  {t("bundle.addmeChangeEmail")}
                </button>
              </div>
            )}
            {authPrompt.error && (
              <p role="alert" className="text-danger">
                {authPrompt.error}
              </p>
            )}
          </div>
        )}
        {!authPrompt && addmeAuth?.signed_in && addmeAuth.source === "addme" && addmeAuth.email && (
          <p className="flex items-center justify-between gap-2 text-2xs text-muted">
            <span className="truncate">{t("bundle.addmeSignedInAs", { email: addmeAuth.email })}</span>
            <button type="button" onClick={() => void signOutAddme()} className="shrink-0 font-medium text-accent hover:underline">
              {t("bundle.addmeSignOut")}
            </button>
          </p>
        )}
        {notice && (
          <p role={notice.alert ? "alert" : "status"} className={`flex flex-wrap items-center gap-x-2 text-xs ${notice.alert ? "text-danger" : "text-ink"}`}>
            <span className="[overflow-wrap:anywhere]">{notice.text}</span>
            {notice.actions.map((action) => (
              <Dotted key={action.label}>
                <button type="button" onClick={action.run} className="font-semibold text-accent hover:underline">
                  {action.label}
                </button>
              </Dotted>
            ))}
          </p>
        )}
        {tab === "editor" && sizeLine && (
          <p data-bundle-size role={tooBig ? "alert" : undefined} className={`text-xs [overflow-wrap:anywhere] ${tooBig || (built && "error" in built) ? "text-danger" : "text-ochre"}`}>
            {sizeLine}
          </p>
        )}
        {tab === "editor" && (
          <div ref={footerActions} className="flex items-center justify-end gap-2">
            <Button
              ref={shareButton}
              variant="outline"
              size="lg"
              disabled={blocked}
              aria-haspopup="menu"
              aria-expanded={!!shareMenu}
              onClick={() => {
                if (shareMenu) return setShareMenu(null);
                const btn = shareButton.current?.getBoundingClientRect();
                const row = footerActions.current?.getBoundingClientRect();
                setShareMenu(btn && row ? new DOMRect(row.left, btn.top, row.width, btn.height) : (btn ?? null));
              }}
            >
              {t("bundle.shareMenu")}
              <Icon icon={ChevronDown} size={14} className="text-icon" />
            </Button>
            {canUpdateInPlace ? (
              <Button variant="primary" size="lg" disabled={blocked} onClick={() => void updatePublished()}>
                {t("bundle.updateLink")}
              </Button>
            ) : (
              <Button variant="primary" size="lg" disabled={blocked} onClick={() => void save()}>
                {t("bundle.save")}
              </Button>
            )}
          </div>
        )}
        {shareMenu && (
          <Menu
            label={t("bundle.shareMenu")}
            anchor={shareMenu}
            align="end"
            width={300}
            trigger={shareButton.current}
            onClose={() => setShareMenu(null)}
            entries={[
              ...(canUpdateInPlace ? [{ id: "save-kpin", icon: Download, label: t("bundle.save"), onSelect: () => void save() }] : []),
              { id: "share-link", icon: Link2, label: t("bundle.shareLink"), onSelect: () => void publish("unlisted") },
              { id: "share-community", icon: Globe, label: t("bundle.shareCommunity"), onSelect: () => void publish("community") },
              ...(isSupporter || addmeAuth?.is_supporter || onOpenSupporter
                ? [
                    {
                      id: "share-author",
                      icon: Sparkles,
                      label: t("bundle.shareAuthor"),
                      onSelect: () => {
                        if (!isSupporter && !addmeAuth?.is_supporter) {
                          setNotice({
                            text: t(storeOwner ? "icloud.supporter.authorHint" : "bundle.supporterHint"),
                            actions: onOpenSupporter ? [{ label: t(storeOwner ? "icloud.supporter.addEmail" : "bundle.openSupporter"), run: onOpenSupporter }] : [],
                          });
                          return;
                        }
                        void publish("author");
                      },
                    },
                  ]
                : []),
              { hint: <span className="block leading-snug">{t("bundle.publishTerms")}</span> },
              ...(onOpen
                ? [{ id: "publish-terms", icon: ExternalLink, label: t("bundle.publishTermsLink"), onSelect: () => onOpen(ADDME_TERMS_URL) }]
                : []),
              "separator",
              { id: "copy-markdown", icon: FileText, label: t("bundle.copy"), onSelect: () => void copy() },
              { id: "copy-json", icon: Code2, label: t("bundle.copyJson"), onSelect: () => void copyJson() },
            ]}
          />
        )}
      </footer>
      )}
    </div>
  );
}

const Dotted = ({ children }: { children: ReactNode }) => (
  <>
    <span aria-hidden className="text-subtle">
      ·
    </span>
    {children}
  </>
);
