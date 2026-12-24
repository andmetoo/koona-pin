//! Koona Pin Commercial License (LICENSE-COMMERCIAL.md, see NOTICE.md in `commercial`).
//!
//! Archives in a bucket (NP-155): with every automatic copy and «Back up now», each bucket gets
//! the whole library as one archive, on a thread of its own and off the library lock:
//!
//! 1. `pack` into `<library>/archive-staging/` once for all buckets of the run;
//! 2. `seal` it to the bucket's key, or take the zip as it is, in `archive-staging/<bucket id>/`;
//! 3. upload it as `<computer id>/koonapin-<computer name>-<UTC>.kpa` (or `.zip`), resumable
//!    through `<name>.upload.json` beside it;
//! 4. remove the local files, and prune this computer's own archives there (7 daily, 4 weekly).
//!
//! A cut upload stays in the bucket's staging folder and is resumed by the next run instead of a
//! new archive; one older than a day is aborted and a new archive is made. Anything else in the
//! staging folder older than a day is swept.
//!
//! Restoring downloads an archive into `archive-staging/restore-<id>/`, opens it with the key in
//! `keys/<key id>.json` and the passphrase when it is sealed, unpacks it there with every hash
//! checked, and `put_back` brings the offline copies and the feed cache back after the library.

use super::bucket::{self, ArchiveEntry, BucketEntry, BucketProblem, Work};
use super::{BackupFolderState, Destination, Stored};
use crate::backup;
use crate::commercial::archive::pack::{self, ArchiveError, Computer};
use crate::commercial::archive::seal::{self, PublicKey, SealError, WrappedKey};
use crate::commercial::s3::{self, Object, S3Error};
use crate::error::{CommandError, ErrorCode, ErrorDetail};
use crate::library_state::Library;
use chrono::{DateTime, NaiveDateTime, Utc};
use std::collections::HashSet;
use std::fmt;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, SystemTime};
use tauri::{AppHandle, Manager};

/// Every archive's name starts so.
const PREFIX: &str = "koonapin-";
const SEALED: &str = ".kpa";
const PLAIN: &str = ".zip";
/// The time in an archive's name, UTC.
const STAMP: &str = "%Y%m%dT%H%M%SZ";
/// The folder of the key files in the bucket, under the prefix.
pub const KEYS: &str = "keys/";
/// A staging file or folder this old belongs to a run cut short long ago.
pub const STALE: Duration = Duration::from_secs(24 * 60 * 60);
/// How often a running upload looks whether its bucket was removed meanwhile.
const REMOVED_CHECK: Duration = Duration::from_secs(2);
/// The resume file of an upload, beside its archive.
const RESUME: &str = ".upload.json";

/// Where archives are built, sealed, kept until sent and downloaded to restore.
pub fn staging(library_folder: &Path) -> PathBuf {
    library_folder.join(pack::STAGING)
}

// ── Names ────────────────────────────────────────────────────────────────────

/// The computer's name as it goes into an archive's name: ASCII letters, digits and dashes,
/// lowercase, at most 40; `computer` when nothing is left.
pub fn name_part(name: &str) -> String {
    let mut out = String::new();
    for c in name.chars() {
        if c.is_ascii_alphanumeric() {
            out.push(c.to_ascii_lowercase());
        } else if !out.is_empty() && !out.ends_with('-') {
            out.push('-');
        }
    }
    let out: String = out.trim_end_matches('-').chars().take(40).collect();
    let out = out.trim_end_matches('-');
    if out.is_empty() {
        "computer".to_string()
    } else {
        out.to_string()
    }
}

/// `koonapin-<computer>-<UTC>.kpa`, or `.zip` when the archive is not sealed.
pub fn archive_name(computer_name: &str, at: DateTime<Utc>, sealed: bool) -> String {
    format!("{PREFIX}{}-{}{}", name_part(computer_name), at.format(STAMP), if sealed { SEALED } else { PLAIN })
}

/// What an archive's name says.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ArchiveName {
    pub computer_name: String,
    pub at: DateTime<Utc>,
    pub sealed: bool,
}

pub fn parse_name(name: &str) -> Option<ArchiveName> {
    let (rest, sealed) = match (name.strip_suffix(SEALED), name.strip_suffix(PLAIN)) {
        (Some(rest), _) => (rest, true),
        (_, Some(rest)) => (rest, false),
        _ => return None,
    };
    let (computer, stamp) = rest.strip_prefix(PREFIX)?.rsplit_once('-')?;
    let at = NaiveDateTime::parse_from_str(stamp, STAMP).ok()?.and_utc();
    (!computer.is_empty()).then(|| ArchiveName { computer_name: computer.to_string(), at, sealed })
}

/// An archive's key, `<computer id>/<name>`, relative to the prefix.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ArchiveKey {
    pub computer_id: String,
    pub name: ArchiveName,
}

pub fn parse_key(key: &str) -> Option<ArchiveKey> {
    let (computer_id, name) = key.split_once('/')?;
    if computer_id.is_empty() || computer_id == KEYS.trim_end_matches('/') || name.contains('/') {
        return None;
    }
    Some(ArchiveKey { computer_id: computer_id.to_string(), name: parse_name(name)? })
}

/// The archives among the listed objects, newest first.
pub fn entries(objects: &[Object]) -> Vec<ArchiveEntry> {
    let mut entries: Vec<ArchiveEntry> = objects
        .iter()
        .filter_map(|o| {
            let parsed = parse_key(&o.key)?;
            Some(ArchiveEntry {
                key: o.key.clone(),
                computer: parsed.name.computer_name,
                computer_id: parsed.computer_id,
                created_at: parsed.name.at,
                size: o.size,
                sealed: parsed.name.sealed,
            })
        })
        .collect();
    entries.sort_by(|a, b| b.created_at.cmp(&a.created_at).then_with(|| a.key.cmp(&b.key)));
    entries
}

