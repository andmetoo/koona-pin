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

type Entry = { handler: BackHandler; place: number; seq: number; drag?: () => BackDrag | null; active?: () => boolean };
const entries: Entry[] = [];
let lastPlace = 0;
let lastSeq = 0;

/** A new place on top of everything open so far: take it when a layer opens. */
export function openPlace(): number {
  return ++lastPlace;
}

let dragging: BackDrag | null = null;
let draggingPlace = 0;
let draggingEntry: Entry | null = null;
/**
 * Why the last drag ended before its gesture did. `covered`: a layer opened over it, so the
 * gesture's Back (Android's commit) closes that layer. `gone`: its screen went (unmounted, a push
 * replaced it), so the gesture's Back is used up and closes nothing more.
 */
let dragSuperseded: "covered" | "gone" | null = null;

function higherEntryExists(entry: Entry | null, minPlace: number): boolean {
  return entries.some(
    (other) =>
      other !== entry &&
      (!other.active || other.active()) &&
      (other.place > minPlace || (other.place === minPlace && other.seq > (entry?.seq ?? 0))),
  );
}

function isDragCovered(): boolean {
  if (!dragging) return false;
  if (draggingEntry?.active && !draggingEntry.active()) return true;
  return higherEntryExists(draggingEntry, draggingPlace);
}

function cancelActiveDrag(superseded: "covered" | "gone" | null = null) {
  const drag = dragging;
  if (!drag) return;
  dragging = null;
  draggingPlace = 0;
  draggingEntry = null;
  dragSuperseded = superseded;
  try {
    drag.end(false);
  } catch (error) {
    console.error(error);
  }
}

/** Aborts an in-flight drag owned by `target` (e.g. a pushed route replacing the gesture) and consumes any lingering native `end`. */
export function cancelBackDrag(target?: BackDrag | null): void {
  if (!dragging || (target && dragging !== target)) return;
  cancelActiveDrag("gone");
}

/**
 * Goes back one level: the handler at the highest place that closes something. With nothing open it
 * says false at once; otherwise `claim` comes first, and a Back it refuses (Android gave up waiting
 * and moved the app to the background) closes nothing. Completes an active Predictive Back drag when
 * committed on Android; when a layer opened over that drag meanwhile, the Back closes the layer.
 */
export function goBack(claim: () => boolean = () => true): boolean {
  if (dragging) {
    if (!isDragCovered()) {
      const drag = dragging;
      dragging = null;
      draggingPlace = 0;
      draggingEntry = null;
      dragSuperseded = null;
      if (!claim()) {
        try {
          drag.end(false);
        } catch (error) {
          console.error(error);
        }
        return false;
      }
      try {
        drag.end(true);
      } catch (error) {
        console.error(error);
      }
      return true;
    }
    // Its own layer closing: the Back is used up. A layer over it: this Back closes that one.
    const gone = !!draggingEntry?.active && !draggingEntry.active();
    cancelActiveDrag();
    if (gone) return claim();
  } else if (dragSuperseded) {
    const gone = dragSuperseded === "gone";
    dragSuperseded = null;
    if (gone) return claim();
  }
  const activeEntries = entries.filter((entry) => !entry.active || entry.active());
  if (!activeEntries.length || !claim()) return false;
  const byPlace = activeEntries.sort((a, b) => b.place - a.place || b.seq - a.seq);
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
 * it cannot now). Optional `active` skips entries in transient cooldown states.
 */
export function onBack(
  handler: BackHandler,
  place: number = openPlace(),
  drag?: () => BackDrag | null,
  active?: () => boolean,
): () => void {
  const entry: Entry = { handler, place, seq: ++lastSeq, drag, active };
  const supersedes =
    !!dragging && (!active || active()) && (place > draggingPlace || (place === draggingPlace && entry.seq > (draggingEntry?.seq ?? 0)));
  entries.push(entry);
  if (supersedes) cancelActiveDrag("covered");
  return () => {
    const at = entries.indexOf(entry);
    if (at >= 0) entries.splice(at, 1);
    if (dragging && draggingEntry === entry) cancelActiveDrag("gone");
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

/**
 * The edge swipe as it moves: on `begin` the layer on top follows if it can (true), then `move`;
 * `end` says whether the page took the swipe (and went back or not), so the plugin's own rule
 * applies only to one it did not.
 */
export function backDrag(phase: "begin" | "move" | "end" | "cancel", x: number, velocity: number, width: number): boolean {
  if (phase === "begin") {
    dragSuperseded = null;
    cancelActiveDrag();
    const top = entries.reduce<Entry | null>(
      (best, entry) =>
        entry.active && !entry.active()
          ? best
          : !best || entry.place > best.place || (entry.place === best.place && entry.seq > best.seq)
            ? entry
            : best,
      null,
    );
    dragging = top?.drag?.() ?? null;
    if (dragging && top) {
      draggingPlace = top.place;
      draggingEntry = top;
    }
    return !!dragging;
  }
  const drag = dragging;
  if (!drag) {
    if ((phase === "end" || phase === "cancel") && dragSuperseded) {
      dragSuperseded = null;
      return true;
    }
    return false;
  }
  if (isDragCovered()) {
    cancelActiveDrag(phase === "move" ? "covered" : null);
    return true;
  }
  if (phase === "move") {
    drag.move(x);
    return true;
  }
  dragging = null;
  draggingPlace = 0;
  draggingEntry = null;
  dragSuperseded = null;
  drag.end(phase === "end" && swipeGoesBack(x, velocity, width));
  return true;
}

const installed = bridge();
if (installed) {
  installed.back = (id?: number) => goBack(() => installed.claim(id));
  installed.backDrag = (phase, x, velocity) => backDrag(phase, x, velocity, window.innerWidth);
}
