import { useEffect, useState, type ReactNode } from "react";
import { CircleAlert, Lock } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { ArchiveEntry, BackupFolder, BackupRestoreOutcome, BucketRef } from "../types";
import { api } from "../services/api";
import { describeError, reasonOf, toCommandError } from "../services/errors";
import { archiveComputer, bucketSettings, byteSize, canTest, emptyBucket, type BucketValues } from "./archives";
import { copyTime, Failure, problemText, RestoredPanel } from "./BackupRestoreDialog";
import { ARCHIVE_DIALOG_HEIGHT, BucketFields } from "./BucketDialog";
import { Icon } from "./icons";
import { Footer, Scrolling } from "./library/Dialogs";
import { Button } from "./ui/Button";
import { Field } from "./ui/Controls";
import { Dialog } from "./ui/Dialog";

type Step = "source" | "list" | "confirm" | "done" | "rejected";

/** The row of a choice in this dialog's lists: a radio dot, its lines, and what goes on the right. */
function Choice({ checked, onSelect, disabled, title, detail, aside, data }: { checked: boolean; onSelect: () => void; disabled?: boolean; title: string; detail: string; aside?: ReactNode; data?: string }) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={checked}
      disabled={disabled}
      data-choice={data}
      onClick={onSelect}
      className={`flex min-h-[52px] w-full shrink-0 items-center gap-3 border-t border-divider px-3.5 py-2 text-left first:border-t-0 transition-colors duration-150 disabled:opacity-45 ${checked ? "bg-accent-soft" : "hover:bg-panel"}`}
    >
      <span className={`flex size-4 shrink-0 items-center justify-center rounded-full border-[1.5px] bg-card ${checked ? "border-accent" : "border-subtle"}`}>
        {checked && <span className="size-2 rounded-full bg-accent" />}
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate text-sm font-medium">{title}</span>
        <span className="truncate text-xs text-subtle">{detail}</span>
      </span>
      {aside}
    </button>
  );
}

/**
 * «Restore from an archive» (NP-155), in the restore dialog's place: a saved bucket, or on a fresh
 * install the bucket's fields; then every computer's archives in it; then the confirmation, with the
 * passphrase for an encrypted one; then the same report as a restore from a backup. It needs no plan.
 * The secret and the passphrase live only in this dialog's state and go with it.
 */
