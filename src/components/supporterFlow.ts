import { useEffect, useRef, useState } from "react";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import type { BackupFolder, Plan, PlanInterval, SupporterPrices, SupporterStatus } from "../types";
import { api, desktopApi } from "../services/api";
import { capabilities } from "../platform/capabilities";
import { describeError, toCommandError } from "../services/errors";
import { savePreference, storedValue } from "../services/preferences";
import { copyTime } from "./BackupRestoreDialog";
import { byteSize, problemReason } from "./archives";

// What Supporter's dialogs do, apart from how they look (NP-066, sheet 45): the purchase and its
// steps, the sign-in with the email code, the plan's state. The desktop's dialogs
// (./SupporterDialog.tsx) and the phone's sheets (src/shell/phone/supporter, NP-072b) draw them.

/**
 * What a failed request says here: the details of feedback («your text is kept») do not fit, so a
 * network failure is the server that could not be reached.
 */
export function failureText(error: unknown, t: TFunction): string {
  const failure = toCommandError(error);
  if (failure.detail === "too_many_messages") return t("supporter.tooManyCodes");
  if (failure.code === "network") return t("supporter.unreachable");
  return describeError(error);
}

/** How often the payment step asks whether the payment went through; only while it is open. */
export const POLL_MS = 3000;
/**
 * Shown when Paddle's own prices cannot be had and none are remembered (Р-64, 2026-10-25: $1.49 a
 * month, $9.99 a year; $29.99 once for the one-time purchase).
 */
export const FALLBACK: SupporterPrices = {
  month: { price_id: "", total: "$1.49", currency: "USD" },
  year: { price_id: "", total: "$9.99", currency: "USD" },
  lifetime: { price_id: "", total: "$29.99", currency: "USD" },
};
/**
 * The prices Paddle gave last time, shown at once next time: dollars turning into euros while the
 * dialog opens looks like a change of price. Kept a week, so a new price or another country's
 * currency is not shown first for long; without them the cards wait for Paddle's answer.
 */
const PRICES_KEY = "supporterPrices";
const PRICES_KEPT_MS = 7 * 86_400_000;
type RememberedPrices = { at: number; prices: SupporterPrices };
export function rememberedPrices(): SupporterPrices | null {
  try {
    const kept = JSON.parse(storedValue(PRICES_KEY) ?? "null") as RememberedPrices | null;
    const fresh = kept && Date.now() - kept.at < PRICES_KEPT_MS && kept.at <= Date.now();
    // Kept before the one-time purchase was sold (five years then, under another key), the prices say nothing
    // about it (no key, not null): forgotten, or its card would appear only once Paddle answers.
    const complete = kept?.prices?.month?.total && kept.prices.year?.total && "lifetime" in kept.prices;
    return fresh && complete ? kept.prices : null;
  } catch {
    return null;
  }
}
export const rememberPrices = (prices: SupporterPrices) =>
  savePreference(PRICES_KEY, JSON.stringify({ at: Date.now(), prices } satisfies RememberedPrices));

/**
 * Supporter's prices: the ones remembered at once, then Paddle's answer, remembered for next time.
 * `ask` «if_unknown» keeps the remembered ones without asking (a dialog that only needs to know
 * what is sold), and asks only without any; «never» does not ask at all.
 */
export function useSupporterPrices(ask: "always" | "if_unknown" | "never" = "always") {
  const [prices, setPrices] = useState<SupporterPrices | null>(rememberedPrices);
  const [failed, setFailed] = useState(false);
  const needed = ask === "always" || (ask === "if_unknown" && prices === null);
  useEffect(() => {
    if (!needed) return;
    let alive = true;
    api
      .getSupporterPrices()
      .then((p) => {
        rememberPrices(p);
        if (alive) setPrices(p);
      })
      .catch(() => alive && setFailed(true));
    return () => {
      alive = false;
    };
    // Asked once per dialog: what it shows does not depend on later renders.
  }, []);
  return { prices, failed };
}

/** «$20.00» → «$20», «20,00 €» → «20 €»: whole prices without their cents, as on the page of prices («$9.99» stays). */
export const whole = (price: string) => price.replace(/([.,])00(?!\d)/, "");

/** A date as the dialogs write it: «October 11, 2027». */
export const longDate = (iso: string, language: string) => new Date(iso).toLocaleDateString(language, { day: "numeric", month: "long", year: "numeric" });

