import { useTranslation } from "react-i18next";

/**
 * Under a restore's result, where iCloud sync was on before it (the App Store builds): a restored
 * library starts with iCloud sync off, so an old copy is never sent over what the other devices
 * hold without anyone having asked. Turning it on again is the person's choice: join the library
 * in iCloud or make a new one, in the Sync dialog. Without `onTurnOn` (the library gate, where a
 * library that did not open cannot say whether it synced, and no Sync dialog exists yet) the note
 * says so conditionally and points to Settings.
 */
export function IcloudOffNote({ onTurnOn }: { onTurnOn?: () => void }) {
  const { t } = useTranslation();
  return (
    <div role="status" data-icloud-restore className="flex flex-col items-start gap-2 rounded-xl bg-amber-soft px-3 py-2.5 text-sm text-on-amber-soft">
      <p>{t(onTurnOn ? "icloud.restore.off" : "icloud.restore.offMaybe")}</p>
      {onTurnOn && (
        <button type="button" onClick={onTurnOn} className="font-semibold text-on-amber-soft underline decoration-amber underline-offset-2">
          {t("icloud.restore.turnOn")}
        </button>
      )}
    </div>
  );
}