/// Which of `listed` the rule of 7 daily and 4 weekly drops, among the archives this computer
/// wrote (`ours`) under its own id only.
pub fn expired_keys(listed: &[String], ours: &[String], computer_id: &str) -> Vec<String> {
    let candidates: Vec<(PathBuf, NaiveDateTime)> = listed
        .iter()
        .filter(|key| ours.contains(key))
        .filter_map(|key| {
            let parsed = parse_key(key)?;
            (parsed.computer_id == computer_id).then(|| (PathBuf::from(key), parsed.name.at.naive_utc()))
        })
        .collect();
    backup::expired(&candidates).into_iter().map(|path| path.to_string_lossy().into_owned()).collect()
}

// ── Failures ─────────────────────────────────────────────────────────────────

/// Why an archive was not made, sent or restored.
#[derive(Debug)]
pub enum Failure {
    S3(S3Error),
    Seal(SealError),
    Archive(ArchiveError),
    /// This computer: a file, a folder, a secret missing.
    Local(String),
    /// A sealed archive and no passphrase.
    NeedPassphrase,
    /// The key the archive is sealed to is not in the bucket.
    NoKey,
}

impl fmt::Display for Failure {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Failure::S3(e) => write!(f, "{e}"),
            Failure::Seal(e) => write!(f, "{e}"),
            Failure::Archive(e) => write!(f, "{e}"),
            Failure::Local(e) => write!(f, "{e}"),
            Failure::NeedPassphrase => f.write_str("the archive is sealed and no passphrase was given"),
            Failure::NoKey => f.write_str("the key the archive is sealed to is not in the bucket"),
        }
    }
}

impl From<S3Error> for Failure {
    fn from(e: S3Error) -> Self {
        Failure::S3(e)
    }
}

impl From<SealError> for Failure {
    fn from(e: SealError) -> Self {
        Failure::Seal(e)
    }
}

impl From<ArchiveError> for Failure {
    fn from(e: ArchiveError) -> Self {
        Failure::Archive(e)
    }
}

impl From<io::Error> for Failure {
    fn from(e: io::Error) -> Self {
        Failure::Local(e.to_string())
    }
}

impl Failure {
    /// The row's problem: only the bucket's own failures name one.
    pub fn problem(&self) -> Option<BucketProblem> {
        match self {
            Failure::S3(e) => bucket::problem_of(e),
            _ => None,
        }
    }

    pub fn to_error(&self) -> CommandError {
        match self {
            Failure::S3(e) => bucket::s3_error(e),
            Failure::Seal(e) => bucket::seal_error(e),
            Failure::Archive(ArchiveError::Io { .. } | ArchiveError::Snapshot { .. }) | Failure::Local(_) => CommandError::internal(self),
            Failure::Archive(_) => CommandError::detailed(ErrorCode::InvalidRequest, ErrorDetail::ArchiveDamaged, self.to_string()),
            Failure::NeedPassphrase => CommandError::detailed(ErrorCode::InvalidRequest, ErrorDetail::WrongPassphrase, self.to_string()),
            Failure::NoKey => CommandError::detailed(ErrorCode::InvalidRequest, ErrorDetail::ArchiveOtherKey, self.to_string()),
        }
    }
}

// ── Keys ─────────────────────────────────────────────────────────────────────

/// The key files under `keys/`.
pub async fn key_files(client: &s3::Client) -> Result<Vec<String>, S3Error> {
    Ok(client.list(KEYS).await?.into_iter().map(|o| o.key).filter(|k| k.ends_with(".json")).collect())
}

/// Downloads and reads one key file through `scratch`.
pub async fn fetch_key(client: &s3::Client, key: &str, scratch: &Path) -> Result<WrappedKey, Failure> {
    fs::create_dir_all(scratch)?;
    let file = scratch.join(format!("key-{}.json", super::new_id()));
    let downloaded = client.download(key, &file).await;
    let text = downloaded.map_err(|e| match e {
        S3Error::Refused(404) => Failure::NoKey,
        other => Failure::S3(other),
    });
    let text = text.and_then(|()| fs::read_to_string(&file).map_err(Failure::from));
    let _ = fs::remove_file(&file);
    serde_json::from_str(&text?).map_err(|_| Failure::Seal(SealError::BadKeyFile("not a key file")))
}

/// Uploads a key file as `keys/<id>.json` through `scratch`.
pub async fn upload_key(client: &s3::Client, wrapped: &WrappedKey, scratch: &Path) -> Result<(), Failure> {
    fs::create_dir_all(scratch)?;
    let file = scratch.join(format!("{}.json", wrapped.id));
    fs::write(&file, serde_json::to_vec_pretty(wrapped).map_err(io::Error::other)?)?;
    let sent = client.upload(&format!("{KEYS}{}.json", wrapped.id), &file, &scratch.join(format!("{}{RESUME}", wrapped.id))).await;
    let _ = fs::remove_file(&file);
    Ok(sent?)
}

/// The key archives are sealed to when a bucket is added with a passphrase: the one in the
/// bucket that the passphrase opens, so one passphrase opens every computer's archives, or a new
/// pair whose private key goes up wrapped by the passphrase. Argon2id runs off the async runtime.
pub async fn key_for(client: &s3::Client, passphrase: String, scratch: &Path) -> Result<PublicKey, Failure> {
    let existing = key_files(client).await?;
    if existing.is_empty() {
        let (public, wrapped) = tokio::task::spawn_blocking(move || {
            let (public, private) = seal::generate();
            let wrapped = seal::wrap(&private, &public, &passphrase);
            (public, wrapped)
        })
        .await
        .map_err(|e| Failure::Local(e.to_string()))?;
        upload_key(client, &wrapped, scratch).await?;
        return Ok(public);
    }
    let mut last = Failure::Seal(SealError::WrongPassphrase);
    for key in existing {
        let wrapped = match fetch_key(client, &key, scratch).await {
            Ok(wrapped) => wrapped,
            Err(Failure::S3(e)) => return Err(Failure::S3(e)),
            Err(other) => {
                last = other;
                continue;
            }
        };
        let tried = passphrase.clone();
        let opened = tokio::task::spawn_blocking(move || seal::unwrap(&wrapped, &tried).map(|(public, _)| public))
            .await
            .map_err(|e| Failure::Local(e.to_string()))?;
        match opened {
            Ok(public) => return Ok(public),
            Err(e) => last = Failure::Seal(e),
        }
    }
    // A wrong passphrase says more than a broken file beside a good one.
    Err(last)
}

