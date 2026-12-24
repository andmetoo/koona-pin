//! Koona Pin Commercial License (LICENSE-COMMERCIAL.md, see NOTICE.md in this folder).
//!
//! Supporter's automatic backups to folders of one's choice (NP-066, NP-156, sheet 45): every
//! automatic copy the app makes (daily, and «Back up now») is also copied into each chosen folder,
//! say one that Dropbox or Google Drive keep in the cloud, an external disk and a NAS share. The
//! automatic copies there are pruned by the same rule as at home (7 daily, 4 weekly), per folder and
//! only those this computer put there: other files, and the copies of other computers that share
//! the folder, are never touched. A folder that is gone, offline or read-only is marked unreachable
//! and does not stop the others. Without an active plan nothing is copied; the list stays for when
//! the plan comes back.
//!
//! A destination is a folder or an S3 bucket (NP-155, `bucket.rs`): a bucket gets an archive of
//! the whole library with every copy (`archives.rs`), sealed to the owner's key when its archives
//! are encrypted.

mod access;
pub mod archives;
pub mod bucket;

use bucket::{BucketEntry, BucketProblem, RemovedBucket};

use crate::backup;
use crate::billing;
use crate::error::CommandError;
#[cfg(desktop)]
use crate::error::{ErrorCode, ErrorDetail};
#[cfg(desktop)]
use crate::library;
use crate::library_state::Library;
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, State};
#[cfg(desktop)]
use tauri_plugin_dialog::DialogExt;
#[cfg(desktop)]
use tauri_plugin_opener::OpenerExt;
use ts_rs::TS;

/// Carries the whole list, `Vec<BackupFolder>`.
pub const EVENT: &str = "backup-folder";
/// Its settings beside the library; an archive takes it along (`archive::pack`).
pub(crate) const FILE: &str = "backup-folder.json";

/// One chosen folder in `backup-folder.json`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
struct FolderEntry {
    id: String,
    folder: PathBuf,
    last_copy: Option<DateTime<Utc>>,
    /// The last copy could not be written there: the folder is gone, offline or read-only.
    #[serde(default)]
    failed: bool,
    /// The automatic copies this computer put there: only these are pruned, so a folder that
    /// several computers copy into keeps the copies of the others.
    #[serde(default)]
    written: Vec<String>,
    /// The Mac App Store build's access to the folder after a restart (`access.rs`), in base64.
    /// No other build makes one; one that finds it here leaves it as it is.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    bookmark: Option<String>,
    /// That build only: the system gives no access to the folder, picking it again does.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    no_access: bool,
    /// That build only: `failed` says the folder did not open, not that a copy failed there. It
    /// goes as soon as the folder opens again, without waiting for the next copy.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    unopened: bool,
}

impl FolderEntry {
    fn new(folder: PathBuf) -> Self {
        FolderEntry { id: new_id(), folder, last_copy: None, failed: false, written: Vec::new(), bookmark: None, no_access: false, unopened: false }
    }
}

fn new_id() -> String {
    uuid::Uuid::new_v4().simple().to_string()
}

/// One destination in `backup-folder.json`. A folder is written as it always was, so 2.28 reads
/// it; a bucket carries `"kind": "bucket"` and is left out by a version that does not know it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
enum Destination {
    Bucket(BucketEntry),
    Folder(FolderEntry),
}

impl Destination {
    fn id(&self) -> &str {
        match self {
            Destination::Folder(f) => &f.id,
            Destination::Bucket(b) => &b.id,
        }
    }

    fn folder(&self) -> Option<&FolderEntry> {
        match self {
            Destination::Folder(f) => Some(f),
            Destination::Bucket(_) => None,
        }
    }

    fn bucket(&self) -> Option<&BucketEntry> {
        match self {
            Destination::Bucket(b) => Some(b),
            Destination::Folder(_) => None,
        }
    }
}

/// `backup-folder.json` next to the library: the destinations in the order they were added.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
struct Stored {
    destinations: Vec<Destination>,
    /// Folders taken out of the list, with the copies this computer put there: one added again
    /// prunes those as its own instead of keeping them for good as another computer's.
    #[serde(default)]
    removed: Vec<Removed>,
    /// This library's id in buckets, `<prefix><computer>/`: made with the first bucket, kept for
    /// good. Never in an archive, so a library restored elsewhere makes its own.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    computer: Option<String>,
    /// Buckets taken out of the list, with the archives this computer put there.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    removed_buckets: Vec<RemovedBucket>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
struct Removed {
    folder: PathBuf,
    written: Vec<String>,
}

/// How many removed folders are remembered, the latest first.
const REMEMBERED: usize = 20;

/// The file as 2.x before several folders wrote it: one folder or none. Written beside the list
/// too, from its first folder, so an earlier version opened again still copies there.
#[derive(Debug, Default, Serialize, Deserialize)]
struct Single {
    #[serde(default)]
    folder: Option<PathBuf>,
    #[serde(default)]
    last_copy: Option<DateTime<Utc>>,
    #[serde(default)]
    failed: bool,
    #[serde(default)]
    written: Vec<String>,
}

/// The stored list, and whether the file came in the single-folder shape and wants writing again.
/// The shape is told by `destinations`: a list entry that cannot be read is left out alone, and a
/// file that cannot be read at all is not written over at start.
fn parse(text: &str) -> (Stored, bool) {
    let Ok(serde_json::Value::Object(mut map)) = serde_json::from_str::<serde_json::Value>(text) else {
        return (Stored::default(), false);
    };
    fn entries<T: serde::de::DeserializeOwned>(value: Option<serde_json::Value>) -> Vec<T> {
        let Some(serde_json::Value::Array(items)) = value else {
            return Vec::new();
        };
        items
            .into_iter()
            .filter_map(|item| serde_json::from_value(item).map_err(|error| eprintln!("A backup folder entry could not be read: {error}")).ok())
            .collect()
    }
    if map.contains_key("destinations") {
        let stored = Stored {
            destinations: entries(map.remove("destinations")),
            removed: entries(map.remove("removed")),
            computer: map.remove("computer").and_then(|c| serde_json::from_value(c).ok()),
            removed_buckets: entries(map.remove("removed_buckets")),
        };
        return (stored, false);
    }
    let Ok(single) = serde_json::from_value::<Single>(serde_json::Value::Object(map)) else {
        return (Stored::default(), false);
    };
    let destinations = single
        .folder
        .map(|folder| Destination::Folder(FolderEntry { last_copy: single.last_copy, failed: single.failed, written: single.written, ..FolderEntry::new(folder) }))
        .into_iter()
        .collect();
    (Stored { destinations, ..Stored::default() }, true)
}

/// What is written: the list, and its first folder in the single-folder shape for earlier versions,
/// never a bucket.
fn to_disk(stored: &Stored) -> serde_json::Value {
    let mut value = serde_json::json!(stored);
    if let (Some(first), serde_json::Value::Object(map)) = (stored.destinations.iter().find_map(Destination::folder), &mut value) {
        let single = Single { folder: Some(first.folder.clone()), last_copy: first.last_copy, failed: first.failed, written: first.written.clone() };
        if let serde_json::Value::Object(fields) = serde_json::json!(single) {
            map.extend(fields);
        }
    }
    value
}

/// The removed folders that are the same place as `folder`, under any spelling. It looks on
/// disk, so it runs before `update`, never under the lock of the state.
#[cfg(any(desktop, test))]
fn same_place_removed(removed: &[Removed], folder: &Path) -> Vec<PathBuf> {
    let here = place(folder);
    removed.iter().filter(|r| place(&r.folder) == here).map(|r| r.folder.clone()).collect()
}

/// Adds a folder that `refusal` let through and returns its id. `was` are its earlier entries
/// among the removed ones (`same_place_removed`): the copies this computer put there come back,
/// from all of them.
#[cfg(any(desktop, test))]
fn push_folder(stored: &mut Stored, folder: PathBuf, was: &[PathBuf]) -> String {
    let mut added = FolderEntry::new(folder);
    stored.removed.retain(|r| {
        if !was.contains(&r.folder) {
            return true;
        }
        for name in &r.written {
            if !added.written.contains(name) {
                added.written.push(name.clone());
            }
        }
        false
    });
    let id = added.id.clone();
    stored.destinations.push(Destination::Folder(added));
    id
}

/// Takes a destination out of the list and remembers what this computer put there. Nothing here
/// looks on disk: the same folder under another spelling may be remembered twice, and
/// `push_folder` takes both back.
fn drop_folder(stored: &mut Stored, id: &str) {
    let Some(index) = stored.destinations.iter().position(|d| d.id() == id) else {
        return;
    };
    match stored.destinations.remove(index) {
        Destination::Folder(gone) => {
            stored.removed.retain(|r| r.folder != gone.folder);
            stored.removed.insert(0, Removed { folder: gone.folder, written: gone.written });
            stored.removed.truncate(REMEMBERED);
        }
        Destination::Bucket(gone) => bucket::remember_removed(stored, gone),
    }
}

/// A destination's kind, as the interface tells them apart.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum DestinationKind {
    Folder,
    Bucket,
}

