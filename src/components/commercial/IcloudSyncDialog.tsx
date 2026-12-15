// Koona Pin Commercial License (LICENSE-COMMERCIAL.md, see NOTICE.md in `commercial`).
import { useEffect, useRef, useState, type ComponentProps, type KeyboardEvent, type ReactNode } from "react";
import { Check, Cloud, RefreshCw, TriangleAlert } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { Bookmark, IcloudAnswer, IcloudLibrary, IcloudStatus, SupporterStatus, SyncStatus } from "../../types";
import { capabilities } from "../../platform/capabilities";
import { api } from "../../services/api";
import { describeError } from "../../services/errors";
import { Icon } from "../icons";
import { Button } from "../ui/Button";
import { Dot, StatePanels } from "../ui/Controls";
import { Dialog } from "../ui/Dialog";
import { HelpLink } from "../ui/HelpLink";
import { SyncDialog, toneColor } from "./SyncDialog";
import { icloudBanners, icloudBlocked, icloudRows, libraryLabel, refusalText, syncMode, type IcloudAction, type IcloudBanner } from "./icloudText";
import { detailTime, syncPrompt, type SyncTone } from "./syncText";

type RelayProps = ComponentProps<typeof SyncDialog>;

/**
 * The Sync surface of both shells. Where the build has iCloud sync (`capabilities.icloud_sync`,
 * the App Store builds) a library syncs through iCloud or through the relay, never both: this
 * shows the choice between them, iCloud's own dialog, or the relay's. Everywhere else it is the
 * relay's dialog, unchanged.
 */
export function SyncSurface({
  icloud,
  onIcloud,
  supporter,
  onAddEmail,
  onShowBookmark,
  status,
  ...rest
}: Omit<RelayProps, "status"> & {
  /** The relay's sync as the app keeps it; null until it answers, or where it cannot be asked. */
  status: SyncStatus | null;
  /** iCloud sync as the app keeps it; null where the build has none. */
  icloud: IcloudStatus | null;
  onIcloud: (status: IcloudStatus) => void;
  supporter: SupporterStatus | null;
  /** «Add email…»: the optional step that links an App Store purchase to an account. */
  onAddEmail: () => void;
  /** «Show» of a note too large to sync: the bookmark, opened to edit. */
  onShowBookmark: (bookmark: Bookmark) => void;
}) {
  // The relay's dialog, asked for from the choice or from «Manage relay sync».
  const [relayOpen, setRelayOpen] = useState(false);
  const relayOn = !!status && status.enabled && status.phase.state !== "off";
  // The relay turned off from its own dialog: the choice of how to sync is back.
  const wasOn = useRef(relayOn);
  useEffect(() => {
    if (wasOn.current && !relayOn) setRelayOpen(false);
    wasOn.current = relayOn;
  }, [relayOn]);
  // iCloud's status not known yet (it failed at start, or has not answered): asked for here, so
  // the build's own sync is never passed over for the relay's dialog.
  const { t } = useTranslation();
  // A computer to approve, or the main computer asked for, when the dialog opens: the relay's own
  // screen, whatever else is on, once a prompt, and the relay's dialog from then until it closes
  // (what follows the answer is its to show). Opened again while the prompt still waits, the
  // dialog is iCloud's, which says the relay is on too and leads to it. Asked while iCloud's
  // dialog is open (a command may be under way), it waits for that dialog to close.
  const untaken = () => {
    const prompt = syncPrompt(status);
    return prompt && prompt !== promptShown ? prompt : null;
  };
  const [promptHere, setPromptHere] = useState(untaken);
  useEffect(() => {
    if (promptHere) promptShown = promptHere;
  }, [promptHere]);
  const waiting = capabilities.icloud_sync && !icloud;
  const onIcloudRef = useRef(onIcloud);
  onIcloudRef.current = onIcloud;
  // The status could not be read: said, with a way to ask again, never an open surface with nothing in it.
  const [unread, setUnread] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [asking, setAsking] = useState(false);
  useEffect(() => {
    if (!waiting) return;
    let alive = true;
    // Asked again from the dialog that said so: it stays, its button busy, until the answer.
    setAsking(true);
    void api
      .getIcloudStatus()
      .then((answer) => alive && onIcloudRef.current(answer))
      .catch(() => alive && setUnread(true))
      .finally(() => alive && setAsking(false));
    return () => {
      alive = false;
    };
  }, [waiting, attempt]);
  const relay = status ? <SyncDialog {...rest} status={status} /> : null;
  if (!capabilities.icloud_sync) return relay;
  if (!icloud) {
    if (!unread) return null;
    return (
      <Dialog title={t("sync.title")} onClose={rest.onClose} width={480}>
        <div className="flex flex-1 flex-col" data-icloud-view="unread">
          <p role="alert" className="mb-5 text-sm leading-[18px]">
            {t("icloud.refused.failed")}
          </p>
          <Footer>
            <Button variant="outline" size="lg" onClick={rest.onClose}>
              {t("common.close")}
            </Button>
            <Button variant="primary" size="lg" autoFocus disabled={asking} onClick={() => setAttempt((n) => n + 1)}>
              {t("common.retry")}
            </Button>
          </Footer>
        </div>
      </Dialog>
    );
  }
  const mode = syncMode(icloud, relayOn);
  if ((mode === "relay" || relayOpen || promptHere) && relay) return relay;
  // Closing iCloud's dialog over a prompt nobody saw yet: the relay's screen comes instead.
  const close = () => {
    const prompt = untaken();
    if (prompt) setPromptHere(prompt);
    else rest.onClose();
  };
  return (
    <IcloudDialog
      status={icloud}
      onStatus={onIcloud}
      relayAvailable={!!status?.available}
      relayOn={relayOn}
      hasAccount={!!supporter?.plan}
      entitled={!!supporter?.store_entitled}
      onRelay={() => setRelayOpen(true)}
      onAddEmail={onAddEmail}
      onShowBookmark={onShowBookmark}
      onClose={close}
      onOpen={rest.onOpen}
      onUpdate={rest.onUpdate}
      onSupporter={rest.onRenew}
    />
  );
}