// ── Sending ──────────────────────────────────────────────────────────────────

/// What a sent archive left in the list.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Archived {
    pub key: String,
    pub size: u64,
    pub at: DateTime<Utc>,
}

/// The archive a run left in a bucket's staging folder to resume, and whether it is older than
/// a day.
pub fn pending(dir: &Path) -> Option<(PathBuf, bool)> {
    let mut found: Vec<(String, PathBuf, SystemTime)> = fs::read_dir(dir)
        .ok()?
        .filter_map(Result::ok)
        .filter_map(|e| {
            let name = e.file_name().to_str()?.to_string();
            parse_name(&name)?;
            let modified = e.metadata().and_then(|m| m.modified()).ok()?;
            Some((name, e.path(), modified))
        })
        .collect();
    found.sort_by(|a, b| b.0.cmp(&a.0));
    let (_, path, modified) = found.into_iter().next()?;
    let stale = modified.elapsed().is_ok_and(|age| age > STALE);
    Some((path, stale))
}

/// Aborts every upload a bucket's staging folder holds and removes what is there.
pub async fn abandon(client: &s3::Client, dir: &Path) {
    let Ok(entries) = fs::read_dir(dir) else { return };
    for entry in entries.filter_map(Result::ok) {
        let path = entry.path();
        if path.to_string_lossy().ends_with(RESUME) {
            if let Err(error) = client.abort_upload(&path).await {
                eprintln!("An old upload to a bucket could not be aborted: {error}");
            }
        }
        let _ = if path.is_dir() { fs::remove_dir_all(&path) } else { fs::remove_file(&path) };
    }
}

/// The file sent to one bucket, at `out`: `zip` sealed to `to`, or the zip as it is.
pub fn prepare(zip: &Path, to: Option<&PublicKey>, out: &Path) -> Result<(), Failure> {
    match to {
        Some(key) => Ok(seal::seal(key, zip, out)?),
        // Under a temporary name first, as `seal` does: a copy cut short (a full disk) never
        // carries an archive's name, which `pending` would take as whole and send.
        None => {
            let name = out.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
            let temporary = out.with_file_name(format!(".{name}.{}.tmp", super::new_id()));
            let made = fs::hard_link(zip, &temporary)
                .or_else(|_| fs::copy(zip, &temporary).map(|_| ()))
                .and_then(|()| fs::rename(&temporary, out));
            if made.is_err() {
                let _ = fs::remove_file(&temporary);
            }
            Ok(made?)
        }
    }
}

/// Uploads `file` as `<computer id>/<its name>`, resuming what an earlier call sent, and removes
/// it once it is in the bucket.
pub async fn send(client: &s3::Client, computer_id: &str, file: &Path) -> Result<Archived, Failure> {
    let name = file.file_name().and_then(|n| n.to_str()).ok_or_else(|| Failure::Local("an archive without a name".into()))?;
    let at = parse_name(name).map(|n| n.at).unwrap_or_else(Utc::now);
    let key = format!("{computer_id}/{name}");
    let size = fs::metadata(file)?.len();
    let resume = file.with_file_name(format!("{name}{RESUME}"));
    client.upload(&key, file, &resume).await?;
    let _ = fs::remove_file(file);
    let _ = fs::remove_file(&resume);
    Ok(Archived { key, size, at })
}

/// Prunes this computer's archives under its id: of the keys it wrote (`ours`), those the rule
/// drops are deleted. Returns the keys still its own; `newest` stays even when a listing does not
/// show it yet.
pub async fn prune(client: &s3::Client, computer_id: &str, ours: Vec<String>, newest: &str) -> Result<Vec<String>, S3Error> {
    let listed: Vec<String> = client.list(&format!("{computer_id}/")).await?.into_iter().map(|o| o.key).collect();
    let mut deleted = Vec::new();
    for key in expired_keys(&listed, &ours, computer_id) {
        if key == newest {
            continue;
        }
        client.delete(&key).await?;
        deleted.push(key);
    }
    Ok(ours.into_iter().filter(|k| !deleted.contains(k) && (listed.contains(k) || k == newest)).collect())
}

/// Every archive under the prefix, newest first.
pub async fn list(client: &s3::Client) -> Result<Vec<ArchiveEntry>, S3Error> {
    Ok(entries(&client.list("").await?))
}

/// The newest of the archives this computer wrote to a bucket, by the time in its name.
pub fn newest_written(written: &[String]) -> Option<&str> {
    written.iter().filter_map(|key| Some((parse_key(key)?.name.at, key.as_str()))).max().map(|(_, key)| key)
}

/// Whether the last archive this computer sent to `b` is still listed there. A listing that
/// fails says no, so a fresh archive is tried and its failure shows in the row.
async fn last_still_there(client: &s3::Client, b: &BucketEntry) -> bool {
    let Some(newest) = newest_written(&b.written) else {
        return false;
    };
    client.list(&format!("{}/", b.computer)).await.is_ok_and(|listed| listed.iter().any(|o| o.key == newest))
}

/// What one run did for one bucket.
#[derive(Debug)]
pub enum Sent {
    /// An archive went up: it, the keys still this computer's own, and what it held (none for an
    /// earlier archive resumed, which the next run then compares with nothing).
    New { archived: Archived, written: Vec<String>, fingerprint: Option<String> },
    /// The library held the same as the last archive sent there: nothing went up.
    Unchanged,
}