/// What the Supporter dialog shows for each destination, a folder or a bucket.
#[derive(Debug, Clone, PartialEq, Serialize, TS)]
#[ts(export)]
pub struct BackupFolder {
    pub id: String,
    #[ts(type = "\"folder\" | \"bucket\"")]
    pub kind: DestinationKind,
    /// A folder's path, or `<bucket>/<prefix> · <endpoint host>`.
    pub path: String,
    /// A bucket: its last archive.
    #[ts(type = "string | null")]
    pub last_copy_at: Option<DateTime<Utc>>,
    /// A bucket: its last archive's size in bytes; a folder: null.
    #[ts(type = "number | null")]
    pub size: Option<u64>,
    pub unreachable: bool,
    /// A folder the Mac App Store build has no access to, though it may be there: picking it again
    /// gives it. Absent otherwise.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub no_access: Option<bool>,
    /// A bucket that failed, why; null for a folder, and for a bucket that failed here (its archive
    /// could not be made on this computer).
    #[ts(type = "\"wrong_keys\" | \"no_bucket\" | \"offline\" | \"refused\" | null")]
    pub problem: Option<BucketProblem>,
    /// A bucket: archives are encrypted; a folder: null.
    #[ts(type = "boolean | null")]
    pub sealed: Option<bool>,
    /// A bucket: when a run last found its last archive still holding the library, so nothing new
    /// went up; null for a folder, and until the first run.
    #[ts(type = "string | null")]
    pub checked_at: Option<DateTime<Utc>>,
}

impl From<&Destination> for BackupFolder {
    fn from(d: &Destination) -> Self {
        match d {
            Destination::Folder(f) => BackupFolder {
                id: f.id.clone(),
                kind: DestinationKind::Folder,
                path: f.folder.to_string_lossy().into_owned(),
                last_copy_at: f.last_copy,
                size: None,
                unreachable: f.failed,
                no_access: f.no_access.then_some(true),
                problem: None,
                sealed: None,
                checked_at: None,
            },
            Destination::Bucket(b) => BackupFolder {
                id: b.id.clone(),
                kind: DestinationKind::Bucket,
                path: b.bucket.shown(),
                last_copy_at: b.last_copy,
                size: b.size,
                unreachable: b.failed,
                no_access: None,
                problem: b.problem,
                sealed: Some(b.public_key.is_some()),
                checked_at: b.checked,
            },
        }
    }
}

fn shown(stored: &Stored) -> Vec<BackupFolder> {
    stored.destinations.iter().map(BackupFolder::from).collect()
}

pub struct BackupFolderState {
    path: PathBuf,
    stored: Mutex<Stored>,
    /// Held while `backup-bucket-keys.json` is read and written again, so two changes cannot
    /// lose each other's secret.
    keys: Mutex<()>,
    /// The buckets an archive is being made for or sent to: a second run skips them, and the
    /// staging folder of each is used by one run at a time.
    archiving: Mutex<std::collections::HashSet<String>>,
    /// Held from the check of a picked folder to its place in the list, so two adds of one folder
    /// cannot both pass. The folders are looked at on disk under this lock only, never under the
    /// lock of `stored`, which the list, the rows and every copy wait on.
    #[cfg(desktop)]
    adding: Mutex<()>,
    /// Held while the list goes to the interface, read under it: of two changes that end together
    /// the last one told is the newest. Never held under the lock of `stored`.
    telling: Mutex<()>,
}

impl BackupFolderState {
    /// The library folder, where the settings, the secrets and the archive staging folder are.
    fn folder(&self) -> PathBuf {
        self.path.parent().map(Path::to_path_buf).unwrap_or_default()
    }

    fn get(&self) -> Stored {
        self.stored.lock().map(|s| s.clone()).unwrap_or_default()
    }

    fn write(&self, stored: &Stored) -> Result<(), CommandError> {
        if let Some(folder) = self.path.parent() {
            fs::create_dir_all(folder).map_err(CommandError::internal)?;
        }
        let temporary = self.path.with_extension("json.tmp");
        fs::write(&temporary, serde_json::to_string_pretty(&to_disk(stored)).map_err(CommandError::internal)?).map_err(CommandError::internal)?;
        fs::rename(&temporary, &self.path).map_err(CommandError::internal)
    }

    /// Changes the state and writes it, under one lock, as billing.rs does, and tells the interface.
    fn update(&self, app: &AppHandle, change: impl FnOnce(&mut Stored)) -> Result<Vec<BackupFolder>, CommandError> {
        self.update_and_tell(change, |list| {
            let _ = app.emit(EVENT, list);
        })
    }

    fn update_and_tell(&self, change: impl FnOnce(&mut Stored), tell: impl FnOnce(Vec<BackupFolder>)) -> Result<Vec<BackupFolder>, CommandError> {
        let list = {
            let mut stored = self.stored.lock().map_err(CommandError::internal)?;
            let mut next = stored.clone();
            change(&mut next);
            self.write(&next)?;
            *stored = next;
            shown(&stored)
        };
        let _telling = self.telling.lock();
        tell(shown(&self.get()));
        Ok(list)
    }
}

/// Called in `setup`. A file in the single-folder shape is read once and written back as a list.
pub fn start(app: &AppHandle) {
    let path = app.state::<Arc<Library>>().paths.folder().join(FILE);
    let (stored, old_shape) = fs::read_to_string(&path).map(|text| parse(&text)).unwrap_or_default();
    let state = BackupFolderState {
        path,
        stored: Mutex::new(stored),
        keys: Mutex::new(()),
        archiving: Mutex::new(Default::default()),
        #[cfg(desktop)]
        adding: Mutex::new(()),
        telling: Mutex::new(()),
    };
    if old_shape {
        if let Err(error) = state.write(&state.get()) {
            eprintln!("Rewriting the backup folders as a list failed: {}", error.message);
        }
    }
    app.manage(state);
    #[cfg(macstore)]
    look_soon(app);
}

