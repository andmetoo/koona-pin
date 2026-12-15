// Feeds (NP-128, Р-71): the typed calls and events of src-tauri/src/feeds,
// through `api`, so the browser preview answers them from demoFeeds.ts.
// The hooks and helpers of the feeds page come with the page itself.
import type {
  Feed,
  FeedArticle,
  FeedDestination,
  FeedItemPage,
  FeedSave,
  FeedItemQuery,
  FeedPreview,
  FeedsChanged,
  FeedsRefresh,
  LinkPreview,
  OpmlExport,
  OpmlImport,
  SavePlace,
} from "../types";
import i18n from "../i18n";
import { api } from "./api";
import { describeError, toCommandError } from "./errors";

/** Feed errors never reuse Feedback's «your text is kept» copy for network failures. */
export function describeFeedError(error: unknown): string {
  const failure = toCommandError(error);
  if (failure.code === "network") return i18n.t("reader.failure.network");
  return describeError(error);
}

/** The name a feed goes by: the person's, else its own, else its address's site. */
export function feedName(feed: Pick<Feed, "title" | "feed_title" | "url">): string {
  if (feed.title) return feed.title;
  if (feed.feed_title) return feed.feed_title;
  try {
    return new URL(feed.url).hostname.replace(/^www\./, "");
  } catch {
    return feed.url;
  }
}

/** A command whose task has not landed yet answers `not_implemented` (NP-128). */
export const isNotImplemented = (error: unknown) => toCommandError(error).code === "not_implemented";

export const listFeeds = (): Promise<Feed[]> => api.listFeeds();
/** `title` null: the feed's own; an address already followed answers its subscription. */
export const subscribeFeed = (url: string, title: string | null, destination: FeedDestination): Promise<Feed> =>
  api.subscribeFeed(url, title, destination).catch((err: unknown) => {
    for (const fn of followFailures) fn(err);
    throw err;
  });
const followFailures = new Set<(error: unknown) => void>();
/**
 * Every failed follow, also the one «New link» runs after it closed (NP-132): the app says it
 * when no sheet is there to. The caller still gets the rejection.
 */
export function onFollowFailed(callback: (error: unknown) => void): () => void {
  followFailures.add(callback);
  return () => void followFailures.delete(callback);
}
/** Null keeps a field; an empty title goes back to the feed's own. */
export const updateFeed = (uid: string, title: string | null, destination: FeedDestination | null): Promise<Feed> =>
  api.updateFeed(uid, title, destination);
export const unsubscribeFeed = (uid: string): Promise<void> => api.unsubscribeFeed(uid);
/** «Update the address» of a feed that moved: it is followed at its new address. */
export const acceptFeedMove = (uid: string): Promise<Feed> => api.acceptFeedMove(uid);
export const previewLink = (url: string): Promise<LinkPreview> => api.previewLink(url);
export const previewFeed = (url: string): Promise<FeedPreview> => api.previewFeed(url);
export const listFeedItems = (query: FeedItemQuery): Promise<FeedItemPage> => api.listFeedItems(query);
export const getFeedArticle = (id: number): Promise<FeedArticle> => api.getFeedArticle(id);
export const setFeedItemsRead = (ids: number[], read: boolean): Promise<void> => api.setFeedItemsRead(ids, read);
/** `feedUid` null: every feed; `upTo`: only posts fetched by then. How many were marked. */
export const markFeedRead = (feedUid: string | null, upTo: string | null = null): Promise<number> =>
  api.markFeedRead(feedUid, upTo);
export const saveFeedItem = (id: number, place: SavePlace, favorite = false): Promise<FeedSave> =>
  api.saveFeedItem(id, place, favorite);
/** `feedUid` null: every feed. */
export const refreshFeeds = (feedUid: string | null = null): Promise<void> => api.refreshFeeds(feedUid);
export const clearFeedCache = (): Promise<void> => api.clearFeedCache();
export const importOpml = (content: string): Promise<OpmlImport> => api.importOpml(content);
export const exportOpml = (): Promise<OpmlExport> => api.exportOpml();
/** Minutes between checks; 0 only on refresh. */
export const setFeedsRefreshMinutes = (minutes: number): Promise<void> => api.setFeedsRefreshMinutes(minutes);

/** `feeds-changed`: every subscription, after a fetch, read mark, save or subscription change. */
export const onFeedsChanged = (callback: (change: FeedsChanged) => void): (() => void) => api.onFeedsChanged(callback);
/** `feeds-refresh`: a check under way, and when it ends. */
export const onFeedsRefresh = (callback: (progress: FeedsRefresh) => void): (() => void) => api.onFeedsRefresh(callback);
