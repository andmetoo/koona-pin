// Koona Pin Commercial License (LICENSE-COMMERCIAL.md, see NOTICE.md in `commercial`).
//
// What each state of iCloud sync says (commercial/sync/icloud_status.rs): the banners of the Sync
// dialog, the one line of Settings and of the phone's card, and the words of every refusal. Rust
// has machine codes only; every pause, notice and refusal of `IcloudStatus` gets its text here.
import type { TFunction } from "i18next";
import type { IcloudLibrary, IcloudNotice, IcloudPause, IcloudRefusal, IcloudStatus } from "../../types";
import { ago, type SyncTone } from "./syncText";

/**
 * What a banner's button does; the dialog runs it. `useAccount` and `turnOnAgain` are the same
 * step (the libraries of the account, then join or new) under the words that fit the pause.
 */
export type IcloudAction = "retry" | "update" | "supporter" | "useAccount" | "turnOnAgain" | "turnOff" | "manageRelay" | "show";

export interface IcloudBanner {
  /** Stable, for tests and keys: `synced`, `syncing`, `first`, `pause:<code>`, `notice:<code>`. */
  id: string;
  tone: SyncTone;
  title: string;
  body?: string;
  /** The safe answer first. */
  actions: { kind: IcloudAction; label: string }[];
  /** An exchange under way: the bar under the words. */
  running?: boolean;
  /** iCloud's code of the failure, for support: beside the words, never in them. */
  code?: string;
}

/** iCloud's codes for «no connection»: sync waits for the network, nothing failed. */
const OFFLINE_CODES = new Set(["networkUnavailable", "networkFailure"]);
export const icloudOffline = (status: IcloudStatus) => !!status.last_error && OFFLINE_CODES.has(status.last_error);

/** The first exchange after turning on: nothing has finished yet. */
export const firstExchange = (status: IcloudStatus) => status.enabled && status.phase === "syncing" && !status.last_sync_at;

/** The pauses that ask the person: turn on again (join or new) or off. */
export const pauseAsks = (pause: IcloudPause | null) => pause === "account_switched" || pause === "zone_deleted" || pause === "zone_purged";

/** «12 Oct 2026», in the interface's language. */
export const libraryDate = (iso: string, language: string) => new Date(iso).toLocaleDateString(language, { day: "numeric", month: "short", year: "numeric" });

/** «Join the library from 12 Oct 2026»; without a date, «Join the library in iCloud». */
export const libraryLabel = (library: IcloudLibrary, t: TFunction, language: string) =>
  library.created_at ? t("icloud.setup.join", { date: libraryDate(library.created_at, language) }) : t("icloud.setup.joinUndated");

/** What the dialog says first: on and at rest, under way, or the first exchange. */
export function icloudStatusBanner(status: IcloudStatus, t: TFunction, language: string, now = Date.now()): IcloudBanner {
  if (firstExchange(status))
    return {
      id: "first",
      tone: "sync",
      title: t("icloud.status.first"),
      body: t("icloud.status.firstBody"),
      actions: [],
      running: true,
    };
  if (status.phase === "syncing") return { id: "syncing", tone: "sync", title: t("icloud.status.syncing"), actions: [], running: true };
  if (!status.last_sync_at) return { id: "on", tone: "ok", title: t("icloud.status.on"), actions: [] };
  return { id: "synced", tone: "ok", title: t("icloud.status.synced", { when: ago(new Date(status.last_sync_at).getTime(), t, language, now) }), actions: [] };
}

/** A pause: sync waits, and nothing was deleted by it. */
export function icloudPauseBanner(pause: IcloudPause, t: TFunction): IcloudBanner {
  const turnOff = { kind: "turnOff" as const, label: t("icloud.action.turnOff") };
  const actions: Record<IcloudPause, IcloudBanner["actions"]> = {
    signed_out: [{ kind: "retry", label: t("common.retry") }],
    account_switched: [turnOff, { kind: "useAccount", label: t("icloud.action.useAccount") }],
    zone_deleted: [turnOff, { kind: "turnOnAgain", label: t("icloud.action.turnOnAgain") }],
    zone_purged: [turnOff, { kind: "turnOnAgain", label: t("icloud.action.turnOnAgain") }],
    update_needed: [{ kind: "update", label: t("sync.banner.updateAction") }],
    not_supporter: [{ kind: "supporter", label: t("icloud.action.supporter") }],
    relay_sync_on: [
      { kind: "manageRelay", label: t("icloud.action.manageRelay") },
      { kind: "turnOff", label: t("icloud.action.turnOffIcloud") },
    ],
  };
  return { id: `pause:${pause}`, tone: "warn", title: t(`icloud.pause.${pause}.title`), body: t(`icloud.pause.${pause}.body`), actions: actions[pause] };
}

