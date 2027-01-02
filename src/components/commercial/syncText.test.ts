// Koona Pin Commercial License (LICENSE-COMMERCIAL.md, see NOTICE.md in `commercial`).
import { describe, expect, it } from "vitest";
import i18n from "../../i18n";
import { capabilities } from "../../platform/capabilities";
import type { PausedReason, SyncDevice, SyncProblem, SyncStatus, UnavailableReason } from "../../types";
import {
  aloneInSync,
  ago,
  clockAmount,
  clockOffset,
  detailTime,
  deviceDetail,
  deviceKind,
  joinLead,
  MAIN_AWAY_LONG_MS,
  MAIN_HEARD_WITHIN_MS,
  noticeBanner,
  overviewBanners,
  planEndsBanner,
  platformName,
  PROBLEMS,
  spacedCode,
  statusBanner,
  syncDetails,
  syncPrompt,
  syncSummary,
  syncView,
  waitingScreen,
} from "./syncText";

const t = i18n.getFixedT("en");
// Records, so a reason or a problem added to the contract fails to compile here until it has words.
const PAUSED: Record<PausedReason, true> = {
  offline: true,
  clock_skew: true,
  update_needed: true,
  revoked: true,
  plan: true,
  device_limit: true,
  replaced: true,
  signed_out: true,
  started_over: true,
};
const UNAVAILABLE: Record<UnavailableReason, true> = { no_service: true, not_supporter: true, library_not_ready: true };
const PROBLEM_SET: Record<SyncProblem, true> = Object.fromEntries(PROBLEMS.map((p) => [p, true])) as Record<SyncProblem, true>;

