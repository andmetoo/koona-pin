import { useState } from "react";
import { CircleCheck, TriangleAlert } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { BackupFolder } from "../types";
import { desktopOnly } from "../services/api";
import { describeError, toCommandError } from "../services/errors";
import { bucketSettings, canSave, canTest, emptyBucket, isPlainHttp, MIN_PASSPHRASE, passphraseProblem, testedWith, type BucketValues } from "./archives";
import { Icon } from "./icons";
import { Footer, Scrolling } from "./library/Dialogs";
import { Button } from "./ui/Button";
import { Field, Switch } from "./ui/Controls";
import { Dialog } from "./ui/Dialog";

/** The bucket form's and the restore's own height: the fields scroll inside it (NP-118). */
export const ARCHIVE_DIALOG_HEIGHT = "min(640px, calc(100vh - 48px))";

/** A plain warning in amber: plain http, archives not encrypted, a lost passphrase. */
export function Warning({ children }: { children: string }) {
  return (
    <p className="flex shrink-0 gap-2 rounded-lg bg-amber-soft px-3 py-2.5 text-xs leading-[17px] text-on-amber-soft">
      <Icon icon={TriangleAlert} size={14} className="mt-px shrink-0" />
      <span>{children}</span>
    </p>
  );
}

/**
 * The fields of a bucket of S3-compatible storage (NP-155): endpoint, region, bucket, prefix,
 * addressing, the access key and its secret, and for an http address the warning with its consent.
 * The bucket form and a restore on a fresh install share them.
 */
