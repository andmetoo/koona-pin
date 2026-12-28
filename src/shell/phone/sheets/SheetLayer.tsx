import { type ComponentType, useCallback, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { onBack } from "../../../platform/back";
import { type SheetClosePolicy, type SheetHandle, SheetHandleContext } from "../ui/Sheet";
import { SHEETS } from "./registry";
import type { SheetEntry } from "./useSheets";

/** The one layer of sheets over the screens: one shared scrim, then each open sheet in its host. */
export function SheetLayer({ entries, close, exited }: { entries: SheetEntry[]; close: (id?: number) => void; exited: (id: number) => void }) {
  const active = entries.filter((e) => !e.leaving);
  const activeRef = useRef(active);
  activeRef.current = active;
  const topActive = active.at(-1) ?? null;
  const hasActive = active.length > 0;
  const allLeaving = entries.length > 0 && !hasActive;
  const closePolicies = useRef(new Map<number, SheetClosePolicy>());

  const setClosePolicy = useCallback((id: number, policy: SheetClosePolicy | null) => {
    if (policy) closePolicies.current.set(id, policy);
    else closePolicies.current.delete(id);
  }, []);

  const requestClose = useCallback(
    (id?: number) => {
      const currentActive = activeRef.current;
      const target = id === undefined ? currentActive.at(-1) : currentActive.find((e) => e.id === id);
      if (!target) return true;
      const policy = closePolicies.current.get(target.id);
      if (policy?.locked) return true;
      if (policy?.onRequestClose) {
        policy.onRequestClose();
        return true;
      }
      close(target.id);
      return true;
    },
    [close],
  );

  useEffect(() => {
    if (!hasActive) return;
    const onDocKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape" || e.isComposing || e.keyCode === 229 || e.defaultPrevented || document.querySelector("dialog[open]")) return;
      e.preventDefault();
      e.stopPropagation();
      requestClose();
    };
    document.addEventListener("keydown", onDocKey);
    return () => document.removeEventListener("keydown", onDocKey);
  }, [hasActive, requestClose]);

  return (
    <>
      {entries.length > 0 && (
        <div className="ph-scrim" aria-hidden="true" data-leaving={allLeaving || undefined} onClick={() => topActive && requestClose(topActive.id)} />
      )}
      {entries.map((entry) => (
        <SheetHost
          key={entry.id}
          entry={entry}
          isTop={topActive?.id === entry.id}
          under={!entry.leaving && topActive !== null && entry.id !== topActive.id}
          close={close}
          requestClose={requestClose}
          setClosePolicy={setClosePolicy}
          exited={exited}
        />
      ))}
    </>
  );
}

function SheetHost({
  entry,
  isTop,
  under,
  close,
  requestClose,
  setClosePolicy,
  exited,
}: {
  entry: SheetEntry;
  isTop: boolean;
  under: boolean;
  close: (id: number) => void;
  requestClose: (id: number) => boolean;
  setClosePolicy: (id: number, policy: SheetClosePolicy | null) => void;
  exited: (id: number) => void;
}) {
  const { id, place, leaving, kind } = entry;
  useEffect(() => () => setClosePolicy(id, null), [id, setClosePolicy]);
  // Back closes it while it is open, at the place it took when it opened: above the stack and
  // what was open before it. A layout effect: from its first frame on, not a moment after it, when
  // Back would still go to the screen underneath.
  useLayoutEffect(() => {
    if (leaving) return;
    return onBack(() => requestClose(id), place);
  }, [id, place, leaving, requestClose]);
  const handle = useMemo<SheetHandle>(
    () => ({
      leaving,
      isTop,
      close: () => close(id),
      exited: () => {
        setClosePolicy(id, null);
        exited(id);
      },
      setClosePolicy: (policy) => setClosePolicy(id, policy),
    }),
    [leaving, isTop, id, close, setClosePolicy, exited],
  );
  const Component = SHEETS[kind] as ComponentType<{ props: unknown }>;
  return (
    <div
      className="ph-sheet-host"
      data-sheet-id={id}
      data-sheet-kind={kind}
      data-leaving={leaving || undefined}
      data-under={under || undefined}
      inert={under || leaving || undefined}
    >
      <SheetHandleContext.Provider value={handle}>
        <Component props={entry.props} />
      </SheetHandleContext.Provider>
    </div>
  );
}
