//! Koona Pin Commercial License (LICENSE-COMMERCIAL.md, see NOTICE.md in `commercial`).
//!
//! The zip inside an archive (NP-155): `manifest.json` first, then consistent snapshots of
//! `koonapin.db` and `feeds.db`, and the offline copies as they are. Only those are taken: the
//! backup settings stay with each computer, as their folders are its own paths; within them, secrets, the device-bound sync files, the picture cache, the
//! backups, the archive staging folder and the files of a write in progress (`*-wal`, `*-shm`,
//! `*.part`, `*.tmp`) never go in ([`excluded`]).
//!
//! The manifest lists every file with its size and SHA-256, so it is written after a first pass
//! that reads each file; the second pass writes the file and checks it reads the same. A file
//! that changed in between (an offline copy saved meanwhile) fails the archive, and the next one
//! takes it. Files are streamed in both passes, never held whole; entries over 4 GiB are zip64.
//!
//! [`unpack`] extracts into a staging folder only. It refuses a path that is absolute or has
//! `..`, an entry the manifest does not list or lists twice, and any size or hash that differs,
//! and then removes everything it wrote.

use crate::library::{self, Paths};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::fmt;
use std::fs::{self, File};
use std::io::{self, BufReader, BufWriter, Read, Write};
use std::path::{Component, Path, PathBuf};
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

/// The manifest's format.
pub const SCHEMA: u32 = 1;
/// The first entry of every archive.
pub const MANIFEST: &str = "manifest.json";
/// Where archives are built and sealed, in the library folder; never in an archive.
pub const STAGING: &str = "archive-staging";
/// The device-bound sync files: a restored computer pairs again.
const SYNC_FILES: [&str; 4] = ["sync.json", "sync-devices.json", "sync-notices.json", crate::commercial::sync::log::FILE];
/// Folders of the library folder never taken.
const SKIPPED_FOLDERS: [&str; 3] = [crate::thumbs::FOLDER, crate::backup::FOLDER, STAGING];
/// Endings of files being written.
const SKIPPED_ENDINGS: [&str; 4] = ["-wal", "-shm", ".part", ".tmp"];
/// A manifest is a few hundred bytes per file; more than this is not ours.
const MANIFEST_LIMIT: u64 = 64 * 1024 * 1024;
/// Already compressed: stored as they are, not deflated again.
const STORED_ENDINGS: [&str; 8] = [".jpg", ".jpeg", ".png", ".gif", ".webp", ".avif", ".zip", ".gz"];
const BUFFER: usize = 64 * 1024;

/// The computer an archive comes from: its id names its folder in the bucket.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Computer {
    pub id: String,
    pub name: String,
}

/// One file in an archive: its path in the zip, always with `/`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ManifestFile {
    pub path: String,
    pub size: u64,
    /// SHA-256, lowercase hex.
    pub sha256: String,
}

/// `manifest.json`, the first entry of an archive.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Manifest {
    pub schema: u32,
    pub app_version: String,
    pub computer: Computer,
    pub created_at: DateTime<Utc>,
    pub files: Vec<ManifestFile>,
}

impl Manifest {
    /// What the archive holds, apart from when and by which build it was made: the same for two
    /// archives of an unchanged library, so a run can skip sending the same bytes again.
    pub fn fingerprint(&self) -> String {
        let mut files: Vec<&ManifestFile> = self.files.iter().collect();
        files.sort_by(|a, b| a.path.cmp(&b.path));
        let mut hash = Sha256::new();
        for f in files {
            hash.update(format!("{}\0{}\0{}\n", f.path, f.size, f.sha256).as_bytes());
        }
        hash.finalize().iter().map(|b| format!("{b:02x}")).collect()
    }
}

/// Why an archive was not made or not unpacked. Texts name paths inside the archive or the
/// library, never file contents.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ArchiveError {
    /// A database snapshot failed (`VACUUM INTO`, or the library is damaged).
    Snapshot { file: String, detail: String },
    /// Reading or writing a file failed.
    Io { path: String, detail: String },
    /// The zip itself could not be written or read.
    Zip(String),
    /// A file changed between the two passes of [`pack`]; the next archive takes it.
    Changed(String),
    /// No manifest first, one that does not parse, or one of a newer schema.
    Manifest(String),
    /// A path that is absolute or leaves the staging folder (zip slip).
    UnsafePath(String),
    /// An entry the manifest does not list, lists twice or misses, or whose size or hash differs.
    Mismatch(String),
}

