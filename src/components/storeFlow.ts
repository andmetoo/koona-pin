import { useEffect, useRef, useState } from "react";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { failureText, PLAY_SUBSCRIPTIONS_URL, useResendWait } from "./supporterFlow";
import { api } from "../services/api";
import { toCommandError } from "../services/errors";
import type { PlanInterval, PlayOffer, PlayPrice, PlayProgress, PlayState, SupporterStatus } from "../types";

// Supporter through Google Play Billing in the Play build (NP-154, flow B), apart from how it
// looks (the phone's sheet, src/shell/phone/supporter/SupporterSheet.tsx; the Mac App Store build's
// dialog, ./StoreSupporterDialog.tsx): Play's sheet first, then the server's verdict
// (src-tauri/src/billing/play.rs) — paid when signed in, else the email that claims the purchase
// and the code sent to it. Nothing here names where else Supporter is sold. The App Store build
// (`purchase: "appstore"`, billing/appstore.rs) takes the same steps through StoreKit, with
// «Restore purchases» besides: its `StoreChannel` is "appstore".

/** Apple's rules for subscriptions (App Review 3.1.2): where Supporter is sold through the App Store, both are linked. */
export const TERMS_URL = "https://koona.app/pin/terms";
export const PRIVACY_URL = "https://koona.app/pin/privacy";

/** The store a build sells through: Google Play, or the App Store (an iPhone, or the Mac App Store build). */
export type StoreChannel = "play" | "appstore";

/**
 * The sheet's steps: the plans; the email and the code that claim a purchase; a slow payment;
 * thanks; a Supporter buying again (Play refunds it); a purchase of this Google account that
 * belongs to an account to sign in to (`otherAccount` while signed in to another one, `owner`
 * signed out); the account's own subscription on hold or paused (`suspended`: the plans give way to
 * «Fix payment in Google Play»).
 */
export type PlayStep = "plans" | "email" | "code" | "pending" | "paid" | "alreadySupporter" | "otherAccount" | "owner" | "suspended";
/**
 * Why the plans are back with a line under them. `unavailable`: Google Play cannot sell here, before
 * any payment. `kept`: after one, the purchase could not be confirmed now; it is kept, and «Try
 * again» asks the server, never Play's sheet.
 */
export type PlayFailure = "failed" | "invalid" | "unavailable" | "kept" | "nothingToRestore";

/**
 * Where a verdict leads. `sign_in`: a code went to the email given, the code step. `owned`: a
 * purchase bound to an account, or owned by this Google account for one, with nobody signed in
 * here — the sheet asks to sign in to it; no code was sent. `suspended`: the payment is fixed in
 * Google Play. Cancelled goes back to the plans without a word.
 */
export function playStep(state: PlayState): { step: PlayStep; failure: PlayFailure | null } {
  switch (state) {
    case "paid":
      return { step: "paid", failure: null };
    case "email":
      return { step: "email", failure: null };
    case "sign_in":
      return { step: "code", failure: null };
    case "owned":
      return { step: "owner", failure: null };
    case "suspended":
      return { step: "suspended", failure: null };
    case "pending":
      return { step: "pending", failure: null };
    case "already_supporter":
      return { step: "alreadySupporter", failure: null };
    case "other_account":
      return { step: "otherAccount", failure: null };
    case "canceled":
      return { step: "plans", failure: null };
    case "invalid":
      return { step: "plans", failure: "invalid" };
    case "unavailable":
      return { step: "plans", failure: "unavailable" };
    case "kept":
      return { step: "plans", failure: "kept" };
    case "error":
      return { step: "plans", failure: "failed" };
    case "nothing_to_restore":
      return { step: "plans", failure: "nothingToRestore" };
  }
}

/**
 * The step the sheet opens on: a purchase still waiting here — for its email, its code or a slow
 * payment, kept over restarts — resumes it; one that finished does not, nor does nothing.
 */
export function resumedStep(play: PlayProgress | null | undefined): PlayStep {
  if (!play) return "plans";
  const waiting = play.state === "email" || play.state === "pending" || (play.state === "sign_in" && !!play.email);
  return waiting ? playStep(play.state).step : "plans";
}

/**
 * The line the plans open with: a purchase kept after a payment (not confirmed yet, kept over
 * restarts) says so, with Try again asking the server; nothing else does.
 */
export const resumedFailure = (play: PlayProgress | null | undefined): PlayFailure | null => (play?.state === "kept" ? "kept" : null);

const PLAY_PLANS: readonly PlanInterval[] = ["year", "month", "lifetime"];

/** The plans the sheet shows: all three while Play's prices are on their way, then those Play sells. */
export const playPlans = (offer: PlayOffer | null): PlanInterval[] => (offer ? PLAY_PLANS.filter((value) => !!offer[value]) : [...PLAY_PLANS]);

/**
 * A plan's price as its card says it, as Play formats it, cents and all («€20.00 a year»): the
 * price Google Play charges, to the letter, for the period Play reports (billing/play.rs offers a
 * base plan only with the period its card names).
 */
