//! Koona Pin Commercial License (LICENSE-COMMERCIAL.md, see NOTICE.md in `commercial`).
//!
//! An S3-compatible bucket as a backup destination (NP-155): its settings in `backup-folder.json`
//! beside the folders, its secret apart in `backup-bucket-keys.json` through `crate::secrets` (the
//! Keychain on an iPhone), the key archives are sealed to, and the commands that add one, test one,
//! list its archives and restore one.
//!
//! The secret never reaches `backup-folder.json`, an archive, a log, an error's text or
//! [`BackupFolder`]. Adding and testing a bucket need a plan; listing and restoring do not, so a
//! fresh install restores with the settings typed in and nothing saved ([`BucketRef::Given`]).

use super::archives::{self, Failure};
use super::{BackupFolder, BackupFolderState, Destination, Stored, REMEMBERED};
use crate::commands::BackupRestoreOutcome;
use crate::commercial::archive::seal::{PublicKey, SealError};
use crate::commercial::s3::{self, S3Error};
use crate::error::{CommandError, ErrorCode, ErrorDetail};
use crate::library_state::Library;
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::io;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;
use tauri::{AppHandle, Manager, State};
use ts_rs::TS;
use url::Url;

/// The secrets of all buckets, by destination id: `{ "<id>": "<secret>" }`. One of
/// `crate::secrets::NAMES`, so it never goes into an archive and lives in the Keychain on an
/// iPhone.
pub const KEYS_FILE: &str = "backup-bucket-keys.json";
/// The region when none is typed: what MinIO and most S3-compatible services accept.
const DEFAULT_REGION: &str = "us-east-1";

/// A bucket as the person typed it. The secret is not here.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct BucketSettings {
    /// `https://s3.eu-central-1.amazonaws.com`, `https://<account>.r2.cloudflarestorage.com`.
    pub endpoint: String,
    pub region: String,
    pub bucket: String,
    /// `koona-pin/` by default; always ends in `/` once saved, or is empty.
    pub prefix: String,
    pub path_style: bool,
    /// The access key id; not a secret.
    pub key_id: String,
    /// Plain `http://` to this computer or the local network, after the warning.
    pub plain_http_ok: bool,
}

impl BucketSettings {
    /// Spaces trimmed, no slash at the end of the endpoint, and the prefix as a folder.
    pub fn normalized(mut self) -> Self {
        self.endpoint = self.endpoint.trim().trim_end_matches('/').to_string();
        self.region = self.region.trim().to_string();
        self.bucket = self.bucket.trim().to_string();
        self.key_id = self.key_id.trim().to_string();
        let prefix = self.prefix.trim().trim_start_matches('/');
        self.prefix = if prefix.is_empty() || prefix.ends_with('/') { prefix.to_string() } else { format!("{prefix}/") };
        self
    }

    /// The bucket for the S3 client.
    pub fn to_s3(&self) -> Result<s3::Bucket, S3Error> {
        let endpoint = Url::parse(self.endpoint.trim()).map_err(|_| S3Error::BadEndpoint)?;
        if self.bucket.trim().is_empty() || endpoint.host_str().is_none() {
            return Err(S3Error::BadEndpoint);
        }
        let region = self.region.trim();
        Ok(s3::Bucket {
            endpoint,
            region: if region.is_empty() { DEFAULT_REGION.to_string() } else { region.to_string() },
            name: self.bucket.trim().to_string(),
            prefix: self.prefix.clone(),
            path_style: self.path_style,
            key_id: self.key_id.trim().to_string(),
        })
    }

    /// The endpoint's host, with its port when it has one.
    fn host(&self) -> String {
        match Url::parse(&self.endpoint) {
            Ok(url) => match (url.host_str(), url.port()) {
                (Some(host), Some(port)) => format!("{host}:{port}"),
                (Some(host), None) => host.to_string(),
                _ => self.endpoint.clone(),
            },
            Err(_) => self.endpoint.clone(),
        }
    }

