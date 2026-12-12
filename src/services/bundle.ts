// The bundle (share-bundle.md, piece B): links, collections, tags and feeds gathered to share as one
// `.kpin` list. It lives in memory for the app session and goes when the app closes: nothing here
// touches localStorage, the settings, sync, backups or the network. Sections are a snapshot of what
// was added; the builder reads each item's fields from the library when the file is built.
import type { TFunction } from "i18next";
import type { Bookmark, Collection, Feed, FilterState } from "../types";
import type { BundleModel, BundleOrigin, PublishVisibility } from "./bundleApi";
import { feedName } from "./feeds";

/** The title at most, as `TITLE_LEN` in the format. */
export const TITLE_LEN = 120;

/** Maximum author links permitted by `.kpin 1.1` (`AUTHOR_LINKS_MAX`). */
export const AUTHOR_LINKS_MAX = 5;

export interface AuthorLink {
  label: string;
  url: string;
}

/**
 * One thing in the bundle with what the panel shows of it, as it was when added. `useNote`: «Add my
 * note», the note goes in as the item's curator note. `customNote` and `customDescription` override
 * the item's note/description for this bundle only without mutating the library bookmark.
 */
export type BundleEntry =
  | { kind: "bookmark"; bookmark: Bookmark; useNote: boolean; customNote?: string; customDescription?: string }
  | { kind: "feed"; feed: Feed };

export interface BundleSection {
  /** Stable for the session: `links`, `feeds`, `collection:12`, `tag:crypto`. */
  key: string;
  origin: BundleOrigin;
  /** A collection's or a tag's name; a collection's follows its renames. Empty for Links and Feeds. */
  name: string;
  /** Optional bundle-local section rename (never mutates the library collection). */
  customName?: string;
  /** Optional section description for `.kpin 1.1`. */
  description?: string;
  /** Optional emoji icon for `.kpin 1.1`. */
  icon?: string;
  entries: BundleEntry[];
}

export type BundleLicense = "CC-BY-4.0" | "CC0-1.0" | "";

/** Shared author/license preference keys and hosting terms link used by desktop and phone bundle UIs. */
export const BUNDLE_PREFS = {
  authorName: "share.authorName",
  authorUrl: "share.authorUrl",
  authorBio: "share.authorBio",
  authorLinks: "share.authorLinks",
  license: "share.license",
} as const;
export const ADDME_TERMS_URL = "https://addme.dev/pin/terms";

export function parseStoredAuthorLinks(raw: string | null): AuthorLink[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is { label?: unknown; url?: unknown } => !!item && typeof item === "object")
      .map((item) => ({
        label: typeof item.label === "string" ? item.label.slice(0, 40) : "",
        url: typeof item.url === "string" ? item.url.slice(0, 500) : "",
      }))
      .slice(0, AUTHOR_LINKS_MAX);
  } catch {
    return [];
  }
}

export const isBundleLicense = (value: string | null): value is BundleLicense => value === "CC-BY-4.0" || value === "CC0-1.0" || value === "";

export const bundleLicenseShort = (license: BundleLicense, t: TFunction): string =>
  license === "CC-BY-4.0"
    ? t("bundle.licenseShortCcBy")
    : license === "CC0-1.0"
      ? t("bundle.licenseShortCc0")
      : t("bundle.licenseShortNone");

export interface EditingPublished {
  id: string;
  url: string;
  visibility: PublishVisibility;
  tier: string;
  deleteToken: string;
  publishedAt: string;
}

export interface SavedBundleDraft {
  v: 1;
  title: string;
  titleEdited: boolean;
  description: string;
  icon: string;
  author: string;
  authorUrl: string;
  authorBio: string;
  authorLinks: AuthorLink[];
  homepage: string;
  license: BundleLicense;
  sections: {
    origin: BundleOrigin;
    name: string;
    customName?: string;
    description?: string;
    icon?: string;
    items: (
      | { kind: "bookmark"; id: number; useNote: boolean; customNote?: string; customDescription?: string }
      | { kind: "feed"; uid: string }
    )[];
  }[];
}

let draftSeq = 0;

/** Generates a fresh local draft identifier safe for SQLite and URLs. */
export function nextDraftId(): string {
  draftSeq += 1;
  return `draft-${Date.now().toString(36)}-${draftSeq}`;
}

