import { capabilities } from "../../../platform/capabilities";
import { askTurnOnSync } from "../../../components/storeFlow";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertCircle, ChevronDown, Copy, ExternalLink, FileText, Link2, Pencil, Share2, Trash2, X } from "lucide-react";
import type { Bookmark, Collection, Feed } from "../../../types";
import { api } from "../../../services/api";
import { viewBookmarks } from "../../../components/bundle/actions";
import { selection, success } from "../../../platform/haptics";
import { shareListFile, shareListLink } from "../../../platform/share";
import {
  ADDME_TERMS_URL,
  AUTHOR_LINKS_MAX,
  type AuthorLink,
  BUNDLE_PREFS,
  type BundleLicense,
  bundleLicenseShort,
  type EditingPublished,
  isBundleLicense,
  parseSavedDraft,
  parseStoredAuthorLinks,
  type SavedBundleDraft,
  TITLE_LEN,
} from "../../../services/bundle";
import {
  bundleApi,
  type AddmeAuthStatus,
  type BundleDraftRecord,
  type BundleModel,
  type PublishedList,
  type PublishedListRecord,
  type PublishVisibility,
} from "../../../services/bundleApi";
import { describeError, toCommandError } from "../../../services/errors";
import { composing } from "../../../services/ime";
import { listMarkdown, MAX_BYTES, readDraft, titleFileName } from "../../../services/listText";
import { opener } from "../../../services/opener";
import { savePreference, storedValue } from "../../../services/preferences";
import { usePhone } from "../PhoneContext";
import { Button } from "../ui/buttons";
import { Field, Segmented, Toggle } from "../ui/controls";
import { PhIcon } from "../ui/icons";
import { Sheet } from "../ui/Sheet";
import { Shelf, ShelfRow } from "../ui/Shelf";
import "./shareList.css";

export type ShareListScope =
  | { kind: "collection"; collection: Collection; only?: boolean }
  | { kind: "favorites" }
  | { kind: "all" }
  | { kind: "feed"; feed: Feed };

type PendingPhoneAuthAction =
  | { kind: "create"; visibility: PublishVisibility }
  | { kind: "update" }
  | { kind: "delete"; record: PublishedListRecord };

export type ShareListSheetProps = { scope: ShareListScope };

/**
 * Mobile bundle / share sheet: exports the active collection, Favorites, All bookmarks, or a feed
 * as an `addme.dev` shortlink, a native `.kpin` file share, or Markdown, keeping actions pinned in
 * the sticky footer even when author fields expand.
 */
