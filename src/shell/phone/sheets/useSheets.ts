import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { openPlace } from "../../../platform/back";
import { selection } from "../../../platform/haptics";
import type { SheetKind, SheetRequest } from "./registry";

/** An open sheet: its kind and props, its place in Back's order, and whether it is leaving. */
export type SheetEntry = SheetRequest & {
  id: number;
  place: number;
  leaving: boolean;
  /** What had focus when it opened: focus goes back there when it is gone. */
  opener: Element | null;
};

/**
 * The phone's sheets (NP-072b): `open({ kind, props })` puts a sheet of a kind registered in
 * ./registry.ts over everything (over another sheet too) and returns its id; `close()` closes the
 * top one, `close(id)` that one. Each open sheet answers system Back above the screens' stack.
 */
export type Sheets = {
  open: (request: SheetRequest) => number;
  close: (id?: number) => boolean;
  closeAll: () => void;
  /** Closes every open sheet of this kind; the others stay. */
  closeKind: (kind: SheetKind) => void;
  /** A sheet of this kind is open and not leaving. */
  isOpen: (kind: SheetKind) => boolean;
};

export const SheetsContext = createContext<Sheets | null>(null);

/** The sheets of the phone shell. */
export function useSheets(): Sheets {
  const sheets = useContext(SheetsContext);
  if (!sheets) throw new Error("useSheets outside the phone shell");
  return sheets;
}

/** How long a leaving sheet may take before it is removed anyway (its exit is ~350 ms). */
const EXIT_MS = 600;

/** Shallow equality for sheet props, handling function identities and arrays safely without JSON.stringify. */
function sameSheetProps(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  if (a === b) return true;
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  return keysA.every((key) => {
    if (!Object.prototype.hasOwnProperty.call(b, key)) return false;
    const va = a[key];
    const vb = b[key];
    if (Object.is(va, vb)) return true;
    return Array.isArray(va) && Array.isArray(vb) && va.length === vb.length && va.every((item, i) => Object.is(item, vb[i]));
  });
}

/** Sheets of which at most one active instance should be open at a time. */
const SINGLETONS = new Set<SheetKind>([
  "you",
  "supporter",
  "plan",
  "signIn",
  "deleteAccount",
  "readerLook",
  "edit",
  "newLink",
  "listImport",
  "shareList",
  "collectionPicker",
  "bookmarkMenu",
  "feedMenu",
  "finishReading",
  "thanks",
]);

/** Resolves the underlying trigger before a leaving sheet's control or blurred body hijacks focus restoration. */
function resolveOpener(active: Element | null, entries: SheetEntry[]): Element | null {
  if (active instanceof Element) {
    const host = active.closest("[data-sheet-id]");
    if (host) {
      const owner = entries.find((e) => e.id === Number(host.getAttribute("data-sheet-id")));
      if (owner?.leaving) return owner.opener;
    }
  }
  if (!active || active === document.body || active === document.documentElement) {
    let latestLeavingIdx = -1;
    for (let i = entries.length - 1; i >= 0; i--) {
      if (entries[i].leaving) {
        latestLeavingIdx = i;
        break;
      }
    }
    if (latestLeavingIdx >= 0) {
      const latestLeaving = entries[latestLeavingIdx];
      const covered = entries.some(
        (e, i) => !e.leaving && (e.place > latestLeaving.place || (e.place === latestLeaving.place && i > latestLeavingIdx)),
      );
      if (!covered) return latestLeaving.opener;
    }
  }
  return active;
}

