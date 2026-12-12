// The bundle's commands (share-bundle.md, pieces A and B): `build_bundle_list` turns what the bundle
// holds into the text of a `.kpin` list, `save_list` writes it through the system Save dialog. This
// is the one place the bundle talks to Rust; the browser preview gets a stand-in for the builder.
import { invoke } from "@tauri-apps/api/core";
import type { AddmeAuthStatus } from "../bindings/AddmeAuthStatus";
import type { AuthorLinkInput } from "../bindings/AuthorLinkInput";
import type { BundleBuild } from "../bindings/BundleBuild";
import type { BundleDraftRecord } from "../bindings/BundleDraftRecord";
import type { BundleItem } from "../bindings/BundleItem";
import type { BundleModel } from "../bindings/BundleModel";
import type { BundleOrigin } from "../bindings/BundleOrigin";
import type { PublishedList } from "../bindings/PublishedList";
import type { PublishedListRecord } from "../bindings/PublishedListRecord";
import type { PublishVisibility } from "../bindings/PublishVisibility";
import type { ExportOutcome } from "../types";
import { api, desktopOnly, isTauri } from "./api";
import { isEmoji } from "./collections";
import { CommandError, toCommandError } from "./errors";
import { DraftItem, MAX_BYTES, MAX_ITEMS, MAX_SECTIONS, draftProblem, fileName, publicUrl, readDraft, slugify } from "./listText";

export type {
  AddmeAuthStatus,
  AuthorLinkInput,
  BundleBuild,
  BundleDraftRecord,
  BundleItem,
  BundleModel,
  BundleOrigin,
  PublishedList,
  PublishedListRecord,
  PublishVisibility,
};