/** The relay's prompt last answered with its own screen (`syncPrompt`): once a prompt, not every opening. */
let promptShown: string | null = null;

/** A step the person opened over what the status shows: the choice while off, the overview while on. */
type Step = "looking" | "libraries" | "turnOff" | "delete";
type View = "mode" | Step | "overview";
const VIEWS = ["mode", "looking", "libraries", "overview", "turnOff", "delete"] as const;
/** What stays in the dialog after a command: words, and at most one way out. */
type Trouble = { text: string; action?: { label: string; run: () => void }; code?: string | null };

const BANNER_CLASS: Record<SyncTone, { box: string; icon: string; action: string; bar: string }> = {
  ok: { box: "bg-accent-soft text-ink", icon: "text-accent", action: "text-accent", bar: "" },
  warn: { box: "bg-amber-soft text-on-amber-soft", icon: "text-amber", action: "text-on-amber-soft underline decoration-amber underline-offset-2", bar: "" },
  sync: { box: "bg-update-soft text-on-update-soft", icon: "text-update", action: "text-update", bar: "bg-update" },
};

/**
 * iCloud sync: the choice of how the library syncs, turning it on (a library of the account to
 * join, or a new one), the overview with every pause and notice, and turning it off, keeping the
 * iCloud copy or deleting it. One dialog of one height for all of them.
 */
