//! Koona Pin Commercial License (LICENSE-COMMERCIAL.md, see NOTICE.md in the folder above).
//!
//! Access to a chosen backup folder past the run it was picked in. The Mac App Store build
//! (`cfg(macstore)`) runs in the App Sandbox, where a picked folder is open to the app only until
//! it quits: it keeps an app-scoped security-scoped bookmark beside the folder's path
//! (`backup-folder.json`), resolves it before each use and holds the access only for that use.
//! The entitlement is `com.apple.security.files.bookmarks.app-scope`
//! (src-tauri/macos/KoonaPin.appstore.entitlements, checked by scripts/build-macos.mjs). Every other
//! build opens the folder by its path, as it always did.

use std::path::{Path, PathBuf};

/// Why a folder could not be opened.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[cfg_attr(not(macstore), allow(dead_code))]
pub(super) enum Denied {
    /// Deleted, in the Trash, or on a disk that is not there.
    Gone,
    /// The system gives no access: no bookmark (a list made by another build), or one made on
    /// another Mac or refused. Picking the folder again gives it.
    NoAccess,
}

/// A folder open for the time of [`within`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct Open {
    /// Where the folder is now: a bookmark follows one that was moved or renamed.
    pub folder: PathBuf,
    /// A new bookmark to keep in place of a stale one.
    pub renewed: Option<String>,
}

/// Runs `work` with `folder` open and closes it after, however `work` ends.
#[cfg(not(macstore))]
pub(super) fn within<T>(folder: &Path, _bookmark: Option<&str>, work: impl FnOnce(&Open) -> T) -> Result<T, Denied> {
    Ok(work(&Open { folder: folder.to_path_buf(), renewed: None }))
}

#[cfg(macstore)]
pub(super) use scoped::{bookmark, within};

#[cfg(macstore)]
mod scoped {
    use super::{Denied, Open};
    use base64::engine::general_purpose::STANDARD;
    use base64::Engine;
    use objc2::rc::{autoreleasepool, Retained};
    use objc2::runtime::Bool;
    use objc2_foundation::{NSData, NSError, NSURLBookmarkCreationOptions, NSURLBookmarkResolutionOptions, NSURL};
    use std::path::Path;

    /// Whether two paths lead to one folder now, whatever their spelling: compared on the disk, as
    /// only the disk knows whether case matters there.
    fn one_folder(a: &Path, b: &Path) -> bool {
        use std::os::unix::fs::MetadataExt;
        let id = |path: &Path| std::fs::metadata(path).ok().map(|m| (m.dev(), m.ino()));
        id(a).is_some_and(|a| Some(a) == id(b))
    }

    /// `NSFileNoSuchFileError` and `NSFileReadNoSuchFileError` of `NSCocoaErrorDomain`.
    const NO_SUCH_FILE: [isize; 2] = [4, 260];

    /// The access of one URL, given back when dropped: an unbalanced start leaks kernel resources
    /// until the app can open no more folders.
    struct Scope(Retained<NSURL>);

    impl Scope {
        fn start(url: Retained<NSURL>) -> Option<Self> {
            // SAFETY: balanced by `drop`, on the same URL.
            unsafe { url.startAccessingSecurityScopedResource() }.then(|| Scope(url))
        }
    }

    impl Drop for Scope {
        fn drop(&mut self) {
            // SAFETY: `start` succeeded on this URL.
            unsafe { self.0.stopAccessingSecurityScopedResource() }
        }
    }

    /// Whatever the error says, a folder that is not at its path is gone: a share that is offline
    /// need not answer as a disk that was taken out does.
    fn denied(error: &NSError, folder: &Path) -> Denied {
        let missing = std::fs::symlink_metadata(folder).is_err_and(|e| e.kind() == std::io::ErrorKind::NotFound);
        if missing || (NO_SUCH_FILE.contains(&error.code()) && error.domain().to_string() == "NSCocoaErrorDomain") {
            Denied::Gone
        } else {
            Denied::NoAccess
        }
    }

    fn bookmark_of(url: &NSURL) -> Result<String, String> {
        url.bookmarkDataWithOptions_includingResourceValuesForKeys_relativeToURL_error(NSURLBookmarkCreationOptions::WithSecurityScope, None, None)
            .map(|data| STANDARD.encode(data.to_vec()))
            .map_err(|error| format!("{} {}", error.domain(), error.code()))
    }

    /// The bookmark of a folder the app may open now, one just picked. An error names its code only.
    pub(in super::super) fn bookmark(folder: &Path) -> Result<String, String> {
        autoreleasepool(|_| bookmark_of(&*NSURL::from_directory_path(folder).ok_or("not a path")?))
    }