impl fmt::Display for ArchiveError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            ArchiveError::Snapshot { file, detail } => write!(f, "no snapshot of {file}: {detail}"),
            ArchiveError::Io { path, detail } => write!(f, "{path}: {detail}"),
            ArchiveError::Zip(detail) => write!(f, "zip: {detail}"),
            ArchiveError::Changed(path) => write!(f, "{path} changed while the archive was made"),
            ArchiveError::Manifest(detail) => write!(f, "manifest: {detail}"),
            ArchiveError::UnsafePath(path) => write!(f, "unsafe path in the archive: {path:?}"),
            ArchiveError::Mismatch(detail) => write!(f, "the archive does not match its manifest: {detail}"),
        }
    }
}

impl std::error::Error for ArchiveError {}

fn io_error(path: &Path, error: io::Error) -> ArchiveError {
    ArchiveError::Io { path: path.display().to_string(), detail: error.to_string() }
}

fn zip_error(error: zip::result::ZipError) -> ArchiveError {
    ArchiveError::Zip(error.to_string())
}

/// Whether a path in the library folder (with `/`) never goes into an archive.
pub fn excluded(path: &str) -> bool {
    let first = path.split('/').next().unwrap_or(path);
    let name = path.rsplit('/').next().unwrap_or(path);
    crate::secrets::NAMES.contains(&first)
        || SYNC_FILES.contains(&first)
        || SKIPPED_FOLDERS.contains(&first)
        || SKIPPED_ENDINGS.iter().any(|ending| name.ends_with(ending))
        // An offline copy being saved or just replaced (`offline.rs`): only whole copies go in.
        || (first == crate::offline::FOLDER
            && path.split('/').any(|part| part.starts_with(crate::offline::STAGING) || part.starts_with(crate::offline::REPLACED)))
}

/// A file to put in the zip: its path there and where it is read from.
struct Source {
    path: String,
    from: PathBuf,
}

/// Writes the zip of the library at `out`: written under `<out>.part` and renamed when whole.
/// The snapshots are made beside `out` and removed afterwards.
pub fn pack(paths: &Paths, computer: &Computer, out: &Path) -> Result<Manifest, ArchiveError> {
    let folder = out.parent().filter(|p| !p.as_os_str().is_empty()).unwrap_or(Path::new("."));
    fs::create_dir_all(folder).map_err(|e| io_error(folder, e))?;
    let name = out.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let snapshots = folder.join(format!(".{name}.snapshots-{}.tmp", uuid::Uuid::new_v4().simple()));
    let partial = folder.join(format!("{name}.part"));
    let made = pack_with(paths, computer, out, &snapshots, &partial);
    let _ = fs::remove_dir_all(&snapshots);
    if made.is_err() {
        let _ = fs::remove_file(&partial);
    }
    made
}

fn pack_with(paths: &Paths, computer: &Computer, out: &Path, snapshots: &Path, partial: &Path) -> Result<Manifest, ArchiveError> {
    let sources = collect(paths, snapshots)?;
    let mut files = Vec::with_capacity(sources.len());
    for source in &sources {
        let (size, sha256) = hash_file(&source.from)?;
        files.push(ManifestFile { path: source.path.clone(), size, sha256 });
    }
    let manifest = Manifest {
        schema: SCHEMA,
        app_version: env!("CARGO_PKG_VERSION").to_string(),
        computer: computer.clone(),
        created_at: Utc::now(),
        files,
    };

    let _ = fs::remove_file(partial);
    let file = File::create(partial).map_err(|e| io_error(partial, e))?;
    let mut zip = ZipWriter::new(BufWriter::with_capacity(BUFFER, file));
    let text = serde_json::to_vec_pretty(&manifest).map_err(|e| ArchiveError::Manifest(e.to_string()))?;
    zip.start_file(MANIFEST, options(MANIFEST, text.len() as u64)).map_err(zip_error)?;
    zip.write_all(&text).map_err(|e| io_error(partial, e))?;
    for (source, listed) in sources.iter().zip(&manifest.files) {
        zip.start_file(&listed.path, options(&listed.path, listed.size)).map_err(zip_error)?;
        let reader = File::open(&source.from).map_err(|e| match e.kind() {
            io::ErrorKind::NotFound => ArchiveError::Changed(listed.path.clone()),
            _ => io_error(&source.from, e),
        })?;
        // One byte past the size it had, so a file that grew shows without being read whole.
        let mut hashing = Hashing::new(BufReader::with_capacity(BUFFER, reader).take(listed.size + 1));
        io::copy(&mut hashing, &mut zip).map_err(|e| io_error(&source.from, e))?;
        let (size, sha256) = hashing.finish();
        if size != listed.size || sha256 != listed.sha256 {
            return Err(ArchiveError::Changed(listed.path.clone()));
        }
    }
    let mut writer = zip.finish().map_err(zip_error)?;
    writer.flush().map_err(|e| io_error(partial, e))?;
    writer.get_ref().sync_all().map_err(|e| io_error(partial, e))?;
    drop(writer);
    fs::rename(partial, out).map_err(|e| io_error(out, e))?;
    Ok(manifest)
}