/** The sheets' state, held by the shell: the open entries and the API over them. */
export function useSheetState() {
  const [entries, setEntries] = useState<SheetEntry[]>([]);
  const entriesRef = useRef(entries);
  entriesRef.current = entries;
  const nextId = useRef(1);
  const timers = useRef(new Map<number, number>());

  useEffect(() => {
    const map = timers.current;
    return () => {
      for (const timer of map.values()) window.clearTimeout(timer);
      map.clear();
    };
  }, []);

  const exited = useCallback((id: number) => {
    const timer = timers.current.get(id);
    if (timer !== undefined) {
      window.clearTimeout(timer);
      timers.current.delete(id);
    }
    const entryIndex = entriesRef.current.findIndex((e) => e.id === id);
    if (entryIndex < 0) return;
    const entry = entriesRef.current[entryIndex];
    const host = document.querySelector(`[data-sheet-id="${id}"]`);
    const active = document.activeElement;
    const coveredByOpenSheet = entriesRef.current.some(
      (e, i) => i !== entryIndex && !e.leaving && (e.place > entry.place || (e.place === entry.place && i > entryIndex)),
    );
    entriesRef.current = entriesRef.current.filter((e) => e.id !== id);
    setEntries(entriesRef.current);
    const opener = entry.opener;
    const focusInSheetOrLost =
      !active ||
      active === document.body ||
      active === document.documentElement ||
      !!host?.contains(active) ||
      (opener instanceof HTMLElement && active instanceof HTMLElement && active.hasAttribute("data-sheet") && active.contains(opener));
    if (!coveredByOpenSheet && focusInSheetOrLost && opener instanceof HTMLElement && opener.isConnected && !opener.closest("[inert]")) {
      opener.focus({ preventScroll: true });
    }
  }, []);

  const leave = useCallback(
    (ids: number[]) => {
      const pending = ids.filter((id) => entriesRef.current.some((e) => e.id === id && !e.leaving));
      if (!pending.length) return;
      entriesRef.current = entriesRef.current.map((e) => (pending.includes(e.id) ? { ...e, leaving: true } : e));
      setEntries(entriesRef.current);
      for (const id of pending) {
        if (timers.current.has(id)) continue;
        timers.current.set(
          id,
          window.setTimeout(() => exited(id), EXIT_MS),
        );
      }
    },
    [exited],
  );

  const sheets = useMemo<Sheets>(
    () => ({
      open: (request) => {
        if (SINGLETONS.has(request.kind)) {
          const active = entriesRef.current.filter((e) => !e.leaving);
          const existing = active.find((e) => e.kind === request.kind);
          if (existing) {
            const isTop = active.at(-1)?.id === existing.id;
            const sameProps = sameSheetProps(existing.props as Record<string, unknown>, request.props as Record<string, unknown>);
            if (isTop && sameProps) return existing.id;
            const opener = isTop ? existing.opener : resolveOpener(document.activeElement, entriesRef.current);
            if (!isTop) {
              leave([existing.id]);
            } else {
              entriesRef.current = entriesRef.current.filter((e) => e.id !== existing.id);
            }
            const id = nextId.current++;
            if (request.kind === "bookmarkMenu" || request.kind === "feedMenu") void selection();
            const entry = {
              ...request,
              id,
              place: openPlace(),
              leaving: false,
              opener,
            } as SheetEntry;
            entriesRef.current = [...entriesRef.current, entry];
            setEntries(entriesRef.current);
            return id;
          }
        }
        const id = nextId.current++;
        // A long-press menu opens with a tick (docs/mobile-design.md, Motion).
        if (request.kind === "bookmarkMenu" || request.kind === "feedMenu") void selection();
        const entry = {
          ...request,
          id,
          place: openPlace(),
          leaving: false,
          opener: resolveOpener(document.activeElement, entriesRef.current),
        } as SheetEntry;
        entriesRef.current = [...entriesRef.current, entry];
        setEntries(entriesRef.current);
        return id;
      },
      close: (id) => {
        const open = entriesRef.current.filter((e) => !e.leaving);
        const target = id === undefined ? open[open.length - 1] : open.find((e) => e.id === id);
        if (!target) return false;
        leave([target.id]);
        return true;
      },
      closeAll: () => leave(entriesRef.current.filter((e) => !e.leaving).map((e) => e.id)),
      closeKind: (kind) => leave(entriesRef.current.filter((e) => e.kind === kind && !e.leaving).map((e) => e.id)),
      isOpen: (kind) => entriesRef.current.some((e) => e.kind === kind && !e.leaving),
    }),
    [leave],
  );

  return { entries, sheets, exited };
}