export const playPriceLine = (value: PlanInterval, price: PlayPrice, t: TFunction) => {
  const per = price.period === "P1Y" ? "year" : price.period === "P1M" ? "month" : price.period === null || value === "lifetime" ? "once" : value;
  return t(per === "year" ? "supporter.perYear" : per === "month" ? "supporter.perMonth" : "supporter.once", { price: price.price });
};

/** Play sells nothing here: no Play, or no plan Play offers. */
export const playUnavailable = (offer: PlayOffer | null) => !!offer && (!offer.available || playPlans(offer).length === 0);

/**
 * The badge of a card, only where Play's prices make it true: «Save 44%» for a year at most 56% of
 * twelve months' price; «Best value» for the one-time purchase below four yearly payments. Prices in another
 * currency than the yearly one say nothing.
 */
export function playBadge(value: PlanInterval, offer: PlayOffer | null, t: TFunction): string | null {
  const year = offer?.year;
  if (!year) return null;
  const same = (other: PlayPrice | null) => other && other.currency === year.currency && other.micros > 0;
  if (value === "year" && same(offer.month) && year.micros * 100 <= offer.month!.micros * 12 * 56) return t("supporter.save44");
  if (value === "lifetime" && same(offer.lifetime) && offer.lifetime!.micros < year.micros * 4) return t("supporter.bestValue");
  return null;
}

/**
 * The words of a failure under the plans, naming the store it happened in. `computer`: the Mac App
 * Store build's dialog, where the device is not an iPhone.
 */
export function failureLine(failure: PlayFailure, t: TFunction, channel: StoreChannel = "play", computer = false): string {
  if (computer && channel === "appstore" && failure === "unavailable") return t("supporter.appstore.unavailable");
  const keys = {
    play: {
      invalid: "phone.supporter.play.invalid",
      unavailable: "phone.supporter.play.unavailable",
      kept: "phone.supporter.play.kept",
      failed: "phone.supporter.play.failed",
      nothingToRestore: "phone.supporter.appstore.nothingToRestore",
    },
    appstore: {
      invalid: "phone.supporter.appstore.invalid",
      unavailable: "phone.supporter.appstore.unavailable",
      kept: "phone.supporter.appstore.kept",
      failed: "phone.supporter.appstore.failed",
      nothingToRestore: "phone.supporter.appstore.nothingToRestore",
    },
  } as const;
  return t(keys[channel][failure]);
}

/** Each store's commands (src/services/api.ts), and where its purchase waiting here shows. */
const STORES = {
  play: {
    offer: () => api.getPlayOffer(),
    buy: (interval: PlanInterval) => api.startPlayPurchase(interval),
    claim: (email: string) => api.playClaimEmail(email),
    retry: () => api.retryPlayPurchase(),
    progress: (status: SupporterStatus | null | undefined) => status?.play ?? null,
    fixPayment: () => api.openUrl(PLAY_SUBSCRIPTIONS_URL),
  },
  appstore: {
    offer: () => api.getAppStoreOffer(),
    buy: (interval: PlanInterval) => api.startAppStorePurchase(interval),
    claim: (email: string) => api.appStoreClaimEmail(email),
    retry: () => api.retryAppStorePurchase(),
    progress: (status: SupporterStatus | null | undefined) => status?.appstore ?? null,
    fixPayment: () => api.manageAppStoreSubscriptions(),
  },
} as const;

/**
 * The purchase in the Play build: Play's prices, a plan bought, the server's verdict and the steps
 * that follow it. The app follows a purchase by itself too (a slow payment confirmed, a purchase
 * verified again when the app comes back): `supporter.play` changing moves the open sheet on.
 */
/**
 * «Turn on sync» asked from outside the Supporter sheet (the sync card of You & sync): the sheet,
 * opened right after, takes the request once and goes straight to the email or the sign-in.
 */
let turnOnSyncAsked = false;
export const askTurnOnSync = () => {
  turnOnSyncAsked = true;
};
export const takeTurnOnSync = () => {
  const asked = turnOnSyncAsked;
  turnOnSyncAsked = false;
  return asked;
};

/**
 * `overview`: the App Store build's owner without an account. A purchase waiting for its email
 * does not open the sheet on the email step: the email is optional there (App Review 5.1.1(v)),
 * and «Turn on sync» leads to it. `computer`: the Mac App Store build ([`failureLine`]).
 */