function IcloudDialog({
  status,
  onStatus,
  relayAvailable,
  relayOn,
  hasAccount,
  entitled,
  onRelay,
  onAddEmail,
  onShowBookmark,
  onClose,
  onOpen,
  onUpdate,
  onSupporter,
}: {
  status: IcloudStatus;
  onStatus: (status: IcloudStatus) => void;
  /** The build has a relay: the choice offers it. */
  relayAvailable: boolean;
  /** The relay's sync is on too, which one library should not have: said, with the way to its dialog. */
  relayOn: boolean;
  /** An account with a plan: the relay can be set up at once. */
  hasAccount: boolean;
  /** The App Store purchase alone: the relay first needs the email that makes the account. */
  entitled: boolean;
  onRelay: () => void;
  onAddEmail: () => void;
  onShowBookmark: (bookmark: Bookmark) => void;
  onClose: () => void;
  onOpen: (url: string) => void;
  onUpdate: () => void;
  onSupporter: () => void;
}) {
  const { t, i18n } = useTranslation();
  const [step, setStep] = useState<Step | null>(null);
  const [busy, setBusy] = useState(false);
  const [trouble, setTrouble] = useState<Trouble | null>(null);
  const [mode, setMode] = useState<"icloud" | "relay">("icloud");
  const [libraries, setLibraries] = useState<IcloudLibrary[]>([]);
  /** A library's zone to join, "" for a new one; null until the person chooses among several. */
  const [choice, setChoice] = useState<string | null>(null);
  const [deleteCopy, setDeleteCopy] = useState(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  // The bookmarks whose notes are too large to sync, to name them.
  const [large, setLarge] = useState<Bookmark[]>([]);
  const largeKey = status.too_large.join(" ");
  useEffect(() => {
    if (!largeKey) return setLarge([]);
    let live = true;
    void api
      .getBookmarksByUid(largeKey.split(" "))
      .then((found) => live && setLarge(found))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [largeKey]);

  // Turning off: a copy that is gone has nothing to delete; one out of reach cannot be deleted from here.
  const copyGone = status.pause === "zone_deleted" || status.pause === "zone_purged";
  const outOfReach = status.pause === "account_switched" ? "icloud.off.otherAccount" : status.pause === "signed_out" ? "icloud.off.signedOut" : null;
  // Chosen, and still possible: the status may change under an open dialog.
  const removing = deleteCopy && !copyGone && !outOfReach;
  const cannotRemove = copyGone || !!outOfReach;
  useEffect(() => {
    if (!cannotRemove) return;
    // Not to come back by itself when the pause clears: the choice is made again.
    setDeleteCopy(false);
    setStep((now) => (now === "delete" ? "turnOff" : now));
  }, [cannotRemove]);
  const view: View = (step === "delete" && !removing ? "turnOff" : step) ?? (status.enabled ? "overview" : "mode");
  const say = (text: string | null, action?: Trouble["action"]) => setTrouble(text ? { text, action } : null);
  /** Why a command did nothing, with the way out where there is one. */
  const refused = (answer: { refused: IcloudAnswer["refused"]; code: string | null }) => {
    if (!answer.refused) return;
    const text = refusalText(answer.refused, answer.code, t);
    if (answer.refused === "not_supporter") say(text, { label: t("icloud.action.supporter"), run: onSupporter });
    else if (answer.refused === "relay_sync_on") say(text, { label: t("icloud.action.manageRelay"), run: onRelay });
    else setTrouble(text ? { text, code: answer.code } : null);
  };
  /** Runs a command; a failure of the call itself stays in the dialog. */
  const run = async <T,>(action: () => Promise<T>): Promise<T | null> => {
    setBusy(true);
    setTrouble(null);
    try {
      return await action();
    } catch (err) {
      if (alive.current) say(describeError(err));
      return null;
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  /** «Turn on»: a new library, or joined with `zone`. */
  const enable = async (zone?: string) => {
    const answer = await run(() => api.enableIcloudSync(zone));
    if (!answer || !alive.current) return setStep((now) => (now === "looking" ? null : now));
    onStatus(answer.status);
    if (answer.refused === "no_such_library") {
      // Gone since the list was read: the list again, with the reason. A new library is never
      // started in its place unasked: with nothing left to join, the person is back where they chose.
      await look(false);
      say(refusalText("no_such_library", null, t));
      return;
    }
    if (answer.refused && answer.refused !== "already_on") {
      setStep((now) => (now === "looking" ? null : now));
      return refused(answer);
    }
    setStep(null);
  };
  /** The libraries already in the account, asked once: none turns sync on at once, else the choice. */
  const look = async (turnOnIfNone = true) => {
    setStep("looking");
    const answer = await run(() => api.getIcloudLibraries());
    if (!alive.current) return;
    if (!answer || answer.refused) {
      setStep(null);
      if (answer) refused(answer);
      return;
    }
    const joinable = answer.libraries.filter((library) => !library.current);
    if (joinable.length === 0) return turnOnIfNone ? enable() : setStep(null);
    setLibraries(joinable);
    // One library is the usual second device: joining is preselected. Several are the person's call.
    setChoice(joinable.length === 1 ? joinable[0].zone : null);
    setStep("libraries");
  };
  const syncNow = async () => {
    const answer = await run(api.icloudSyncNow);
    if (!answer || !alive.current) return;
    onStatus(answer.status);
    refused(answer);
  };
  const turnOff = async (remove: boolean) => {
    const answer = await run(() => api.disableIcloudSync(remove));
    if (!answer || !alive.current) return;
    onStatus(answer.status);
    if (answer.refused === "off") return setStep(null);
    if (answer.refused) {
      // The copy could not be deleted: sync is still on, and both ways on are offered again.
      setStep("turnOff");
      return remove && answer.refused === "failed" ? say(t("icloud.off.deleteFailed")) : refused(answer);
    }
    setStep(null);
  };
  const openTurnOff = () => {
    setTrouble(null);
    setDeleteCopy(false);
    setStep("turnOff");
  };
  const act = (kind: IcloudAction) => {
    if (kind === "retry") void syncNow();
    else if (kind === "update") onUpdate();
    else if (kind === "supporter") onSupporter();
    else if (kind === "useAccount" || kind === "turnOnAgain") void look();
    else if (kind === "turnOff") openTurnOff();
    else if (kind === "manageRelay") onRelay();
    else if (kind === "show" && large[0]) onShowBookmark(large[0]);
  };
  const back = () => {
    setTrouble(null);
    setStep(null);
  };

  const note = (sizing: boolean, standIn: string) => (sizing ? <TroubleNote trouble={{ text: standIn }} /> : <TroubleNote trouble={trouble} />);

  // How the library syncs: iCloud, or the relay where the build has one.
  const relayNeedsEmail = !hasAccount;
  const modePanel = (sizing: boolean) => (
    <div className="flex flex-1 flex-col" data-icloud-view={sizing ? undefined : "mode"}>
      <p className="text-sm leading-[18px]">{t(relayAvailable ? "icloud.mode.lead" : "icloud.mode.leadOnly")}</p>
      <Choices label={sizing ? undefined : t("icloud.mode.group")}>
        <Choice checked={mode === "icloud" || !relayAvailable} onSelect={() => setMode("icloud")} title={t("icloud.name")} hint={t("icloud.mode.icloudHint")} value="icloud" />
        {relayAvailable && (
          <Choice
            checked={mode === "relay"}
            onSelect={() => setMode("relay")}
            title={t("icloud.mode.relay")}
            hint={t("icloud.mode.relayHint")}
            more={(sizing || (mode === "relay" && relayNeedsEmail)) && t(sizing || entitled ? "icloud.mode.relayNeedsEmail" : "sync.withSupporter")}
            value="relay"
          />
        )}
      </Choices>
      {note(sizing, t("icloud.refused.failed"))}
      <Footer>
        <Button variant="outline" size="lg" onClick={onClose}>
          {t("common.cancel")}
        </Button>
        {mode === "relay" && relayAvailable && !sizing ? (
          <Button variant="primary" size="lg" onClick={relayNeedsEmail ? (entitled ? onAddEmail : onSupporter) : onRelay}>
            {t(relayNeedsEmail ? (entitled ? "icloud.mode.addEmail" : "icloud.action.supporter") : "icloud.mode.continue")}
          </Button>
        ) : (
          <Button variant="primary" size="lg" autoFocus disabled={busy} onClick={() => void look()}>
            {t(relayAvailable ? "icloud.mode.continue" : "icloud.setup.turnOn")}
          </Button>
        )}
      </Footer>
    </div>
  );

  const lookingPanel = () => (
    <div className="flex flex-1 flex-col" data-icloud-view="looking">
      <div role="status" className="flex flex-1 items-center justify-center gap-2.5 text-sm text-muted">
        <Spinner />
        {t("icloud.setup.looking")}
      </div>
      <Footer>
        <Button variant="outline" size="lg" onClick={onClose}>
          {t("common.cancel")}
        </Button>
      </Footer>
    </div>
  );

  // The account has a library already: join one (the oldest first) or start a new one.
  const librariesPanel = (sizing: boolean) => {
    const listed = sizing ? [] : libraries;
    return (
      <div className="flex min-h-0 flex-1 flex-col" data-icloud-view={sizing ? undefined : "libraries"}>
        <div className="-m-1 flex min-h-0 flex-1 flex-col overflow-y-auto p-1">
          <p className="text-sm leading-[18px]">{t("icloud.setup.found")}</p>
          <Choices label={sizing ? undefined : t("icloud.setup.group")}>
            {listed.map((library) => (
              <Choice key={library.zone} checked={choice === library.zone} onSelect={() => setChoice(library.zone)} title={libraryLabel(library, t, i18n.language)} value={library.zone} />
            ))}
            {sizing && <Choice checked title={t("icloud.setup.joinUndated")} value="sizing" />}
            <Choice checked={choice === ""} onSelect={() => setChoice("")} title={t("icloud.setup.fresh")} value="new" />
          </Choices>
          {/* What the answer means, once for all of them: every card stays one line. */}
          <p className="mt-3 text-xs leading-4 text-muted" data-icloud-meaning={sizing ? undefined : choice === "" ? "new" : "join"}>
            {t(choice === "" && !sizing ? "icloud.setup.freshHint" : "icloud.setup.joinHint")}
          </p>
          {note(sizing, t("icloud.refused.no_such_library"))}
        </div>
        <Footer>
          <Button variant="outline" size="lg" disabled={busy} onClick={back}>
            {t("supporter.back")}
          </Button>
          <Button variant="primary" size="lg" disabled={busy || choice === null} onClick={() => void enable(choice || undefined)}>
            {t(choice === "" ? "icloud.setup.freshAction" : "icloud.setup.joinAction")}
          </Button>
        </Footer>
      </div>
    );
  };

  // On: what sync is doing, what waits, and the ways to turn it off.
  const overviewPanel = (sizing: boolean) => {
    const banners = sizing ? [] : icloudBanners(status, large.map((bookmark) => bookmark.title), t, i18n.language, undefined, relayOn);
    // The sizing copy has every row, whatever waits now: the height never follows the counts.
    const counted = sizing ? { ...status, last_sync_at: null, unsent: 1, inbox: 1, kept: 1 } : status;
    const rows = icloudRows(counted, t, i18n.language, (iso) => detailTime(iso, t, i18n.language));
    const waits = status.phase === "syncing" || status.phase === "paused";
    return (
      <div className="flex min-h-0 flex-1 flex-col" data-icloud-view={sizing ? undefined : "overview"} data-icloud-phase={sizing ? undefined : status.phase}>
        <div className="icloud-more -m-1 flex min-h-0 flex-1 flex-col overflow-x-hidden overflow-y-auto p-1">
          <div className="flex flex-col gap-2">
            {banners.map((banner) => (
              <BannerView key={banner.id} banner={banner} busy={busy} onAction={act} />
            ))}
            {/* Room for the status and one thing to tell, with its answers; more of them scroll. */}
            {sizing && <BannerView sizing banner={{ id: "sizing", tone: "ok", title: t("icloud.status.on"), actions: [] }} busy onAction={() => {}} />}
            {sizing && (
              <BannerView
                sizing
                banner={{ id: "sizing", tone: "warn", title: t("icloud.pause.zone_purged.title"), body: t("icloud.pause.zone_purged.body"), actions: [{ kind: "turnOff", label: t("icloud.action.turnOff") }] }}
                busy
                onAction={() => {}}
              />
            )}
          </div>
          <h3 className="mt-4 text-2xs font-semibold text-subtle uppercase">{t("icloud.row.heading")}</h3>
          <div className="flex min-h-11 items-center gap-3 py-1.5" data-icloud-account={sizing ? undefined : true}>
            <Icon icon={Cloud} className="shrink-0 text-icon" />
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-medium">{t("icloud.name")}</span>
              {/* Not while the account itself is in question: the banner above says which account. */}
              {(sizing || (status.pause !== "signed_out" && status.pause !== "account_switched")) && <span className="block text-xs leading-4 text-muted">{t("icloud.row.devices")}</span>}
            </span>
            {!sizing && (
              <span aria-hidden className="flex shrink-0">
                <Dot color={icloudBlocked(status) ? "var(--np-amber)" : toneColor(status.phase === "syncing" ? "sync" : "ok")} />
              </span>
            )}
          </div>
          <dl className="flex flex-col gap-1.5 pl-7">
            {rows.map((row) => (
              <div key={row.key} data-icloud-row={sizing ? undefined : row.key} className="grid grid-cols-[minmax(0,1fr)_auto] gap-3 text-xs leading-4">
                <dt className="text-muted [overflow-wrap:anywhere]">{row.label}</dt>
                <dd className="font-medium">{row.value}</dd>
              </div>
            ))}
          </dl>
          {!sizing && <TroubleNote trouble={trouble} />}
          {/* Room for the fade (.icloud-more): the last line scrolls clear of it. */}
          <div aria-hidden className="-mb-1 h-5 shrink-0" />
        </div>
        {/* As the relay's overview: long labels take a line of their own, and no label breaks. */}
        <footer className="mt-5 flex flex-wrap items-center justify-end gap-x-2 gap-y-3 border-t border-divider pt-4">
          <div className="mr-auto flex items-center gap-5">
            <button type="button" disabled={busy} data-icloud-turn-off={sizing ? undefined : true} onClick={openTurnOff} className="text-sm font-medium whitespace-nowrap text-muted hover:text-ink">
              {t("icloud.turnOff")}
            </button>
            <HelpLink topic="sync" label="help" look="sm" onOpen={onOpen} className="whitespace-nowrap" />
          </div>
          <div className="flex items-center gap-2">
            <Button variant="outline" size="lg" disabled={busy || waits} onClick={() => void syncNow()}>
              {t("sync.syncNow")}
            </Button>
            <Button variant="outline" size="lg" autoFocus onClick={onClose}>
              {t("sync.done")}
            </Button>
          </div>
        </footer>
      </div>
    );
  };

  // Turning off: the library stays here either way; the copy in iCloud is kept unless asked.
  const turnOffPanel = (sizing: boolean) => (
    // Laid out anew when the copy goes under the open step: the focus moves with it, off an answer that is no longer there.
    <div key={!sizing && copyGone ? "gone" : "choice"} className="flex flex-1 flex-col" data-icloud-view={sizing ? undefined : "turnOff"}>
      {/* A copy that is gone leaves nothing to choose: no copy to keep, none to delete. */}
      <p className="text-sm leading-[18px]">{t(!sizing && copyGone ? "icloud.off.goneLead" : "icloud.off.lead")}</p>
      {(sizing || !copyGone) && (
        <Choices label={sizing ? undefined : t("icloud.off.title")}>
          <Choice checked={!removing} onSelect={() => setDeleteCopy(false)} title={t("icloud.off.keep")} hint={t("icloud.off.keepHint")} value="keep" />
          <Choice
            checked={removing}
            disabled={!sizing && !!outOfReach}
            onSelect={() => setDeleteCopy(true)}
            title={t("icloud.off.delete")}
            hint={t(!sizing && outOfReach ? outOfReach : "icloud.off.deleteHint")}
            value="delete"
          />
        </Choices>
      )}
      {note(sizing, t("icloud.off.deleteFailed"))}
      <Footer>
        {/* With no answers to choose among, the focus starts on the way back, not on the step as a whole. */}
        <Button variant="outline" size="lg" autoFocus={!sizing && copyGone} disabled={busy} onClick={back}>
          {t("common.cancel")}
        </Button>
        {removing && !sizing ? (
          <Button variant="primary" size="lg" disabled={busy} onClick={() => setStep("delete")}>
            {t("icloud.off.deleteNext")}
          </Button>
        ) : (
          <Button variant="primary" size="lg" disabled={busy} onClick={() => void turnOff(false)}>
            {t("icloud.off.confirm")}
          </Button>
        )}
      </Footer>
    </div>
  );

  // Deleting the copy stops sync on every device and cannot be undone: asked once more.
  const deletePanel = (sizing: boolean) => (
    <div className="flex flex-1 flex-col" data-icloud-view={sizing ? undefined : "delete"}>
      <p className="text-sm leading-[18px]">{t("icloud.off.deleteText")}</p>
      <Footer>
        <Button variant="outline" size="lg" autoFocus disabled={busy} onClick={() => setStep("turnOff")}>
          {t("common.cancel")}
        </Button>
        <Button variant="primary" size="lg" disabled={busy} onClick={() => void turnOff(true)}>
          {t("icloud.off.deleteConfirm")}
        </Button>
      </Footer>
    </div>
  );

  const title = view === "turnOff" ? t("icloud.off.title") : view === "delete" ? t("icloud.off.deleteTitle") : t("sync.title");
  return (
    <Dialog title={title} onClose={onClose} width={480} locked={busy && (view === "delete" || view === "turnOff")}>
      <StatePanels value={view} states={VIEWS}>
        {(state, sizing) =>
          state === "mode"
            ? modePanel(sizing)
            : state === "looking"
              ? sizing
                ? null
                : lookingPanel()
              : state === "libraries"
                ? librariesPanel(sizing)
                : state === "overview"
                  ? overviewPanel(sizing)
                  : state === "turnOff"
                    ? turnOffPanel(sizing)
                    : sizing
                      ? null
                      : deletePanel(sizing)
        }
      </StatePanels>
    </Dialog>
  );
}

/** At the bottom of a panel, under a line, as the relay's dialog has it. */
function Footer({ children }: { children: ReactNode }) {
  return <footer className="mt-auto flex flex-wrap items-center justify-end gap-2 border-t border-divider pt-4">{children}</footer>;
}

function Spinner() {
  return <span aria-hidden className="size-3.5 shrink-0 animate-spin rounded-full border-[1.5px] border-line border-t-update dark:border-border dark:border-t-update" />;
}

/** What a command answered when it did nothing, with the way out. */
function TroubleNote({ trouble }: { trouble: Trouble | null }) {
  if (!trouble) return null;
  return (
    <p role="alert" data-icloud-trouble title={trouble.code ?? undefined} data-icloud-code={trouble.code ?? undefined} className="mt-3 flex items-start gap-3 rounded-lg bg-danger-soft px-3 py-2.5 text-xs leading-[17px] text-on-danger-soft">
      <span className="min-w-0 flex-1">{trouble.text}</span>
      {trouble.action && (
        <button type="button" onClick={trouble.action.run} className="shrink-0 font-medium underline-offset-2 hover:underline">
          {trouble.action.label}
        </button>
      )}
    </p>
  );
}

/**
 * A group of answers, with the keys of radios: Tab stops once, on the chosen answer (on any while
 * none is chosen), and the arrows move to the next answer and choose it.
 */
function Choices({ label, children }: { label?: string; children: ReactNode }) {
  const group = useRef<HTMLDivElement>(null);
  const radios = () => [...(group.current?.querySelectorAll<HTMLButtonElement>('[role="radio"]:enabled') ?? [])];
  useEffect(() => {
    const all = radios();
    const chosen = all.some((radio) => radio.getAttribute("aria-checked") === "true");
    for (const radio of all) radio.tabIndex = !chosen || radio.getAttribute("aria-checked") === "true" ? 0 : -1;
  });
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = event.key === "ArrowDown" || event.key === "ArrowRight" ? 1 : event.key === "ArrowUp" || event.key === "ArrowLeft" ? -1 : 0;
    if (!step) return;
    const all = radios();
    const at = all.indexOf(document.activeElement as HTMLButtonElement);
    if (at < 0) return;
    event.preventDefault();
    const next = all[(at + step + all.length) % all.length];
    next.focus();
    next.click();
  };
  return (
    <div ref={group} role="radiogroup" aria-label={label} onKeyDown={onKeyDown} className="mt-4 flex flex-col gap-2">
      {children}
    </div>
  );
}

/** One of a few answers: a radio with its name, a line of what it means, and a note when chosen. */
function Choice({
  checked,
  onSelect,
  title,
  hint,
  more,
  value,
  disabled = false,
}: {
  checked: boolean;
  onSelect?: () => void;
  title: string;
  hint?: string;
  /** Said only where it matters: what this answer still needs. */
  more?: string | false;
  value: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={checked}
      disabled={disabled}
      data-choice={value}
      onClick={onSelect}
      className={`flex min-h-12 items-start gap-2.5 rounded-[10px] px-3.5 py-3 text-left transition-colors duration-150 ${
        checked ? "border border-transparent bg-accent-soft shadow-[inset_0_0_0_1.5px_var(--np-accent)]" : "border border-border bg-card enabled:hover:bg-hover"
      }`}
    >
      <span aria-hidden className={`mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full ${checked ? "bg-accent" : "border-[1.5px] border-faint"} ${disabled ? "opacity-50" : ""}`}>
        {checked && <span className="size-1.5 rounded-full bg-on-accent" />}
      </span>
      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
        <span className={`block text-sm leading-[18px] font-medium ${disabled ? "text-subtle" : ""}`}>{title}</span>
        {/* Why it can't be chosen stays as readable as any hint. */}
        {hint && <span className={`mt-0.5 block text-xs leading-4 ${disabled ? "text-ink" : "text-muted"}`}>{hint}</span>}
        {more && <span className="mt-1.5 block text-xs leading-4">{more}</span>}
      </span>
    </button>
  );
}

/** A banner of the overview: tone, title, a line, and up to two answers, the safe one first. */
function BannerView({ banner, busy, onAction, sizing = false }: { banner: IcloudBanner; busy: boolean; onAction: (kind: IcloudAction) => void; sizing?: boolean }) {
  const tone = BANNER_CLASS[banner.tone];
  return (
    <div role={sizing ? undefined : "status"} data-icloud-banner={sizing ? undefined : banner.id} title={banner.code} data-icloud-code={banner.code} className={`rounded-lg px-3 py-2.5 ${tone.box}`}>
      <div className="flex items-start gap-3">
        <Icon icon={banner.tone === "warn" ? TriangleAlert : banner.tone === "ok" ? Check : RefreshCw} className={`mt-px shrink-0 ${tone.icon}`} />
        <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
          <span className="block text-sm leading-[18px] font-medium">{banner.title}</span>
          {banner.body && <span className="mt-0.5 block text-xs leading-4">{banner.body}</span>}
          {banner.actions.length > 0 && (
            <span className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1">
              {banner.actions.map((action) => (
                <button key={action.kind} type="button" disabled={busy} data-icloud-action={action.kind} onClick={() => onAction(action.kind)} className={`text-sm font-semibold hover:underline ${tone.action}`}>
                  {action.label}
                </button>
              ))}
            </span>
          )}
        </span>
      </div>
      {banner.running && (
        <div role="progressbar" aria-label={banner.title} className="icloud-running mt-2.5 ml-7 h-1 overflow-hidden rounded-full bg-card/60">
          <span className={`block h-full w-1/3 rounded-full ${tone.bar}`} />
        </div>
      )}
    </div>
  );
}