fn options(path: &str, size: u64) -> SimpleFileOptions {
    let lower = path.to_ascii_lowercase();
    let method = if STORED_ENDINGS.iter().any(|ending| lower.ends_with(ending)) {
        CompressionMethod::Stored
    } else {
        CompressionMethod::Deflated
    };
    SimpleFileOptions::default()
        .compression_method(method)
        .unix_permissions(0o644)
        .large_file(size >= u32::MAX as u64)
}

/// What goes in, in order: the two snapshots, the settings, the offline copies.
fn collect(paths: &Paths, snapshots: &Path) -> Result<Vec<Source>, ArchiveError> {
    let folder = paths.folder();
    let mut sources = Vec::new();

    // The library: the same read-only, checked connection as «Save a copy…»; it holds no lock of
    // the app's, and SQLite's only while `VACUUM INTO` reads.
    let database = snapshots.join(crate::db::DB_FILE);
    library::save_copy(paths, &database)
        .map_err(|detail| ArchiveError::Snapshot { file: crate::db::DB_FILE.into(), detail })?;
    sources.push(Source { path: crate::db::DB_FILE.into(), from: database });

    // The feed cache, the same way; there is none until feeds were first used. It is a cache the
    // feeds fill again, so one that cannot be copied is left out rather than failing the archive.
    let feeds = folder.join(crate::feeds::cache::FILE);
    let copy = snapshots.join(crate::feeds::cache::FILE);
    let feeds_copied = feeds.exists()
        && snapshot(&feeds, &copy).map_err(|detail| eprintln!("The archive leaves out the feed cache: {detail}")).is_ok();
    if feeds_copied {
        sources.push(Source { path: crate::feeds::cache::FILE.into(), from: copy });
    }

    // Offline copies live beside the library on every platform (`offline::root`); only the
    // picture cache moves to the system's cache folder on a phone, and it is never taken.
    let offline = folder.join(crate::offline::FOLDER);
    if offline.is_dir() {
        walk(&offline, crate::offline::FOLDER, &mut sources)?;
    }

    sources.retain(|source| !excluded(&source.path));
    Ok(sources)
}

/// `VACUUM INTO` through a read-only connection of its own, as the library's copy is made.
fn snapshot(database: &Path, target: &Path) -> Result<(), String> {
    use rusqlite::{Connection, OpenFlags};
    let conn = Connection::open_with_flags(database, OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX)
        .map_err(|e| e.to_string())?;
    conn.busy_timeout(std::time::Duration::from_secs(5)).map_err(|e| e.to_string())?;
    crate::backup::write_copy(&conn, target)
}

/// Every file under `dir`, sorted, as `prefix/…`. Symbolic links are not followed; a name that is
/// not UTF-8 cannot be listed in the manifest and fails the archive.
fn walk(dir: &Path, prefix: &str, sources: &mut Vec<Source>) -> Result<(), ArchiveError> {
    let mut entries: Vec<_> = fs::read_dir(dir)
        .map_err(|e| io_error(dir, e))?
        .collect::<Result<_, _>>()
        .map_err(|e| io_error(dir, e))?;
    entries.sort_by_key(|e| e.file_name());
    for entry in entries {
        let name = entry.file_name();
        let Some(name) = name.to_str() else {
            return Err(ArchiveError::Io { path: entry.path().display().to_string(), detail: "the name is not UTF-8".into() });
        };
        let path = format!("{prefix}/{name}");
        if excluded(&path) {
            continue;
        }
        let kind = match entry.file_type() {
            Ok(kind) => kind,
            // Gone since the listing: an offline copy replaced or swept meanwhile.
            Err(e) if e.kind() == io::ErrorKind::NotFound => continue,
            Err(e) => return Err(io_error(&entry.path(), e)),
        };
        if kind.is_dir() {
            walk(&entry.path(), &path, sources)?;
        } else if kind.is_file() {
            sources.push(Source { path, from: entry.path() });
        }
    }
    Ok(())
}