// The browser preview's stand-in for `lists::bundle`, which has no Rust behind it. It follows the
// cheap rules (Links as top-level items, the Feeds name, an address once, notes when asked, the
// caps) so the preview looks like the app; it guarantees nothing. The Rust tests do.
const oneLine = (text: string | null | undefined, max: number) => (text ?? "").replace(/\s+/g, " ").trim().slice(0, max).trimEnd();
const paragraph = (text: string | null | undefined, max: number) => (text ?? "").trim().slice(0, max).trimEnd();
const isWeb = (url: string) => /^https?:\/\/[^/?#\s]+/i.test(url.trim()) && url.trim().length <= 2048;
const today = (now = new Date()) =>
  `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;

async function demoBuild(model: BundleModel): Promise<BundleBuild> {
  const [page, collections, feeds] = await Promise.all([api.getBookmarks({}, { limit: 100_000 }), api.getCollections(), api.listFeeds()]);
  const live = new Map(page.items.filter((b) => !b.deleted_at).map((b) => [b.id, b]));
  const feedsBy = new Map(feeds.map((f) => [f.uid, f]));
  const seenLinks = new Set<string>();
  const seenFeeds = new Set<string>();
  let left = 0;
  const top: DraftItem[] = [];
  const rawNamed: { name: string; description?: string; icon?: string; items: DraftItem[] }[] = [];
  let feedSection: { name: string; isDefaultName: boolean; description?: string; icon?: string; items: DraftItem[] } | null = null;
  const seenAuthorUrls = new Set<string>();
  const authorLinks: { label?: string; url: string }[] = [];
  for (const l of model.author_links ?? []) {
    if (authorLinks.length >= 5) break;
    const cleaned = publicUrl(l.url);
    if (!isWeb(cleaned)) continue;
    let key = cleaned.toLowerCase();
    try {
      const parsed = new URL(cleaned);
      key = `${parsed.protocol}//${parsed.hostname.toLowerCase()}${parsed.port ? `:${parsed.port}` : ""}${parsed.pathname.replace(/\/+$/, "")}${parsed.search}`;
    } catch {
      // keep lowercased fallback
    }
    if (seenAuthorUrls.has(key)) continue;
    seenAuthorUrls.add(key);
    const label = oneLine(l.label, 40);
    authorLinks.push({ ...(label ? { label } : {}), url: cleaned });
  }
  const feedsName = oneLine(model.feeds_section, 120) || "Feeds";
  for (const section of model.sections) {
    const items: DraftItem[] = [];
    for (const item of section.items) {
      if (item.kind === "bookmark") {
        const b = live.get(item.id);
        if (!b) {
          left++;
          continue;
        }
        const url = publicUrl(b.url.trim());
        if (!isWeb(url) || seenLinks.has(url)) continue;
        seenLinks.add(url);
        const tags = [...new Set((b.tags ?? []).map((t) => oneLine(t.toLowerCase(), 64)).filter(Boolean))].sort().slice(0, 20);
        const description = item.custom_description !== undefined ? paragraph(item.custom_description, 2000) : paragraph(b.description, 2000);
        const note = item.custom_note !== undefined ? paragraph(item.custom_note, 2000) : item.use_note ? paragraph(b.notes, 2000) : "";
        const site_name = oneLine(b.site_name, 80);
        const title = oneLine(b.title, 500);
        items.push({
          type: "link",
          url,
          ...(title ? { title } : {}),
          ...(description ? { description } : {}),
          ...(note ? { note } : {}),
          ...(site_name ? { site_name } : {}),
          ...(tags.length ? { tags } : {}),
        });
      } else {
        const f = feedsBy.get(item.uid);
        if (!f) {
          left++;
          continue;
        }
        const url = publicUrl(f.url);
        if (!isWeb(url) || seenFeeds.has(url)) continue;
        seenFeeds.add(url);
        const title = oneLine(f.title ?? f.feed_title, 500);
        const site = f.site_url && isWeb(f.site_url) ? publicUrl(f.site_url) : "";
        items.push({ type: "feed", url, ...(site ? { site } : {}), ...(title ? { title } : {}) });
      }
    }
    if (section.origin.kind === "links") top.push(...items);
    else if (items.length) {
      const origin = section.origin;
      const customName = oneLine(section.custom_name, 120);
      const own =
        customName ||
        (origin.kind === "collection" ? (collections.find((c) => c.id === origin.id)?.name ?? section.name) : origin.kind === "tag" ? origin.name : section.name);
      const secDesc = paragraph(section.description, 2000);
      const rawSecIcon = section.icon?.trim() ?? "";
      const secIcon = rawSecIcon && isEmoji(rawSecIcon) ? rawSecIcon : "";
      // Feeds last, whatever the model's order.
      if (origin.kind === "feeds") {
        if (!feedSection) {
          feedSection = {
            name: customName || feedsName,
            isDefaultName: !customName,
            ...(secDesc ? { description: secDesc } : {}),
            ...(secIcon ? { icon: secIcon } : {}),
            items,
          };
        } else {
          if (feedSection.isDefaultName && customName) {
            feedSection.name = customName;
            feedSection.isDefaultName = false;
          }
          if (!feedSection.description && secDesc) feedSection.description = secDesc;
          if (!feedSection.icon && secIcon) feedSection.icon = secIcon;
          feedSection.items.push(...items);
        }
      } else {
        const cleanName = oneLine(own, 120);
        if (!cleanName) top.push(...items);
        else {
          rawNamed.push({
            name: cleanName,
            ...(secDesc ? { description: secDesc } : {}),
            ...(secIcon ? { icon: secIcon } : {}),
            items,
          });
        }
      }
    }
  }
  const sections: { name: string; description?: string; icon?: string; items: DraftItem[] }[] = [];
  const linksWord = oneLine(model.links_word, 30) || "links";
  for (const sec of rawNamed) {
    let finalName = sec.name;
    if (feedSection && finalName.toLowerCase() === feedSection.name.toLowerCase()) {
      const suffix = ` · ${linksWord}`;
      const maxPrefix = Math.max(0, 120 - suffix.length);
      finalName = oneLine(`${finalName.slice(0, maxPrefix).trimEnd()}${suffix}`, 120) || finalName;
    }
    const existing = sections.find((s) => s.name === finalName);
    if (existing) {
      if (!existing.description && sec.description) existing.description = sec.description;
      if (!existing.icon && sec.icon) existing.icon = sec.icon;
      existing.items.push(...sec.items);
    } else {
      sections.push({ ...sec, name: finalName });
    }
  }
  if (feedSection) {
    const { isDefaultName: _ignored, ...cleanFeedSec } = feedSection;
    sections.push(cleanFeedSec);
  }
  const title = oneLine(model.title, 120);
  const rawListIcon = model.icon?.trim() ?? "";
  const validListIcon = rawListIcon && isEmoji(rawListIcon) ? rawListIcon : "";
  const authorName = oneLine(model.author_name, 120);
  const authorUrl = model.author_url && isWeb(publicUrl(model.author_url)) ? publicUrl(model.author_url) : "";
  const authorBio = oneLine(model.author_bio, 200);
  const homepage = model.homepage && isWeb(publicUrl(model.homepage)) ? publicUrl(model.homepage) : "";
  const license = model.license == null ? "CC-BY-4.0" : oneLine(model.license, 64);
  const itemUses11 = (item: DraftItem) => item.type === "link" && Boolean(item.note || item.site_name);
  const uses11 = Boolean(
    validListIcon ||
      authorBio ||
      authorLinks.length > 0 ||
      top.some(itemUses11) ||
      sections.some((s) => Boolean(s.description || s.icon || s.items.some(itemUses11))),
  );
  const file = {
    format: "koona",
    app: "pin",
    kind: "list",
    version: uses11 ? "1.1" : "1.0",
    generator: "Koona Pin (browser preview)",
    ...(slugify(title) ? { id: slugify(title) } : {}),
    title,
    ...(paragraph(model.description, 2000) ? { description: paragraph(model.description, 2000) } : {}),
    ...(validListIcon ? { icon: validListIcon } : {}),
    ...(authorName || authorUrl || authorBio || authorLinks.length > 0
      ? {
          author: {
            ...(authorName ? { name: authorName } : {}),
            ...(authorUrl ? { url: authorUrl } : {}),
            ...(authorBio ? { bio: authorBio } : {}),
            ...(authorLinks.length > 0 ? { links: authorLinks } : {}),
          },
        }
      : {}),
    ...(license ? { license } : {}),
    language: document.documentElement.lang || "en",
    updated: today(),
    ...(homepage ? { homepage } : {}),
    ...(sections.length ? { sections } : {}),
    items: top,
  };
  const text = `${JSON.stringify(file, null, 2)}\n`;
  const count = top.length + sections.reduce((sum, s) => sum + s.items.length, 0);
  const bytes = new TextEncoder().encode(text).length;
  if (count > MAX_ITEMS || sections.length > MAX_SECTIONS || bytes > MAX_BYTES) return { text: "", items: count, left, too_big: bytes };
  return { text, items: count, left, too_big: null };
}

