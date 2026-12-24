import { useEffect, useRef, useState } from "react";
import { ChevronDown, Folder, Lock, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { BackupFolder } from "../types";
import { api, desktopOnly } from "../services/api";
import { BucketDialog } from "./BucketDialog";
import { Icon } from "./icons";
import { failureText, folderLine, foldersState } from "./supporterFlow";
import { Button, IconButton } from "./ui/Button";
import { Menu } from "./ui/Menu";

/**
 * The backups perk with its destinations (sheet 45, frames «копии в папку»; several since NP-156;
 * buckets of S3-compatible storage since NP-155): «Add…» on the perk's line with a folder or a
 * bucket, then one line a destination with its last copy or «Can't reach», and «×». A folder has its
 * folder icon; a bucket says its archive's size, and a lock when its archives are encrypted. The list
 * keeps the room of three lines whatever it holds and scrolls past them, so the dialog keeps its
 * height. The full path is in the hint of each line. `onWork` says while a folder is being added or the
 * storage form is open: a dialog that changes its content by itself waits for it.
 */
export function FoldersRow({ onError, onWork }: { onError: (text: string | null) => void; onWork?: (working: boolean) => void }) {
  const { t, i18n } = useTranslation();
  const [folders, setFolders] = useState<BackupFolder[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [menu, setMenu] = useState<DOMRect | null>(null);
  const [bucketForm, setBucketForm] = useState(false);
  const addButton = useRef<HTMLButtonElement>(null);
  const told = useRef(false);
  /**
   * The list a command answers with, taken only until the first event. Every change comes as an
   * event too, in order, and an answer can be older than the event that overtook it: the first copy
   * into a folder just added is often there before the add is answered.
   */
  const answered = (list: BackupFolder[]) => {
    if (!told.current) setFolders(list);
  };

  useEffect(() => {
    let alive = true;
    // The listener first: the list is asked for once it is heard, so no event falls between them.
    const off = api.onBackupFolders((list) => {
      told.current = true;
      setFolders(list);
    });
    void api.getBackupFolders().then((current) => alive && answered(current), () => {});
    return () => {
      alive = false;
      off();
    };
  }, []);

  const working = busy || bucketForm;
  useEffect(() => {
    onWork?.(working);
    return () => onWork?.(false);
  }, [working]);

  const act = async (action: () => Promise<BackupFolder[] | void>) => {
    setBusy(true);
    onError(null);
    try {
      const next = await action();
      if (next) answered(next);
    } catch (err) {
      onError(failureText(err, t));
    } finally {
      setBusy(false);
    }
  };

  return (
    <span className="min-w-0 flex-1" data-backup-folders={foldersState(folders)}>
      <span className="flex items-center gap-3">
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-medium">{t("supporter.perk.backups")}</span>
          <span className="block text-xs leading-[17px] text-muted">{t("supporter.folder.hint")}</span>
        </span>
        {/* No control until the list is known. A folder or a bucket: one button, so the perk's line keeps its words. */}
        <Button
          ref={addButton}
          variant="outline"
          aria-haspopup="menu"
          aria-expanded={!!menu}
          disabled={busy || !folders}
          className={`pr-2 ${folders ? "" : "invisible"}`}
          onClick={(e) => setMenu(menu ? null : e.currentTarget.getBoundingClientRect())}
        >
          {t("supporter.folder.addMenu")}
          <Icon icon={ChevronDown} size={14} />
        </Button>
      </span>
      {menu && (
        <Menu
          label={t("supporter.folder.addMenu")}
          anchor={menu}
          trigger={addButton.current}
          width={248}
          entries={[
            {
              id: "folder",
              label: t("supporter.folder.addFolder"),
              description: t("supporter.folder.addFolderHint"),
              icon: Folder,
              onSelect: () => void act(() => desktopOnly().addBackupFolder(t("supporter.folder.pickerTitle"))),
            },
            {
              id: "bucket",
              label: t("supporter.folder.addBucket"),
              description: t("supporter.folder.addBucketHint"),
              icon: Lock,
              onSelect: () => {
                onError(null);
                setBucketForm(true);
              },
            },
          ]}
          onClose={() => setMenu(null)}
        />
      )}
      {bucketForm && (
        <BucketDialog
          onClose={() => setBucketForm(false)}
          onSaved={(next) => {
            onError(null);
            answered(next);
          }}
        />
      )}
      <ul aria-label={t("supporter.folder.list")} className="mt-1.5 h-[84px] overflow-y-auto">
        {folders?.length === 0 && <li className="flex h-7 items-center text-xs text-muted">{t("supporter.folder.empty")}</li>}
        {folders?.map((folder) => {
          const line = folderLine(folder, t, i18n.language);
          const bucket = folder.kind === "bucket";
          const stop = t(bucket ? "supporter.bucket.stop" : "supporter.folder.stop");
          return (
            <li
              key={folder.id}
              className="flex h-7 items-center gap-1"
              data-backup-folder={line.unreachable ? "unreachable" : "reachable"}
              data-kind={folder.kind}
            >
              {line.unreachable ? (
                <span role="status" title={line.text} className="flex min-w-0 flex-1 text-xs font-medium text-danger">
                  <span className="truncate whitespace-pre">
                    {line.before}
                    {folder.path}
                  </span>
                  <span className="shrink-0 whitespace-pre">{line.after}</span>
                </span>
              ) : (
                <span title={folder.path} className="flex min-w-0 flex-1 text-xs text-muted">
                  <span className="truncate">{line.path}</span>
                  <span className="shrink-0 whitespace-pre">
                    {" · "}
                    {line.when}
                  </span>
                </span>
              )}
              {/* A bucket has nothing to open; a lock says its archives are encrypted. */}
              {bucket && folder.sealed && !line.unreachable && (
                <span role="img" aria-label={t("supporter.bucket.sealed")} title={t("supporter.bucket.sealed")} className="flex size-[26px] shrink-0 items-center justify-center text-subtle">
                  <Icon icon={Lock} size={14} />
                </span>
              )}
              {/* A folder out of reach has nothing to open; its line comes back with the next copy once it is. */}
              {!bucket && !line.unreachable && (
                <IconButton size={26} label={t("supporter.folder.open")} title={t("supporter.folder.open")} disabled={busy} onClick={() => void act(() => desktopOnly().openBackupFolder(folder.id))}>
                  <Icon icon={Folder} />
                </IconButton>
              )}
              <IconButton size={26} label={stop} title={stop} disabled={busy} onClick={() => void act(() => api.removeBackupFolder(folder.id))}>
                <Icon icon={X} />
              </IconButton>
            </li>
          );
        })}
      </ul>
    </span>
  );
}
