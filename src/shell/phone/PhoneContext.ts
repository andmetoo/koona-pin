import { createContext, type Dispatch, type SetStateAction, useContext, useEffect, useRef } from "react";
import type { LucideIcon } from "lucide-react";
import type { AppState } from "../../app/appState";
import type { VerticalBar } from "../../platform/verticalBar";
import type { PhoneStack } from "./navigation/usePhoneStack";
import type { Sheets } from "./sheets/useSheets";

/**
 * The screen's main action on the Fold's rail (FL1: Read on a bookmark, FL2: Save on a post): a
 * flat accent circle in the rail's thumb part. A screen offers it with {@link usePrimaryAction}.
 */
export type PrimaryAction = {
  icon: LucideIcon;
  /** Its name for screen readers (the rail has no labels). */
  label: string;
  run: () => void;
  /** Done already (a post saved): the circle says so with `aria-pressed`. */
  pressed?: boolean;
};

/**
 * What every phone screen and sheet gets from the shell (NP-072b): the app's state (everything
 * `useAppState` returns: the library, filters, editing, notices, Supporter, sync…), the stack of
 * screens, the sheets, and the state of the chrome.
 */
export type Phone = {
  app: AppState;
  stack: PhoneStack;
  sheets: Sheets;
  /** The window is wider than 840 dp and at least 600 tall (an unfolded Fold, not a phone held sideways): the rail instead of the nav pill, two panes. */
  fold: boolean;
  /** Which side the Fold's rail and main buttons are on (Settings → Layout, a long press on the rail). */
  hand: "right" | "left";
  setHand: (side: "right" | "left") => void;
  /**
   * iOS 27.1's vertical bar (iPhone Duo, src/platform/verticalBar.ts): the rail lives in its column
   * on both displays and the controls cannot change sides; null everywhere else.
   */
  bar: VerticalBar | null;
  /** The vertical bar's slots for a screen's secondary actions (`ui/ColumnActions.tsx`); null without one. */
  column: HTMLElement | null;
  /** The rail's "+" slot on iPhone Duo, for a screen's own control (`ColumnThumb`); null without one. */
  thumb: HTMLElement | null;
  /** The on-screen keyboard is up. */
  keyboardUp: boolean;
  /** The nav pill shows (or, on iPhone Duo's outer display, the rail in the column): a tab's root, no keyboard, not on the Fold. */
  pillShown: boolean;
  /** Raises the snackbar above a screen's own floating bar (the decision pill), in px, keyed by token. */
  setBottomLift: (token: symbol, px: number | null) => void;
  /** On the Fold, the bookmark or post the detail pane shows: its row is marked selected. */
  selected: { bookmarkId: number | null; postId: number | null };
  setPrimary: Dispatch<SetStateAction<PrimaryAction | null>>;
  /**
   * Links shared from other apps arrive here: the build has a share sheet and the app its queue (an
   * iPhone signed without its App Group has none). Asked of the app once, when the shell starts.
   */
  shareIntake: boolean;
};

export const PhoneContext = createContext<Phone | null>(null);
export const PrimaryActionContext = createContext<PrimaryAction | null>(null);

/** The phone shell's state, for a screen or a sheet. */
export function usePhone(): Phone {
  const phone = useContext(PhoneContext);
  if (!phone) throw new Error("usePhone outside the phone shell");
  return phone;
}

/** The rail's primary action alone so updates do not re-render every screen or sheet. */
export const usePrimary = () => useContext(PrimaryActionContext);

/**
 * While the calling screen shows, the snackbar sits `px` higher: above its own floating bar at
 * the bottom, as above triage's decision pill (60 + 12). Token-keyed so transitioning screens
 * never clobber each other's lift.
 */
export function useBottomLift(px: number, active = true) {
  const { setBottomLift } = usePhone();
  useEffect(() => {
    if (!active) return;
    const token = Symbol();
    setBottomLift(token, px);
    return () => setBottomLift(token, null);
  }, [px, active, setBottomLift]);
}

/**
 * While `active` (the calling screen shows in the Fold's detail pane), the rail offers `action` as
 * its primary circle; none when `action` is null. The latest `run` is called.
 */
export function usePrimaryAction(action: PrimaryAction | null, active: boolean) {
  const { setPrimary } = usePhone();
  const run = useRef(action?.run);
  run.current = action?.run;
  const icon = action?.icon;
  const label = action?.label;
  const pressed = action?.pressed;
  useEffect(() => {
    if (!active || !icon || !label) return;
    const own: PrimaryAction = { icon, label, pressed, run: () => run.current?.() };
    setPrimary(own);
    return () => setPrimary((now) => (now === own ? null : now));
  }, [active, icon, label, pressed, setPrimary]);
}
