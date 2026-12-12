import { useEffect, useState } from "react";
import { ArrowDown, ArrowUp, Pencil, Rss, Tag as TagIcon, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { BundleSection, entryKey } from "../../services/bundle";
import { collectionColor } from "../../services/collections";
import { Icon } from "../icons";
import { Dot } from "../ui/Controls";
import { Row } from "./Row";

/** A section over this many rows folds to `FOLDED` and «Show N more». */
const FOLD_OVER = 8;
const FOLDED = 5;
/** A section added again flashes its header this long. */
const FLASH_MS = 400;

/**
 * A section of the panel (K7a): its icon (a collection's dot, a tag, the rss glyph), name and count
 * on a 28 px header with reorder/edit/× controls on hover and focus, then its rows. The Links header
 * is left out while Links is the only section.
 */
export function Section({
  section,
  name,
  header,
  flash,
  openRow,
  canMoveUp,
  canMoveDown,
  onOpenRow,
  onRemove,
  onMoveSection,
  onSectionMeta,
  onRemoveEntry,
  onMoveEntry,
  onUseNote,
  onCustomNote,
  onCustomDescription,
}: {
  section: BundleSection;
  /** Links and Feeds in the interface's language; a collection's or a tag's own name. */
  name: string;
  header: boolean;
  /** Bumped when the section is added again. */
  flash: number | null;
  openRow: string | null;
  canMoveUp: boolean;
  canMoveDown: boolean;
  onOpenRow: (key: string | null) => void;
  onRemove: () => void;
  onMoveSection: (delta: -1 | 1) => void;
  onSectionMeta: (patch: { customName?: string; description?: string; icon?: string }) => void;
  onRemoveEntry: (key: string) => void;
  onMoveEntry: (key: string, delta: -1 | 1) => void;
  onUseNote: (key: string, use: boolean) => void;
  onCustomNote: (key: string, note: string | undefined) => void;
  onCustomDescription: (key: string, desc: string | undefined) => void;
}) {
  const { t } = useTranslation();
  const [all, setAll] = useState(false);
  const [editingMeta, setEditingMeta] = useState(false);
  const [flashing, setFlashing] = useState(false);
  useEffect(() => {
    if (flash === null) return;
    setFlashing(true);
    const timer = window.setTimeout(() => setFlashing(false), FLASH_MS);
    return () => window.clearTimeout(timer);
  }, [flash]);
  const { entries, origin } = section;
  const displayName = section.customName?.trim() || name;
  const canEditMeta = origin.kind !== "links";
  const folded = !all && entries.length > FOLD_OVER;
  const shown = folded ? entries.slice(0, FOLDED) : entries;
  const icon = section.icon?.trim() ? (
    <span aria-hidden className="text-xs leading-none">
      {section.icon.trim()}
    </span>
  ) : origin.kind === "collection" ? (
    <Dot color={collectionColor(origin.id)} />
  ) : origin.kind === "tag" ? (
    <Icon icon={TagIcon} size={12} />
  ) : origin.kind === "feeds" ? (
    <Icon icon={Rss} size={12} />
  ) : null;
  return (
    <section data-bundle-section={section.key} aria-label={displayName} className="flex flex-col">
      {header && (
        <h3
          data-flash={flashing || undefined}
          className={`group/head flex h-7 shrink-0 items-center gap-1 rounded-md pr-1 pl-2 text-2xs font-semibold tracking-[0.04em] text-icon uppercase transition-colors duration-150 ${flashing ? "bg-accent-soft" : ""}`}
        >
          {icon}
          <span className="min-w-0 flex-1 truncate">{displayName}</span>
          <span className="font-medium text-subtle tabular-nums">{entries.length}</span>
          {(canMoveUp || canMoveDown) && (
            <>
              <button
                type="button"
                disabled={!canMoveUp}
                aria-label={t("bundle.moveUp")}
                title={t("bundle.moveUp")}
                onClick={() => onMoveSection(-1)}
                className="flex size-5 shrink-0 items-center justify-center rounded-md text-subtle opacity-0 group-hover/head:opacity-100 hover:bg-hover hover:text-ink focus-visible:opacity-100 group-hover/head:disabled:opacity-25"
              >
                <Icon icon={ArrowUp} size={11} />
              </button>
              <button
                type="button"
                disabled={!canMoveDown}
                aria-label={t("bundle.moveDown")}
                title={t("bundle.moveDown")}
                onClick={() => onMoveSection(1)}
                className="flex size-5 shrink-0 items-center justify-center rounded-md text-subtle opacity-0 group-hover/head:opacity-100 hover:bg-hover hover:text-ink focus-visible:opacity-100 group-hover/head:disabled:opacity-25"
              >
                <Icon icon={ArrowDown} size={11} />
              </button>
            </>
          )}
          {canEditMeta && (
            <button
              type="button"
              aria-expanded={editingMeta}
              aria-label={t("bundle.editSection")}
              title={t("bundle.editSection")}
              onClick={() => setEditingMeta((v) => !v)}
              className={`flex size-5 shrink-0 items-center justify-center rounded-md text-subtle hover:bg-hover hover:text-ink focus-visible:opacity-100 ${editingMeta ? "opacity-100 text-accent" : "opacity-0 group-hover/head:opacity-100"}`}
            >
              <Icon icon={Pencil} size={11} />
            </button>
          )}
          <button
            type="button"
            aria-label={t("bundle.removeSection", { name: displayName })}
            title={t("bundle.removeSection", { name: displayName })}
            onClick={onRemove}
            className="flex size-6 shrink-0 items-center justify-center rounded-md text-subtle opacity-0 group-hover/head:opacity-100 hover:bg-hover hover:text-ink focus-visible:opacity-100"
          >
            <Icon icon={X} size={13} />
          </button>
        </h3>
      )}
      {header && editingMeta && canEditMeta && (
        <div data-bundle-section-editor className="mx-1 mb-1.5 flex flex-col gap-1 rounded-lg bg-hover/60 p-2">
          <div className="flex items-center gap-1.5">
            <input
              aria-label={t("bundle.sectionIcon")}
              placeholder="✨"
              maxLength={16}
              value={section.icon ?? ""}
              onChange={(e) => onSectionMeta({ icon: e.target.value })}
              className="field w-11 shrink-0 px-1.5 py-1 text-center text-xs"
            />
            <input
              aria-label={t("bundle.sectionName")}
              placeholder={name}
              maxLength={120}
              value={section.customName ?? ""}
              onChange={(e) => onSectionMeta({ customName: e.target.value })}
              className="field min-w-0 flex-1 py-1 text-xs"
            />
          </div>
          <input
            aria-label={t("bundle.sectionDescription")}
            placeholder={t("bundle.sectionDescription")}
            maxLength={500}
            value={section.description ?? ""}
            onChange={(e) => onSectionMeta({ description: e.target.value })}
            className="field py-1 text-xs"
          />
        </div>
      )}
      <div role="list" aria-label={displayName} className="flex flex-col">
        {shown.map((entry, idx) => {
          const key = entryKey(entry);
          return (
            <Row
              key={key}
              entry={entry}
              open={openRow === key}
              canMoveUp={idx > 0}
              canMoveDown={idx < entries.length - 1}
              onToggle={() => onOpenRow(openRow === key ? null : key)}
              onRemove={() => onRemoveEntry(key)}
              onMove={(delta) => {
                if (folded && delta === 1 && idx === shown.length - 1) setAll(true);
                onMoveEntry(key, delta);
              }}
              onUseNote={(use) => onUseNote(key, use)}
              onCustomNote={(note) => onCustomNote(key, note)}
              onCustomDescription={(desc) => onCustomDescription(key, desc)}
            />
          );
        })}
      </div>
      {folded && (
        <button type="button" onClick={() => setAll(true)} className="flex h-7 items-center self-start rounded-md px-2 text-xs font-medium text-accent hover:underline">
          {t("bundle.showMore", { count: entries.length - FOLDED })}
        </button>
      )}
    </section>
  );
}
