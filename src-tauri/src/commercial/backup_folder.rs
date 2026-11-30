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
const FILE: &str = "backup-folder.json";

/// One chosen folder in `backup-folder.json`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
struct Destination {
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
}

impl Destination {
    fn new(folder: PathBuf) -> Self {
        Destination { id: uuid::Uuid::new_v4().simple().to_string(), folder, last_copy: None, failed: false, written: Vec::new() }
    }
}

/// `backup-folder.json` next to the library: the folders in the order they were added.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
struct Stored {
    destinations: Vec<Destination>,
}

/// The file as 2.x before several folders wrote it: one folder or none.
#[derive(Debug, Default, Deserialize)]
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

#[derive(Deserialize)]
#[serde(untagged)]
enum OnDisk {
    List(Stored),
    Single(Single),
}

/// The stored list, and whether it came in the single-folder shape and wants writing again.
fn parse(text: &str) -> (Stored, bool) {
    match serde_json::from_str::<OnDisk>(text) {
        Ok(OnDisk::List(stored)) => (stored, false),
        Ok(OnDisk::Single(single)) => {
            let destinations = single
                .folder
                .map(|folder| Destination { last_copy: single.last_copy, failed: single.failed, written: single.written, ..Destination::new(folder) })
                .into_iter()
                .collect();
            (Stored { destinations }, true)
        }
        Err(_) => (Stored::default(), false),
    }
}

/// What the Supporter dialog shows for each folder.
#[derive(Debug, Clone, PartialEq, Serialize, TS)]
#[ts(export)]
pub struct BackupFolder {
    pub id: String,
    pub path: String,
    #[ts(type = "string | null")]
    pub last_copy_at: Option<DateTime<Utc>>,
    pub unreachable: bool,
}

impl From<&Destination> for BackupFolder {
    fn from(d: &Destination) -> Self {
        BackupFolder { id: d.id.clone(), path: d.folder.to_string_lossy().into_owned(), last_copy_at: d.last_copy, unreachable: d.failed }
    }
}

fn shown(stored: &Stored) -> Vec<BackupFolder> {
    stored.destinations.iter().map(BackupFolder::from).collect()
}

pub struct BackupFolderState {
    path: PathBuf,
    stored: Mutex<Stored>,
}

impl BackupFolderState {
    fn get(&self) -> Stored {
        self.stored.lock().map(|s| s.clone()).unwrap_or_default()
    }

    fn write(&self, stored: &Stored) -> Result<(), CommandError> {
        if let Some(folder) = self.path.parent() {
            fs::create_dir_all(folder).map_err(CommandError::internal)?;
        }
        let temporary = self.path.with_extension("json.tmp");
        fs::write(&temporary, serde_json::to_string_pretty(stored).map_err(CommandError::internal)?).map_err(CommandError::internal)?;
        fs::rename(&temporary, &self.path).map_err(CommandError::internal)
    }

    /// Changes the state and writes it, under one lock, as billing.rs does.
    fn update(&self, app: &AppHandle, change: impl FnOnce(&mut Stored)) -> Result<Vec<BackupFolder>, CommandError> {
        let list = {
            let mut stored = self.stored.lock().map_err(CommandError::internal)?;
            let mut next = stored.clone();
            change(&mut next);
            self.write(&next)?;
            *stored = next;
            shown(&stored)
        };
        let _ = app.emit(EVENT, list.clone());
        Ok(list)
    }
}

