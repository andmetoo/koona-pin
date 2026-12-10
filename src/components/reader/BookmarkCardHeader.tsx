import type { ReactNode } from "react";
import { WifiOff } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Bookmark, Collection } from "../../types";
import { CollectionIcon } from "../ui/CollectionIcon";
import { Preview } from "../library/Bookmarks";
import { Button } from "../ui/Button";
import { Icon, NoteIcon } from "../icons";

/** «trezor.io/trezor-safe-5»: the address without scheme and «www.». */
export function shortUrl(url: string): string {
  try {
    const parsed = new URL(url);
    const path = `${parsed.pathname}${parsed.search}`.replace(/\/$/, "");
    return `${parsed.host.replace(/^www\./, "")}${path}`;
  } catch {
    return url;
  }
}

/**
 * Bookmark context shown directly under the reader title & description:
 * collection pill, `#tag` chips, and note callout (clickable to edit when wired).
 */
export function BookmarkContext({
  bookmark,
  collections,
  onEditNote,
  className = "",
}: {
  bookmark: Bookmark;
  collections: Collection[];
  onEditNote?: () => void;
  className?: string;
}) {
  const { t } = useTranslation();
  const collection = bookmark.collection_id ? collections.find((c) => c.id === bookmark.collection_id) : undefined;
  const tags = bookmark.tags ?? [];
  const note = bookmark.notes?.trim() ?? "";

  if (!collection && tags.length === 0 && !note) return null;

  return (
    <div data-bookmark-context className={`mb-6 flex flex-col gap-3 ${className}`}>
      {(collection || tags.length > 0) && (
        <div className="flex flex-wrap items-center gap-1.5">
          {collection && (
            <span
              data-bookmark-collection
              className="inline-flex h-6 max-w-full items-center gap-1.5 rounded-md border border-read-border bg-read-card px-2 text-xs font-medium text-read-text"
            >
              <CollectionIcon collection={collection} size={13} dot={7} />
              <span className="truncate">{collection.name}</span>
            </span>
          )}
          {tags.map((tag) => (
            <span
              key={tag}
              data-bookmark-tag
              className="inline-flex h-6 items-center rounded-md bg-read-track px-2 text-xs text-read-muted"
            >
              #{tag}
            </span>
          ))}
        </div>
      )}
      {note &&
        (onEditNote ? (
          <button
            type="button"
            data-bookmark-note
            aria-label={t("card.editNote")}
            onClick={onEditNote}
            className="relative flex w-full items-start gap-2.5 rounded-lg border border-read-border/75 bg-read-track/40 py-2 pr-3 pl-4 text-left text-sm leading-[20px] text-read-text transition-colors duration-150 hover:bg-read-track/80 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          >
            <span aria-hidden className="absolute inset-y-2 left-1.5 w-[2.5px] rounded-full bg-accent" />
            <NoteIcon size={13} className="mt-[3px] shrink-0 text-accent" />
            <span className="min-w-0 break-words whitespace-pre-wrap">{note}</span>
          </button>
        ) : (
          <p
            data-bookmark-note
            className="relative flex items-start gap-2.5 rounded-lg border border-read-border/75 bg-read-track/40 py-2 pr-3 pl-4 text-sm leading-[20px] text-read-text"
          >
            <span aria-hidden className="absolute inset-y-2 left-1.5 w-[2.5px] rounded-full bg-accent" />
            <NoteIcon size={13} className="mt-[3px] shrink-0 text-accent" />
            <span className="min-w-0 break-words whitespace-pre-wrap">{note}</span>
          </p>
        ))}
    </div>
  );
}

/** Quiet inline status line shown beneath bookmark context while extracting the article. */
export function QuietChecking({ label }: { label?: string }) {
  const { t } = useTranslation();
  const text = label ?? t("reader.loading");
  return (
    <div data-reader-checking role="status" aria-label={text} className="mt-6 flex items-center gap-2.5 text-sm text-read-muted">
      <span className="reader-checking-bar h-[2px] w-7 shrink-0 overflow-hidden rounded-full bg-read-track" aria-hidden />
      <span>{text}</span>
    </div>
  );
}

/** Calm bookmark preview card shown when a link is a web page or app rather than a readable article. */
export function WebPageCard({
  bookmark,
  hint,
  actions,
  layout = "footer",
  dataFailureAttr,
}: {
  bookmark: Bookmark;
  hint: string;
  actions: ReactNode;
  /** `"inline"` places a single CTA beside the thumbnail; `"footer"` puts a multi-action row below. */
  layout?: "inline" | "footer";
  dataFailureAttr?: "failed";
}) {
  return (
    <div
      data-bookmark-webpage
      {...(dataFailureAttr ? { "data-reader-failure": dataFailureAttr } : {})}
      className="mt-6 rounded-xl border border-read-border bg-read-card p-4 sm:p-5"
    >
      <div className={`flex flex-col gap-4 sm:flex-row ${layout === "inline" ? "sm:items-center" : "sm:items-start"}`}>
        <div className="relative aspect-[16/10] w-full max-w-[168px] shrink-0 overflow-hidden rounded-lg border border-read-border bg-read-track/40">
          <Preview b={bookmark} />
        </div>
        <div className={`min-w-0 flex-1 ${layout === "footer" ? "sm:pt-0.5" : ""}`}>
          <p className="truncate text-xs text-read-muted" title={bookmark.url}>
            {shortUrl(bookmark.url)}
          </p>
          <p className="mt-1.5 text-sm leading-[21px] text-read-text">{hint}</p>
          {layout === "inline" && <div className="mt-3.5">{actions}</div>}
        </div>
      </div>
      {layout === "footer" && <div className="mt-4">{actions}</div>}
    </div>
  );
}

/** Calm offline/retry card shown beneath bookmark context on network or timeout failures. */
export function OfflineCard({
  domain,
  title,
  text,
  onRetry,
  actions,
}: {
  domain: string;
  title?: string;
  text?: string;
  onRetry?: () => void;
  actions?: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <div
      data-reader-failure="offline"
      role="alert"
      className="mt-6 rounded-xl border border-read-border bg-read-track/45 p-5"
    >
      <div className="flex items-start gap-3.5">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-read-track text-read-muted">
          <Icon icon={WifiOff} size={17} />
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="text-[15px] font-semibold leading-[21px] text-read-ink">
            {title ?? t("readingMode.offlineTitle")}
          </h2>
          <p className="mt-1 text-sm leading-[20px] text-read-muted">
            {text ?? t("readingMode.offlineText", { site: domain })}
          </p>
          {(actions || onRetry) && (
            <div className="mt-4">
              {actions ?? (
                <Button variant="outline" size="lg" onClick={onRetry} className="bg-read-card text-read-text">
                  {t("common.retry")}
                </Button>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
