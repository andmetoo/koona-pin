import { useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { DetailEmpty } from "./fold/DetailEmpty";
import { paneOf, type Route, routeKey, type Tab } from "./navigation/stack";
import { usePhone } from "./PhoneContext";
import { BookmarkScreen } from "./screens/BookmarkScreen";
import { FeedsScreen } from "./screens/FeedsScreen";
import { InboxScreen } from "./screens/InboxScreen";
import { LibraryScreen } from "./screens/LibraryScreen";
import { PostScreen } from "./screens/PostScreen";
import { ReaderScreen } from "./screens/ReaderScreen";
import { SearchScreen } from "./screens/SearchScreen";
import { SettingsScreen } from "./screens/SettingsScreen";
import { AccountSlot, StackPlace } from "./ui/Screen";

/**
 * The tab's root screen and the routes pushed over it, all mounted so going back keeps each one's
 * scroll. A screen is a component with `hidden` (and its `route`).
 *
 * On a phone only the top one shows. On the Fold (two panes, FL1/FL2) the list pane shows the tab
 * or Search over it, and the detail pane the topmost detail route (a bookmark, the reader, a post,
 * Settings) or a calm empty state. The same elements stay mounted in both, in the same containers
 * (on a phone the panes take no box of their own), so folding and unfolding keeps each screen's
 * state: a search typed, a list's scroll.
 *
 * A route that Back's motion popped stays drawn while it leaves ({@link LEAVE_MS}; navigation/
 * screenDrag.ts moves it): the same element under the same key, so it goes on from where the finger
 * let it go, while the screen under it is already the top one and takes touches. A push meanwhile
 * lets it go at once.
 */
export function ScreenStack() {
  const { stack, fold } = usePhone();
  const account = useContext(AccountSlot);
  const { tab, routes } = stack;
  // The routes Back's motion has just popped, decided in the render that pops them (so their
  // elements are never unmounted in between).
  const [drawn, setDrawn] = useState(routes);
  const [prevFold, setPrevFold] = useState(fold);
  const [leaving, setLeaving] = useState<Route[]>([]);
  const [staticKeys, setStaticKeys] = useState<ReadonlySet<string>>(() => new Set());
  if (drawn !== routes || prevFold !== fold) {
    const popped = routes.length < drawn.length && routes.every((route, i) => route === drawn[i]);
    const nextKeys = new Set(routes.map((route, i) => `${i}:${routeKey(route)}`));
    const nextStatic = new Set<string>();
    for (const key of staticKeys) if (nextKeys.has(key)) nextStatic.add(key);
    if (fold) {
      routes.forEach((route, i) => {
        const prev = drawn[i];
        if (prev && paneOf(route) === "detail" && paneOf(prev) === "detail" && routeKey(route) !== routeKey(prev)) {
          nextStatic.add(`${i}:${routeKey(route)}`);
        }
      });
    }
    if (prevFold !== fold) setPrevFold(fold);
    if (drawn !== routes) {
      setDrawn(routes);
      setLeaving(popped && stack.motion && !fold ? drawn.slice(routes.length) : []);
      setStaticKeys(nextStatic);
    } else if (fold && leaving.length) {
      setLeaving([]);
    }
  }
  useEffect(() => {
    if (!leaving.length) return;
    const timer = window.setTimeout(() => setLeaving([]), LEAVE_MS);
    return () => window.clearTimeout(timer);
  }, [leaving]);
  // Let go: a route pushed meanwhile may have taken a leaving one's key, and so its element, with
  // the leave's offset still on it. Cleared only for exited keys that returned to `routes`, so an
  // active edge-swipe drag on another depth is never stripped when an earlier leave timer expires.
  const prevLeaving = useRef<Array<{ key: string; depth: number }>>([]);
  useLayoutEffect(() => {
    const nowLeaving = leaving.map((route, offset) => ({
      key: `${routes.length + offset}:${routeKey(route)}`,
      depth: routes.length + offset + 1,
    }));
    const nowKeys = new Set(nowLeaving.map((item) => item.key));
    for (const item of prevLeaving.current) {
      if (nowKeys.has(item.key)) continue;
      const active = routes[item.depth - 1];
      if (!active || `${item.depth - 1}:${routeKey(active)}` !== item.key) continue;
      for (const el of document.querySelectorAll<HTMLElement>(`.phone [data-screen][data-depth="${item.depth}"][data-dragged]:not([data-leaving])`)) {
        delete el.dataset.dragged;
        el.style.transition = "";
        el.style.translate = "";
      }
    }
    prevLeaving.current = nowLeaving;
  }, [routes, leaving]);
  const all = [...routes, ...leaving].map((route, i) => ({ route, i, pane: paneOf(route) }));
  const top = routes.length - 1;
  const lists = all.filter((r) => r.pane === "list");
  const details = all.filter((r) => r.pane === "detail");
  const topList = lists.at(-1)?.i ?? -1;
  const topDetail = details.at(-1)?.i ?? -1;
  const placeOf = (i: number) => (i > top ? { depth: i + 1, leaving: true } : DEPTHS[i] ?? { depth: i + 1 });
  // A leaving route is not shown to its screen (its effects, the snackbar's lift above its pill,
  // end at once); Screen still draws it while it leaves.
  const shown = (i: number, pane: "list" | "detail") => (fold ? i === (pane === "list" ? topList : topDetail) : i === top);
  return (
    <>
      <div className="ph-pane-list" data-pane="list">
        <StackPlace.Provider value={TAB_PLACE}>
          <TabScreen key={tab} tab={tab} hidden={fold ? topList >= 0 : routes.length > 0} />
        </StackPlace.Provider>
        {lists.map(({ route, i }) => {
          const key = `${i}:${routeKey(route)}`;
          return (
            <StackPlace.Provider key={key} value={placeOf(i)}>
              <RouteScreen route={route} hidden={!shown(i, "list")} staticRoute={staticKeys.has(key)} />
            </StackPlace.Provider>
          );
        })}
        {fold && <div className="ph-fade-bottom ph-pane-fade" aria-hidden="true" />}
      </div>
      <section className="ph-pane-detail" data-pane="detail" data-empty={(fold && topDetail < 0) || undefined}>
        <div className="ph-pane-body">
          {/* The account cluster belongs to the list pane's header (iPhone Duo), never to the detail. */}
          <AccountSlot.Provider value={fold ? null : account}>
            {details.map(({ route, i }) => {
              const key = `${i}:${routeKey(route)}`;
              return (
                <StackPlace.Provider key={key} value={placeOf(i)}>
                  <RouteScreen route={route} hidden={!shown(i, "detail")} staticRoute={staticKeys.has(key)} />
                </StackPlace.Provider>
              );
            })}
          </AccountSlot.Provider>
          {fold && topDetail < 0 && <DetailEmpty tab={tab} />}
        </div>
      </section>
    </>
  );
}

function TabScreen({ tab, hidden }: { tab: Tab; hidden: boolean }) {
  switch (tab) {
    case "inbox":
      return <InboxScreen hidden={hidden} />;
    case "reading":
      return <LibraryScreen section="reading" hidden={hidden} />;
    case "feeds":
      return <FeedsScreen hidden={hidden} />;
    default:
      return <LibraryScreen section="all" hidden={hidden} />;
  }
}

function RouteScreen({ route, hidden, staticRoute }: { route: Route; hidden: boolean; staticRoute: boolean }) {
  switch (route.name) {
    case "reader":
      return <ReaderScreen route={route} hidden={hidden} staticRoute={staticRoute} />;
    case "bookmark":
      return <BookmarkScreen route={route} hidden={hidden} staticRoute={staticRoute} />;
    case "post":
      return <PostScreen route={route} hidden={hidden} staticRoute={staticRoute} />;
    case "search":
      return <SearchScreen hidden={hidden} staticRoute={staticRoute} />;
    case "settings":
      return <SettingsScreen route={route} hidden={hidden} staticRoute={staticRoute} />;
  }
}

/** How long a route popped by Back's motion stays drawn: its leave (screenDrag.ts) and a little more. */
const LEAVE_MS = 450;
/** The places of the tab and the first routes, the same objects each render (a context value). */
const TAB_PLACE = { depth: 0 };
const DEPTHS = Array.from({ length: 8 }, (_, i) => ({ depth: i + 1 }));