    /// The row's text: `<bucket>/<prefix> · <endpoint host>`.
    pub fn shown(&self) -> String {
        format!("{}/{} · {}", self.bucket, self.prefix, self.host())
    }

    /// The same bucket and prefix whatever the spelling of the endpoint: for a bucket added twice,
    /// and one added again after it was removed.
    fn place(&self) -> String {
        let endpoint = Url::parse(&self.endpoint)
            .map(|url| format!("{}://{}{}", url.scheme(), url.host_str().unwrap_or_default(), url.port().map(|p| format!(":{p}")).unwrap_or_default()))
            .unwrap_or_else(|_| self.endpoint.to_ascii_lowercase());
        format!("{endpoint}|{}|{}", self.bucket, self.prefix)
    }
}

/// Which bucket a command works on: one in the list, or one typed in with its secret (a restore
/// on a fresh install, where nothing is saved).
#[derive(Deserialize, TS)]
#[serde(untagged)]
#[ts(export)]
pub enum BucketRef {
    Saved { saved: String },
    Given { given: BucketSettings, secret: String },
}

impl std::fmt::Debug for BucketRef {
    // The secret stays out.
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            BucketRef::Saved { saved } => f.debug_struct("Saved").field("saved", saved).finish(),
            BucketRef::Given { given, .. } => f.debug_struct("Given").field("given", given).finish_non_exhaustive(),
        }
    }
}

/// One archive in a bucket, of any computer under the prefix.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[ts(export)]
pub struct ArchiveEntry {
    /// Relative to the prefix: `<computer id>/koonapin-<computer>-<UTC>.kpa`.
    pub key: String,
    /// The computer's name, from the archive's name.
    pub computer: String,
    /// The computer's id, the key's first part: it tells apart two computers of one name.
    pub computer_id: String,
    #[ts(type = "string")]
    pub created_at: DateTime<Utc>,
    #[ts(type = "number")]
    pub size: u64,
    pub sealed: bool,
}

/// What «Test connection» found.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[ts(export)]
pub struct BucketTest {
    /// `keys/` already holds a key, set up by another computer: adding asks for its passphrase.
    pub key_exists: bool,
}

/// Why a bucket's last archive did not get there, as its row says it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BucketProblem {
    WrongKeys,
    NoBucket,
    Offline,
    Refused,
}

/// The `kind` of a bucket's entry in `backup-folder.json`; a folder's has none.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum BucketKind {
    #[serde(rename = "bucket")]
    Bucket,
}

/// A bucket in `backup-folder.json`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct BucketEntry {
    pub id: String,
    pub kind: BucketKind,
    pub bucket: BucketSettings,
    /// This library's id, the folder of its archives in the bucket.
    pub computer: String,
    /// The key archives are sealed to; none when they are not encrypted.
    #[serde(default)]
    pub public_key: Option<PublicKey>,
    /// The last archive's time and size.
    #[serde(default)]
    pub last_copy: Option<DateTime<Utc>>,
    #[serde(default)]
    pub size: Option<u64>,
    /// The last archive failed; `problem` says why when the bucket did.
    #[serde(default)]
    pub failed: bool,
    #[serde(default)]
    pub problem: Option<BucketProblem>,
    /// The object keys this computer wrote there, relative to the prefix: only these are pruned.
    #[serde(default)]
    pub written: Vec<String>,    /// What the last archive sent here held (`Manifest::fingerprint`): a run with the same
    /// sends nothing.
    #[serde(default)]
    pub fingerprint: Option<String>,
    /// When a run last found nothing new to send (the library unchanged, its last archive still
    /// in the bucket), so the row can say it is up to date.
    #[serde(default)]
    pub checked: Option<DateTime<Utc>>,
}

/// A bucket taken out of the list, with the archives this computer put there.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RemovedBucket {
    place: String,
    written: Vec<String>,
}

pub(super) fn remember_removed(stored: &mut Stored, gone: BucketEntry) {
    let place = gone.bucket.place();
    stored.removed_buckets.retain(|r| r.place != place);
    stored.removed_buckets.insert(0, RemovedBucket { place, written: gone.written });
    stored.removed_buckets.truncate(REMEMBERED);
}

