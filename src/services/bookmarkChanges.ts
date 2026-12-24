import type { Bookmark } from "../types";

/** The fields of an editor of a bookmark, all of them. */
export interface BookmarkDraft {
  title: string;
  description?: string;
  notes: string;
  collection_id: number | null;
  tags: string[];
}
/** What a save sends: the fields the person changed; `tags_before` goes with `tags`. */
export type BookmarkChanges = Partial<BookmarkDraft> & { tags_before?: string[] };

const sameTags = (a: string[], b: string[]) => a.length === b.length && a.every((tag) => b.includes(tag));

/**
 * What differs from `opened`, the bookmark as the editor opened with it. The browser extension, sync or an
 * assistant may have changed the rest meanwhile, and an editor that sent every field would put it back.
 */
export function changesOf(opened: Bookmark, draft: BookmarkDraft): BookmarkChanges {
  const changes: BookmarkChanges = {};
  if (draft.title.trim() !== opened.title.trim()) changes.title = draft.title.trim();
  if (draft.description !== undefined && draft.description !== (opened.description ?? "")) changes.description = draft.description;
  if (draft.notes !== (opened.notes ?? "")) changes.notes = draft.notes;
  if (draft.collection_id !== (opened.collection_id ?? null)) changes.collection_id = draft.collection_id;
  const before = opened.tags ?? [];
  if (!sameTags(draft.tags, before)) Object.assign(changes, { tags: draft.tags, tags_before: before });
  return changes;
}