/// A reader that counts and hashes what passes through it.
struct Hashing<R> {
    inner: R,
    hash: Sha256,
    size: u64,
}

impl<R: Read> Hashing<R> {
    fn new(inner: R) -> Self {
        Hashing { inner, hash: Sha256::new(), size: 0 }
    }

    fn finish(self) -> (u64, String) {
        (self.size, hex(&self.hash.finalize()))
    }
}

impl<R: Read> Read for Hashing<R> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        let read = self.inner.read(buf)?;
        self.hash.update(&buf[..read]);
        self.size += read as u64;
        Ok(read)
    }
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn hash_file(path: &Path) -> Result<(u64, String), ArchiveError> {
    let file = File::open(path).map_err(|e| io_error(path, e))?;
    let mut hashing = Hashing::new(BufReader::with_capacity(BUFFER, file));
    io::copy(&mut hashing, &mut io::sink()).map_err(|e| io_error(path, e))?;
    Ok(hashing.finish())
}

/// The path an archive's entry or manifest names, made relative to the staging folder: plain
/// names only, joined by `/`. None for an absolute path, `..`, `.`, a drive, a backslash, an
/// empty part or a NUL.
fn safe_relative(path: &str) -> Option<PathBuf> {
    if path.is_empty() || path.contains('\\') || path.contains('\0') || path.starts_with('/') {
        return None;
    }
    let mut out = PathBuf::new();
    for part in path.split('/') {
        if part.is_empty() || part == "." || part == ".." || part.contains(':') {
            return None;
        }
        out.push(part);
    }
    out.components().all(|c| matches!(c, Component::Normal(_))).then_some(out)
}

/// What [`unpack`] wrote, removed again when it fails.
#[derive(Default)]
struct Written {
    files: Vec<PathBuf>,
    folders: Vec<PathBuf>,
}

impl Written {
    fn undo(self) {
        for file in self.files.iter().rev() {
            let _ = fs::remove_file(file);
        }
        // Deepest first; only those it made, and only when nothing else is in them.
        for folder in self.folders.iter().rev() {
            let _ = fs::remove_dir(folder);
        }
    }

    fn make_folders(&mut self, folder: &Path) -> Result<(), ArchiveError> {
        let mut missing = Vec::new();
        let mut at = Some(folder);
        while let Some(dir) = at {
            if dir.exists() {
                break;
            }
            missing.push(dir.to_path_buf());
            at = dir.parent();
        }
        for dir in missing.into_iter().rev() {
            fs::create_dir(&dir).map_err(|e| io_error(&dir, e))?;
            self.folders.push(dir);
        }
        Ok(())
    }
}

/// Extracts the archive `zip` into `staging`, checking every entry against the manifest. On any
/// failure nothing it wrote is left; files that were in `staging` with the same paths are
/// replaced, so `staging` should be a fresh folder.
pub fn unpack(zip: &Path, staging: &Path) -> Result<Manifest, ArchiveError> {
    let mut written = Written::default();
    match unpack_with(zip, staging, &mut written) {
        Ok(manifest) => Ok(manifest),
        Err(error) => {
            written.undo();
            Err(error)
        }
    }
}