/// Adds a bucket under `id`. The computer id is made with the first bucket; the archives this
/// computer put in the same bucket before it was removed come back as its own.
#[cfg(any(desktop, test))]
fn push_bucket(stored: &mut Stored, id: String, settings: BucketSettings, public_key: Option<PublicKey>) {
    let computer = stored.computer.get_or_insert_with(super::new_id).clone();
    let place = settings.place();
    let mut written = Vec::new();
    stored.removed_buckets.retain(|r| {
        if r.place != place {
            return true;
        }
        written.extend(r.written.iter().cloned());
        false
    });
    let entry = BucketEntry {
        id,
        kind: BucketKind::Bucket,
        bucket: settings,
        computer,
        public_key,
        last_copy: None,
        size: None,
        failed: false,
        problem: None,
        written,
        fingerprint: None,
        checked: None,
    };
    stored.destinations.push(Destination::Bucket(entry));
}

// ── Plan ─────────────────────────────────────────────────────────────────────

/// What may be done with a bucket.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Work {
    Test,
    Add,
    Archive,
    List,
    Restore,
}

/// Everything but reading archives back needs an active plan: a restore stays possible for good.
pub fn needs_plan(work: Work) -> bool {
    matches!(work, Work::Test | Work::Add | Work::Archive)
}

/// The refusal of `work` without a plan.
pub fn plan_refusal(work: Work, has_plan: bool) -> Option<CommandError> {
    (needs_plan(work) && !has_plan)
        .then(|| CommandError::detailed(ErrorCode::InvalidRequest, ErrorDetail::BackupsForSupporters, "Archives to buckets are for Supporters"))
}

#[cfg(desktop)]
fn require_plan(app: &AppHandle, work: Work) -> Result<(), CommandError> {
    match plan_refusal(work, crate::billing::backups_allowed(app)) {
        Some(refusal) => Err(refusal),
        None => Ok(()),
    }
}

// ── Errors ───────────────────────────────────────────────────────────────────

/// The row's problem for a failure of the bucket itself; none for one of this computer.
pub fn problem_of(error: &S3Error) -> Option<BucketProblem> {
    match error {
        S3Error::WrongKeys => Some(BucketProblem::WrongKeys),
        S3Error::NoBucket => Some(BucketProblem::NoBucket),
        S3Error::Offline => Some(BucketProblem::Offline),
        S3Error::Refused(_) | S3Error::BadResponse | S3Error::PlainHttp | S3Error::BadEndpoint => Some(BucketProblem::Refused),
        S3Error::Local(_) => None,
    }
}

/// A failed call to the bucket for the interface. The text names the kind only.
pub fn s3_error(error: &S3Error) -> CommandError {
    let (code, detail) = match error {
        S3Error::WrongKeys => (ErrorCode::Network, ErrorDetail::BucketWrongKeys),
        S3Error::NoBucket => (ErrorCode::Network, ErrorDetail::BucketMissing),
        S3Error::Offline => (ErrorCode::Network, ErrorDetail::BucketOffline),
        S3Error::Refused(_) | S3Error::BadResponse => (ErrorCode::Network, ErrorDetail::BucketRefused),
        S3Error::PlainHttp => (ErrorCode::InvalidRequest, ErrorDetail::BucketPlainHttp),
        S3Error::BadEndpoint => (ErrorCode::InvalidRequest, ErrorDetail::BucketBadEndpoint),
        S3Error::Local(_) => return CommandError::internal(error),
    };
    CommandError::detailed(code, detail, error.to_string())
}

/// A failure to open an archive or its key for the interface.
pub fn seal_error(error: &SealError) -> CommandError {
    let detail = match error {
        SealError::WrongPassphrase => ErrorDetail::WrongPassphrase,
        SealError::WrongKey { .. } => ErrorDetail::ArchiveOtherKey,
        SealError::KeyIdMismatch
        | SealError::BadKeyFile(_)
        | SealError::NotAnArchive
        | SealError::UnsupportedVersion(_)
        | SealError::Damaged
        | SealError::TooLarge => ErrorDetail::ArchiveDamaged,
        SealError::Io(_) => return CommandError::internal(error),
    };
    CommandError::detailed(ErrorCode::InvalidRequest, detail, error.to_string())
}