    /// Runs `work` with the folder of `bookmark` open and closes it after, however `work` ends.
    /// Asks nothing of the person and mounts nothing: a share or a disk that is not there is gone
    /// until it is back.
    pub(in super::super) fn within<T>(folder: &Path, bookmark: Option<&str>, work: impl FnOnce(&Open) -> T) -> Result<T, Denied> {
        let data = bookmark.and_then(|text| STANDARD.decode(text).ok()).ok_or(Denied::NoAccess)?;
        autoreleasepool(|_| {
            let mut stale = Bool::NO;
            let options = NSURLBookmarkResolutionOptions::WithSecurityScope | NSURLBookmarkResolutionOptions::WithoutUI | NSURLBookmarkResolutionOptions::WithoutMounting;
            // SAFETY: `stale` outlives the call.
            let url = unsafe { NSURL::URLByResolvingBookmarkData_options_relativeToURL_bookmarkDataIsStale_error(&NSData::from_vec(data), options, None, &mut stale) }
                .map_err(|error| denied(&error, folder))?;
            let now = url.to_file_path().ok_or(Denied::NoAccess)?;
            // A deleted folder is followed into the Trash, where a backup would go with it.
            if in_trash(&now) {
                return Err(Denied::Gone);
            }
            let scope = Scope::start(url).ok_or(Denied::NoAccess)?;
            // Renewed with the access held: the sandbox gives a bookmark only of what is open.
            let renewed = stale.as_bool().then(|| bookmark_of(&scope.0)).and_then(|made| made.map_err(|error| eprintln!("A backup folder's bookmark could not be renewed: {error}")).ok());
            // The spelling the person picked stays while it still leads there.
            let folder = if one_folder(&now, folder) { folder.to_path_buf() } else { now };
            Ok(work(&Open { folder, renewed }))
        })
    }

    /// The person's Trash (`~/.Trash`) or a disk's (`.Trashes`).
    pub(super) fn in_trash(path: &Path) -> bool {
        path.components().any(|part| part.as_os_str() == ".Trash" || part.as_os_str() == ".Trashes")
    }
}

#[cfg(all(test, macstore))]
mod tests {
    use super::*;
    use std::fs;

    fn folder(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("koonapin-access-{name}-{}", uuid::Uuid::new_v4().simple()));
        fs::create_dir_all(&dir).unwrap();
        dunce::canonicalize(dir).unwrap()
    }

    #[test]
    fn a_bookmark_opens_its_folder_and_follows_it_when_it_moves() {
        let home = folder("move");
        let picked = home.join("Backups");
        fs::create_dir(&picked).unwrap();
        let kept = bookmark(&picked).unwrap();
        let open = within(&picked, Some(&kept), |open| {
            fs::write(open.folder.join("copy.db"), b"copy").unwrap();
            open.clone()
        });
        assert_eq!(open.unwrap().folder, picked);
        let moved = home.join("Renamed");
        fs::rename(&picked, &moved).unwrap();
        let open = within(&picked, Some(&kept), Open::clone).unwrap();
        assert_eq!(open.folder, moved);
        // What replaces a stale bookmark opens the folder too.
        if let Some(renewed) = open.renewed {
            assert_eq!(within(&moved, Some(&renewed), |open| open.folder.clone()), Ok(moved.clone()));
        }
        let _ = fs::remove_dir_all(home);
    }

    #[test]
    fn a_deleted_folder_is_gone_and_one_without_a_usable_bookmark_has_no_access() {
        let picked = folder("gone");
        let kept = bookmark(&picked).unwrap();
        assert_eq!(within(&picked, None, |_| ()), Err(Denied::NoAccess));
        assert_eq!(within(&picked, Some("not base64!"), |_| ()), Err(Denied::NoAccess));
        assert_eq!(within(&picked, Some("bm90IGEgYm9va21hcms="), |_| ()), Err(Denied::NoAccess));
        fs::remove_dir_all(&picked).unwrap();
        assert_eq!(within(&picked, Some(&kept), |_| ()), Err(Denied::Gone));
        assert!(bookmark(&picked).is_err(), "nothing to keep access to");
    }

    /// On a disk where case matters the old spelling is no folder any more (run with `TMPDIR` on one).
    #[test]
    fn a_folder_renamed_only_in_case_still_opens() {
        let home = folder("case");
        let picked = home.join("Backups");
        fs::create_dir(&picked).unwrap();
        let kept = bookmark(&picked).unwrap();
        fs::rename(&picked, home.join("backups")).unwrap();
        let there = within(&picked, Some(&kept), |open| open.folder.is_dir());
        assert_eq!(there, Ok(true));
        let _ = fs::remove_dir_all(home);
    }

    /// Any error, for a folder that is not at its path: gone, and picking it again would not help.
    #[test]
    fn a_folder_that_is_not_there_is_gone_whatever_the_error() {
        let offline = Path::new("/Volumes/koonapin-no-such-share/Backups");
        assert_eq!(within(offline, Some("bm90IGEgYm9va21hcms="), |_| ()), Err(Denied::Gone));
    }

    #[test]
    fn a_folder_in_the_trash_is_never_written_to() {
        assert!(scoped::in_trash(Path::new("/Users/anna/.Trash/Backups")));
        assert!(scoped::in_trash(Path::new("/Volumes/Disk/.Trashes/501/Backups")));
        assert!(!scoped::in_trash(Path::new("/Users/anna/Trash/Backups")));
    }
}