pub type Outcome = Result<Sent, Failure>;

/// Records a run's outcome on the bucket it was made for only: one removed meanwhile wins.
pub(super) fn record(stored: &mut Stored, id: &str, outcome: &Outcome) {
    let found = stored.destinations.iter_mut().find_map(|d| match d {
        Destination::Bucket(b) if b.id == id => Some(b),
        _ => None,
    });
    let Some(b) = found else { return };
    match outcome {
        Ok(Sent::New { archived, written, fingerprint }) => {
            b.failed = false;
            b.problem = None;
            b.last_copy = Some(archived.at);
            b.size = Some(archived.size);
            b.written = written.clone();
            b.fingerprint = fingerprint.clone();
            b.checked = None;
        }
        Ok(Sent::Unchanged) => {
            b.failed = false;
            b.problem = None;
            b.checked = Some(Utc::now());
        }
        Err(failure) => {
            b.failed = true;
            b.problem = failure.problem();
        }
    }
}

/// Removes what a run cut short long ago left at the top of the staging folder: zips, restore
/// folders, the folders of buckets no longer in the list. The folders of `buckets` are each
/// bucket's own run's.
pub fn sweep(staging: &Path, buckets: &HashSet<String>, now: SystemTime) {
    let Ok(entries) = fs::read_dir(staging) else { return };
    for entry in entries.filter_map(Result::ok) {
        if entry.file_name().to_str().is_some_and(|name| buckets.contains(name)) {
            continue;
        }
        let old = entry.metadata().and_then(|m| m.modified()).is_ok_and(|at| now.duration_since(at).unwrap_or_default() > STALE);
        if old {
            let path = entry.path();
            let _ = if path.is_dir() { fs::remove_dir_all(&path) } else { fs::remove_file(&path) };
        }
    }
}

/// Lets go of the buckets a run claimed, however it ends.
struct Claimed<'a> {
    state: &'a BackupFolderState,
    ids: Vec<String>,
}

impl Drop for Claimed<'_> {
    fn drop(&mut self) {
        if let Ok(mut busy) = self.state.archiving.lock() {
            for id in &self.ids {
                busy.remove(id);
            }
        }
    }
}

/// One run: an archive for each of `buckets` not busy with an earlier run, each on a thread of
/// its own, every row recorded as it ends. Called on a thread of its own, never on the UI's.
pub(super) fn run(app: &AppHandle, buckets: Vec<BucketEntry>) {
    if bucket::plan_refusal(Work::Archive, crate::billing::backups_allowed(app)).is_some() {
        return;
    }
    let (Some(state), Some(library)) = (app.try_state::<BackupFolderState>(), app.try_state::<Arc<Library>>()) else {
        return;
    };
    let state = state.inner();
    let paths = library.paths.clone();
    let claimed: Vec<BucketEntry> = match state.archiving.lock() {
        Ok(mut busy) => buckets.into_iter().filter(|b| busy.insert(b.id.clone())).collect(),
        Err(_) => return,
    };
    if claimed.is_empty() {
        return;
    }
    let _claimed = Claimed { state, ids: claimed.iter().map(|b| b.id.clone()).collect() };
    let staging = staging(&state.folder());
    let listed: HashSet<String> = state.get().destinations.iter().filter_map(Destination::bucket).map(|b| b.id.clone()).collect();
    sweep(&staging, &listed, SystemTime::now());

    let fail_all = |failure: &dyn Fn() -> Failure| {
        for b in &claimed {
            let outcome: Outcome = Err(failure());
            let _ = state.update(app, |s| record(s, &b.id, &outcome));
        }
    };
    let http = match bucket::http() {
        Ok(http) => http,
        Err(error) => return fail_all(&|| Failure::Local(error.message.clone())),
    };
    let secrets = match bucket::secrets(state) {
        Ok(secrets) => secrets,
        Err(error) => {
            eprintln!("The bucket secrets could not be read: {error}");
            return fail_all(&|| Failure::Local("the bucket secrets could not be read".into()));
        }
    };

    // One zip for every bucket that has no cut upload to resume.
    let resumed: Vec<Option<PathBuf>> =
        claimed.iter().map(|b| pending(&staging.join(&b.id)).and_then(|(file, stale)| (!stale).then_some(file))).collect();
    let at = Utc::now();
    let host = crate::commercial::sync::identity::host_name();
    let zip = staging.join(format!("pack-{}.zip", super::new_id()));
    let packed: Option<Result<String, ArchiveError>> = resumed.iter().any(Option::is_none).then(|| {
        let computer = Computer { id: claimed[0].computer.clone(), name: host.clone() };
        pack::pack(&paths, &computer, &zip).map(|manifest| manifest.fingerprint())
    });

    std::thread::scope(|scope| {
        for (b, resume) in claimed.iter().zip(resumed) {
            let (secret, http, staging, zip, packed, host) = (secrets.get(&b.id), &http, &staging, &zip, packed.as_ref(), &host);
            scope.spawn(move || {
                // A bucket removed while the run goes on gets nothing more: no upload, no pruning.
                let still_listed = || state.get().destinations.iter().filter_map(Destination::bucket).any(|listed| listed.id == b.id);
                let outcome = tauri::async_runtime::block_on(archive_one(b, secret.map(String::as_str), http, staging, resume, packed.map(|p| (p, zip.as_path())), host, at, &still_listed));
                if let Err(failure) = &outcome {
                    eprintln!("An archive for a bucket failed: {failure}");
                }
                let _ = state.update(app, |s| record(s, &b.id, &outcome));
            });
        }
    });
    let _ = fs::remove_file(&zip);
}

