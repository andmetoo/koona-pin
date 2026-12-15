import { useCallback, useEffect, useRef, useState } from "react";
import { api, isTauri } from "../services/api";
import { describeError } from "../services/errors";
import { preference } from "../services/preferences";
import { capabilities } from "../platform/capabilities";
import type { AppSettings, BackupCopy, IcloudStatus, LibraryStatus, SupporterStatus, SyncStatus } from "../types";
import { newerSync } from "./syncOrder";

/** Supporter (NP-066, sheet 45) and sync between a Supporter's devices (commercial/sync, sheet 46). */
export function useSupporter() {
  /** The plan as kept; no request behind it. */
  const [supporter, setSupporter] = useState<SupporterStatus | null>(null);
  const [sync, setSyncState] = useState<SyncStatus | null>(null);
  /** Every status goes through here, events and command answers: an older one doesn't replace a newer. */
  const setSync = useCallback((status: SyncStatus) => setSyncState((shown) => newerSync(shown, status)), []);
  /** The Supporter badge's heart in the colour of the season; a perk the dialog turns off. */
  const [badge, setBadge] = useState(() => preference("supporterBadge", ["on", "off"], "on") === "on");
  useEffect(() => {
    let alive = true;
    let updated = false;
    const stop = api.onSupporterStatus((status) => {
      if (!alive) return;
      updated = true;
      setSupporter(status);
    });
    void api
      .getSupporterStatus()
      .then((status) => {
        if (alive && !updated) setSupporter(status);
      })
      .catch(() => {});
    return () => {
      alive = false;
      stop();
    };
  }, []);
  useEffect(() => {
    let alive = true;
    const stop = api.onSyncStatus((status) => {
      if (alive) setSync(status);
    });
    void api
      .getSyncStatus()
      .then((status) => alive && setSync(status))
      .catch(() => {});
    return () => {
      alive = false;
      stop();
    };
  }, [setSync]);
  const { icloud, setIcloud } = useIcloud();
  return { supporter, sync, setSync, icloud, setIcloud, badge, setBadge };
}

/**
 * iCloud sync of the open library (commercial/sync/icloud.rs): asked only where the build has it
 * (`capabilities.icloud_sync`, the App Store builds); null everywhere else, and nothing is shown.
 */
function useIcloud() {
  const [icloud, setIcloud] = useState<IcloudStatus | null>(null);
  useEffect(() => {
    if (!capabilities.icloud_sync) return;
    let alive = true;
    let updated = false;
    const stop = api.onIcloudStatus((status) => {
      if (!alive) return;
      updated = true;
      setIcloud(status);
    });
    void api
      .getIcloudStatus()
      .then((status) => alive && !updated && setIcloud(status))
      .catch(() => {});
    return () => {
      alive = false;
      stop();
    };
  }, []);
  return { icloud, setIcloud };
}

/**
 * The library's health after it opened: damage the background check found (sheet 33) with the
 * newest readable copy to offer, and a file the opening moved aside.
 */
export function useLibraryHealth() {
  const [damaged, setDamaged] = useState(false);
  /** The newest readable copy, offered by the damage banner (sheet 33). */
  const [latestCopy, setLatestCopy] = useState<BackupCopy | null>(null);
  /** Bumped after a restore: the settings count the copies again. */
  const [dataVersion, setDataVersion] = useState(0);
  const [movedAside, setMovedAside] = useState("");
  useEffect(() => {
    if (!isTauri()) return;
    let alive = true;
    let updated = false;
    // The background integrity check reports damage after the start.
    const apply = (status: LibraryStatus) => {
      if (!alive || status.state !== "ready") return;
      updated = true;
      setDamaged(status.damaged);
      if (status.moved_aside) setMovedAside(status.moved_aside);
    };
    const off = api.onLibraryStatus(apply);
    void api.getLibraryStatus().then((status) => {
      if (!updated) apply(status);
    }).catch(() => {});
    return () => {
      alive = false;
      off();
    };
  }, []);
  useEffect(() => {
    if (!damaged) return setLatestCopy(null);
    let alive = true;
    void api
      .listBackups()
      .then((copies) => alive && setLatestCopy(copies.find((copy) => copy.bookmarks !== null) ?? null))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [damaged]);
  return { damaged, latestCopy, dataVersion, setDataVersion, movedAside, setMovedAside };
}

/** Settings (NP-124 and before): read again each time the page opens. */
export function useAppSettings(page: string, say: (text: string, alert?: boolean) => void) {
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const seq = useRef(0);
  const sayRef = useRef(say);
  sayRef.current = say;
  // Once at start too, quietly: the page then opens with its rows as they are, not with rows
  // that appear when the answer comes (a Mac's «keep in the menu bar»). A library that is not
  // open yet answers when the page opens.
  useEffect(() => {
    void api.getAppSettings().then((loaded) => setSettings((known) => known ?? loaded), () => {});
  }, []);
  useEffect(() => {
    if (page !== "settings") return;
    let alive = true;
    const id = ++seq.current;
    api
      .getAppSettings()
      .then((loaded) => alive && id === seq.current && setSettings(loaded))
      .catch((err) => alive && id === seq.current && sayRef.current(describeError(err), true));
    return () => {
      alive = false;
    };
  }, [page]);
  return { settings, setSettings };
}

/**
 * A restored library starts with iCloud sync off (docs/decisions.md): whether a restore made
 * through `surface` just turned it off, so its result can say so and offer the way back.
 * `restored` is called once the restore went through; it reads the status again, and the status's
 * own events are followed after it.
 */
export function useIcloudAfterRestore(icloud: IcloudStatus | null, setIcloud: (status: IcloudStatus) => void, surface: string | null) {
  const [wasOn, setWasOn] = useState(false);
  const [done, setDone] = useState(false);
  const enabled = !!icloud?.enabled;
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;
  // As the surface opens: what a restore made from it would turn off.
  useEffect(() => {
    setWasOn(enabledRef.current);
    setDone(false);
  }, [surface]);
  // A status that answers only after the surface opened still counts as «was on».
  useEffect(() => {
    if (enabled && !done) setWasOn(true);
  }, [enabled, done]);
  const restored = useCallback(async () => {
    if (!capabilities.icloud_sync) return;
    setDone(true);
    const now = await api.getIcloudStatus().catch(() => null);
    if (now) setIcloud(now);
  }, [setIcloud]);
  // From the status as it stands, not from one read of it: sync that goes off a moment after the
  // restore answered (its event comes later) is still said.
  return { turnedOff: done && wasOn && !enabled, restored };
}