export function usePlayPurchase(supporter: SupporterStatus | null, channel: StoreChannel = "play", { overview = false, computer = false } = {}) {
  const { t } = useTranslation();
  const store = STORES[channel];
  const play = store.progress(supporter);
  const [step, setStep] = useState<PlayStep>(() => {
    const resumed = resumedStep(play);
    return overview && resumed === "email" ? "plans" : resumed;
  });
  const [error, setError] = useState<string | null>(() => {
    const failure = resumedFailure(play);
    return failure ? failureLine(failure, t, channel, computer) : null;
  });
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const aliveRef = useRef(true);
  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);
  const [email, setEmail] = useState(play?.email ?? "");
  const [code, setCode] = useState("");
  const { wait, countdown } = useResendWait();
  /** The plan of the last purchase started, for «Try again». */
  const [last, setLast] = useState<PlanInterval | null>(null);

  // Play's prices: asked when the sheet opens, and again by «Try again».
  const [offer, setOffer] = useState<PlayOffer | null>(null);
  const [offerFailed, setOfferFailed] = useState(false);
  const [asked, setAsked] = useState(0);
  const offerSeq = useRef(0);
  useEffect(() => {
    let alive = true;
    const seq = ++offerSeq.current;
    setOfferFailed(false);
    store
      .offer()
      .then((answer) => alive && seq === offerSeq.current && setOffer(answer))
      .catch(() => alive && seq === offerSeq.current && setOfferFailed(true));
    return () => {
      alive = false;
    };
  }, [asked]);
  const askOffer = () => setAsked((n) => n + 1);

  const show = (state: PlayState) => {
    const next = playStep(state);
    setStep(next.step);
    setError(next.failure ? failureLine(next.failure, t, channel, computer) : null);
    setKept(next.failure === "kept");
  };

  // What the app saw by itself moves the sheet on; the state it opened with is already shown.
  const seen = useRef(`${play?.state}|${play?.email}`);
  useEffect(() => {
    const now = `${play?.state}|${play?.email}`;
    if (now === seen.current) return;
    seen.current = now;
    if (!play) return;
    if (play.email) setEmail(play.email);
    show(play.state);
  }, [play?.state, play?.email]);

  /**
   * The server could not be asked about a purchase that may be paid: it is kept, asked about again
   * when the app comes back, and «Try again» asks the server now, never Play's sheet again.
   */
  const [kept, setKept] = useState(() => resumedFailure(play) === "kept");
  const unreachable = () => {
    setStep("plans");
    setError(t("phone.supporter.play.unreachable"));
    setKept(true);
  };
  const run = async (action: () => Promise<void>, purchase = false, preserveKept = false) => {
    if (busyRef.current || busy) return;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    if (!preserveKept) setKept(false);
    try {
      await action();
    } catch (err) {
      if (!aliveRef.current) return;
      if (purchase && toCommandError(err).code === "network") unreachable();
      else setError(failureText(err, t));
    } finally {
      busyRef.current = false;
      if (aliveRef.current) setBusy(false);
    }
  };
  /** «Subscribe» or «Buy» on a plan: Google Play's sheet, then the verdict. */
  const buy = (interval: PlanInterval) =>
    run(async () => {
      setLast(interval);
      const state = await store.buy(interval);
      if (aliveRef.current) show(state);
    }, true);
  /** The email step: the code goes there. */
  const claim = () =>
    run(async () => {
      const state = await store.claim(email);
      if (!aliveRef.current) return;
      if (state === "sign_in") {
        setCode("");
        countdown();
      }
      show(state);
    });
  /**
   * The code: it signs in, and the purchase waiting for it is bound to the account. Signed in but
   * not bound yet (the server could not be asked), the used code is not asked for again: the
   * purchase is kept and «Try again» asks the server.
   */
  const verify = () =>
    run(async () => {
      const status = await api.verifySignInCode(email, code);
      if (!aliveRef.current) return;
      const state = store.progress(status)?.state ?? (status.plan ? "paid" : "error");
      if (state === "sign_in" && status.email) unreachable();
      else show(state);
    });
  /**
   * The server asked about the purchase the store lists: nothing is bought again. `found`: asked
   * without a purchase made here («Turn on sync»), so nothing left to confirm is not a purchase
   * that failed — the store has none for this account.
   */
  const ask = (found = false) =>
    run(async () => {
      const state = await store.retry();
      if (!aliveRef.current) return;
      if (state === "sign_in" && supporter?.email) unreachable();
      else show(found && state === "error" ? "nothing_to_restore" : state);
    }, true, true);
  /** «Try again»: the server again for a kept purchase, else the store's sheet for the last plan. */
  const retry = () => (kept ? ask() : last ? buy(last) : Promise.resolve());
  const resend = () =>
    run(async () => {
      await api.sendSignInCode(email);
      if (aliveRef.current) countdown();
    });
  /** «Use another email» and Back: the email step again, without the last failure. */
  const anotherEmail = () => {
    setError(null);
    setStep("email");
  };
  const codeReady = code.replace(/\D/g, "").length >= 6;

  /**
   * The account's subscription through Google Play is on hold or paused: Play said so of what this
   * Google account owns when the sheet opened, or the server of a purchase. Its payment is fixed on
   * Google Play's page, not bought again.
   */
  const suspended = step === "suspended" || (step === "plans" && !!offer?.suspended);
  const fixPayment = () => run(() => store.fixPayment());
  /**
   * «Restore purchases» (the App Store build): what this Apple Account owns, verified again; a
   * purchase made here resumes its step, one bought for an account asks to sign in to it.
   */
  const restore = () =>
    run(async () => {
      const state = await api.restoreAppStorePurchases();
      if (aliveRef.current) show(state);
    }, true, true);

  return { step, setStep, error, busy, offer, offerFailed, askOffer, last, kept, retry, ask, buy, email, setEmail, claim, code, setCode, verify, resend, wait, anotherEmail, codeReady, suspended, fixPayment, restore };
}