/// One bucket's part of a run.
#[allow(clippy::too_many_arguments)]
async fn archive_one(
    b: &BucketEntry,
    secret: Option<&str>,
    http: &reqwest::Client,
    staging: &Path,
    resume: Option<PathBuf>,
    packed: Option<(&Result<String, ArchiveError>, &Path)>,
    host: &str,
    at: DateTime<Utc>,
    still_listed: &dyn Fn() -> bool,
) -> Outcome {
    let secret = secret.ok_or_else(|| Failure::Local("the bucket's secret is missing".into()))?;
    let client = bucket::connect(&b.bucket, secret, http.clone())?;
    let dir = staging.join(&b.id);
    let (file, fingerprint) = match resume {
        Some(file) => (file, None),
        None => {
            // An upload cut more than a day ago: aborted, and a fresh archive instead.
            abandon(&client, &dir).await;
            let (fingerprint, zip) = match packed {
                Some((Ok(fingerprint), zip)) => (fingerprint, zip),
                Some((Err(error), _)) => return Err(Failure::Archive(error.clone())),
                None => return Err(Failure::Local("no archive was made".into())),
            };
            // The same library as the last archive that got there: not sent again, so a quiet
            // week does not fill the bucket (or a quota) with copies of one archive.
            // Only while that archive is still there: a bucket's own lifecycle rule may have
            // expired it, and then a fresh one goes up.
            if !b.failed && b.fingerprint.as_deref() == Some(fingerprint.as_str()) && last_still_there(&client, b).await {
                return Ok(Sent::Unchanged);
            }
            fs::create_dir_all(&dir)?;
            let out = dir.join(archive_name(host, at, b.public_key.is_some()));
            prepare(zip, b.public_key.as_ref(), &out)?;
            (out, Some(fingerprint.clone()))
        }
    };
    // A bucket removed before or while the archive goes up gets nothing more: the upload stops at
    // the next check (every couple of seconds) and its parts are aborted on the server.
    let removed = async {
        while still_listed() {
            tokio::time::sleep(REMOVED_CHECK).await;
        }
    };
    let archived = tokio::select! {
        biased;
        () = removed => {
            abandon(&client, &dir).await;
            return Err(Failure::Local("the bucket was removed".into()));
        }
        sent = send(&client, &b.computer, &file) => sent?,
    };
    let mut ours = b.written.clone();
    if !ours.contains(&archived.key) {
        ours.push(archived.key.clone());
    }
    if !still_listed() {
        return Ok(Sent::New { archived, written: ours, fingerprint });
    }
    let kept = match prune(&client, &b.computer, ours.clone(), &archived.key).await {
        Ok(kept) => kept,
        Err(error) => {
            eprintln!("Pruning old archives in a bucket failed: {error}");
            ours
        }
    };
    Ok(Sent::New { archived, written: kept, fingerprint })
}

// ── Restoring ────────────────────────────────────────────────────────────────

/// Downloads the archive `key` into `dir`, opens it with the passphrase when it is sealed, and
/// unpacks it with every hash checked into `dir/unpacked`, which it returns. The heavy work runs
/// off the async runtime.
pub async fn fetch(client: &s3::Client, key: &str, passphrase: Option<String>, dir: &Path) -> Result<PathBuf, Failure> {
    let parsed = parse_key(key).ok_or(Failure::Archive(ArchiveError::Manifest("not an archive's name".into())))?;
    fs::create_dir_all(dir)?;
    let name = key.rsplit('/').next().unwrap_or(key);
    let downloaded = dir.join(name);
    client.download(key, &downloaded).await?;
    let zip = if parsed.name.sealed {
        let passphrase = passphrase.filter(|p| !p.is_empty()).ok_or(Failure::NeedPassphrase)?;
        let key_id = seal::key_id(&downloaded)?;
        let wrapped = fetch_key(client, &format!("{KEYS}{key_id}.json"), dir).await?;
        let zip = dir.join("archive.zip");
        let (sealed, plain) = (downloaded.clone(), zip.clone());
        tokio::task::spawn_blocking(move || -> Result<(), Failure> {
            let (_, private) = seal::unwrap(&wrapped, &passphrase)?;
            seal::open(&private, &sealed, &plain)?;
            Ok(())
        })
        .await
        .map_err(|e| Failure::Local(e.to_string()))??;
        let _ = fs::remove_file(&downloaded);
        zip
    } else {
        downloaded
    };
    let unpacked = dir.join("unpacked");
    let (from, to) = (zip.clone(), unpacked.clone());
    tokio::task::spawn_blocking(move || pack::unpack(&from, &to)).await.map_err(|e| Failure::Local(e.to_string()))??;
    let _ = fs::remove_file(&zip);
    Ok(unpacked)
}

/// Puts the restored offline copies in place of the current ones, all or nothing. The restored
/// ones first move into `offline/.partial-restore-<id>/`, then the current ones move aside into
/// `offline/.old-restore-<id>/` (which `offline::sweep` removes after a day), then the restored
/// ones move in. A failure at any step moves back what already moved, so the current copies are
/// never left aside to be swept while the restored set is incomplete. Under the library lock when
/// the library is open.
pub fn put_back_offline(library_folder: &Path, restored: &Path) -> io::Result<()> {
    let root = library_folder.join(crate::offline::FOLDER);
    fs::create_dir_all(&root)?;
    let id = super::new_id();
    let incoming = root.join(format!("{}restore-{id}", crate::offline::STAGING));
    let aside = root.join(format!("{}restore-{id}", crate::offline::REPLACED));

    // 1. The restored copies beside the current ones, on the same disk, out of sight.
    let mut moved_incoming = Vec::new();
    let names = if restored.is_dir() { visible(restored)? } else { Vec::new() };
    if let Err(error) = move_all(&names, restored, &incoming, &mut moved_incoming) {
        undo(&moved_incoming, restored, &incoming);
        let _ = fs::remove_dir(&incoming);
        return Err(error);
    }
    // 2. The current copies aside.
    let mut moved_aside = Vec::new();
    if let Err(error) = visible(&root).and_then(|current| move_all(&current, &root, &aside, &mut moved_aside)) {
        undo(&moved_aside, &root, &aside);
        let _ = fs::remove_dir(&aside);
        let _ = fs::remove_dir_all(&incoming);
        return Err(error);
    }
    // 3. The restored copies in.
    let mut moved_in = Vec::new();
    if let Err(error) = visible(&incoming).and_then(|restoring| move_all(&restoring, &incoming, &root, &mut moved_in)) {
        undo(&moved_in, &incoming, &root);
        undo(&moved_aside, &root, &aside);
        let _ = fs::remove_dir(&aside);
        let _ = fs::remove_dir_all(&incoming);
        return Err(error);
    }
    let _ = fs::remove_dir(&incoming);
    Ok(())
}