const call = <T>(command: string, args: Record<string, unknown>) =>
  invoke<T>(command, args).catch((error: unknown) => {
    throw toCommandError(error);
  });

let demoAddmeAuth: AddmeAuthStatus = { signed_in: false, email: null, source: "none", is_supporter: false };

const DEMO_PUBLISHED_KEY = "koonapin.demo.publishedLists";
const DEMO_DRAFTS_KEY = "koonapin.demo.bundleDrafts";
const isValidDraftId = (id: string) => /^[A-Za-z0-9_-]{1,80}$/.test(id);

function demoReadPublished(): PublishedListRecord[] {
  try {
    const raw = window.localStorage.getItem(DEMO_PUBLISHED_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const now = new Date().toISOString();
    return parsed
      .filter(
        (item): item is Partial<PublishedListRecord> =>
          !!item &&
          typeof item === "object" &&
          typeof (item as Partial<PublishedListRecord>).id === "string" &&
          (item as Partial<PublishedListRecord>).id!.length > 0 &&
          typeof (item as Partial<PublishedListRecord>).url === "string" &&
          typeof (item as Partial<PublishedListRecord>).model_json === "string",
      )
      .map((obj) => {
        const visibility = obj.visibility === "author" || obj.visibility === "community" ? obj.visibility : "unlisted";
        return {
          id: obj.id!,
          url: obj.url!,
          kpin_url: typeof obj.kpin_url === "string" ? obj.kpin_url : null,
          visibility,
          tier: typeof obj.tier === "string" && obj.tier.trim() ? obj.tier : visibility === "author" ? "author" : "community",
          title: typeof obj.title === "string" ? obj.title : "",
          delete_token: typeof obj.delete_token === "string" && obj.delete_token.trim() ? obj.delete_token.trim() : null,
          model_json: obj.model_json!,
          published_at: typeof obj.published_at === "string" && obj.published_at ? obj.published_at : now,
          updated_at: typeof obj.updated_at === "string" && obj.updated_at ? obj.updated_at : now,
        };
      });
  } catch {
    return [];
  }
}

function demoWritePublished(items: PublishedListRecord[]) {
  try {
    window.localStorage.setItem(DEMO_PUBLISHED_KEY, JSON.stringify(items));
  } catch {
    // Ignore restricted storage in browser preview.
  }
}

function demoReadDrafts(): BundleDraftRecord[] {
  try {
    const raw = window.localStorage.getItem(DEMO_DRAFTS_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (item): item is Partial<BundleDraftRecord> =>
          !!item &&
          typeof item === "object" &&
          typeof (item as Partial<BundleDraftRecord>).id === "string" &&
          typeof (item as Partial<BundleDraftRecord>).model_json === "string",
      )
      .map((obj) => ({
        id: obj.id!,
        title: typeof obj.title === "string" ? obj.title : "",
        item_count: typeof obj.item_count === "number" && Number.isFinite(obj.item_count) && obj.item_count >= 0 ? Math.trunc(obj.item_count) : 0,
        model_json: obj.model_json!,
        editing_id: typeof obj.editing_id === "string" ? obj.editing_id : null,
        is_active: Boolean(obj.is_active),
        updated_at: typeof obj.updated_at === "string" ? obj.updated_at : new Date().toISOString(),
      }));
  } catch {
    return [];
  }
}

function demoWriteDrafts(items: BundleDraftRecord[]) {
  try {
    window.localStorage.setItem(DEMO_DRAFTS_KEY, JSON.stringify(items));
  } catch {
    // Ignore restricted storage in browser preview.
  }
}

/** The commands, replaceable in UI tests as `api`'s are. */
export const bundleApi = {
  /** The list's text for what the bundle holds; past a limit, `too_big` gives its size and the text is empty. */
  build: (model: BundleModel): Promise<BundleBuild> => (isTauri() ? call<BundleBuild>("build_bundle_list", { model }) : demoBuild(model)),
  /**
   * The system Save dialog, then the file written as an export is; `name`, made from the title by
   * `titleFileName`, names the file, else `id`. The browser preview answers as if it were saved under that
   * name; tests replace it.
   */
  save: async (text: string, id: string, name?: string): Promise<ExportOutcome> => {
    if (isTauri()) return call<ExportOutcome>("save_list", { text, id, name: name ?? null });
    const draft = readDraft(text);
    if (draftProblem(draft)) throw new CommandError("invalid_request", "This file isn't a Koona list");
    return { outcome: "saved", file_name: name ?? fileName(id), count: draft.links + draft.feeds };
  },
  /** Publish the `.kpin` bundle text as an unlisted, community, or author shortlink on addme.dev. */
  publish: async (text: string, visibility: PublishVisibility = "unlisted"): Promise<PublishedList> => {
    if (isTauri()) return call<PublishedList>("publish_bundle_link", { text, visibility });
    const draft = readDraft(text);
    if (draftProblem(draft)) throw new CommandError("invalid_request", "This file isn't a Koona list");
    const slug = slugify(draft.title).slice(0, 24) || "demo1234";
    return {
      id: slug,
      url: `https://addme.dev/p/${slug}`,
      kpin_url: `https://addme.dev/p/${slug}.kpin`,
      visibility,
      tier: visibility === "author" ? "author" : "community",
      delete_token: "demo-delete-token",
    };
  },
  /** Update an existing published `.kpin` list in place (`PUT /pin/api/lists/:id`). */
  update: async (id: string, text: string, visibility: PublishVisibility): Promise<PublishedList> => {
    if (isTauri()) return call<PublishedList>("update_bundle_link", { id, text, visibility });
    const draft = readDraft(text);
    if (draftProblem(draft)) throw new CommandError("invalid_request", "This file isn't a Koona list");
    return {
      id,
      url: `https://addme.dev/p/${id}`,
      kpin_url: `https://addme.dev/p/${id}.kpin`,
      visibility,
      tier: visibility === "author" ? "author" : "community",
      delete_token: "",
    };
  },
  /** Deletes a published shortlink on addme.dev using its `delete_token` or owner auth. */
  deletePublished: async (id: string, deleteToken: string): Promise<void> => {
    if (isTauri()) return call<void>("delete_bundle_link", { id, deleteToken });
    demoWritePublished(demoReadPublished().filter((r) => r.id !== id));
    demoWriteDrafts(demoReadDrafts().map((d) => (d.editing_id === id ? { ...d, editing_id: null } : d)));
  },
  /** Lists locally saved published `.kpin` lists (newest updated first). */
  listPublished: async (): Promise<PublishedListRecord[]> => {
    if (isTauri()) return call<PublishedListRecord[]>("list_published_lists", {});
    return demoReadPublished().sort((a, b) => b.updated_at.localeCompare(a.updated_at) || b.published_at.localeCompare(a.published_at));
  },
  /** Saves or updates a local published `.kpin` list record (preserving stored `delete_token`). */
  savePublished: async (record: PublishedListRecord): Promise<PublishedListRecord> => {
    if (isTauri()) return call<PublishedListRecord>("save_published_list", { record });
    const now = new Date().toISOString();
    const list = demoReadPublished();
    const existing = list.find((r) => r.id === record.id);
    const saved: PublishedListRecord = {
      ...record,
      tier: record.tier?.trim() ? record.tier.trim() : record.visibility === "author" ? "author" : "community",
      delete_token: record.delete_token?.trim() ? record.delete_token.trim() : (existing?.delete_token ?? null),
      published_at: existing?.published_at || record.published_at || now,
      updated_at: now,
    };
    demoWritePublished([saved, ...list.filter((r) => r.id !== record.id)]);
    return saved;
  },
  /** Removes a local published list record without contacting addme.dev. */
  removePublishedRecord: async (id: string): Promise<void> => {
    if (isTauri()) return call<void>("remove_published_list", { id });
    demoWritePublished(demoReadPublished().filter((r) => r.id !== id));
    demoWriteDrafts(demoReadDrafts().map((d) => (d.editing_id === id ? { ...d, editing_id: null } : d)));
  },
  /** Lists locally saved bundle drafts (active first, then newest updated). */
  listDrafts: async (): Promise<BundleDraftRecord[]> => {
    if (isTauri()) return call<BundleDraftRecord[]>("list_bundle_drafts", {});
    return demoReadDrafts().sort((a, b) => Number(b.is_active) - Number(a.is_active) || b.updated_at.localeCompare(a.updated_at));
  },
  /** Saves or updates a local bundle draft in SQLite (exclusively marking `is_active` when true). */
  saveDraft: async (record: BundleDraftRecord): Promise<BundleDraftRecord> => {
    if (isTauri()) return call<BundleDraftRecord>("save_bundle_draft", { record });
    if (!isValidDraftId(record.id)) throw new CommandError("invalid_request", "Invalid bundle draft id");
    const now = new Date().toISOString();
    const saved: BundleDraftRecord = {
      ...record,
      item_count: Number.isFinite(record.item_count) && record.item_count >= 0 ? Math.trunc(record.item_count) : 0,
      editing_id: record.editing_id?.trim() ? record.editing_id.trim() : null,
      updated_at: now,
    };
    const others = demoReadDrafts()
      .filter((d) => d.id !== saved.id)
      .map((d) => (saved.is_active ? { ...d, is_active: false } : d));
    demoWriteDrafts([saved, ...others]);
    return saved;
  },
  /** Deletes a local bundle draft by id. */
  deleteDraft: async (id: string): Promise<void> => {
    if (isTauri()) return call<void>("delete_bundle_draft", { id });
    if (!isValidDraftId(id)) throw new CommandError("invalid_request", "Invalid bundle draft id");
    demoWriteDrafts(demoReadDrafts().filter((d) => d.id !== id));
  },
  /** Returns current `addme.dev` publishing auth status (Supporter credentials take precedence). */
  getAuthStatus: async (): Promise<AddmeAuthStatus> => {
    if (isTauri()) return call<AddmeAuthStatus>("get_addme_auth_status", {});
    return demoAddmeAuth;
  },
  /** Sends a 6-digit email OTP directly via `addme.dev` for free Community publishing. */
  sendAuthCode: async (email: string): Promise<void> => {
    if (isTauri()) return call<void>("send_addme_auth_code", { email });
    if (!email.trim().includes("@")) throw new CommandError("invalid_request", "Invalid email", "invalid_email");
  },
  /** Verifies a 6-digit `addme.dev` email OTP and stores the isolated bearer session. */
  verifyAuthCode: async (email: string, code: string): Promise<AddmeAuthStatus> => {
    if (isTauri()) return call<AddmeAuthStatus>("verify_addme_auth_code", { email, code });
    if (!code.trim()) throw new CommandError("invalid_request", "Wrong code", "wrong_code");
    demoAddmeAuth = { signed_in: true, email: email.trim().toLowerCase(), source: "addme", is_supporter: false };
    return demoAddmeAuth;
  },
  /** Signs out of the isolated `addme.dev` author session. */
  signOutAuth: async (): Promise<void> => {
    if (isTauri()) return call<void>("sign_out_addme_auth", {});
    demoAddmeAuth = { signed_in: false, email: null, source: "none", is_supporter: false };
  },
  /** «Show» after a save: the file in its folder, as after an export; offered only with `capabilities.file_manager`. */
  reveal: async (): Promise<void> => desktopOnly().revealExport(),
};