export function ShareListSheet({ props: { scope } }: { props: ShareListSheetProps }) {
  const { app } = usePhone();
  const { t, i18n, say } = app;
  const openUrl = opener(say);

  const defaultTitle = useMemo(() => {
    if (scope.kind === "collection") return scope.collection.name;
    if (scope.kind === "favorites") return t("nav.favorites");
    if (scope.kind === "feed") return scope.feed.title || scope.feed.feed_title || scope.feed.url;
    return t("phone.shareList.allBookmarks");
  }, [scope, t]);

  const scopeKey =
    scope.kind === "collection"
      ? `collection:${scope.collection.id}:${scope.only ? 1 : 0}`
      : scope.kind === "feed"
        ? `feed:${scope.feed.uid}`
        : scope.kind;

  const [activeTab, setActiveTab] = useState<"share" | "lists">("share");
  const [drafts, setDrafts] = useState<BundleDraftRecord[]>([]);
  const [publishedLists, setPublishedLists] = useState<PublishedListRecord[]>([]);
  const [editingPublished, setEditingPublished] = useState<EditingPublished | null>(null);
  const [reopenedDraft, setReopenedDraft] = useState<{
    sections: SavedBundleDraft["sections"];
    feedsByUid: Map<string, Feed>;
  } | null>(null);
  const [bookmarks, setBookmarks] = useState<Bookmark[]>([]);
  const [loading, setLoading] = useState(scope.kind !== "feed");
  const [title, setTitle] = useState(defaultTitle);
  const [titleEdited, setTitleEdited] = useState(false);
  const [description, setDescription] = useState("");
  const [icon, setIcon] = useState("");
  const [authorName, setAuthorName] = useState(() => storedValue(BUNDLE_PREFS.authorName) ?? "");
  const [authorUrl, setAuthorUrl] = useState(() => storedValue(BUNDLE_PREFS.authorUrl) ?? "");
  const [authorBio, setAuthorBio] = useState(() => storedValue(BUNDLE_PREFS.authorBio) ?? "");
  const [authorLinks, setAuthorLinks] = useState<AuthorLink[]>(() => parseStoredAuthorLinks(storedValue(BUNDLE_PREFS.authorLinks)));
  const [homepage, setHomepage] = useState("");
  const [license, setLicense] = useState<BundleLicense>(() => {
    const saved = storedValue(BUNDLE_PREFS.license);
    return isBundleLicense(saved) ? saved : "CC-BY-4.0";
  });
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [customizeOpen, setCustomizeOpen] = useState(false);
  const [excludedIds, setExcludedIds] = useState<Set<number>>(() => new Set());
  const [customNotes, setCustomNotes] = useState<Record<number, string>>({});
  const [includeNotes, setIncludeNotes] = useState(false);
  const [includeNotesTouched, setIncludeNotesTouched] = useState(false);
  const [visibility, setVisibility] = useState<PublishVisibility>("unlisted");
  const [addmeAuth, setAddmeAuth] = useState<AddmeAuthStatus | null>(null);
  const [authPrompt, setAuthPrompt] = useState<{ step: "email" | "code"; email: string; code: string; busy: boolean; error: string } | null>(null);
  const pendingAuthActionRef = useRef<PendingPhoneAuthAction | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [created, setCreated] = useState<PublishedList | null>(null);
  const inFlight = useRef(false);
  const authOpRef = useRef(0);
  const authBusyRef = useRef(false);
  const alive = useRef(true);
  const isSupporter = Boolean(app.supporter?.plan || addmeAuth?.is_supporter);
  const showAuthorTier = Boolean(app.supporter?.available || isSupporter);
  const totalSaved = drafts.length + publishedLists.length;
  const canUpdateInPlace = Boolean(editingPublished && editingPublished.visibility !== "unlisted");
  const dismissAuthPrompt = () => {
    authOpRef.current += 1;
    authBusyRef.current = false;
    pendingAuthActionRef.current = null;
    setAuthPrompt(null);
  };

  const refreshSaved = useCallback(async () => {
    try {
      const [nextDrafts, nextPublished] = await Promise.all([bundleApi.listDrafts(), bundleApi.listPublished()]);
      if (!alive.current) return;
      setDrafts(nextDrafts);
      setPublishedLists(nextPublished);
    } catch {
      // Ignore transient local storage errors.
    }
  }, []);

  useEffect(() => {
    void refreshSaved();
  }, [refreshSaved]);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  useEffect(() => {
    const op = authOpRef.current;
    void bundleApi
      .getAuthStatus()
      .then((st) => alive.current && authOpRef.current === op && setAddmeAuth(st))
      .catch(() => {});
  }, [app.supporter?.plan]);

  useEffect(() => {
    if (!showAuthorTier && visibility === "author") setVisibility(canUpdateInPlace ? "community" : "unlisted");
  }, [showAuthorTier, visibility, canUpdateInPlace]);

  const scopeRef = useRef(scope);
  scopeRef.current = scope;
  const defaultTitleRef = useRef(defaultTitle);
  defaultTitleRef.current = defaultTitle;

  useEffect(() => {
    if (!titleEdited) setTitle(defaultTitle);
  }, [defaultTitle, titleEdited]);

  useEffect(() => {
    let cancelled = false;
    const currentScope = scopeRef.current;
    setError("");
    setCreated(null);
    setEditingPublished(null);
    setReopenedDraft(null);
    setActiveTab("share");
    setTitle(defaultTitleRef.current);
    setTitleEdited(false);
    setDescription("");
    setIcon("");
    setHomepage("");
    setIncludeNotes(false);
    setIncludeNotesTouched(false);
    setExcludedIds(new Set());
    setCustomNotes({});
    setCustomizeOpen(false);
    dismissAuthPrompt();
    if (currentScope.kind === "feed") {
      setBookmarks([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    const filter =
      currentScope.kind === "collection"
        ? { collectionId: currentScope.collection.id, onlyCollection: !!currentScope.only }
        : currentScope.kind === "favorites"
          ? { onlyFavorites: true }
          : {};
    void viewBookmarks(filter)
      .then((items) => {
        if (!cancelled) {
          setBookmarks(items);
          setLoading(false);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setError(describeError(err));
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [scopeKey]);

  const viewEmpty = !reopenedDraft && scope.kind !== "feed" && bookmarks.length === 0;
  const includedBookmarks = useMemo(() => bookmarks.filter((b) => !excludedIds.has(b.id)), [bookmarks, excludedIds]);
  const reopenedFeedCount = useMemo(
    () =>
      reopenedDraft
        ? reopenedDraft.sections.reduce(
            (sum, sec) => sum + sec.items.filter((it) => it.kind === "feed" && reopenedDraft.feedsByUid.has(it.uid)).length,
            0,
          )
        : 0,
    [reopenedDraft],
  );
  const itemCount = reopenedDraft ? includedBookmarks.length + reopenedFeedCount : scope.kind === "feed" ? 1 : includedBookmarks.length;
  const hasNotes = (reopenedDraft || scope.kind !== "feed") && includedBookmarks.some((b) => !!b.notes?.trim() && !customNotes[b.id]?.trim());
  const effectiveTitle = title.trim() || defaultTitle;

  const invalidate = () => {
    setError("");
    setCreated(null);
  };

  const serializePhoneDraft = (): SavedBundleDraft => {
    const cleanLinks = authorLinks.slice(0, AUTHOR_LINKS_MAX).map((l) => ({ label: l.label, url: l.url }));
    if (reopenedDraft) {
      const liveIds = new Set(includedBookmarks.map((b) => b.id));
      const sections = reopenedDraft.sections
        .map((sec) => ({
          ...sec,
          items: sec.items
            .filter((it) => (it.kind === "bookmark" ? liveIds.has(it.id) : reopenedDraft.feedsByUid.has(it.uid)))
            .map((it) => {
              if (it.kind !== "bookmark") return it;
              const { customNote: _oldNote, ...rest } = it;
              const trimmedNote = customNotes[it.id]?.trim();
              return {
                ...rest,
                useNote: includeNotesTouched ? includeNotes : it.useNote,
                ...(trimmedNote ? { customNote: trimmedNote } : {}),
              };
            }),
        }))
        .filter((sec) => sec.items.length > 0);
      return {
        v: 1,
        title: effectiveTitle,
        titleEdited: true,
        description,
        icon,
        author: authorName,
        authorUrl,
        authorBio,
        authorLinks: cleanLinks,
        homepage,
        license,
        sections,
      };
    }
    const origin =
      scope.kind === "collection"
        ? { kind: "collection" as const, id: scope.collection.id }
        : scope.kind === "feed"
          ? { kind: "feeds" as const }
          : { kind: "links" as const };
    const items =
      scope.kind === "feed"
        ? [{ kind: "feed" as const, uid: scope.feed.uid }]
        : includedBookmarks.map((b) => ({
            kind: "bookmark" as const,
            id: b.id,
            useNote: includeNotes,
            ...(customNotes[b.id]?.trim() ? { customNote: customNotes[b.id].trim() } : {}),
          }));
    return {
      v: 1,
      title: effectiveTitle,
      titleEdited: true,
      description,
      icon,
      author: authorName,
      authorUrl,
      authorBio,
      authorLinks: cleanLinks,
      homepage,
      license,
      sections: items.length
        ? [
            {
              origin,
              name: scope.kind === "collection" ? scope.collection.name : scope.kind === "feed" ? t("bundle.feeds") : t("bundle.links"),
              items,
            },
          ]
        : [],
    };
  };

  const model: BundleModel = useMemo(() => {
    const cleanLinks = authorLinks
      .map((l) => ({ ...(l.label.trim() ? { label: l.label.trim() } : {}), url: l.url.trim() }))
      .filter((l) => l.url.length > 0)
      .slice(0, AUTHOR_LINKS_MAX);

    let sections: BundleModel["sections"];
    if (reopenedDraft) {
      const liveIds = new Set(includedBookmarks.map((b) => b.id));
      sections = reopenedDraft.sections
        .map((sec) => {
          const items = sec.items
            .filter((it) => (it.kind === "bookmark" ? liveIds.has(it.id) : reopenedDraft.feedsByUid.has(it.uid)))
            .map((it) => {
              if (it.kind === "feed") return { kind: "feed" as const, uid: it.uid };
              const custom = customNotes[it.id];
              return {
                kind: "bookmark" as const,
                id: it.id,
                use_note: includeNotesTouched ? includeNotes : it.useNote,
                ...(custom?.trim() ? { custom_note: custom.trim() } : {}),
                ...(it.customDescription !== undefined ? { custom_description: it.customDescription } : {}),
              };
            });
          return {
            name: sec.name,
            ...(sec.customName?.trim() ? { custom_name: sec.customName.trim() } : {}),
            ...(sec.description?.trim() ? { description: sec.description.trim() } : {}),
            ...(sec.icon?.trim() ? { icon: sec.icon.trim() } : {}),
            origin: sec.origin,
            items,
          };
        })
        .filter((sec) => sec.items.length > 0);
    } else {
      const items =
        scope.kind === "feed"
          ? [{ kind: "feed" as const, uid: scope.feed.uid }]
          : includedBookmarks.map((b) => {
              const custom = customNotes[b.id];
              return {
                kind: "bookmark" as const,
                id: b.id,
                use_note: includeNotes,
                ...(custom?.trim() ? { custom_note: custom.trim() } : {}),
              };
            });
      const origin =
        scope.kind === "collection"
          ? { kind: "collection" as const, id: scope.collection.id }
          : scope.kind === "feed"
            ? { kind: "feeds" as const }
            : { kind: "links" as const };
      sections = items.length
        ? [
            {
              name: scope.kind === "collection" ? scope.collection.name : scope.kind === "feed" ? t("bundle.feeds") : t("bundle.links"),
              origin,
              items,
            },
          ]
        : [];
    }
    return {
      title: effectiveTitle,
      description,
      ...(icon.trim() ? { icon: icon.trim() } : {}),
      author_name: authorName,
      ...(authorUrl.trim() ? { author_url: authorUrl.trim() } : {}),
      ...(authorBio.trim() ? { author_bio: authorBio.trim() } : {}),
      ...(cleanLinks.length ? { author_links: cleanLinks } : {}),
      ...(homepage.trim() ? { homepage: homepage.trim() } : {}),
      license,
      feeds_section: t("bundle.feeds"),
      links_word: t("bundle.linksWord"),
      sections,
    };
  }, [reopenedDraft, scope, includedBookmarks, customNotes, effectiveTitle, description, icon, authorName, authorUrl, authorBio, authorLinks, homepage, license, includeNotes, includeNotesTouched, t]);

  const megabytes = (n: number) =>
    new Intl.NumberFormat(i18n.language, { style: "unit", unit: "megabyte", maximumFractionDigits: 1 }).format(n / 1024 / 1024);

  const buildListText = async (): Promise<string | null> => {
    const result = await bundleApi.build(model);
    if (!alive.current) return null;
    if (result.too_big !== null) {
      setError(result.too_big > MAX_BYTES ? t("bundle.tooBig", { size: megabytes(result.too_big) }) : t("bundle.tooBigNoSize"));
      return null;
    }
    if (result.items === 0) {
      setError(t("bundle.nothingToShare"));
      return null;
    }
    return result.text;
  };

  const runAction = async (fn: () => Promise<void>) => {
    if (loading || itemCount === 0 || inFlight.current || authBusyRef.current) return;
    inFlight.current = true;
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (err) {
      if (alive.current) setError(describeError(err));
    } finally {
      inFlight.current = false;
      if (alive.current) setBusy(false);
    }
  };

  const openSavedModel = async (modelJson: string, editing: EditingPublished | null, fallbackTitle = "") => {
    if (inFlight.current || authBusyRef.current) return;
    inFlight.current = true;
    setBusy(true);
    setError("");
    try {
      const parsed = parseSavedDraft(modelJson);
      if (!parsed) {
        if (alive.current) setError(t("lists.notList"));
        return;
      }
      const [allBookmarks, feeds] = await Promise.all([viewBookmarks({}), api.listFeeds()]);
      if (!alive.current) return;
      const bookmarksById = new Map(allBookmarks.filter((b) => !b.deleted_at).map((b) => [b.id, b]));
      const feedsByUid = new Map(feeds.map((f) => [f.uid, f]));
      const seenBm = new Set<number>();
      const loadedBookmarks: Bookmark[] = [];
      const loadedNotes: Record<number, string> = {};
      let anyUseNote = false;
      for (const sec of parsed.sections) {
        for (const it of sec.items) {
          if (it.kind !== "bookmark") continue;
          const bm = bookmarksById.get(it.id);
          if (!bm || seenBm.has(bm.id)) continue;
          seenBm.add(bm.id);
          loadedBookmarks.push(bm);
          if (it.customNote) loadedNotes[bm.id] = it.customNote;
          if (it.useNote && Boolean(bm.notes?.trim())) anyUseNote = true;
        }
      }
      setBookmarks(loadedBookmarks);
      setReopenedDraft({ sections: parsed.sections, feedsByUid });
      setTitle(parsed.title || fallbackTitle || defaultTitle);
      setTitleEdited(true);
      setDescription(parsed.description);
      setIcon(parsed.icon);
      setAuthorName(parsed.author);
      setAuthorUrl(parsed.authorUrl);
      setAuthorBio(parsed.authorBio);
      setAuthorLinks(parsed.authorLinks);
      setHomepage(parsed.homepage);
      setLicense(parsed.license);
      setExcludedIds(new Set());
      setCustomNotes(loadedNotes);
      setIncludeNotes(anyUseNote);
      setIncludeNotesTouched(false);
      setEditingPublished(editing);
      if (editing) setVisibility(editing.visibility === "author" && !showAuthorTier ? "community" : editing.visibility);
      setCreated(null);
      dismissAuthPrompt();
      setActiveTab("share");
      void selection();
    } catch (err) {
      if (alive.current) setError(describeError(err));
    } finally {
      inFlight.current = false;
      if (alive.current) setBusy(false);
    }
  };

  const deleteSavedDraft = async (id: string) => {
    if (inFlight.current || authBusyRef.current) return;
    inFlight.current = true;
    setBusy(true);
    try {
      await bundleApi.deleteDraft(id);
      if (!alive.current) return;
      await refreshSaved();
      if (alive.current) void selection();
    } catch (err) {
      if (alive.current) setError(describeError(err));
    } finally {
      inFlight.current = false;
      if (alive.current) setBusy(false);
    }
  };

  const deleteSavedPublished = async (rec: PublishedListRecord) => {
    if (inFlight.current || authBusyRef.current) return;
    inFlight.current = true;
    setBusy(true);
    setError("");
    try {
      await bundleApi.deletePublished(rec.id, rec.delete_token ?? "");
      if (!alive.current) return;
      if (editingPublished?.id === rec.id) setEditingPublished(null);
      if (created?.id === rec.id) setCreated(null);
      await refreshSaved();
      void success();
      say(t("bundle.linkDeleted"));
    } catch (err) {
      if (!alive.current) return;
      const cmdErr = toCommandError(err);
      if (cmdErr.detail === "publish_auth_required") {
        pendingAuthActionRef.current = { kind: "delete", record: rec };
        setAddmeAuth({ signed_in: false, email: null, source: "none", is_supporter: Boolean(app.supporter?.plan) });
        setAuthPrompt({ step: "email", email: addmeAuth?.email ?? "", code: "", busy: false, error: "" });
        return;
      }
      setError(describeError(err));
    } finally {
      inFlight.current = false;
      if (alive.current) setBusy(false);
    }
  };

  const copySavedUrl = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      if (!alive.current) return;
      void selection();
      say(t("bundle.linkCreated", { url }));
    } catch {
      if (alive.current) setError(t("notice.copyFailed"));
    }
  };

  const createLink = (targetVisibility: PublishVisibility = visibility) =>
    runAction(async () => {
      if (targetVisibility === "author" && !isSupporter) {
        return;
      }
      const draftJson = JSON.stringify(serializePhoneDraft());
      const snapshotTitle = effectiveTitle;
      const text = await buildListText();
      if (!text) return;
      try {
        const published = await bundleApi.publish(text, targetVisibility);
        if (!alive.current) return;
        if (editingPublished?.visibility === "unlisted") {
          setEditingPublished(null);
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
            model_json: draftJson,
            published_at: "",
            updated_at: "",
          })
          .catch(() => {});
        void refreshSaved();
        setCreated(published);
        const copied = (await navigator.clipboard?.writeText(published.url).then(() => true, () => false)) ?? false;
        if (!alive.current) return;
        void success();
        say(t(copied ? "bundle.linkCreated" : "bundle.linkCreatedNoCopy", { url: published.url }));
      } catch (err) {
        const cmdErr = toCommandError(err);
        if (cmdErr.detail === "publish_auth_required" && targetVisibility === "community") {
          pendingAuthActionRef.current = { kind: "create", visibility: "community" };
          setAddmeAuth({ signed_in: false, email: null, source: "none", is_supporter: Boolean(app.supporter?.plan) });
          setAuthPrompt({ step: "email", email: addmeAuth?.email ?? "", code: "", busy: false, error: "" });
          return;
        }
        throw err;
      }
    });

  const updateLink = (supporterOverride?: boolean) =>
    runAction(async () => {
      if (!editingPublished || editingPublished.visibility === "unlisted") return;
      const supporterNow = supporterOverride ?? isSupporter;
      const targetVisibility: PublishVisibility = visibility === "author" && supporterNow ? "author" : "community";
      const draftJson = JSON.stringify(serializePhoneDraft());
      const snapshotTitle = effectiveTitle;
      const text = await buildListText();
      if (!text) return;
      try {
        const updated = await bundleApi.update(editingPublished.id, text, targetVisibility);
        if (!alive.current) return;
        await bundleApi
          .savePublished({
            id: updated.id,
            url: updated.url,
            kpin_url: updated.kpin_url,
            visibility: updated.visibility,
            tier: updated.tier ?? editingPublished.tier,
            title: snapshotTitle,
            delete_token: updated.delete_token || editingPublished.deleteToken || null,
            model_json: draftJson,
            published_at: editingPublished.publishedAt,
            updated_at: "",
          })
          .catch(() => {});
        void refreshSaved();
        setEditingPublished({
          ...editingPublished,
          visibility: updated.visibility === "author" || updated.visibility === "community" ? updated.visibility : targetVisibility,
          tier: updated.tier ?? editingPublished.tier,
        });
        setCreated(updated);
        void navigator.clipboard?.writeText(updated.url).catch(() => {});
        void success();
        say(t("bundle.linkUpdated", { url: updated.url }));
      } catch (err) {
        const cmdErr = toCommandError(err);
        if (cmdErr.detail === "publish_auth_required") {
          pendingAuthActionRef.current = { kind: "update" };
          setAddmeAuth({ signed_in: false, email: null, source: "none", is_supporter: Boolean(app.supporter?.plan) });
          setAuthPrompt({ step: "email", email: addmeAuth?.email ?? "", code: "", busy: false, error: "" });
          return;
        }
        throw err;
      }
    });

  const latestActionsRef = useRef({ createLink, updateLink, deleteSavedPublished });
  latestActionsRef.current = { createLink, updateLink, deleteSavedPublished };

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

  const verifyAddmeAndResume = async () => {
    if (!authPrompt || authBusyRef.current || inFlight.current || !authPrompt.code.trim()) return;
    const op = ++authOpRef.current;
    authBusyRef.current = true;
    const { email: targetEmail, code: targetCode } = authPrompt;
    setAuthPrompt({ ...authPrompt, busy: true, error: "" });
    try {
      const st = await bundleApi.verifyAuthCode(targetEmail, targetCode);
      if (!alive.current || authOpRef.current !== op) return;
      setAddmeAuth(st);
      authBusyRef.current = false;
      const resume = pendingAuthActionRef.current;
      pendingAuthActionRef.current = null;
      setAuthPrompt(null);
      window.setTimeout(() => {
        if (!alive.current || authOpRef.current !== op) return;
        const actions = latestActionsRef.current;
        if (resume?.kind === "update") void actions.updateLink(Boolean(app.supporter?.plan || st.is_supporter));
        else if (resume?.kind === "delete") void actions.deleteSavedPublished(resume.record);
        else void actions.createLink(resume?.visibility ?? "community");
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
    if (alive.current && authOpRef.current === op)
      setAddmeAuth({ signed_in: false, email: null, source: "none", is_supporter: Boolean(app.supporter?.plan) });
  };

  const sendFile = () =>
    runAction(async () => {
      const text = await buildListText();
      if (!text) return;
      const outcome = await shareListFile(titleFileName(effectiveTitle), text, effectiveTitle);
      if (!alive.current || outcome === "cancelled") return;
      void success();
      say(t(outcome === "shared" ? "phone.shareList.fileShared" : "phone.shareList.fileDownloaded"));
    });

  const copyMarkdown = () =>
    runAction(async () => {
      const text = await buildListText();
      if (!text) return;
      const md = listMarkdown(readDraft(text), t("bundle.feedWord"));
      await navigator.clipboard.writeText(md);
      if (!alive.current) return;
      void success();
      say(t("phone.shareList.copied"));
    });

  const shareCreatedLink = () =>
    runAction(async () => {
      if (!created) return;
      const outcome = await shareListLink(created.url, effectiveTitle);
      if (!alive.current || outcome === "cancelled") return;
      if (outcome === "copied") {
        void success();
        say(t("bundle.linkCreated", { url: created.url }));
      } else {
        void selection();
      }
    });

  const copyCreatedLink = async () => {
    if (!created) return;
    try {
      await navigator.clipboard.writeText(created.url);
      if (!alive.current) return;
      void selection();
      say(t("bundle.linkCreated", { url: created.url }));
    } catch {
      if (alive.current) setError(t("notice.copyFailed"));
    }
  };

  const deleteCreatedLink = () =>
    runAction(async () => {
      if (!created?.delete_token) return;
      await bundleApi.deletePublished(created.id, created.delete_token);
      if (!alive.current) return;
      if (editingPublished?.id === created.id) setEditingPublished(null);
      setCreated(null);
      void refreshSaved();
      void success();
      say(t("bundle.linkDeleted"));
    });

  const actionsDisabled = busy || itemCount === 0 || Boolean(authPrompt?.busy);
  const createDisabled = actionsDisabled || (visibility === "author" && !isSupporter);

  const footer =
    activeTab === "share" && !loading && !viewEmpty ? (
      <>
        {!created && (
          <Button
            kind="primary"
            block
            icon={Link2}
            disabled={createDisabled}
            onClick={() => void (canUpdateInPlace ? updateLink() : createLink())}
          >
            {canUpdateInPlace ? t("bundle.updateLink") : t("phone.shareList.createLink")}
          </Button>
        )}
        <div className="sl-secondary-actions">
          <Button compact kind="clear" icon={Share2} disabled={actionsDisabled} onClick={sendFile}>
            {t("phone.shareList.sendFile")}
          </Button>
          <Button compact kind="clear" icon={FileText} disabled={actionsDisabled} onClick={copyMarkdown}>
            {t("phone.shareList.copyMarkdown")}
          </Button>
        </div>
      </>
    ) : null;

  const licenseShort = bundleLicenseShort(license, t);

  const authBoxNode = authPrompt ? (
    <div className="sl-auth-box" data-share-addme-auth>
      <div className="sl-auth-head">
        <p className="ph-meta">{t("bundle.addmeAuthLead")}</p>
        <button type="button" className="sl-inline-action ph-hit" onClick={dismissAuthPrompt}>
          {t("common.cancel")}
        </button>
      </div>
      {authPrompt.step === "email" ? (
        <>
          <Field
            key="email"
            label={t("bundle.addmeEmailPlaceholder")}
            type="email"
            autoFocus
            disabled={authPrompt.busy}
            value={authPrompt.email}
            onChange={(value) => setAuthPrompt({ ...authPrompt, email: value })}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !composing(e)) void sendAddmeCode();
            }}
          />
          <Button kind="primary" block disabled={authPrompt.busy || !authPrompt.email.trim()} onClick={() => void sendAddmeCode()}>
            {t("bundle.addmeSendCode")}
          </Button>
        </>
      ) : (
        <>
          <Field
            key="code"
            label={t("bundle.addmeCodePlaceholder")}
            inputMode="numeric"
            autoComplete="one-time-code"
            autoFocus
            disabled={authPrompt.busy}
            maxLength={10}
            value={authPrompt.code}
            onChange={(value) => setAuthPrompt({ ...authPrompt, code: value })}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !composing(e)) void verifyAddmeAndResume();
            }}
          />
          <Button kind="primary" block disabled={authPrompt.busy || !authPrompt.code.trim()} onClick={() => void verifyAddmeAndResume()}>
            {t("bundle.addmeVerifyPublish")}
          </Button>
          <button
            type="button"
            className="sl-inline-action ph-hit"
            onClick={() => {
              authOpRef.current += 1;
              authBusyRef.current = false;
              setAuthPrompt((p) => (p ? { ...p, step: "email", code: "", busy: false, error: "" } : null));
            }}
          >
            {t("bundle.addmeChangeEmail")}
          </button>
        </>
      )}
      {authPrompt.error && (
        <p role="alert" className="sl-error">
          {authPrompt.error}
        </p>
      )}
    </div>
  ) : null;

  return (
    <Sheet
      variant="detached"
      label={t("phone.shareList.title")}
      title={t("phone.shareList.title")}
      subtitle={activeTab === "share" && !viewEmpty ? `${t("bundle.items", { count: itemCount })} · ${licenseShort}` : undefined}
      footer={footer}
      locked={busy || Boolean(authPrompt?.busy)}
      onRequestClose={authPrompt ? dismissAuthPrompt : undefined}
      className="sl-sheet"
    >
      {!loading && (
        <div className="sl-tabs">
          <Segmented<"share" | "lists">
            label={t("phone.shareList.title")}
            value={activeTab}
            onChange={(next) => {
              void selection();
              setActiveTab(next);
              if (next === "lists") void refreshSaved();
            }}
            options={[
              { value: "share", label: t("phone.shareList.tabShare") },
              { value: "lists", label: totalSaved > 0 ? `${t("bundle.tabMyLists")} (${totalSaved})` : t("bundle.tabMyLists") },
            ]}
          />
        </div>
      )}
      {loading ? (
        <div className="sl-empty" aria-busy="true">
          {t("lists.reading")}
        </div>
      ) : activeTab === "lists" ? (
        <div className="sl-saved-list" data-share-my-lists>
          {authBoxNode}
          {error && (
            <div role="alert" className="sl-error">
              <PhIcon icon={AlertCircle} at="field" />
              <span>{error}</span>
            </div>
          )}
          {drafts.length > 0 && (
            <div className="sl-saved-group">
              <p className="sl-saved-heading ph-meta">{t("bundle.draftsHeading")}</p>
              {drafts.map((d) => {
                const matchedPub = d.editing_id ? publishedLists.find((p) => p.id === d.editing_id) : undefined;
                const draftEditing: EditingPublished | null = matchedPub
                  ? {
                      id: matchedPub.id,
                      url: matchedPub.url,
                      visibility: (matchedPub.visibility === "author" || matchedPub.visibility === "community" ? matchedPub.visibility : "unlisted") as PublishVisibility,
                      tier: matchedPub.tier,
                      deleteToken: matchedPub.delete_token ?? "",
                      publishedAt: matchedPub.published_at,
                    }
                  : null;
                return (
                <div key={d.id} className="sl-saved-card" data-share-draft-id={d.id}>
                  <div className="sl-saved-head">
                    <span className="sl-saved-title" data-user-text>
                      {d.title || t("bundle.untitled")}
                    </span>
                    <span className="ph-meta">{t("bundle.items", { count: d.item_count })}</span>
                  </div>
                  <div className="sl-saved-actions">
                    <Button compact kind="soft" icon={Pencil} disabled={busy || Boolean(authPrompt?.busy)} onClick={() => void openSavedModel(d.model_json, draftEditing, d.title)}>
                      {t("bundle.openDraft")}
                    </Button>
                    <button
                      type="button"
                      className="sl-icon-btn sl-saved-delete ph-hit"
                      disabled={busy || Boolean(authPrompt?.busy)}
                      aria-label={t("bundle.deleteDraft")}
                      title={t("bundle.deleteDraft")}
                      onClick={() => void deleteSavedDraft(d.id)}
                    >
                      <PhIcon icon={Trash2} at="field" />
                    </button>
                  </div>
                </div>
                );
              })}
            </div>
          )}
          {publishedLists.length > 0 && (
            <div className="sl-saved-group">
              <p className="sl-saved-heading ph-meta">{t("bundle.publishedHeading")}</p>
              {publishedLists.map((rec) => {
                const tierLabel =
                  rec.visibility === "author" || rec.tier === "author"
                    ? t("bundle.tierAuthor")
                    : rec.visibility === "community"
                      ? t("bundle.tierCommunity")
                      : t("bundle.tierUnlisted");
                const editing: EditingPublished = {
                  id: rec.id,
                  url: rec.url,
                  visibility: (rec.visibility === "author" || rec.visibility === "community" ? rec.visibility : "unlisted") as PublishVisibility,
                  tier: rec.tier,
                  deleteToken: rec.delete_token ?? "",
                  publishedAt: rec.published_at,
                };
                return (
                  <div key={rec.id} className="sl-saved-card" data-share-published-id={rec.id}>
                    <div className="sl-saved-head">
                      <span className="sl-saved-title" data-user-text>
                        {rec.title || rec.id}
                      </span>
                      <span className="sl-created-badge">{tierLabel}</span>
                    </div>
                    <p className="sl-saved-url" data-user-text>
                      {rec.url.replace(/^https?:\/\//, "")}
                    </p>
                    <div className="sl-saved-actions">
                      <Button compact kind="soft" icon={Pencil} disabled={busy || Boolean(authPrompt?.busy)} onClick={() => void openSavedModel(rec.model_json, editing, rec.title)}>
                        {t("bundle.reopenPublished")}
                      </Button>
                      <Button compact kind="clear" icon={Copy} onClick={() => void copySavedUrl(rec.url)}>
                        {t("common.copy")}
                      </Button>
                      <Button compact kind="clear" icon={ExternalLink} onClick={() => openUrl(rec.url)}>
                        {t("common.open")}
                      </Button>
                      <button
                        type="button"
                        className="sl-icon-btn sl-saved-delete ph-hit"
                        disabled={busy || Boolean(authPrompt?.busy)}
                        aria-label={t("bundle.deleteLink")}
                        title={t("bundle.deleteLink")}
                        onClick={() => void deleteSavedPublished(rec)}
                      >
                        <PhIcon icon={Trash2} at="field" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
          {drafts.length === 0 && publishedLists.length === 0 && <div className="sl-empty">{t("bundle.noSavedLists")}</div>}
        </div>
      ) : viewEmpty ? (
        error ? (
          <div role="alert" className="sl-error">
            <PhIcon icon={AlertCircle} at="field" />
            <span>{error}</span>
          </div>
        ) : (
          <div className="sl-empty">{t("phone.shareList.empty")}</div>
        )
      ) : (
        <>
          {editingPublished && (
            <div className="sl-editing-banner" data-share-editing>
              <div className="sl-editing-text">
                <span className="ph-meta">
                  {editingPublished.visibility === "unlisted"
                    ? t("bundle.editingUnlistedHint")
                    : `${t("bundle.editingPublished")} · ${editingPublished.url.replace(/^https?:\/\//, "")}`}
                </span>
              </div>
              <Button
                compact
                kind="soft"
                disabled={busy || Boolean(authPrompt?.busy)}
                onClick={() => {
                  if (inFlight.current || authBusyRef.current) return;
                  void selection();
                  dismissAuthPrompt();
                  setEditingPublished(null);
                  setCreated(null);
                }}
              >
                {t("bundle.stopEditing")}
              </Button>
            </div>
          )}
          <Field
            label={t("bundle.titleLabel")}
            maxLength={TITLE_LEN}
            value={title}
            onChange={(value) => {
              invalidate();
              setTitleEdited(true);
              setTitle(value);
            }}
          />

          <button
            type="button"
            className="sl-disclosure ph-hit"
            aria-expanded={detailsOpen}
            onClick={() => {
              void selection();
              setDetailsOpen((open) => !open);
            }}
          >
            <span>{t("phone.shareList.authorDetails")}</span>
            <PhIcon icon={ChevronDown} at="field" />
          </button>

          {detailsOpen && (
            <div className="sl-details">
              <Field
                label={t("bundle.icon")}
                maxLength={16}
                placeholder={t("bundle.iconPlaceholder")}
                value={icon}
                onChange={(value) => {
                  invalidate();
                  setIcon(value);
                }}
              />
              <Field
                label={t("bundle.description")}
                multiline
                rows={1}
                maxLength={2000}
                value={description}
                onChange={(value) => {
                  invalidate();
                  setDescription(value);
                }}
              />
              <Field
                label={t("bundle.author")}
                maxLength={120}
                value={authorName}
                onChange={(value) => {
                  invalidate();
                  setAuthorName(value);
                  void savePreference(BUNDLE_PREFS.authorName, value);
                }}
              />
              <Field
                label={t("bundle.authorUrl")}
                type="url"
                maxLength={500}
                value={authorUrl}
                onChange={(value) => {
                  invalidate();
                  setAuthorUrl(value);
                  void savePreference(BUNDLE_PREFS.authorUrl, value);
                }}
              />
              <Field
                label={t("bundle.authorBio")}
                maxLength={200}
                value={authorBio}
                onChange={(value) => {
                  invalidate();
                  setAuthorBio(value);
                  void savePreference(BUNDLE_PREFS.authorBio, value);
                }}
              />
              <Field
                label={t("bundle.homepage")}
                type="url"
                maxLength={500}
                value={homepage}
                onChange={(value) => {
                  invalidate();
                  setHomepage(value);
                }}
              />
              <label className="ph-field sl-select-field">
                <span className="ph-field-label">{t("bundle.license")}</span>
                <span className="sl-select-wrap">
                  <select
                    aria-label={t("bundle.license")}
                    value={license}
                    onChange={(e) => {
                      const next = e.target.value;
                      if (!isBundleLicense(next)) return;
                      invalidate();
                      setLicense(next);
                      void savePreference(BUNDLE_PREFS.license, next);
                    }}
                  >
                    <option value="CC-BY-4.0">{t("bundle.licenseCcBy")}</option>
                    <option value="CC0-1.0">{t("bundle.licenseCc0")}</option>
                    <option value="">{t("bundle.licenseNone")}</option>
                  </select>
                  <PhIcon icon={ChevronDown} at="field" />
                </span>
              </label>
              <div className="sl-author-links">
                <div className="sl-author-links-head">
                  <span className="ph-meta">{t("bundle.authorLinks")}</span>
                  {authorLinks.length < AUTHOR_LINKS_MAX && (
                    <button
                      type="button"
                      className="sl-inline-action ph-hit"
                      onClick={() => {
                        invalidate();
                        setAuthorLinks([...authorLinks, { label: "", url: "" }]);
                      }}
                    >
                      + {t("bundle.addAuthorLink")}
                    </button>
                  )}
                </div>
                {authorLinks.map((link, idx) => (
                  <div key={idx} className="sl-author-link-row">
                    <Field
                      label={t("bundle.authorLinkLabel")}
                      maxLength={40}
                      value={link.label}
                      onChange={(value) => {
                        invalidate();
                        const next = authorLinks.map((item, i) => (i === idx ? { ...item, label: value } : item));
                        setAuthorLinks(next);
                        void savePreference(BUNDLE_PREFS.authorLinks, JSON.stringify(next.filter((l) => l.label.trim() || l.url.trim())));
                      }}
                    />
                    <Field
                      label={t("bundle.authorLinkUrl")}
                      type="url"
                      maxLength={500}
                      value={link.url}
                      onChange={(value) => {
                        invalidate();
                        const next = authorLinks.map((item, i) => (i === idx ? { ...item, url: value } : item));
                        setAuthorLinks(next);
                        void savePreference(BUNDLE_PREFS.authorLinks, JSON.stringify(next.filter((l) => l.label.trim() || l.url.trim())));
                      }}
                    />
                    <button
                      type="button"
                      className="sl-icon-btn ph-hit"
                      aria-label={t("bundle.remove")}
                      onClick={() => {
                        invalidate();
                        const next = authorLinks.filter((_, i) => i !== idx);
                        setAuthorLinks(next);
                        void savePreference(BUNDLE_PREFS.authorLinks, JSON.stringify(next.filter((l) => l.label.trim() || l.url.trim())));
                      }}
                    >
                      <PhIcon icon={X} at="field" />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {(reopenedDraft || scope.kind !== "feed") && bookmarks.length > 0 && (
            <>
              <button
                type="button"
                className="sl-disclosure ph-hit"
                aria-expanded={customizeOpen}
                onClick={() => {
                  void selection();
                  setCustomizeOpen((open) => !open);
                }}
              >
                <span>{t("phone.shareList.customizeLinks")}</span>
                <PhIcon icon={ChevronDown} at="field" />
              </button>
              {customizeOpen && (
                <div className="sl-custom-list" data-share-customize>
                  {bookmarks.map((b) => {
                    const excluded = excludedIds.has(b.id);
                    return (
                      <div key={b.id} className="sl-custom-item">
                        <div className="sl-custom-head">
                          <span className="sl-custom-title" data-user-text>
                            {b.title || b.domain}
                          </span>
                          <Toggle
                            checked={!excluded}
                            label={t("phone.shareList.excludeLink", { title: b.title || b.domain })}
                            onChange={(include) => {
                              void selection();
                              invalidate();
                              setExcludedIds((prev) => {
                                const next = new Set(prev);
                                if (include) next.delete(b.id);
                                else next.add(b.id);
                                return next;
                              });
                            }}
                          />
                        </div>
                        {!excluded && (
                          <Field
                            label={t("bundle.curatorNote")}
                            placeholder={t("bundle.curatorNotePlaceholder")}
                            maxLength={2000}
                            value={customNotes[b.id] ?? ""}
                            onChange={(value) => {
                              invalidate();
                              setCustomNotes((prev) => ({ ...prev, [b.id]: value }));
                            }}
                          />
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
              {itemCount === 0 && <p className="ph-meta sl-vis-hint">{t("phone.shareList.noneSelected")}</p>}
            </>
          )}

          {reopenedDraft && itemCount === 0 && bookmarks.length === 0 && (
            <p className="ph-meta sl-vis-hint">{t("bundle.nothingToShare")}</p>
          )}

          {hasNotes && (
            <Shelf>
              <ShelfRow
                title={t("phone.shareList.includeNotes")}
                trailing={
                  <Toggle
                    checked={includeNotes}
                    onChange={(next) => {
                      void selection();
                      invalidate();
                      setIncludeNotes(next);
                      setIncludeNotesTouched(true);
                    }}
                    label={t("phone.shareList.includeNotes")}
                  />
                }
              />
            </Shelf>
          )}

          <div className="sl-vis">
            {canUpdateInPlace && !showAuthorTier ? (
              <div className="sl-vis-locked">
                <span className="sl-created-badge">{t("phone.shareList.community")}</span>
              </div>
            ) : (
              <Segmented<PublishVisibility>
                label={t("phone.shareList.createLink")}
                value={visibility}
                onChange={(next) => {
                  void selection();
                  invalidate();
                  dismissAuthPrompt();
                  setVisibility(next);
                }}
                options={[
                  ...(!canUpdateInPlace ? [{ value: "unlisted" as const, label: t("phone.shareList.unlisted") }] : []),
                  { value: "community", label: t("phone.shareList.community") },
                  ...(showAuthorTier ? [{ value: "author" as const, label: t("phone.shareList.author") }] : []),
                ]}
              />
            )}
            {visibility === "author" && !isSupporter && showAuthorTier ? (
              <div className="sl-info" data-share-supporter-info>
                <p className="ph-meta">
                  {t(app.supporter?.store_entitled ? (capabilities.icloud_sync ? "icloud.supporter.authorHint" : "phone.shareList.linkEmailHint") : "phone.shareList.authorRequiresSupporter")}
                </p>
                <Button
                  compact
                  kind="soft"
                  onClick={() => {
                    if (!app.supporter?.store_entitled) return app.setSurface("supporter");
                    // The App Store's owner: the optional email of the Supporter sheet where iCloud sync needs none, else the sign-in.
                    if (!capabilities.icloud_sync) return app.setSurface("signIn");
                    askTurnOnSync();
                    app.setSurface("supporter");
                  }}
                >
                  {t(app.supporter?.store_entitled ? (capabilities.icloud_sync ? "icloud.supporter.addEmail" : "supporter.signIn") : "bundle.openSupporter")}
                </Button>
              </div>
            ) : (
              <p className="ph-meta sl-vis-hint">
                {t(
                  visibility === "author"
                    ? "phone.shareList.authorHint"
                    : visibility === "community"
                      ? "phone.shareList.communityHint"
                      : "phone.shareList.unlistedHint",
                )}
              </p>
            )}
            <div className="sl-terms-box">
              <p className="ph-meta sl-terms-hint">{t("bundle.publishTerms")}</p>
              <button type="button" className="sl-terms-link ph-hit" onClick={() => openUrl(ADDME_TERMS_URL)}>
                <span>{t("bundle.publishTermsLink")}</span>
                <PhIcon icon={ExternalLink} at="field" />
              </button>
            </div>
          </div>

          {!authPrompt && addmeAuth?.signed_in && addmeAuth.source === "addme" && addmeAuth.email && (
            <div className="sl-auth-signed-in">
              <span className="ph-meta">{t("bundle.addmeSignedInAs", { email: addmeAuth.email })}</span>
              <button type="button" className="sl-inline-action ph-hit" onClick={() => void signOutAddme()}>
                {t("bundle.addmeSignOut")}
              </button>
            </div>
          )}

          {authBoxNode}

          {error && (
            <div role="alert" className="sl-error">
              <PhIcon icon={AlertCircle} at="field" />
              <span>{error}</span>
            </div>
          )}

          {created && (
            <div className="sl-created" data-share-created>
              <div className="sl-created-head">
                <span className="ph-headline">{t("phone.shareList.createdTitle")}</span>
                <span className="sl-created-badge">
                  {t(
                    created.visibility === "author" || created.tier === "author"
                      ? "phone.shareList.author"
                      : created.visibility === "community"
                        ? "phone.shareList.community"
                        : "phone.shareList.unlisted",
                  )}
                </span>
              </div>
              <p className="sl-created-url" data-user-text>
                {created.url}
              </p>
              <div className="sl-created-actions">
                <Button compact kind="primary" icon={Share2} disabled={busy} onClick={shareCreatedLink}>
                  {t("phone.shareList.shareLink")}
                </Button>
                <Button compact kind="clear" icon={Copy} onClick={copyCreatedLink}>
                  {t("common.copy")}
                </Button>
                <Button compact kind="clear" icon={ExternalLink} onClick={() => openUrl(created.url)}>
                  {t("common.open")}
                </Button>
                {created.delete_token && (
                  <Button compact kind="clear" icon={Trash2} disabled={busy} onClick={deleteCreatedLink}>
                    {t("bundle.deleteLink")}
                  </Button>
                )}
              </div>
            </div>
          )}
        </>
      )}
    </Sheet>
  );
}
