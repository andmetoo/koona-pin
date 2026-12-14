// Koona Pin Commercial License (LICENSE-COMMERCIAL.md, see NOTICE.md in `commercial`).
import { useTranslation } from "react-i18next";
import type { IcloudStatus, SyncStatus } from "../../types";
import { Button } from "../ui/Button";
import { Dot } from "../ui/Controls";
import { toneColor } from "./SyncDialog";
import { capabilities } from "../../platform/capabilities";
import { icloudSummary } from "./icloudText";
import { syncSummary } from "./syncText";

/**
 * The sync perk of the Supporter dialog (sheet 46, frame 01) in place of «Soon»: off with «Set up…»,
 * or its state on one line with «Manage…». A build without a relay keeps «Soon».
 */
export function SyncPerkRow({ status, icloud = null, onOpen }: { status: SyncStatus | null; icloud?: IcloudStatus | null; onOpen: () => void }) {
  const { t, i18n } = useTranslation();
  // Where the build has iCloud sync, the library syncs through it or through the relay: the row
  // says which, and offers both while neither is on.
  if (icloud) {
    const summary = icloudSummary(icloud, t, i18n.language) ?? (status?.available ? syncSummary(status, t, i18n.language, "supporter") : null);
    return (
      <>
        <span className="min-w-0 flex-1" data-sync-perk={summary ? summary.tone : "off"} data-sync-mode={icloud.enabled ? "icloud" : summary ? "relay" : undefined}>
          <span className="block text-sm font-medium">{t("supporter.perk.sync")}</span>
          {summary ? (
            <span className={`flex items-center gap-1.5 text-xs leading-[17px] ${summary.tone === "warn" ? "text-on-amber-soft dark:text-amber" : "text-muted"}`}>
              <Dot color={toneColor(summary.tone)} />
              <span className="min-w-0">{summary.text}</span>
            </span>
          ) : (
            <span className="block text-xs leading-[17px] text-muted">{status?.available ? t("icloud.perkOff") : t("icloud.mode.icloudHint")}</span>
          )}
        </span>
        <Button variant="outline" onClick={onOpen}>
          {summary ? t("sync.manage") : t("sync.setUp")}
        </Button>
      </>
    );
  }
  if (!status?.available)
    return (
      <>
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-medium">{t("supporter.perk.sync")}</span>
          <span className="block text-xs leading-[17px] text-muted">{t("supporter.perk.syncHint")}</span>
        </span>
        <span className="shrink-0 rounded-full bg-secondary px-2.5 py-0.5 text-2xs font-medium text-subtle">{t("supporter.soon")}</span>
      </>
    );
  const summary = syncSummary(status, t, i18n.language, "supporter");
  return (
    <>
      <span className="min-w-0 flex-1" data-sync-perk={summary ? summary.tone : "off"}>
        <span className="block text-sm font-medium">{t("supporter.perk.sync")}</span>
        {summary ? (
          <span className={`flex items-center gap-1.5 text-xs leading-[17px] ${summary.tone === "warn" ? "text-on-amber-soft dark:text-amber" : "text-muted"}`}>
            <Dot color={toneColor(summary.tone)} />
            <span className="min-w-0">{summary.text}</span>
          </span>
        ) : (
          <span className="block text-xs leading-[17px] text-muted">{t("sync.perkOff")}</span>
        )}
      </span>
      <Button variant="outline" onClick={onOpen}>
        {summary ? t("sync.manage") : t("sync.setUp")}
      </Button>
    </>
  );
}

/** Settings → Sync and backups «Sync» (frame 10): the state and «Manage…»; without Supporter, «Learn more». */
export function useSyncSettingsLine(status: SyncStatus | null, icloud: IcloudStatus | null = null) {
  const { t, i18n } = useTranslation();
  // The build has iCloud sync, whether or not its status is known yet: the row leads to its dialog.
  const withIcloud = !!icloud || capabilities.icloud_sync;
  if (!status && !withIcloud) return null;
  // iCloud sync when it is on; else the relay's line, and with neither on what can be set up.
  const summary = icloudSummary(icloud, t, i18n.language) ?? (status ? syncSummary(status, t, i18n.language, "settings") : null);
  // The relay is named only where the build has one.
  // Not known yet (it could not be read): neither on nor off is said, and the dialog asks again.
  if (!summary && !icloud && withIcloud && !status?.enabled) return { description: t("icloud.mode.icloudHint"), button: t("sync.manage") };
  if (!summary && withIcloud) return { description: status?.available ? t("icloud.settingsOff") : t("icloud.mode.icloudHint"), button: t("sync.setUp") };
  return summary
    ? {
        description: (
          <span className="flex items-center gap-1.5">
            <Dot color={toneColor(summary.tone)} />
            {summary.text}
          </span>
        ),
        button: t("sync.manage"),
      }
    : { description: t("sync.settingsOff"), button: t("sync.setUp") };
}