/** The notices a pause already says in its own banner. */
const SAID_BY_PAUSE: Partial<Record<IcloudNotice, readonly IcloudPause[]>> = {
  account: ["signed_out", "account_switched"],
  copy_gone: ["zone_deleted", "zone_purged"],
  update_needed: ["update_needed"],
};

/**
 * A notice beside the status. `titles`: the bookmarks whose notes are too large, as far as they are
 * known (a record that is no bookmark has none). Null for one its pause says already.
 */
export function icloudNoticeBanner(notice: IcloudNotice, status: IcloudStatus, titles: readonly string[], t: TFunction, language: string): IcloudBanner | null {
  if (status.pause && SAID_BY_PAUSE[notice]?.includes(status.pause)) return null;
  const retry = { kind: "retry" as const, label: t("common.retry") };
  const update = { kind: "update" as const, label: t("sync.banner.updateAction") };
  const id = `notice:${notice}`;
  switch (notice) {
    case "too_large": {
      const count = status.too_large.length;
      const shown = titles.slice(0, 2).map((title) => t("icloud.notice.too_large.quoted", { title }));
      const rest = count - shown.length;
      const names = shown.length ? new Intl.ListFormat(language, { type: "conjunction" }).format(rest > 0 ? [...shown, t("icloud.notice.too_large.others", { count: rest })] : shown) : "";
      return {
        id,
        tone: "warn",
        title: t("icloud.notice.too_large.title", { count }),
        body: names ? t("icloud.notice.too_large.body", { names }) : t("icloud.notice.too_large.bodyUnnamed"),
        actions: titles.length ? [{ kind: "show", label: t("icloud.action.show") }] : [],
      };
    }
    case "newer_records":
      return { id, tone: "warn", title: t("icloud.notice.newer_records.title", { count: status.kept }), body: t("icloud.notice.newer_records.body"), actions: [update] };
    case "update_needed":
      return icloudPauseBanner("update_needed", t);
    case "move_blocked":
      return { id, tone: "warn", title: t("icloud.notice.move_blocked.title"), body: t("icloud.notice.move_blocked.body"), actions: [update] };
    case "quota_full":
      return { id, tone: "warn", title: t("icloud.notice.quota_full.title"), body: t("icloud.notice.quota_full.body"), actions: [retry] };
    case "account":
      return { id, tone: "warn", title: t("icloud.notice.account.title"), body: t("icloud.notice.account.body"), actions: [retry] };
    case "copy_gone":
      return icloudPauseBanner("zone_deleted", t);
    case "failed":
      // No connection is no failure: sync waits and goes on by itself.
      if (icloudOffline(status)) return { id: "notice:offline", tone: "warn", title: t("sync.banner.offline"), body: t("icloud.notice.offline.body"), actions: [retry] };
      return {
        id,
        tone: "warn",
        title: t("icloud.notice.failed.title"),
        body: t("icloud.notice.failed.body"),
        actions: [retry],
        code: status.last_error ?? undefined,
      };
  }
}

/**
 * The banners of the overview, one status at a time: a pause takes the place of «Synced», then
 * what else there is to tell.
 */
export function icloudBanners(status: IcloudStatus, titles: readonly string[], t: TFunction, language: string, now = Date.now(), relayOn = false): IcloudBanner[] {
  const first = status.pause ? icloudPauseBanner(status.pause, t) : icloudStatusBanner(status, t, language, now);
  const notices = status.notices.map((notice) => icloudNoticeBanner(notice, status, titles, t, language)).filter((banner): banner is IcloudBanner => !!banner);
  const rest = notices.filter((banner) => banner.id !== first.id);
  // The relay's sync on beside iCloud's, which one library should not have: said, with the way to its dialog.
  if (relayOn) rest.push({ id: "relay", tone: "warn", title: t("icloud.relayOn.title"), body: t("icloud.relayOn.body"), actions: [{ kind: "manageRelay", label: t("icloud.action.manageRelay") }] });
  // «Synced» above something that needs the person would say two things at once: what needs them
  // leads, and the last sync stays in its row below. An exchange under way is still said.
  if (rest.length > 0 && (first.id === "synced" || first.id === "on")) return rest;
  return [first, ...rest];
}

