import { useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { DetailEmpty } from "./fold/DetailEmpty";
import { paneOf, type Route, type Tab } from "./navigation/stack";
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
  const [leaving, setLeaving] = useState<Route[]>([]);
  if (drawn !== routes) {
    const popped = routes.length < drawn.length && routes.every((route, i) => route === drawn[i]);
    setDrawn(routes);
    setLeaving(popped && stack.motion && !fold ? drawn.slice(routes.length) : []);
  }
  useEffect(() => {
    if (!leaving.length) return;
    const timer = window.setTimeout(() => setLeaving([]), LEAVE_MS);
    return () => window.clearTimeout(timer);
  }, [leaving]);
  // Let go: a route pushed meanwhile may have taken a leaving one's key, and so its element, with
  // the leave's offset still on it. Cleared before this commit is painted.
  const wasLeaving = useRef(false);
  useLayoutEffect(() => {
    if (wasLeaving.current && !leaving.length) {
      for (const el of document.querySelectorAll<HTMLElement>(".phone [data-screen][data-dragged]:not([data-leaving])")) {
        delete el.dataset.dragged;
        el.style.transition = "";
        el.style.translate = "";
      }
    }
    wasLeaving.current = leaving.length > 0;
  }, [leaving]);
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
        {lists.map(({ route, i }) => (
          <StackPlace.Provider key={`${i}:${route.name}`} value={placeOf(i)}>
            <RouteScreen route={route} hidden={!shown(i, "list")} />
          </StackPlace.Provider>
        ))}
        {fold && <div className="ph-fade-bottom ph-pane-fade" aria-hidden="true" />}
      </div>
      <section className="ph-pane-detail" data-pane="detail" data-empty={(fold && topDetail < 0) || undefined}>
        <div className="ph-pane-body">
          {/* The account cluster belongs to the list pane's header (iPhone Duo), never to the detail. */}
          <AccountSlot.Provider value={fold ? null : account}>
            {details.map(({ route, i }) => (
              <StackPlace.Provider key={`${i}:${route.name}`} value={placeOf(i)}>
                <RouteScreen route={route} hidden={!shown(i, "detail")} />
              </StackPlace.Provider>
            ))}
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

function RouteScreen({ route, hidden }: { route: Route; hidden: boolean }) {
  switch (route.name) {
    case "reader":
      return <ReaderScreen route={route} hidden={hidden} />;
    case "bookmark":
      return <BookmarkScreen route={route} hidden={hidden} />;
    case "post":
      return <PostScreen route={route} hidden={hidden} />;
    case "search":
      return <SearchScreen hidden={hidden} />;
    case "settings":
      return <SettingsScreen route={route} hidden={hidden} />;
  }
}

/** How long a route popped by Back's motion stays drawn: its leave (screenDrag.ts) and a little more. */
const LEAVE_MS = 450;
/** The places of the tab and the first routes, the same objects each render (a context value). */
const TAB_PLACE = { depth: 0 };
const DEPTHS = Array.from({ length: 8 }, (_, i) => ({ depth: i + 1 }));