export interface BundleState {
  /** Local draft identifier for multi-draft persistence. */
  draftId: string;
  /** Links first, named sections in the order added, Feeds last. */
  sections: BundleSection[];
  /** The person's title; it stops following the sections once edited. */
  title: string;
  titleEdited: boolean;
  description: string;
  icon: string;
  author: string;
  authorUrl: string;
  authorBio: string;
  authorLinks: AuthorLink[];
  homepage: string;
  license: BundleLicense;
  /** Currently reopened published list being edited in place (`PUT /pin/api/lists/:id`). */
  editing: EditingPublished | null;
  /** × on the resting capsule: hidden for the session; the contents stay. */
  hidden: boolean;
  /** The panel is open. */
  open: boolean;
  /** Bundled items that were deleted or moved to Trash since the last change: one meta line. */
  left: number;
  /** A section added again: its header flashes. The nonce makes each flash new. */
  flash: { key: string; nonce: number } | null;
}

/** What an add did, for the announcement. */
export type Added =
  | { kind: "bookmarks"; added: number; total: number }
  | { kind: "feeds"; added: number; total: number }
  | { kind: "section"; name: string; added: number; total: number }
  | { kind: "already"; name: string };

const initial = (): BundleState => ({
  draftId: nextDraftId(),
  sections: [],
  title: "",
  titleEdited: false,
  description: "",
  icon: "",
  author: "",
  authorUrl: "",
  authorBio: "",
  authorLinks: [],
  homepage: "",
  license: "CC-BY-4.0",
  editing: null,
  hidden: false,
  open: false,
  left: 0,
  flash: null,
});

export const sectionKey = (origin: BundleOrigin) =>
  origin.kind === "collection" ? `collection:${origin.id}` : origin.kind === "tag" ? `tag:${origin.name}` : origin.kind;

export const entryKey = (entry: BundleEntry) => (entry.kind === "bookmark" ? `b:${entry.bookmark.id}` : `f:${entry.feed.uid}`);

/** Links on top, the named sections as added, Feeds last. */
function ordered(sections: BundleSection[]) {
  const rank = (s: BundleSection) => (s.origin.kind === "links" ? 0 : s.origin.kind === "feeds" ? 2 : 1);
  return [...sections].sort((a, b) => rank(a) - rank(b));
}

export const itemCount = (state: Pick<BundleState, "sections">) => state.sections.reduce((sum, s) => sum + s.entries.length, 0);

/**
 * The title while the person has not edited it (N1): the first named section's name, «and N more»
 * for the other named ones; Links and Feeds never count. None named: «Untitled list».
 */
export function defaultTitle(sections: BundleSection[], t: TFunction): string {
  const named = sections.filter((s) => s.origin.kind === "collection" || s.origin.kind === "tag");
  if (!named.length) return t("bundle.untitled");
  const first = named[0].customName?.trim() || named[0].name;
  return (named.length > 1 ? t("bundle.titleMore", { name: first, count: named.length - 1 }) : first).slice(0, TITLE_LEN);
}

export const titleOf = (state: BundleState, t: TFunction) => (state.titleEdited ? state.title : defaultTitle(state.sections, t));

/** What the builder takes (piece A): ids only, the Links section as top-level items. */
export function toModel(state: BundleState, t: TFunction): BundleModel {
  const authorLinks = state.authorLinks
    .map((l) => ({ ...(l.label.trim() ? { label: l.label.trim() } : {}), url: l.url.trim() }))
    .filter((l) => l.url.length > 0)
    .slice(0, AUTHOR_LINKS_MAX);
  return {
    title: titleOf(state, t).trim() || t("bundle.untitled"),
    description: state.description,
    ...(state.icon.trim() ? { icon: state.icon.trim() } : {}),
    author_name: state.author,
    ...(state.authorUrl.trim() ? { author_url: state.authorUrl.trim() } : {}),
    ...(state.authorBio.trim() ? { author_bio: state.authorBio.trim() } : {}),
    ...(authorLinks.length ? { author_links: authorLinks } : {}),
    ...(state.homepage.trim() ? { homepage: state.homepage.trim() } : {}),
    license: state.license,
    feeds_section: t("bundle.feeds"),
    links_word: t("bundle.linksWord"),
    sections: state.sections.map((s) => ({
      name: s.origin.kind === "links" ? t("bundle.links") : s.origin.kind === "feeds" ? t("bundle.feeds") : s.name,
      ...(s.customName?.trim() ? { custom_name: s.customName.trim() } : {}),
      ...(s.description?.trim() ? { description: s.description.trim() } : {}),
      ...(s.icon?.trim() ? { icon: s.icon.trim() } : {}),
      origin: s.origin,
      items: s.entries.map((e) =>
        e.kind === "bookmark"
          ? {
              kind: "bookmark",
              id: e.bookmark.id,
              use_note: e.useNote,
              ...(e.customNote?.trim() ? { custom_note: e.customNote.trim() } : {}),
              ...(e.customDescription !== undefined ? { custom_description: e.customDescription } : {}),
            }
          : { kind: "feed", uid: e.feed.uid },
      ),
    })),
  };
}