fn unpack_with(zip: &Path, staging: &Path, written: &mut Written) -> Result<Manifest, ArchiveError> {
    let file = File::open(zip).map_err(|e| io_error(zip, e))?;
    let mut archive = ZipArchive::new(BufReader::with_capacity(BUFFER, file)).map_err(zip_error)?;
    if archive.is_empty() {
        return Err(ArchiveError::Manifest("the archive is empty".into()));
    }

    let manifest: Manifest = {
        let mut entry = archive.by_index(0).map_err(zip_error)?;
        if entry.name().map_err(zip_error)? != MANIFEST {
            return Err(ArchiveError::Manifest(format!("the first entry is not {MANIFEST}")));
        }
        if entry.size() > MANIFEST_LIMIT {
            return Err(ArchiveError::Manifest("too large".into()));
        }
        let mut text = Vec::new();
        (&mut entry).take(MANIFEST_LIMIT + 1).read_to_end(&mut text).map_err(|e| ArchiveError::Manifest(e.to_string()))?;
        serde_json::from_slice(&text).map_err(|e| ArchiveError::Manifest(e.to_string()))?
    };
    if manifest.schema != SCHEMA {
        return Err(ArchiveError::Manifest(format!("schema {} is not supported", manifest.schema)));
    }

    let mut listed: HashMap<&str, &ManifestFile> = HashMap::new();
    for file in &manifest.files {
        if file.path == MANIFEST || safe_relative(&file.path).is_none() {
            return Err(ArchiveError::UnsafePath(file.path.clone()));
        }
        if listed.insert(file.path.as_str(), file).is_some() {
            return Err(ArchiveError::Mismatch(format!("{} is listed twice", file.path)));
        }
    }

    written.make_folders(staging)?;
    let mut seen: HashSet<String> = HashSet::new();
    for index in 1..archive.len() {
        let mut entry = archive.by_index(index).map_err(zip_error)?;
        let name = entry.name().map_err(zip_error)?.into_owned();
        let Some(relative) = safe_relative(&name) else {
            return Err(ArchiveError::UnsafePath(name));
        };
        if entry.is_dir() || entry.is_symlink() {
            return Err(ArchiveError::Mismatch(format!("{name} is not a plain file")));
        }
        let Some(expected) = listed.get(name.as_str()) else {
            return Err(ArchiveError::Mismatch(format!("{name} is not in the manifest")));
        };
        if !seen.insert(name.clone()) {
            return Err(ArchiveError::Mismatch(format!("{name} is in the archive twice")));
        }
        if entry.size() != expected.size {
            return Err(ArchiveError::Mismatch(format!("{name} has another size")));
        }

        let target = staging.join(&relative);
        if let Some(parent) = target.parent() {
            written.make_folders(parent)?;
        }
        let partial = PathBuf::from(format!("{}.part", target.display()));
        written.files.push(partial.clone());
        let out = File::create(&partial).map_err(|e| io_error(&partial, e))?;
        let mut out = BufWriter::with_capacity(BUFFER, out);
        // One byte past the listed size, so a longer entry shows without being read whole.
        let mut hashing = Hashing::new((&mut entry).take(expected.size + 1));
        io::copy(&mut hashing, &mut out).map_err(|e| match e.kind() {
            io::ErrorKind::InvalidData => ArchiveError::Mismatch(format!("{name} does not read: {e}")),
            _ => io_error(&partial, e),
        })?;
        out.flush().map_err(|e| io_error(&partial, e))?;
        drop(out);
        let (size, sha256) = hashing.finish();
        if size != expected.size || sha256 != expected.sha256 {
            return Err(ArchiveError::Mismatch(format!("{name} has another size or hash")));
        }
        fs::rename(&partial, &target).map_err(|e| io_error(&target, e))?;
        written.files.pop();
        written.files.push(target);
    }
    if let Some(missing) = manifest.files.iter().find(|f| !seen.contains(&f.path)) {
        return Err(ArchiveError::Mismatch(format!("{} is missing", missing.path)));
    }
    Ok(manifest)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn computer() -> Computer {
        Computer { id: "c0ffee".into(), name: "Desk".into() }
    }

    /// A real library folder under `.test-data`, as the library's own tests make them.
    fn library(name: &str) -> Paths {
        let folder = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../.test-data")
            .join(format!("archive-{name}-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&folder).unwrap();
        let paths = Paths::new(folder.join(crate::db::DB_FILE));
        drop(library::open(&paths).unwrap());
        paths
    }

    fn write(folder: &Path, path: &str, bytes: &[u8]) {
        let target = folder.join(path);
        fs::create_dir_all(target.parent().unwrap()).unwrap();
        fs::write(target, bytes).unwrap();
    }

    fn sha(bytes: &[u8]) -> String {
        hex(&Sha256::digest(bytes))
    }

    fn names(manifest: &Manifest) -> Vec<&str> {
        manifest.files.iter().map(|f| f.path.as_str()).collect()
    }

    /// Every entry's name in the zip, in order.
    fn entries(zip: &Path) -> Vec<String> {
        let mut archive = ZipArchive::new(File::open(zip).unwrap()).unwrap();
        (0..archive.len()).map(|i| archive.by_index(i).unwrap().name().unwrap().into_owned()).collect()
    }

    /// A library with something of every kind: what goes in and what never does.
    fn full_library(name: &str) -> Paths {
        let paths = library(name);
        let folder = paths.folder();
        drop(crate::feeds::cache::open(&folder).unwrap());
        write(&folder, "backup-folder.json", br#"{"destinations":[]}"#);
        write(&folder, "offline/7/article.html", b"<p>offline</p>");
        write(&folder, "offline/7/article.json", b"{}");
        write(&folder, "offline/7/images/01.png", &[0x89, b'P', b'N', b'G', 1, 2, 3]);
        for secret in crate::secrets::NAMES {
            write(&folder, secret, b"secret");
        }
        for sync in SYNC_FILES {
            write(&folder, sync, b"device");
        }
        write(&folder, "thumbs/ab/cd.webp", b"thumb");
        write(&folder, "backups/koonapin.auto-20261130-090000.db", b"copy");
        write(&folder, "archive-staging/old.zip", b"staged");
        write(&folder, "koonapin.db-wal", b"wal");
        write(&folder, "koonapin.db-shm", b"shm");
        write(&folder, "offline/7/article.html.part", b"part");
        write(&folder, "offline/7/images/02.png.tmp", b"tmp");
        write(&folder, "offline/8/x-wal", b"wal");
        write(&folder, "offline/8/x-shm", b"shm");
        paths
    }

    #[test]
    fn the_manifest_lists_every_file_with_its_size_and_hash() {
        let paths = full_library("manifest");
        let out = paths.folder().join(STAGING).join("a.zip");
        let manifest = pack(&paths, &computer(), &out).unwrap();
        assert_eq!(manifest.schema, SCHEMA);
        assert_eq!(manifest.computer, computer());
        assert_eq!(manifest.app_version, env!("CARGO_PKG_VERSION"));
        assert_eq!(
            names(&manifest),
            ["koonapin.db", "feeds.db", "offline/7/article.html", "offline/7/article.json", "offline/7/images/01.png"]
        );
        let mut entries = entries(&out);
        assert_eq!(entries.remove(0), MANIFEST, "the manifest comes first");
        assert_eq!(entries, names(&manifest));

        // Sizes and hashes are those of the bytes in the zip, and of the files themselves.
        let mut archive = ZipArchive::new(File::open(&out).unwrap()).unwrap();
        for listed in &manifest.files {
            let mut bytes = Vec::new();
            archive.by_name(&listed.path).unwrap().read_to_end(&mut bytes).unwrap();
            assert_eq!(listed.size, bytes.len() as u64, "{}", listed.path);
            assert_eq!(listed.sha256, sha(&bytes), "{}", listed.path);
        }
        let html = manifest.files.iter().find(|f| f.path == "offline/7/article.html").unwrap();
        assert_eq!((html.size, html.sha256.as_str()), (14, sha(b"<p>offline</p>").as_str()));
        let written: Manifest = serde_json::from_reader(archive.by_name(MANIFEST).unwrap()).unwrap();
        assert_eq!(written, manifest);

        // The snapshots are databases of their own, and nothing is left beside the zip.
        let staging = paths.folder().join("restore");
        assert_eq!(unpack(&out, &staging).unwrap(), manifest);
        let restored = rusqlite::Connection::open(staging.join("koonapin.db")).unwrap();
        let tables: i64 = restored.query_row("SELECT count(*) FROM sqlite_master WHERE name = 'bookmarks'", [], |r| r.get(0)).unwrap();
        assert_eq!(tables, 1);
        assert_eq!(fs::read(staging.join("offline/7/images/01.png")).unwrap(), [0x89, b'P', b'N', b'G', 1, 2, 3]);
        let mut left: Vec<String> = fs::read_dir(out.parent().unwrap()).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
        left.sort();
        assert_eq!(left, ["a.zip", "old.zip"], "no snapshot or `.part` left beside the zip");
        let _ = fs::remove_dir_all(paths.folder());
    }

    #[test]
    fn nothing_excluded_goes_in() {
        let paths = full_library("exclusions");
        let out = paths.folder().join(STAGING).join("a.zip");
        let manifest = pack(&paths, &computer(), &out).unwrap();
        let entries = entries(&out);
        for never in crate::secrets::NAMES.iter().chain(SYNC_FILES.iter()) {
            assert!(!entries.iter().any(|e| e == never), "{never}");
        }
        for prefix in ["thumbs/", "backups/", "archive-staging/"] {
            assert!(!entries.iter().any(|e| e.starts_with(prefix)), "{prefix}");
        }
        for ending in SKIPPED_ENDINGS {
            assert!(!entries.iter().any(|e| e.ends_with(ending)), "{ending}");
        }
        assert!(names(&manifest).iter().all(|p| !excluded(p)));

        for path in [
            "account.json",
            "sync-device.json",
            "sync-key.json",
            "sync.json",
            "sync-devices.json",
            "sync-notices.json",
            "sync.log",
            "thumbs/a.webp",
            "backups/koonapin.auto-1.db",
            "archive-staging/x.kpa",
            "koonapin.db-wal",
            "feeds.db-shm",
            "offline/1/article.html.part",
            "offline/1/a.tmp",
        ] {
            assert!(excluded(path), "{path}");
        }
        for path in ["koonapin.db", "feeds.db", "backup-folder.json", "offline/1/article.html", "offline/1/images/01.png"] {
            assert!(!excluded(path), "{path}");
        }
        let _ = fs::remove_dir_all(paths.folder());
    }

    /// Rewrites `zip` with `change` applied to each entry's bytes (and, optionally, names).
    fn rewrite(zip: &Path, out: &Path, change: impl Fn(&str, Vec<u8>) -> (String, Vec<u8>)) {
        let mut archive = ZipArchive::new(File::open(zip).unwrap()).unwrap();
        let mut writer = ZipWriter::new(File::create(out).unwrap());
        for i in 0..archive.len() {
            let mut entry = archive.by_index(i).unwrap();
            let name = entry.name().unwrap().into_owned();
            let mut bytes = Vec::new();
            entry.read_to_end(&mut bytes).unwrap();
            let (name, bytes) = change(&name, bytes);
            writer.start_file(name, SimpleFileOptions::default()).unwrap();
            writer.write_all(&bytes).unwrap();
        }
        writer.finish().unwrap();
    }

    fn files_under(dir: &Path) -> Vec<PathBuf> {
        let mut found = Vec::new();
        if let Ok(entries) = fs::read_dir(dir) {
            for entry in entries {
                let path = entry.unwrap().path();
                if path.is_dir() {
                    found.extend(files_under(&path));
                } else {
                    found.push(path);
                }
            }
        }
        found
    }

    #[test]
    fn a_changed_byte_is_refused_and_nothing_is_left() {
        let paths = full_library("changed");
        let out = paths.folder().join(STAGING).join("a.zip");
        pack(&paths, &computer(), &out).unwrap();
        let changed = paths.folder().join(STAGING).join("changed.zip");
        // The last file changes, so every file before it was written already.
        rewrite(&out, &changed, |name, mut bytes| {
            if name == "offline/7/images/01.png" {
                bytes[4] ^= 1;
            }
            (name.to_string(), bytes)
        });
        let staging = paths.folder().join("restore");
        match unpack(&changed, &staging) {
            Err(ArchiveError::Mismatch(detail)) => assert!(detail.contains("01.png"), "{detail}"),
            other => panic!("{other:?}"),
        }
        assert_eq!(files_under(&staging), Vec::<PathBuf>::new(), "no file left behind");
        assert!(!staging.exists(), "not even the folder it made");
        let _ = fs::remove_dir_all(paths.folder());
    }

    #[test]
    fn a_path_out_of_staging_is_refused() {
        let paths = full_library("slip");
        let out = paths.folder().join(STAGING).join("a.zip");
        pack(&paths, &computer(), &out).unwrap();
        let staging = paths.folder().join("deep").join("restore");
        fs::create_dir_all(&staging).unwrap();

        // An entry named `../…`, with the manifest naming it too so only the path is wrong.
        let slip = paths.folder().join(STAGING).join("slip.zip");
        rewrite(&out, &slip, |name, bytes| match name {
            MANIFEST => {
                let mut manifest: Manifest = serde_json::from_slice(&bytes).unwrap();
                manifest.files.last_mut().unwrap().path = "../escaped.png".into();
                (name.to_string(), serde_json::to_vec(&manifest).unwrap())
            }
            "offline/7/images/01.png" => ("../escaped.png".to_string(), bytes),
            _ => (name.to_string(), bytes),
        });
        assert!(matches!(unpack(&slip, &staging), Err(ArchiveError::UnsafePath(p)) if p == "../escaped.png"));
        assert!(!staging.parent().unwrap().join("escaped.png").exists());

        // The entry alone, not in the manifest: still refused by its path first.
        let entry_only = paths.folder().join(STAGING).join("entry-only.zip");
        rewrite(&out, &entry_only, |name, bytes| match name {
            "offline/7/images/01.png" => ("offline/../../escaped.png".to_string(), bytes),
            _ => (name.to_string(), bytes),
        });
        assert!(matches!(unpack(&entry_only, &staging), Err(ArchiveError::UnsafePath(_))));
        assert_eq!(files_under(&staging), Vec::<PathBuf>::new());
        assert!(!paths.folder().join("escaped.png").exists());

        for path in ["/etc/passwd", "../x", "a/../../x", "a/./b", "C:/x", "a\\..\\x", "", "a//b"] {
            assert_eq!(safe_relative(path), None, "{path:?}");
        }
        assert_eq!(safe_relative("offline/1/a.html"), Some(PathBuf::from("offline").join("1").join("a.html")));
        let _ = fs::remove_dir_all(paths.folder());
    }

    #[test]
    fn a_manifest_that_is_not_first_or_lists_too_little_is_refused() {
        let paths = full_library("manifest-checks");
        let out = paths.folder().join(STAGING).join("a.zip");
        pack(&paths, &computer(), &out).unwrap();
        let staging = paths.folder().join("restore");

        let extra = paths.folder().join(STAGING).join("extra.zip");
        rewrite(&out, &extra, |name, bytes| match name {
            MANIFEST => {
                let mut manifest: Manifest = serde_json::from_slice(&bytes).unwrap();
                manifest.files.retain(|f| f.path != "feeds.db");
                (name.to_string(), serde_json::to_vec(&manifest).unwrap())
            }
            _ => (name.to_string(), bytes),
        });
        assert!(matches!(unpack(&extra, &staging), Err(ArchiveError::Mismatch(d)) if d.contains("not in the manifest")));

        let missing = paths.folder().join(STAGING).join("missing.zip");
        rewrite(&out, &missing, |name, bytes| match name {
            MANIFEST => {
                let mut manifest: Manifest = serde_json::from_slice(&bytes).unwrap();
                manifest.files.push(ManifestFile { path: "offline/9/gone.html".into(), size: 1, sha256: sha(b"x") });
                (name.to_string(), serde_json::to_vec(&manifest).unwrap())
            }
            _ => (name.to_string(), bytes),
        });
        assert!(matches!(unpack(&missing, &staging), Err(ArchiveError::Mismatch(d)) if d.contains("missing")));
        assert_eq!(files_under(&staging), Vec::<PathBuf>::new());

        let no_manifest = paths.folder().join(STAGING).join("no-manifest.zip");
        rewrite(&out, &no_manifest, |name, bytes| (if name == MANIFEST { "zzz.json".into() } else { name.to_string() }, bytes));
        assert!(matches!(unpack(&no_manifest, &staging), Err(ArchiveError::Manifest(_))));
        let _ = fs::remove_dir_all(paths.folder());
    }

    /// Writes a file past 4 GiB (sparse where the system allows) and takes it through both ways.
    /// Slow: `cargo test --lib archive -- --ignored`.
    #[test]
    #[ignore]
    fn a_file_over_4_gib_goes_in_as_zip64() {
        let paths = library("zip64");
        let big = paths.folder().join("offline/1/images/big.bin");
        fs::create_dir_all(big.parent().unwrap()).unwrap();
        let size = 4 * 1024 * 1024 * 1024 + 17;
        let file = File::create(&big).unwrap();
        file.set_len(size).unwrap();
        drop(file);
        let out = paths.folder().join(STAGING).join("big.zip");
        let manifest = pack(&paths, &computer(), &out).unwrap();
        assert_eq!(manifest.files.iter().find(|f| f.path == "offline/1/images/big.bin").unwrap().size, size);
        fs::remove_file(&big).unwrap();
        let staging = paths.folder().join("restore");
        unpack(&out, &staging).unwrap();
        assert_eq!(fs::metadata(staging.join("offline/1/images/big.bin")).unwrap().len(), size);
        let _ = fs::remove_dir_all(paths.folder());
    }

    #[test]
    fn an_offline_copy_being_saved_or_just_replaced_stays_out() {
        assert!(excluded("offline/.partial-7-1234/article.html"));
        assert!(excluded("offline/.old-7-1234/images/01.png"));
        assert!(!excluded("offline/7/article.html"));
        // Only inside `offline/`: a name like that elsewhere is not a save in progress.
        assert!(!excluded("backup-folder.json"));
    }

    #[test]
    fn an_unchanged_library_packs_to_the_same_fingerprint_and_a_changed_one_does_not() {
        let paths = full_library("fingerprint");
        let staging = paths.folder().join(STAGING);
        let first = pack(&paths, &computer(), &staging.join("1.zip")).unwrap();
        let again = pack(&paths, &computer(), &staging.join("2.zip")).unwrap();
        assert_ne!(first.created_at.timestamp_nanos_opt(), None);
        assert_eq!(first.fingerprint(), again.fingerprint(), "the same library holds the same");
        write(&paths.folder(), "offline/7/article.html", b"<p>changed</p>");
        let changed = pack(&paths, &computer(), &staging.join("3.zip")).unwrap();
        assert_ne!(first.fingerprint(), changed.fingerprint());
        let _ = fs::remove_dir_all(paths.folder());
    }
}