/** The rows under «iCloud»: the last sync always, the counts only when there is something to count. */
export function icloudRows(status: IcloudStatus, t: TFunction, language: string, when: (iso: string) => string): { key: string; label: string; value: string }[] {
  const number = (n: number) => n.toLocaleString(language);
  return [
    { key: "lastSync", label: t("icloud.row.lastSync"), value: status.last_sync_at ? when(status.last_sync_at) : t("icloud.row.never") },
    ...(status.unsent > 0 ? [{ key: "unsent", label: t("icloud.row.unsent"), value: number(status.unsent) }] : []),
    ...(status.inbox > 0 ? [{ key: "inbox", label: t("icloud.row.inbox"), value: number(status.inbox) }] : []),
    ...(status.kept > 0 ? [{ key: "kept", label: t("icloud.row.kept"), value: number(status.kept) }] : []),
  ];
}

/**
 * One line for Settings, the Supporter dialog and the phone's card: «iCloud · synced 2 minutes
 * ago», «iCloud · syncing…», or what it waits for. Null while off.
 */
export function icloudSummary(status: IcloudStatus | null, t: TFunction, language: string, now = Date.now()): { tone: SyncTone; text: string } | null {
  if (!status?.enabled) return null;
  if (status.pause) return { tone: "warn", text: t("icloud.summary.waiting", { what: t(`icloud.pause.${status.pause}.title`) }) };
  if (status.phase === "syncing") return { tone: "sync", text: t("icloud.summary.syncing") };
  // As the dialog's dot: only what keeps changes from syncing is a warning here.
  const trouble = status.notices.find(blocks);
  if (trouble) {
    const banner = icloudNoticeBanner(trouble, status, [], t, language);
    if (banner) return { tone: "warn", text: t("icloud.summary.waiting", { what: banner.title }) };
  }
  if (!status.last_sync_at) return { tone: "ok", text: t("icloud.summary.on") };
  return { tone: "ok", text: t("icloud.summary.synced", { when: ago(new Date(status.last_sync_at).getTime(), t, language, now) }) };
}

/** The circle of the phone's account cluster and sync card, from iCloud's status. */
export function icloudCircle(status: IcloudStatus): "synced" | "syncing" | "offline" | "error" {
  if (!status.enabled) return "offline";
  if (status.pause) return status.pause === "signed_out" || status.pause === "not_supporter" ? "offline" : "error";
  if (status.phase === "syncing") return "syncing";
  if (status.notices.includes("failed")) return icloudOffline(status) ? "offline" : "error";
  if (status.notices.some((notice) => notice === "quota_full" || notice === "account")) return "error";
  return "synced";
}

/**
 * Why a command did nothing, in words. `already_on` says nothing: the overview shows it. iCloud's
 * own code of a failure is not for the person: the dialog keeps it beside the words, for support.
 */
export function refusalText(refused: IcloudRefusal, code: string | null, t: TFunction): string | null {
  if (refused === "already_on") return null;
  if (refused === "failed") {
    if (code && OFFLINE_CODES.has(code)) return t("icloud.refused.offline");
    return t("icloud.refused.failed");
  }
  return t(`icloud.refused.${refused}`);
}

/** Which sync the Sync surface shows where iCloud sync exists: one mode a library. */
export type SyncMode = "icloud" | "relay" | "choose";
export function syncMode(icloud: IcloudStatus | null, relayOn: boolean): SyncMode {
  if (icloud?.enabled) return "icloud";
  return relayOn ? "relay" : "choose";
}

/** Something beside the status keeps changes from syncing: the row's dot is not green then. */
export const icloudBlocked = (status: IcloudStatus) => !!status.pause || status.notices.some(blocks);
/** A notice that keeps changes from syncing; the others only tell of something set aside. */
function blocks(notice: IcloudNotice): boolean {
  return notice !== "newer_records" && notice !== "too_large" && notice !== "move_blocked";
}