/// [`look_at_folders`] on a thread of its own.
#[cfg(macstore)]
fn look_soon(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || look_at_folders(&app));
}

/// The access to each folder at start, whenever the list is asked for and before a folder is
/// added: a stale bookmark is renewed, a moved folder shows where it is, one gone or refused says
/// so before the next copy is due, and one that is back says that too.
#[cfg(macstore)]
fn look_at_folders(app: &AppHandle) {
    let state = app.state::<BackupFolderState>();
    for entry in state.get().destinations.iter().filter_map(Destination::folder) {
        let looked = access::within(&entry.folder, entry.bookmark.as_deref(), |open| open.folder.is_dir().then(|| open.clone()))
            .and_then(|open| open.ok_or(access::Denied::Gone));
        if is_news(entry, &looked) {
            let _ = state.update(app, |s| take_look(s, entry, &looked));
        }
    }
}

/// Whether a look at `entry` found anything its line does not say yet.
#[cfg(any(macstore, test))]
fn is_news(entry: &FolderEntry, looked: &Result<access::Open, access::Denied>) -> bool {
    match looked {
        Ok(open) => open.folder != entry.folder || open.renewed.is_some() || entry.no_access || entry.unopened,
        Err(denied) => !entry.failed || entry.no_access != (*denied == access::Denied::NoAccess),
    }
}

/// Keeps what a look at `entry` found, unless the folder was picked again meanwhile.
#[cfg(any(macstore, test))]
fn take_look(stored: &mut Stored, entry: &FolderEntry, looked: &Result<access::Open, access::Denied>) {
    if entry_of(stored, &entry.id, &entry.folder).is_none_or(|now| now.bookmark != entry.bookmark) {
        return;
    }
    match looked {
        Ok(open) => keep_open(stored, &entry.id, &entry.folder, open),
        Err(denied) => deny(stored, &entry.id, &entry.folder, *denied),
    }
}

/// A `.part` this old belongs to a copy cut short (the app quit, the computer slept).
const STALE_PART: Duration = Duration::from_secs(60 * 60);

/// Copies one automatic copy into `folder` under the same name, through a temporary name of its
/// own so that a sync client never uploads half a file, then prunes there the automatic copies of
/// this computer (`ours` and this one). Returns the name written.
fn copy_into(folder: &Path, copy: &Path, ours: &[String]) -> std::io::Result<String> {
    if !folder.is_dir() {
        return Err(std::io::Error::new(std::io::ErrorKind::NotFound, "the folder is not there"));
    }
    remove_stale_parts(folder);
    let name = copy.file_name().and_then(|n| n.to_str()).ok_or_else(|| std::io::Error::other("a copy without a name"))?.to_owned();
    let target = folder.join(&name);
    let temporary = folder.join(format!("{name}.{}.part", uuid::Uuid::new_v4().simple()));
    let copied = fs::copy(copy, &temporary).and_then(|_| fs::rename(&temporary, &target));
    if let Err(error) = copied {
        let _ = fs::remove_file(&temporary);
        return Err(error);
    }
    backup::prune_auto_among(folder, |other| other == name || ours.iter().any(|mine| mine == other));
    Ok(name)
}

fn remove_stale_parts(folder: &Path) {
    let Ok(entries) = fs::read_dir(folder) else {
        return;
    };
    for entry in entries.filter_map(Result::ok) {
        let stale = entry.file_name().to_str().is_some_and(backup::is_auto_part)
            && entry.metadata().and_then(|m| m.modified()).ok().and_then(|at| at.elapsed().ok()).is_some_and(|age| age > STALE_PART);
        if stale {
            let _ = fs::remove_file(entry.path());
        }
    }
}

/// The entry `id` while it is still for `folder`: one removed or re-added meanwhile is left alone.
fn entry_of<'a>(stored: &'a mut Stored, id: &str, folder: &Path) -> Option<&'a mut FolderEntry> {
    stored.destinations.iter_mut().find_map(|d| match d {
        Destination::Folder(f) if f.id == id && f.folder == folder => Some(f),
        _ => None,
    })
}

/// A folder that opened: where it is now, and its renewed bookmark. It is in reach again if only
/// opening it had failed; a copy that failed there stays said until one succeeds.
fn keep_open(stored: &mut Stored, id: &str, folder: &Path, open: &access::Open) {
    let Some(d) = entry_of(stored, id, folder) else {
        return;
    };
    d.folder.clone_from(&open.folder);
    if open.renewed.is_some() {
        d.bookmark.clone_from(&open.renewed);
    }
    d.no_access = false;
    d.failed &= !std::mem::take(&mut d.unopened);
}

/// A folder that did not open.
fn deny(stored: &mut Stored, id: &str, folder: &Path, denied: access::Denied) {
    if let Some(d) = entry_of(stored, id, folder) {
        d.unopened |= !d.failed;
        d.failed = true;
        d.no_access = denied == access::Denied::NoAccess;
    }
}

/// Records the outcome of one copy, only on the destination it was made for: one removed or
/// re-added meanwhile wins.
fn record(stored: &mut Stored, id: &str, folder: &Path, result: &std::io::Result<String>, at: DateTime<Utc>) {
    let Some(d) = entry_of(stored, id, folder) else {
        return;
    };
    d.unopened = false;
    d.failed = result.is_err();
    if let Ok(name) = result {
        d.last_copy = Some(at);
        if !d.written.contains(name) {
            d.written.push(name.clone());
        }
        d.written.retain(|mine| folder.join(mine).exists());
    }
}

/// The copy into the chosen folders, or only into `only`, each on a thread of its own: a folder
/// that fails is marked unreachable, and one that hangs (a network share gone quiet) does not hold
/// back the others or their rows. The buckets get an archive each, beside them (`archives::run`).
fn mirror_into(app: &AppHandle, copy: &Path, only: Option<&str>) {
    let Some(state) = app.try_state::<BackupFolderState>() else {
        return;
    };
    let destinations = state.get().destinations;
    if destinations.is_empty() || !billing::backups_allowed(app) {
        return;
    }
    let (mut folders, mut buckets) = (Vec::new(), Vec::new());
    for d in destinations.into_iter().filter(|d| only.is_none_or(|only| d.id() == only)) {
        match d {
            Destination::Folder(f) => folders.push(f),
            Destination::Bucket(b) => buckets.push(b),
        }
    }
    let state = &state;
    std::thread::scope(|scope| {
        if !buckets.is_empty() {
            scope.spawn(move || archives::run(app, buckets));
        }
        for FolderEntry { id, folder, written, bookmark, .. } in folders {
            scope.spawn(move || {
                // Recorded with the folder still open: `record` looks at the copies there.
                let opened = access::within(&folder, bookmark.as_deref(), |open| {
                    let result = copy_into(&open.folder, copy, &written);
                    if let Err(error) = &result {
                        eprintln!("Copying the backup to a chosen folder failed: {error}");
                    }
                    let _ = state.update(app, |s| {
                        keep_open(s, &id, &folder, open);
                        record(s, &id, &open.folder, &result, Utc::now());
                    });
                });
                if let Err(denied) = opened {
                    eprintln!("A chosen folder could not be opened for the backup: {denied:?}");
                    let _ = state.update(app, |s| deny(s, &id, &folder, denied));
                }
            });
        }
    });
}

