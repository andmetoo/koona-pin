/**
 * On a phone the koona-mobile plugin's bridge asks the page to go back one level (NP-151): system
 * Back on Android, the swipe from the left edge on iOS (src-tauri/plugins/koona-mobile). What is open
 * registers with {@link onBack} at the place it took when it opened ({@link openPlace}); the one
 * opened last that closes something wins, so a layer that registers again (the editor moving between
 * the side and a drawer as a Fold opens) stays under what opened over it. With none, Android moves
 * the app to the background.
 *
 * iOS's edge swipe also reports itself as it moves (`backDrag`): the layer on top, if it can, follows
 * the finger ({@link BackDrag}) and decides on the lift whether it went back. One that cannot (a
 * sheet) leaves the swipe to the plugin, which goes back when it ends far enough, as before.
 */
type Bridge = {
  back: (id?: number) => boolean;
  claim: (id?: number) => boolean;
  backDrag?: (phase: "begin" | "move" | "end" | "cancel", x: number, velocity: number) => boolean;
};

const bridge = (): Bridge | undefined =>
  typeof window === "undefined" ? undefined : (window as { __KOONA_MOBILE__?: Bridge }).__KOONA_MOBILE__;

/** Closes one level and says true, or says false when it had nothing to close. */
export type BackHandler = () => boolean;

/** A Back that follows the finger: `move` to where it is (px from the left edge), `end` going back or not. */
export type BackDrag = { move: (x: number) => void; end: (back: boolean) => void };

type Entry = { handler: BackHandler; place: number; drag?: () => BackDrag | null };
const entries: Entry[] = [];
let lastPlace = 0;

/** A new place on top of everything open so far: take it when a layer opens. */
export function openPlace(): number {
  return ++lastPlace;
}

/**
 * Goes back one level: the handler at the highest place that closes something. With nothing open it
 * says false at once; otherwise `claim` comes first, and a Back it refuses (Android gave up waiting
 * and moved the app to the background) closes nothing.
 */
export function goBack(claim: () => boolean = () => true): boolean {
  if (!entries.length || !claim()) return false;
  const byPlace = [...entries].sort((a, b) => b.place - a.place);
  for (const { handler } of byPlace) {
    try {
      if (handler()) return true;
    } catch (error) {
      console.error(error);
    }
  }
  return false;
}

/**
 * Registers what Back closes while it is open, at `place` (a new one on top by default); returns the
 * call that unregisters it. `drag`, when the layer can follow the edge swipe, starts that (null when
 * it cannot now).
 */
export function onBack(handler: BackHandler, place: number = openPlace(), drag?: () => BackDrag | null): () => void {
  const entry: Entry = { handler, place, drag };
  entries.push(entry);
  return () => {
    const at = entries.indexOf(entry);
    if (at >= 0) entries.splice(at, 1);
  };
}

/**
 * Whether a swipe lifted `x` px from the edge at `velocity` (px/s, + to the right) goes back: past
 * 40 % of the `width`, or a flick to the right; a flick back to the left stays.
 */
export function swipeGoesBack(x: number, velocity: number, width: number): boolean {
  if (velocity < -150) return false;
  return x > width * 0.4 || (velocity > 450 && x > 16);
}

let dragging: BackDrag | null = null;

/**
 * The edge swipe as it moves: on `begin` the layer on top follows if it can (true), then `move`;
 * `end` says whether the page took the swipe (and went back or not), so the plugin's own rule
 * applies only to one it did not.
 */
export function backDrag(phase: "begin" | "move" | "end" | "cancel", x: number, velocity: number, width: number): boolean {
  if (phase === "begin") {
    dragging?.end(false);
    const top = entries.reduce<Entry | null>((best, entry) => (!best || entry.place > best.place ? entry : best), null);
    dragging = top?.drag?.() ?? null;
    return !!dragging;
  }
  const drag = dragging;
  if (!drag) return false;
  if (phase === "move") {
    drag.move(x);
    return true;
  }
  dragging = null;
  drag.end(phase === "end" && swipeGoesBack(x, velocity, width));
  return true;
}

const installed = bridge();
if (installed) {
  installed.back = (id?: number) => goBack(() => installed.claim(id));
  installed.backDrag = (phase, x, velocity) => backDrag(phase, x, velocity, window.innerWidth);
}
