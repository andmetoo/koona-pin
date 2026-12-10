import { ReactNode, useRef } from "react";
import { Check, CircleAlert } from "lucide-react";
import { Icon } from "../icons";
import { useOverDialogs } from "./overDialogs";

/** Dark notice 44 px at the bottom centre (frame «12 · Ошибки»). */
export function Toast({
  children,
  action,
  tone = "status",
  docked = false,
  glass = false,
  raise,
}: {
  children: ReactNode;
  action?: ReactNode;
  tone?: "status" | "alert";
  /** In the column above the selection bar instead of the bottom of the window (frame 27). */
  docked?: boolean;
  /** Glass with a check (2026-10-16): «Saved to Design · Undo» after a link is added. */
  glass?: boolean;
  /** What makes it a new notice (the notice itself): a new one is raised over an open dialog. */
  raise: unknown;
}) {
  const ref = useRef<HTMLDivElement>(null);
  // At the bottom of the window it stays readable over an open dialog; docked, it sits in the column.
  const place = useOverDialogs(ref, { on: !docked, raise });
  if (glass)
    return place(
      <div ref={ref} role={tone} data-glass-toast data-docked={docked || undefined} className={`glass-toast ${docked ? "max-w-full" : "fixed"}`}>
        <Icon icon={Check} size={15} strokeWidth={2.25} className="shrink-0 text-accent" />
        <span className="min-w-0">{children}</span>
        {action}
      </div>,
    );
  return place(
    <div
      ref={ref}
      role={tone}
      data-toast
      data-docked={docked || undefined}
      className={`flex min-h-11 toast-in items-center gap-3 rounded-xl bg-toast px-4 py-2 text-sm text-white shadow-menu ${docked ? "max-w-full" : "fixed bottom-6 left-1/2 z-40 max-w-[calc(100vw-32px)] -translate-x-1/2"}`}
    >
      {tone === "alert" && <Icon icon={CircleAlert} className="shrink-0 text-[var(--np-toast-danger)]" />}
      <span>{children}</span>
      {action}
    </div>,
  );
}

/**
 * Non-interactive fading exit pill rendered briefly after a notice clears so toasts glide out smoothly
 * without holding `role="status"` / `[data-toast]` / `[data-glass-toast]` or entering modal `<dialog>` layers.
 */
export function ToastGhost({
  children,
  action,
  tone = "status",
  docked = false,
  glass = false,
  onDone,
}: {
  children: ReactNode;
  action?: ReactNode;
  tone?: "status" | "alert";
  docked?: boolean;
  glass?: boolean;
  onDone: () => void;
}) {
  if (glass)
    return (
      <div
        aria-hidden="true"
        data-toast-leaving
        data-docked={docked || undefined}
        onAnimationEnd={(e) => {
          if (e.target === e.currentTarget) onDone();
        }}
        className={`glass-toast glass-toast-out pointer-events-none select-none ${docked ? "max-w-full" : "fixed"}`}
      >
        <Icon icon={Check} size={15} strokeWidth={2.25} className="shrink-0 text-accent" />
        <span className="min-w-0">{children}</span>
        {action}
      </div>
    );
  return (
    <div
      aria-hidden="true"
      data-toast-leaving
      data-docked={docked || undefined}
      onAnimationEnd={(e) => {
        if (e.target === e.currentTarget) onDone();
      }}
      className={`toast-out pointer-events-none select-none flex min-h-11 items-center gap-3 rounded-xl bg-toast px-4 py-2 text-sm text-white shadow-menu ${docked ? "max-w-full" : "fixed bottom-6 left-1/2 z-40 max-w-[calc(100vw-32px)] -translate-x-1/2"}`}
    >
      {tone === "alert" && <Icon icon={CircleAlert} className="shrink-0 text-[var(--np-toast-danger)]" />}
      <span>{children}</span>
      {action}
    </div>
  );
}

const TONES = {
  danger: "bg-danger-soft text-on-danger-soft",
  accent: "bg-accent-soft text-on-accent-soft",
  quiet: "bg-panel text-ink",
} as const;

/**
 * Plate over the content: an error, the soft accent, such as the inbox
 * banner, or the quiet panel of an offer, such as the import on a new
 * library (sheet 43).
 */
export function Banner({
  children,
  action,
  tone = "danger",
  icon,
  label,
}: {
  children: ReactNode;
  action?: ReactNode;
  tone?: "danger" | "accent" | "quiet";
  /** The accent icon on the left; an error always has the alert sign. */
  icon?: ReactNode;
  /**
   * An accent banner with a name is a region, not a live one: the inbox
   * banner would otherwise be read out again with every new link.
   */
  label?: string;
}) {
  return (
    <div
      role={tone === "danger" ? "alert" : label ? "region" : "status"}
      aria-label={label}
      className={`flex items-center justify-between gap-5 rounded-xl px-4 py-3 text-sm ${TONES[tone]}`}
    >
      <span className="flex min-w-0 items-start gap-2.5 [overflow-wrap:anywhere]">
        {tone === "danger" ? (
          <Icon icon={CircleAlert} className="mt-px shrink-0" />
        ) : (
          icon && <span className={`mt-px flex shrink-0 ${tone === "quiet" ? "text-icon" : "text-accent"}`}>{icon}</span>
        )}
        <span>{children}</span>
      </span>
      {action}
    </div>
  );
}