/// After the app made an automatic copy: the same copy into every chosen folder and an archive
/// into every bucket, for a Supporter.
pub fn mirror(app: &AppHandle, copy: &Path) {
    mirror_into(app, copy, None);
}

#[cfg(any(desktop, test))]
/// The same place on disk: symbolic links resolved, and without regard to case where the file
/// system usually ignores it (Windows, macOS).
fn place(path: &Path) -> PathBuf {
    let real = dunce::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    if cfg!(any(windows, target_os = "macos")) {
        PathBuf::from(real.to_string_lossy().to_lowercase())
    } else {
        real
    }
}

/// Why a picked folder cannot be added: the app's own backups folder or one inside the library
/// folder (copies there would copy themselves), or a folder already in the list.
#[cfg(any(desktop, test))]
fn refusal(picked: &Path, chosen: &[PathBuf], library: &Path, backups: &Path) -> Option<crate::error::ErrorDetail> {
    use crate::error::ErrorDetail;
    let picked = place(picked);
    if picked.starts_with(place(library)) || picked.starts_with(place(backups)) {
        return Some(ErrorDetail::BackupFolderInLibrary);
    }
    chosen.iter().any(|c| place(c) == picked).then_some(ErrorDetail::BackupFolderTaken)
}

#[cfg(desktop)]
fn need_plan(app: &AppHandle) -> Result<(), CommandError> {
    if billing::backups_allowed(app) {
        Ok(())
    } else {
        Err(CommandError::detailed(ErrorCode::InvalidRequest, ErrorDetail::BackupsForSupporters, "Backups to folders are for Supporters"))
    }
}

/// A fresh copy now, into the folder just added only, so its row shows at once that it works.
#[cfg(desktop)]
fn copy_now(app: &AppHandle, id: &str) {
    let Some(library) = app.try_state::<Arc<Library>>().map(|l| l.inner().clone()) else {
        return;
    };
    match library::back_up_now(&library.paths, Utc::now()) {
        Ok(copy) => mirror_into(app, &copy, Some(id)),
        Err(error) => eprintln!("A backup for the chosen folder failed: {error}"),
    }
}

// ── Commands ─────────────────────────────────────────────────────────────────

#[tauri::command]
pub fn get_backup_folders(app: AppHandle, state: State<'_, BackupFolderState>) -> Vec<BackupFolder> {
    // A disk that came back since the start says so while the list is open, through the event.
    #[cfg(macstore)]
    look_soon(&app);
    #[cfg(not(macstore))]
    let _ = app;
    shown(&state.get())
}

/// «Add folder…»: the system's folder picker, then the folder in the list and a first copy there,
/// which the answer does not wait for. Cancelling the picker changes nothing.
#[cfg(desktop)]
#[tauri::command]
pub async fn add_backup_folder(app: AppHandle, title: String) -> Result<Vec<BackupFolder>, CommandError> {
    need_plan(&app)?;
    let (send, receive) = tokio::sync::oneshot::channel();
    let dialog = crate::commands::over_main_window(&app, app.dialog().file().set_title(title));
    dialog.pick_folder(move |picked| {
        let _ = send.send(picked);
    });
    let picked = receive.await.map_err(CommandError::internal)?;
    let state = app.state::<BackupFolderState>();
    let Some(folder) = picked.and_then(|p| p.into_path().ok()) else {
        return Ok(shown(&state.get()));
    };
    // The checks look on disk, where a network share gone quiet can take a while: off the
    // async runtime.
    let worker = app.clone();
    let id = tauri::async_runtime::spawn_blocking(move || add_checked(&worker, folder)).await.map_err(CommandError::internal)??;
    // The first copy goes on without holding the dialog: a big library into a slow folder takes
    // a while, and its line says how it went through the `backup-folder` event.
    let worker = app.clone();
    std::thread::spawn(move || copy_now(&worker, &id));
    Ok(shown(&app.state::<BackupFolderState>().get()))
}

/// The checks of a picked folder and its place in the list, one add at a time; returns its id.
#[cfg(desktop)]
fn add_checked(app: &AppHandle, folder: PathBuf) -> Result<String, CommandError> {
    let state = app.state::<BackupFolderState>();
    let paths = &app.state::<Arc<Library>>().paths;
    let _adding = state.adding.lock().map_err(CommandError::internal)?;
    // A folder of the list renamed since the last look is known by its new name before the picked
    // one is compared with it.
    #[cfg(macstore)]
    look_at_folders(app);
    let current = state.get();
    // Kept while the picker's own access lasts, before anything else is changed.
    #[cfg(macstore)]
    let bookmark = access::bookmark(&folder).map_err(|error| CommandError::internal(format!("No lasting access to the folder: {error}")))?;
    #[cfg(macstore)]
    if let Some(id) = to_renew(&current, &folder) {
        state.update(app, |s| renew(s, &id, folder, bookmark))?;
        return Ok(id);
    }
    let chosen: Vec<PathBuf> = current.destinations.iter().filter_map(Destination::folder).map(|f| f.folder.clone()).collect();
    if let Some(detail) = refusal(&folder, &chosen, &paths.folder(), &paths.backups) {
        let message = match detail {
            ErrorDetail::BackupFolderTaken => "The folder is in the list already",
            _ => "The folder is the library's own",
        };
        return Err(CommandError::detailed(ErrorCode::InvalidRequest, detail, message));
    }
    let was = same_place_removed(&current.removed, &folder);
    let mut id = String::new();
    state.update(app, |s| {
        id = push_folder(s, folder, &was);
        #[cfg(macstore)]
        if let Some(Destination::Folder(added)) = s.destinations.last_mut() {
            added.bookmark = Some(bookmark);
        }
    })?;
    Ok(id)
}

/// The entry of `folder` when it is in the list and out of reach: picking it again is how the
/// Mac App Store build gets its access back, so it is not refused as a folder added twice.
#[cfg(any(macstore, test))]
fn to_renew(stored: &Stored, folder: &Path) -> Option<String> {
    let here = place(folder);
    stored.destinations.iter().filter_map(Destination::folder).find(|f| (f.failed || f.bookmark.is_none()) && place(&f.folder) == here).map(|f| f.id.clone())
}

/// The access of a picked folder on its entry; its copies and their history stay.
#[cfg(any(macstore, test))]
fn renew(stored: &mut Stored, id: &str, folder: PathBuf, bookmark: String) {
    let found = stored.destinations.iter_mut().find_map(|d| match d {
        Destination::Folder(f) if f.id == id => Some(f),
        _ => None,
    });
    if let Some(d) = found {
        d.folder = folder;
        d.bookmark = Some(bookmark);
        d.failed = false;
        d.no_access = false;
        d.unopened = false;
    }
}

/// «×»: no more copies or archives there; what is there stays. A bucket's secret is deleted.
/// Allowed without a plan.
#[tauri::command]
pub fn remove_backup_folder(app: AppHandle, state: State<'_, BackupFolderState>, id: String) -> Result<Vec<BackupFolder>, CommandError> {
    let gone = state.get().destinations.into_iter().find(|d| d.id() == id);
    let list = state.update(&app, |s| drop_folder(s, &id))?;
    if let Some(Destination::Bucket(gone)) = gone {
        bucket::forget(&state, gone);
    }
    Ok(list)
}

