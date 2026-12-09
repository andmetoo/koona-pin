// @vitest-environment jsdom
import { createElement } from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Bookmark, Feed, FeedItem, FilterState } from "../../../types";

const state = vi.hoisted(() => ({
  library: {
    bookmarks: [] as Bookmark[],
    total: 0,
    hasMore: false,
    loading: false,
    loadingMore: false,
    error: "",
    shownFor: null as FilterState | null,
    loadMore: vi.fn(),
  },
  listFeedItems: vi.fn(async () => ({ items: [] as FeedItem[], next: null as string | null })),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));
vi.mock("../../../hooks/useLibrary", () => ({
  useLibrary: () => state.library,
}));
vi.mock("../../../services/feeds", () => ({
  feedName: (f: Feed) => f.title ?? f.feed_title ?? f.url,
  listFeedItems: state.listFeedItems,
}));
vi.mock("../PhoneContext", () => ({
  usePhone: () => ({
    app: {
      t: (key: string, values?: Record<string, unknown>) => (values ? `${key}:${JSON.stringify(values)}` : key),
      i18n: { language: "en" },
      sort: "newest",
      counts: { total: 10 },
      library: { collections: [] },
      feeds: [] as Feed[],
    },
    stack: { openBookmark: vi.fn(), openPost: vi.fn(), leave: vi.fn() },
    sheets: { open: vi.fn() },
    selected: { bookmarkId: null, postId: null },
  }),
}));

import { PostList } from "./FeedsScreen";
import { SearchScreen } from "./SearchScreen";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const makeBookmark = (id: number, title = `Bookmark ${id}`): Bookmark => ({
  id,
  url: `https://example.com/${id}`,
  title,
  description: null,
  image_url: null,
  favicon_url: null,
  site_name: null,
  notes: null,
  domain: "example.com",
  is_favorite: false,
  reading_at: null,
  reading_progress: 0,
  read_at: null,
  offline_at: null,
  collection_id: null,
  created_at: "2026-10-01T00:00:00Z",
  updated_at: "2026-10-01T00:00:00Z",
  revision: 1,
  tags: [],
  triaged_at: "2026-10-01T00:00:00Z",
  deleted_at: null,
  source: "app",
});

describe("SearchScreen & FeedsScreen regressions", () => {
  let host: HTMLDivElement | null = null;
  let root: Root | null = null;
  let origRO: typeof ResizeObserver | undefined;

  let origRect: typeof HTMLElement.prototype.getBoundingClientRect;
  let origOffsetHeight: PropertyDescriptor | undefined;
  let origClientWidth: PropertyDescriptor | undefined;
  let origClientHeight: PropertyDescriptor | undefined;

  beforeEach(() => {
    vi.useFakeTimers();
    origRO = globalThis.ResizeObserver;
    origRect = HTMLElement.prototype.getBoundingClientRect;
    origOffsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetHeight");
    origClientWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth");
    origClientHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientHeight");
  });

  afterEach(() => {
    if (root) act(() => root!.unmount());
    root = null;
    host?.remove();
    host = null;
    if (origRO) globalThis.ResizeObserver = origRO;
    HTMLElement.prototype.getBoundingClientRect = origRect;
    if (origOffsetHeight) Object.defineProperty(HTMLElement.prototype, "offsetHeight", origOffsetHeight);
    if (origClientWidth) Object.defineProperty(HTMLElement.prototype, "clientWidth", origClientWidth);
    else delete (HTMLElement.prototype as unknown as Record<string, unknown>).clientWidth;
    if (origClientHeight) Object.defineProperty(HTMLElement.prototype, "clientHeight", origClientHeight);
    else delete (HTMLElement.prototype as unknown as Record<string, unknown>).clientHeight;
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it("preserves page-1 bookmarks on loadMore failure and shows loading when editing after an error", async () => {
    const roCallbacks: ResizeObserverCallback[] = [];
    globalThis.ResizeObserver = class {
      constructor(cb: ResizeObserverCallback) {
        roCallbacks.push(cb);
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;

    const protoClientWidth = Object.getOwnPropertyDescriptor(Element.prototype, "clientWidth")?.get;
    const protoClientHeight = Object.getOwnPropertyDescriptor(Element.prototype, "clientHeight")?.get;
    Object.defineProperty(HTMLElement.prototype, "clientWidth", {
      configurable: true,
      get() {
        if ((this as HTMLElement).hasAttribute("data-screen")) return 360;
        return origClientWidth?.get ? origClientWidth.get.call(this) : (protoClientWidth?.call(this) ?? 0);
      },
    });
    Object.defineProperty(HTMLElement.prototype, "clientHeight", {
      configurable: true,
      get() {
        if ((this as HTMLElement).hasAttribute("data-screen")) return 800;
        return origClientHeight?.get ? origClientHeight.get.call(this) : (protoClientHeight?.call(this) ?? 0);
      },
    });
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      if (this.hasAttribute("data-screen")) {
        return { width: 360, height: 800, top: 0, left: 0, right: 360, bottom: 800, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
      }
      return origRect.call(this);
    });

    const b1 = makeBookmark(1, "Alpha item");
    state.library = {
      bookmarks: [b1],
      total: 2,
      hasMore: true,
      loading: false,
      loadingMore: false,
      error: "",
      shownFor: {
        search: "alpha",
        collectionId: null,
        onlyCollection: false,
        tag: null,
        domain: null,
        onlyFavorites: false,
        onlyInbox: false,
        onlyTrash: false,
        onlyReading: false,
        read: null,
        onlyOffline: false,
        onlyFeed: false,
      },
      loadMore: vi.fn(),
    };

    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);

    await act(async () => {
      root!.render(createElement(SearchScreen, { hidden: false }));
    });

    const input = host.querySelector("input")!;
    const setQuery = (value: string) => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    };

    await act(async () => {
      setQuery("alpha");
    });
    await act(async () => {
      vi.advanceTimersByTime(250);
    });
    await act(async () => {
      await Promise.resolve();
    });

    // Simulate loadMore() failure: bookmarks must remain rendered alongside inline alert.
    state.library = {
      ...state.library,
      hasMore: false,
      error: "network failed",
    };
    await act(async () => {
      root!.render(createElement(SearchScreen, { hidden: false }));
    });
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("network failed");
    expect(host.querySelector('[data-bookmark-id="1"]')).not.toBeNull();

    // Now type a new query after an empty-list error: loading indicator ("Searching…") must appear instead of old error.
    state.library = {
      ...state.library,
      bookmarks: [],
      total: 0,
      shownFor: { ...state.library.shownFor!, search: "alpha" },
      error: "prior error",
      loading: false,
    };
    await act(async () => {
      setQuery("alphabeta");
    });
    expect(host.querySelector('[role="status"]')?.textContent).toBe("phone.search.searching");

    // Once SearchScreen's 200ms debounce commits and useLibrary scopes error to the new query (error: ""), Searching… remains visible.
    state.library = {
      ...state.library,
      error: "",
      loading: true,
    };
    await act(async () => {
      vi.advanceTimersByTime(250);
    });
    expect(host.querySelector('[role="status"]')?.textContent).toBe("phone.search.searching");
    expect(host.querySelector('[role="alert"]')).toBeNull();
  });

  it("re-measures mounted PostList rows synchronously after width change even when height stays unchanged", async () => {
    const roCallbacks: ResizeObserverCallback[] = [];
    globalThis.ResizeObserver = class {
      constructor(cb: ResizeObserverCallback) {
        roCallbacks.push(cb);
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;

    const scroller = document.createElement("div");
    let width = 360;
    Object.defineProperty(scroller, "clientWidth", { get: () => width, configurable: true });
    Object.defineProperty(scroller, "clientHeight", { value: 800, configurable: true });
    Object.defineProperty(scroller, "scrollHeight", { value: 1200, configurable: true });

    // @tanstack/virtual-core reads offsetHeight in measureElement when ResizeObserver entry is absent.
    Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
      configurable: true,
      get() {
        return (this as HTMLElement).hasAttribute("data-index") ? 100 : 0;
      },
    });
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      if (this.hasAttribute("data-index")) {
        return { width, height: 100, top: 0, left: 0, right: width, bottom: 100, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
      }
      if (this === scroller) {
        return { width, height: 800, top: 0, left: 0, right: width, bottom: 800, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
      }
      return origRect.call(this);
    });

    const item = (id: number): FeedItem => ({
      id,
      feed_uid: "f1",
      url: `https://example.com/${id}`,
      title: `Post ${id}`,
      author: null,
      excerpt: "",
      thumbnail_url: null,
      published_at: "2026-10-01T00:00:00Z",
      fetched_at: "2026-10-01T00:00:00Z",
      read: false,
      bookmark_id: null,
      full: true,
    });
    const rows = [
      { kind: "day" as const, day: "today" as const, key: "today", date: "2026-10-01T00:00:00Z" },
      { kind: "post" as const, item: item(1) },
      { kind: "post" as const, item: item(2) },
    ];
    const byUid = new Map<string, Feed>([
      [
        "f1",
        {
          uid: "f1",
          url: "https://example.com/feed",
          title: "Feed",
          feed_title: "Feed",
          site_url: "https://example.com",
          icon_url: null,
          destination: "feeds",
          unread: 2,
          total: 2,
          fetched_at: null,
          newest_at: null,
          health: { state: "ok" },
        },
      ],
    ]);

    host = document.createElement("div");
    scroller.appendChild(host);
    document.body.appendChild(scroller);
    root = createRoot(host);

    await act(async () => {
      root!.render(
        createElement(PostList, {
          rows,
          byUid,
          hasMore: false,
          hidden: false,
          onMore: vi.fn(),
          onOpen: vi.fn(),
          scroller,
          label: "Posts",
        }),
      );
    });

    const row2Before = host.querySelector<HTMLElement>('[data-index="2"]')!.style.transform;
    expect(row2Before).toContain("200px");

    // Change container width (same 100px row height): ResizeObserver triggers measureAll().
    width = 420;
    await act(async () => {
      for (const cb of roCallbacks) cb([], {} as ResizeObserver);
    });
    await act(async () => {
      root!.render(
        createElement(PostList, {
          rows,
          byUid,
          hasMore: false,
          hidden: false,
          onMore: vi.fn(),
          onOpen: vi.fn(),
          scroller,
          label: "Posts",
        }),
      );
    });

    // Without virtualizer.getTotalSize() in measureAll(), row 2 would snap to DAY(50)+ROW(144)=194px.
    const row2After = host.querySelector<HTMLElement>('[data-index="2"]')!.style.transform;
    expect(row2After).toContain("200px");
  });
});