const device = (id: string, name: string, extra: Partial<SyncDevice> = {}): SyncDevice => ({
  id,
  name,
  online: true,
  is_hub: false,
  status: "active",
  last_seen: Date.now(),
  platform: null,
  app: null,
  last_sync_at: null,
  ...extra,
});
const hub = device("hub", "Home iMac", { is_hub: true });
const laptop = device("me", "Office laptop");
const base: SyncStatus = {
  enabled: true,
  available: true,
  phase: { state: "online" },
  is_hub: false,
  hub: "hub",
  device: laptop,
  devices: [hub, laptop],
  pairing: null,
  last_sync_at: new Date().toISOString(),
  error: null,
  hub_change: null,
  notices: [],
  bookmarks: null,
  clock_offset_ms: null,
  update_from: null,
  epoch: null,
  seq: 1,
};
/** Words, not a key that i18next gave back for want of them. */
const worded = (text: string | undefined) => {
  expect(text).toBeTruthy();
  expect(text).not.toMatch(/^sync\./);
  expect(text).not.toMatch(/\{\{/);
};

describe("sync texts (sheet 46)", () => {
  it("words every pause, every reason sync is unavailable, every problem", () => {
    for (const reason of Object.keys(PAUSED) as PausedReason[]) {
      const banner = statusBanner({ ...base, phase: { state: "paused", reason } }, t, "en");
      worded(banner.title);
      worded(banner.body);
      worded(syncSummary({ ...base, phase: { state: "paused", reason } }, t, "en", "supporter")?.text);
    }
    for (const reason of Object.keys(UNAVAILABLE) as UnavailableReason[]) worded(statusBanner({ ...base, phase: { state: "unavailable", reason } }, t, "en").title);
    expect(Object.keys(PROBLEM_SET)).toHaveLength(PROBLEMS.length);
    for (const problem of PROBLEMS) {
      const banner = statusBanner({ ...base, error: problem }, t, "en");
      expect(banner.id).toBe(`problem:${problem}`);
      worded(banner.title);
      worded(banner.body);
    }
  });

  it("with one computer says what to do, not a green «not synced yet»", () => {
    const alone = { ...base, is_hub: true, hub: "me", device: laptop, devices: [laptop], last_sync_at: null, bookmarks: 5 };
    expect(aloneInSync(alone)).toBe(true);
    expect(statusBanner(alone, t, "en")).toMatchObject({
      id: "online:alone",
      tone: "sync",
      title: "Sync is on for this device",
      body: "Add another computer or phone to start syncing.",
    });
    expect(syncSummary(alone, t, "en", "supporter")).toMatchObject({ tone: "sync", text: "On · add another device to start syncing" });
    // A computer just approved knows only itself until the directory comes: it is not the main one.
    const approved = { ...alone, is_hub: false, hub: "hub" };
    expect(statusBanner(approved, t, "en")).toMatchObject({ id: "online", tone: "sync", title: "Not synced yet" });
    // Two computers that have not synced yet: no check mark either, and «Sync now» has someone to reach.
    const fresh = { ...base, last_sync_at: null };
    expect(aloneInSync(fresh)).toBe(false);
    expect(statusBanner(fresh, t, "en")).toMatchObject({ id: "online", tone: "sync", title: "Not synced yet" });
  });

  it("says synced, the main computer away, or the others offline", () => {
    expect(statusBanner(base, t, "en")).toMatchObject({ id: "online", tone: "ok", title: "Synced just now", body: "2 computers" });
    const away = { ...base, devices: [{ ...hub, online: false }, laptop] };
    expect(statusBanner(away, t, "en")).toMatchObject({ id: "online:others_offline", tone: "warn" });
    const pc = device("pc", "Studio PC");
    expect(statusBanner({ ...away, devices: [...away.devices, pc] }, t, "en").body).toBe("Home iMac, the main computer, is offline. It catches up when it's back.");
    expect(syncSummary({ ...base, is_hub: true, device: { ...laptop, is_hub: true } }, t, "en", "settings")?.text).toBe("On · 2 computers · synced just now");
    expect(syncSummary(base, t, "en", "supporter")?.text).toBe("Synced · 2 computers · just now");
    expect(syncSummary({ ...base, enabled: false, phase: { state: "off" } }, t, "en", "supporter")).toBeNull();
    expect(statusBanner({ ...base, phase: { state: "syncing", done: 4210, total: 12480 } }, t, "en").body).toBe("4,210 of 12,480 changes");
  });

  it("keeps the notices until dismissed, and a started-over pause says it once", () => {
    const at = new Date().toISOString();
    expect(noticeBanner({ kind: "device_added", id: "n1", device: "pc", name: "Studio PC", by_name: "Home iMac", at }, t, "en")).toMatchObject({
      title: "Studio PC was added",
      body: "Home iMac added it just now.",
      action: { kind: "review" },
      notice: "n1",
    });
    const startedOver: SyncStatus = {
      ...base,
      phase: { state: "paused", reason: "started_over" },
      notices: [{ kind: "started_over", id: "n2", by: "pc", by_name: "Studio PC", at }],
    };
    const banners = overviewBanners(startedOver, null, t, "en");
    expect(banners.map((b) => b.title)).toEqual(["Sync was started over from Studio PC"]);
    expect(banners[0].action?.kind).toBe("join");
  });

  it("warns a month before Supporter ends", () => {
    const plan = (days: number, status: "active" | "canceling" = "canceling") => ({
      status,
      interval: "year" as const,
      valid_until: new Date(Date.now() + days * 86_400_000).toISOString(),
      renews_at: null,
      offline_until: new Date().toISOString(),
      also_renews: false,
    });
    expect(planEndsBanner(plan(20), t, "en")?.title).toMatch(/^Sync stops on /);
    expect(planEndsBanner(plan(60), t, "en")).toBeNull();
    expect(planEndsBanner(plan(20, "active"), t, "en")).toBeNull();
    expect(planEndsBanner(plan(20), t, "en")?.action?.kind).toBe("renew");
    // A build that sells nothing (a phone's store build until NP-154): the words, no «Renew…».
    capabilities.purchase = "none";
    try {
      expect(planEndsBanner(plan(20), t, "en")?.action).toBeUndefined();
      expect(statusBanner({ ...base, phase: { state: "paused", reason: "plan" } }, t, "en").action).toBeUndefined();
      expect(statusBanner({ ...base, phase: { state: "paused", reason: "signed_out" } }, t, "en").action?.kind).toBe("signIn");
    } finally {
      capabilities.purchase = "paddle";
    }
  });

  it("tells a refused start over, with a way to try again", () => {
    const stale = { ...base, error: "stale_sign_in" as const };
    expect(statusBanner(stale, t, "en")).toMatchObject({ id: "problem:stale_sign_in", action: { kind: "startOver", label: "Start over…" } });
    expect(syncSummary(stale, t, "en", "supporter")?.tone).toBe("warn");
    // The main computer starts nothing over.
    expect(statusBanner({ ...stale, is_hub: true }, t, "en").action).toBeUndefined();
  });

  it("tells a start over the server couldn't check, on the overview and the waiting screen", () => {
    const unchecked = { ...base, error: "start_over_unavailable" as const };
    const banner = statusBanner(unchecked, t, "en");
    expect(banner).toMatchObject({ id: "problem:start_over_unavailable", title: "Couldn't check the code just now", action: { kind: "startOver", label: "Start over…" } });
    expect(banner.body).toMatch(/new code/);
    expect(syncSummary(unchecked, t, "en", "settings")?.tone).toBe("warn");
    expect(statusBanner({ ...unchecked, is_hub: true }, t, "en").action).toBeUndefined();
    // Waiting for a main computer away: the banner has Start over, the footer doesn't repeat it.
    const waiting: SyncStatus = { ...unchecked, phase: { state: "pending" }, device: { ...laptop, status: "pending" }, devices: [{ ...hub, online: false }, { ...laptop, status: "pending" }], last_sync_at: null };
    expect(waitingScreen(waiting, t)).toMatchObject({ away: true, problem: { id: "problem:start_over_unavailable", action: { kind: "startOver" } }, startOver: false });
  });

  it("says on the first screen when the main computer was last seen, and from a day away what to do", () => {
    const now = Date.parse("2026-11-14T12:00:00Z");
    const account = (main_online: boolean | null, ago: number | null) => ({ main_name: "Home iMac", main_online, main_last_seen: ago === null ? null : now - ago });
    // A relay that says neither, and a main computer online: as before.
    expect(joinLead(account(null, null), t, "en", now)).toEqual({ key: "join", text: t("sync.setup.leadJoin", { name: "Home iMac" }) });
    expect(joinLead(account(true, 2 * 60_000), t, "en", now).key).toBe("join");
    // Online but not heard from for longer than a connection the relay still counts: away.
    expect(joinLead(account(true, MAIN_HEARD_WITHIN_MS + 60_000), t, "en", now).key).toBe("joinOffline");
    const offline = joinLead(account(false, 40 * 60_000), t, "en", now);
    expect(offline.key).toBe("joinOffline");
    expect(offline.text).toContain("last seen 40 minutes ago");
    const away = joinLead(account(false, 21 * MAIN_AWAY_LONG_MS), t, "en", now);
    expect(away.key).toBe("joinAway");
    expect(away.text).toContain("last seen 21 days ago");
    expect(away.text).toMatch(/must be on to approve/);
    expect(away.text).toMatch(/Start over/);
    expect(joinLead(account(false, MAIN_AWAY_LONG_MS - 60_000), t, "en", now).key).toBe("joinOffline");
    for (const language of ["de", "ja", "ru", "zh-CN"]) worded(joinLead(account(false, 3 * MAIN_AWAY_LONG_MS), i18n.getFixedT(language), language, now).text);
  });

  it("offers a waiting computer a way out when the main one is away", () => {
    const pending: SyncStatus = { ...base, phase: { state: "pending" }, device: { ...laptop, status: "pending" }, last_sync_at: null };
    expect(waitingScreen({ ...pending, pairing: { role: "asking", peer: "hub", peer_name: "Home iMac", code: null } }, t)).toEqual({
      away: false,
      problem: null,
      startOver: false,
      updating: false,
    });
    // Offline by presence, no problem yet: «Start over…» beside Cancel.
    const away = { ...pending, devices: [{ ...hub, online: false }, pending.device] };
    expect(waitingScreen(away, t)).toMatchObject({ away: true, problem: null, startOver: true });
    // Found offline by the relay: its banner has the button, so the footer doesn't repeat it.
    const offline = waitingScreen({ ...pending, error: "hub_offline" }, t);
    expect(offline.away).toBe(true);
    expect(offline.problem).toMatchObject({ id: "problem:hub_offline", action: { kind: "startOver" } });
    expect(offline.startOver).toBe(false);
    // Timed out or refused: «Try again» on the banner, and Start over still there if it's away.
    for (const error of ["pairing_timeout", "pairing_rejected", "pairing_bad_signature"] as const) {
      expect(waitingScreen({ ...pending, error }, t).problem).toMatchObject({ action: { kind: "retry", label: "Try again" } });
      expect(waitingScreen({ ...away, error }, t).startOver).toBe(true);
    }
    // No answer from a main computer that reads online (a connection the relay still counts):
    // it may be gone, so Start over too. Declined or tampered with: someone is there, so not.
    expect(waitingScreen({ ...pending, error: "pairing_timeout" }, t)).toMatchObject({ away: false, startOver: true });
    expect(waitingScreen({ ...pending, error: "pairing_rejected" }, t).startOver).toBe(false);
    expect(waitingScreen({ ...pending, error: "pairing_bad_signature" }, t).startOver).toBe(false);
    expect(waitingScreen({ ...away, error: "stale_sign_in" }, t)).toMatchObject({ problem: { action: { kind: "startOver" } }, startOver: false });
  });

  it("tells a waiting computer a busy main computer, which side to update, and too many tries", () => {
    const pending: SyncStatus = { ...base, phase: { state: "pending" }, device: { ...laptop, status: "pending" }, last_sync_at: null };
    const busy = waitingScreen({ ...pending, error: "pairing_busy" }, t);
    // Asked again by itself: no button, no Start over, and nobody declined.
    expect(busy.problem).toMatchObject({ title: "Home iMac is adding another computer", body: "This computer asks again in a moment.", action: undefined });
    expect(busy.startOver).toBe(false);
    // As the model builds it: paused to update, the main computer named as the newer one, still
    // on the waiting screen (never approved), one banner, no Start over, and the summary says update.
    const mustUpdate: SyncStatus = {
      ...pending,
      phase: { state: "paused", reason: "update_needed" },
      error: "pairing_update_needed",
      update_from: hub.id,
      epoch: null,
    };
    expect(syncView(mustUpdate)).toBe("waiting");
    expect(waitingScreen(mustUpdate, t)).toMatchObject({
      updating: true,
      startOver: false,
      problem: { title: "Update Koona Pin on this computer", body: "Home iMac has a newer version. Update here, and this computer asks again.", action: { kind: "update", label: "Update" } },
    });
    expect(syncSummary(mustUpdate, t, "en", "settings")?.text).toBe("Paused · update Koona Pin");
    // Without the problem (it was cleared), the update pause's own banner, naming who is newer.
    expect(waitingScreen({ ...mustUpdate, error: null }, t).problem).toMatchObject({ id: "paused:update_needed", body: "Home iMac has a newer version." });
    // A computer in sync that pauses to update keeps its overview.
    expect(syncView({ ...base, phase: { state: "paused", reason: "update_needed" } })).toBe("overview");
    expect(waitingScreen({ ...pending, error: "pairing_hub_update_needed" }, t).problem).toMatchObject({
      title: "Update Koona Pin on Home iMac",
      action: { kind: "retry" },
    });
    const tries = waitingScreen({ ...pending, error: "pairing_too_many_attempts" }, t).problem;
    expect(tries).toMatchObject({ title: "This computer asked too many times", body: "Wait five minutes, then try again.", action: { kind: "retry" } });
  });

  it("shows the overview once a computer that waited started over and is the main one", () => {
    const hubNow = { ...laptop, is_hub: true };
    const startedOver: SyncStatus = { ...base, is_hub: true, hub: laptop.id, device: hubNow, devices: [{ ...hub, is_hub: false, online: false }, hubNow] };
    expect(syncView(startedOver)).toBe("overview");
    expect(syncView({ ...startedOver, phase: { state: "syncing", done: 1, total: 9 }, last_sync_at: null })).toBe("overview");
  });

  it("shows the screen sync asks for", () => {
    expect(syncView({ ...base, enabled: false, phase: { state: "off" } })).toBe("setup");
    const pairing = { ...base, is_hub: true, pairing: { role: "hub" as const, peer: "pc", peer_name: "Studio PC", code: "482913" } };
    expect(syncView(pairing)).toBe("pairHub");
    expect(syncPrompt(pairing)).toBe("pair:pc:482913");
    expect(syncView({ ...base, phase: { state: "pending" } })).toBe("waiting");
    expect(syncView({ ...base, phase: { state: "syncing", done: 1, total: 9 }, last_sync_at: null })).toBe("receiving");
    expect(syncView({ ...base, phase: { state: "syncing", done: 1, total: 9 } })).toBe("overview");
    const asked = { ...base, is_hub: true, hub_change: { role: "hub" as const, peer: "pc", peer_name: "Studio PC" } };
    expect(syncView(asked)).toBe("mainAsked");
    expect(syncPrompt(asked)).toBe("main:pc");
    expect(syncPrompt(base)).toBeNull();
  });

  it("writes times and codes as both screens do", () => {
    const now = Date.UTC(2026, 9, 14, 12);
    expect(ago(now - 10_000, t, "en", now)).toBe("just now");
    expect(ago(now - 3 * 3_600_000, t, "en", now)).toBe("3 hours ago");
    expect(ago(now - 2 * 86_400_000, t, "en", now)).toBe("2 days ago");
    expect(spacedCode("482913")).toBe("482 913");
  });

  it("names the system and the version of each computer, and falls back without them (frame 03)", () => {
    const now = Date.UTC(2026, 9, 14, 12);
    expect(platformName("macos")).toBe("macOS");
    expect(platformName("Windows")).toBe("Windows");
    expect(["android", "ios", "ipados"].map(platformName)).toEqual(["Android", "iOS", "iPadOS"]);
    expect(platformName("freebsd")).toBe("freebsd");
    expect(platformName(null)).toBeNull();
    expect(deviceKind("linux")).toBe("computer");
    expect(deviceKind("android")).toBe("phone");
    expect(deviceKind(null)).toBe("computer");
    const mac = device("me", "Home iMac", { platform: "macos", app: "0.13.0" });
    expect(deviceDetail(mac, t, "en", { version: "0.12.0" }, now)).toBe("macOS · Koona Pin 0.13.0");
    expect(deviceDetail({ ...mac, app: null }, t, "en", { version: "0.12.0" }, now)).toBe("macOS · Koona Pin 0.12.0");
    expect(deviceDetail({ ...mac, platform: null, app: null }, t, "en", { version: "0.12.0" }, now)).toBe("Koona Pin 0.12.0");
    expect(deviceDetail({ ...mac, app: null }, t, "en", { version: "" }, now)).toBe("macOS");
    expect(deviceDetail(device("w", "Office laptop", { platform: "windows" }), t, "en", null, now)).toBe("Windows · online");
    const away = device("l", "Studio PC", { platform: "linux", online: false, last_seen: now - 3 * 3_600_000 });
    expect(deviceDetail(away, t, "en", null, now)).toBe("Linux · last seen 3 hours ago");
    expect(deviceDetail({ ...away, platform: null }, t, "en", null, now)).toBe("Last seen 3 hours ago");
    expect(deviceDetail(device("p", "New one", { status: "pending", platform: "linux" }), t, "en", null, now)).toBe("Linux · waiting for approval");
  });

  it("counts the bookmarks in the synced banner when the library is open (frame 03)", () => {
    const three = { ...base, devices: [hub, laptop, device("pc", "Studio PC")], bookmarks: 12480 };
    expect(statusBanner(three, t, "en")).toMatchObject({ id: "online", title: "Synced just now", body: "3 computers · 12,480 bookmarks" });
    expect(statusBanner({ ...three, bookmarks: 1 }, t, "en").body).toBe("3 computers · 1 bookmark");
    expect(statusBanner({ ...three, bookmarks: null }, t, "en").body).toBe("3 computers");
  });

  it("says how far the clock is off and who has the newer version (frame 11)", () => {
    expect(clockAmount(7 * 60_000 + 12_000, "en")).toBe("7 min");
    expect(clockAmount(-7 * 60_000, "en")).toBe("7 min");
    expect(clockAmount(45_000, "en")).toBe("45 sec");
    expect(clockAmount(3 * 3_600_000 + 60_000, "en")).toBe("3 hr");
    expect(clockAmount(3 * 86_400_000, "en")).toBe("3 days");
    const skew = { ...base, phase: { state: "paused" as const, reason: "clock_skew" as const } };
    expect(statusBanner({ ...skew, clock_offset_ms: 7 * 60_000 + 12_000 }, t, "en")).toMatchObject({
      id: "paused:clock_skew",
      title: "This computer's clock is 7 min off",
      body: "Set the right time to keep syncing.",
    });
    expect(statusBanner({ ...skew, clock_offset_ms: -2 * 3_600_000 }, t, "en").title).toBe("This computer's clock is 2 hr off");
    expect(statusBanner(skew, t, "en").title).toBe("This computer's clock is off");
    const update = { ...base, phase: { state: "paused" as const, reason: "update_needed" as const } };
    expect(statusBanner({ ...update, update_from: "hub" }, t, "en")).toMatchObject({ title: "Update Koona Pin to keep syncing", body: "Home iMac has a newer version." });
    expect(statusBanner({ ...update, update_from: "gone" }, t, "en").body).toBe("Another of your computers has a newer version.");
    expect(statusBanner(update, t, "en").body).toBe("Another of your computers has a newer version.");
  });

  it("fills Sync details: the clock, the key's generation and what each computer has (frame 09)", () => {
    const now = new Date(2026, 9, 14, 15, 0).getTime();
    const at = (h: number, m: number, daysBack = 0) => new Date(2026, 9, 14 - daysBack, h, m).toISOString();
    expect(clockOffset(400, "en")).toBe("+0.4 sec");
    expect(clockOffset(-1200, "en")).toBe("-1.2 sec");
    expect(clockOffset(0, "en")).toBe("0 sec");
    expect(clockOffset(42_400, "en")).toBe("+42 sec");
    expect(clockOffset(3 * 3_600_000, "en")).toBe("+3 hr");
    expect(clockOffset(-7 * 60_000, "en")).toBe("-7 min");
    expect(detailTime(at(14, 2), t, "en", now)).toBe("2:02 PM");
    expect(detailTime(at(18, 40, 1), t, "en", now)).toBe("yesterday 6:40 PM");
    const status: SyncStatus = {
      ...base,
      device: { ...laptop, id: "7f3a0000-0000-0000-0000-00000000c21e" },
      last_sync_at: at(14, 2),
      clock_offset_ms: 400,
      epoch: 2,
      devices: [
        { ...hub, last_sync_at: at(14, 2) },
        { ...laptop, id: "7f3a0000-0000-0000-0000-00000000c21e" },
        device("pc", "Studio PC", { online: false, last_sync_at: at(18, 40, 1) }),
        device("new", "New PC", { online: false }),
      ],
    };
    const details = syncDetails(status, t, "en", now);
    expect(details).toMatchObject({
      state: "Online · synced 2:02 PM",
      main: "Home iMac",
      device: "Office laptop · 7f3a…c21e",
      clock: "+0.4 sec against the server",
      key: "Generation 2",
    });
    expect(details.computers.map((d) => `${d.name}: ${d.value}`)).toEqual([
      "Home iMac: up to 2:02 PM",
      "Studio PC: up to yesterday 6:40 PM · offline",
      "New PC: nothing yet · offline",
    ]);
    const unknown = syncDetails({ ...status, last_sync_at: null, clock_offset_ms: null, epoch: null }, t, "en", now);
    expect(unknown).toMatchObject({ state: "Online · not synced yet", clock: "Not known yet", key: "Not known yet" });
    expect(syncDetails({ ...status, phase: { state: "paused", reason: "clock_skew" } }, t, "en", now).state).toBe("Paused · check your clock · synced 2:02 PM");
  });
});