/// The names in `dir` that are copies: not the hidden folders of a save or a swap in progress.
fn visible(dir: &Path) -> io::Result<Vec<std::ffi::OsString>> {
    Ok(fs::read_dir(dir)?.filter_map(Result::ok).map(|e| e.file_name()).filter(|n| !n.to_string_lossy().starts_with('.')).collect())
}

/// Moves `names` from `from` into `to`, noting each in `moved` so that `undo` can take them back.
fn move_all(names: &[std::ffi::OsString], from: &Path, to: &Path, moved: &mut Vec<std::ffi::OsString>) -> io::Result<()> {
    fs::create_dir_all(to)?;
    for name in names {
        fs::rename(from.join(name), to.join(name))?;
        moved.push(name.clone());
    }
    Ok(())
}

/// Moves back what `move_all` moved from `from` into `to`, the last first.
fn undo(moved: &[std::ffi::OsString], from: &Path, to: &Path) {
    for name in moved.iter().rev() {
        let _ = fs::rename(to.join(name), from.join(name));
    }
}

/// Puts the restored feed cache in place of a closed one: its journal files go with it.
pub fn put_back_feeds_file(library_folder: &Path, restored: &Path) -> io::Result<()> {
    let target = library_folder.join(crate::feeds::cache::FILE);
    for suffix in ["-wal", "-shm"] {
        let _ = fs::remove_file(format!("{}{suffix}", target.display()));
    }
    fs::rename(restored, target)
}

/// Puts the restored offline copies back, with one more try after a short wait: a copy folder
/// held open a moment (the reader, an antivirus scan) fails a rename. False when they could not.
pub fn put_back_offline_retrying(library_folder: &Path, unpacked: &Path) -> bool {
    let restored = unpacked.join(crate::offline::FOLDER);
    match put_back_offline(library_folder, &restored).or_else(|_| {
        std::thread::sleep(std::time::Duration::from_secs(1));
        put_back_offline(library_folder, &restored)
    }) {
        Ok(()) => true,
        Err(error) => {
            eprintln!("The offline copies of the archive could not be put back: {error}");
            false
        }
    }
}