// ── Network ──────────────────────────────────────────────────────────────────

/// The client archives travel through. A connect timeout only: the S3 client gives each request
/// its own total timeout (a minute for small ones, half an hour a part, a day a download), and a
/// read timeout here would run from the start of a request and cut a long part.
pub fn http() -> Result<reqwest::Client, CommandError> {
    reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(10))
        // Built with reqwest's `gzip` for feeds; an archive's bytes and length stay as they are.
        .gzip(false)
        .user_agent(format!("KoonaPin/{}", env!("CARGO_PKG_VERSION")))
        .build()
        .map_err(CommandError::internal)
}

/// The S3 client of a bucket.
pub fn connect(settings: &BucketSettings, secret: &str, http: reqwest::Client) -> Result<s3::Client, S3Error> {
    Ok(s3::Client::new(settings.to_s3()?, secret, http)?.plain_http_warned(settings.plain_http_ok))
}

// ── Secrets ──────────────────────────────────────────────────────────────────

fn keys_path(state: &BackupFolderState) -> PathBuf {
    state.folder().join(KEYS_FILE)
}

/// The secrets of all buckets. A file that does not read is an error: it is never written over.
pub(super) fn secrets(state: &BackupFolderState) -> io::Result<BTreeMap<String, String>> {
    match crate::secrets::read(&keys_path(state))? {
        None => Ok(BTreeMap::new()),
        // serde's error would name a line and column only; still, it is not passed on.
        Some(text) => serde_json::from_str(&text).map_err(|_| io::Error::other("the bucket secrets file does not read")),
    }
}

fn change_secrets(state: &BackupFolderState, change: impl FnOnce(&mut BTreeMap<String, String>)) -> io::Result<()> {
    let _keys = state.keys.lock().map_err(|_| io::Error::other("the secrets lock is poisoned"))?;
    let mut all = secrets(state)?;
    change(&mut all);
    let path = keys_path(state);
    if all.is_empty() {
        return crate::secrets::delete(&path);
    }
    let text = serde_json::to_string(&all).map_err(io::Error::other)?;
    crate::secrets::write(&path, &text)
}

/// The settings and secret of the bucket a command names.
fn resolve(state: &BackupFolderState, bucket: BucketRef) -> Result<(BucketSettings, String), CommandError> {
    match bucket {
        BucketRef::Given { given, secret } => Ok((given.normalized(), secret)),
        BucketRef::Saved { saved } => {
            let settings = state
                .get()
                .destinations
                .iter()
                .filter_map(Destination::bucket)
                .find(|b| b.id == saved)
                .map(|b| b.bucket.clone())
                .ok_or_else(|| CommandError::new(ErrorCode::NotFound, "No such bucket"))?;
            let secret = secrets(state)
                .map_err(CommandError::internal)?
                .remove(&saved)
                .ok_or_else(|| CommandError::new(ErrorCode::NotFound, "The bucket's secret is gone"))?;
            Ok((settings, secret))
        }
    }
}

/// After a bucket left the list: its secret is deleted, and an upload it left half done is
/// aborted on the server, in the background, unless an archive run is using it right now.
pub(super) fn forget(state: &BackupFolderState, gone: BucketEntry) {
    let secret = secrets(state).ok().and_then(|mut all| all.remove(&gone.id));
    if let Err(error) = change_secrets(state, |all| {
        all.remove(&gone.id);
    }) {
        eprintln!("The removed bucket's secret could not be deleted: {error}");
    }
    let dir = archives::staging(&state.folder()).join(&gone.id);
    let busy = state.archiving.lock().map(|busy| busy.contains(&gone.id)).unwrap_or(true);
    if busy || !dir.exists() {
        return;
    }
    std::thread::spawn(move || {
        if let Some(client) = secret.and_then(|secret| http().ok().and_then(|http| connect(&gone.bucket, &secret, http).ok())) {
            tauri::async_runtime::block_on(archives::abandon(&client, &dir));
        }
        let _ = std::fs::remove_dir_all(&dir);
    });
}

