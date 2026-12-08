import { type ComponentType, useEffect, useMemo } from "react";
import { onBack } from "../../../platform/back";
import { SheetHandleContext } from "../ui/Sheet";
import { SHEETS } from "./registry";
import type { SheetEntry } from "./useSheets";

/** The one layer of sheets over the screens: one shared scrim, then each open sheet in its host. */
export function SheetLayer({ entries, close, exited }: { entries: SheetEntry[]; close: (id?: number) => void; exited: (id: number) => void }) {
  const active = entries.filter((e) => !e.leaving);
  const topActive = active.at(-1) ?? null;
  const hasActive = active.length > 0;
  const allLeaving = entries.length > 0 && !hasActive;

  useEffect(() => {
    if (!hasActive) return;
    const onDocKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape" || e.isComposing || e.keyCode === 229 || e.defaultPrevented || document.querySelector("dialog[open]")) return;
      e.preventDefault();
      e.stopPropagation();
      close();
    };
    document.addEventListener("keydown", onDocKey);
    return () => document.removeEventListener("keydown", onDocKey);
  }, [hasActive, close]);

  return (
    <>
      {entries.length > 0 && (
        <div className="ph-scrim" aria-hidden="true" data-leaving={allLeaving || undefined} onClick={() => topActive && close(topActive.id)} />
      )}
      {entries.map((entry) => (
        <SheetHost
          key={entry.id}
          entry={entry}
          isTop={topActive?.id === entry.id}
          under={!entry.leaving && topActive !== null && entry.id !== topActive.id}
          close={close}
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
  exited,
}: {
  entry: SheetEntry;
  isTop: boolean;
  under: boolean;
  close: (id: number) => void;
  exited: (id: number) => void;
}) {
  const { id, place, leaving, kind } = entry;
  // Back closes it while it is open, at the place it took when it opened: above the stack and
  // what was open before it.
  useEffect(() => {
    if (leaving) return;
    return onBack(() => {
      close(id);
      return true;
    }, place);
  }, [id, place, leaving, close]);
  const handle = useMemo(() => ({ leaving, isTop, close: () => close(id), exited: () => exited(id) }), [leaving, isTop, id, close, exited]);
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
