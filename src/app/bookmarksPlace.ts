import type { FilterState } from "../types";
import { initialFilters, type Section } from "./sections";

export const BOOKMARKS_PLACE_KEY = "bookmarks.last";

export type SavedBookmarksPlace =
  | { kind: "all" }
  | { kind: "inbox" }
  | { kind: "favorites" }
  | { kind: "reading" }
  | { kind: "offline" }
  | { kind: "trash" }
  | { kind: "collection"; id: number; only?: boolean };

/**
 * Converts Bookmarks filter state into a persisted section description.
 * Returns `null` for Feeds views (`onlyFeed`) and drops transient search, tag,
 * domain, and mobile-only `read` subfilters so desktop restarts open cleanly.
 */
export function sectionFromFilters(filters: FilterState): SavedBookmarksPlace | null {
  if (filters.onlyFeed) return null;
  if (filters.onlyTrash) return { kind: "trash" };
  if (filters.onlyInbox) return { kind: "inbox" };
  if (filters.onlyFavorites) return { kind: "favorites" };
  if (filters.onlyReading) return { kind: "reading" };
  if (filters.onlyOffline) return { kind: "offline" };
  if (filters.collectionId !== null) {
    return filters.onlyCollection ? { kind: "collection", id: filters.collectionId, only: true } : { kind: "collection", id: filters.collectionId };
  }
  return { kind: "all" };
}

export function filtersFromPlace(place: SavedBookmarksPlace): FilterState {
  let section: Section = {};
  switch (place.kind) {
    case "all":
      section = {};
      break;
    case "inbox":
      section = { onlyInbox: true };
      break;
    case "favorites":
      section = { onlyFavorites: true };
      break;
    case "reading":
      section = { onlyReading: true };
      break;
    case "offline":
      section = { onlyOffline: true };
      break;
    case "trash":
      section = { onlyTrash: true };
      break;
    case "collection":
      section = place.only ? { collectionId: place.id, onlyCollection: true } : { collectionId: place.id };
      break;
  }
  return { ...initialFilters, ...section };
}

export function parseBookmarksPlace(raw: string | null): SavedBookmarksPlace | null {
  if (!raw) return null;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!value || typeof value !== "object") return null;
  const v = value as { kind?: unknown; id?: unknown; only?: unknown };
  switch (v.kind) {
    case "all":
    case "inbox":
    case "favorites":
    case "reading":
    case "offline":
    case "trash":
      return { kind: v.kind };
    case "collection":
      if (!Number.isSafeInteger(v.id) || (v.id as number) <= 0) return null;
      if (v.only !== undefined && typeof v.only !== "boolean") return null;
      return v.only ? { kind: "collection", id: v.id as number, only: true } : { kind: "collection", id: v.id as number };
    default:
      return null;
  }
}