// ── Commands ─────────────────────────────────────────────────────────────────

/// «Test connection»: puts and deletes a small object under the prefix, and says whether a key
/// is there already. Needs a plan.
#[cfg(desktop)]
#[tauri::command]
pub async fn test_backup_bucket(app: AppHandle, settings: BucketSettings, secret: String) -> Result<BucketTest, CommandError> {
    require_plan(&app, Work::Test)?;
    let client = connect(&settings.normalized(), &secret, http()?).map_err(|e| s3_error(&e))?;
    client.test().await.map_err(|e| s3_error(&e))?;
    let keys = archives::key_files(&client).await.map_err(|e| s3_error(&e))?;
    Ok(BucketTest { key_exists: !keys.is_empty() })
}

/// «Add bucket»: tests the connection again, sets up or opens the key when archives are
/// encrypted, saves the bucket and its secret, and makes a first archive in the background, which
/// the answer does not wait for. Needs a plan.
#[cfg(desktop)]
#[tauri::command]
pub async fn add_backup_bucket(
    app: AppHandle,
    settings: BucketSettings,
    secret: String,
    passphrase: Option<String>,
) -> Result<Vec<BackupFolder>, CommandError> {
    require_plan(&app, Work::Add)?;
    let settings = settings.normalized();
    // Before the network and the passphrase: a bucket already in the list is refused at once
    // (and again under the `adding` lock, in `add_checked`).
    if listed(&app.state::<BackupFolderState>(), &settings) {
        return Err(taken());
    }
    let client = connect(&settings, &secret, http()?).map_err(|e| s3_error(&e))?;
    client.test().await.map_err(|e| s3_error(&e))?;
    let public_key = match passphrase {
        None => None,
        Some(passphrase) if passphrase.is_empty() => return Err(CommandError::invalid("The passphrase is empty")),
        Some(passphrase) => {
            let state = app.state::<BackupFolderState>();
            let scratch = archives::staging(&state.folder()).join(format!("key-{}", super::new_id()));
            let key = archives::key_for(&client, passphrase, &scratch).await;
            let _ = std::fs::remove_dir_all(&scratch);
            Some(key.map_err(|f| f.to_error())?)
        }
    };
    let worker = app.clone();
    let id = tauri::async_runtime::spawn_blocking(move || add_checked(&worker, settings, secret, public_key))
        .await
        .map_err(CommandError::internal)??;
    // The first archive goes on without holding the dialog; its row says how it went.
    let worker = app.clone();
    std::thread::spawn(move || {
        let state = worker.state::<BackupFolderState>();
        let entry = state.get().destinations.into_iter().find_map(|d| match d {
            Destination::Bucket(b) if b.id == id => Some(b),
            _ => None,
        });
        if let Some(entry) = entry {
            archives::run(&worker, vec![entry]);
        }
    });
    Ok(super::shown(&app.state::<BackupFolderState>().get()))
}

/// Whether the list already has a bucket at the same place (endpoint, bucket and prefix).
#[cfg(desktop)]
fn listed(state: &BackupFolderState, settings: &BucketSettings) -> bool {
    let place = settings.place();
    state.get().destinations.iter().filter_map(Destination::bucket).any(|b| b.bucket.place() == place)
}

#[cfg(desktop)]
fn taken() -> CommandError {
    CommandError::detailed(ErrorCode::InvalidRequest, ErrorDetail::BackupFolderTaken, "The bucket is in the list already")
}

