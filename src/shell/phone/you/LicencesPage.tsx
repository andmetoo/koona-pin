import { useState } from "react";
import { ExternalLink } from "lucide-react";
import { BreakableUrl } from "../../../components/BreakableUrl";
import { licensesUrl } from "../../../services/feedback";
import { useNotices } from "../../../services/notices";
import { opener } from "../../../services/opener";
import { usePhone } from "../PhoneContext";
import { Shelf, ShelfRow } from "../ui/Shelf";

/**
 * Licences: the fonts and libraries the app carries, each with its licence texts, offline. A row
 * opens in place, so Back returns to About.
 */
export function LicencesPage() {
  const { app } = usePhone();
  const { t, i18n, say } = app;
  const notices = useNotices();
  const [open, setOpen] = useState<string | null>(null);
  const visit = opener(say);
  return (
    <>
      <p className="st-note">{t("notices.intro")}</p>
      <Shelf className="st-shelf">
        <ShelfRow icon={ExternalLink} title={t("notices.website")} chevron onClick={() => visit(licensesUrl(i18n.language))} />
      </Shelf>
      {notices && (
        <Shelf className="st-shelf">
          {notices.packages.map((item) => {
            const key = `${item.name} ${item.version}`;
            const expanded = open === key;
            return (
              <div key={key} className="st-licence">
                <ShelfRow title={item.name} subtitle={`${item.version} · ${item.licence}`} expanded={expanded} onClick={() => setOpen(expanded ? null : key)} />
                {expanded && (
                  <div className="st-licence-body">
                    <button type="button" className="ph-hit st-licence-link" onClick={() => visit(item.url)}>
                      {t("notices.project")} ↗
                    </button>
                    {item.source && (
                      <>
                        <button type="button" className="ph-hit st-licence-link" onClick={() => visit(item.source!)}>
                          {t("notices.source")} ↗
                        </button>
                        {/* Written out: the notice says where the source is without a connection too. */}
                        <p className="st-licence-url">
                          <BreakableUrl url={item.source} />
                        </p>
                      </>
                    )}
                    {item.texts.map((i) => (
                      <pre key={i} lang="en" className="st-licence-text">
                        {notices.texts[i]}
                      </pre>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </Shelf>
      )}
    </>
  );
}