/** A copy of what Clear takes away, for Undo. */
export type BundleSnapshot = Pick<
  BundleState,
  "draftId" | "sections" | "title" | "titleEdited" | "description" | "icon" | "author" | "authorUrl" | "authorBio" | "authorLinks" | "homepage" | "license" | "editing"
>;

export function serializeDraft(state: BundleState): SavedBundleDraft {
  return {
    v: 1,
    title: state.title,
    titleEdited: state.titleEdited,
    description: state.description,
    icon: state.icon,
    author: state.author,
    authorUrl: state.authorUrl,
    authorBio: state.authorBio,
    authorLinks: state.authorLinks.slice(0, AUTHOR_LINKS_MAX).map((l) => ({ label: l.label, url: l.url })),
    homepage: state.homepage,
    license: state.license,
    sections: state.sections.map((s) => ({
      origin: s.origin,
      name: s.name,
      ...(s.customName !== undefined ? { customName: s.customName } : {}),
      ...(s.description !== undefined ? { description: s.description } : {}),
      ...(s.icon !== undefined ? { icon: s.icon } : {}),
      items: s.entries.map((e) =>
        e.kind === "bookmark"
          ? {
              kind: "bookmark" as const,
              id: e.bookmark.id,
              useNote: e.useNote,
              ...(e.customNote !== undefined ? { customNote: e.customNote } : {}),
              ...(e.customDescription !== undefined ? { customDescription: e.customDescription } : {}),
            }
          : { kind: "feed" as const, uid: e.feed.uid },
      ),
    })),
  };
}

function parseOrigin(raw: unknown): BundleOrigin | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  if (o.kind === "links") return { kind: "links" };
  if (o.kind === "feeds") return { kind: "feeds" };
  if (o.kind === "collection" && typeof o.id === "number" && Number.isSafeInteger(o.id) && o.id > 0) return { kind: "collection", id: o.id };
  if (o.kind === "tag" && typeof o.name === "string" && o.name.trim().length > 0) return { kind: "tag", name: o.name.trim() };
  return null;
}

export function parseSavedDraft(raw: string): SavedBundleDraft | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    const obj = parsed as Record<string, unknown>;
    if (obj.v !== 1 || !Array.isArray(obj.sections)) return null;
    const sections: SavedBundleDraft["sections"] = [];
    for (const sec of obj.sections) {
      if (!sec || typeof sec !== "object") continue;
      const s = sec as Record<string, unknown>;
      const origin = parseOrigin(s.origin);
      if (!origin || !Array.isArray(s.items)) continue;
      const items: SavedBundleDraft["sections"][number]["items"] = [];
      for (const item of s.items) {
        if (!item || typeof item !== "object") continue;
        const it = item as Record<string, unknown>;
        if (it.kind === "bookmark" && typeof it.id === "number" && Number.isSafeInteger(it.id) && it.id > 0) {
          items.push({
            kind: "bookmark",
            id: it.id,
            useNote: Boolean(it.useNote),
            ...(typeof it.customNote === "string" ? { customNote: it.customNote } : {}),
            ...(typeof it.customDescription === "string" ? { customDescription: it.customDescription } : {}),
          });
        } else if (it.kind === "feed" && typeof it.uid === "string" && it.uid.length > 0) {
          items.push({ kind: "feed", uid: it.uid });
        }
      }
      sections.push({
        origin,
        name: typeof s.name === "string" ? s.name : "",
        ...(typeof s.customName === "string" ? { customName: s.customName } : {}),
        ...(typeof s.description === "string" ? { description: s.description } : {}),
        ...(typeof s.icon === "string" ? { icon: s.icon } : {}),
        items,
      });
    }
    const authorLinks = Array.isArray(obj.authorLinks)
      ? obj.authorLinks
          .filter((l): l is { label?: unknown; url?: unknown } => !!l && typeof l === "object")
          .map((l) => ({
            label: typeof l.label === "string" ? l.label.slice(0, 40) : "",
            url: typeof l.url === "string" ? l.url.slice(0, 500) : "",
          }))
          .slice(0, AUTHOR_LINKS_MAX)
      : [];
    const license = typeof obj.license === "string" && isBundleLicense(obj.license) ? obj.license : "CC-BY-4.0";
    return {
      v: 1,
      title: typeof obj.title === "string" ? [...obj.title].slice(0, TITLE_LEN).join("") : "",
      titleEdited: Boolean(obj.titleEdited),
      description: typeof obj.description === "string" ? obj.description : "",
      icon: typeof obj.icon === "string" ? [...obj.icon].slice(0, 16).join("") : "",
      author: typeof obj.author === "string" ? obj.author : "",
      authorUrl: typeof obj.authorUrl === "string" ? obj.authorUrl : "",
      authorBio: typeof obj.authorBio === "string" ? obj.authorBio : "",
      authorLinks,
      homepage: typeof obj.homepage === "string" ? obj.homepage : "",
      license,
      sections,
    };
  } catch {
    return null;
  }
}