/// The bucket in the list, one add at a time; returns its id. The secret is kept first, and
/// taken back when the list cannot be written.
#[cfg(desktop)]
fn add_checked(app: &AppHandle, settings: BucketSettings, secret: String, public_key: Option<PublicKey>) -> Result<String, CommandError> {
    let state = app.state::<BackupFolderState>();
    let _adding = state.adding.lock().map_err(CommandError::internal)?;
    if listed(&state, &settings) {
        return Err(taken());
    }
    // The secret is in place before the list names the bucket, so no archive run misses it.
    let id = super::new_id();
    change_secrets(&state, |all| {
        all.insert(id.clone(), secret);
    })
    .map_err(CommandError::internal)?;
    let added = id.clone();
    if let Err(error) = state.update(app, move |s| push_bucket(s, added, settings, public_key)) {
        let _ = change_secrets(&state, |all| {
            all.remove(&id);
        });
        return Err(error);
    }
    Ok(id)
}

/// «Restore from archive…»: every archive under the prefix, of every computer, newest first. No
/// plan needed.
#[tauri::command]
pub async fn list_archives(app: AppHandle, bucket: BucketRef) -> Result<Vec<ArchiveEntry>, CommandError> {
    let (settings, secret) = resolve(&app.state::<BackupFolderState>(), bucket)?;
    let client = connect(&settings, &secret, http()?).map_err(|e| s3_error(&e))?;
    archives::list(&client).await.map_err(|e| s3_error(&e))
}