export function BucketFields({
  values,
  onChange,
  disabled,
}: {
  values: BucketValues;
  onChange: (patch: Partial<BucketValues>) => void;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  const text = (key: keyof BucketValues, label: string, more: { type?: string; autoComplete?: string; placeholder?: string; hint?: string; autoFocus?: boolean } = {}) => (
    <Field label={label} hint={more.hint}>
      {(id, describedBy) => (
        <input
          id={id}
          aria-describedby={describedBy}
          type={more.type ?? "text"}
          autoComplete={more.autoComplete ?? "off"}
          autoCapitalize="off"
          spellCheck={false}
          autoFocus={more.autoFocus}
          placeholder={more.placeholder}
          disabled={disabled}
          value={values[key] as string}
          onChange={(e) => onChange({ [key]: e.target.value })}
          className="field"
        />
      )}
    </Field>
  );
  return (
    <div className="flex shrink-0 flex-col gap-3" data-bucket-fields>
      {text("endpoint", t("bucket.endpoint"), { type: "url", placeholder: "https://s3.example.com", autoFocus: true })}
      <div className="grid grid-cols-2 gap-3">
        {text("region", t("bucket.region"))}
        {text("bucket", t("bucket.bucket"))}
      </div>
      <div className="grid grid-cols-2 items-end gap-3">
        {text("prefix", t("bucket.prefix"))}
        <label className="flex h-[34px] items-center gap-2 text-sm">
          <input type="checkbox" checked={values.pathStyle} disabled={disabled} onChange={(e) => onChange({ pathStyle: e.target.checked })} className="size-4 shrink-0 accent-accent" />
          {t("bucket.pathStyle")}
        </label>
      </div>
      <div className="grid grid-cols-2 gap-3">
        {text("keyId", t("bucket.keyId"))}
        {text("secret", t("bucket.secret"), { type: "password", autoComplete: "new-password" })}
      </div>
      {isPlainHttp(values.endpoint) && (
        <div className="flex flex-col gap-2" data-plain-http>
          <Warning>{t("bucket.httpWarning")}</Warning>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={values.plainHttpOk} disabled={disabled} onChange={(e) => onChange({ plainHttpOk: e.target.checked })} className="size-4 shrink-0 accent-accent" />
            {t("bucket.httpOk")}
          </label>
        </div>
      )}
    </div>
  );
}

/**
 * «Add S3-compatible storage» (NP-155), over the Supporter dialog: the bucket's fields, «Test
 * connection», and «Encrypt archives» with its passphrase. Save waits for a test passed with the
 * values as they are; a bucket where another computer made the key asks for that passphrase once.
 * The secret and the passphrase live only in this form's state and go with it.
 */
export function BucketDialog({ onClose, onSaved }: { onClose: () => void; onSaved: (folders: BackupFolder[]) => void }) {
  const { t } = useTranslation();
  const [values, setValues] = useState<BucketValues>(emptyBucket);
  const [encrypt, setEncrypt] = useState(true);
  const [passphrase, setPassphrase] = useState("");
  const [again, setAgain] = useState("");
  const [tested, setTested] = useState<{ with: string; keyExists: boolean } | null>(null);
  const [busy, setBusy] = useState<"test" | "save" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [wrongPassphrase, setWrongPassphrase] = useState(false);

  const current = tested !== null && tested.with === testedWith(values);
  const keyExists = current && tested.keyExists;
  const pass = { encrypt, keyExists, passphrase, again };
  const problem = passphraseProblem(pass);
  const ready = canSave(values, tested?.with ?? null, pass);

  const change = (patch: Partial<BucketValues>) => {
    setValues((now) => ({ ...now, ...patch }));
    setError(null);
  };

  const test = async () => {
    setBusy("test");
    setError(null);
    try {
      const answer = await desktopOnly().testBackupBucket(bucketSettings(values), values.secret);
      setTested({ with: testedWith(values), keyExists: answer.key_exists });
    } catch (err) {
      setTested(null);
      setError(describeError(err));
    } finally {
      setBusy(null);
    }
  };

  const save = async () => {
    if (!ready) return;
    setBusy("save");
    setError(null);
    setWrongPassphrase(false);
    try {
      onSaved(await desktopOnly().addBackupBucket(bucketSettings(values), values.secret, encrypt ? passphrase : null));
      onClose();
    } catch (err) {
      const detail = toCommandError(err).detail;
      if (detail === "wrong_passphrase") setWrongPassphrase(true);
      // The same endpoint, bucket and prefix twice: the detail is the folders' one, the words a bucket's.
      else setError(detail === "backup_folder_taken" ? t("bucket.taken") : describeError(err));
      setBusy(null);
    }
  };

  const passphraseField = (label: string, value: string, set: (value: string) => void, note?: { hint?: string; error?: string }) => (
    <Field label={label} hint={note?.hint} error={note?.error}>
      {(id, describedBy) => (
        <input
          id={id}
          aria-describedby={describedBy}
          aria-invalid={!!note?.error || undefined}
          type="password"
          autoComplete={keyExists ? "current-password" : "new-password"}
          disabled={busy !== null}
          value={value}
          onChange={(e) => {
            set(e.target.value);
            setWrongPassphrase(false);
          }}
          className={`field ${note?.error ? "border-danger" : ""}`}
        />
      )}
    </Field>
  );

  return (
    <Dialog title={t("bucket.title")} onClose={onClose} width={480} height={ARCHIVE_DIALOG_HEIGHT} locked={busy === "save"}>
      <form
        className="flex min-h-0 flex-1 flex-col gap-4"
        data-bucket-form={ready ? "ready" : current ? "tested" : "untested"}
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <Scrolling>
          <p className="text-sm text-muted">{t("bucket.lead")}</p>
          <BucketFields values={values} onChange={change} disabled={busy !== null} />
          <div className="flex shrink-0 items-center gap-3">
            <Button variant="outline" disabled={busy !== null || !canTest(values)} onClick={() => void test()}>
              {busy === "test" ? t("bucket.testing") : t("bucket.test")}
            </Button>
            {current ? (
              <span role="status" className="flex items-center gap-1.5 text-sm font-medium text-accent">
                <Icon icon={CircleCheck} size={14} />
                {t("bucket.tested")}
              </span>
            ) : (
              <span className="text-xs text-subtle">{t("bucket.testFirst")}</span>
            )}
          </div>
          <hr className="shrink-0 border-divider" />
          <div className="flex shrink-0 items-start gap-3">
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-medium">{t("bucket.encrypt")}</span>
              <span className="block text-xs leading-[17px] text-muted">{t("bucket.encryptHint")}</span>
            </span>
            <Switch label={t("bucket.encrypt")} checked={encrypt} disabled={busy !== null} onChange={setEncrypt} />
          </div>
          {!encrypt ? (
            <Warning>{t("bucket.plainWarning")}</Warning>
          ) : keyExists ? (
            <div className="flex shrink-0 flex-col gap-3" data-existing-key>
              <p className="text-sm text-muted">{t("bucket.existingKey")}</p>
              {passphraseField(t("bucket.passphrase"), passphrase, setPassphrase, { error: wrongPassphrase ? t("errors.detail.wrong_passphrase") : undefined })}
            </div>
          ) : (
            <div className="flex shrink-0 flex-col gap-3">
              <div className="grid grid-cols-2 gap-3">
                {passphraseField(t("bucket.passphrase"), passphrase, setPassphrase, {
                  hint: t("bucket.passphraseShort", { min: MIN_PASSPHRASE }),
                  error: problem === "short" && passphrase ? t("bucket.passphraseShort", { min: MIN_PASSPHRASE }) : undefined,
                })}
                {passphraseField(t("bucket.passphraseAgain"), again, setAgain, {
                  error: problem === "mismatch" && again ? t("bucket.passphraseMismatch") : undefined,
                })}
              </div>
              <Warning>{t("bucket.lostWarning")}</Warning>
            </div>
          )}
          {error && (
            <p role="alert" className="shrink-0 rounded-xl bg-danger-soft px-3 py-2.5 text-sm text-on-danger-soft">
              {error}
            </p>
          )}
        </Scrolling>
        <Footer>
          <Button variant="outline" size="lg" disabled={busy === "save"} onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button variant="primary" size="lg" type="submit" disabled={!ready || busy !== null} title={current ? undefined : t("bucket.testFirst")}>
            {busy === "save" ? t("bucket.saving") : t("bucket.save")}
          </Button>
        </Footer>
      </form>
    </Dialog>
  );
}
