import type { ReactNode } from "react";

/*
 * Every page's title stands on one line (2.25.1): 8 px under the window bar, centred in a 36 px row,
 * 32 px in from the sidebar (24 px in a narrow window), 22 px semibold with its count beside it.
 * The library toolbar, Settings, Duplicates, Link check, Feeds and Sort inbox all take it from here,
 * so «Reading» and «All feeds» can't drift apart again when the mode changes.
 */

/** The page's side inset. */
export const pageInset = (narrow: boolean) => (narrow ? "px-6" : "px-8");
/** The start side alone, for a column whose far edge follows its own rows (the feed list). */
export const pageInsetStart = (narrow: boolean) => (narrow ? "pl-6" : "pl-8");
/** Right-side inset for top headers that reserve room for integrated window controls. */
export const toolbarEndInset = (narrow: boolean, reserveControls = true) =>
  reserveControls
    ? narrow
      ? "pr-[max(1.5rem,calc(0.75rem+var(--win-controls-end,0px)))]"
      : "pr-[max(2rem,calc(1rem+var(--win-controls-end,0px)))]"
    : narrow
      ? "pr-6"
      : "pr-8";
/*
 * On a pane that scrolls (`.pane-scroll`) the far side gives up what the scrollbar keeps there,
 * `--scrollbar-room` (2.25.3, measured by services/scrollbarRoom.ts: 0 px for overlay bars on macOS
 * and Windows WebView2 `fluentOverlay`, about 15 px for classic/always-shown OS bars, 8 px for the
 * slim CSS fallback on Linux/browser), so the content ends where the toolbar above it does and
 * a centred column stays centred. Whole class names, for Tailwind to find.
 */
const END_20 = "pr-[max(0px,calc(1.25rem_-_var(--scrollbar-room)))]";
const END_24 = "pr-[max(0px,calc(1.5rem_-_var(--scrollbar-room)))]";
const END_32 = "pr-[max(0px,calc(2rem_-_var(--scrollbar-room)))]";
/** The page's inset on a pane that scrolls: the library, Settings, Duplicates, Link check, Sort inbox, reading mode. */
export const pageScrollInset = (narrow: boolean) => (narrow ? `pl-6 ${END_24}` : `pl-8 ${END_32}`);
/** 24 px on both sides of a pane that scrolls: the bookmark editor, the reading sheet. */
export const panelScrollInset = `pl-6 ${END_24}`;
/** The feed article's column: 24 px, 64 from the `sm` width up. */
export const articleScrollInset = `pl-6 ${END_24} sm:pl-16 sm:pr-[max(0px,calc(4rem_-_var(--scrollbar-room)))]`;
/**
 * A list whose rows are cards reaching 12 px past their text (the feed list, 2.25.2): its start side stands
 * 12 px less far in than the page's, so the text under the title starts where the title does and the card's
 * edge hangs out. Kept beside `pageInsetStart`: change one, change the other.
 */
export const listInsetStart = (narrow: boolean) => (narrow ? "pl-3" : "pl-5");
/** The far side of such a list, scrolled in a `.pane-scroll`: the header's 20 px, the scrollbar's room included. */
export const listInsetEnd = END_20;
/** From the window bar to the title row. */
export const pageTop = "pt-2";
/** The title row: the title and whatever stands beside it, centred in 36 px. */
export const pageRow = "flex h-9 items-center";

interface PageTitleProps {
  title: string;
  /** The size beside the title, in the quiet type. */
  count?: number | string;
  /** Read the count out as it changes (a search narrowing the section). */
  countLive?: boolean;
  /** Anything else on the title's baseline after the count (Sort inbox's «1 of 12», «3 new»). */
  children?: ReactNode;
  className?: string;
}

/** The page's title: cut short with «…» when the row runs out, the count never. */
export function PageTitle({ title, count, countLive, children, className = "" }: PageTitleProps) {
  return (
    <h1 className={`flex min-w-0 select-none items-baseline gap-2 ${className}`} data-tauri-drag-region>
      <span className="min-w-0 truncate text-2xl font-semibold" data-tauri-drag-region>
        {title}
      </span>
      {count !== undefined && (
        <span className="shrink-0 text-md text-subtle" aria-live={countLive ? "polite" : undefined} data-tauri-drag-region>
          {count}
        </span>
      )}
      {children}
    </h1>
  );
}
