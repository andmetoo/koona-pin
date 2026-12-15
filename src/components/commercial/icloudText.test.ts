// Koona Pin Commercial License (LICENSE-COMMERCIAL.md, see NOTICE.md in `commercial`).
import { describe, expect, it } from "vitest";
import i18n from "../../i18n";
import type { IcloudNotice, IcloudPause, IcloudRefusal, IcloudStatus } from "../../types";
import { firstExchange, icloudBanners, icloudCircle, icloudNoticeBanner, icloudPauseBanner, icloudRows, icloudStatusBanner, icloudSummary, libraryLabel, refusalText, syncMode } from "./icloudText";

const t = i18n.getFixedT("en");
const NOW = Date.parse("2026-12-14T12:00:00Z");
const off: IcloudStatus = {
  phase: "off",
  enabled: false,
  allowed: true,
  relay_on: false,
  zone: null,
  pause: null,
  last_sync_at: null,
  unsent: 0,
  waiting: 0,
  inbox: 0,
  kept: 0,
  quota_full: false,
  too_large: [],
  moving_to: null,
  move_needs_update: false,
  last_error: null,
  notices: [],
};
const on = (change: Partial<IcloudStatus> = {}): IcloudStatus => ({ ...off, phase: "idle", enabled: true, zone: "library-1", last_sync_at: "2026-12-14T11:58:00Z", ...change });
const paused = (pause: IcloudPause, notices: IcloudNotice[] = []) => on({ phase: "paused", pause, notices });

// Records, so a code added to the contract fails to compile here until it has words.
const PAUSES: Record<IcloudPause, true> = { signed_out: true, account_switched: true, zone_deleted: true, zone_purged: true, update_needed: true, not_supporter: true, relay_sync_on: true };
const NOTICES: Record<IcloudNotice, true> = { too_large: true, newer_records: true, update_needed: true, move_blocked: true, quota_full: true, account: true, copy_gone: true, failed: true };
const REFUSALS: Record<IcloudRefusal, true> = { not_supporter: true, relay_sync_on: true, already_on: true, off: true, paused: true, no_such_library: true, library_opening: true, failed: true };
const missing = (text: string | undefined | null) => !text || /^icloud\.|^sync\.|^common\./.test(text);

