import { KeyboardEvent } from "react";
import { ArrowDown, ArrowUp, KeyRound, StickyNote, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { BundleEntry } from "../../services/bundle";
import { feedName } from "../../services/feeds";
import { hostOf, mayHoldKey } from "../../services/listText";
import { isDeleteKey } from "../../services/keys";
import { Icon } from "../icons";
import { FeedIcon } from "../feeds/FeedIcon";
import { SiteMark } from "../library/Bookmarks";

const titleOf = (entry: BundleEntry) =>
  entry.kind === "bookmark" ? entry.bookmark.title || hostOf(entry.bookmark.url) : feedName(entry.feed);

/** The address and, for a feed, its site: either may hold a key. */
const holdsKey = (entry: BundleEntry) =>
  entry.kind === "bookmark" ? mayHoldKey(entry.bookmark.url) : mayHoldKey(entry.feed.url) || mayHoldKey(entry.feed.site_url ?? undefined);

/**
 * One line of the panel (K7a): 32 px, the site's icon and the title. A click or Enter opens this one
 * row: inline curator comment, editable/hideable link description, reorder controls, and «Add my note»
 * when the bookmark has a personal note. Delete removes the focused row.
 */
export function Row({
  entry,
  open,
  canMoveUp,
  canMoveDown,
  onToggle,
  onRemove,
  onMove,
  onUseNote,
  onCustomNote,
  onCustomDescription,
}: {
  entry: BundleEntry;
  open: boolean;
  canMoveUp: boolean;
  canMoveDown: boolean;
  onToggle: () => void;
  onRemove: () => void;
  onMove: (delta: -1 | 1) => void;
  onUseNote: (use: boolean) => void;
  onCustomNote: (note: string | undefined) => void;
  onCustomDescription: (desc: string | undefined) => void;
}) {
  const { t } = useTranslation();
  const title = titleOf(entry);
  const key = holdsKey(entry);
  const b = entry.kind === "bookmark" ? entry.bookmark : null;
  const note = b?.notes?.trim() ?? "";
  const hasCuratorNote = entry.kind === "bookmark" && Boolean(entry.customNote?.trim());
  const scrapedDescription = b?.description ?? "";
  const shownDescription = entry.kind === "bookmark" ? (entry.customDescription ?? scrapedDescription) : hostOf(entry.feed.site_url ?? entry.feed.url);
  const keys = (e: KeyboardEvent) => {
    if (!isDeleteKey(e)) return;
    e.preventDefault();
    e.stopPropagation();
    onRemove();
  };
  return (
    <div role="listitem" data-bundle-row className={`group/row relative rounded-lg ${open ? "bg-hover" : ""}`}>
      <button
        type="button"
        aria-expanded={open}
        onClick={onToggle}
        onKeyDown={keys}
        className="flex h-8 w-full min-w-0 items-center gap-2 rounded-lg pr-8 pl-2 text-left text-sm text-ink hover:bg-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
      >
        {b ? <SiteMark b={b} size={16} /> : entry.kind === "feed" && <FeedIcon feed={entry.feed} size={16} />}
        <span className={`min-w-0 flex-1 truncate ${open ? "font-medium" : ""}`}>{title}</span>
        {(note || hasCuratorNote) && !open && (
          <span role="img" aria-label={t("bundle.hasNote")} className={`shrink-0 ${hasCuratorNote ? "text-accent" : "text-subtle"}`}>
            <Icon icon={StickyNote} size={14} />
          </span>
        )}
        {key && (
          <span role="img" data-bundle-key aria-label={t("bundle.mayHoldKey")} className="shrink-0 text-ochre">
            <Icon icon={KeyRound} size={14} />
          </span>
        )}
      </button>
      <button
        type="button"
        aria-label={t("bundle.removeItem", { name: title })}
        title={t("bundle.removeItem", { name: title })}
        onClick={onRemove}
        className={`absolute top-1 right-1 flex size-6 items-center justify-center rounded-md text-subtle hover:bg-hover hover:text-ink focus-visible:opacity-100 ${open ? "" : "opacity-0 group-hover/row:opacity-100"}`}
      >
        <Icon icon={X} size={13} />
      </button>
      {open && (
        <div className="flex flex-col gap-1.5 px-2 pb-2 pl-8 text-xs">
          {entry.kind === "bookmark" ? (
            <>
              {entry.useNote && note && !hasCuratorNote && (
                <p data-bundle-note className="line-clamp-2 border-l-2 border-accent/40 pl-2 text-muted italic [overflow-wrap:anywhere]">
                  {note}
                </p>
              )}
              <textarea
                data-bundle-curator-note
                aria-label={t("bundle.curatorNote")}
                placeholder={t("bundle.curatorNotePlaceholder")}
                rows={2}
                maxLength={2000}
                value={entry.customNote ?? ""}
                onChange={(e) => onCustomNote(e.target.value ? e.target.value : undefined)}
                className="field resize-none py-1 text-xs"
              />
              <div className="flex flex-col gap-1">
                <textarea
                  data-bundle-item-desc
                  aria-label={t("bundle.itemDescription")}
                  placeholder={t("bundle.itemDescriptionPlaceholder")}
                  rows={2}
                  maxLength={2000}
                  value={shownDescription}
                  onChange={(e) => onCustomDescription(e.target.value)}
                  className="field resize-none py-1 text-xs"
                />
                {(scrapedDescription || entry.customDescription !== undefined) && (
                  <div className="flex items-center gap-2">
                    {shownDescription && (
                      <button
                        type="button"
                        onClick={() => onCustomDescription(scrapedDescription ? "" : undefined)}
                        className="text-2xs font-medium text-muted hover:text-ink hover:underline"
                      >
                        {t("bundle.hideDescription")}
                      </button>
                    )}
                    {Boolean(scrapedDescription && entry.customDescription !== undefined && entry.customDescription !== scrapedDescription) && (
                      <button
                        type="button"
                        onClick={() => onCustomDescription(undefined)}
                        className="text-2xs font-medium text-muted hover:text-ink hover:underline"
                      >
                        {t("bundle.resetDescription")}
                      </button>
                    )}
                  </div>
                )}
              </div>
            </>
          ) : (
            shownDescription && <p className="line-clamp-2 text-muted [overflow-wrap:anywhere]">{shownDescription}</p>
          )}
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <span className="min-w-0 flex-1 truncate text-muted">{b?.tags?.length ? b.tags.join(", ") : ""}</span>
            {entry.kind === "bookmark" && note && !hasCuratorNote && (
              <>
                <button type="button" onClick={() => onCustomNote(note)} className="shrink-0 font-medium text-muted hover:text-ink hover:underline">
                  {t("bundle.useMyNote")}
                </button>
                <button type="button" onClick={() => onUseNote(!entry.useNote)} className="shrink-0 font-medium text-accent hover:underline">
                  {entry.useNote ? t("bundle.removeNote") : t("bundle.addNote")}
                </button>
              </>
            )}
            {(canMoveUp || canMoveDown) && (
              <span className="ml-auto flex shrink-0 items-center gap-0.5">
                <button
                  type="button"
                  disabled={!canMoveUp}
                  aria-label={t("bundle.moveUp")}
                  title={t("bundle.moveUp")}
                  onClick={() => onMove(-1)}
                  className="flex size-5 items-center justify-center rounded text-subtle hover:bg-card hover:text-ink disabled:opacity-35"
                >
                  <Icon icon={ArrowUp} size={12} />
                </button>
                <button
                  type="button"
                  disabled={!canMoveDown}
                  aria-label={t("bundle.moveDown")}
                  title={t("bundle.moveDown")}
                  onClick={() => onMove(1)}
                  className="flex size-5 items-center justify-center rounded text-subtle hover:bg-card hover:text-ink disabled:opacity-35"
                >
                  <Icon icon={ArrowDown} size={12} />
                </button>
              </span>
            )}
          </div>
          {key && (
            <p className="flex items-center gap-1 text-ochre">
              <Icon icon={KeyRound} size={12} className="shrink-0" />
              <span>{t("bundle.mayHoldKey")}</span>
              <span aria-hidden>·</span>
              <button type="button" onClick={onRemove} className="font-medium hover:underline">
                {t("bundle.remove")}
              </button>
            </p>
          )}
        </div>
      )}
    </div>
  );
}