/// Restores an archive: downloaded into the staging folder, opened with the passphrase when it
/// is sealed, unpacked and checked, then the library goes back through the same code as
/// «Restore» from a backup, and the offline copies and the feed cache with it. No plan needed.
#[tauri::command]
pub async fn restore_archive(
    app: AppHandle,
    library: State<'_, Arc<Library>>,
    bucket: BucketRef,
    key: String,
    passphrase: Option<String>,
) -> Result<BackupRestoreOutcome, CommandError> {
    let (settings, secret) = resolve(&app.state::<BackupFolderState>(), bucket)?;
    let client = connect(&settings, &secret, http()?).map_err(|e| s3_error(&e))?;
    let library = library.inner().clone();
    let folder = library.paths.folder();
    let dir = archives::staging(&folder).join(format!("restore-{}", super::new_id()));
    let unpacked = match archives::fetch(&client, &key, passphrase, &dir).await {
        Ok(unpacked) => unpacked,
        Err(failure) => {
            let _ = std::fs::remove_dir_all(&dir);
            return Err(failure.to_error());
        }
    };
    let database = unpacked.join(crate::db::DB_FILE);
    if !database.is_file() {
        let _ = std::fs::remove_dir_all(&dir);
        return Err(Failure::Archive(crate::commercial::archive::pack::ArchiveError::Mismatch("no library in the archive".into())).to_error());
    }
    let restored = unpacked.clone();
    let (after_folder, handle) = (folder.clone(), app.clone());
    let feeds_back = Arc::new(std::sync::atomic::AtomicBool::new(true));
    let feeds_back_closed = feeds_back.clone();
    // The offline copies under the library's lock; the feed cache too when the library is closed
    // (before it opens again), else after the restore, outside that lock.
    let after: crate::commands::AfterRestore = Box::new(move |app: &AppHandle| {
        let offline = archives::put_back_offline_retrying(&after_folder, &restored);
        if app.try_state::<Arc<crate::db::DbState>>().is_none() {
            feeds_back_closed.store(archives::put_back_feeds(app, &after_folder, &restored), std::sync::atomic::Ordering::Relaxed);
        }
        offline
    });
    let open = app.try_state::<Arc<crate::db::DbState>>().is_some();
    let mut outcome = crate::commands::restore_from(app, library, database, Some(after)).await;
    if open && matches!(outcome, Ok(crate::commands::BackupRestoreOutcome::Restored { .. })) {
        let (folder, unpacked, worker) = (folder.clone(), unpacked.clone(), handle.clone());
        let back = tauri::async_runtime::spawn_blocking(move || archives::put_back_feeds(&worker, &folder, &unpacked)).await.unwrap_or(false);
        feeds_back.store(back, std::sync::atomic::Ordering::Relaxed);
        // The Feeds column reloads on this, not on `library-invalidated`, which came before the
        // cache did.
        if let Some(state) = handle.try_state::<Arc<crate::db::DbState>>() {
            if let Ok(list) = crate::feeds::all_feeds(&handle, &state).await {
                crate::feeds::emit_changed(&handle, list);
            }
        }
    }
    if let Ok(crate::commands::BackupRestoreOutcome::Restored { feeds_left_out, .. }) = &mut outcome {
        *feeds_left_out = (!feeds_back.load(std::sync::atomic::Ordering::Relaxed)).then_some(true);
    }
    let _ = std::fs::remove_dir_all(&dir);
    outcome
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;

    pub(crate) fn settings() -> BucketSettings {
        BucketSettings {
            endpoint: "https://s3.eu-central-1.amazonaws.com/".into(),
            region: "eu-central-1".into(),
            bucket: "anna-backups".into(),
            prefix: "koona-pin".into(),
            path_style: false,
            key_id: "AKIAEXAMPLE".into(),
            plain_http_ok: false,
        }
        .normalized()
    }

    #[test]
    fn settings_are_tidied_and_shown_as_bucket_prefix_and_host() {
        let s = settings();
        assert_eq!(s.endpoint, "https://s3.eu-central-1.amazonaws.com");
        assert_eq!(s.prefix, "koona-pin/");
        assert_eq!(s.shown(), "anna-backups/koona-pin/ · s3.eu-central-1.amazonaws.com");
        let local = BucketSettings { endpoint: "http://192.168.1.10:9000".into(), prefix: "/".into(), ..s.clone() }.normalized();
        assert_eq!(local.prefix, "");
        assert_eq!(local.shown(), "anna-backups/ · 192.168.1.10:9000");
        let bucket = s.to_s3().unwrap();
        assert_eq!((bucket.name.as_str(), bucket.prefix.as_str(), bucket.region.as_str()), ("anna-backups", "koona-pin/", "eu-central-1"));
        let no_region = BucketSettings { region: " ".into(), ..s.clone() };
        assert_eq!(no_region.to_s3().unwrap().region, DEFAULT_REGION);
        for bad in ["", "not a url", "mailto:anna@example.com"] {
            assert_eq!(BucketSettings { endpoint: bad.into(), ..s.clone() }.to_s3(), Err(S3Error::BadEndpoint), "{bad:?}");
        }
        // The same bucket under another spelling of the endpoint is the same place.
        let shouted = BucketSettings { endpoint: "HTTPS://S3.EU-CENTRAL-1.AMAZONAWS.COM/".into(), ..s.clone() }.normalized();
        assert_eq!(shouted.place(), s.place());
        assert_ne!(BucketSettings { prefix: "other/".into(), ..s.clone() }.place(), s.place());
    }

    #[test]
    fn a_given_bucket_needs_nothing_saved() {
        let json = serde_json::json!({ "given": settings(), "secret": "s3cr3t-value" });
        let given: BucketRef = serde_json::from_value(json).unwrap();
        assert!(!format!("{given:?}").contains("s3cr3t-value"), "the secret never prints");
        let saved: BucketRef = serde_json::from_value(serde_json::json!({ "saved": "abc" })).unwrap();
        assert!(matches!(saved, BucketRef::Saved { saved } if saved == "abc"));
        // Resolved against an empty list: the typed settings and secret, as they were given.
        let folder = std::env::temp_dir().join(format!("koonapin-bucket-given-{}", super::super::new_id()));
        let state = BackupFolderState::for_test(folder.join(super::super::FILE), Stored::default());
        let (resolved, secret) = resolve(&state, given).unwrap();
        assert_eq!((resolved, secret.as_str()), (settings(), "s3cr3t-value"));
        assert_eq!(resolve(&state, BucketRef::Saved { saved: "abc".into() }).unwrap_err().code, ErrorCode::NotFound);
        let _ = std::fs::remove_dir_all(folder);
    }

    #[test]
    fn errors_map_to_their_details_and_the_row_problem() {
        let cases = [
            (S3Error::WrongKeys, Some(ErrorDetail::BucketWrongKeys), Some(BucketProblem::WrongKeys)),
            (S3Error::NoBucket, Some(ErrorDetail::BucketMissing), Some(BucketProblem::NoBucket)),
            (S3Error::Offline, Some(ErrorDetail::BucketOffline), Some(BucketProblem::Offline)),
            (S3Error::Refused(403), Some(ErrorDetail::BucketRefused), Some(BucketProblem::Refused)),
            (S3Error::BadResponse, Some(ErrorDetail::BucketRefused), Some(BucketProblem::Refused)),
            (S3Error::PlainHttp, Some(ErrorDetail::BucketPlainHttp), Some(BucketProblem::Refused)),
            (S3Error::BadEndpoint, Some(ErrorDetail::BucketBadEndpoint), Some(BucketProblem::Refused)),
            (S3Error::Local("disk full".into()), None, None),
        ];
        for (error, detail, problem) in cases {
            assert_eq!(s3_error(&error).detail, detail, "{error:?}");
            assert_eq!(problem_of(&error), problem, "{error:?}");
        }
        assert_eq!(s3_error(&S3Error::Offline).code, ErrorCode::Network);
        assert_eq!(seal_error(&SealError::WrongPassphrase).detail, Some(ErrorDetail::WrongPassphrase));
        assert_eq!(seal_error(&SealError::WrongKey { archive: "a".into(), key: "b".into() }).detail, Some(ErrorDetail::ArchiveOtherKey));
        for damaged in [SealError::Damaged, SealError::NotAnArchive, SealError::UnsupportedVersion(9), SealError::KeyIdMismatch, SealError::BadKeyFile("x")] {
            assert_eq!(seal_error(&damaged).detail, Some(ErrorDetail::ArchiveDamaged));
        }
        assert_eq!(seal_error(&SealError::Io(io::Error::other("x"))).detail, None);
        assert_eq!(Failure::NeedPassphrase.to_error().detail, Some(ErrorDetail::WrongPassphrase));
        assert_eq!(Failure::NoKey.to_error().detail, Some(ErrorDetail::ArchiveOtherKey));
        assert_eq!(Failure::S3(S3Error::NoBucket).problem(), Some(BucketProblem::NoBucket));
        assert_eq!(Failure::Local("x".into()).problem(), None);
    }

    #[test]
    fn everything_but_reading_archives_back_needs_a_plan() {
        for work in [Work::Test, Work::Add, Work::Archive] {
            assert!(needs_plan(work));
            assert_eq!(plan_refusal(work, false).unwrap().detail, Some(ErrorDetail::BackupsForSupporters));
            assert!(plan_refusal(work, true).is_none());
        }
        for work in [Work::List, Work::Restore] {
            assert!(!needs_plan(work));
            assert!(plan_refusal(work, false).is_none());
        }
    }

    #[test]
    fn a_bucket_added_again_takes_back_its_archives_and_the_computer_id_stays() {
        let mut stored = Stored::default();
        let id = "b1".to_string();
        push_bucket(&mut stored, id.clone(), settings(), None);
        let computer = stored.computer.clone().unwrap();
        let Destination::Bucket(entry) = &mut stored.destinations[0] else { panic!() };
        assert_eq!(entry.computer, computer);
        entry.written = vec![format!("{computer}/koonapin-desk-20261101T090000Z.zip")];
        super::super::drop_folder(&mut stored, &id);
        assert!(stored.destinations.is_empty());
        assert_eq!(stored.removed_buckets.len(), 1);
        push_bucket(&mut stored, "b2".into(), settings(), None);
        let Destination::Bucket(again) = &stored.destinations[0] else { panic!() };
        assert_eq!(again.written, [format!("{computer}/koonapin-desk-20261101T090000Z.zip")]);
        assert_eq!(again.computer, computer, "one id per library");
        assert!(stored.removed_buckets.is_empty());
    }
}
