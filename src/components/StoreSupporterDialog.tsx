import { useEffect, useState, type ReactNode } from "react";
import { Check, Folder, Heart, TriangleAlert, UserRound } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { IcloudStatus, PlanInterval, SupporterStatus } from "../types";
import { capabilities } from "../platform/capabilities";
import { api } from "../services/api";
import { storeEntitled } from "../services/readerLook";
import { FoldersRow } from "./FoldersRow";
import { Icon } from "./icons";
import { planName } from "./supporterFlow";
import { PERKS, PlanCard, PricePending, SizingField } from "./supporterParts";
import { PRIVACY_URL, TERMS_URL, playBadge, playPlans, playPriceLine, playUnavailable, takeTurnOnSync, usePlayPurchase } from "./storeFlow";
import { Button } from "./ui/Button";
import { Field, StatePanels } from "./ui/Controls";
import { Dialog } from "./ui/Dialog";

/** What the dialog shows: the steps of the purchase (storeFlow.ts), with those that end it on one layout. */
type View = "plans" | "active" | "email" | "code" | "pending" | "ended" | "suspended";
const VIEWS = ["plans", "active", "email", "code", "pending", "ended", "suspended"] as const;

/**
 * «Support Koona Pin» in the Mac App Store build (`capabilities.purchase` "appstore"): Supporter
 * through StoreKit, the iPhone's steps (src/shell/phone/supporter/SupporterSheet.tsx) in the
 * desktop's dialog, one height for all of them. The plans at the App Store's prices, each with its
 * period; what renews and how to cancel; «Restore purchases», the Terms of Use and the Privacy
 * Policy (App Review 3.1.2). After the App Store's sheet the server's verdict leads on: thanks; the
 * email that claims the purchase and the code sent to it; a purchase waiting for approval; a
 * Supporter buying again; a purchase that belongs to another account; a failure under the plans.
 * What the Apple Account owns already (`store_entitled`) is on without an account: the email only
 * turns on sync (App Review 5.1.1(v)). Nothing names where else Supporter is sold. Where the build
 * has iCloud sync (`capabilities.icloud_sync`) that purchase has it too, set up from here, and so
 * has the backups' list of folders and buckets (`capabilities.folder_picker`); the
 * email is an optional step beside it, for sync through the relay and the verified-author lists.
 */
