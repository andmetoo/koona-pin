import type { TFunction } from "i18next";
import type { ArchiveEntry, BackupFolder, BucketSettings, ErrorDetail } from "../types";

// S3 archives (NP-155): what the bucket form and «Restore from archive…» decide, apart from how they
// look. The secret and the passphrase pass through here only as arguments, never kept or logged.

/** A size as people read it: «12.4 MB», «840 kB». */
export function byteSize(bytes: number, language: string): string {
  const [value, unit] = bytes >= 1e9 ? [bytes / 1e9, "gigabyte"] : bytes >= 1e6 ? [bytes / 1e6, "megabyte"] : [Math.max(bytes, 1000) / 1e3, "kilobyte"];
  return new Intl.NumberFormat(language, { style: "unit", unit, maximumFractionDigits: 1 }).format(value);
}

/** Why a bucket failed, as the error words say it (`errors.reason.*`). */
export const PROBLEM_DETAIL: Record<NonNullable<BackupFolder["problem"]>, ErrorDetail> = {
  wrong_keys: "bucket_wrong_keys",
  no_bucket: "bucket_missing",
  offline: "bucket_offline",
  refused: "bucket_refused",
};

/** The reason in the bucket's «Can't reach …» line, or null when the app did not say. */
export const problemReason = (problem: BackupFolder["problem"], t: TFunction) => (problem ? t(`errors.reason.${PROBLEM_DETAIL[problem]}`) : null);

/** What the bucket fields hold while the form lives. */
export type BucketValues = {
  endpoint: string;
  region: string;
  bucket: string;
  prefix: string;
  pathStyle: boolean;
  keyId: string;
  secret: string;
  plainHttpOk: boolean;
};

export const DEFAULT_PREFIX = "koona-pin/";

export const emptyBucket = (): BucketValues => ({
  endpoint: "",
  region: "auto",
  bucket: "",
  prefix: DEFAULT_PREFIX,
  pathStyle: true,
  keyId: "",
  secret: "",
  plainHttpOk: false,
});

/** An endpoint over plain http: the form warns and asks before `plain_http_ok`. */
export const isPlainHttp = (endpoint: string) => /^http:\/\//i.test(endpoint.trim());

/**
 * The settings sent to the app: trimmed, an address without a scheme gets https, the prefix ends with
 * «/» (empty is the bucket's root), and `plain_http_ok` only counts for an http address.
 */
export function bucketSettings(values: BucketValues): BucketSettings {
  const trimmed = values.endpoint.trim().replace(/\/+$/, "");
  const endpoint = trimmed && !/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? `https://${trimmed}` : trimmed;
  const prefix = values.prefix.trim().replace(/^\/+/, "");
  return {
    endpoint,
    region: values.region.trim() || "auto",
    bucket: values.bucket.trim(),
    prefix: prefix && !prefix.endsWith("/") ? `${prefix}/` : prefix,
    path_style: values.pathStyle,
    key_id: values.keyId.trim(),
    plain_http_ok: isPlainHttp(endpoint) && values.plainHttpOk,
  };
}

/** Every field the connection needs is filled, and an http address was agreed to. */
export const canTest = (values: BucketValues) => {
  const s = bucketSettings(values);
  return !!(s.endpoint && s.bucket && s.key_id && values.secret) && (!isPlainHttp(s.endpoint) || s.plain_http_ok);
};

/**
 * What a passed test is bound to: the settings and the secret. Kept only in the form's state, which
 * goes with the form; any change after the test asks for a new one.
 */
export const testedWith = (values: BucketValues) => JSON.stringify([bucketSettings(values), values.secret]);

export const MIN_PASSPHRASE = 8;

/** The passphrase step of the form: off, a new key (twice, long enough), or the key another computer made (once). */
export type PassphraseState = { encrypt: boolean; keyExists: boolean; passphrase: string; again: string };

/** What the passphrase fields still lack, or null when they are ready. */
export function passphraseProblem({ encrypt, keyExists, passphrase, again }: PassphraseState): "empty" | "short" | "mismatch" | null {
  if (!encrypt) return null;
  if (!passphrase) return "empty";
  if (keyExists) return null;
  if (passphrase.length < MIN_PASSPHRASE) return "short";
  if (passphrase !== again) return "mismatch";
  return null;
}

/** Save waits for a test passed with the values as they are now, and a ready passphrase. */
export const canSave = (values: BucketValues, tested: string | null, pass: PassphraseState) =>
  tested !== null && tested === testedWith(values) && passphraseProblem(pass) === null;

/**
 * Who made an archive, as the restore list shows it: the computer's name, and the start of its id
 * when another computer in the list has the same name, so two «macbook-pro» are told apart.
 */
export function archiveComputer(archive: ArchiveEntry, all: ArchiveEntry[]): string {
  const twin = all.some((other) => other.computer === archive.computer && other.computer_id !== archive.computer_id);
  return twin ? `${archive.computer} (${archive.computer_id.slice(0, 6)})` : archive.computer;
}
