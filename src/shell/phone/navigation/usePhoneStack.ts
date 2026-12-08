import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { AppState } from "../../../app/appState";
import { cancelBackDrag, onBack } from "../../../platform/back";
import { selection } from "../../../platform/haptics";
import { reducedMotion } from "../../../platform/motion";
import { screenDrag, type ScreenDrag } from "./screenDrag";
import { atRoot, back, detailOf, forPhone, initialStack, leave, prune, push, replaceTop, type Route, type RouteName, select, selectTab, type Stack, type Tab, topRoute } from "./stack";

/** What a tab shows of the app: its section of the library (Reading on its To read page), or Feeds on the feed last open. */
export function enterTab(app: Pick<AppState, "navigate" | "openFeeds" | "feedPlace">, tab: Tab) {
  if (tab === "inbox") app.navigate({ onlyInbox: true });
  else if (tab === "reading") app.navigate({ onlyReading: true, read: false });
  else if (tab === "feeds") app.openFeeds(app.feedPlace.feed);
  else app.navigate();
}

export type PhoneStack = Stack & {
  top: Route | null;
  atRoot: boolean;
  /** What the Fold's detail pane shows (the topmost detail route); null with nothing selected. */
  detail: Route | null;
  /** Shows a tab: the app's section follows, with a haptic tick when the tab actually changes. */
  selectTab: (tab: Tab) => void;
  push: (route: Route) => void;
  replaceTop: (route: Route) => void;
  /**
   * A row's tap: on a phone the reader (or the post) is pushed; on the Fold the bookmark's detail
   * (or the post) is selected into the detail pane instead.
   */
  openBookmark: (bookmarkId: number) => void;
  openPost: (feedUid: string | null, itemId: number) => void;
  /** Closes the topmost route of that name and what was opened over it. */
  leave: (name: RouteName) => void;
  /** Removes every route of that name without disturbing unrelated routes above it. */
  prune: (name: RouteName) => void;
  /** One level back, as system Back does; false at the tab's root. */
  back: () => boolean;
  /** The last change was Back's motion: the route it popped still leaves (ScreenStack). */
  motion: boolean;
};

/**
 * The phone's stack in React (NP-072b). It owns system Back at the very bottom (place 0 of
 * src/platform/back.ts): sheets, dialogs and `useBack` users take newer places and close first;
 * then Back pops a pushed route (on the Fold, the selection first); at a tab's root it says false
 * and Android moves the app to the background. When the Fold closes, a bookmark's detail becomes
 * its reader ({@link forPhone}); a phone's pushed reader or post shows in the Fold's detail pane.
 *
 * On a phone, Back moves: the route pops at once and its screen leaves to the right over the one
 * under it ({@link screenDrag}; ScreenStack keeps it drawn meanwhile), and iOS's edge swipe moves
 * it with the finger first. A second Back while a screen still moves finishes that one first. The
 * Fold's panes change in place.
 */
export function usePhoneStack(app: AppState, fold = false): PhoneStack {
  const [stack, setStack] = useState(initialStack);
  const stackRef = useRef(stack);
  stackRef.current = stack;
  const appRef = useRef(app);
  appRef.current = app;
  const foldRef = useRef(fold);
  foldRef.current = fold;

  /** Whether the change being drawn is Back's motion (see {@link PhoneStack.motion}). */
  const motion = useRef(false);
  const change = useCallback((next: Stack, moving = false) => {
    if (next === stackRef.current) return;
    motion.current = moving;
    stackRef.current = next;
    setStack(next);
  }, []);

  /** The screen that moved last: one still leaving is finished before the next Back. */
  const moving = useRef<ScreenDrag | null>(null);
  const stopMoving = useCallback(() => {
    const drag = moving.current;
    moving.current = null;
    if (drag) {
      drag.abort();
      cancelBackDrag(drag);
    }
  }, []);
  /** The top screen and the one under it, as the stack draws them (`data-depth`), for Back's motion. */
  const dragTop = useCallback((): ScreenDrag | null => {
    stopMoving();
    const depth = stackRef.current.routes.length;
    if (foldRef.current || depth === 0) return null;
    const at = (d: number) => document.querySelector<HTMLElement>(`.phone [data-depth="${d}"]:not([data-leaving])`);
    const top = at(depth);
    if (!top) return null;
    const under = at(depth - 1);
    const reduce = reducedMotion();
    const drag = screenDrag(
      top,
      under,
      () => {
        const next = back(stackRef.current);
        if (next) change(next, !reduce);
      },
      reduce,
      () => {
        if (moving.current === drag) moving.current = null;
      },
    );
    // Kept to be finished by a next Back; once settled, finishing it does nothing.
    moving.current = drag;
    return drag;
  }, [change]);

  const goBack = useCallback(() => {
    // A screen still moving settles first: this Back is the next level's.
    stopMoving();
    const next = back(stackRef.current);
    if (!next) return false;
    const drag = dragTop();
    if (drag) drag.end(true);
    else change(next);
    return true;
  }, [change, dragTop, stopMoving]);

  useEffect(() => onBack(goBack, 0, dragTop), [goBack, dragTop]);
  useLayoutEffect(() => {
    stopMoving();
    if (!fold) change(forPhone(stackRef.current));
  }, [fold, change, stopMoving]);
  useEffect(() => stopMoving, [stopMoving]);

  return useMemo(
    () => ({
      ...stack,
      top: topRoute(stack),
      atRoot: atRoot(stack),
      detail: detailOf(stack),
      selectTab: (tab: Tab) => {
        stopMoving();
        if (stackRef.current.tab !== tab) {
          void selection();
          enterTab(appRef.current, tab);
        }
        change(selectTab(stackRef.current, tab));
      },
      push: (route: Route) => {
        stopMoving();
        change(push(stackRef.current, route));
      },
      replaceTop: (route: Route) => {
        stopMoving();
        change(replaceTop(stackRef.current, route));
      },
      openBookmark: (bookmarkId: number) => {
        stopMoving();
        change(
          foldRef.current ? select(stackRef.current, { name: "bookmark", bookmarkId }) : push(stackRef.current, { name: "reader", bookmarkId }),
        );
      },
      openPost: (feedUid: string | null, itemId: number) => {
        stopMoving();
        const route: Route = { name: "post", feedUid, itemId };
        change(foldRef.current ? select(stackRef.current, route) : push(stackRef.current, route));
      },
      leave: (name: RouteName) => {
        stopMoving();
        change(leave(stackRef.current, name));
      },
      prune: (name: RouteName) => {
        stopMoving();
        change(prune(stackRef.current, name));
      },
      back: goBack,
      motion: motion.current,
    }),
    [stack, change, goBack, stopMoving],
  );
}