describe("iCloud sync's words", () => {
  it("every pause has a title, a line and at least one answer", () => {
    for (const pause of Object.keys(PAUSES) as IcloudPause[]) {
      const banner = icloudPauseBanner(pause, t);
      expect(banner.id).toBe(`pause:${pause}`);
      expect(missing(banner.title), pause).toBe(false);
      expect(missing(banner.body), pause).toBe(false);
      expect(banner.actions.length, pause).toBeGreaterThan(0);
      for (const action of banner.actions) expect(missing(action.label), pause).toBe(false);
    }
  });

  it("the pauses that ask offer the safe answer first", () => {
    expect(icloudPauseBanner("account_switched", t).actions.map((a) => a.kind)).toEqual(["turnOff", "useAccount"]);
    expect(icloudPauseBanner("zone_deleted", t).actions.map((a) => a.kind)).toEqual(["turnOff", "turnOnAgain"]);
    expect(icloudPauseBanner("zone_purged", t).actions.map((a) => a.kind)).toEqual(["turnOff", "turnOnAgain"]);
    expect(icloudPauseBanner("update_needed", t).actions.map((a) => a.kind)).toEqual(["update"]);
    expect(icloudPauseBanner("not_supporter", t).actions.map((a) => a.kind)).toEqual(["supporter"]);
    expect(icloudPauseBanner("relay_sync_on", t).actions.map((a) => a.kind)).toEqual(["manageRelay", "turnOff"]);
  });

  it("every notice has words", () => {
    for (const notice of Object.keys(NOTICES) as IcloudNotice[]) {
      const banner = icloudNoticeBanner(notice, on({ kept: 2, too_large: ["a"], last_error: "serviceUnavailable" }), ["A title"], t, "en");
      expect(banner, notice).not.toBeNull();
      expect(missing(banner!.title), notice).toBe(false);
      expect(missing(banner!.body), notice).toBe(false);
    }
  });

  it("one status at a time: a pause takes the place of «Synced» and says once what its notice would", () => {
    expect(icloudBanners(paused("signed_out", ["account"]), [], t, "en", NOW).map((b) => b.id)).toEqual(["pause:signed_out"]);
    expect(icloudBanners(paused("zone_deleted", ["copy_gone"]), [], t, "en", NOW).map((b) => b.id)).toEqual(["pause:zone_deleted"]);
    expect(icloudBanners(paused("update_needed", ["update_needed"]), [], t, "en", NOW).map((b) => b.id)).toEqual(["pause:update_needed"]);
    // What the pause does not say stays beside it.
    expect(icloudBanners(on({ phase: "paused", pause: "not_supporter", kept: 1, notices: ["newer_records"] }), [], t, "en", NOW).map((b) => b.id)).toEqual(["pause:not_supporter", "notice:newer_records"]);
    // What needs the person leads alone: «Synced» above it would say two things at once.
    expect(icloudBanners(on({ notices: ["quota_full"], quota_full: true }), [], t, "en", NOW).map((b) => b.id)).toEqual(["notice:quota_full"]);
    // The relay's sync on too: said in place of «Synced», with the way to its dialog.
    const both = icloudBanners(on(), [], t, "en", NOW, true);
    expect(both.map((b) => b.id)).toEqual(["relay"]);
    expect(both[0]).toMatchObject({ tone: "warn", title: "Koona relay sync is on for this library", actions: [{ kind: "manageRelay" }] });
    // An exchange under way is still said beside it.
    expect(icloudBanners(on({ phase: "syncing", notices: ["quota_full"], quota_full: true }), [], t, "en", NOW).map((b) => b.id)).toEqual(["syncing", "notice:quota_full"]);
  });

  it("the status: at rest, under way, and the first exchange with what is left", () => {
    expect(icloudStatusBanner(on(), t, "en", NOW)).toMatchObject({ id: "synced", tone: "ok", title: "Synced with iCloud 2 minutes ago" });
    expect(icloudStatusBanner(on({ last_sync_at: null }), t, "en", NOW)).toMatchObject({ id: "on", title: "iCloud sync is on" });
    expect(icloudStatusBanner(on({ phase: "syncing" }), t, "en", NOW)).toMatchObject({ id: "syncing", tone: "sync", running: true });
    const first = on({ phase: "syncing", last_sync_at: null, unsent: 1204 });
    expect(firstExchange(first)).toBe(true);
    expect(icloudStatusBanner(first, t, "en", NOW)).toMatchObject({ id: "first", running: true, body: "Keep Koona Pin open until it finishes. It goes on whenever the app is open." });
    expect(firstExchange(on({ phase: "syncing" }))).toBe(false);
  });

  it("a note too large names up to two bookmarks and counts the rest", () => {
    const status = on({ too_large: ["a", "b", "c", "d"], notices: ["too_large"] });
    const named = icloudNoticeBanner("too_large", status, ["First", "Second", "Third"], t, "en")!;
    expect(named.title).toBe("Notes too large to sync: 4");
    expect(named.body).toBe("“First”, “Second”, and 2 more. Shorten the note and the bookmark syncs.");
    expect(named.actions.map((a) => a.kind)).toEqual(["show"]);
    const one = icloudNoticeBanner("too_large", on({ too_large: ["a"] }), ["Only"], t, "en")!;
    expect(one.body).toBe("“Only”. Shorten the note and the bookmark syncs.");
    // A record that is no bookmark has no title: nothing to show, and no empty quotes.
    const unnamed = icloudNoticeBanner("too_large", on({ too_large: ["a"] }), [], t, "en")!;
    expect(unnamed.body).toBe("Shorten the longest notes and those bookmarks sync.");
    expect(unnamed.actions).toEqual([]);
  });

  it("no connection is «Offline», not a failure; another failure is said plainly", () => {
    expect(icloudNoticeBanner("failed", on({ last_error: "networkUnavailable" }), [], t, "en")).toMatchObject({ id: "notice:offline", title: "Offline" });
    expect(icloudNoticeBanner("failed", on({ last_error: "serviceUnavailable" }), [], t, "en")).toMatchObject({
      id: "notice:failed",
      body: "Koona Pin tries again by itself.",
    });
  });

  it("the rows count only what waits", () => {
    const when = () => "14:02";
    expect(icloudRows(on(), t, "en", when).map((r) => r.key)).toEqual(["lastSync"]);
    expect(icloudRows(on({ last_sync_at: null }), t, "en", when)[0].value).toBe("Not yet");
    expect(icloudRows(on({ unsent: 1500, inbox: 2, kept: 1 }), t, "en", when).map((r) => [r.key, r.value])).toEqual([
      ["lastSync", "14:02"],
      ["unsent", "1,500"],
      ["inbox", "2"],
      ["kept", "1"],
    ]);
  });

  it("the one line of Settings and the Supporter dialog", () => {
    expect(icloudSummary(null, t, "en")).toBeNull();
    expect(icloudSummary(off, t, "en")).toBeNull();
    expect(icloudSummary(on(), t, "en", NOW)).toEqual({ tone: "ok", text: "iCloud · synced 2 minutes ago" });
    expect(icloudSummary(on({ phase: "syncing" }), t, "en", NOW)).toEqual({ tone: "sync", text: "iCloud · syncing…" });
    expect(icloudSummary(paused("signed_out"), t, "en", NOW)).toEqual({ tone: "warn", text: "iCloud · Not signed in to iCloud" });
    expect(icloudSummary(on({ quota_full: true, notices: ["quota_full"] }), t, "en", NOW)).toEqual({ tone: "warn", text: "iCloud · iCloud storage is full" });
    // Records kept for a newer build are no trouble for the line.
    expect(icloudSummary(on({ kept: 1, notices: ["newer_records"] }), t, "en", NOW)?.tone).toBe("ok");
    // As the dialog's dot: a note too large or a move that waits keeps nothing else from syncing.
    expect(icloudSummary(on({ too_large: ["a"], notices: ["too_large"] }), t, "en", NOW)?.tone).toBe("ok");
    expect(icloudSummary(on({ notices: ["move_blocked"] }), t, "en", NOW)?.tone).toBe("ok");
  });

  it("the phone's circle", () => {
    expect(icloudCircle(off)).toBe("offline");
    expect(icloudCircle(on())).toBe("synced");
    expect(icloudCircle(on({ phase: "syncing" }))).toBe("syncing");
    expect(icloudCircle(paused("signed_out"))).toBe("offline");
    expect(icloudCircle(paused("account_switched"))).toBe("error");
    expect(icloudCircle(on({ last_error: "networkUnavailable", notices: ["failed"] }))).toBe("offline");
    expect(icloudCircle(on({ last_error: "serviceUnavailable", notices: ["failed"] }))).toBe("error");
    expect(icloudCircle(on({ quota_full: true, notices: ["quota_full"] }))).toBe("error");
  });

  it("every refusal has words, except the one the overview shows", () => {
    for (const refusal of Object.keys(REFUSALS) as IcloudRefusal[]) {
      const text = refusalText(refusal, null, t);
      if (refusal === "already_on") expect(text).toBeNull();
      else expect(missing(text), refusal).toBe(false);
    }
    // iCloud's code is for support, not for the person.
    expect(refusalText("failed", "notAuthenticated", t)).toBe("Couldn’t reach iCloud. Check that this device is signed in to iCloud and online, then try again.");
    expect(refusalText("failed", "networkUnavailable", t)).toBe("This device is offline. Connect to the internet and try again.");
    expect(refusalText("relay_sync_on", null, t)).toBe("Koona relay sync is on for this library. Turn it off first: a library syncs one way at a time.");
  });

  it("a library is named by the day its first device made it", () => {
    expect(libraryLabel({ zone: "z", created_at: "2026-10-12T09:30:00Z", current: false }, t, "en")).toBe("Join the library from Oct 12, 2026");
    expect(libraryLabel({ zone: "z", created_at: null, current: false }, t, "en")).toBe("Join the library in iCloud");
  });

  it("one sync mode a library: iCloud's dialog while it is on, the relay's while that is, else the choice", () => {
    expect(syncMode(on(), false)).toBe("icloud");
    expect(syncMode(paused("relay_sync_on"), true)).toBe("icloud");
    expect(syncMode(off, true)).toBe("relay");
    expect(syncMode(off, false)).toBe("choose");
    expect(syncMode(null, false)).toBe("choose");
  });
});