export function hydrateDraft(
  draft: SavedBundleDraft,
  bookmarksById: ReadonlyMap<number, Bookmark>,
  collectionsById: ReadonlyMap<number, Collection>,
  feedsByUid: ReadonlyMap<string, Feed>,
  editing: EditingPublished | null = null,
): { snapshot: BundleSnapshot; left: number } {
  const seen = new Set<string>();
  let left = 0;
  const byKey = new Map<string, BundleSection>();
  for (const sec of draft.sections) {
    const entries: BundleEntry[] = [];
    for (const item of sec.items) {
      if (item.kind === "bookmark") {
        const bookmark = bookmarksById.get(item.id);
        if (!bookmark || bookmark.deleted_at) {
          left++;
          continue;
        }
        const key = `b:${bookmark.id}`;
        if (seen.has(key)) continue;
        seen.add(key);
        entries.push({
          kind: "bookmark",
          bookmark,
          useNote: item.useNote,
          ...(item.customNote !== undefined ? { customNote: item.customNote } : {}),
          ...(item.customDescription !== undefined ? { customDescription: item.customDescription } : {}),
        });
      } else {
        const feed = feedsByUid.get(item.uid);
        if (!feed) {
          left++;
          continue;
        }
        const key = `f:${feed.uid}`;
        if (seen.has(key)) continue;
        seen.add(key);
        entries.push({ kind: "feed", feed });
      }
    }
    if (!entries.length) continue;
    const key = sectionKey(sec.origin);
    const existing = byKey.get(key);
    if (existing) {
      existing.entries.push(...entries);
      if (existing.customName === undefined && sec.customName !== undefined) existing.customName = sec.customName;
      if (existing.description === undefined && sec.description !== undefined) existing.description = sec.description;
      if (existing.icon === undefined && sec.icon !== undefined) existing.icon = sec.icon;
      continue;
    }
    const name =
      sec.origin.kind === "collection"
        ? (collectionsById.get(sec.origin.id)?.name ?? sec.name)
        : sec.origin.kind === "tag"
          ? sec.origin.name
          : sec.name;
    byKey.set(key, {
      key,
      origin: sec.origin,
      name,
      ...(sec.customName !== undefined ? { customName: sec.customName } : {}),
      ...(sec.description !== undefined ? { description: sec.description } : {}),
      ...(sec.icon !== undefined ? { icon: sec.icon } : {}),
      entries,
    });
  }
  return {
    snapshot: {
      draftId: nextDraftId(),
      sections: ordered([...byKey.values()]),
      title: draft.title,
      titleEdited: draft.titleEdited,
      description: draft.description,
      icon: draft.icon,
      author: draft.author,
      authorUrl: draft.authorUrl,
      authorBio: draft.authorBio,
      authorLinks: draft.authorLinks,
      homepage: draft.homepage,
      license: draft.license,
      editing,
    },
    left,
  };
}