export function ArchiveRestoreDialog({
  current,
  onRestored,
  onClose,
  onBack,
  after,
}: {
  /** The open library's size; without it the library did not open (frame 12). */
  current?: number;
  onRestored: () => void | Promise<void>;
  onClose: () => void;
  /** Back to the restore dialog's backups. */
  onBack: () => void;
  /** Under the result: what else changed with the restore. */
  after?: ReactNode;
}) {
  const { t, i18n } = useTranslation();
  const [saved, setSaved] = useState<BackupFolder[] | null>(null);
  const [source, setSource] = useState<string>("other");
  const [values, setValues] = useState<BucketValues>(emptyBucket);
  const [archives, setArchives] = useState<ArchiveEntry[]>([]);
  const [chosen, setChosen] = useState<ArchiveEntry | null>(null);
  const [step, setStep] = useState<Step>("source");
  const [passphrase, setPassphrase] = useState("");
  const [wrongPassphrase, setWrongPassphrase] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [report, setReport] = useState<{ bookmarks: number; previous: string; offlineLeftOut: boolean; feedsLeftOut: boolean } | null>(null);
  const [refused, setRefused] = useState<string | null>(null);

  // The buckets saved here; none, or no plan to list them, is a fresh install's fields.
  useEffect(() => {
    let alive = true;
    api.getBackupFolders().then(
      (list) => {
        if (!alive) return;
        const buckets = list.filter((folder) => folder.kind === "bucket");
        setSaved(buckets);
        if (buckets[0]) setSource(buckets[0].id);
      },
      () => alive && setSaved([]),
    );
    return () => {
      alive = false;
    };
  }, []);

  const given = source === "other";
  const ref = (): BucketRef => (given ? { given: bucketSettings(values), secret: values.secret } : { saved: source });
  const when = chosen ? copyTime(chosen.created_at, t, i18n.language, true) : "";

  const find = async () => {
    setBusy(true);
    setError("");
    try {
      const list = await api.listArchives(ref());
      setArchives(list);
      setChosen(list[0] ?? null);
      setStep("list");
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  };

  const run = async () => {
    if (!chosen) return;
    setBusy(true);
    setError("");
    setWrongPassphrase(false);
    try {
      const outcome: BackupRestoreOutcome = await api.restoreArchive(ref(), chosen.key, chosen.sealed ? passphrase : null);
      if (outcome.outcome === "restored") {
        setPassphrase("");
        setReport({
          bookmarks: outcome.bookmarks,
          previous: outcome.previous,
          offlineLeftOut: outcome.offline_left_out === true,
          feedsLeftOut: outcome.feeds_left_out === true,
        });
        setStep("done");
        await onRestored();
      } else if (outcome.outcome === "rejected") {
        setRefused(problemText(outcome.problem, t));
        setStep("rejected");
      } else if (outcome.outcome === "backup_failed") {
        setError(t("backup.backupFailed", { detail: outcome.detail }));
      } else {
        setError(t("backup.failed", { detail: outcome.detail }));
      }
    } catch (err) {
      if (toCommandError(err).detail === "wrong_passphrase") setWrongPassphrase(true);
      else setError(t("backup.failed", { detail: reasonOf(err) }));
    } finally {
      setBusy(false);
    }
  };

  const backButton = (to: () => void) => (
    <Button variant="outline" size="lg" className="mr-auto" disabled={busy} onClick={to}>
      {t("archive.back")}
    </Button>
  );

  const sourcePanel = () => (
    <>
      <Scrolling>
        {saved === null ? null : saved.length > 0 ? (
          <>
            <p className="text-sm text-muted">{t("archive.sourceLead")}</p>
            <div role="radiogroup" aria-label={t("archive.sourceLead")} className="flex shrink-0 flex-col overflow-hidden rounded-[10px] border border-border">
              {saved.map((bucket) => (
                <Choice
                  key={bucket.id}
                  data="saved"
                  checked={source === bucket.id}
                  disabled={busy}
                  onSelect={() => setSource(bucket.id)}
                  title={bucket.path}
                  detail={bucket.last_copy_at ? t("supporter.bucket.last", { when: copyTime(bucket.last_copy_at, t, i18n.language, true) }) : t("supporter.bucket.none")}
                />
              ))}
              <Choice data="other" checked={given} disabled={busy} onSelect={() => setSource("other")} title={t("archive.other")} detail={t("archive.otherHint")} />
            </div>
          </>
        ) : (
          <p className="text-sm text-muted">{t("archive.givenLead")}</p>
        )}
        {saved !== null && given && <BucketFields values={values} disabled={busy} onChange={(patch) => setValues((now) => ({ ...now, ...patch }))} />}
        <Failure error={error} />
      </Scrolling>
      <Footer>
        {backButton(onBack)}
        <Button variant="outline" size="lg" disabled={busy} onClick={onClose}>
          {t("import.cancel")}
        </Button>
        <Button variant="primary" size="lg" disabled={busy || saved === null || (given && !canTest(values))} onClick={() => void find()}>
          {busy ? t("archive.finding") : t("archive.find")}
        </Button>
      </Footer>
    </>
  );

  const listPanel = () => (
    <>
      <Scrolling>
        <p className="text-sm text-muted">{t("archive.listLead")}</p>
        {archives.length === 0 ? (
          <p className="rounded-xl bg-secondary px-3 py-3 text-sm text-muted">{t("archive.empty")}</p>
        ) : (
          <div role="radiogroup" aria-label={t("archive.list")} className="flex min-h-0 shrink-0 flex-col rounded-[10px] border border-border">
            {archives.map((archive) => (
              <Choice
                key={archive.key}
                data="archive"
                checked={chosen?.key === archive.key}
                disabled={busy}
                onSelect={() => setChosen(archive)}
                title={copyTime(archive.created_at, t, i18n.language)}
                detail={`${archiveComputer(archive, archives)} · ${byteSize(archive.size, i18n.language)}`}
                aside={
                  archive.sealed ? (
                    <span className="flex shrink-0 items-center gap-1 text-xs text-muted">
                      <Icon icon={Lock} size={12} />
                      {t("archive.sealed")}
                    </span>
                  ) : undefined
                }
              />
            ))}
          </div>
        )}
        <Failure error={error} />
      </Scrolling>
      <Footer>
        {backButton(() => {
          setError("");
          setStep("source");
        })}
        <Button variant="outline" size="lg" disabled={busy} onClick={onClose}>
          {t("import.cancel")}
        </Button>
        <Button variant="primary" size="lg" disabled={!chosen || busy} onClick={() => setStep("confirm")}>
          {t("archive.run")}
        </Button>
      </Footer>
    </>
  );

  const confirmPanel = (archive: ArchiveEntry) => (
    <form
      className="flex min-h-0 flex-1 flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        void run();
      }}
    >
      <Scrolling>
        <p className="text-sm text-muted [overflow-wrap:anywhere]">
          {current === undefined ? t("archive.confirmClosed") : t("archive.confirmText", { count: current, when })}
        </p>
        <p className="text-xs text-subtle">{`${archiveComputer(archive, archives)} · ${byteSize(archive.size, i18n.language)}`}</p>
        {archive.sealed && (
          <Field label={t("archive.passphrase")} hint={t("archive.passphraseHint")} error={wrongPassphrase ? t("errors.detail.wrong_passphrase") : undefined}>
            {(id, describedBy) => (
              <input
                id={id}
                aria-describedby={describedBy}
                aria-invalid={wrongPassphrase || undefined}
                type="password"
                autoComplete="current-password"
                autoFocus
                disabled={busy}
                value={passphrase}
                onChange={(e) => {
                  setPassphrase(e.target.value);
                  setWrongPassphrase(false);
                }}
                className={`field ${wrongPassphrase ? "border-danger" : ""}`}
              />
            )}
          </Field>
        )}
        <Failure error={error} />
      </Scrolling>
      <Footer>
        <Button variant="outline" size="lg" autoFocus={!archive.sealed} disabled={busy} onClick={() => setStep("list")}>
          {t("common.keep")}
        </Button>
        <Button variant="primary" size="lg" type="submit" disabled={busy || (archive.sealed && !passphrase)}>
          {busy ? t("backup.running") : t("backup.confirm")}
        </Button>
      </Footer>
    </form>
  );

  const rejectedPanel = (problem: string) => (
    <>
      <Scrolling>
        <p role="alert" className="flex gap-2.5 rounded-xl bg-danger-soft px-3 py-2.5 text-sm text-on-danger-soft">
          <Icon icon={CircleAlert} className="mt-px shrink-0" />
          <span>{problem}</span>
        </p>
      </Scrolling>
      <Footer>
        <Button variant="outline" size="lg" onClick={onClose}>
          {t("import.cancel")}
        </Button>
        <Button variant="primary" size="lg" autoFocus onClick={() => setStep("list")}>
          {t("archive.back")}
        </Button>
      </Footer>
    </>
  );

  const title = step === "confirm" ? t("archive.confirmTitle", { when }) : step === "done" ? t("backup.done") : t("archive.title");
  return (
    // Escape on the confirmation goes back to the list, as «Keep» does.
    <Dialog
      title={title}
      onClose={() => (step === "confirm" ? setStep("list") : onClose())}
      width={480}
      height={ARCHIVE_DIALOG_HEIGHT}
      locked={busy && step === "confirm"}
    >
      <div className="flex min-h-0 flex-1 flex-col gap-4" data-archive-step={step}>
        {step === "source"
          ? sourcePanel()
          : step === "list"
            ? listPanel()
            : step === "confirm" && chosen
              ? confirmPanel(chosen)
              : step === "done" && report
                ? (
                    <RestoredPanel
                      summary={t("archive.summary", { count: report.bookmarks, when })}
                      previous={report.previous}
                      journalCleared={current !== undefined}
                      note={
                        [report.offlineLeftOut && t("archive.offlineLeftOut"), report.feedsLeftOut && t("archive.feedsLeftOut")].filter(Boolean).join(" ") || undefined
                      }
                      after={after}
                      onDone={onClose}
                    />
                  )
                : refused && rejectedPanel(refused)}
      </div>
    </Dialog>
  );
}