/// The folder icon: that folder in the file manager. Allowed without a plan.
#[cfg(desktop)]
#[tauri::command]
pub fn open_backup_folder(app: AppHandle, state: State<'_, BackupFolderState>, id: String) -> Result<(), CommandError> {
    let entry = state.get().destinations.iter().filter_map(Destination::folder).find(|f| f.id == id).cloned().ok_or_else(|| CommandError::new(ErrorCode::NotFound, "No such backup folder"))?;
    let opened = access::within(&entry.folder, entry.bookmark.as_deref(), |open| app.opener().open_path(open.folder.to_string_lossy(), None::<&str>).map_err(CommandError::internal));
    match opened {
        Ok(result) => result,
        // Its row says why, through the `backup-folder` event.
        Err(denied) => state.update(&app, |s| deny(s, &id, &entry.folder, denied)).map(drop),
    }
}

#[cfg(test)]
impl BackupFolderState {
    /// A state over `path` without an app, for the tests of the bucket commands' parts.
    fn for_test(path: PathBuf, stored: Stored) -> Self {
        BackupFolderState {
            path,
            stored: Mutex::new(stored),
            keys: Mutex::new(()),
            archiving: Mutex::new(Default::default()),
            #[cfg(desktop)]
            adding: Mutex::new(()),
            telling: Mutex::new(()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    impl Stored {
        fn folder_at(&self, index: usize) -> &FolderEntry {
            self.destinations[index].folder().expect("a folder")
        }

        fn folder_at_mut(&mut self, index: usize) -> &mut FolderEntry {
            match &mut self.destinations[index] {
                Destination::Folder(f) => f,
                Destination::Bucket(_) => panic!("a folder"),
            }
        }
    }

    fn folder(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("koonapin-backup-folder-{name}-{}", uuid::Uuid::new_v4().simple()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn a_copy_lands_whole_in_the_folder_and_old_automatic_copies_go() {
        let home = folder("home");
        let cloud = folder("cloud");
        // Fifteen daily copies of this computer already in the cloud folder, and a file of the person's own.
        let ours: Vec<String> = (1..=15).map(|day| format!("koonapin.auto-202610{day:02}-090000.db")).collect();
        for name in &ours {
            fs::write(cloud.join(name), b"old").unwrap();
        }
        fs::write(cloud.join("notes.txt"), b"mine").unwrap();
        let copy = home.join("koonapin.auto-20261016-090000.db");
        fs::write(&copy, b"new").unwrap();
        assert_eq!(copy_into(&cloud, &copy, &ours).unwrap(), "koonapin.auto-20261016-090000.db");
        assert_eq!(fs::read(cloud.join("koonapin.auto-20261016-090000.db")).unwrap(), b"new");
        assert!(cloud.join("notes.txt").exists(), "other files stay");
        let kept = fs::read_dir(&cloud).unwrap().filter_map(Result::ok).filter(|e| backup::is_auto(&e.file_name().to_string_lossy())).count();
        assert!(kept < 16, "the rule of 7 daily and 4 weekly prunes there too, kept {kept}");
        assert!(!fs::read_dir(&cloud).unwrap().any(|e| e.unwrap().file_name().to_string_lossy().ends_with(".part")));
        let _ = fs::remove_dir_all(home);
        let _ = fs::remove_dir_all(cloud);
    }

    #[test]
    fn a_folder_that_is_gone_is_an_error_and_nothing_is_written() {
        let home = folder("home-gone");
        let copy = home.join("koonapin.auto-20261016-090000.db");
        fs::write(&copy, b"new").unwrap();
        let gone = home.join("not-there");
        assert!(copy_into(&gone, &copy, &[]).is_err());
        assert!(!gone.exists());
        let _ = fs::remove_dir_all(home);
    }

    #[test]
    fn a_folder_shared_by_two_computers_keeps_the_copies_of_the_other() {
        let home = folder("home-shared");
        let cloud = folder("cloud-shared");
        // The other computer's copies, one a day for two weeks, the same day as this one's too.
        let theirs: Vec<String> = (1..=16).map(|day| format!("koonapin.auto-202610{day:02}-070000.db")).collect();
        for name in &theirs {
            fs::write(cloud.join(name), b"theirs").unwrap();
        }
        let copy = home.join("koonapin.auto-20261016-090000.db");
        fs::write(&copy, b"new").unwrap();
        copy_into(&cloud, &copy, &[]).unwrap();
        for name in &theirs {
            assert!(cloud.join(name).exists(), "{name} of the other computer stays");
        }
        let _ = fs::remove_dir_all(home);
        let _ = fs::remove_dir_all(cloud);
    }

    #[test]
    fn a_copy_cut_short_long_ago_goes_and_a_fresh_one_stays() {
        let home = folder("home-part");
        let cloud = folder("cloud-part");
        let old = cloud.join("koonapin.auto-20261015-090000.db.1234.part");
        let fresh = cloud.join("koonapin.auto-20261016-085959.db.5678.part");
        fs::write(&old, b"half").unwrap();
        fs::write(&fresh, b"half").unwrap();
        let two_hours_ago = std::time::SystemTime::now() - Duration::from_secs(2 * 60 * 60);
        fs::File::options().write(true).open(&old).unwrap().set_modified(two_hours_ago).unwrap();
        let copy = home.join("koonapin.auto-20261016-090000.db");
        fs::write(&copy, b"new").unwrap();
        copy_into(&cloud, &copy, &[]).unwrap();
        assert!(!old.exists());
        assert!(fresh.exists(), "another copy may still be writing it");
        let _ = fs::remove_dir_all(home);
        let _ = fs::remove_dir_all(cloud);
    }

    #[test]
    fn the_single_folder_file_opens_as_a_list_of_one_with_its_last_copy() {
        let old = r#"{"folder":"D:/Dropbox/Koona Pin","last_copy":"2026-11-20T09:00:00Z","failed":true,"written":["koonapin.auto-20261120-090000.db"]}"#;
        let (stored, old_shape) = parse(old);
        assert!(old_shape);
        let [Destination::Folder(only)] = stored.destinations.as_slice() else { panic!("one folder, got {stored:?}") };
        assert_eq!(only.folder, PathBuf::from("D:/Dropbox/Koona Pin"));
        assert_eq!(only.last_copy.unwrap().to_rfc3339(), "2026-11-20T09:00:00+00:00");
        assert!(only.failed);
        assert_eq!(only.written, ["koonapin.auto-20261120-090000.db"]);
        // Written back as a list, it reads as the same list and asks for no more rewriting.
        let (again, old_shape) = parse(&serde_json::to_string(&stored).unwrap());
        assert!(!old_shape);
        assert_eq!(again, stored);
    }

    #[test]
    fn no_folder_in_the_old_shape_is_an_empty_list_and_a_broken_file_too() {
        let (stored, old_shape) = parse(r#"{"folder":null,"last_copy":null}"#);
        assert!(old_shape && stored.destinations.is_empty());
        assert_eq!(parse("{}").0, Stored::default());
        assert_eq!(parse("not json"), (Stored::default(), false));
    }

    #[test]
    fn one_folder_failing_marks_only_its_row_and_the_next_copy_still_lands_in_the_others() {
        let home = folder("home-three");
        let (disk, nas) = (folder("disk"), folder("nas"));
        let unplugged = home.join("unplugged");
        let mut stored = Stored { destinations: [&disk, &unplugged, &nas].map(|f| Destination::Folder(FolderEntry::new(f.to_path_buf()))).to_vec(), ..Stored::default() };
        let copy = home.join("koonapin.auto-20261130-090000.db");
        fs::write(&copy, b"new").unwrap();
        let at = Utc::now();
        for d in stored.destinations.clone().iter().filter_map(Destination::folder) {
            let result = copy_into(&d.folder, &copy, &d.written);
            record(&mut stored, &d.id, &d.folder, &result, at);
        }
        let shown = shown(&stored);
        assert_eq!(shown.iter().map(|f| f.unreachable).collect::<Vec<_>>(), [false, true, false]);
        assert_eq!(shown.iter().map(|f| f.last_copy_at.is_some()).collect::<Vec<_>>(), [true, false, true]);
        assert!(disk.join("koonapin.auto-20261130-090000.db").exists() && nas.join("koonapin.auto-20261130-090000.db").exists());
        // The disk is back: its row recovers with the next copy.
        fs::create_dir_all(&unplugged).unwrap();
        let back = stored.folder_at(1).clone();
        record(&mut stored, &back.id, &back.folder, &copy_into(&back.folder, &copy, &back.written), at);
        assert!(!shown_of(&stored, 1).unreachable);
        for dir in [home, disk, nas] {
            let _ = fs::remove_dir_all(dir);
        }
    }

    fn shown_of(stored: &Stored, index: usize) -> BackupFolder {
        BackupFolder::from(&stored.destinations[index])
    }

    #[test]
    fn a_copy_recorded_for_a_removed_folder_changes_nothing() {
        let kept = Destination::Folder(FolderEntry::new(PathBuf::from("/Volumes/Disk/Koona Pin")));
        let mut stored = Stored { destinations: vec![kept.clone()], ..Stored::default() };
        record(&mut stored, "removed-meanwhile", Path::new("/Volumes/NAS"), &Ok("koonapin.auto-20261130-090000.db".into()), Utc::now());
        assert_eq!(stored.destinations, [kept]);
    }

    #[test]
    fn the_same_folder_twice_and_folders_of_the_library_are_refused() {
        use crate::error::ErrorDetail;
        let library = folder("library");
        let backups = library.join("backups");
        fs::create_dir_all(&backups).unwrap();
        let dropbox = folder("dropbox");
        let disk = folder("disk-refusal");
        let chosen = [dropbox.clone()];
        assert_eq!(refusal(&dropbox, &chosen, &library, &backups), Some(ErrorDetail::BackupFolderTaken));
        // The same folder through a path with `..` in it.
        let roundabout = dropbox.join("..").join(dropbox.file_name().unwrap());
        assert_eq!(refusal(&roundabout, &chosen, &library, &backups), Some(ErrorDetail::BackupFolderTaken));
        if cfg!(any(windows, target_os = "macos")) {
            let shouted = PathBuf::from(dropbox.to_string_lossy().to_uppercase());
            assert_eq!(refusal(&shouted, &chosen, &library, &backups), Some(ErrorDetail::BackupFolderTaken));
        }
        assert_eq!(refusal(&backups, &chosen, &library, &backups), Some(ErrorDetail::BackupFolderInLibrary));
        assert_eq!(refusal(&library, &chosen, &library, &backups), Some(ErrorDetail::BackupFolderInLibrary));
        let inside = library.join("offline");
        fs::create_dir_all(&inside).unwrap();
        assert_eq!(refusal(&inside, &chosen, &library, &backups), Some(ErrorDetail::BackupFolderInLibrary));
        assert_eq!(refusal(&disk, &chosen, &library, &backups), None);
        // A sibling whose name starts like the library's is not inside it.
        let sibling = PathBuf::from(format!("{}-copies", library.display()));
        fs::create_dir_all(&sibling).unwrap();
        assert_eq!(refusal(&sibling, &chosen, &library, &backups), None);
        for dir in [library, dropbox, disk, sibling] {
            let _ = fs::remove_dir_all(dir);
        }
    }

    #[test]
    fn a_list_entry_that_cannot_be_read_leaves_the_others_and_the_file_is_not_rewritten() {
        let text = r#"{"destinations":[
            {"id":"a","folder":"/Volumes/Disk/Koona Pin","last_copy":"2026-11-29T09:00:00Z"},
            {"id":"b","folder":"/Volumes/NAS/Koona Pin","last_copy":"garbage"},
            {"id":"c","folder":"/Users/anna/Dropbox/Koona Pin","last_copy":null}
        ]}"#;
        let (stored, rewrite) = parse(text);
        assert!(!rewrite);
        assert_eq!(stored.destinations.iter().map(|d| d.id()).collect::<Vec<_>>(), ["a", "c"]);
        // A list with no folder in it stays a list, never the old shape.
        assert_eq!(parse(r#"{"destinations":[]}"#), (Stored::default(), false));
        // An old file that cannot be read is not written over either.
        assert_eq!(parse(r#"{"folder":"/Volumes/Disk","last_copy":"garbage"}"#), (Stored::default(), false));
    }

    #[test]
    fn the_file_keeps_its_first_folder_in_the_old_shape_for_an_earlier_version() {
        let mut first = FolderEntry::new(PathBuf::from("/Volumes/Disk/Koona Pin"));
        first.last_copy = Some(Utc::now());
        first.written = vec!["koonapin.auto-20261130-090000.db".into()];
        let stored = Stored { destinations: vec![Destination::Folder(first.clone()), Destination::Folder(FolderEntry::new(PathBuf::from("/Volumes/NAS")))], ..Stored::default() };
        let text = serde_json::to_string(&to_disk(&stored)).unwrap();
        // What 2.27 reads: its own struct, the list ignored.
        let earlier: Single = serde_json::from_str(&text).unwrap();
        assert_eq!(earlier.folder, Some(first.folder.clone()));
        assert_eq!(earlier.last_copy, first.last_copy);
        assert_eq!(earlier.written, first.written);
        // And this version reads it back as the whole list.
        assert_eq!(parse(&text), (stored, false));
        assert_eq!(to_disk(&Stored::default()), serde_json::json!({"destinations": [], "removed": []}));
    }

    #[test]
    fn a_folder_added_again_prunes_the_copies_this_computer_put_there_before() {
        let disk = folder("disk-again");
        let mut stored = Stored::default();
        let id = push_folder(&mut stored, disk.clone(), &[]);
        stored.folder_at_mut(0).written = vec!["koonapin.auto-20261101-090000.db".into()];
        drop_folder(&mut stored, &id);
        assert!(stored.destinations.is_empty());
        assert_eq!(stored.removed.len(), 1);
        // The same folder, through a path with `..` in it.
        let again = disk.join("..").join(disk.file_name().unwrap());
        let was = same_place_removed(&stored.removed, &again);
        assert_eq!(was, [disk.clone()]);
        push_folder(&mut stored, again, &was);
        assert_eq!(stored.folder_at_mut(0).written, ["koonapin.auto-20261101-090000.db"]);
        assert!(stored.removed.is_empty());
        // A folder never in the list starts with nothing of its own.
        let other = folder("disk-other");
        assert!(same_place_removed(&stored.removed, &other).is_empty());
        push_folder(&mut stored, other.clone(), &[]);
        assert!(stored.folder_at_mut(1).written.is_empty());
        for dir in [disk, other] {
            let _ = fs::remove_dir_all(dir);
        }
    }

    #[test]
    fn one_folder_remembered_under_two_spellings_gives_back_the_copies_of_both() {
        let disk = folder("disk-spellings");
        let roundabout = disk.join("..").join(disk.file_name().unwrap());
        let mut stored = Stored::default();
        for (path, name) in [(&disk, "koonapin.auto-20261101-090000.db"), (&roundabout, "koonapin.auto-20261102-090000.db")] {
            let id = push_folder(&mut stored, path.clone(), &[]);
            stored.folder_at_mut(0).written = vec![name.into()];
            drop_folder(&mut stored, &id);
        }
        assert_eq!(stored.removed.len(), 2, "removing never looks on disk");
        let was = same_place_removed(&stored.removed, &disk);
        assert_eq!(was.len(), 2);
        push_folder(&mut stored, disk.clone(), &was);
        let mut written = stored.folder_at_mut(0).written.clone();
        written.sort();
        assert_eq!(written, ["koonapin.auto-20261101-090000.db", "koonapin.auto-20261102-090000.db"]);
        assert!(stored.removed.is_empty());
        let _ = fs::remove_dir_all(disk);
    }

    /// Two copies that end together: the first one's list, slow on its way, never follows the second's.
    #[test]
    fn the_last_list_told_is_the_newest() {
        let home = folder("telling");
        let state = BackupFolderState::for_test(home.join(FILE), Stored::default());
        let told = Mutex::new(Vec::new());
        let (on_its_way, second_may_start) = std::sync::mpsc::channel();
        std::thread::scope(|scope| {
            let (state, told) = (&state, &told);
            scope.spawn(move || {
                let add = |s: &mut Stored| drop(push_folder(s, "/Volumes/Disk".into(), &[]));
                let slow = |list: Vec<BackupFolder>| {
                    on_its_way.send(()).unwrap();
                    std::thread::sleep(Duration::from_millis(200));
                    told.lock().unwrap().push(list.len());
                };
                state.update_and_tell(add, slow).unwrap();
            });
            second_may_start.recv().unwrap();
            let add = |s: &mut Stored| drop(push_folder(s, "/Volumes/NAS".into(), &[]));
            state.update_and_tell(add, |list| told.lock().unwrap().push(list.len())).unwrap();
        });
        assert_eq!(*told.lock().unwrap(), [1, 2]);
        let _ = fs::remove_dir_all(home);
    }

    #[test]
    fn removed_folders_are_remembered_up_to_a_limit_the_latest_first() {
        let mut stored = Stored::default();
        for n in 0..REMEMBERED + 5 {
            let id = push_folder(&mut stored, PathBuf::from(format!("/Volumes/Disk{n}")), &[]);
            drop_folder(&mut stored, &id);
        }
        assert_eq!(stored.removed.len(), REMEMBERED);
        assert_eq!(stored.removed[0].folder, PathBuf::from(format!("/Volumes/Disk{}", REMEMBERED + 4)));
        drop_folder(&mut stored, "no such id");
        assert_eq!(stored.removed.len(), REMEMBERED);
    }

    /// `backup-folder.json` of a build without bookmarks opens unchanged and is written unchanged.
    #[test]
    fn a_folder_without_a_bookmark_is_written_as_it_always_was() {
        let text = r#"{"destinations":[{"id":"a","folder":"/Volumes/Disk/Koona Pin","last_copy":null,"failed":false,"written":[]}],"removed":[]}"#;
        let (stored, rewrite) = parse(text);
        assert!(!rewrite);
        assert_eq!(serde_json::to_value(&stored).unwrap(), serde_json::from_str::<serde_json::Value>(text).unwrap());
        assert!(serde_json::to_value(&shown(&stored)[0]).unwrap().get("no_access").is_none());
        // One made by the Mac App Store build is kept by a build that does not use it.
        let kept = text.replace(r#""written":[]"#, r#""written":[],"bookmark":"Ym9vaw==","no_access":true"#);
        assert_eq!(serde_json::to_value(parse(&kept).0).unwrap(), serde_json::from_str::<serde_json::Value>(&kept).unwrap());
    }

    #[test]
    fn a_folder_that_moved_keeps_its_copies_and_its_renewed_bookmark() {
        let moved = folder("moved");
        let mut stored = Stored { destinations: vec![Destination::Folder(FolderEntry { bookmark: Some("old".into()), ..FolderEntry::new("/Volumes/Disk/Before".into()) })], ..Stored::default() };
        let (id, was) = (stored.folder_at(0).id.clone(), stored.folder_at(0).folder.clone());
        fs::write(moved.join("koonapin.auto-20261130-090000.db"), b"copy").unwrap();
        keep_open(&mut stored, &id, &was, &access::Open { folder: moved.clone(), renewed: Some("new".into()) });
        record(&mut stored, &id, &moved, &Ok("koonapin.auto-20261130-090000.db".into()), Utc::now());
        let entry = stored.folder_at(0);
        assert_eq!((entry.folder.clone(), entry.bookmark.as_deref()), (moved.clone(), Some("new")));
        assert_eq!(entry.written, ["koonapin.auto-20261130-090000.db"]);
        // Not stale: the bookmark stays.
        keep_open(&mut stored, &id, &moved, &access::Open { folder: moved.clone(), renewed: None });
        assert_eq!(stored.folder_at(0).bookmark.as_deref(), Some("new"));
        let _ = fs::remove_dir_all(moved);
    }

    #[test]
    fn a_folder_without_access_says_so_until_it_is_picked_again() {
        let disk = folder("no-access");
        let mut stored = Stored::default();
        let id = push_folder(&mut stored, disk.clone(), &[]);
        stored.folder_at_mut(0).written = vec!["koonapin.auto-20261101-090000.db".into()];
        stored.folder_at_mut(0).bookmark = Some("old".into());
        assert_eq!(to_renew(&stored, &disk), None, "in reach: a folder added twice is refused");
        deny(&mut stored, &id, &disk, access::Denied::Gone);
        assert_eq!((shown_of(&stored, 0).unreachable, shown_of(&stored, 0).no_access), (true, None));
        deny(&mut stored, &id, &disk, access::Denied::NoAccess);
        assert_eq!((shown_of(&stored, 0).unreachable, shown_of(&stored, 0).no_access), (true, Some(true)));
        assert_eq!(to_renew(&stored, &disk).as_deref(), Some(id.as_str()));
        renew(&mut stored, &id, disk.clone(), "new".into());
        assert_eq!((shown_of(&stored, 0).unreachable, shown_of(&stored, 0).no_access), (false, None));
        assert_eq!(stored.folder_at(0).written, ["koonapin.auto-20261101-090000.db"]);
        assert_eq!(stored.folder_at(0).bookmark.as_deref(), Some("new"));
        let _ = fs::remove_dir_all(disk);
    }

    #[test]
    fn a_folder_that_did_not_open_is_in_reach_once_it_opens_and_a_failed_copy_stays_said() {
        let disk = PathBuf::from("/Volumes/Disk/Koona Pin");
        let mut stored = Stored { destinations: vec![Destination::Folder(FolderEntry { bookmark: Some("b".into()), ..FolderEntry::new(disk.clone()) })], ..Stored::default() };
        let id = stored.folder_at(0).id.clone();
        let opened = Ok(access::Open { folder: disk.clone(), renewed: None });
        let look = |stored: &mut Stored, looked: &Result<access::Open, access::Denied>| {
            let entry = stored.folder_at(0).clone();
            let news = is_news(&entry, looked);
            take_look(stored, &entry, looked);
            assert!(!is_news(stored.folder_at(0), looked), "said once");
            (news, shown_of(stored, 0).unreachable, shown_of(stored, 0).no_access)
        };
        // The disk was not there at login, then it was; the same for access refused and given back.
        assert_eq!(look(&mut stored, &opened), (false, false, None));
        for (denied, no_access) in [(access::Denied::Gone, None), (access::Denied::NoAccess, Some(true))] {
            assert_eq!(look(&mut stored, &Err(denied)), (true, true, no_access));
            assert_eq!(look(&mut stored, &opened), (true, false, None));
        }
        // Gone, then refused, then open: one mark, cleared whole.
        look(&mut stored, &Err(access::Denied::Gone));
        look(&mut stored, &Err(access::Denied::NoAccess));
        assert_eq!(look(&mut stored, &opened), (true, false, None));
        // A copy that failed there (the disk is full) is not taken back by the folder opening.
        record(&mut stored, &id, &disk, &Err(std::io::Error::other("full")), Utc::now());
        assert_eq!(look(&mut stored, &opened), (false, true, None));
        look(&mut stored, &Err(access::Denied::Gone));
        assert!(look(&mut stored, &opened).1);
    }

    /// Renamed while the app runs, then picked under its new name: known, not a second line.
    #[cfg(macstore)]
    #[test]
    fn a_renamed_folder_is_refused_as_the_one_in_the_list() {
        let home = folder("renamed");
        let (before, after) = (home.join("Backups"), home.join("Koona"));
        fs::create_dir(&before).unwrap();
        let bookmark = access::bookmark(&before).unwrap();
        let mut stored = Stored { destinations: vec![Destination::Folder(FolderEntry { bookmark: Some(bookmark), ..FolderEntry::new(before.clone()) })], ..Stored::default() };
        fs::rename(&before, &after).unwrap();
        let library = home.join("library");
        let taken = |stored: &Stored| refusal(&after, &[stored.folder_at(0).folder.clone()], &library, &library.join("backups")).is_some();
        assert!(!taken(&stored), "by the old name it looks new");
        let entry = stored.folder_at(0).clone();
        take_look(&mut stored, &entry, &access::within(&entry.folder, entry.bookmark.as_deref(), Clone::clone));
        assert!(taken(&stored));
        let _ = fs::remove_dir_all(home);
    }

    #[test]
    fn a_look_that_ends_after_the_folder_was_picked_again_changes_nothing() {
        let mut stored = Stored { destinations: vec![Destination::Folder(FolderEntry { bookmark: Some("old".into()), ..FolderEntry::new("/Volumes/Disk".into()) })], ..Stored::default() };
        let before = stored.folder_at(0).clone();
        renew(&mut stored, &before.id, before.folder.clone(), "new".into());
        take_look(&mut stored, &before, &Err(access::Denied::NoAccess));
        assert!(!stored.folder_at(0).failed);
    }

    fn bucket_entry(id: &str) -> BucketEntry {
        let (public, _) = crate::commercial::archive::seal::generate();
        BucketEntry {
            id: id.into(),
            kind: bucket::BucketKind::Bucket,
            bucket: bucket::tests::settings(),
            computer: "c0ffee".into(),
            public_key: Some(public),
            last_copy: Some(Utc::now()),
            size: Some(1234),
            failed: true,
            problem: Some(BucketProblem::Offline),
            written: vec!["c0ffee/koonapin-desk-20261130T090000Z.kpa".into()],
            fingerprint: None,
            checked: None,
        }
    }

    #[test]
    fn a_bucket_is_kept_in_the_file_beside_the_folders_and_its_secret_never_is() {
        let folder_entry = FolderEntry::new(PathBuf::from("/Volumes/Disk/Koona Pin"));
        let stored = Stored {
            destinations: vec![Destination::Bucket(bucket_entry("b")), Destination::Folder(folder_entry.clone())],
            computer: Some("c0ffee".into()),
            ..Stored::default()
        };
        let text = serde_json::to_string_pretty(&to_disk(&stored)).unwrap();
        assert!(text.contains(r#""kind": "bucket""#), "{text}");
        assert!(!text.contains("secret") && !text.contains("s3cr3t"), "{text}");
        // Read back whole, the order kept.
        assert_eq!(parse(&text), (stored.clone(), false));
        // The rows: a bucket says where, its size, why it failed and that it is sealed.
        let rows = shown(&stored);
        assert_eq!(rows[0].kind, DestinationKind::Bucket);
        assert_eq!(rows[0].path, "anna-backups/koona-pin/ · s3.eu-central-1.amazonaws.com");
        assert_eq!((rows[0].size, rows[0].problem, rows[0].sealed, rows[0].unreachable), (Some(1234), Some(BucketProblem::Offline), Some(true), true));
        assert_eq!((rows[1].kind, rows[1].size, rows[1].problem, rows[1].sealed), (DestinationKind::Folder, None, None, None));
        let json = serde_json::to_value(&rows[0]).unwrap();
        assert_eq!((json["kind"].as_str(), json["problem"].as_str()), (Some("bucket"), Some("offline")));
    }

    #[test]
    fn with_a_bucket_first_the_earlier_versions_still_see_the_first_folder() {
        let mut disk = FolderEntry::new(PathBuf::from("/Volumes/Disk/Koona Pin"));
        disk.last_copy = Some(Utc::now());
        disk.written = vec!["koonapin.auto-20261130-090000.db".into()];
        let stored = Stored { destinations: vec![Destination::Bucket(bucket_entry("b")), Destination::Folder(disk.clone())], ..Stored::default() };
        let text = serde_json::to_string(&to_disk(&stored)).unwrap();
        // 2.27 reads the single folder: the first folder, never the bucket.
        let earlier: Single = serde_json::from_str(&text).unwrap();
        assert_eq!(earlier.folder, Some(disk.folder.clone()));
        assert_eq!(earlier.written, disk.written);
        // 2.28 reads the list entry by entry: the bucket is left out, the folder stays.
        #[derive(Deserialize)]
        struct Earlier {
            id: String,
            #[allow(dead_code)]
            folder: PathBuf,
        }
        let value: serde_json::Value = serde_json::from_str(&text).unwrap();
        let readable: Vec<String> = value["destinations"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|d| serde_json::from_value::<Earlier>(d.clone()).ok())
            .map(|d| d.id)
            .collect();
        assert_eq!(readable, [disk.id.clone()]);
        // Only a bucket: no single-folder fields at all.
        let only = Stored { destinations: vec![Destination::Bucket(bucket_entry("b"))], ..Stored::default() };
        let earlier: Single = serde_json::from_value(to_disk(&only)).unwrap();
        assert_eq!(earlier.folder, None);
        // The single-folder shape still opens as before, beside nothing else.
        let (old, rewrite) = parse(r#"{"folder":"/Volumes/Disk","last_copy":null}"#);
        assert!(rewrite);
        assert_eq!(old.destinations.len(), 1);
        assert!(old.computer.is_none() && old.removed_buckets.is_empty());
    }
}