/// Called in `setup`. A file in the single-folder shape is read once and written back as a list.
pub fn start(app: &AppHandle) {
    let path = app.state::<Arc<Library>>().paths.folder().join(FILE);
    let (stored, old_shape) = fs::read_to_string(&path).map(|text| parse(&text)).unwrap_or_default();
    let state = BackupFolderState { path, stored: Mutex::new(stored) };
    if old_shape {
        if let Err(error) = state.write(&state.get()) {
            eprintln!("Rewriting the backup folders as a list failed: {}", error.message);
        }
    }
    app.manage(state);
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

/// Records the outcome of one copy, only on the destination it was made for: one removed or
/// re-added meanwhile wins.
fn record(stored: &mut Stored, id: &str, folder: &Path, result: &std::io::Result<String>, at: DateTime<Utc>) {
    let Some(d) = stored.destinations.iter_mut().find(|d| d.id == id && d.folder == folder) else {
        return;
    };
    d.failed = result.is_err();
    if let Ok(name) = result {
        d.last_copy = Some(at);
        if !d.written.contains(name) {
            d.written.push(name.clone());
        }
        d.written.retain(|mine| folder.join(mine).exists());
    }
}

/// The copy into the chosen folders, one after another, or only into `only`. A folder that fails
/// is marked unreachable and the next one is still tried.
fn mirror_into(app: &AppHandle, copy: &Path, only: Option<&str>) {
    let Some(state) = app.try_state::<BackupFolderState>() else {
        return;
    };
    let destinations = state.get().destinations;
    if destinations.is_empty() || !billing::has_plan(app) {
        return;
    }
    for Destination { id, folder, written, .. } in destinations.into_iter().filter(|d| only.is_none_or(|only| d.id == only)) {
        let result = copy_into(&folder, copy, &written);
        if let Err(error) = &result {
            eprintln!("Copying the backup to a chosen folder failed: {error}");
        }
        let _ = state.update(app, |s| record(s, &id, &folder, &result, Utc::now()));
    }
}

/// After the app made an automatic copy: the same copy into every chosen folder, for a Supporter.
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
    if billing::has_plan(app) {
        Ok(())
    } else {
        Err(CommandError::detailed(ErrorCode::InvalidRequest, ErrorDetail::NotSupporter, "Backups to a folder are for Supporters"))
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
pub fn get_backup_folders(state: State<'_, BackupFolderState>) -> Vec<BackupFolder> {
    shown(&state.get())
}

/// «Add folder…»: the system's folder picker, then a first copy there. Cancelling the picker
/// changes nothing.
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
    let paths = &app.state::<Arc<Library>>().paths;
    let chosen: Vec<PathBuf> = state.get().destinations.into_iter().map(|d| d.folder).collect();
    if let Some(detail) = refusal(&folder, &chosen, &paths.folder(), &paths.backups) {
        let message = match detail {
            ErrorDetail::BackupFolderTaken => "The folder is in the list already",
            _ => "The folder is the library's own",
        };
        return Err(CommandError::detailed(ErrorCode::InvalidRequest, detail, message));
    }
    let added = Destination::new(folder);
    let id = added.id.clone();
    state.update(&app, |s| s.destinations.push(added))?;
    let worker = app.clone();
    tauri::async_runtime::spawn_blocking(move || copy_now(&worker, &id)).await.map_err(CommandError::internal)?;
    Ok(shown(&app.state::<BackupFolderState>().get()))
}

/// «×»: no more copies there; what is there stays. Allowed without a plan.
#[tauri::command]
pub fn remove_backup_folder(app: AppHandle, state: State<'_, BackupFolderState>, id: String) -> Result<Vec<BackupFolder>, CommandError> {
    state.update(&app, |s| s.destinations.retain(|d| d.id != id))
}

/// The folder icon: that folder in the file manager. Allowed without a plan.
#[cfg(desktop)]
#[tauri::command]
pub fn open_backup_folder(app: AppHandle, state: State<'_, BackupFolderState>, id: String) -> Result<(), CommandError> {
    let folder = state.get().destinations.into_iter().find(|d| d.id == id).map(|d| d.folder).ok_or_else(|| CommandError::new(ErrorCode::NotFound, "No such backup folder"))?;
    app.opener().open_path(folder.to_string_lossy(), None::<&str>).map_err(CommandError::internal)
}

#[cfg(test)]
mod tests {
    use super::*;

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
        let [only] = stored.destinations.as_slice() else { panic!("one destination, got {stored:?}") };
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
        let mut stored = Stored { destinations: [&disk, &unplugged, &nas].map(|f| Destination::new(f.to_path_buf())).to_vec() };
        let copy = home.join("koonapin.auto-20261130-090000.db");
        fs::write(&copy, b"new").unwrap();
        let at = Utc::now();
        for d in stored.destinations.clone() {
            let result = copy_into(&d.folder, &copy, &d.written);
            record(&mut stored, &d.id, &d.folder, &result, at);
        }
        let shown = shown(&stored);
        assert_eq!(shown.iter().map(|f| f.unreachable).collect::<Vec<_>>(), [false, true, false]);
        assert_eq!(shown.iter().map(|f| f.last_copy_at.is_some()).collect::<Vec<_>>(), [true, false, true]);
        assert!(disk.join("koonapin.auto-20261130-090000.db").exists() && nas.join("koonapin.auto-20261130-090000.db").exists());
        // The disk is back: its row recovers with the next copy.
        fs::create_dir_all(&unplugged).unwrap();
        let back = stored.destinations[1].clone();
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
        let kept = Destination::new(PathBuf::from("/Volumes/Disk/Koona Pin"));
        let mut stored = Stored { destinations: vec![kept.clone()] };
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
}
