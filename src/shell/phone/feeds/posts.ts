import { useCallback, useSyncExternalStore } from "react";
import type { FeedItem } from "../../../types";

/**
 * The posts the Feeds screen has shown, by id (NP-072b): the post view pushed over it reads its
 * post from here, and sees it change (saved, read) as the list reloads underneath; what the post
 * view changes itself is written back, so a post the list keeps on Unread shows it too. There is
 * no command for one post: the list is where posts come from.
 */
const store = new Map<number, { listed: FeedItem; current: FeedItem }>();
const KEPT_POSTS = 300;
let listCap = KEPT_POSTS;
const listeners = new Set<() => void>();
const activeSubs = new Map<number, number>();
const changed = () => listeners.forEach((listener) => listener());

/** The list's posts as it loaded them; each new copy is told to its readers. */
export function rememberPosts(items: FeedItem[]) {
  let any = false;
  const inBatch = new Set(items.map((item) => item.id));
  // Insert oldest -> newest so the newest items remain at the MRU tail.
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    const hit = store.get(item.id);
    if (hit && hit.listed === item) {
      store.delete(item.id);
      store.set(item.id, hit);
      continue;
    }
    if (hit) store.delete(item.id);
    store.set(item.id, { listed: item, current: item });
    any = true;
  }
  listCap = Math.max(KEPT_POSTS, items.length);
  if (store.size > listCap) {
    for (const id of store.keys()) {
      if (store.size <= listCap) break;
      if (inBatch.has(id) || (activeSubs.get(id) ?? 0) > 0) continue;
      store.delete(id);
    }
  }
  if (any) changed();
}

/** Merges freshly fetched posts (e.g. Search) into the cache without shrinking an expanded list cap. */
export function mergePosts(items: FeedItem[]) {
  if (!items.length) return;
  let any = false;
  const inBatch = new Set(items.map((item) => item.id));
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    const hit = store.get(item.id);
    if (hit && hit.listed === item) {
      store.delete(item.id);
      store.set(item.id, hit);
      continue;
    }
    if (hit) store.delete(item.id);
    store.set(item.id, { listed: item, current: item });
    any = true;
  }
  const mergeCap = listCap + 32;
  if (store.size > mergeCap) {
    for (const id of store.keys()) {
      if (store.size <= mergeCap) break;
      if (inBatch.has(id) || (activeSubs.get(id) ?? 0) > 0) continue;
      store.delete(id);
    }
  }
  if (any) changed();
}

/** Seeds a single post opened outside the Feeds list (e.g. Search) without clobbering fresher state or evicting active list items. */
export function seedPost(item: FeedItem) {
  if (store.has(item.id)) return;
  store.set(item.id, { listed: item, current: item });
  const seedCap = listCap + 32;
  if (store.size > seedCap) {
    for (const id of store.keys()) {
      if (store.size <= seedCap) break;
      if (id === item.id || (activeSubs.get(id) ?? 0) > 0) continue;
      store.delete(id);
    }
  }
  changed();
}

/** What the post view did to a post it shows (read, saved), before the list hears of it. */
export function updatePost(id: number, patch: Partial<Pick<FeedItem, "read" | "bookmark_id">>) {
  const hit = store.get(id);
  if (!hit) return;
  const item = hit.current;
  if (Object.entries(patch).every(([key, value]) => item[key as keyof FeedItem] === value)) return;
  store.delete(id);
  store.set(id, { listed: hit.listed, current: { ...item, ...patch } });
  changed();
}

/** One post as last known; undefined when the list never showed it. */
export const postOf = (id: number): FeedItem | undefined => store.get(id)?.current;

/** {@link postOf}, followed. */
export function usePost(id: number): FeedItem | undefined {
  const subscribe = useCallback(
    (listener: () => void) => {
      activeSubs.set(id, (activeSubs.get(id) ?? 0) + 1);
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        const left = (activeSubs.get(id) ?? 0) - 1;
        if (left > 0) activeSubs.set(id, left);
        else activeSubs.delete(id);
      };
    },
    [id],
  );
  return useSyncExternalStore(subscribe, () => postOf(id));
}

/** For tests. */
export function forgetPosts() {
  listCap = KEPT_POSTS;
  store.clear();
  changed();
}