/// Puts the restored feed cache back: into the open cache in place under its own lock
/// (`FeedCache::replace_with`), or as the file of a closed one. A cache that cannot is left as
/// it is, and fills again. Never under the library's lock: a large cache takes a while. True
/// when it came back, or the archive had none (feeds never used there); false when it was left out.
pub fn put_back_feeds(app: &AppHandle, library_folder: &Path, unpacked: &Path) -> bool {
    let restored = unpacked.join(crate::feeds::cache::FILE);
    !restored.is_file()
        || match app.try_state::<Arc<crate::feeds::cache::FeedCache>>() {
            Some(cache) => cache.replace_with(&restored),
            None => put_back_feeds_file(library_folder, &restored).map_err(|e| e.to_string()),
        }
        .map_err(|error| eprintln!("The feed cache of the archive was left out: {error}"))
        .is_ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(text: &str) -> DateTime<Utc> {
        DateTime::parse_from_rfc3339(text).unwrap().to_utc()
    }

    #[test]
    fn archive_names_carry_the_computer_and_the_time() {
        let when = at("2026-11-30T09:05:07Z");
        assert_eq!(archive_name("Anna's MacBook Pro.local", when, true), "koonapin-anna-s-macbook-pro-local-20261130T090507Z.kpa");
        assert_eq!(archive_name("Компьютер", when, false), "koonapin-computer-20261130T090507Z.zip");
        assert_eq!(name_part("  --Desk  2--  "), "desk-2");
        assert_eq!(name_part(&"x".repeat(80)).len(), 40);
        let parsed = parse_name("koonapin-anna-s-macbook-20261130T090507Z.kpa").unwrap();
        assert_eq!(parsed, ArchiveName { computer_name: "anna-s-macbook".into(), at: when, sealed: true });
        assert!(!parse_name("koonapin-desk-20261130T090507Z.zip").unwrap().sealed);
        for not in [
            "koonapin-desk-20261130T090507Z.kpa.upload.json",
            ".koonapin-desk-20261130T090507Z.kpa.abc.tmp",
            "koonapin--20261130T090507Z.kpa",
            "koonapin-desk-yesterday.kpa",
            "koonapin.auto-20261130-090000.db",
            "notes.zip",
        ] {
            assert_eq!(parse_name(not), None, "{not}");
        }
        let key = parse_key("c0ffee/koonapin-desk-20261130T090507Z.kpa").unwrap();
        assert_eq!(key.computer_id, "c0ffee");
        for not in ["koonapin-desk-20261130T090507Z.kpa", "keys/koonapin-desk-20261130T090507Z.kpa", "a/b/koonapin-desk-20261130T090507Z.kpa", "/koonapin-desk-20261130T090507Z.kpa"] {
            assert_eq!(parse_key(not), None, "{not}");
        }
    }

    #[test]
    fn the_list_has_every_computers_archives_newest_first_and_nothing_else() {
        let object = |key: &str, size| Object { key: key.into(), size, last_modified: None, etag: None };
        let listed = [
            object("keys/0123456789abcdef.json", 300),
            object("aaa/koonapin-desk-20261128T090000Z.kpa", 10),
            object("bbb/koonapin-laptop-20261130T090000Z.zip", 20),
            object("bbb/notes.txt", 1),
            object(".koonapin-test-1", 1),
        ];
        let entries = entries(&listed);
        assert_eq!(entries.iter().map(|e| e.key.as_str()).collect::<Vec<_>>(), ["bbb/koonapin-laptop-20261130T090000Z.zip", "aaa/koonapin-desk-20261128T090000Z.kpa"]);
        assert_eq!((entries[0].computer.as_str(), entries[0].size, entries[0].sealed), ("laptop", 20, false));
        assert!(entries[1].sealed);
    }

    #[test]
    fn pruning_keeps_the_rule_and_touches_only_this_computers_own_archives() {
        let mine = |day: u32| format!("me/koonapin-desk-202610{day:02}T090000Z.kpa");
        let ours: Vec<String> = (1..=30).map(mine).collect();
        // Another computer's archives, a file of the person's own and an archive under our id we
        // did not write (a copy of this library elsewhere) are listed too.
        let mut listed = ours.clone();
        listed.extend((1..=30).map(|day| format!("other/koonapin-laptop-202610{day:02}T090000Z.kpa")));
        listed.push("me/notes.txt".into());
        listed.push("me/koonapin-desk-20261001T080000Z.zip".into());
        let mut gone = expired_keys(&listed, &ours, "me");
        gone.sort();
        assert!(!gone.is_empty());
        assert!(gone.iter().all(|k| ours.contains(k)), "only what this computer wrote: {gone:?}");
        // The last 7 days, and one for each of the 3 earlier weeks October has before them.
        assert_eq!(30 - gone.len(), 10, "7 daily and the weekly ones stay");
        assert!(!gone.contains(&mine(30)) && !gone.contains(&mine(24)));
        // Keys written under another id never count, even when listed as ours by mistake.
        assert!(expired_keys(&listed, &listed, "nobody").is_empty());
    }

    #[test]
    fn a_run_is_recorded_only_on_its_own_bucket() {
        let mut stored = Stored::default();
        let entry = BucketEntry {
            id: "b".into(),
            kind: bucket::BucketKind::Bucket,
            bucket: bucket::tests::settings(),
            computer: "me".into(),
            public_key: None,
            last_copy: None,
            size: None,
            failed: false,
            problem: None,
            written: vec![],
            fingerprint: None,
            checked: None,
        };
        stored.destinations.push(Destination::Bucket(entry));
        let sent: Outcome = Ok(Sent::New {
            archived: Archived { key: "me/a.kpa".into(), size: 42, at: at("2026-11-30T09:00:00Z") },
            written: vec!["me/a.kpa".into()],
            fingerprint: Some("f1".into()),
        });
        record(&mut stored, "gone", &sent);
        assert_eq!(stored.destinations[0].bucket().unwrap().last_copy, None);
        record(&mut stored, "b", &sent);
        let b = stored.destinations[0].bucket().unwrap();
        assert_eq!((b.size, b.failed, b.written.len()), (Some(42), false, 1));
        record(&mut stored, "b", &Err(Failure::S3(S3Error::Offline)));
        let b = stored.destinations[0].bucket().unwrap();
        assert_eq!((b.failed, b.problem, b.size), (true, Some(BucketProblem::Offline), Some(42)), "the last archive stays shown");
        // Nothing new to send: the row recovers, keeps the last archive and what it held, and says
        // when it was found up to date.
        record(&mut stored, "b", &Ok(Sent::Unchanged));
        let b = stored.destinations[0].bucket().unwrap();
        assert_eq!((b.failed, b.problem, b.size, b.fingerprint.as_deref()), (false, None, Some(42), Some("f1")));
        assert!(b.checked.is_some());
    }

    #[test]
    fn the_newest_written_archive_is_found_by_the_time_in_its_name() {
        let written: Vec<String> =
            ["me/koonapin-desk-20261128T090000Z.kpa", "me/koonapin-desk-20261130T090000Z.kpa", "me/koonapin-desk-20261129T090000Z.kpa", "keys/x.json"].map(String::from).to_vec();
        assert_eq!(newest_written(&written), Some("me/koonapin-desk-20261130T090000Z.kpa"));
        assert_eq!(newest_written(&[]), None);
    }

    #[test]
    fn stale_staging_files_go_and_fresh_ones_and_bucket_folders_stay() {
        let staging = std::env::temp_dir().join(format!("koonapin-archive-staging-{}", super::super::new_id()));
        fs::create_dir_all(staging.join("bucket-1")).unwrap();
        fs::create_dir_all(staging.join("restore-old")).unwrap();
        fs::write(staging.join("pack-old.zip"), b"zip").unwrap();
        fs::write(staging.join("pack-new.zip"), b"zip").unwrap();
        let later = SystemTime::now() + STALE + Duration::from_secs(60);
        fs::File::options().write(true).open(staging.join("pack-new.zip")).unwrap().set_modified(later).unwrap();
        sweep(&staging, &HashSet::from(["bucket-1".to_string()]), later);
        let mut left: Vec<String> = fs::read_dir(&staging).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
        left.sort();
        assert_eq!(left, ["bucket-1", "pack-new.zip"]);
        // A cut upload left in a bucket's folder is found to resume; the resume file is not one.
        let dir = staging.join("bucket-1");
        fs::write(dir.join("koonapin-desk-20261130T090000Z.kpa"), b"sealed").unwrap();
        fs::write(dir.join("koonapin-desk-20261130T090000Z.kpa.upload.json"), b"{}").unwrap();
        let (file, stale) = pending(&dir).unwrap();
        assert_eq!(file, dir.join("koonapin-desk-20261130T090000Z.kpa"));
        assert!(!stale);
        let _ = fs::remove_dir_all(staging);
    }

    #[test]
    fn a_move_that_fails_halfway_is_taken_back() {
        let dir = std::env::temp_dir().join(format!("koonapin-move-all-{}", super::super::new_id()));
        let (from, to) = (dir.join("from"), dir.join("to"));
        for name in ["1", "2", "3"] {
            fs::create_dir_all(from.join(name)).unwrap();
            fs::write(from.join(name).join("article.html"), name).unwrap();
        }
        // "2" cannot move: a folder with something in it is in its place there.
        fs::create_dir_all(to.join("2/taken")).unwrap();
        let names: Vec<std::ffi::OsString> = ["1", "2", "3"].map(Into::into).to_vec();
        let mut moved = Vec::new();
        assert!(move_all(&names, &from, &to, &mut moved).is_err());
        assert_eq!(moved, ["1"]);
        undo(&moved, &from, &to);
        for name in ["1", "2", "3"] {
            assert_eq!(fs::read(from.join(name).join("article.html")).unwrap(), name.as_bytes(), "{name} is back");
        }
        assert!(!to.join("1").exists());
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn restored_offline_copies_replace_the_current_ones_which_wait_aside() {
        let library = std::env::temp_dir().join(format!("koonapin-put-back-{}", super::super::new_id()));
        let offline = library.join(crate::offline::FOLDER);
        fs::create_dir_all(offline.join("3")).unwrap();
        fs::write(offline.join("3/article.html"), b"current").unwrap();
        fs::create_dir_all(offline.join(".partial-9-x")).unwrap();
        let restored = library.join("unpacked/offline");
        fs::create_dir_all(restored.join("7")).unwrap();
        fs::write(restored.join("7/article.html"), b"restored").unwrap();
        put_back_offline(&library, &restored).unwrap();
        assert_eq!(fs::read(offline.join("7/article.html")).unwrap(), b"restored");
        assert!(!offline.join("3").exists());
        let aside: Vec<_> = fs::read_dir(&offline).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).filter(|n| n.starts_with(".old-restore-")).collect();
        assert_eq!(aside.len(), 1);
        assert_eq!(fs::read(offline.join(&aside[0]).join("3/article.html")).unwrap(), b"current");
        assert!(offline.join(".partial-9-x").exists(), "a save in progress is left alone");
        // A closed feed cache is replaced with its journal files gone.
        fs::write(library.join("feeds.db"), b"old").unwrap();
        fs::write(library.join("feeds.db-wal"), b"old wal").unwrap();
        fs::write(library.join("unpacked/feeds.db"), b"restored").unwrap();
        put_back_feeds_file(&library, &library.join("unpacked/feeds.db")).unwrap();
        assert_eq!(fs::read(library.join("feeds.db")).unwrap(), b"restored");
        assert!(!library.join("feeds.db-wal").exists());
        let _ = fs::remove_dir_all(library);
    }

    /// The cycle without the bucket: pack, seal, open, unpack and restore into a fresh library,
    /// with the offline copies put back. The bucket's part runs against MinIO in
    /// `tests/archive_minio.rs`.
    #[test]
    fn an_archive_sealed_here_restores_into_a_fresh_library() {
        let library = |name: &str, bookmarks: usize| {
            let folder = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../.test-data").join(format!("bucket-cycle-{name}-{}", uuid::Uuid::new_v4()));
            fs::create_dir_all(&folder).unwrap();
            let paths = crate::library::Paths::new(folder.join(crate::db::DB_FILE));
            let conn = crate::library::open(&paths).unwrap().conn;
            for n in 0..bookmarks {
                conn.execute(
                    "INSERT INTO bookmarks (uid, url, title, domain, created_at, updated_at) VALUES (?1, ?2, 'A page', 'example.com', '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z')",
                    [format!("uid-{n}"), format!("https://example.com/{n}")],
                )
                .unwrap();
            }
            paths
        };
        let home = library("home", 2);
        let folder = home.folder();
        fs::create_dir_all(folder.join("offline/1")).unwrap();
        fs::write(folder.join("offline/1/article.html"), b"<p>offline</p>").unwrap();
        fs::write(folder.join(bucket::KEYS_FILE), br#"{"b":"secret"}"#).unwrap();
        let staging = staging(&folder);
        let zip = staging.join("pack.zip");
        pack::pack(&home, &Computer { id: "me".into(), name: "Desk".into() }, &zip).unwrap();
        let (public, private) = seal::generate();
        let sealed = staging.join("b").join(archive_name("Desk", Utc::now(), true));
        fs::create_dir_all(sealed.parent().unwrap()).unwrap();
        prepare(&zip, Some(&public), &sealed).unwrap();
        assert_eq!(seal::key_id(&sealed).unwrap(), public.id);
        let plain = staging.join("b").join(archive_name("Desk", Utc::now(), false));
        prepare(&zip, None, &plain).unwrap();
        assert_eq!(fs::read(&plain).unwrap(), fs::read(&zip).unwrap());

        let opened = staging.join("restore/archive.zip");
        fs::create_dir_all(opened.parent().unwrap()).unwrap();
        seal::open(&private, &sealed, &opened).unwrap();
        let unpacked = staging.join("restore/unpacked");
        let manifest = pack::unpack(&opened, &unpacked).unwrap();
        assert!(!manifest.files.iter().any(|f| f.path == bucket::KEYS_FILE));

        let fresh = library("fresh", 0);
        let restored = crate::library::restore_closed(&fresh, &unpacked.join(crate::db::DB_FILE)).map_err(|_| "restore failed").unwrap();
        assert_eq!(restored.bookmarks, 2);
        put_back_offline(&fresh.folder(), &unpacked.join(crate::offline::FOLDER)).unwrap();
        assert_eq!(fs::read(fresh.folder().join("offline/1/article.html")).unwrap(), b"<p>offline</p>");
        for dir in [folder, fresh.folder()] {
            let _ = fs::remove_dir_all(dir);
        }
    }
}