/** The store, in the style of `createOpenRequests`: plain state, `subscribe`, no storage of any kind. */
export function createBundle() {
  let state = initial();
  let nonce = 0;
  /**
   * Bumped by every add; each entry keeps the generation it came in at, so a prune whose ids were
   * read before an add never drops what that add brought (`prune`'s `addedBefore`).
   */
  let generation = 0;
  const addedAt = new Map<string, number>();
  const stamp = (entries: BundleEntry[]) => {
    generation++;
    for (const e of entries) addedAt.set(entryKey(e), generation);
  };
  /** Entries that left the bundle leave `addedAt` too, so it holds only what is in the bundle. */
  const forget = (entries: Iterable<BundleEntry>) => {
    for (const e of entries) addedAt.delete(entryKey(e));
  };
  const listeners = new Set<() => void>();
  const set = (next: Partial<BundleState>) => {
    state = { ...state, ...next };
    listeners.forEach((listener) => listener());
  };
  /** The entries not in the bundle yet, each once; the bundle's keys are gathered once per add. */
  const fresh = (entries: BundleEntry[]) => {
    const seen = new Set<string>(state.sections.flatMap((s) => s.entries.map(entryKey)));
    return entries.filter((e) => {
      const key = entryKey(e);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  };
  /** Into the section of this origin, made if missing. */
  const into = (origin: BundleOrigin, name: string, entries: BundleEntry[]) => {
    const key = sectionKey(origin);
    const existing = state.sections.find((s) => s.key === key);
    const sections = existing
      ? state.sections.map((s) => (s === existing ? { ...s, entries: [...s.entries, ...entries] } : s))
      : [...state.sections, { key, origin, name, entries }];
    stamp(entries);
    set({ sections: ordered(sections), left: 0 });
  };
  const named = (origin: Extract<BundleOrigin, { kind: "collection" | "tag" }>, name: string, bookmarks: Bookmark[]): Added => {
    if (state.sections.some((s) => s.key === sectionKey(origin))) {
      set({ flash: { key: sectionKey(origin), nonce: ++nonce } });
      return { kind: "already", name };
    }
    const entries = fresh(bookmarks.map((bookmark) => ({ kind: "bookmark", bookmark, useNote: false })));
    if (entries.length) into(origin, name, entries);
    return { kind: "section", name, added: entries.length, total: itemCount(state) };
  };
  return {
    get: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    /** Bookmarks dragged, a selection, or a view of links: into «Links», each once in the bundle. */
    addBookmarks(bookmarks: Bookmark[]): Added {
      const entries = fresh(bookmarks.filter((b) => !b.deleted_at).map((bookmark) => ({ kind: "bookmark", bookmark, useNote: false })));
      if (entries.length) into({ kind: "links" }, "", entries);
      return { kind: "bookmarks", added: entries.length, total: itemCount(state) };
    },
    /** A collection's links at this moment; added again, its header flashes. */
    addCollection: (collection: Pick<Collection, "id" | "name">, bookmarks: Bookmark[]) =>
      named({ kind: "collection", id: collection.id }, collection.name, bookmarks.filter((b) => !b.deleted_at)),
    addTag: (name: string, bookmarks: Bookmark[]) => named({ kind: "tag", name }, name, bookmarks.filter((b) => !b.deleted_at)),
    /** A feed row or All feeds: into «Feeds». */
    addFeeds(feeds: Feed[]): Added {
      const entries = fresh(feeds.map((feed) => ({ kind: "feed", feed })));
      if (entries.length) into({ kind: "feeds" }, "", entries);
      return { kind: "feeds", added: entries.length, total: itemCount(state) };
    },
    removeEntry(key: string) {
      addedAt.delete(key);
      const sections = state.sections.map((s) => ({ ...s, entries: s.entries.filter((e) => entryKey(e) !== key) })).filter((s) => s.entries.length);
      set({ sections });
    },
    removeSection(key: string) {
      forget(state.sections.find((s) => s.key === key)?.entries ?? []);
      set({ sections: state.sections.filter((s) => s.key !== key) });
    },
    setUseNote(key: string, useNote: boolean) {
      set({
        sections: state.sections.map((s) => ({
          ...s,
          entries: s.entries.map((e) => (e.kind === "bookmark" && entryKey(e) === key ? { ...e, useNote } : e)),
        })),
      });
    },
    setCustomNote(key: string, customNote: string | undefined) {
      set({
        sections: state.sections.map((s) => ({
          ...s,
          entries: s.entries.map((e) => (e.kind === "bookmark" && entryKey(e) === key ? { ...e, customNote } : e)),
        })),
      });
    },
    setCustomDescription(key: string, customDescription: string | undefined) {
      set({
        sections: state.sections.map((s) => ({
          ...s,
          entries: s.entries.map((e) => (e.kind === "bookmark" && entryKey(e) === key ? { ...e, customDescription } : e)),
        })),
      });
    },
    moveEntry(secKey: string, itemKey: string, delta: -1 | 1) {
      set({
        sections: state.sections.map((s) => {
          if (s.key !== secKey) return s;
          const idx = s.entries.findIndex((e) => entryKey(e) === itemKey);
          const next = idx + delta;
          if (idx < 0 || next < 0 || next >= s.entries.length) return s;
          const entries = [...s.entries];
          [entries[idx], entries[next]] = [entries[next], entries[idx]];
          return { ...s, entries };
        }),
      });
    },
    moveSection(secKey: string, delta: -1 | 1) {
      const idx = state.sections.findIndex((s) => s.key === secKey);
      const next = idx + delta;
      if (idx < 0 || next < 0 || next >= state.sections.length) return;
      const a = state.sections[idx];
      const b = state.sections[next];
      if (a.origin.kind === "links" || a.origin.kind === "feeds" || b.origin.kind === "links" || b.origin.kind === "feeds") return;
      const sections = [...state.sections];
      [sections[idx], sections[next]] = [sections[next], sections[idx]];
      set({ sections });
    },
    setSectionMeta(secKey: string, patch: { customName?: string; description?: string; icon?: string }) {
      set({
        sections: state.sections.map((s) => (s.key === secKey ? { ...s, ...patch } : s)),
      });
    },
    setAllUseNote(useNote: boolean) {
      set({
        sections: state.sections.map((s) => ({
          ...s,
          entries: s.entries.map((e) => (e.kind === "bookmark" && e.bookmark.notes?.trim() && !e.customNote?.trim() ? { ...e, useNote } : e)),
        })),
      });
    },
    setTitle: (title: string) => set({ title: [...title].slice(0, TITLE_LEN).join(""), titleEdited: true }),
    setDescription: (description: string) => set({ description }),
    setIcon: (icon: string) => set({ icon: [...icon].slice(0, 16).join("") }),
    setAuthor: (author: string) => set({ author }),
    setAuthorUrl: (authorUrl: string) => set({ authorUrl }),
    setAuthorBio: (authorBio: string) => set({ authorBio }),
    setAuthorLinks: (authorLinks: AuthorLink[]) => set({ authorLinks: authorLinks.slice(0, AUTHOR_LINKS_MAX) }),
    setHomepage: (homepage: string) => set({ homepage }),
    setLicense: (license: BundleLicense) => set({ license }),
    setEditing: (editing: EditingPublished | null) => set({ editing }),
    setDraftId: (draftId: string) => set({ draftId }),
    setHidden: (hidden: boolean) => set({ hidden }),
    setOpen: (open: boolean) => set({ open }),
    /** Starts a fresh empty draft with a new `draftId`, keeping remembered author/license prefs. */
    newDraft() {
      addedAt.clear();
      set({
        draftId: nextDraftId(),
        sections: [],
        title: "",
        titleEdited: false,
        description: "",
        icon: "",
        homepage: "",
        editing: null,
        left: 0,
        flash: null,
      });
    },
    /** Loads a hydrated local draft or reopened published list into the store. */
    loadDraft(snapshot: BundleSnapshot, left = 0, draftId?: string) {
      addedAt.clear();
      stamp(snapshot.sections.flatMap((s) => s.entries));
      set({ ...snapshot, ...(draftId ? { draftId } : {}), sections: ordered(snapshot.sections), left, flash: null });
    },
    /** Clear: everything goes; the snapshot brings it back with Undo. */
    clear(): BundleSnapshot {
      const { draftId, sections, title, titleEdited, description, icon, author, authorUrl, authorBio, authorLinks, homepage, license, editing } = state;
      const nextId = editing !== null || draftId.startsWith("edit-") ? nextDraftId() : draftId;
      addedAt.clear();
      set({ draftId: nextId, sections: [], title: "", titleEdited: false, description: "", icon: "", homepage: "", editing: null, left: 0 });
      return { draftId, sections, title, titleEdited, description, icon, author, authorUrl, authorBio, authorLinks, homepage, license, editing };
    },
    /**
     * Undo of Clear: the entries come back as added now, so a prune whose ids were read before
     * the Undo leaves them be; the next one judges them.
     */
    restore(snapshot: BundleSnapshot) {
      addedAt.clear();
      stamp(snapshot.sections.flatMap((s) => s.entries));
      set({ ...snapshot, sections: ordered(snapshot.sections) });
    },
    /** The generation of the last add: read it before the ids a prune is given (`addedBefore`). */
    generation: () => generation,
    /**
     * Drops bookmarks no longer in the library or in Trash, and feeds no longer followed (`feeds`
     * null: not known, kept). Only entries added at or before `addedBefore` are judged: the ids
     * were read then, so a later add is not in them yet. The count is the meta line «N items left
     * the bundle».
     */
    prune(live: ReadonlySet<number>, feeds: ReadonlySet<string> | null = null, addedBefore = Infinity): number {
      const keep = (e: BundleEntry) =>
        (addedAt.get(entryKey(e)) ?? 0) > addedBefore || (e.kind === "bookmark" ? live.has(e.bookmark.id) : !feeds || feeds.has(e.feed.uid));
      const dropped = state.sections.flatMap((s) => s.entries.filter((e) => !keep(e)));
      const gone = dropped.length;
      forget(dropped);
      if (gone) set({ sections: state.sections.map((s) => ({ ...s, entries: s.entries.filter(keep) })).filter((s) => s.entries.length), left: state.left + gone });
      return gone;
    },
    /** A collection's section follows a rename; one deleted keeps its stored name. */
    follow(collections: Collection[]) {
      let changed = false;
      const sections = state.sections.map((s) => {
        if (s.origin.kind !== "collection") return s;
        const id = s.origin.id;
        const name = collections.find((c) => c.id === id)?.name;
        if (!name || name === s.name) return s;
        changed = true;
        return { ...s, name };
      });
      if (changed) set({ sections });
    },
    /** Tests only: how many entries have a generation kept. */
    tracked: () => addedAt.size,
    /** Tests only: as at the start of the app. */
    reset() {
      addedAt.clear();
      set(initial());
    },
  };
}

export type Bundle = ReturnType<typeof createBundle>;

/** The app's bundle, for this session. */
export const bundle = createBundle();

/**
 * The view on screen as «Add {view}» adds it (N6): a collection or a tag makes its own section;
 * All bookmarks, a search, Inbox, Favorites, Reading and Offline go into Links; a feed or All feeds
 * into Feeds. Trash offers nothing.
 */
export type BundleView =
  /** `only`: «Only this collection» is ticked (2.19.0), so the add takes its own links, as the list shows. */
  | { kind: "collection"; collection: Collection; only?: boolean }
  | { kind: "tag"; name: string }
  | { kind: "links"; label: string; filters: Partial<FilterState> }
  | { kind: "feeds"; label: string; feeds: Feed[] };

export function bundleView({
  page,
  filters,
  collections,
  section,
  feeds,
  feedUid,
  t,
}: {
  page: string;
  filters: FilterState;
  collections: Collection[];
  /** The toolbar's title of the section. */
  section: string;
  feeds: Feed[] | null;
  feedUid: string | null;
  t: TFunction;
}): BundleView | null {
  if (page === "feeds") {
    if (!feeds?.length) return null;
    if (feedUid === null) return { kind: "feeds", label: t("feeds.all"), feeds };
    const feed = feeds.find((f) => f.uid === feedUid);
    return feed ? { kind: "feeds", label: feedName(feed), feeds: [feed] } : null;
  }
  if (page !== "library" || filters.onlyTrash) return null;
  const plain = !filters.search.trim() && !filters.domain;
  const anySection = filters.onlyFavorites || filters.onlyInbox || filters.onlyReading || filters.onlyOffline || filters.onlyFeed;
  if (plain && filters.tag && !filters.collectionId && !anySection) return { kind: "tag", name: filters.tag };
  const collection = filters.collectionId ? collections.find((c) => c.id === filters.collectionId) : undefined;
  if (plain && !filters.tag && collection) return { kind: "collection", collection, ...(filters.onlyCollection ? { only: true } : {}) };
  return { kind: "links", label: filters.tag && !collection && !anySection ? filters.tag : section, filters };
}

export const viewLabel = (view: BundleView) =>
  view.kind === "collection" ? view.collection.name : view.kind === "tag" ? view.name : view.label;