export function StoreSupporterDialog({
  supporter,
  onClose,
  onSignIn,
  onDelete,
  icloud = null,
  onSync,
}: {
  supporter: SupporterStatus | null;
  /** iCloud sync of the library, where the build has it. */
  icloud?: IcloudStatus | null;
  /** «Set up iCloud sync» and «Manage…»: the Sync dialog instead of this one. */
  onSync?: () => void;
  onClose: () => void;
  /** «I'm already a Supporter»: the sign-in dialog instead of this one. */
  onSignIn: () => void;
  /** Signed in without a plan: «Delete account…» on the account's line. */
  onDelete?: () => void;
}) {
  const { t } = useTranslation();
  // The Apple Account owns Supporter, with no plan here yet: nothing to buy, sync waits for the email.
  const entitled = !supporter?.plan && storeEntitled(supporter);
  const purchase = usePlayPurchase(supporter, "appstore", { overview: entitled, computer: true });
  const { step, setStep, error, busy, offer, offerFailed, askOffer, kept, retry, ask, buy, email, setEmail, claim, code, setCode, verify, resend, wait, anotherEmail, codeReady, suspended, fixPayment, restore } = purchase;
  const [chosen, setChosen] = useState<PlanInterval>("year");
  const [folderError, setFolderError] = useState<string | null>(null);
  // One failure at a time, the last: a purchase asked about since takes the folders' one away.
  useEffect(() => {
    if (busy || error) setFolderError(null);
  }, [busy, error]);
  /**
   * A folder is being added or the storage form is open: what the app learns of the purchase
   * meanwhile waits, and so it does while a folder's failure is said, until the person acts.
   */
  const [folderWork, setFolderWork] = useState(false);
  const plans = playPlans(offer);
  const interval = plans.includes(chosen) ? chosen : (plans[0] ?? "year");
  const view: View = folderWork || folderError
    ? "active"
    : step === "email" || step === "code" || step === "pending"
      ? step
      : step !== "plans" && step !== "suspended"
        ? "ended"
        : suspended
          ? "suspended"
          : entitled
            ? "active"
            : "plans";

  /**
   * «Turn on sync»: the email step of the purchase waiting for one here; signed in already, the
   * purchase asked about again (it binds to this account once the server confirms it); else the
   * sign-in.
   */
  const turnOnSync = () => {
    setFolderError(null);
    if (supporter?.appstore?.state === "email") setStep("email");
    else if (supporter?.email) void ask(true);
    else onSignIn();
  };

  // «Add email…» asked from the Sync dialog (the relay needs the account): once, as this opens.
  useEffect(() => {
    if (takeTurnOnSync() && entitled) turnOnSync();
  }, []);
  /** iCloud sync is this purchase's own: the email is only an optional step beside it. */
  const withIcloud = capabilities.icloud_sync && !!onSync;

  /** «Restore purchases», the Terms of Use and the Privacy Policy, quietly under the terms. */
  const links = (sizing: boolean) => (
    <p className="mt-2.5 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs leading-[17px] text-muted" data-store-links={sizing ? undefined : true}>
      <button type="button" disabled={busy} onClick={() => void restore()} className="font-medium hover:text-ink">
        {t("phone.supporter.appstore.restore")}
      </button>
      <span aria-hidden>·</span>
      <button type="button" onClick={() => void api.openUrl(TERMS_URL)} className="font-medium hover:text-ink">
        {t("phone.supporter.appstore.terms")}
      </button>
      <span aria-hidden>·</span>
      <button type="button" onClick={() => void api.openUrl(PRIVACY_URL)} className="font-medium hover:text-ink">
        {t("phone.supporter.appstore.privacy")}
      </button>
    </p>
  );

  /**
   * The footer's left: «I'm already a Supporter» signed out; signed in without a plan (or with a
   * deletion sent and not answered), the account and deleting it, quietly.
   */
  const who = supporter?.email ?? supporter?.deletion_pending ?? null;
  const account = (sizing: boolean) =>
    who && onDelete ? (
      <p className="mr-auto flex min-w-0 items-center gap-1.5 text-xs leading-[17px] text-muted" data-account-line={sizing ? undefined : true}>
        <span className="truncate" title={who}>
          {supporter?.email ? t("deleteAccount.signedInAs", { email: supporter.email }) : t("deleteAccount.unknownTitle")}
        </span>
        <span aria-hidden>·</span>
        <button type="button" onClick={onDelete} className="shrink-0 font-medium hover:text-ink">
          {t("deleteAccount.open")}
        </button>
      </p>
    ) : (
      <button type="button" onClick={onSignIn} className="mr-auto text-sm font-medium text-accent hover:underline">
        {t("plan.already")}
      </button>
    );

  /** A failure of the purchase: kept after a payment it is a notice, not an alarm. */
  const failureNote = (text: string | null, sizing: boolean) =>
    text && (
      <Note tone={kept && !sizing ? "amber" : "danger"} role={sizing ? undefined : "alert"}>
        {text}
      </Note>
    );

  const plansPanel = (sizing: boolean) => {
    // The sizing copy has the plans with a short failure under them: a purchase kept takes the
    // plans' place instead (nothing is bought meanwhile), so its longer words need no room of their own.
    const failure = sizing ? t("phone.supporter.appstore.nothingToRestore") : error;
    const unavailable = !sizing && playUnavailable(offer);
    const noPrices = !sizing && offerFailed && !offer;
    const owned = !sizing && !!supporter?.plan;
    const waiting = !sizing && kept && !owned;
    const selling = !owned && !unavailable && !noPrices && !waiting;
    const action = t(interval === "lifetime" ? "phone.supporter.play.buy" : "phone.supporter.play.subscribe");
    return (
      // In a window lower than the dialog the words above scroll and the footer stays: the button
      // that buys is never out of sight.
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="-mx-1 min-h-0 flex-1 overflow-y-auto px-1 pb-px" data-store-plans={sizing ? undefined : true}>
          <p className="text-sm text-muted">{t("supporter.appstore.intro")}</p>
          <ul className="mt-2.5 flex flex-col gap-1.5 text-sm">
            {PERKS.map((perk) => (
              <li key={perk} className="flex items-start gap-2">
                <Icon icon={Check} className="mt-px shrink-0 text-accent" />
                {t(`supporter.perks.${perk}`)}
              </li>
            ))}
          </ul>
          {owned ? (
            // A Supporter already, through any channel: nothing to buy twice.
            <Note tone="amber" role="status" title={t("phone.supporter.play.alreadyTitle")} className="mt-5">
              {t("phone.supporter.managed")}
            </Note>
          ) : waiting ? (
            // Paid, perhaps, and not confirmed yet: buying again would charge twice, so the plans give
            // way to what happened; «Try again» asks the server, never the App Store's sheet.
            <Note tone="amber" role="alert" className="mt-5">
              {error}
            </Note>
          ) : unavailable ? (
            <Note tone="amber" role="status" className="mt-5">
              {error ?? t("supporter.appstore.notAvailable")}
            </Note>
          ) : noPrices ? (
            // One note at a time: what «Restore purchases» answered takes the words' place; the prices can still be asked for.
            <Note
              tone="danger"
              role="alert"
              className="mt-5"
              action={
                <button type="button" onClick={askOffer} className="shrink-0 font-medium underline-offset-2 hover:underline">
                  {t("common.retry")}
                </button>
              }
            >
              {error ?? t("phone.supporter.appstore.offerFailed")}
            </Note>
          ) : (
            <div role="radiogroup" aria-label={sizing ? undefined : t("supporter.plan")} aria-busy={!offer || undefined} className="mt-5 grid grid-cols-2 gap-3">
              {(sizing ? (["year", "month", "lifetime"] as const) : plans).map((value) => {
                const price = offer?.[value];
                return (
                  <PlanCard
                    key={value}
                    wide={value === "lifetime"}
                    checked={interval === value}
                    onSelect={() => setChosen(value)}
                    name={planName(value, t)}
                    price={price ? playPriceLine(value, price, t) : <PricePending />}
                    badge={playBadge(value, offer, t)}
                  />
                );
              })}
            </div>
          )}
          {failure && !waiting && !unavailable && !noPrices
            ? failureNote(failure, sizing)
            : supporter?.plan_unknown &&
              supporter.email &&
              selling && (
                // Signed in, but the plan could not be checked: a Supporter must not buy it twice.
                <Note tone="amber" role="status">
                  {t("supporter.planUnknownNotice", { email: supporter.email })}
                </Note>
              )}
          {/* What renews and how to cancel stays in sight whatever else is said (App Review 3.1.2). */}
          {(selling || sizing) && (
            <p className="mt-3 text-xs leading-[17px] text-muted" data-store-terms={sizing ? undefined : true}>
              {t("supporter.appstore.renews")} {(sizing || offer?.lifetime) && t("phone.supporter.play.once")}
            </p>
          )}
          {links(sizing)}
        </div>
        <footer className="flex items-center justify-end gap-2 pt-5">
          {account(sizing)}
          <Button variant="outline" size="lg" onClick={onClose}>
            {t(selling ? "supporter.notNow" : "common.close")}
          </Button>
          {waiting ? (
            // A paid purchase not confirmed yet: the server is asked again, never the App Store's
            // sheet — buying again would charge twice.
            <Button variant="primary" size="lg" disabled={busy} onClick={() => void retry()}>
              {t("common.retry")}
            </Button>
          ) : (
            selling && (
              <Button variant="primary" size="lg" autoFocus disabled={busy || !offer?.[interval]} onClick={() => void buy(interval)}>
                {action}
              </Button>
            )
          )}
        </footer>
      </div>
    );
  };

  // Owned by this Apple Account, no account here: Paper, Sepia and the heart are on already, and
  // iCloud sync and the backup folders where the build has them. The email is offered beside them,
  // never asked for. In a window lower than the dialog the words scroll and the footer stays.
  const activePanel = (sizing: boolean) => (
    <div className="flex min-h-0 flex-1 flex-col" data-store-active={sizing ? undefined : withIcloud ? "icloud" : "email"}>
      <div className="-mx-1 flex min-h-0 flex-1 flex-col overflow-y-auto px-1 pb-px">
        <div className="flex flex-col items-center text-center">
          <HeartWell />
          <p className="mt-4 text-[15px] leading-5 font-semibold text-ink">{t("supporter.appstore.activeTitle")}</p>
          <p className="mt-1.5 max-w-[400px] text-sm text-muted">{t(withIcloud ? "icloud.supporter.activeText" : "supporter.appstore.activeText")}</p>
        </div>
        {capabilities.folder_picker &&
          (sizing ? (
            <div className="mt-4 h-[127px]" />
          ) : (
            <div className="mt-4 flex shrink-0 items-start gap-3">
              <Icon icon={Folder} className="mt-0.5 shrink-0 text-icon" />
              <FoldersRow onError={setFolderError} onWork={setFolderWork} />
            </div>
          ))}
        {withIcloud && (
          <div className="mt-4 flex items-center gap-3 rounded-lg border border-border px-3 py-2.5" data-add-email={sizing ? undefined : true}>
            <span className="min-w-0 flex-1 text-xs leading-4">
              <span className="block font-medium">{t("icloud.supporter.emailTitle")}</span>
              <span className="mt-0.5 block text-muted">{t("icloud.supporter.emailAdds")}</span>
            </span>
            <Button variant="outline" disabled={busy} onClick={turnOnSync}>
              {t("icloud.supporter.addEmail")}
            </Button>
          </div>
        )}
        <div className="mt-auto pt-3">
          {links(sizing)}
        </div>
      </div>
      {/* Under what scrolls: whole in the lowest window too. */}
      {!sizing && (folderError || error) && (
        <div className="shrink-0">{folderError ? <Note tone="danger" role="alert">{folderError}</Note> : failureNote(error, false)}</div>
      )}
      <footer className="flex items-center justify-end gap-2 pt-5">
        {who && onDelete && account(sizing)}
        <Button variant="outline" size="lg" onClick={onClose}>
          {t("common.close")}
        </Button>
        {withIcloud && !kept ? (
          <Button variant="primary" size="lg" autoFocus onClick={onSync}>
            {t(icloud?.enabled ? "icloud.supporter.manage" : "icloud.supporter.setUp")}
          </Button>
        ) : (
          <Button variant="primary" size="lg" autoFocus disabled={busy} onClick={kept ? () => void retry() : turnOnSync}>
            {t(kept ? "common.retry" : "phone.supporter.appstore.turnOnSync")}
          </Button>
        )}
      </footer>
    </div>
  );

  // The email that claims the purchase. Owned already, the perks are on: the email is optional.
  const emailPanel = (sizing: boolean) => {
    const failure = sizing ? t("errors.detail.invalid_email") : error;
    return (
      <form
        className="flex flex-1 flex-col"
        onSubmit={(e) => {
          e.preventDefault();
          void claim();
        }}
      >
        <p className="text-sm text-muted">{t(sizing || entitled ? (withIcloud ? "icloud.supporter.emailStep" : "supporter.appstore.emailOptional") : "phone.supporter.appstore.emailText")}</p>
        <div className="mt-4">
          {sizing ? (
            <SizingField label={t("supporter.email")} note={failure} />
          ) : (
            <Field label={t("supporter.email")} error={failure ?? undefined}>
              {(id, describedBy) => (
                <input id={id} aria-describedby={describedBy} type="email" autoComplete="email" autoFocus value={email} onChange={(e) => setEmail(e.target.value)} className="field" />
              )}
            </Field>
          )}
        </div>
        <footer className="mt-auto flex justify-end gap-2 pt-5">
          <Button variant="outline" size="lg" type="button" onClick={onClose}>
            {t("supporter.notNow")}
          </Button>
          <Button variant="primary" size="lg" type="submit" disabled={busy || !email.trim()}>
            {t("supporter.sendCode")}
          </Button>
        </footer>
      </form>
    );
  };

  const codePanel = (sizing: boolean) => {
    const failure = sizing ? t("errors.detail.wrong_code") : error;
    return (
      <form
        className="flex flex-1 flex-col"
        onSubmit={(e) => {
          e.preventDefault();
          void verify();
        }}
      >
        <p className="text-sm text-muted">{t("phone.supporter.play.codeText", { email: sizing ? "someone.with.a.long.address@example.com" : email.trim() })}</p>
        <div className="mt-4">
          {sizing ? (
            <SizingField label={t("supporter.code")} note={failure} />
          ) : (
            <Field label={t("supporter.code")} error={failure ?? undefined}>
              {(id, describedBy) => (
                <input
                  id={id}
                  aria-describedby={describedBy}
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  autoFocus
                  maxLength={7}
                  style={{ width: 180 }}
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  className={`field text-[15px] font-medium tracking-[2px] ${failure ? "border-danger" : ""}`}
                />
              )}
            </Field>
          )}
        </div>
        <p className="mt-3 flex gap-2 text-sm">
          {wait > 0 ? (
            <span className="text-subtle">{t("supporter.sendAgainIn", { time: `0:${String(wait).padStart(2, "0")}` })}</span>
          ) : (
            <button type="button" disabled={busy} onClick={() => void resend()} className="font-medium text-accent hover:underline">
              {t("supporter.sendAgain")}
            </button>
          )}
          <span aria-hidden className="text-subtle">
            ·
          </span>
          <button type="button" onClick={anotherEmail} className="font-medium text-accent hover:underline">
            {t("supporter.anotherEmail")}
          </button>
        </p>
        <footer className="mt-auto flex justify-end gap-2 pt-5">
          <Button variant="outline" size="lg" type="button" onClick={anotherEmail}>
            {t("supporter.back")}
          </Button>
          <Button variant="primary" size="lg" type="submit" disabled={busy || !codeReady}>
            {t("supporter.signIn")}
          </Button>
        </footer>
      </form>
    );
  };

  // Ask to Buy, or a payment that takes its time: the app finishes it by itself.
  const pendingPanel = () => (
    <div className="flex flex-1 flex-col">
      <p className="text-sm text-muted">{t("phone.supporter.appstore.pendingText")}</p>
      <div className="mt-4 flex items-center gap-2.5 rounded-lg bg-secondary px-4 py-3 text-sm">
        <span aria-hidden className="size-3.5 shrink-0 animate-spin rounded-full border-[1.5px] border-line border-t-accent dark:border-border dark:border-t-accent" />
        <span role="status" className="flex-1">
          {t("phone.supporter.appstore.pending")}
        </span>
      </div>
      <footer className="mt-auto flex justify-end gap-2 pt-5">
        <Button variant="outline" size="lg" autoFocus onClick={onClose}>
          {t("common.close")}
        </Button>
      </footer>
    </div>
  );

  // How the purchase ended: thanks, a Supporter already, or an account to sign in to.
  const endings = {
    paid: { title: t("supporter.thanksTitle"), text: t("phone.supporter.play.thanksText", { email: supporter?.email ?? email.trim() }) },
    alreadySupporter: { title: t("phone.supporter.play.alreadyTitle"), text: t("phone.supporter.appstore.alreadyText") },
    otherAccount: { title: t("phone.supporter.play.otherTitle"), text: t("phone.supporter.appstore.otherText") },
    owner: { title: t("phone.supporter.play.ownerTitle"), text: t("phone.supporter.appstore.ownerText") },
  };
  const ending = step in endings ? (step as keyof typeof endings) : "paid";
  const endedPanel = (sizing: boolean) => {
    const toSignIn = !sizing && (ending === "otherAccount" || ending === "owner");
    return (
      <div className="flex flex-1 flex-col items-center text-center" data-store-step={sizing ? undefined : ending}>
        {toSignIn ? (
          <span className="mt-2 flex size-14 items-center justify-center rounded-full bg-secondary text-icon">
            <UserRound size={24} strokeWidth={1.5} aria-hidden />
          </span>
        ) : (
          <HeartWell />
        )}
        <p className="mt-4 max-w-[400px] text-sm text-muted">{sizing ? endings.alreadySupporter.text : endings[ending].text}</p>
        <footer className="mt-auto flex w-full justify-end gap-2 pt-5">
          {toSignIn ? (
            <>
              <Button variant="outline" size="lg" onClick={onClose}>
                {t("supporter.notNow")}
              </Button>
              <Button variant="primary" size="lg" autoFocus onClick={onSignIn}>
                {t("supporter.signIn")}
              </Button>
            </>
          ) : (
            <Button variant="primary" size="lg" autoFocus onClick={onClose}>
              {t("supporter.done")}
            </Button>
          )}
        </footer>
      </div>
    );
  };

  // The subscription is in billing retry: its payment is fixed in the App Store, not bought again.
  const suspendedPanel = (sizing: boolean) => (
    <div className="flex flex-1 flex-col">
      <p className="text-sm text-muted">{t("phone.supporter.appstore.suspendedText")}</p>
      <p className="mt-3 text-xs leading-[17px] text-muted">{t("supporter.appstore.suspendedTerms")}</p>
      {!sizing && failureNote(error, false)}
      {!sizing && <div className="mt-1">{links(false)}</div>}
      <footer className="mt-auto flex items-center justify-end gap-2 pt-5">
        <Button variant="outline" size="lg" onClick={onClose}>
          {t("common.close")}
        </Button>
        <Button variant="primary" size="lg" autoFocus disabled={busy} onClick={() => void fixPayment()}>
          {t("plan.fixInAppStore")} ↗
        </Button>
      </footer>
    </div>
  );

  const title = {
    plans: t("supporter.title"),
    active: "Supporter",
    email: t(entitled ? (withIcloud ? "icloud.supporter.emailTitle" : "phone.supporter.appstore.unlockedTitle") : "phone.supporter.play.emailTitle"),
    code: t("supporter.codeTitle"),
    pending: t("phone.supporter.play.pendingTitle"),
    ended: endings[ending].title,
    suspended: t("phone.supporter.play.suspendedTitle"),
  }[view];
  return (
    <Dialog title={title} onClose={onClose} width={480}>
      <StatePanels value={view} states={VIEWS}>
        {(state, sizing) =>
          state === "plans"
            ? plansPanel(sizing)
            : state === "active"
              ? activePanel(sizing)
              : state === "email"
                ? emailPanel(sizing)
                : state === "code"
                  ? codePanel(sizing)
                  : state === "pending"
                    ? pendingPanel()
                    : state === "ended"
                      ? endedPanel(sizing)
                      : suspendedPanel(sizing)
        }
      </StatePanels>
    </Dialog>
  );
}

/** The heart of thanks, as the Paddle dialog draws it. */
function HeartWell() {
  return (
    <span className="mt-2 flex size-14 items-center justify-center rounded-full bg-season-soft text-season">
      <Heart size={24} fill="currentColor" aria-hidden />
    </span>
  );
}

/** A notice in the dialog's width: what went wrong (danger) or what to know before going on (amber). */
function Note({
  tone,
  role,
  title,
  action,
  className = "mt-3",
  children,
}: {
  tone: "danger" | "amber";
  role?: "alert" | "status";
  title?: string;
  action?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <p
      role={role}
      className={`${className} flex gap-2 rounded-lg px-3 py-2.5 text-xs leading-[17px] ${tone === "danger" ? "bg-danger-soft text-on-danger-soft" : "bg-amber-soft text-on-amber-soft"}`}
    >
      <Icon icon={TriangleAlert} size={14} className="mt-px shrink-0" />
      <span className="min-w-0 flex-1">
        {title && <span className="block font-semibold">{title}</span>}
        {children}
      </span>
      {action}
    </p>
  );
}