/** A plan's price as its card says it: «$9.99 a year», «$1.49 a month», «$29.99 once». */
export const priceLine = (value: PlanInterval, price: string, t: TFunction) =>
  t(value === "year" ? "supporter.perYear" : value === "month" ? "supporter.perMonth" : "supporter.once", { price: whole(price) });
export const planName = (value: PlanInterval, t: TFunction) =>
  t(value === "year" ? "supporter.yearly" : value === "month" ? "supporter.monthly" : "supporter.lifetime");
export const planBadge = (value: PlanInterval, t: TFunction) =>
  value === "year" ? t("supporter.save44") : value === "lifetime" ? t("supporter.bestValue") : null;

export type PurchaseStep = "plans" | "waiting" | "thanks" | "signIn";
/** Steps where the dialog has not heard how the payment ended. */
const unanswered = (s: PurchaseStep) => s === "plans" || s === "waiting";

/**
 * The purchase (sheet 45): the plan → the payment in the browser → thank you, or «Payment received»
 * with a sign-in when the email of the payment already had an account. The payment page asks for the
 * email and the card; the server makes the account from that email and the app is signed in as soon
 * as the payment is seen. With `upgrade`, a subscription's «Pay once»: only the one-time purchase.
 */
export function useSupporterPurchase({
  email,
  awaitingSignIn = false,
  paidAgain = false,
  paid = false,
  planUnknown = false,
  upgrade,
  onClose,
}: {
  email: string | null;
  awaitingSignIn?: boolean;
  /** The payment seen here was the one-time purchase bought again (`paid_again`), refunded. */
  paidAgain?: boolean;
  paid?: boolean;
  planUnknown?: boolean;
  upgrade?: Plan;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [step, setStep] = useState<PurchaseStep>(awaitingSignIn ? "signIn" : "plans");
  // The one-time purchase bought again, which the server refunds (billing.rs `paid_again`): the
  // last steps say so instead of «thank you» or «sign in to see your plan». Known before a step
  // shows, so its title never changes under the person's eyes.
  // Seeded only for «Payment received» it opens on: elsewhere the step shows the status's own flag.
  const [again, setAgain] = useState(awaitingSignIn && paidAgain);
  // The app follows a purchase by itself (billing.rs, start) and may see it before this dialog
  // asks: what it found moves the open dialog on, from the plans or the waiting step.
  useEffect(() => {
    if (!awaitingSignIn) return;
    setAgain(paidAgain);
    setStep((s) => (unanswered(s) ? "signIn" : s));
  }, [awaitingSignIn, paidAgain]);
  const paidAtOpen = useRef(paid);
  // Opened while the plan is not known yet: ask now. The notice goes when the answer comes, and a
  // plan found this way closes the dialog — there was no purchase here to thank for.
  const unknownAtOpen = useRef(planUnknown);
  const stepNow = useRef(step);
  stepNow.current = step;
  useEffect(() => {
    if (unknownAtOpen.current) void api.refreshSupporter(true).catch(() => {});
  }, []);
  const [paidEmail, setPaidEmail] = useState(email);
  // A repeat this dialog said on «Payment received» stays said when the plan arrives there: the
  // sign-in by code that follows clears the app's flag, as it may be another account's. From any
  // other step only the status's flag counts.
  const thank = (status: SupporterStatus | null) => {
    setAgain((said) => !!status?.paid_again || (stepNow.current === "signIn" && said));
    setStep((s) => (unanswered(s) || s === "signIn" ? "thanks" : s));
  };
  useEffect(() => {
    if (!paid || paidAtOpen.current) return;
    if (unknownAtOpen.current && stepNow.current === "plans") {
      onClose();
      return;
    }
    setPaidEmail(email);
    let alive = true;
    void api
      .getSupporterStatus()
      .then((status) => alive && thank(status))
      .catch(() => alive && thank(null));
    return () => {
      alive = false;
    };
  }, [paid, email]);
  const [interval, setPlan] = useState<PlanInterval>(upgrade ? "lifetime" : "year");
  const { prices, failed: pricesFailed } = useSupporterPrices();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [checkout, setCheckout] = useState<string | null>(null);

  // The payment step asks every few seconds; closing the dialog or leaving the step stops it. The
  // app keeps following the purchase by itself, less often (billing.rs, start), and signs in when
  // it sees the payment.
  useEffect(() => {
    if (step !== "waiting") return;
    let alive = true;
    const timer = window.setInterval(() => {
      api
        .pollCheckout()
        .then(async (state) => {
          if (!alive) return;
          if (state === "paid") {
            const status = await api.getSupporterStatus();
            if (!alive) return;
            setPaidEmail(status.email);
            setAgain(!!status.paid_again);
            setStep("thanks");
          } else if (state === "sign_in") {
            const status = await api.getSupporterStatus().catch(() => null);
            if (!alive) return;
            setAgain(!!status?.paid_again);
            setStep("signIn");
          } else if (state === "none") {
            // The app follows the payment by itself too (billing.rs): when it was first to see it
            // paid, the purchase is gone here but the plan is already in place.
            const status = await api.getSupporterStatus();
            if (!alive) return;
            // A subscriber switching to the one-time purchase has a plan all along: only it counts.
            if (upgrade ? status.plan?.interval === "lifetime" : status.plan) {
              setPaidEmail(status.email);
              setAgain(!!status.paid_again);
              setStep("thanks");
            } else {
              setStep("plans");
            }
          }
        })
        .catch(() => {});
    }, POLL_MS);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [step]);

  const pay = async () => {
    setBusy(true);
    setError(null);
    try {
      setCheckout(await api.startCheckout(interval));
      setStep("waiting");
    } catch (err) {
      setError(failureText(err, t));
    } finally {
      setBusy(false);
    }
  };
  /** «Open the page again» of the waiting step. */
  const openAgain = () => checkout && void api.openCheckout(checkout).catch((err) => setError(failureText(err, t)));

  // Nothing remembered and no answer yet: the cards keep their room with no price in it.
  const shown = prices ?? (pricesFailed ? FALLBACK : null);
  // The one-time purchase, while the server sells it: its card waits for the prices too.
  const lifetimeSold = !shown || !!shown.lifetime;
  const plans = lifetimeSold ? (["year", "month", "lifetime"] as const) : (["year", "month"] as const);
  // Chosen before Paddle's answer said they are not sold: back to the yearly plan, never a hidden choice.
  useEffect(() => {
    if (!lifetimeSold && !upgrade) setPlan((chosen) => (chosen === "lifetime" ? "year" : chosen));
  }, [lifetimeSold, upgrade]);

  return { step, setStep, interval, setPlan, shown, plans, pay, openAgain, busy, error, checkout, paidEmail, again };
}

/** «Send again in 0:59»: a new code is offered a minute after the last one. */
export function useResendWait() {
  const [wait, setWait] = useState(0);
  const timer = useRef<number | null>(null);
  useEffect(() => () => void (timer.current && window.clearInterval(timer.current)), []);
  const countdown = () => {
    setWait(60);
    if (timer.current) window.clearInterval(timer.current);
    timer.current = window.setInterval(() => setWait((left) => Math.max(0, left - 1)), 1000);
  };
  return { wait, countdown };
}

export type SignInStep = "email" | "code" | "noPlan";

/**
 * «Sign in as a Supporter» (sheet 45): the email of the payment, then the code Supabase sends to
 * it. Signed in to an account with no active plan (it ended or was cancelled), the step says so
 * instead of closing as if nothing happened; `unknown` when the server could not be asked about it,
 * which is not the same as «this account has none».
 */
export function useSignIn({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const [step, setStep] = useState<SignInStep>("email");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { wait, countdown } = useResendWait();

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (err) {
      setError(failureText(err, t));
    } finally {
      setBusy(false);
    }
  };
  const send = () =>
    run(async () => {
      await api.sendSignInCode(email);
      setCode("");
      setStep("code");
      countdown();
    });
  const [unknown, setUnknown] = useState(false);
  const signedIn = (status: SupporterStatus) => {
    if (status.plan) {
      onClose();
      return;
    }
    setUnknown(status.plan_unknown);
    setStep("noPlan");
  };
  const verify = () => run(async () => signedIn(await api.verifySignInCode(email, code)));
  const retry = () => run(async () => signedIn(await api.refreshSupporter()));
  const signOut = () =>
    run(async () => {
      await api.signOutSupporter();
      onClose();
    });
  /** «Use another email»: back to the first step without the last failure. */
  const anotherEmail = () => {
    setError(null);
    setStep("email");
  };
  /** The code as typed is whole: six digits. */
  const codeReady = code.replace(/\D/g, "").length >= 6;

  return { step, setStep, email, setEmail, code, setCode, error, busy, wait, send, verify, retry, signOut, anotherEmail, unknown, codeReady };
}

/**
 * Google Play's page of this app's subscription (NP-154): where a plan bought through Play is
 * managed, cancelled or its payment fixed. Google requires the link where the plan is shown.
 */
export const PLAY_SUBSCRIPTIONS_URL = "https://play.google.com/store/account/subscriptions?sku=supporter&package=app.koona.pin";

/**
 * The App Store's page of the Apple Account's subscriptions: where a plan bought through the App
 * Store is managed or cancelled, from a build that has no StoreKit (the App Store build shows the
 * system's own sheet instead).
 */
export const APP_STORE_SUBSCRIPTIONS_URL = "https://apps.apple.com/account/subscriptions";

/**
 * What the plan's own action is: Manage in Paddle's portal, Try again, Update card, or nothing to
 * do but close; for a plan paid through Google Play (`store` "play"), Manage or Fix payment on
 * Google Play's page instead, never Paddle's portal.
 */
export type PlanAction = "manage" | "retry" | "updateCard" | "close" | "manageInPlay" | "fixInPlay" | "manageInAppStore" | "fixInAppStore";

/** The page an action opens: Paddle's portal, Google Play's subscriptions, the App Store's, or none. */
export const planLink = (action: PlanAction): "portal" | "play" | "appstore" | null =>
  action === "manage" || action === "updateCard"
    ? "portal"
    : action === "manageInPlay" || action === "fixInPlay"
      ? "play"
      : action === "manageInAppStore" || action === "fixInAppStore"
        ? "appstore"
        : null;

/**
 * The plan's state on its one line and the action beside it (sheet 45): a renewal, no renewal, a
 * failed payment, a plan that could not be checked, the one-time purchase. A plan paid through
 * Google Play is managed there (outside the App Store build).
 */
export function planState(supporter: SupporterStatus, t: TFunction, language: string): { status: string; tone: "muted" | "danger" | "amber"; action: PlanAction } {
  const state = planStateOf(supporter, t, language);
  // A deletion scheduled for the end of the period (billing/deletion.rs) is what the line says first;
  // a plan that could not be checked or a failed payment still says so.
  if (supporter.delete_at && state.tone === "muted")
    return { ...state, status: t("deleteAccount.scheduledLine", { date: longDate(supporter.delete_at, language) }), tone: "amber" };
  return state;
}

function planStateOf(supporter: SupporterStatus, t: TFunction, language: string): { status: string; tone: "muted" | "danger" | "amber"; action: PlanAction } {
  const plan = supporter.plan;
  const date = (iso: string) => longDate(iso, language);
  if (!plan) return { status: "", tone: "muted", action: "manage" };
  // Paid through Google Play: managed there, except in the App Store build, which names no other
  // store (App Review 2.3.10) and says, as for a Paddle plan, that it is managed where it was started.
  const play = plan.store === "play" && capabilities.purchase !== "appstore";
  // Paid through the App Store: managed there; the server cannot stop or change it.
  const apple = plan.store === "appstore";
  const manage = play ? "manageInPlay" : apple ? "manageInAppStore" : "manage";
  // Until when the signed plan is kept without the server (billing.rs, `offline_until`).
  if (supporter.check_failed) return { status: t("supporter.unchecked", { date: date(plan.offline_until) }), tone: "amber", action: "retry" };
  if (plan.status === "past_due")
    return play
      ? { status: t("supporter.pastDuePlay"), tone: "danger", action: "fixInPlay" }
      : apple
        ? { status: t("supporter.pastDueAppStore"), tone: "danger", action: "fixInAppStore" }
        : { status: t("supporter.pastDue"), tone: "danger", action: "updateCard" };
  if (plan.interval === "lifetime") {
    // Paid once: nothing to manage unless a subscription still renews too.
    if (plan.also_renews)
      return { status: t(play ? "supporter.alsoRenewsPlay" : apple ? (desktopApi ? "supporter.alsoRenewsAppStoreComputer" : "supporter.alsoRenewsAppStore") : "supporter.alsoRenews"), tone: "amber", action: manage };
    // No end, but a license tester's test purchase on Play has its one day.
    const status = plan.valid_until ? t("supporter.paidUntil", { date: date(plan.valid_until) }) : t("supporter.lifetimeLine");
    return { status, tone: "muted", action: "close" };
  }
  if (plan.status === "canceling") return { status: t("supporter.endsOn", { date: date(plan.valid_until!) }), tone: "muted", action: manage };
  return { status: plan.renews_at ? t("supporter.renewsOn", { date: date(plan.renews_at) }) : "", tone: "muted", action: manage };
}

/**
 * The Supporter's plan (sheet 45): its state, its action, «Pay once» where it is offered,
 * and sign out. The plan is asked of the server when it opens and each time the window comes back
 * into focus, as after «Manage».
 */
export function usePlan({ supporter, onClose, onUpgrade }: { supporter: SupporterStatus; onClose: () => void; onUpgrade?: () => void }) {
  const { t, i18n } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const plan = supporter.plan;
  // «Pay once» only for a renewing subscription, only where the build sells through
  // Paddle (a phone's store build does not), never for a plan paid through Google Play (the switch
  // is Paddle's), and only while the server sells them: the prices remembered this week say so,
  // Paddle is asked only without them, and never for a plan that cannot switch (the one-time purchase,
  // canceling, past due).
  const renewing =
    !!(plan?.renews_at && plan.status === "active" && plan.interval !== "lifetime" && plan.store !== "play" && plan.store !== "appstore") && capabilities.purchase === "paddle";
  const { prices } = useSupporterPrices(renewing ? "if_unknown" : "never");
  const offerSwitch = renewing && prices?.lifetime ? onUpgrade : undefined;

  const run = async (action: () => Promise<unknown>, closeAfter = false) => {
    setBusy(true);
    setError(null);
    try {
      await action();
      if (closeAfter) onClose();
    } catch (err) {
      setError(failureText(err, t));
    } finally {
      setBusy(false);
    }
  };

  // The plan as the server has it now: a change or a cancellation in the portal shows here, not
  // only in the last days of the period. Asked when the dialog opens and each time the window
  // comes back into focus, as after «Manage» (the app skips an answer seconds old); a failure says
  // nothing here, the background asks again.
  useEffect(() => {
    const recheck = () => void api.refreshSupporter(true).catch(() => {});
    recheck();
    window.addEventListener("focus", recheck);
    return () => window.removeEventListener("focus", recheck);
  }, []);

  const state = planState(supporter, t, i18n.language);
  const act = (action: PlanAction) => {
    const link = planLink(action);
    if (action === "retry") void run(() => api.refreshSupporter());
    else if (link === "play") void run(() => api.openUrl(PLAY_SUBSCRIPTIONS_URL));
    else if (link === "appstore")
      void run(() => (capabilities.purchase === "appstore" ? api.manageAppStoreSubscriptions() : api.openUrl(APP_STORE_SUBSCRIPTIONS_URL)));
    else if (link === "portal") void run(api.openSupporterPortal);
    else onClose();
  };
  const signOut = () => void run(api.signOutSupporter, true);
  return { ...state, busy, error, setError, offerSwitch, act, signOut };
}

/**
 * One line of the backups perk's destinations (NP-156, NP-155): «Can't reach …» for one out of reach
 * (a bucket says why; a folder the Mac App Store build lost its access to says to add it again), otherwise its path with the last copy, or that none was made there yet; a
 * bucket's last archive comes with its size.
 */
export type FolderLine =
  /** `text` whole; `before` and `after` around the path, so a narrow line cuts the path, never the reason. */
  | { unreachable: true; text: string; before: string; after: string }
  | { unreachable: false; path: string; when: string };
export function folderLine(folder: BackupFolder, t: TFunction, language: string): FolderLine {
  const bucket = folder.kind === "bucket";
  if (folder.unreachable) {
    const reason = bucket ? problemReason(folder.problem, t) : null;
    // A bucket that failed with no reason from the storage failed here: the archive was never made.
    const say = (path: string) =>
      reason
        ? t("supporter.bucket.unreachable", { path, reason })
        : bucket
          ? t("supporter.bucket.notMade", { path })
          : t(folder.no_access ? "supporter.folder.noAccess" : "supporter.folder.unreachable", { path });
    const [before, after = ""] = say("\u0000").split("\u0000");
    return { unreachable: true, text: say(folder.path), before, after };
  }
  if (!folder.last_copy_at) return { unreachable: false, path: folder.path, when: t(bucket ? "supporter.bucket.none" : "supporter.folder.none") };
  const at = copyTime(folder.last_copy_at, t, language, true);
  if (!bucket) return { unreachable: false, path: folder.path, when: t("supporter.folder.last", { when: at }) };
  const last = t("supporter.bucket.last", { when: at });
  // Checked since and nothing new to send: the last archive still holds the library.
  if (folder.checked_at && folder.checked_at > folder.last_copy_at) return { unreachable: false, path: folder.path, when: `${last} · ${t("supporter.bucket.upToDate")}` };
  return { unreachable: false, path: folder.path, when: folder.size === null ? last : `${last} · ${byteSize(folder.size, language)}` };
}

/** The perk's state for tests and styles: the folders' count, or `loading` until the list is known. */
export const foldersState = (folders: BackupFolder[] | null) => (folders ? String(folders.length) : "loading");
