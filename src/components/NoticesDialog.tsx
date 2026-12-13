import { useState } from "react";
import { ChevronDown } from "lucide-react";
import { useTranslation } from "react-i18next";
import { licensesUrl } from "../services/feedback";
import { type NoticePackage, useNotices } from "../services/notices";
import { BreakableUrl } from "./BreakableUrl";
import { Icon } from "./icons";
import { Dialog } from "./ui/Dialog";

/**
 * «Licenses»: the fonts and libraries the app carries, each with its licence texts, offline. A row
 * opens in place; the dialog keeps its size.
 */
export function NoticesDialog({ onClose, onOpen }: { onClose: () => void; onOpen: (url: string) => void }) {
  const { t, i18n } = useTranslation();
  const notices = useNotices();
  const [open, setOpen] = useState<string | null>(null);
  const link = (url: string, label: string) => (
    <button type="button" onClick={() => onOpen(url)} className="self-start text-left font-medium text-accent hover:underline">
      {label} ↗
    </button>
  );
  const details = (item: NoticePackage, texts: string[]) => (
    <div className="flex flex-col gap-2 px-2 pt-1 pb-3 text-xs">
      {link(item.url, t("notices.project"))}
      {item.source && (
        <div className="flex flex-col">
          {link(item.source, t("notices.source"))}
          {/* Written out: the notice says where the source is without a connection too. */}
          <span className="wrap-anywhere text-muted select-text">
            <BreakableUrl url={item.source} />
          </span>
        </div>
      )}
      {item.texts.map((i) => (
        <pre key={i} lang="en" className="rounded-lg bg-secondary p-3 font-sans text-2xs leading-4 break-words whitespace-pre-wrap text-muted select-text">
          {texts[i]}
        </pre>
      ))}
    </div>
  );
  return (
    <Dialog title={t("settings.licenses")} onClose={onClose} width={560} height="min(640px, calc(100vh - 48px))">
      <p className="-mt-1 text-sm text-muted">{t("notices.intro")}</p>
      <ul className="pane-scroll mt-3 min-h-0 flex-1 overflow-y-auto border-y border-divider p-1">
        {notices?.packages.map((item) => {
          const key = `${item.name} ${item.version}`;
          const expanded = open === key;
          return (
            <li key={key} className="border-b border-divider last:border-b-0">
              <button
                type="button"
                aria-expanded={expanded}
                onClick={() => setOpen(expanded ? null : key)}
                className="flex w-full items-center gap-3 rounded-md px-2 py-2 text-left hover:bg-secondary"
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium">{item.name}</span>
                  <span className="block truncate text-xs text-muted">
                    {item.version} · {item.licence}
                  </span>
                </span>
                <Icon icon={ChevronDown} className={`shrink-0 text-subtle ${expanded ? "rotate-180" : ""}`} />
              </button>
              {expanded && details(item, notices.texts)}
            </li>
          );
        })}
      </ul>
      <footer className="pt-3 text-sm">{link(licensesUrl(i18n.language), t("notices.website"))}</footer>
    </Dialog>
  );
}
