import type { ReactNode } from "react";
import { TriangleAlert } from "lucide-react";
import { capabilities } from "../platform/capabilities";
import { Icon } from "./icons";

// The pieces the Supporter dialogs share: the Paddle purchase (SupporterDialog.tsx) and the Mac App
// Store build's (StoreSupporterDialog.tsx).

/** What Supporter gives; «reading» is the themes and fonts of the Aa panel (NP-124). */
const ALL_PERKS = ["sync", "backups", "reading", "badge"] as const;
/**
 * A computer's build without the folder picker (the Mac App Store's, which keeps no access to a
 * picked folder yet) has no backup folders to offer, so it does not list them. A phone, which has
 * neither capability, names the perk as text: it is the computers'.
 */
export const PERKS = ALL_PERKS.filter((perk) => perk !== "backups" || capabilities.folder_picker || !capabilities.file_manager);
/** Paddle's answer on its way: a quiet bar in the line's room, no amount to swap. */
export function PricePending() {
  return <span aria-hidden data-price-pending className="inline-block h-[1em] w-24 animate-pulse rounded bg-secondary align-middle" />;
}

export function FailureNote({ text }: { text: string }) {
  return (
    <p role="alert" className="mt-3 flex gap-2 rounded-lg bg-danger-soft px-3 py-2.5 text-xs leading-[17px] text-on-danger-soft">
      <Icon icon={TriangleAlert} size={14} className="mt-px shrink-0" />
      {text}
    </p>
  );
}

/** A plan to choose; without `onSelect`, the one plan of a step, shown chosen and with no radio. */
export function PlanCard({
  checked,
  onSelect,
  name,
  price,
  badge,
  wide = false,
}: {
  checked: boolean;
  onSelect?: () => void;
  name: string;
  price: ReactNode;
  badge: string | null;
  /** Across both columns: the one-time purchase under the two subscriptions. */
  wide?: boolean;
}) {
  const className = `flex flex-col gap-1.5 rounded-[10px] px-3.5 py-3 text-left transition-colors duration-150 ${wide ? "col-span-2" : ""} ${
    checked ? "bg-accent-soft shadow-[inset_0_0_0_1.5px_var(--np-accent)]" : "border border-border bg-card hover:bg-hover"
  }`;
  const content = (
    <>
      <span className="flex items-center gap-2">
        {onSelect && (
          <span
            aria-hidden
            className={`flex size-4 shrink-0 items-center justify-center rounded-full ${checked ? "bg-accent" : "border-[1.5px] border-faint"}`}
          >
            {checked && <span className="size-1.5 rounded-full bg-on-accent" />}
          </span>
        )}
        <span className="flex-1 text-sm font-medium whitespace-nowrap">{name}</span>
        {/* The wide card not chosen gives its badge a tint (sheet 45): on bg-card a bg-card pill vanishes. */}
        {badge && (
          <span className={`rounded-full px-2 py-px text-2xs font-medium whitespace-nowrap text-accent ${wide && !checked ? "bg-accent-soft" : "bg-card"}`}>
            {badge}
          </span>
        )}
      </span>
      <span className={`${onSelect ? "pl-6" : ""} text-lg font-semibold`}>{price}</span>
    </>
  );
  if (!onSelect) return <div className={className}>{content}</div>;
  return (
    <button type="button" role="radio" aria-checked={checked} onClick={onSelect} className={className}>
      {content}
    </button>
  );
}

/** A field's room in the unseen sizing copy: no label element, no input, so tests find one field. */
export function SizingField({ label, note }: { label: string; note: string | null }) {
  return (
    <div className="flex flex-col gap-1.5">
      <p className="text-xs font-medium">{label}</p>
      <div className="field">&nbsp;</div>
      {note && <p className="text-xs">{note}</p>}
    </div>
  );
}
