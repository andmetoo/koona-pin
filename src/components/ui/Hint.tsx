import { ReactNode } from "react";

export function Kbd({
  children,
  className = "",
  tone = "subtle",
}: {
  children: ReactNode;
  className?: string;
  tone?: "subtle" | "accent";
}) {
  const base = tone === "accent" ? "bg-on-accent/15 text-on-accent" : "bg-secondary text-subtle";
  return <kbd className={`rounded-xs px-1.5 py-px font-sans text-2xs ${base} ${className}`}>{children}</kbd>;
}

/**
 * A dark hint under the element with an optional key (frame «13 · Фокус и
 * клавиши»): after 500 ms of hover, at once on keyboard focus. Without
 * `show` the wrapper stays and only the hint goes, so toggling it never
 * remounts the element inside (and never drops its focus).
 */
export function Hint({
  label,
  keys,
  children,
  side = "bottom",
  align = "center",
  show = true,
  tooltipClassName = "",
}: {
  label: string;
  keys?: string;
  children: ReactNode;
  /** `right`: beside the element, for the strip of a narrow window, where a bubble below would leave the window. */
  side?: "bottom" | "top" | "right";
  /** `start`/`end`: anchor the bubble's left/right edge to the element's to avoid clipping near edges. */
  align?: "start" | "center" | "end";
  show?: boolean;
  tooltipClassName?: string;
}) {
  const alignClass = align === "start" ? "left-0" : align === "end" ? "right-0" : "left-1/2 -translate-x-1/2";
  return (
    <span className="group/hint relative inline-flex">
      {children}
      {show && <span
        role="tooltip"
        className={`pointer-events-none absolute z-50 flex ${side === "right" ? "top-1/2 left-full ml-2 -translate-y-1/2" : `${alignClass} ${side === "bottom" ? "top-full mt-1.5" : "bottom-full mb-1.5"}`} items-center gap-2 whitespace-nowrap rounded-md bg-toast px-2 py-1 text-xs text-white opacity-0 transition-opacity duration-150 group-hover/hint:opacity-100 group-hover/hint:delay-500 group-has-[:focus-visible]/hint:opacity-100 ${tooltipClassName}`}
      >
        {label}
        {keys && <kbd className="rounded-xs bg-white/15 px-1.5 font-sans text-2xs">{keys}</kbd>}
      </span>}
    </span>
  );
}
