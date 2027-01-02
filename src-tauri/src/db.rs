use crate::journal::Journal;
use rusqlite::{params, Connection, OptionalExtension, Result};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
#[cfg(desktop)]
use std::path::PathBuf;
use std::sync::{atomic::{AtomicBool, Ordering}, Mutex};
use ts_rs::TS;

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct Bookmark {
    pub id: i64,
    pub url: String,
    pub title: String,
    pub description: Option<String>,
    pub image_url: Option<String>,
    pub favicon_url: Option<String>,
    /// The site's own name from the page («Serious Eats»): `og:site_name`
    /// and its kin; none when the page names none or names its domain.
    #[serde(default)]
    pub site_name: Option<String>,
    pub domain: String,
    pub notes: Option<String>,
    pub is_favorite: bool,
    pub collection_id: Option<i64>,
    pub created_at: String,
    pub updated_at: String,
    pub tags: Option<Vec<String>>,
    pub revision: i64,
    /// When the bookmark was sorted; none while it waits in the inbox.
    pub triaged_at: Option<String>,
    /// When the bookmark went to the trash; none outside it (NP-022).
    pub deleted_at: Option<String>,
    /// Where it was saved from: `app`, `chrome`, `edge`, `firefox`, `safari`,
    /// `extension`, `import`, `mcp`; none for links of unknown origin. Triage shows it (NP-025).
    pub source: Option<String>,
    /// The assistant that saved it over MCP (NP-091), as triage names it:
    /// «Claude», «Claude Code», or the name the assistant gave.
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_name: Option<String>,
    /// The sort keys of the title and of the site in hex (NP-114): compared
    /// as text, they order rows as «Title A–Z» and «Site A–Z» do.
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title_key: Option<String>,
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub site_key: Option<String>,
    /// In the Reading list since then (NP-121); none outside it.
    pub reading_at: Option<String>,
    /// How far the article was read, 0 to 1; the reader keeps it (NP-122).
    pub reading_progress: f64,
    /// When it was read to the end or marked read; none while unread.
    pub read_at: Option<String>,
    /// When its offline copy was saved (NP-126); none without one.
    pub offline_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct Collection {
    pub id: i64,
    pub name: String,
    /// A palette name: terracotta, green, ochre, blue or lilac; none:
    /// coloured by its id (2.19.0).
    pub color: Option<String>,
    /// A Lucide name of the collections' icon set, or an emoji; none: a dot (2.19.0).
    pub icon: Option<String>,
    /// Its own bookmarks outside the trash; the interface adds the
    /// descendants' for a parent (2.19.0).
    pub count: Option<i64>,
    pub created_at: String,
    /// Where the person put it among its siblings (NP-114, 2.19.0): its rank
    /// among the siblings placed by hand; none until the first move, and for
    /// a collection made since: those follow by name.
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub position: Option<i64>,
    /// The collection it sits in; none at the top level (schema 15).
    pub parent_id: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct Tag {
    pub id: i64,
    pub name: String,
    pub count: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct DomainCount {
    pub domain: String,
    pub count: i64,
}

/// The open library. Opening, checks and migrations live in `library.rs`.
pub struct DbState {
    /// Every write of the library goes through this connection, under its
    /// lock: the journal relies on it.
    pub conn: Mutex<Connection>,
    /// Commands to undo (NP-024), for this run only. Locked after `conn`.
    pub journal: Mutex<Journal>,
    /// Read by the close handler on the main thread, which must never wait for the database.
    pub close_to_tray: AtomicBool,
    /// Without a tray the first close explains that the app keeps running
    /// (NP-096); once the window has been hidden that way, closing just hides.
    pub background_explained: AtomicBool,
    /// The Mac's menu bar icon is shown ([`MENU_BAR_ICON`]); the tray of the other desktops is
    /// not a setting.
    pub menu_bar_icon: AtomicBool,
}

/// `app_settings.menu_bar_icon` (schema 17), `1` or `0`: the Mac's menu bar icon, the person's
/// choice in Settings → General. Read on a Mac only. Local to the device like every row of
/// `app_settings`: not synced, not in the JSON export, `.kpin` lists or MCP.
pub const MENU_BAR_ICON: &str = "menu_bar_icon";
/// `app_settings.welcome_seen` (schema 17), `1` or `0`: whether the first run's welcome was closed.
/// `0` only in a library made new on a computer; a library that was there, or one without the row, has seen it.
pub const WELCOME_SEEN: &str = "welcome_seen";

impl DbState {
    pub fn new(conn: Connection) -> Self {
        let state = DbState {
            close_to_tray: AtomicBool::new(true),
            background_explained: AtomicBool::new(false),
            menu_bar_icon: AtomicBool::new(false),
            conn: Mutex::new(conn),
            journal: Mutex::new(Journal::default()),
        };
        if let Ok(conn) = state.conn.lock() {
            state.reload_settings(&conn);
        }
        state
    }

    /// The settings the close handler reads, after an opening or a restore.
    pub fn reload_settings(&self, conn: &Connection) {
        let tray = setting(conn, "close_to_tray").map_or(true, |v| v == "true");
        self.close_to_tray.store(tray, Ordering::Relaxed);
        let explained = setting(conn, "background_explained").is_ok_and(|v| v == "true");
        self.background_explained.store(explained, Ordering::Relaxed);
        let icon = setting(conn, MENU_BAR_ICON).is_ok_and(|v| v == "1");
        self.menu_bar_icon.store(icon, Ordering::Relaxed);
    }
}

/// UTC with milliseconds, the only time format of the library: as text it
/// sorts the same way as in time (Р-10, point 7).
pub fn now() -> String {
    stamp(chrono::Utc::now())
}

pub fn stamp(time: chrono::DateTime<chrono::Utc>) -> String {
    time.format("%Y-%m-%dT%H:%M:%S%.3fZ").to_string()
}

/// Lower-case UUIDv7: the identity of a record across devices (Р-4).
pub fn new_uid() -> String {
    uuid::Uuid::now_v7().to_string()
}

/// Whether a record with this uid was deleted for good here: a tombstone
/// holds it (a purge, a deleted collection, tag or feed, a merge).
pub fn is_purged(conn: &Connection, uid: &str) -> Result<bool> {
    conn.query_row("SELECT EXISTS (SELECT 1 FROM tombstones WHERE uid = ?1)", [uid], |r| r.get(0))
}

/// Where a bookmark was saved from; `NULL` in the database means before v2.
/// The schema also allows `bookmarklet`: the bookmarklet is gone (NP-016),
/// but a released schema step does not change.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Source {
    App,
    Chrome,
    Edge,
    Firefox,
    Extension,
    Import,
    /// An AI assistant over MCP (NP-091, schema 8).
    Mcp,
    /// The Safari extension on macOS (NP-119, schema 9).
    Safari,
    /// A post saved from a followed feed (NP-128); the check has taken any
    /// text since schema 10, so it needs no step of its own.
    Feed,
    /// A link of a shared `.kpin` list (NP-137); `source_name` is the list's title.
    /// It counts as imported in the Inbox banner, as a bookmarks file does.
    List,
    /// A link shared from another app on a phone (NP-071, share_queue.rs).
    Share,
}

impl Source {
    pub fn as_str(self) -> &'static str {
        match self {
            Source::App => "app",
            Source::Chrome => "chrome",
            Source::Edge => "edge",
            Source::Firefox => "firefox",
            Source::Extension => "extension",
            Source::Import => "import",
            Source::Mcp => "mcp",
            Source::Safari => "safari",
            Source::Feed => "feed",
            Source::List => "list",
            Source::Share => "share",
        }
    }
}

#[derive(Debug, Clone, Serialize, TS)]
#[ts(export)]
pub struct LibraryCounts {
    pub total: i64,
    pub favorites: i64,
    /// Bookmarks waiting for a decision (NP-021).
    pub inbox: i64,
    /// When the newest of them was saved: the inbox banner hidden before it
    /// comes back once a newer one arrives.
    pub inbox_newest: Option<String>,
    /// Of the waiting ones, those an import put there: «— 340 из импорта» (frame 24, NP-031).
    /// A bookmarks file and a `.kpin` list both count (NP-137).
    pub inbox_imported: i64,
    /// Bookmarks in the trash (NP-022); none of the others count them.
    pub trash: i64,
    /// Groups of duplicates (NP-035): the sidebar and the menu «⋯». Counted
    /// by the command, not by [`get_counts`]: schemas before 5 have no key.
    pub duplicates: i64,
    /// Links a check found broken or moved (NP-036): «Проверка ссылок N».
    /// Counted by the command too: schemas before 6 have no results.
    pub links: i64,
    /// Bookmarks in Reading (NP-121), read ones included: the section's
    /// header. Counted by the command too: schemas before 11 have no Reading.
    pub reading: i64,
    /// Of them, the unread ones: «Reading N» in the sidebar.
    pub reading_unread: i64,
    /// Bookmarks outside the trash with an offline copy (NP-126): «Offline N».
    /// Counted by the command too: schemas before 12 have no copies.
    pub offline: i64,
    /// Bookmarks outside the trash saved from a feed (`source = 'feed'`): «Saved from feeds N».
    pub feed: i64,
}

/// The trash is counted apart, every other count leaves it out. Each count
/// reads its own index (schema 7), not the table: a pass over 100 000
/// bookmarks took 27 ms, and the sidebar asks after every change.
pub fn get_counts(conn: &Connection) -> Result<LibraryCounts> {
    let live = "FROM bookmarks WHERE deleted_at IS NULL";
    let inbox = format!("{live} AND triaged_at IS NULL");
    conn.query_row(
        &format!(
            "SELECT (SELECT count(*) {live}),
                    (SELECT count(*) {live} AND is_favorite = 1),
                    (SELECT count(*) {inbox}),
                    (SELECT max(created_at) {inbox}),
                    (SELECT count(*) {inbox} AND source IN ('import', 'list')),
                    (SELECT count(*) FROM bookmarks WHERE deleted_at IS NOT NULL),
                    (SELECT count(*) {live} AND source = 'feed')"
        ),
        [],
        |r| {
            Ok(LibraryCounts {
                total: r.get(0)?,
                favorites: r.get(1)?,
                inbox: r.get(2)?,
                inbox_newest: r.get(3)?,
                inbox_imported: r.get(4)?,
                trash: r.get(5)?,
                duplicates: 0,
                links: 0,
                reading: 0,
                reading_unread: 0,
                offline: 0,
                feed: r.get(6)?,
            })
        },
    )
}

pub fn setting(conn: &Connection, key: &str) -> Result<String> {
    conn.query_row("SELECT value FROM app_settings WHERE key=?1", [key], |r| {
        r.get(0)
    })
}

pub fn set_setting(conn: &Connection, key: &str, value: &str) -> Result<()> {
    conn.execute("INSERT INTO app_settings (key,value) VALUES (?1,?2) ON CONFLICT(key) DO UPDATE SET value=excluded.value", params![key,value])?;
    Ok(())
}

/// Overrides the library folder; tests use it to stay away from user data.
pub const DATA_DIR_ENV: &str = "KOONAPIN_DATA_DIR";
pub const DB_FILE: &str = "koonapin.db";
/// The brand's folder in the platform data folder (`dirs::data_dir`: `%APPDATA%`,
/// `$XDG_DATA_HOME`, `~/Library/Application Support`): each Koona app keeps its
/// data in its own subfolder and never touches the others (Р-56).
pub const BRAND_FOLDER: &str = "Koona";
/// The library folder in [`BRAND_FOLDER`]; the uninstaller may remove it (NP-037).
pub const DATA_FOLDER: &str = "Pin";

/// The desktop's library file. A phone has no such guess: its folders come from the system
/// (`library::Paths::in_app_folders`, NP-151).
#[cfg(desktop)]
pub fn db_path() -> PathBuf {
    if let Some(directory) = std::env::var_os(DATA_DIR_ENV) {
        return PathBuf::from(directory).join(DB_FILE);
    }
    match dirs::data_dir() {
        Some(data_dir) => data_dir.join(BRAND_FOLDER).join(DATA_FOLDER).join(DB_FILE),
        None => PathBuf::from(DB_FILE),
    }
}

/// A tag's name as the library stores it: lower case, read as a line of a
/// `.kpin` list is (`lists::format::line`): control and invisible characters
/// dropped except where they are seen (emoji sequences, the three
/// subdivision flags, joiners in joining and Brahmic scripts), white space
/// collapsed and trimmed. None: nothing visible is left, no tag.
/// `co`+U+00AD+`op` is `coop`, so typing `coop` finds it.
pub fn tag_name(raw: &str) -> Option<String> {
    crate::lists::format::line(&raw.to_lowercase(), usize::MAX)
}

/// A tag whose name [`tag_name`] changes.
struct DirtyTag {
    id: i64,
    uid: String,
    name: String,
    /// None: nothing visible is left.
    clean: Option<String>,
}

/// The tags whose name [`tag_name`] changes.
fn tags_to_clean(conn: &Connection) -> Result<Vec<DirtyTag>> {
    // Stored names are trimmed and lowercased; cleaning changes only one with
    // a character outside printable ASCII or two spaces in a row, unless it
    // came in some other way. Most libraries have few or none.
    let mut statement = conn.prepare_cached(
        "SELECT id, uid, name FROM tags
         WHERE name GLOB '*[^ -~]*' OR instr(name, '  ') > 0 OR name <> trim(name) OR name <> lower(name)
         ORDER BY id",
    )?;
    let mut dirty = Vec::new();
    for row in statement.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?)))? {
        let (id, uid, name) = row?;
        let clean = tag_name(&name);
        if clean.as_deref() != Some(name.as_str()) {
            dirty.push(DirtyTag { id, uid, name, clean });
        }
    }
    Ok(dirty)
}

/// The prefix of the `app_settings` keys of [`clean_tag_names`]'s record: one
/// row per entry, `tag_cleanup/<when>/<place>/<tag uid>`, so a cleaning writes only
/// its own entries and an entry that does not read hides no other.
pub const TAG_CLEANUP_LOG: &str = "tag_cleanup/";
/// The record keeps this many of its latest entries.
const TAG_CLEANUP_LOG_LEN: usize = 1000;
/// An entry names at most this many bookmarks and counts the rest: a tag on
/// many thousands of bookmarks must not make the record large.
const TAG_CLEANUP_BOOKMARKS: usize = 200;

/// What a cleaning did to a tag.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export)]
pub enum TagCleanupAction {
    /// Its name lost what nobody sees.
    Renamed,
    /// It went into the tag with its clean name.
    Merged,
    /// Nothing visible was left of its name.
    Removed,
}

/// One entry of the record ([`TAG_CLEANUP_LOG`]): what a cleaning did to one
/// tag, enough to put it back by hand. Merges and removals are final for
/// sync, and a copy of the whole library cannot be taken inside the
/// transaction of a sync batch, so the record is kept in the library itself,
/// in the same transaction, wherever the library's tags are cleaned.
/// `app_settings` does not sync: each device keeps what it did. Fields have
/// defaults, so an entry written by another version still reads.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TagCleanup {
    #[serde(default)]
    pub at: String,
    pub action: TagCleanupAction,
    #[serde(default)]
    pub uid: String,
    /// The name it had.
    #[serde(default)]
    pub name: String,
    /// For `renamed`, the name it has now; for `merged`, the name of the tag it went into.
    #[serde(default)]
    pub now_named: Option<String>,
    /// For `merged`, the uid of the tag it went into.
    #[serde(default)]
    pub into: Option<String>,
    /// For `merged` and `removed`, the uids of the bookmarks it was on, the first [`TAG_CLEANUP_BOOKMARKS`].
    #[serde(default)]
    pub bookmarks: Vec<String>,
    /// How many more bookmarks it was on than `bookmarks` names.
    #[serde(default)]
    pub more_bookmarks: usize,
}

/// The record's entries with their row keys, read as `T`, oldest first: the
/// keys (`tag_cleanup/<at>/<place>/<uid>`) order them by time, and one
/// cleaning's in the order they were done. An entry that does not read is
/// left where it is and skipped.
fn tag_cleanup_entries<T: serde::de::DeserializeOwned>(conn: &Connection) -> Result<Vec<(String, T)>> {
    let mut statement = conn.prepare_cached("SELECT key, value FROM app_settings WHERE key GLOB ?1 ORDER BY key")?;
    let rows = statement.query_map([format!("{TAG_CLEANUP_LOG}*")], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
    Ok(rows
        .filter_map(|row| {
            let (key, raw) = row.ok()?;
            serde_json::from_str(&raw).ok().map(|entry| (key, entry))
        })
        .collect())
}

/// The record of [`clean_tag_names`] in full, every bookmark uid included,
/// oldest first: for tests. Settings reads [`cleaned_tags`], which skips the uids.
#[cfg(test)]
pub fn tag_cleanup_log(conn: &Connection) -> Result<Vec<TagCleanup>> {
    Ok(tag_cleanup_entries(conn)?.into_iter().map(|(_, entry)| entry).collect())
}

/// A piece of a tag's old name as Settings shows it: visible text, or one
/// character the cleaning took out or changed, given by its code (`U+00AD`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[ts(export)]
pub struct NamePart {
    pub text: String,
    /// `text` is the code of a character nobody saw, an extra space or one that became a plain space.
    pub unseen: bool,
}

/// The old name in [`NamePart`]s, marked by the rule that cleaned it
/// (`lists::format::line_marks`, which `line` is built from), so what is shown
/// as taken out is exactly what was: a joiner inside an emoji or a Sinhala word
/// stays text, one after an emoji and before nothing is shown. White space that
/// became the plain space shows by its code and then the space it became, so
/// the words do not read as joined.
fn name_parts(name: &str) -> Vec<NamePart> {
    use crate::lists::format::Mark;
    let mut parts: Vec<NamePart> = Vec::new();
    let text = |parts: &mut Vec<NamePart>, c: char| match parts.last_mut() {
        Some(last) if !last.unseen => last.text.push(c),
        _ => parts.push(NamePart { text: c.to_string(), unseen: false }),
    };
    for (c, mark) in crate::lists::format::line_marks(name) {
        match mark {
            Mark::Kept => text(&mut parts, c),
            Mark::Dropped => parts.push(NamePart { text: format!("U+{:04X}", u32::from(c)), unseen: true }),
            Mark::Space => {
                parts.push(NamePart { text: format!("U+{:04X}", u32::from(c)), unseen: true });
                text(&mut parts, ' ');
            }
        }
    }
    parts
}

/// One entry of the record as Settings shows it (Storage → «Cleaned tag names»): its
/// bookmarks counted, not named, so a record of a thousand entries stays small to send.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[ts(export)]
pub struct CleanedTag {
    /// The entry's row in the record, one of its own: the interface's key for it.
    pub key: String,
    /// When, UTC; empty when an entry of another version did not say.
    pub at: String,
    pub action: TagCleanupAction,
    /// The name it had, with what the cleaning took out or changed marked.
    pub parts: Vec<NamePart>,
    /// For `renamed` and `merged`, the name it has now or went into.
    pub now_named: Option<String>,
    /// For `merged` and `removed`, how many bookmarks it was on; for `renamed`, 0 (it is still the same tag).
    pub bookmarks: u32,
}

/// An entry read for [`CleanedTag`]: the bookmark uids counted as they are
/// read, never kept, so reading a full record costs no strings for them.
#[derive(Deserialize)]
struct CleanedEntry {
    #[serde(default)]
    at: String,
    action: TagCleanupAction,
    #[serde(default)]
    name: String,
    #[serde(default)]
    now_named: Option<String>,
    #[serde(default, deserialize_with = "count_of")]
    bookmarks: usize,
    #[serde(default)]
    more_bookmarks: usize,
}

/// The length of a JSON list, its items skipped.
fn count_of<'de, D: serde::Deserializer<'de>>(list: D) -> std::result::Result<usize, D::Error> {
    struct Count;
    impl<'de> serde::de::Visitor<'de> for Count {
        type Value = usize;
        fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
            f.write_str("a list")
        }
        fn visit_seq<A: serde::de::SeqAccess<'de>>(self, mut seq: A) -> std::result::Result<usize, A::Error> {
            let mut n = 0;
            while seq.next_element::<serde::de::IgnoredAny>()?.is_some() {
                n += 1;
            }
            Ok(n)
        }
    }
    list.deserialize_seq(Count)
}

/// The record of [`clean_tag_names`] for Settings, newest first.
pub fn cleaned_tags(conn: &Connection) -> Result<Vec<CleanedTag>> {
    let mut record: Vec<CleanedTag> = tag_cleanup_entries::<CleanedEntry>(conn)?
        .into_iter()
        .map(|(key, entry)| CleanedTag {
            key,
            bookmarks: u32::try_from(entry.bookmarks + entry.more_bookmarks).unwrap_or(u32::MAX),
            parts: name_parts(&entry.name),
            at: entry.at,
            action: entry.action,
            now_named: entry.now_named,
        })
        .collect();
    record.reverse();
    Ok(record)
}

/// Writes entries as rows, each cleaning's in the order they were done.
fn write_rows(conn: &Connection, entries: &[TagCleanup]) -> Result<()> {
    for (n, entry) in entries.iter().enumerate() {
        let value = serde_json::to_string(entry).map_err(|e| rusqlite::Error::ToSqlConversionFailure(Box::new(e)))?;
        // In the order they were done: the time, then the entry's place in its cleaning.
        set_setting(conn, &format!("{TAG_CLEANUP_LOG}{}/{n:06}/{}", entry.at, entry.uid), &value)?;
    }
    Ok(())
}

/// Writes the entries of one cleaning and keeps the latest [`TAG_CLEANUP_LOG_LEN`].
fn write_tag_cleanups(conn: &Connection, entries: &[TagCleanup]) -> Result<()> {
    write_rows(conn, entries)?;
    conn.prepare_cached(
        "DELETE FROM app_settings WHERE key GLOB ?1 AND key NOT IN
           (SELECT key FROM app_settings WHERE key GLOB ?1 ORDER BY key DESC LIMIT ?2)",
    )?
    .execute(params![format!("{TAG_CLEANUP_LOG}*"), TAG_CLEANUP_LOG_LEN as i64])?;
    Ok(())
}

/// The first [`TAG_CLEANUP_BOOKMARKS`] bookmarks of a tag by uid, and how many more it has.
fn bookmarks_of_tag(conn: &Connection, tag: i64) -> Result<(Vec<String>, usize)> {
    let named: Vec<String> = conn
        .prepare_cached("SELECT b.uid FROM bookmark_tags bt JOIN bookmarks b ON b.id = bt.bookmark_id WHERE bt.tag_id = ?1 ORDER BY b.id LIMIT ?2")?
        .query_map(params![tag, TAG_CLEANUP_BOOKMARKS as i64], |r| r.get(0))?
        .collect::<Result<_>>()?;
    let all: i64 = conn.prepare_cached("SELECT count(*) FROM bookmark_tags WHERE tag_id = ?1")?.query_row([tag], |r| r.get(0))?;
    let all = usize::try_from(all).unwrap_or(0);
    let more = all - named.len();
    Ok((named, more))
}

/// Gives every stored tag the name [`tag_name`] gives it, in the caller's
/// transaction, and returns how many tags were renamed, merged away or
/// removed; each is written to the record [`TAG_CLEANUP_LOG`] first. Tags
/// saved before names were read this way, synced from a device of an older
/// version or brought back by an older backup may hold characters nobody
/// sees: a `co`+U+00AD+`op` that looks like `coop` and is not found by it.
/// It runs where such names come in (`library::open`, a sync batch, a
/// restore, a list import) and finds nothing to do the second time.
///
/// With sync on (Р-68) every step is a change the engine already knows, made
/// as the engine makes it, so devices of any version end the same:
///
/// - a rename is a change of the tag's name, the latest one wins;
/// - tags that clean to one name merge as records with one name merge in
///   `koona_sync` (`unique.rs`): the smallest uid survives and gets the
///   others' bookmarks, the others get a tombstone `merged_into` it. A device
///   that applies the merge folds into the survivor what it had on them
///   meanwhile; one that merges them itself picks the same survivor; a chain
///   of merges ends, since survivors only ever have smaller uids.
///
/// Nothing goes back and forth: a clean name stays clean, and an older
/// device writes a dirty one only when a person or an older list gives it.
///
/// A tag with no visible name left (only U+200B, say) is no tag, as a new
/// write of that name makes none and a restore brings none back: it goes,
/// taken off its bookmarks, a deleted tag for sync like any other (a purge
/// that comes again from an older device goes again on arrival).
pub fn clean_tag_names(conn: &Connection) -> Result<usize> {
    let dirty = tags_to_clean(conn)?;
    if dirty.is_empty() {
        return Ok(0);
    }
    let at = now();
    let mut log = Vec::new();
    let entry = |action: TagCleanupAction, tag: &DirtyTag| TagCleanup {
        at: at.clone(),
        action,
        uid: tag.uid.clone(),
        name: tag.name.clone(),
        now_named: None,
        into: None,
        bookmarks: Vec::new(),
        more_bookmarks: 0,
    };
    let mut groups: std::collections::BTreeMap<String, Vec<DirtyTag>> = Default::default();
    for tag in dirty {
        match tag.clean.clone() {
            Some(clean) => groups.entry(clean).or_default().push(tag),
            None => {
                let (bookmarks, more_bookmarks) = bookmarks_of_tag(conn, tag.id)?;
                log.push(TagCleanup { bookmarks, more_bookmarks, ..entry(TagCleanupAction::Removed, &tag) });
                conn.prepare_cached("DELETE FROM tags WHERE id = ?1")?.execute([tag.id])?;
            }
        }
    }
    for (clean, mut tags) in groups {
        let exact: Option<(i64, String)> = conn
            .prepare_cached("SELECT id, uid FROM tags WHERE name = ?1")?
            .query_row([&clean], |r| Ok((r.get(0)?, r.get(1)?)))
            .optional()?;
        tags.extend(exact.map(|(id, uid)| DirtyTag { id, uid, name: clean.clone(), clean: Some(clean.clone()) }));
        // The order of `koona_sync`: uids compared as UUIDs, by their bytes
        // (one that is no UUID, which the engine would refuse, last).
        tags.sort_by_cached_key(|tag| {
            let parsed = uuid::Uuid::parse_str(&tag.uid).ok();
            (parsed.is_none(), parsed, tag.uid.clone())
        });
        let survivor = &tags[0];
        for loser in &tags[1..] {
            let (bookmarks, more_bookmarks) = bookmarks_of_tag(conn, loser.id)?;
            log.push(TagCleanup {
                now_named: Some(clean.clone()),
                into: Some(survivor.uid.clone()),
                bookmarks,
                more_bookmarks,
                ..entry(TagCleanupAction::Merged, loser)
            });
            conn.prepare_cached(
                "INSERT INTO bookmark_tags (bookmark_id, tag_id) SELECT bookmark_id, ?2 FROM bookmark_tags WHERE tag_id = ?1
                 ON CONFLICT DO NOTHING",
            )?
            .execute(params![loser.id, survivor.id])?;
            // Its links go with it and record nothing: the tombstone says it all.
            conn.prepare_cached("DELETE FROM tags WHERE id = ?1")?.execute([loser.id])?;
            // With sync on the delete left a tombstone of this device; it says where the tag went.
            conn.prepare_cached("UPDATE tombstones SET merged_into = ?2 WHERE uid = ?1 AND kind = 'tag'")?
                .execute(params![loser.uid, survivor.uid])?;
        }
        if survivor.name != clean {
            log.push(TagCleanup { now_named: Some(clean.clone()), ..entry(TagCleanupAction::Renamed, survivor) });
            conn.prepare_cached("UPDATE tags SET name = ?1 WHERE id = ?2")?.execute(params![clean, survivor.id])?;
        }
    }
    write_tag_cleanups(conn, &log)?;
    Ok(log.len())
}

fn tag_id(conn: &Connection, name: &str, now: &str) -> Result<i64> {
    conn.execute(
        "INSERT INTO tags (uid, name, created_at) VALUES (?1, ?2, ?3) ON CONFLICT(name) DO NOTHING",
        params![new_uid(), name, now],
    )?;
    conn.query_row("SELECT id FROM tags WHERE name = ?1", [name], |r| r.get(0))
}

pub(crate) fn link_tags(
    conn: &Connection,
    bookmark_id: i64,
    tags: &[String],
    now: &str,
) -> Result<()> {
    for clean in tags.iter().filter_map(|raw| tag_name(raw)) {
        let tag_id = tag_id(conn, &clean, now)?;
        conn.execute(
            "INSERT INTO bookmark_tags (bookmark_id, tag_id) VALUES (?1, ?2) ON CONFLICT DO NOTHING",
            params![bookmark_id, tag_id],
        )?;
    }
    Ok(())
}

/// What an editor's list of tags does to the tags a bookmark has `now`: the ones added to `before`,
/// what the editor opened with, join, the ones taken off it go, and one that came meanwhile (sync
/// adds a tag without a new revision, another editor may be open) stays.
pub fn edited_tags(now: &[String], before: &[String], after: &[String]) -> Vec<String> {
    let mut tags: Vec<String> = now.iter().filter(|t| after.contains(t) || !before.contains(t)).cloned().collect();
    for tag in after {
        if !before.contains(tag) && !tags.contains(tag) {
            tags.push(tag.clone());
        }
    }
    tags
}

/// The tags of a bookmark become `tags`: only the links that differ are
/// written, so a tag kept is no change for sync (Р-68) and the search row is
/// written once per link added or taken off, not for every tag again.
pub(crate) fn set_tags(conn: &Connection, bookmark_id: i64, tags: &[String], now: &str) -> Result<()> {
    let mut wanted = Vec::new();
    for clean in tags.iter().filter_map(|raw| tag_name(raw)) {
        wanted.push(tag_id(conn, &clean, now)?);
    }
    conn.execute(
        "DELETE FROM bookmark_tags WHERE bookmark_id = ?1 AND tag_id NOT IN (SELECT value FROM json_each(?2))",
        params![bookmark_id, id_list(&wanted)?],
    )?;
    conn.execute(
        "INSERT INTO bookmark_tags (bookmark_id, tag_id) SELECT ?1, value FROM json_each(?2) WHERE true
         ON CONFLICT DO NOTHING",
        params![bookmark_id, id_list(&wanted)?],
    )?;
    Ok(())
}

#[allow(clippy::too_many_arguments)]
pub fn insert_or_update_bookmark(
    conn: &Connection,
    url: &str,
    title: &str,
    description: Option<&str>,
    image_url: Option<&str>,
    favicon_url: Option<&str>,
    domain: &str,
    collection_id: Option<i64>,
    tags: Option<&[String]>,
    source: Source,
) -> Result<Bookmark> {
    // Capture is additive: an existing URL must never overwrite user data.
    if let Some(id) = conn
        .query_row("SELECT id FROM bookmarks WHERE url=?1", [url], |r| {
            r.get::<_, i64>(0)
        })
        .optional()?
    {
        return get_bookmark_by_id(conn, id);
    }
    let now = now();
    // New links wait in the inbox; an import goes straight to the library (Р-10).
    let triaged_at = (source == Source::Import).then(|| now.clone());

    conn.execute(
        "INSERT INTO bookmarks (uid, url, title, description, image_url, favicon_url, domain, collection_id, source, created_at, updated_at, triaged_at, url_key)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?10, ?11, ?12)",
        params![new_uid(), url, title, description, image_url, favicon_url, domain, collection_id, source.as_str(), now, triaged_at, crate::dedupe::url_key(url)],
    )?;
    let bookmark_id = conn.last_insert_rowid();
    if let Some(tag_list) = tags {
        link_tags(conn, bookmark_id, tag_list, &now)?;
    }

    get_bookmark_by_id(conn, bookmark_id)
}

/// The columns [`bookmark_row`] reads, in its order. The offline copy is a
/// rowid lookup per row read (NP-126); `id` in it is the bookmark's, as
/// `offline_copies` has none, so the list works with and without the alias `b`.
const BOOKMARK_COLUMNS: &str = "id, url, title, description, image_url, favicon_url, domain, notes, is_favorite, collection_id, created_at, updated_at, revision, triaged_at, deleted_at, source, hex(title_key), hex(site_key), source_name, reading_at, reading_progress, read_at, (SELECT o.saved_at FROM offline_copies o WHERE o.bookmark_id = id), site_name";

pub fn get_bookmark_by_id(conn: &Connection, id: i64) -> Result<Bookmark> {
    let mut stmt = conn.prepare(&format!("SELECT {BOOKMARK_COLUMNS} FROM bookmarks WHERE id = ?1"))?;
    let mut b = stmt.query_row(params![id], bookmark_row)?;
    attach_tags(conn, std::slice::from_mut(&mut b))?;
    Ok(b)
}

/// Those of `ids` that exist, with their tags, in no particular order.
pub fn get_bookmarks_by_ids(conn: &Connection, ids: &[i64]) -> Result<Vec<Bookmark>> {
    let ids = id_list(ids)?;
    let mut items = conn
        .prepare(&format!(
            "SELECT {BOOKMARK_COLUMNS} FROM bookmarks WHERE id IN (SELECT value FROM json_each(?1))"
        ))?
        .query_map([ids], bookmark_row)?
        .collect::<Result<Vec<_>>>()?;
    attach_tags(conn, &mut items)?;
    Ok(items)
}

/// Those of `uids` that are bookmarks outside the trash, with their tags, in no particular order:
/// sync names its records by uid, and the interface names the bookmarks behind them and opens
/// them to edit. One in the trash is not named: it is counted with the records that have no title.
pub fn get_bookmarks_by_uids(conn: &Connection, uids: &[String]) -> Result<Vec<Bookmark>> {
    let uids = serde_json::to_string(uids).map_err(|e| rusqlite::Error::ToSqlConversionFailure(Box::new(e)))?;
    let mut items = conn
        .prepare(&format!(
            "SELECT {BOOKMARK_COLUMNS} FROM bookmarks WHERE deleted_at IS NULL AND uid IN (SELECT value FROM json_each(?1))"
        ))?
        .query_map([uids], bookmark_row)?
        .collect::<Result<Vec<_>>>()?;
    attach_tags(conn, &mut items)?;
    Ok(items)
}

/// The order of the list (NP-114, Р-59). The trash is always read newest
/// deletion first, whatever is chosen.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum BookmarkSort {
    /// Newest saved first: the order of the inbox and of every new library.
    #[default]
    Newest,
    Oldest,
    /// By title in the interface's language, equal titles newest first.
    Title,
    /// By site (the domain without `www.`), the links of a site newest first.
    Site,
}

/// What the list shows: search, filters and the page to read.
#[derive(Debug, Clone, Default, Deserialize, TS)]
#[ts(export)]
pub struct BookmarkQuery {
    #[ts(optional)]
    pub search: Option<String>,
    /// The collection and everything inside it (2.19.0).
    #[ts(optional)]
    pub collection_id: Option<i64>,
    /// Only the collection's own bookmarks, not its descendants' (2.19.0).
    #[serde(default)]
    pub only_collection: bool,
    #[ts(optional)]
    pub tag: Option<String>,
    #[ts(optional)]
    pub domain: Option<String>,
    #[serde(default)]
    pub only_favorites: bool,
    /// Only bookmarks waiting in the inbox.
    #[serde(default)]
    pub only_inbox: bool,
    /// The trash instead of the library, newest deletion first (NP-022).
    /// Every other query leaves the trash out.
    #[serde(default)]
    pub only_trash: bool,
    /// The Reading list (NP-121) in its own order: unread newest added
    /// first, then the read ones, newest read first. Ignores `sort`.
    #[serde(default)]
    pub only_reading: bool,
    /// Only the read ones (true) or only the unread (false): the phone's two
    /// pages of Reading; none for both.
    #[ts(optional)]
    pub read: Option<bool>,
    /// Only bookmarks with an offline copy (NP-126), in the order chosen.
    #[serde(default)]
    pub only_offline: bool,
    /// Only posts saved from feeds (`source = 'feed'`): «Saved from feeds» of the Feeds mode. They
    /// outlive the feed cache, which drops a post 30 days after it came.
    #[serde(default)]
    pub only_feed: bool,
    /// Only this bookmark: whether a changed one still belongs to the list.
    #[ts(optional)]
    pub id: Option<i64>,
    /// Read after this bookmark; none for the first page.
    #[ts(optional)]
    pub after: Option<PageCursor>,
    /// Bookmarks per page: 100 by default, at most 1000.
    #[ts(optional)]
    pub limit: Option<u32>,
    /// Times in the stored format, for example the starts of today and
    /// yesterday in the user's time zone. The first page counts how many
    /// matches were saved (in the trash: deleted) at or after each: the
    /// list's date groups (NP-012).
    #[ts(optional)]
    pub since: Option<Vec<String>>,
    /// Newest first when none (NP-114).
    #[ts(optional)]
    pub sort: Option<BookmarkSort>,
}

impl BookmarkQuery {
    /// The order the query reads in: the trash and Reading keep their own.
    pub fn order(&self) -> BookmarkSort {
        match self.only_trash || self.only_reading {
            true => BookmarkSort::Newest,
            false => self.sort.unwrap_or_default(),
        }
    }

    /// Where a page of this query that ends with `last` goes on: its place in
    /// the query's order (Reading, the trash, the title and site keys).
    pub fn cursor_after(&self, last: &Bookmark) -> PageCursor {
        let reading = self.only_reading.then(|| reading_place(last)).flatten();
        PageCursor {
            at: reading.or_else(|| last.deleted_at.clone()).unwrap_or_else(|| last.created_at.clone()),
            id: last.id,
            key: match self.order() {
                BookmarkSort::Title => last.title_key.clone(),
                BookmarkSort::Site => last.site_key.clone(),
                BookmarkSort::Newest | BookmarkSort::Oldest => None,
            },
        }
    }
}

/// The place of a bookmark in Reading as one text that sorts newest first:
/// unread ones by when they were added (`1…`), above the read ones by when
/// they were read (`0…`). The owner chose newest first (NP-121).
const READING_AT: &str = "CASE WHEN b.read_at IS NULL THEN '1' || b.reading_at ELSE '0' || b.read_at END";

/// [`READING_AT`] of a bookmark read from the list, for the next page's cursor.
fn reading_place(b: &Bookmark) -> Option<String> {
    let added = b.reading_at.as_ref()?;
    Some(match &b.read_at {
        None => format!("1{added}"),
        Some(read) => format!("0{read}"),
    })
}

/// A position in the list's order: `at` is when the bookmark was saved,
/// deleted in the trash, or its place in Reading; `key` is its title or site key in hex in the orders
/// by title and by site (NP-114).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct PageCursor {
    pub at: String,
    pub id: i64,
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub key: Option<String>,
}

#[derive(Debug, Clone, Serialize, TS)]
#[ts(export)]
pub struct BookmarkPage {
    pub items: Vec<Bookmark>,
    /// Every bookmark that matches, not only this page. Counted for the
    /// first page only: the next ones would repeat the same work.
    pub total: Option<i64>,
    /// Where the next page starts; none after the last one.
    pub next: Option<PageCursor>,
    /// For each of `since`, the matches saved at or after it; first page only.
    pub since_counts: Option<Vec<i64>>,
}

pub const PAGE_SIZE: u32 = 100;
const MAX_PAGE_SIZE: u32 = 1_000;
/// A trigram index cannot look up shorter terms.
const TRIGRAM: usize = 3;

/// «ё» as «е», as the index stores it (schema 2). Case is left to the index:
/// its tokenizer folds a query word exactly as it folded the text.
fn without_yo(text: &str) -> String {
    text.replace('ё', "е").replace('Ё', "Е")
}

/// How short words compare, where the index cannot help: lower case one
/// character at a time, like the trigram tokenizer (so no final-sigma rule
/// of `str::to_lowercase`), «ё» as «е».
pub fn fold(text: &str) -> String {
    text.chars()
        .flat_map(char::to_lowercase)
        .map(|c| match c {
            'ё' => 'е',
            'ς' => 'σ',
            c => c,
        })
        .collect()
}

/// A search word prepared for [`Needle::found_in`], which runs for every bookmark.
enum Needle {
    /// Every spelling that folds to the word: «ру» is «ру», «Ру», «рУ», «РУ».
    /// Plain substring search over them is much faster than folding the text.
    Spellings(Vec<String>),
    /// Characters whose case does not map one to one: fold the text.
    Folded(String),
}

impl Needle {
    /// More spellings than this, and folding the text is cheaper.
    const MAX_SPELLINGS: usize = 16;

    fn new(word: &str) -> Self {
        let folded = fold(word);
        let mut spellings = vec![String::new()];
        for c in folded.chars() {
            let mut forms = vec![c];
            let mut upper = c.to_uppercase();
            match (upper.next(), upper.next()) {
                (Some(u), None) if u != c && u.to_lowercase().eq([c]) => forms.push(u),
                (Some(u), None) if u == c => {}
                _ => return Needle::Folded(folded),
            }
            // Letters `fold` merges with another one.
            match c {
                'е' => forms.extend(['ё', 'Ё']),
                'σ' => forms.push('ς'),
                _ => {}
            }
            if spellings.len() * forms.len() > Self::MAX_SPELLINGS {
                return Needle::Folded(folded);
            }
            spellings = spellings
                .iter()
                .flat_map(|s| forms.iter().map(move |f| format!("{s}{f}")))
                .collect();
        }
        Needle::Spellings(spellings)
    }

    fn found_in(&self, text: &str) -> bool {
        match self {
            Needle::Spellings(spellings) => spellings.iter().any(|s| text.contains(s.as_str())),
            Needle::Folded(word) => fold(text).contains(word.as_str()),
        }
    }
}

/// SQL functions the queries use; set on every connection in `library::configure`.
/// `np_contains(word, field…)`: the word, folded, is in one of the fields, folded.
pub fn register_functions(conn: &Connection) -> Result<()> {
    use rusqlite::functions::FunctionFlags;
    use rusqlite::types::ValueRef;
    conn.create_scalar_function(
        "np_contains",
        -1,
        FunctionFlags::SQLITE_UTF8 | FunctionFlags::SQLITE_DETERMINISTIC,
        |ctx| {
            // Prepared once per query, not once per row.
            let needle = ctx.get_or_create_aux(0, |word| -> Result<Needle> {
                Ok(Needle::new(word.as_str()?))
            })?;
            for i in 1..ctx.len() {
                if let ValueRef::Text(bytes) = ctx.get_raw(i) {
                    let text = std::str::from_utf8(bytes)
                        .map_err(|e| rusqlite::Error::UserFunctionError(Box::new(e)))?;
                    if needle.found_in(text) {
                        return Ok(true);
                    }
                }
            }
            Ok(false)
        },
    )?;
    // `np_url_key(url)`: the address key of duplicates (NP-035); schema 5 and
    // `dedupe::fill_keys` use it, every insert writes the key itself.
    conn.create_scalar_function(
        "np_url_key",
        1,
        FunctionFlags::SQLITE_UTF8 | FunctionFlags::SQLITE_DETERMINISTIC,
        |ctx| Ok(crate::dedupe::url_key(&ctx.get::<String>(0)?)),
    )?;
    // `np_domain(url)`: the domain the app stores with an address; the sync
    // engine writes it with the addresses it receives (Р-68).
    conn.create_scalar_function(
        "np_domain",
        1,
        FunctionFlags::SQLITE_UTF8 | FunctionFlags::SQLITE_DETERMINISTIC,
        |ctx| Ok(crate::metadata::extract_domain(&ctx.get::<String>(0)?)),
    )?;
    register_index_deferral(conn)?;
    // The triggers of schema 10 call the engine's functions on every write,
    // sync on or off.
    crate::sync_library::register(conn)?;
    // `np_sort_key` and `np_site_key` (NP-114): the triggers of schema 7 write
    // the sort keys with them. English until `library::open` applies the
    // language of the stored keys.
    crate::sorting::register(conn, crate::sorting::DEFAULT_LANGUAGE)
}

/// `np_index_now(id)`, in the WHEN of the search and sort triggers (schema
/// 10): true, so they run, unless this connection defers them; then the
/// bookmark is noted and [`IndexDeferred::finish`] writes its search row and
/// sort keys once. A snapshot from another device writes each bookmark, then
/// every tag of it: with the triggers its search row was written for each.
/// `np_index_control` turns deferral on and hands over the noted ids.
fn register_index_deferral(conn: &Connection) -> Result<()> {
    use rusqlite::functions::FunctionFlags;
    use std::collections::BTreeSet;
    use std::sync::Arc;
    let noted: Arc<Mutex<Option<BTreeSet<i64>>>> = Arc::default();
    let state = noted.clone();
    // Called from triggers, so innocuous; it touches nothing but this state.
    conn.create_scalar_function(
        "np_index_now",
        1,
        FunctionFlags::SQLITE_UTF8 | FunctionFlags::SQLITE_INNOCUOUS,
        move |ctx| {
            let id: i64 = ctx.get(0)?;
            let mut noted = state.lock().map_err(|e| rusqlite::Error::UserFunctionError(e.to_string().into()))?;
            Ok(match noted.as_mut() {
                Some(ids) => {
                    ids.insert(id);
                    false
                }
                None => true,
            })
        },
    )?;
    // Only from `IndexDeferred`, never from a trigger or a view.
    conn.create_scalar_function(
        "np_index_control",
        1,
        FunctionFlags::SQLITE_UTF8 | FunctionFlags::SQLITE_DIRECTONLY,
        move |ctx| {
            let defer: bool = ctx.get(0)?;
            let mut noted = noted.lock().map_err(|e| rusqlite::Error::UserFunctionError(e.to_string().into()))?;
            let ids: Vec<i64> = noted.take().unwrap_or_default().into_iter().collect();
            if defer {
                *noted = Some(Default::default());
            }
            serde_json::to_string(&ids).map_err(|e| rusqlite::Error::UserFunctionError(Box::new(e)))
        },
    )
}

/// While it lives the search and sort triggers wait on this connection (see
/// [`register_index_deferral`]); [`IndexDeferred::finish`] writes what they
/// would have, in the caller's transaction. Dropped without it, the triggers
/// run again and the noted bookmarks are forgotten: the caller rolls back.
pub struct IndexDeferred<'c>(&'c Connection, bool);

impl<'c> IndexDeferred<'c> {
    pub fn new(conn: &'c Connection) -> Result<IndexDeferred<'c>> {
        conn.query_row("SELECT np_index_control(1)", [], |_| Ok(()))?;
        Ok(IndexDeferred(conn, true))
    }

    /// The search rows and sort keys of every bookmark written meanwhile, as
    /// the triggers write them. Returns how many.
    pub fn finish(mut self) -> Result<usize> {
        self.1 = false;
        let ids: String = self.0.query_row("SELECT np_index_control(0)", [], |r| r.get(0))?;
        reindex(self.0, &ids)
    }
}

impl Drop for IndexDeferred<'_> {
    fn drop(&mut self) {
        if self.1 {
            let _ = self.0.query_row("SELECT np_index_control(0)", [], |_| Ok(()));
        }
    }
}

/// `ids` as a JSON array; a bookmark gone loses its search row.
fn reindex(conn: &Connection, ids: &str) -> Result<usize> {
    conn.execute(
        "DELETE FROM bookmarks_search WHERE rowid IN (SELECT value FROM json_each(?1))",
        [ids],
    )?;
    conn.execute(
        "INSERT INTO bookmarks_search (rowid, title, url, domain, description, notes, tags)
         SELECT * FROM bookmarks_search_source WHERE id IN (SELECT value FROM json_each(?1))",
        [ids],
    )?;
    conn.execute(
        "UPDATE bookmarks SET title_key = np_sort_key(title), site_key = np_site_key(domain)
         WHERE id IN (SELECT value FROM json_each(?1))",
        [ids],
    )
}

/// The query as words: each must appear somewhere in the bookmark, in any
/// order (NP-011). Long words go to the index, short ones are checked on
/// the rows the index has left.
fn search_terms(search: Option<&str>) -> (Option<String>, Vec<String>) {
    let mut indexed = Vec::new();
    let mut short = Vec::new();
    for word in search.unwrap_or("").split_whitespace() {
        if word.chars().count() >= TRIGRAM {
            indexed.push(format!("\"{}\"", without_yo(word).replace('"', "\"\"")));
        } else {
            short.push(word.to_string());
        }
    }
    ((!indexed.is_empty()).then(|| indexed.join(" AND ")), short)
}

/// Bookmarks whose tags contain a short word; tags are few, each is checked once.
const SHORT_IN_TAGS: &str = "SELECT bt.bookmark_id FROM bookmark_tags bt
    JOIN tags t ON t.id = bt.tag_id WHERE np_contains(?, t.name)";
/// A short word in the other fields of the index.
const SHORT_IN_FIELDS: &str = "np_contains(?, b.title, b.url, b.domain, b.description, b.notes)";

fn bookmark_row(row: &rusqlite::Row) -> Result<Bookmark> {
    Ok(Bookmark {
        id: row.get(0)?,
        url: row.get(1)?,
        title: row.get(2)?,
        description: row.get(3)?,
        image_url: row.get(4)?,
        favicon_url: row.get(5)?,
        domain: row.get(6)?,
        notes: row.get(7)?,
        is_favorite: row.get::<_, i32>(8)? != 0,
        collection_id: row.get(9)?,
        created_at: row.get(10)?,
        updated_at: row.get(11)?,
        tags: None,
        revision: row.get(12)?,
        triaged_at: row.get(13)?,
        deleted_at: row.get(14)?,
        source: row.get(15)?,
        // `hex(NULL)` is an empty text.
        title_key: Some(row.get::<_, String>(16)?).filter(|k| !k.is_empty()),
        site_key: Some(row.get::<_, String>(17)?).filter(|k| !k.is_empty()),
        source_name: row.get(18)?,
        reading_at: row.get(19)?,
        reading_progress: row.get(20)?,
        read_at: row.get(21)?,
        offline_at: row.get(22)?,
        site_name: row.get(23)?,
    })
}

/// The `WHERE` of a query over `bookmarks b`, its values, and the column the
/// list is ordered by: when a bookmark was saved, deleted in the trash, or its
/// place in Reading ([`READING_AT`]).
fn query_filter(query: &BookmarkQuery) -> (String, &'static str, Vec<rusqlite::types::Value>) {
    use rusqlite::types::Value;
    let (mut filter, at) = match query.only_trash {
        true => (
            String::from(" WHERE b.deleted_at IS NOT NULL"),
            "b.deleted_at",
        ),
        false if query.only_reading => (
            String::from(" WHERE b.deleted_at IS NULL AND b.reading_at IS NOT NULL"),
            READING_AT,
        ),
        false => (String::from(" WHERE b.deleted_at IS NULL"), "b.created_at"),
    };
    let mut values: Vec<Value> = Vec::new();
    if query.only_favorites {
        filter.push_str(" AND b.is_favorite = 1");
    }
    if query.only_inbox {
        filter.push_str(" AND b.triaged_at IS NULL");
    }
    match query.read {
        Some(true) => filter.push_str(" AND b.read_at IS NOT NULL"),
        Some(false) => filter.push_str(" AND b.read_at IS NULL"),
        None => {}
    }
    if query.only_feed {
        filter.push_str(" AND b.source = 'feed'");
    }
    if query.only_offline {
        // The few copies first, not a lookup on every row.
        filter.push_str(" AND b.id IN (SELECT bookmark_id FROM offline_copies)");
    }
    if let Some(id) = query.id {
        filter.push_str(" AND b.id = ?");
        values.push(id.into());
    }
    if let Some(collection) = query.collection_id {
        if query.only_collection {
            filter.push_str(" AND b.collection_id = ?");
        } else {
            // A parent shows its descendants' bookmarks too (2.19.0): the few
            // ids of the subtree first, then `idx_bookmarks_collection` per id.
            // UNION, not UNION ALL: a loop synced in meanwhile still ends.
            filter.push_str(
                " AND b.collection_id IN (WITH RECURSIVE subtree(id) AS (SELECT ?
                   UNION SELECT c.id FROM collections c JOIN subtree s ON c.parent_id = s.id)
                   SELECT id FROM subtree)",
            );
        }
        values.push(collection.into());
    }
    if let Some(domain) = &query.domain {
        filter.push_str(" AND b.domain = ?");
        values.push(domain.clone().into());
    }
    if let Some(tag) = &query.tag {
        // From the tag to its bookmarks (`idx_bookmark_tags_tag`, schema 7),
        // not a check on every row: a rare tag read 100 000 rows before.
        filter.push_str(
            " AND b.id IN (SELECT bt.bookmark_id FROM bookmark_tags bt
               WHERE bt.tag_id = (SELECT id FROM tags WHERE name = ?))",
        );
        values.push(tag.clone().into());
    }
    let (indexed, short) = search_terms(query.search.as_deref());
    let mut narrowed = indexed.is_some();
    if let Some(expression) = indexed {
        filter.push_str(
            " AND b.id IN (SELECT rowid FROM bookmarks_search WHERE bookmarks_search MATCH ?)",
        );
        values.push(expression.into());
    }
    for word in short {
        if narrowed {
            // Checked only on the rows the index has left.
            filter.push_str(&format!(
                " AND ({SHORT_IN_FIELDS} OR b.id IN ({SHORT_IN_TAGS}))"
            ));
        } else {
            // Without the index: one pass in table order collects the ids,
            // instead of reading rows one by one in list order.
            // The next short words are checked on the rows this one left
            // («东京 旅行», NP-090), not in a pass of their own.
            filter.push_str(&format!(
                " AND b.id IN (SELECT b.id FROM bookmarks b WHERE {SHORT_IN_FIELDS} UNION {SHORT_IN_TAGS})"
            ));
            narrowed = true;
        }
        values.extend([word.clone().into(), word.into()]);
    }
    (filter, at, values)
}

/// The key column of the orders by title and by site.
fn key_column(order: BookmarkSort) -> Option<&'static str> {
    match order {
        BookmarkSort::Title => Some("b.title_key"),
        BookmarkSort::Site => Some("b.site_key"),
        BookmarkSort::Newest | BookmarkSort::Oldest => None,
    }
}

/// `ORDER BY` of the list, `at` being its time column. Every order ends on
/// the id, so equal times and keys still give one order; each matches an
/// index (`idx_bookmarks_order`, `_inbox`, `_trash`, `_title`, `_site`).
fn order_by(order: BookmarkSort, at: &str) -> String {
    match key_column(order) {
        Some(key) => format!("{key}, b.created_at DESC, b.id DESC"),
        None if order == BookmarkSort::Oldest => format!("{at}, b.id"),
        None => format!("{at} DESC, b.id DESC"),
    }
}

/// The rows past `cursor` in that order, written so the index seeks to them.
fn after_cursor(
    order: BookmarkSort,
    at: &str,
    cursor: &PageCursor,
    values: &mut Vec<rusqlite::types::Value>,
) -> String {
    let place = [cursor.at.clone().into(), cursor.id.into()];
    match key_column(order) {
        Some(key) => {
            // `>=` gives the index a start; equal keys go on by time and id.
            let hex = cursor.key.clone().unwrap_or_default();
            values.extend([hex.clone().into(), hex.into()]);
            values.extend(place);
            format!(" AND {key} >= unhex(?) AND ({key} > unhex(?) OR (b.created_at, b.id) < (?, ?))")
        }
        None => {
            values.extend(place);
            let sign = if order == BookmarkSort::Oldest { ">" } else { "<" };
            format!(" AND ({at}, b.id) {sign} (?, ?)")
        }
    }
}

/// The orders by title and by site need the keys of every bookmark: a library
/// migrated to schema 7 gets them here if the interface has not set its
/// language yet (it does on start, `sorting::set_language`).
fn ensure_keys(conn: &Connection, order: BookmarkSort) -> Result<()> {
    if key_column(order).is_some() && crate::sorting::stored_language(conn).is_none() {
        crate::sorting::set_language(conn, crate::sorting::DEFAULT_LANGUAGE)?;
    }
    Ok(())
}

/// Every bookmark the query matches, in list order, without the page limit:
/// `Ctrl A` selects what is not loaded yet (NP-028). Ids only, read from the
/// order index alone, so 100 000 of them still answer quickly.
pub fn get_bookmark_ids(conn: &Connection, query: &BookmarkQuery) -> Result<Vec<i64>> {
    let order = query.order();
    ensure_keys(conn, order)?;
    let (filter, at, values) = query_filter(query);
    let ids = conn
        .prepare(&format!(
            "SELECT b.id FROM bookmarks b{filter} ORDER BY {}",
            order_by(order, at)
        ))?
        .query_map(rusqlite::params_from_iter(&values), |r| r.get(0))?
        .collect();
    ids
}

/// How many bookmarks a search finds in each filter of the browser's quick
/// search (NP-082): all, the inbox, favorites and per collection. One pass
/// over the matches; the trash is left out as in every list.
pub struct SearchCounts {
    pub all: i64,
    pub inbox: i64,
    pub favorites: i64,
    pub collections: Vec<(i64, i64)>,
}

pub fn search_counts(conn: &Connection, search: Option<&str>) -> Result<SearchCounts> {
    let query = BookmarkQuery {
        search: search.map(str::to_string),
        ..Default::default()
    };
    let (filter, _, values) = query_filter(&query);
    let (all, inbox, favorites) = conn.query_row(
        &format!(
            "SELECT count(*), COALESCE(sum(b.triaged_at IS NULL), 0), COALESCE(sum(b.is_favorite = 1), 0)
             FROM bookmarks b{filter}"
        ),
        rusqlite::params_from_iter(&values),
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
    )?;
    let collections = conn
        .prepare(&format!(
            "SELECT b.collection_id, count(*) FROM bookmarks b{filter} AND b.collection_id IS NOT NULL
             GROUP BY b.collection_id"
        ))?
        .query_map(rusqlite::params_from_iter(&values), |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<Result<Vec<_>>>()?;
    Ok(SearchCounts {
        all,
        inbox,
        favorites,
        collections,
    })
}

/// One page of the list in the query's order (newest first by default), with
/// the total for the whole query. The trash is ordered by when a bookmark
/// was deleted.
pub fn get_bookmarks(conn: &Connection, query: &BookmarkQuery) -> Result<BookmarkPage> {
    use rusqlite::types::Value;
    let order = query.order();
    ensure_keys(conn, order)?;
    let (filter, at, mut values) = query_filter(query);

    // The total and the date-group counts in one pass, first page only.
    let (total, since_counts) = match query.after {
        None => {
            let since = query.since.as_deref().unwrap_or_default();
            let columns: String = since
                .iter()
                .map(|_| format!(", COALESCE(sum({at} >= ?), 0)"))
                .collect();
            let mut counted: Vec<Value> = since.iter().map(|s| s.clone().into()).collect();
            counted.extend(values.iter().cloned());
            let row = conn.query_row(
                &format!("SELECT count(*){columns} FROM bookmarks b{filter}"),
                rusqlite::params_from_iter(&counted),
                |r| {
                    (0..=since.len())
                        .map(|i| r.get::<_, i64>(i))
                        .collect::<Result<Vec<_>>>()
                },
            )?;
            let total = row[0];
            (Some(total), query.since.as_ref().map(|_| row[1..].to_vec()))
        }
        Some(_) => (None, None),
    };

    let mut page_filter = filter;
    if let Some(after) = &query.after {
        // A row value, so the page starts by a seek in the order's index.
        page_filter.push_str(&after_cursor(order, at, after, &mut values));
    }
    let limit = query.limit.unwrap_or(PAGE_SIZE).clamp(1, MAX_PAGE_SIZE);
    // One more row than asked tells whether a next page exists.
    values.push(i64::from(limit + 1).into());
    let mut items = conn
        .prepare(&format!(
            "SELECT {BOOKMARK_COLUMNS} FROM bookmarks b{page_filter} ORDER BY {} LIMIT ?",
            order_by(order, at)
        ))?
        .query_map(rusqlite::params_from_iter(&values), bookmark_row)?
        .collect::<Result<Vec<_>>>()?;
    let next = (items.len() > limit as usize).then(|| {
        items.truncate(limit as usize);
        query.cursor_after(&items[items.len() - 1])
    });
    attach_tags(conn, &mut items)?;
    Ok(BookmarkPage {
        items,
        total,
        next,
        since_counts,
    })
}

/// Tags of a whole page in one query.
fn attach_tags(conn: &Connection, bookmarks: &mut [Bookmark]) -> Result<()> {
    let ids = id_list(&bookmarks.iter().map(|b| b.id).collect::<Vec<_>>())?;
    let mut tags = std::collections::HashMap::<i64, Vec<String>>::new();
    let mut statement = conn.prepare(
        "SELECT bt.bookmark_id, t.name FROM bookmark_tags bt JOIN tags t ON t.id = bt.tag_id
         WHERE bt.bookmark_id IN (SELECT value FROM json_each(?1))
         ORDER BY bt.bookmark_id, bt.tag_id",
    )?;
    let rows = statement.query_map([ids], |r| Ok((r.get::<_, i64>(0)?, r.get(1)?)))?;
    for row in rows {
        let (id, name) = row?;
        tags.entry(id).or_default().push(name);
    }
    for bookmark in bookmarks {
        bookmark.tags = Some(tags.remove(&bookmark.id).unwrap_or_default());
    }
    Ok(())
}

/// Builds the search index anew from the library, in one transaction.
/// Returns the number of bookmarks indexed.
pub fn rebuild_search(conn: &Connection) -> Result<i64> {
    let tx = conn.unchecked_transaction()?;
    tx.execute_batch(
        "INSERT INTO bookmarks_search (bookmarks_search) VALUES ('delete-all');
         INSERT INTO bookmarks_search (rowid, title, url, domain, description, notes, tags)
         SELECT * FROM bookmarks_search_source;",
    )?;
    let count = tx.query_row("SELECT count(*) FROM bookmarks", [], |r| r.get(0))?;
    tx.commit()?;
    Ok(count)
}

pub fn update_bookmark(
    conn: &Connection,
    id: i64,
    title: Option<String>,
    notes: Option<String>,
    is_favorite: Option<bool>,
    collection_id: Option<Option<i64>>,
    tags: Option<Vec<String>>,
) -> Result<Bookmark> {
    update_bookmark_with_description(conn, id, title, None, notes, is_favorite, collection_id, tags)
}

pub fn update_bookmark_with_description(
    conn: &Connection,
    id: i64,
    title: Option<String>,
    description: Option<String>,
    notes: Option<String>,
    is_favorite: Option<bool>,
    collection_id: Option<Option<i64>>,
    tags: Option<Vec<String>>,
) -> Result<Bookmark> {
    let tx = conn.unchecked_transaction()?;
    let conn = &*tx;
    let now = now();

    if let Some(t) = title {
        conn.execute(
            "UPDATE bookmarks SET title = ?1, updated_at = ?2 WHERE id = ?3",
            params![t, now, id],
        )?;
    }
    if let Some(d) = description {
        let trimmed = d.trim();
        let stored = if trimmed.is_empty() { None } else { Some(trimmed) };
        conn.execute(
            "UPDATE bookmarks SET description = ?1, updated_at = ?2 WHERE id = ?3",
            params![stored, now, id],
        )?;
    }
    if let Some(n) = notes {
        conn.execute(
            "UPDATE bookmarks SET notes = ?1, updated_at = ?2 WHERE id = ?3",
            params![n, now, id],
        )?;
    }
    if let Some(f) = is_favorite {
        conn.execute(
            "UPDATE bookmarks SET is_favorite = ?1, updated_at = ?2 WHERE id = ?3",
            params![if f { 1 } else { 0 }, now, id],
        )?;
    }
    if let Some(c_opt) = collection_id {
        conn.execute(
            "UPDATE bookmarks SET collection_id = ?1, updated_at = ?2 WHERE id = ?3",
            params![c_opt, now, id],
        )?;
    }

    if let Some(tag_list) = tags {
        set_tags(conn, id, &tag_list, &now)?;
    }

    // Any decision about a bookmark sorts it: it leaves the inbox (NP-021).
    conn.execute(
        "UPDATE bookmarks SET revision=revision+1,updated_at=?1,triaged_at=COALESCE(triaged_at,?1) WHERE id=?2",
        params![now, id],
    )?;
    let updated = get_bookmark_by_id(conn, id)?;
    tx.commit()?;
    Ok(updated)
}

/// What an AI assistant may change on a bookmark (NP-091).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AssistantChange {
    /// Adds these tags; the ones it has stay.
    Tag(Vec<String>),
    /// Into this collection.
    Move(i64),
    Favorite(bool),
}

/// An assistant's change, in one transaction. Unlike a change the person
/// makes, it is no decision: a bookmark in the inbox stays there for the
/// person to sort (Р-67). The trash is out of reach. A change that changes
/// nothing writes nothing and keeps the revision.
pub fn assistant_update(conn: &Connection, id: i64, change: &AssistantChange) -> Result<Bookmark> {
    let tx = conn.unchecked_transaction()?;
    let before = get_bookmark_by_id(&tx, id)?;
    if before.deleted_at.is_some() {
        return Err(rusqlite::Error::QueryReturnedNoRows);
    }
    let now = now();
    let changed = match change {
        AssistantChange::Tag(tags) => {
            let had = before.tags.clone().unwrap_or_default();
            let new: Vec<String> = tags
                .iter()
                .filter_map(|t| tag_name(t))
                .filter(|t| !had.contains(t))
                .collect();
            link_tags(&tx, id, &new, &now)?;
            !new.is_empty()
        }
        AssistantChange::Move(collection) => {
            tx.execute(
                "UPDATE bookmarks SET collection_id=?1 WHERE id=?2 AND collection_id IS NOT ?1",
                params![collection, id],
            )? > 0
        }
        AssistantChange::Favorite(favorite) => {
            tx.execute(
                "UPDATE bookmarks SET is_favorite=?1 WHERE id=?2 AND is_favorite<>?1",
                params![favorite, id],
            )? > 0
        }
    };
    if !changed {
        return Ok(before);
    }
    tx.execute(
        "UPDATE bookmarks SET revision=revision+1, updated_at=?1 WHERE id=?2",
        params![now, id],
    )?;
    let after = get_bookmark_by_id(&tx, id)?;
    tx.commit()?;
    Ok(after)
}

/// Who saved a bookmark over MCP (NP-091), next to `source = 'mcp'`.
pub fn set_source_name(conn: &Connection, id: i64, name: &str) -> Result<()> {
    conn.execute("UPDATE bookmarks SET source_name=?1 WHERE id=?2", params![name, id])?;
    Ok(())
}

/// The metadata read from `url` for a bookmark just saved. Written only while
/// the bookmark still has that address: the page took seconds to read, and
/// meanwhile the address may have been edited or the library replaced (the
/// same id is another bookmark then). When `revision` moved (e.g. Favorite or
/// Move during Inbox triage), `description` still fills in if empty, while a
/// non-empty user-edited description is never overwritten; the title fills in too while it is
/// still the address the link was saved under (a link pasted into the library is sorted at once,
/// before its page is read), and a title the person gave is never overwritten. A title that
/// equals the address counts as never given, as in `refresh_preview`: one set to the address on
/// purpose in those first seconds is replaced too.
pub fn enrich_bookmark(
    conn: &Connection,
    id: i64,
    url: &str,
    initial_revision: i64,
    meta: &crate::metadata::PageMetadata,
) -> Result<Option<Bookmark>> {
    let changed = conn.execute("UPDATE bookmarks SET
        title=CASE WHEN revision=?1 OR title='' OR title=url THEN COALESCE(?2,title) ELSE title END,
        description=CASE WHEN revision=?1 THEN COALESCE(?3,description) ELSE COALESCE(NULLIF(description,''),?3) END,
        image_url=COALESCE(?4,image_url),favicon_url=COALESCE(?5,favicon_url),
        site_name=COALESCE(?8,site_name),
        revision=revision+1,updated_at=?6 WHERE id=?7 AND url=?9",
        params![initial_revision,meta.title,meta.description,meta.image_url,meta.favicon_url,now(),id,meta.site_name,url])?;
    if changed == 0 {
        Ok(None)
    } else {
        get_bookmark_by_id(conn, id).map(Some)
    }
}

/// «Обновить превью» (NP-087): the picture, icon and site name of the page,
/// read again. A new one replaces the old, what was not found keeps what
/// there was; a bookmark saved before site names were read gets one here. Title
/// and description fill in only where empty: the person may have edited them.
/// The trash is left alone, and so is a bookmark whose address is no longer
/// `url`, the one the page was read from: edited, or another bookmark after a
/// restore, while the page was read.
pub fn refresh_preview(conn: &Connection, id: i64, url: &str, meta: &crate::metadata::PageMetadata) -> Result<Bookmark> {
    conn.execute(
        "UPDATE bookmarks SET image_url=COALESCE(?1,image_url), favicon_url=COALESCE(?2,favicon_url),
            site_name=COALESCE(?7,site_name),
            description=COALESCE(NULLIF(description,''),?3),
            title=CASE WHEN title='' OR title=url THEN COALESCE(?4,title) ELSE title END,
            revision=revision+1, updated_at=?5
         WHERE id=?6 AND url=?8 AND deleted_at IS NULL",
        params![meta.image_url, meta.favicon_url, meta.description, meta.title, now(), id, meta.site_name, url],
    )?;
    get_bookmark_by_id(conn, id)
}

/// Sends a bookmark to the trash (NP-022) in one UPDATE: it is there whole
/// or not at all. Note, tags, collection, star and inbox flag stay for a
/// restore. A bookmark already in the trash keeps its time there.
pub fn trash_bookmark(conn: &Connection, id: i64) -> Result<Bookmark> {
    conn.execute(
        "UPDATE bookmarks SET deleted_at=?1, updated_at=?1, revision=revision+1
         WHERE id=?2 AND deleted_at IS NULL",
        params![now(), id],
    )?;
    get_bookmark_by_id(conn, id)
}

/// Takes a bookmark out of the trash with everything it had. `to_inbox`
/// when a link from the trash is saved again: it waits for a decision anew
/// (Р-10, point 2).
pub fn restore_bookmark(conn: &Connection, id: i64, to_inbox: bool) -> Result<Bookmark> {
    conn.execute(
        "UPDATE bookmarks SET deleted_at=NULL, updated_at=?1, revision=revision+1,
                triaged_at=CASE WHEN ?3 THEN NULL ELSE triaged_at END
         WHERE id=?2 AND deleted_at IS NOT NULL",
        params![now(), id, to_inbox],
    )?;
    get_bookmark_by_id(conn, id)
}

/// What a bulk action does to every selected bookmark (NP-029, Р-27).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Bulk {
    /// Into a collection, or out of any.
    Move(Option<i64>),
    /// Adds one tag; the tags a bookmark has stay.
    Tag(String),
    /// Stars all of them, or takes the star off all.
    Favorite(bool),
    Trash,
    Restore,
    /// Into Reading or out of it (NP-121). Sent again, a read one starts
    /// over unread; taken out, it keeps its progress and read state.
    Reading(bool),
    /// Marked read (progress 1) or unread (from the start).
    Read(bool),
    /// Finished from the phone's reader: read to the end, so it moves to
    /// Reading's Read page and stays in Reading (owner, 20 October 2026);
    /// only bookmarks in Reading change.
    Finish,
}

/// `ids` as the JSON array `json_each` reads.
pub(crate) fn id_list(ids: &[i64]) -> Result<String> {
    serde_json::to_string(ids).map_err(|e| rusqlite::Error::ToSqlConversionFailure(Box::new(e)))
}

/// Applies `bulk` to those of `ids` that exist, in one transaction: all of
/// them or none. Only bookmarks whose fields change get a new revision; a
/// decision about one sorts it out of the inbox, like a single edit. The
/// trash is touched by «Восстановить» only. Returns how many of `ids` the
/// action applies to and the bookmarks it changed.
pub fn apply_bulk(conn: &Connection, ids: &[i64], bulk: &Bulk) -> Result<(usize, Vec<Bookmark>)> {
    let tx = conn.unchecked_transaction()?;
    let done = bulk_in(&tx, ids, bulk)?;
    tx.commit()?;
    Ok(done)
}

/// Whether every one of `ids` outside the trash has a star, and there is one:
/// the selection bar offers «Из избранного» then (NP-029).
pub fn all_favorite(conn: &Connection, ids: &[i64]) -> Result<bool> {
    conn.query_row(
        "SELECT COALESCE(SUM(NOT is_favorite), 1) = 0 FROM bookmarks
         WHERE id IN (SELECT value FROM json_each(?1)) AND deleted_at IS NULL",
        [id_list(ids)?],
        |r| r.get(0),
    )
}

/// The id the next collection gets: collections use AUTOINCREMENT, so a
/// deleted newest one is not reused. Its colour follows the id.
pub fn next_collection_id(conn: &Connection) -> Result<i64> {
    conn.query_row(
        "SELECT COALESCE((SELECT seq FROM sqlite_sequence WHERE name = 'collections'), 0) + 1",
        [],
        |r| r.get(0),
    )
}

/// «Новая коллекция из выбранного» (Р-27, point 3): the collection and the
/// move in one transaction, so a failure leaves no empty collection.
pub fn bulk_into_new_collection(
    conn: &Connection,
    ids: &[i64],
    name: &str,
) -> Result<(Collection, usize, Vec<Bookmark>)> {
    let tx = conn.unchecked_transaction()?;
    let collection = create_collection(&tx, name, None, None)?;
    let (count, changed) = bulk_in(&tx, ids, &Bulk::Move(Some(collection.id)))?;
    tx.commit()?;
    Ok((Collection { count: Some(count as i64), ..collection }, count, changed))
}

pub(crate) fn bulk_in(conn: &Connection, ids: &[i64], bulk: &Bulk) -> Result<(usize, Vec<Bookmark>)> {
    use rusqlite::types::Value;
    let now = now();
    let all = id_list(ids)?;
    let place = if *bulk == Bulk::Restore { "deleted_at IS NOT NULL" } else { "deleted_at IS NULL" };
    let count: i64 = conn.query_row(
        &format!("SELECT count(*) FROM bookmarks WHERE id IN (SELECT value FROM json_each(?1)) AND {place}"),
        [&all],
        |r| r.get(0),
    )?;
    // Which of them change, and what is written: `?2` is the value, `?3` the time.
    // A new tag is only looked up here and created below, once a bookmark
    // gets it: an action that changes nothing leaves no empty tag behind.
    let tag_name = match bulk {
        // A name with nothing visible in it tags nothing: the action applies to none.
        Bulk::Tag(name) => match tag_name(name) {
            None => return Ok((0, Vec::new())),
            clean => clean,
        },
        _ => None,
    };
    let tag: Option<i64> = match &tag_name {
        Some(name) => conn
            .query_row("SELECT id FROM tags WHERE name = ?1", [name], |r| r.get(0))
            .optional()?,
        None => None,
    };
    let sorts = "triaged_at=COALESCE(triaged_at,?3)";
    let (changes, set, value): (&str, String, Value) = match bulk {
        Bulk::Move(collection) => (
            "(collection_id IS NOT ?2 OR triaged_at IS NULL)",
            format!("collection_id=?2, {sorts}"),
            (*collection).into(),
        ),
        Bulk::Tag(_) => (
            "(triaged_at IS NULL OR NOT EXISTS (SELECT 1 FROM bookmark_tags bt WHERE bt.bookmark_id=bookmarks.id AND bt.tag_id=?2))",
            sorts.to_string(),
            tag.into(),
        ),
        Bulk::Favorite(on) => (
            "(is_favorite IS NOT ?2 OR triaged_at IS NULL)",
            format!("is_favorite=?2, {sorts}"),
            (*on).into(),
        ),
        // A bookmark keeps everything in the trash, as a single one does (Р-21).
        Bulk::Trash => ("?2 IS NULL", "deleted_at=?3".to_string(), Value::Null),
        Bulk::Restore => ("?2 IS NULL", "deleted_at=NULL".to_string(), Value::Null),
        // Reading is no decision: the inbox keeps a bookmark sent from it.
        Bulk::Reading(true) => (
            "?2 IS NULL AND reading_at IS NULL",
            "reading_at=?3, read_at=NULL, reading_progress=CASE WHEN read_at IS NULL THEN reading_progress ELSE 0 END".to_string(),
            Value::Null,
        ),
        Bulk::Reading(false) => ("?2 IS NULL AND reading_at IS NOT NULL", "reading_at=NULL".to_string(), Value::Null),
        Bulk::Read(true) => ("?2 IS NULL AND read_at IS NULL", "read_at=?3, reading_progress=1".to_string(), Value::Null),
        // Only what is in Reading and unread; it stays there, on the Read page.
        Bulk::Finish => (
            "?2 IS NULL AND reading_at IS NOT NULL AND read_at IS NULL",
            "read_at=?3, reading_progress=1".to_string(),
            Value::Null,
        ),
        Bulk::Read(false) => (
            "?2 IS NULL AND (read_at IS NOT NULL OR reading_progress > 0)",
            "read_at=NULL, reading_progress=0".to_string(),
            Value::Null,
        ),
    };
    let changing: Vec<i64> = conn
        .prepare(&format!(
            "SELECT id FROM bookmarks WHERE id IN (SELECT value FROM json_each(?1)) AND {place} AND {changes}"
        ))?
        .query_map(params![all, value], |r| r.get(0))?
        .collect::<Result<_>>()?;
    if changing.is_empty() {
        return Ok((count as usize, Vec::new()));
    }
    let list = id_list(&changing)?;
    if let Some(name) = &tag_name {
        let tag = tag_id(conn, name, &now)?;
        conn.execute(
            "INSERT INTO bookmark_tags (bookmark_id, tag_id) SELECT value, ?2 FROM json_each(?1) WHERE true
             ON CONFLICT DO NOTHING",
            params![list, tag],
        )?;
    }
    conn.execute(
        &format!(
            "UPDATE bookmarks SET {set}, updated_at=?3, revision=revision+1
             WHERE id IN (SELECT value FROM json_each(?1))"
        ),
        params![list, value, now],
    )?;
    Ok((count as usize, get_bookmarks_by_ids(conn, &changing)?))
}

/// Which bookmarks of the trash go for good.
pub enum Purge<'a> {
    /// «Удалить навсегда» on one bookmark.
    One(i64),
    /// «Удалить навсегда…» on the selection in the trash (NP-029).
    Some(&'a [i64]),
    /// The cleanup: deleted at this time or earlier.
    Before(&'a str),
    /// «Очистить корзину».
    All,
}

/// Final deletion (NP-023), only ever from the trash: a bookmark in the
/// library is never deleted at once. One transaction; the tombstone keeps
/// the `uid` and the time it went to the trash so a future sync can delete
/// the record on other devices (Р-10). Returns the `id` and revision of each.
pub fn purge_trash(conn: &Connection, which: Purge) -> Result<Vec<(i64, i64)>> {
    let (filter, value): (&str, rusqlite::types::Value) = match which {
        Purge::One(id) => ("id = ?1", id.into()),
        Purge::Some(ids) => ("id IN (SELECT value FROM json_each(?1))", id_list(ids)?.into()),
        Purge::Before(time) => ("deleted_at <= ?1", time.to_string().into()),
        Purge::All => ("?1 IS NULL", rusqlite::types::Value::Null),
    };
    let condition = format!("deleted_at IS NOT NULL AND {filter}");
    let tx = conn.unchecked_transaction()?;
    let gone = tx
        .prepare(&format!(
            "SELECT id, revision FROM bookmarks WHERE {condition}"
        ))?
        .query_map([&value], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<Result<Vec<_>>>()?;
    tx.execute(
        &format!(
            "INSERT OR REPLACE INTO tombstones (uid, kind, deleted_at, purged_at)
             SELECT uid, 'bookmark', deleted_at, ?2 FROM bookmarks WHERE {condition}"
        ),
        params![value, now()],
    )?;
    tx.execute(
        &format!("DELETE FROM bookmarks WHERE {condition}"),
        [&value],
    )?;
    tx.commit()?;
    // The rows went with the bookmarks; their folders go after the commit.
    crate::offline::forget(conn, gone.iter().map(|g| g.0));
    // Their pictures may be another bookmark's too: the picture cache's sweep decides (NP-146).
    if !gone.is_empty() {
        crate::thumbs::sweep_soon();
    }
    Ok(gone)
}

/// Collections nest at most this deep; the top level is 1 (2.19.0). Sync
/// may still bring a deeper tree: it is kept, the interface draws the
/// deeper levels at the third.
pub const MAX_DEPTH: usize = 3;

/// The colours of a collection (2.19.0): the names of the palette's tokens
/// (`--np-<name>`), so a theme decides how each looks.
pub const PALETTE: [&str; 5] = ["terracotta", "green", "ochre", "blue", "lilac"];

/// The Lucide icons a collection may have (2.19.0); any other icon is an emoji.
pub const ICONS: [&str; 40] = [
    "folder", "code", "palette", "book-open", "briefcase", "house", "heart", "star", "bookmark", "music",
    "film", "camera", "gamepad-2", "plane", "map-pin", "shopping-cart", "utensils", "coffee", "dumbbell",
    "graduation-cap", "flask-conical", "cpu", "wrench", "newspaper", "globe", "lightbulb", "pen-tool", "rocket",
    "leaf", "paw-print", "car", "wallet", "chart-line", "calendar", "users", "gift", "bot", "terminal", "cloud",
    "sun",
];

/// The most bytes an emoji icon takes; the interface caps the field the same (2.19.0).
pub const EMOJI_BYTES: usize = 16;

/// A character an emoji starts with: the blocks that hold every
/// `Extended_Pictographic` one and the regional indicators of flags. std
/// has no Unicode properties; a little wider than the interface's
/// `\p{Extended_Pictographic}` so whatever it saves passes here (2.19.0).
fn emoji_base(c: char) -> bool {
    matches!(c as u32,
        0xA9 | 0xAE | 0x203C | 0x2049 | 0x2122 | 0x2139 | 0x2194..=0x21AA | 0x231A..=0x23FA | 0x24C2
        | 0x25AA..=0x25FE | 0x2600..=0x27BF | 0x2934..=0x2935 | 0x2B05..=0x2B55 | 0x3030 | 0x303D | 0x3297 | 0x3299
        | 0x1F000..=0x1FAFF | 0x1FC00..=0x1FFFD)
}

/// An icon of [`ICONS`], or an emoji: emoji characters with the joiner,
/// VS16 and keycap between them, at most [`EMOJI_BYTES`] (2.19.0). Letters
/// are refused: the field writes on every key, and «Р» of a Cyrillic word
/// is no icon.
pub fn valid_icon(icon: &str) -> bool {
    let joiner = |c: char| matches!(c, '\u{200D}' | '\u{FE0F}' | '\u{20E3}');
    ICONS.contains(&icon)
        || (icon.len() <= EMOJI_BYTES
            && icon.chars().next().is_some_and(emoji_base)
            && icon.chars().all(|c| emoji_base(c) || joiner(c)))
}

/// Why a change of the collections was refused (2.19.0).
#[derive(Debug)]
pub enum CollectionError {
    Sql(rusqlite::Error),
    /// The collection, its new parent or the sibling to land before is not there.
    NotFound,
    /// Into itself or into one of its own descendants.
    Cycle,
    /// The tree would be deeper than [`MAX_DEPTH`].
    TooDeep,
    /// `before` is not a child of the new parent.
    NotASibling,
    EmptyName,
    /// Another collection has the name, in any case.
    NameTaken,
    /// A colour outside [`PALETTE`] or an icon [`valid_icon`] refuses.
    InvalidStyle,
}

impl From<rusqlite::Error> for CollectionError {
    fn from(e: rusqlite::Error) -> Self {
        CollectionError::Sql(e)
    }
}

impl std::fmt::Display for CollectionError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            CollectionError::Sql(e) => write!(f, "{e}"),
            CollectionError::NotFound => write!(f, "The collection no longer exists"),
            CollectionError::Cycle => write!(f, "A collection cannot go inside itself"),
            CollectionError::TooDeep => write!(f, "Collections nest at most {MAX_DEPTH} levels deep"),
            CollectionError::NotASibling => write!(f, "The collection to land before is elsewhere"),
            CollectionError::EmptyName => write!(f, "Enter a collection name"),
            CollectionError::NameTaken => write!(f, "Another collection has this name"),
            CollectionError::InvalidStyle => write!(f, "Not a colour or icon of a collection"),
        }
    }
}

/// Siblings in the sidebar's order (NP-114): where the person put them,
/// then those never moved by name in the language of the sort keys.
const SIBLING_ORDER: &str = "position_key IS NULL, position_key, np_sort_key(name), id";

/// Every collection's parent: the checks of a move and of a new collection.
struct Forest(HashMap<i64, Option<i64>>);

impl Forest {
    fn load(conn: &Connection) -> Result<Forest> {
        conn.prepare("SELECT id, parent_id FROM collections")?
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
            .collect::<Result<_>>()
            .map(Forest)
    }

    fn contains(&self, id: i64) -> bool {
        self.0.contains_key(&id)
    }

    /// `id` and its ancestors, nearest first; a loop synced in ends it.
    fn line(&self, id: i64) -> Vec<i64> {
        let mut line = Vec::new();
        let mut at = Some(id);
        while let Some(x) = at.filter(|x| self.contains(*x) && !line.contains(x)) {
            line.push(x);
            at = self.0[&x];
        }
        line
    }

    /// 1 at the top level.
    fn depth(&self, id: i64) -> usize {
        self.line(id).len()
    }

    /// The levels of `id`'s subtree, itself included: 1 without children.
    fn height(&self, id: i64) -> usize {
        self.0
            .keys()
            .filter_map(|&x| self.line(x).iter().position(|&a| a == id).map(|at| at + 1))
            .max()
            .unwrap_or(1)
    }
}

/// The rows in tree order (2.19.0): each collection, then its children in
/// the sidebar's order, depth-first. `rows` come in [`SIBLING_ORDER`]. A
/// collection whose parent is missing, or that a loop synced in cuts off,
/// is listed at the top level.
fn pre_order<T>(rows: Vec<T>, id: impl Fn(&T) -> i64, parent: impl Fn(&T) -> Option<i64>) -> Vec<T> {
    let ids: std::collections::HashSet<i64> = rows.iter().map(&id).collect();
    let mut children: HashMap<Option<i64>, Vec<usize>> = HashMap::new();
    for (at, row) in rows.iter().enumerate() {
        let up = parent(row).filter(|p| ids.contains(p) && *p != id(row));
        children.entry(up).or_default().push(at);
    }
    let mut order = Vec::with_capacity(rows.len());
    let mut seen = vec![false; rows.len()];
    let roots: Vec<usize> = children.get(&None).cloned().unwrap_or_default();
    // Then whatever the roots did not reach: a loop.
    for start in roots.into_iter().chain(0..rows.len()) {
        let mut stack = vec![start];
        while let Some(at) = stack.pop() {
            if std::mem::replace(&mut seen[at], true) {
                continue;
            }
            order.push(at);
            if let Some(kids) = children.get(&Some(id(&rows[at]))) {
                stack.extend(kids.iter().rev().filter(|&&k| !seen[k]));
            }
        }
    }
    let mut rows: Vec<Option<T>> = rows.into_iter().map(Some).collect();
    order.into_iter().filter_map(|at| rows[at].take()).collect()
}

/// In the sidebar's order (NP-114), as a tree (2.19.0): each collection
/// followed by its children, depth-first; siblings where the person put
/// them, then those never moved by name in the language of the sort keys.
/// The place is a fractional key among siblings since schema 15 (Р-68);
/// `position` is the rank among the placed siblings. `count` is the
/// collection's own bookmarks.
pub fn get_collections(conn: &Connection) -> Result<Vec<Collection>> {
    // [`SIBLING_ORDER`] with the table named: `id` is the bookmarks' too.
    let mut stmt = conn.prepare(
        "SELECT c.id, c.name, c.color, c.icon, c.created_at, COUNT(b.id) as count, c.position_key IS NOT NULL, c.parent_id
         FROM collections c
         LEFT JOIN bookmarks b ON c.id = b.collection_id AND b.deleted_at IS NULL
         GROUP BY c.id
         ORDER BY c.position_key IS NULL, c.position_key, np_sort_key(c.name), c.id",
    )?;
    let rows = stmt
        .query_map([], |row| {
            Ok(Collection {
                id: row.get(0)?,
                name: row.get(1)?,
                color: row.get(2)?,
                icon: row.get(3)?,
                created_at: row.get(4)?,
                count: Some(row.get(5)?),
                position: row.get::<_, bool>(6)?.then_some(0),
                parent_id: row.get(7)?,
            })
        })?
        .collect::<Result<Vec<_>>>()?;
    let mut placed: HashMap<Option<i64>, i64> = HashMap::new();
    let mut cols = pre_order(rows, |c| c.id, |c| c.parent_id);
    for collection in &mut cols {
        if collection.position.is_some() {
            let rank = placed.entry(collection.parent_id).or_default();
            collection.position = Some(*rank);
            *rank += 1;
        }
    }
    Ok(cols)
}

/// The ids of a collection's subtree in tree order, itself first; empty
/// for an unknown id (2.19.0). The bookmarks a parent shows, a list made
/// from it.
pub fn collection_subtree(conn: &Connection, id: i64) -> Result<Vec<i64>> {
    let rows: Vec<(i64, Option<i64>)> = conn
        .prepare(&format!("SELECT id, parent_id FROM collections ORDER BY {SIBLING_ORDER}"))?
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<Result<_>>()?;
    let forest = Forest(rows.iter().copied().collect());
    Ok(pre_order(rows, |r| r.0, |r| r.1)
        .into_iter()
        .map(|r| r.0)
        .filter(|&x| forest.line(x).contains(&id))
        .collect())
}

/// The names from the top level down to the collection, itself last
/// ("Work", "Docs"); empty for an unknown id (2.19.0). The import names
/// what it made with them joined by "/".
pub fn collection_path(conn: &Connection, id: i64) -> Result<Vec<String>> {
    let names: HashMap<i64, String> = conn
        .prepare("SELECT id, name FROM collections")?
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<Result<_>>()?;
    let forest = Forest::load(conn)?;
    Ok(forest.line(id).iter().rev().filter_map(|x| names.get(x).cloned()).collect())
}

/// Whether another collection than `except` has the name, in any case.
fn name_taken(conn: &Connection, name: &str, except: Option<i64>) -> Result<bool> {
    let wanted = name.to_lowercase();
    let names: Vec<(i64, String)> = conn
        .prepare("SELECT id, name FROM collections")?
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<Result<_>>()?;
    Ok(names.iter().any(|(id, n)| Some(*id) != except && n.to_lowercase() == wanted))
}

/// A colour of [`PALETTE`] and a [`valid_icon`], or none for either.
fn check_style(color: Option<&str>, icon: Option<&str>) -> std::result::Result<(), CollectionError> {
    match (color.is_none_or(|c| PALETTE.contains(&c)), icon.is_none_or(valid_icon)) {
        (true, true) => Ok(()),
        _ => Err(CollectionError::InvalidStyle),
    }
}

/// A new collection at the top level, unchecked: the import, a list and
/// the starters name theirs themselves. The interface's own goes through
/// [`create_collection_in`].
pub fn create_collection(
    conn: &Connection,
    name: &str,
    color: Option<&str>,
    icon: Option<&str>,
) -> Result<Collection> {
    insert_collection(conn, name, None, color, icon)
}

/// The same inside `parent`, unchecked: the import of a browser's folders
/// names and places its own (2.19.0).
pub(crate) fn create_collection_under(
    conn: &Connection,
    name: &str,
    parent: Option<i64>,
    color: Option<&str>,
    icon: Option<&str>,
) -> Result<Collection> {
    insert_collection(conn, name, parent, color, icon)
}

/// «New collection», at the top level or inside `parent` (2.19.0): the
/// name trimmed, not empty, not another collection's in any case; no
/// deeper than [`MAX_DEPTH`].
pub fn create_collection_in(
    conn: &Connection,
    name: &str,
    parent: Option<i64>,
    color: Option<&str>,
    icon: Option<&str>,
) -> std::result::Result<Collection, CollectionError> {
    let name = name.trim();
    if name.is_empty() {
        return Err(CollectionError::EmptyName);
    }
    check_style(color, icon)?;
    let tx = conn.unchecked_transaction()?;
    if name_taken(&tx, name, None)? {
        return Err(CollectionError::NameTaken);
    }
    if let Some(parent) = parent {
        let forest = Forest::load(&tx)?;
        if !forest.contains(parent) {
            return Err(CollectionError::NotFound);
        }
        if forest.depth(parent) + 1 > MAX_DEPTH {
            return Err(CollectionError::TooDeep);
        }
    }
    let made = insert_collection(&tx, name, parent, color, icon)?;
    tx.commit()?;
    Ok(made)
}

fn insert_collection(
    conn: &Connection,
    name: &str,
    parent: Option<i64>,
    color: Option<&str>,
    icon: Option<&str>,
) -> Result<Collection> {
    let now = now();
    // After the moved siblings: a new collection appears at the end of its
    // parent (NP-114). Among siblings never ordered by hand it has no key
    // and goes by its name.
    let (last, placed): (Option<String>, i64) = conn.query_row(
        "SELECT max(position_key), count(position_key) FROM collections WHERE parent_id IS ?1",
        [parent],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    let key = last.map(|last| match crate::position_keys::valid(&last) {
        true => crate::position_keys::between(Some(&last), None),
        // Another device's key of another form: still after it.
        false => format!("{last}V"),
    });
    conn.execute(
        "INSERT INTO collections (uid, name, color, icon, created_at, position_key, parent_id)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![new_uid(), name, color, icon, now, key, parent],
    )?;
    let id = conn.last_insert_rowid();
    Ok(Collection {
        id,
        name: name.to_string(),
        color: color.map(|s| s.to_string()),
        icon: icon.map(|s| s.to_string()),
        count: Some(0),
        created_at: now,
        position: key.map(|_| placed),
        parent_id: parent,
    })
}

/// A drag in the sidebar, `Alt ← → ↑ ↓` or «Move to» (2.19.0): `id` goes
/// into `parent` (none: the top level), before its child `before` (none:
/// after the last). Refused: an unknown collection, a parent inside the
/// moved one, a tree deeper than [`MAX_DEPTH`], a `before` elsewhere.
/// Only the moved collection is written, its parent and a key between its
/// new neighbours (Р-68), so two devices that move different collections
/// both keep their move. Siblings never ordered by hand have no keys to go
/// between: the first move among them gives each one a key.
pub fn move_collection(
    conn: &Connection,
    id: i64,
    parent: Option<i64>,
    before: Option<i64>,
) -> std::result::Result<(), CollectionError> {
    use crate::position_keys::{between, reorder, valid};
    let tx = conn.unchecked_transaction()?;
    let forest = Forest::load(&tx)?;
    if !forest.contains(id) || parent.is_some_and(|p| !forest.contains(p)) {
        return Err(CollectionError::NotFound);
    }
    if parent.is_some_and(|p| forest.line(p).contains(&id)) {
        return Err(CollectionError::Cycle);
    }
    // A tree synced or restored deeper than the limit still moves where it
    // gets no deeper than it is: out, up, among its siblings.
    let deep = parent.map_or(0, |p| forest.depth(p)) + forest.height(id);
    if deep > MAX_DEPTH && deep > forest.depth(id) - 1 + forest.height(id) {
        return Err(CollectionError::TooDeep);
    }
    let mut siblings: Vec<(i64, Option<String>)> = tx
        .prepare(&format!("SELECT id, position_key FROM collections WHERE parent_id IS ?1 ORDER BY {SIBLING_ORDER}"))?
        .query_map([parent], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<Result<_>>()?;
    let was = siblings.iter().position(|s| s.0 == id);
    if let Some(at) = was {
        siblings.remove(at);
    }
    let at = match before {
        None => siblings.len(),
        Some(before) => siblings.iter().position(|s| s.0 == before).ok_or(CollectionError::NotASibling)?,
    };
    if was == Some(at) {
        return Ok(());
    }
    // Between the neighbours' keys; an unplaced next one follows all placed.
    let key = |at: usize| siblings.get(at).and_then(|s| s.1.as_deref());
    let lo = match at.checked_sub(1) {
        None => Some(None),
        Some(prev) => key(prev).filter(|k| valid(k)).map(Some),
    };
    let hi = key(at);
    let fits = match (lo, hi) {
        (Some(lo), None) => Some((lo, None)),
        (Some(lo), Some(hi)) if valid(hi) && lo.is_none_or(|lo| lo < hi) => Some((lo, Some(hi))),
        _ => None,
    };
    match fits {
        Some((lo, hi)) => {
            tx.execute(
                "UPDATE collections SET parent_id = ?1, position_key = ?2 WHERE id = ?3",
                params![parent, between(lo, hi), id],
            )?;
        }
        None => {
            tx.execute("UPDATE collections SET parent_id = ?1 WHERE id = ?2", params![parent, id])?;
            siblings.insert(at, (id, None));
            let current: Vec<Option<&str>> = siblings.iter().map(|s| s.1.as_deref()).collect();
            let mut place = tx.prepare("UPDATE collections SET position_key = ?1 WHERE id = ?2")?;
            for (i, key) in reorder(&current) {
                place.execute(params![key, siblings[i].0])?;
            }
        }
    }
    tx.commit()?;
    Ok(())
}

/// «Rename» (2.19.0): the name trimmed, not empty, not another
/// collection's in any case.
pub fn rename_collection(conn: &Connection, id: i64, name: &str) -> std::result::Result<(), CollectionError> {
    let name = name.trim();
    if name.is_empty() {
        return Err(CollectionError::EmptyName);
    }
    let tx = conn.unchecked_transaction()?;
    if name_taken(&tx, name, Some(id))? {
        return Err(CollectionError::NameTaken);
    }
    if tx.execute("UPDATE collections SET name = ?1 WHERE id = ?2", params![name, id])? == 0 {
        return Err(CollectionError::NotFound);
    }
    tx.commit()?;
    Ok(())
}

/// «Icon and colour» (2.19.0): a colour of [`PALETTE`] and an icon
/// [`valid_icon`] takes; none for either: by id, a dot.
pub fn set_collection_style(
    conn: &Connection,
    id: i64,
    color: Option<&str>,
    icon: Option<&str>,
) -> std::result::Result<(), CollectionError> {
    check_style(color, icon)?;
    if conn.execute("UPDATE collections SET color = ?1, icon = ?2 WHERE id = ?3", params![color, icon, id])? == 0 {
        return Err(CollectionError::NotFound);
    }
    Ok(())
}

/// Colour and icon of each starter collection, in the order of their names.
const STARTERS: [(&str, &str); 3] = [
    ("blue", "code"),
    ("terracotta", "palette"),
    ("green", "book-open"),
];

/// A new library waits for its first collections (`starter_collections` in
/// `app_settings`, NP-085): the interface names them in its language. Only
/// once — deleted ones never come back, older libraries never get them.
pub fn create_starter_collections(conn: &Connection, names: &[String]) -> Result<Vec<Collection>> {
    create_starter_library(conn, names, &[]).map(|made| made.collections)
}

/// A link of the starter set (NP-117), named by the interface in its language.
#[derive(Debug, Clone, Deserialize, TS)]
#[ts(export)]
pub struct StarterLink {
    pub url: String,
    pub title: String,
    pub description: String,
}

/// What a new library got on its first open; empty for any other library.
#[derive(Serialize, TS)]
#[ts(export)]
pub struct StarterLibrary {
    pub collections: Vec<Collection>,
    /// The starter links in the inbox, the first of the set first.
    pub links: Vec<Bookmark>,
}

/// The `uid`s of the starter links in `app_settings`, as a JSON array: triage
/// says «from Koona Pin» instead of «added by hand» (NP-117).
const STARTER_LINKS: &str = "starter_links";

/// The starter collections and links of a new library in one transaction, by
/// the same mark as [`create_starter_collections`]. The links wait in the
/// inbox with the set's titles and descriptions, the first of the set the
/// newest; a link that is not HTTP(S) or already saved is left out.
pub fn create_starter_library(conn: &Connection, names: &[String], links: &[StarterLink]) -> Result<StarterLibrary> {
    let tx = conn.unchecked_transaction()?;
    if tx.execute("DELETE FROM app_settings WHERE key = 'starter_collections'", [])? == 0 {
        return Ok(StarterLibrary { collections: Vec::new(), links: Vec::new() });
    }
    let collections = STARTERS
        .iter()
        .zip(names)
        .filter(|(_, name)| !name.trim().is_empty())
        .map(|((color, icon), name)| create_collection(&tx, name.trim(), Some(color), Some(icon)))
        .collect::<Result<Vec<_>>>()?;
    let mut made = Vec::new();
    // Newest first in the list: the last of the set is saved first.
    for link in links.iter().rev() {
        let Ok(url) = crate::capture::validate_url(&link.url) else { continue };
        let exists = tx
            .query_row("SELECT 1 FROM bookmarks WHERE url=?1", [&url], |_| Ok(()))
            .optional()?
            .is_some();
        let title = link.title.trim();
        if exists || title.is_empty() {
            continue;
        }
        let description = Some(link.description.trim()).filter(|d| !d.is_empty());
        let domain = crate::metadata::extract_domain(&url);
        made.push(insert_or_update_bookmark(&tx, &url, title, description, None, None, &domain, None, None, Source::App)?);
    }
    made.reverse();
    let uids = made
        .iter()
        .map(|b| tx.query_row("SELECT uid FROM bookmarks WHERE id=?1", [b.id], |r| r.get::<_, String>(0)))
        .collect::<Result<Vec<_>>>()?;
    if !uids.is_empty() {
        set_setting(&tx, STARTER_LINKS, &serde_json::to_string(&uids).unwrap_or_default())?;
    }
    tx.commit()?;
    Ok(StarterLibrary { collections, links: made })
}

/// The ids of the starter links still in the library (NP-117).
pub fn starter_link_ids(conn: &Connection) -> Result<Vec<i64>> {
    let Some(uids) = setting(conn, STARTER_LINKS).optional()? else {
        return Ok(Vec::new());
    };
    conn.prepare("SELECT id FROM bookmarks WHERE uid IN (SELECT value FROM json_each(?1)) ORDER BY id")?
        .query_map([uids], |r| r.get(0))?
        .collect()
}

/// Bookmarks stay in the library without a collection. Its children move
/// up to its parent, with everything inside them, and take its place among
/// the siblings, keys between its neighbours' (2.19.0); among siblings
/// never ordered by hand they go by name.
pub fn delete_collection(conn: &Connection, id: i64) -> Result<()> {
    use crate::position_keys::{reorder, spread, valid};
    let tx = conn.unchecked_transaction()?;
    let now = now();
    let place: Option<(Option<i64>, Option<String>)> = tx
        .query_row("SELECT parent_id, position_key FROM collections WHERE id = ?1", [id], |r| Ok((r.get(0)?, r.get(1)?)))
        .optional()?;
    let children: Vec<(i64, Option<String>)> = tx
        .prepare(&format!("SELECT id, position_key FROM collections WHERE parent_id = ?1 ORDER BY {SIBLING_ORDER}"))?
        .query_map([id], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<Result<_>>()?;
    if let (Some((parent, key)), false) = (place, children.is_empty()) {
        let others: Vec<String> = tx
            .prepare("SELECT position_key FROM collections WHERE parent_id IS ?1 AND id <> ?2 AND position_key IS NOT NULL")?
            .query_map(params![parent, id], |r| r.get(0))?
            .collect::<Result<Vec<String>>>()?
            .into_iter()
            .filter(|k| valid(k))
            .collect();
        let keys: Vec<Option<String>> = match key.filter(|k| valid(k)) {
            Some(key) => {
                let lo = others.iter().filter(|k| **k < key).max();
                let hi = others.iter().filter(|k| **k > key).min();
                spread(lo.map(String::as_str), hi.map(String::as_str), children.len()).into_iter().map(Some).collect()
            }
            // An unplaced parent stands among its unplaced siblings by name.
            // Children the person ordered take its spot there in that order:
            // the siblings get keys where they need them, as on a first move
            // among them (2.19.0). Unordered children join the unplaced
            // siblings by name, and nobody else is written.
            None if children.iter().any(|c| c.1.as_deref().is_some_and(valid)) => {
                let siblings: Vec<(i64, Option<String>)> = tx
                    .prepare(&format!("SELECT id, position_key FROM collections WHERE parent_id IS ?1 ORDER BY {SIBLING_ORDER}"))?
                    .query_map([parent], |r| Ok((r.get(0)?, r.get(1)?)))?
                    .collect::<Result<_>>()?;
                let mut order: Vec<(i64, Option<String>, bool)> = Vec::with_capacity(siblings.len() + children.len());
                for (sibling, key) in siblings {
                    match sibling == id {
                        true => order.extend(children.iter().map(|c| (c.0, None, true))),
                        false => order.push((sibling, key, false)),
                    }
                }
                let current: Vec<Option<&str>> = order.iter().map(|s| s.1.as_deref()).collect();
                let mut keys: HashMap<usize, String> = reorder(&current).into_iter().collect();
                let mut place = tx.prepare("UPDATE collections SET position_key = ?1 WHERE id = ?2")?;
                for (at, (sibling, ..)) in order.iter().enumerate().filter(|(_, s)| !s.2) {
                    if let Some(key) = keys.remove(&at) {
                        place.execute(params![key, sibling])?;
                    }
                }
                order.iter().enumerate().filter(|(_, s)| s.2).map(|(at, _)| keys.remove(&at)).collect()
            }
            None => vec![None; children.len()],
        };
        let mut up = tx.prepare("UPDATE collections SET parent_id = ?1, position_key = ?2 WHERE id = ?3")?;
        for ((child, _), key) in children.iter().zip(keys) {
            up.execute(params![parent, key, child])?;
        }
    }
    tx.execute(
        "UPDATE bookmarks SET collection_id=NULL,revision=revision+1,updated_at=?1 WHERE collection_id=?2",
        params![now, id],
    )?;
    tx.execute(
        "INSERT OR REPLACE INTO tombstones (uid, kind, deleted_at, purged_at)
         SELECT uid, 'collection', ?1, ?1 FROM collections WHERE id = ?2",
        params![now, id],
    )?;
    tx.execute("DELETE FROM collections WHERE id = ?1", params![id])?;
    tx.commit()
}

/// Tags in use outside the trash, most used first. Every link is counted
/// from the tag index and the few in the trash are taken off, instead of
/// looking up each linked bookmark: 54 ms on 100 000 bookmarks before
/// schema 7, and the sidebar asks after every change.
pub fn get_tags(conn: &Connection) -> Result<Vec<Tag>> {
    let mut stmt = conn.prepare(
        "SELECT t.id, t.name, l.n - COALESCE(d.n, 0) AS count
         FROM tags t
         JOIN (SELECT tag_id, count(*) AS n FROM bookmark_tags GROUP BY tag_id) l ON l.tag_id = t.id
         -- CROSS JOIN keeps the trash outside: SQLite would start from every link.
         LEFT JOIN (SELECT bt.tag_id, count(*) AS n FROM bookmarks b
                    CROSS JOIN bookmark_tags bt ON bt.bookmark_id = b.id
                    WHERE b.deleted_at IS NOT NULL GROUP BY bt.tag_id) d ON d.tag_id = t.id
         WHERE count > 0
         ORDER BY count DESC, t.name ASC",
    )?;

    let rows = stmt.query_map([], |row| {
        Ok(Tag {
            id: row.get(0)?,
            name: row.get(1)?,
            count: Some(row.get(2)?),
        })
    })?;

    let mut tags = Vec::new();
    for r in rows {
        tags.push(r?);
    }
    Ok(tags)
}

/// The collection triage offers under key 1 (NP-026, Р-25), and why.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[ts(export)]
pub struct Suggestion {
    pub collection_id: i64,
    /// Other bookmarks of the site in that collection.
    pub count: i64,
    /// Other bookmarks of the site in any collection.
    pub filed: i64,
}

/// Fewer bookmarks of a site in one collection suggest nothing.
pub const SUGGEST_AT_LEAST: i64 = 2;

/// Where the other bookmarks of the same site (exact domain, outside the
/// trash) mostly lie: a collection holding at least two of them and more
/// than half of those filed anywhere. A tie or too little data suggests
/// nothing. Only reads: nothing changes until the user chooses.
pub fn suggest_collection(conn: &Connection, id: i64) -> Result<Option<Suggestion>> {
    let counts = conn
        .prepare(
            "SELECT o.collection_id, count(*) FROM bookmarks b
             JOIN bookmarks o ON o.domain = b.domain AND o.id <> b.id
                 AND o.deleted_at IS NULL AND o.collection_id IS NOT NULL
             WHERE b.id = ?1
             GROUP BY o.collection_id ORDER BY count(*) DESC, o.collection_id",
        )?
        .query_map([id], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?)))?
        .collect::<Result<Vec<_>>>()?;
    let filed: i64 = counts.iter().map(|(_, n)| n).sum();
    Ok(counts.first().and_then(|&(collection_id, count)| {
        (count >= SUGGEST_AT_LEAST && count * 2 > filed).then_some(Suggestion {
            collection_id,
            count,
            filed,
        })
    }))
}

pub fn get_domains(conn: &Connection) -> Result<Vec<DomainCount>> {
    let mut stmt = conn.prepare(
        "SELECT domain, COUNT(id) as count
         FROM bookmarks
         WHERE deleted_at IS NULL
         GROUP BY domain
         ORDER BY count DESC",
    )?;

    let rows = stmt.query_map([], |row| {
        Ok(DomainCount {
            domain: row.get(0)?,
            count: row.get(1)?,
        })
    })?;

    let mut domains = Vec::new();
    for r in rows {
        domains.push(r?);
    }
    Ok(domains)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(desktop)]
    #[test]
    fn the_library_lives_in_the_brand_folder() {
        // Р-56, and Р-9: the folder never changes after the first public installer.
        if std::env::var_os(DATA_DIR_ENV).is_some() {
            return;
        }
        let data = dirs::data_dir().unwrap();
        assert_eq!(db_path(), data.join("Koona").join("Pin").join("koonapin.db"));
    }

    #[test]
    fn bookmarks_are_found_by_the_uids_sync_names_them_by() {
        let conn = setup_test_db();
        let bookmark = insert_or_update_bookmark(&conn, "https://example.com/uid", "By uid", None, None, None, "example.com", None, None, Source::App).unwrap();
        let uid: String = conn.query_row("SELECT uid FROM bookmarks WHERE id = ?1", [bookmark.id], |r| r.get(0)).unwrap();
        let found = get_bookmarks_by_uids(&conn, &[uid, "no-such-uid".into()]).unwrap();
        assert_eq!(found.iter().map(|b| b.title.as_str()).collect::<Vec<_>>(), ["By uid"]);
        assert!(get_bookmarks_by_uids(&conn, &[]).unwrap().is_empty());
        // The trash is a flag on the row: a trashed bookmark is not offered to edit.
        let uid: String = conn.query_row("SELECT uid FROM bookmarks WHERE id = ?1", [bookmark.id], |r| r.get(0)).unwrap();
        trash_bookmark(&conn, bookmark.id).unwrap();
        assert!(get_bookmarks_by_uids(&conn, &[uid]).unwrap().is_empty());
    }

    #[test]
    fn collection_patch_keeps_clears_and_rolls_back_on_write_error() {
        let conn = setup_test_db();
        conn.execute_batch("PRAGMA foreign_keys=ON;").unwrap();
        let bookmark = insert_or_update_bookmark(
            &conn,
            "https://example.com/patch",
            "Original",
            None,
            None,
            None,
            "example.com",
            Some(1),
            None,
            Source::App,
        )
        .unwrap();
        let kept = update_bookmark(
            &conn,
            bookmark.id,
            None,
            Some("Note".into()),
            None,
            None,
            None,
        )
        .unwrap();
        assert_eq!(kept.collection_id, Some(1));
        let cleared =
            update_bookmark(&conn, bookmark.id, None, None, None, Some(None), None).unwrap();
        assert_eq!(cleared.collection_id, None);
        assert!(update_bookmark(
            &conn,
            bookmark.id,
            Some("Must roll back".into()),
            None,
            None,
            Some(Some(9999)),
            None
        )
        .is_err());
        let after = get_bookmark_by_id(&conn, bookmark.id).unwrap();
        assert_eq!(after.title, "Original");
        assert_eq!(after.revision, cleared.revision);
    }

    #[test]
    fn equal_timestamps_have_deterministic_order() {
        let conn = setup_test_db();
        let first = insert_or_update_bookmark(
            &conn,
            "https://example.com/1",
            "One",
            None,
            None,
            None,
            "example.com",
            None,
            None,
            Source::App,
        )
        .unwrap();
        let second = insert_or_update_bookmark(
            &conn,
            "https://example.com/2",
            "Two",
            None,
            None,
            None,
            "example.com",
            None,
            None,
            Source::App,
        )
        .unwrap();
        conn.execute("UPDATE bookmarks SET created_at='2020-01-01'", [])
            .unwrap();
        update_bookmark(
            &conn,
            first.id,
            Some("Edited".into()),
            None,
            None,
            None,
            None,
        )
        .unwrap();
        let rows = everything(&conn);
        assert_eq!(
            rows.iter().map(|b| b.id).collect::<Vec<_>>(),
            vec![second.id, first.id]
        );
    }

    #[test]
    fn new_links_wait_in_the_inbox_until_a_decision() {
        let conn = setup_test_db();
        let save = |url: &str, title: &str, source| {
            insert_or_update_bookmark(
                &conn,
                url,
                title,
                None,
                None,
                None,
                "example.com",
                None,
                None,
                source,
            )
            .unwrap()
        };
        let captured = save(
            "https://example.com/captured",
            "Захват из браузера",
            Source::Chrome,
        );
        let added = save(
            "https://example.com/added",
            "Добавлено вручную",
            Source::App,
        );
        let imported = save("https://example.com/imported", "Импорт", Source::Import);
        assert_eq!(captured.triaged_at, None);
        assert_eq!(added.triaged_at, None);
        // Triage says where each came from (NP-025).
        let sources = [&captured, &added, &imported].map(|b| b.source.as_deref());
        assert_eq!(sources, [Some("chrome"), Some("app"), Some("import")]);
        assert!(
            imported.triaged_at.is_some(),
            "an import goes to the library"
        );
        conn.execute(
            "UPDATE bookmarks SET created_at = CASE id WHEN ?1 THEN '2026-10-01T10:00:00.000Z' ELSE '2026-10-02T10:00:00.000Z' END",
            [captured.id],
        )
        .unwrap();

        let inbox = |search: Option<&str>| {
            let page = get_bookmarks(
                &conn,
                &BookmarkQuery {
                    only_inbox: true,
                    search: search.map(Into::into),
                    ..Default::default()
                },
            )
            .unwrap();
            assert_eq!(page.total, Some(page.items.len() as i64));
            page.items.iter().map(|b| b.id).collect::<Vec<_>>()
        };
        assert_eq!(inbox(None), [added.id, captured.id]);
        assert_eq!(
            inbox(Some("браузера")),
            [captured.id],
            "search stays in the section"
        );
        assert_eq!(
            everything(&conn).len(),
            3,
            "the inbox is also in All bookmarks"
        );
        let counts = get_counts(&conn).unwrap();
        assert_eq!((counts.total, counts.inbox), (3, 2));
        // «Saved from feeds»: only what came from a feed.
        conn.execute("UPDATE bookmarks SET source = 'feed' WHERE id = ?1", [imported.id]).unwrap();
        let from_feeds = get_bookmarks(&conn, &BookmarkQuery { only_feed: true, ..Default::default() }).unwrap();
        assert_eq!(from_feeds.items.iter().map(|b| b.id).collect::<Vec<_>>(), [imported.id]);
        assert_eq!(
            counts.inbox_newest.as_deref(),
            Some("2026-10-02T10:00:00.000Z")
        );

        // Metadata and a removed collection are not decisions.
        let meta = crate::metadata::PageMetadata {
            title: Some("Новое название".into()),
            ..Default::default()
        };
        enrich_bookmark(&conn, captured.id, &captured.url, captured.revision, &meta).unwrap();
        let collection = create_collection(&conn, "Временная", None, None).unwrap();
        conn.execute(
            "UPDATE bookmarks SET collection_id = ?1 WHERE id = ?2",
            [collection.id, captured.id],
        )
        .unwrap();
        delete_collection(&conn, collection.id).unwrap();
        assert_eq!(
            get_bookmark_by_id(&conn, captured.id).unwrap().triaged_at,
            None
        );

        // Any change by the user is one: the star sorts the bookmark, and a
        // later edit keeps the time of that first decision.
        let starred =
            update_bookmark(&conn, captured.id, None, None, Some(true), None, None).unwrap();
        let sorted_at = starred.triaged_at.clone().expect("sorted");
        assert_eq!(inbox(None), [added.id]);
        let edited = update_bookmark(
            &conn,
            captured.id,
            None,
            Some("Заметка".into()),
            None,
            None,
            None,
        )
        .unwrap();
        assert_eq!(edited.triaged_at, Some(sorted_at));
        let counts = get_counts(&conn).unwrap();
        assert_eq!(counts.inbox, 1);
        assert_eq!(
            counts.inbox_newest.as_deref(),
            Some("2026-10-02T10:00:00.000Z")
        );

        update_bookmark(
            &conn,
            added.id,
            Some("Решено".into()),
            None,
            None,
            None,
            None,
        )
        .unwrap();
        let counts = get_counts(&conn).unwrap();
        assert_eq!((counts.inbox, counts.inbox_newest), (0, None));
        assert!(inbox(None).is_empty());
    }

    #[test]
    fn the_trash_keeps_everything_and_stays_out_of_the_library() {
        let conn = setup_test_db();
        let collection = create_collection(&conn, "Железо", None, None).unwrap();
        let kept = add(&conn, "https://example.com/kept", "Оставленная", &["общий"]);
        let first = add(
            &conn,
            "https://example.com/first",
            "Первая в корзину",
            &["общий", "только-корзина"],
        );
        let second = add(&conn, "https://other.org/second", "Вторая в корзину", &[]);
        update_bookmark(
            &conn,
            first.id,
            None,
            Some("Заметка".into()),
            Some(true),
            Some(Some(collection.id)),
            None,
        )
        .unwrap();
        let first = get_bookmark_by_id(&conn, first.id).unwrap();

        let trashed = trash_bookmark(&conn, first.id).unwrap();
        assert!(trashed.deleted_at.is_some());
        assert_eq!(trashed.revision, first.revision + 1);
        conn.execute(
            "UPDATE bookmarks SET deleted_at='2026-10-01T10:00:00.000Z' WHERE id=?1",
            [first.id],
        )
        .unwrap();
        trash_bookmark(&conn, second.id).unwrap();
        conn.execute(
            "UPDATE bookmarks SET deleted_at='2026-10-03T10:00:00.000Z' WHERE id=?1",
            [second.id],
        )
        .unwrap();
        // Trashing again keeps the time it went there.
        assert_eq!(
            trash_bookmark(&conn, second.id)
                .unwrap()
                .deleted_at
                .as_deref(),
            Some("2026-10-03T10:00:00.000Z")
        );

        // Out of the library, its search, counts, collections, tags and sites.
        assert_eq!(
            everything(&conn).iter().map(|b| b.id).collect::<Vec<_>>(),
            [kept.id]
        );
        assert!(found(&conn, "корзину").is_empty());
        let counts = get_counts(&conn).unwrap();
        assert_eq!(
            (counts.total, counts.favorites, counts.inbox, counts.trash),
            (1, 0, 1, 2)
        );
        assert_eq!(
            get_collections(&conn)
                .unwrap()
                .iter()
                .find(|c| c.id == collection.id)
                .unwrap()
                .count,
            Some(0)
        );
        let tags = get_tags(&conn).unwrap();
        assert_eq!(
            tags.iter()
                .map(|t| (t.name.as_str(), t.count))
                .collect::<Vec<_>>(),
            [("общий", Some(1))]
        );
        assert!(get_domains(&conn)
            .unwrap()
            .iter()
            .all(|d| d.domain != "other.org"));

        // The trash: newest deletion first, pages and groups by that time, its own search.
        let trash = |search: Option<&str>, after: Option<PageCursor>, limit: u32| {
            get_bookmarks(
                &conn,
                &BookmarkQuery {
                    only_trash: true,
                    search: search.map(Into::into),
                    after,
                    limit: Some(limit),
                    since: Some(vec!["2026-10-02T00:00:00.000Z".into()]),
                    ..Default::default()
                },
            )
            .unwrap()
        };
        let page = trash(None, None, 1);
        assert_eq!(
            page.items.iter().map(|b| b.id).collect::<Vec<_>>(),
            [second.id]
        );
        assert_eq!(
            (page.total, page.since_counts.clone()),
            (Some(2), Some(vec![1]))
        );
        let next = page.next.expect("a second page");
        assert_eq!(next.at, "2026-10-03T10:00:00.000Z");
        assert_eq!(trash(None, Some(next), 1).items[0].id, first.id);
        assert_eq!(
            trash(Some("первая"), None, 10)
                .items
                .iter()
                .map(|b| b.id)
                .collect::<Vec<_>>(),
            [first.id]
        );

        // Late metadata does not bring a bookmark back.
        let meta = crate::metadata::PageMetadata {
            description: Some("Описание".into()),
            ..Default::default()
        };
        enrich_bookmark(&conn, first.id, &first.url, trashed.revision, &meta).unwrap();
        assert!(get_bookmark_by_id(&conn, first.id)
            .unwrap()
            .deleted_at
            .is_some());

        // A failed write leaves the bookmark where it was.
        conn.execute_batch("PRAGMA query_only = ON").unwrap();
        assert!(restore_bookmark(&conn, first.id, false).is_err());
        assert!(trash_bookmark(&conn, kept.id).is_err());
        conn.execute_batch("PRAGMA query_only = OFF").unwrap();
        assert!(get_bookmark_by_id(&conn, first.id)
            .unwrap()
            .deleted_at
            .is_some());
        assert!(get_bookmark_by_id(&conn, kept.id)
            .unwrap()
            .deleted_at
            .is_none());

        // Restored with everything, inbox flag included.
        let back = restore_bookmark(&conn, first.id, false).unwrap();
        assert_eq!(back.deleted_at, None);
        assert_eq!(
            (back.notes.as_deref(), back.is_favorite, back.collection_id),
            (Some("Заметка"), true, Some(collection.id))
        );
        assert_eq!(back.tags.unwrap(), ["общий", "только-корзина"]);
        assert_eq!(back.triaged_at, first.triaged_at);
        assert_eq!(found(&conn, "корзину"), [first.id]);
        assert_eq!(get_counts(&conn).unwrap().trash, 1);
    }

    #[test]
    fn a_collection_is_suggested_by_where_the_site_mostly_lies() {
        let conn = setup_test_db();
        let hardware = create_collection(&conn, "Железо", None, None).unwrap();
        let work = create_collection(&conn, "Работа", None, None).unwrap();
        let file = |url: &str, collection: Option<i64>| {
            let b = add(&conn, url, "Ссылка", &[]);
            if collection.is_some() {
                update_bookmark(&conn, b.id, None, None, None, Some(collection), None).unwrap();
            }
            b
        };
        let new = file("https://trezor.io/new", None);
        let suggest = || suggest_collection(&conn, new.id).unwrap();
        let expect = |collection_id, count, filed| {
            Some(Suggestion {
                collection_id,
                count,
                filed,
            })
        };

        // Too little: nothing filed, then one link only.
        assert_eq!(suggest(), None);
        file("https://trezor.io/a", Some(hardware.id));
        assert_eq!(suggest(), None);
        // Unfiled links, other sites and the bookmark itself do not count.
        file("https://trezor.io/kept", None);
        file("https://other.org/x", Some(work.id));
        file("https://other.org/y", Some(work.id));
        update_bookmark(&conn, new.id, None, None, None, Some(Some(work.id)), None).unwrap();
        assert_eq!(suggest(), None);

        file("https://trezor.io/b", Some(hardware.id));
        assert_eq!(suggest(), expect(hardware.id, 2, 2));
        // A tie suggests nothing; a majority does.
        file("https://trezor.io/c", Some(work.id));
        let tie = file("https://trezor.io/d", Some(work.id));
        assert_eq!(suggest(), None);
        let third = file("https://trezor.io/e", Some(hardware.id));
        assert_eq!(suggest(), expect(hardware.id, 3, 5));
        // The trash is not where the site lies.
        trash_bookmark(&conn, third.id).unwrap();
        trash_bookmark(&conn, tie.id).unwrap();
        assert_eq!(suggest(), expect(hardware.id, 2, 3));

        // Reading a suggestion changes nothing, also in a read-only library.
        let before = get_bookmark_by_id(&conn, new.id).unwrap();
        conn.execute_batch("PRAGMA query_only = ON").unwrap();
        assert_eq!(suggest(), expect(hardware.id, 2, 3));
        conn.execute_batch("PRAGMA query_only = OFF").unwrap();
        assert_eq!(get_bookmark_by_id(&conn, new.id).unwrap().revision, before.revision);
        assert_eq!(suggest_collection(&conn, 9_999).unwrap(), None);
    }

    #[test]
    fn refreshing_a_preview_keeps_what_the_person_wrote() {
        let conn = setup_test_db();
        let url = "https://example.org/imported";
        let imported = insert_or_update_bookmark(&conn, url, url, None, None, None, "example.org", None, None, Source::Import).unwrap();
        let meta = crate::metadata::PageMetadata {
            title: Some("Page title".into()),
            description: Some("From the page".into()),
            image_url: Some("https://example.org/og.jpg".into()),
            favicon_url: Some("https://example.org/touch.png".into()),
            site_name: Some("Example Journal".into()),
            domain: "example.org".into(),
        };
        let refreshed = refresh_preview(&conn, imported.id, url, &meta).unwrap();
        // An imported link had nothing: it gets everything.
        assert_eq!(refreshed.title, "Page title");
        assert_eq!(refreshed.description.as_deref(), Some("From the page"));
        assert_eq!(refreshed.image_url.as_deref(), Some("https://example.org/og.jpg"));
        assert_eq!(refreshed.favicon_url.as_deref(), Some("https://example.org/touch.png"));
        assert_eq!(refreshed.site_name.as_deref(), Some("Example Journal"), "an old bookmark gets the site's name");
        assert!(refreshed.revision > imported.revision);
        // Edited words stay; a picture not found again stays too.
        update_bookmark(&conn, imported.id, Some("Mine".into()), None, None, None, None).unwrap();
        conn.execute("UPDATE bookmarks SET description='My words' WHERE id=?1", [imported.id]).unwrap();
        let none = crate::metadata::PageMetadata { title: Some("Other".into()), description: Some("Other".into()), ..Default::default() };
        let again = refresh_preview(&conn, imported.id, url, &none).unwrap();
        assert_eq!((again.title.as_str(), again.description.as_deref()), ("Mine", Some("My words")));
        assert_eq!(again.image_url.as_deref(), Some("https://example.org/og.jpg"));
        assert_eq!(again.site_name.as_deref(), Some("Example Journal"), "a name not found again stays");
        let renamed = crate::metadata::PageMetadata { site_name: Some("Example Weekly".into()), ..Default::default() };
        assert_eq!(refresh_preview(&conn, imported.id, url, &renamed).unwrap().site_name.as_deref(), Some("Example Weekly"));
        // The trash is left alone.
        trash_bookmark(&conn, imported.id).unwrap();
        let trashed = refresh_preview(&conn, imported.id, url, &meta).unwrap();
        assert_eq!(trashed.revision, get_bookmark_by_id(&conn, imported.id).unwrap().revision);
        assert_eq!(trashed.title, "Mine");
    }

    /// A page takes seconds to read. When the bookmark's address changed
    /// meanwhile (a moved link replaced, another library restored under the
    /// same id), what was read from the old address is not written to it.
    #[test]
    fn late_metadata_of_an_old_address_is_not_written() {
        let conn = setup_test_db();
        let old = "https://example.org/old";
        let b = insert_or_update_bookmark(&conn, old, old, None, None, None, "example.org", None, None, Source::Import).unwrap();
        let meta = crate::metadata::PageMetadata {
            title: Some("Old page".into()),
            description: Some("Of the old page".into()),
            image_url: Some("https://example.org/old.jpg".into()),
            favicon_url: Some("https://example.org/old.png".into()),
            site_name: Some("Old".into()),
            domain: "example.org".into(),
        };
        // Read from `old`; meanwhile the link was replaced by the address it moved to.
        conn.execute(
            "INSERT INTO link_checks (bookmark_id, url, checked_at, outcome, target) VALUES (?1, ?2, 'x', 'moved', 'https://example.org/new')",
            params![b.id, old],
        )
        .unwrap();
        crate::linkcheck::replace(&conn, &[b.id]).unwrap();
        let moved = get_bookmark_by_id(&conn, b.id).unwrap();
        assert_eq!(moved.url, "https://example.org/new");

        let refreshed = refresh_preview(&conn, b.id, old, &meta).unwrap();
        let json = |b: &Bookmark| serde_json::to_value(b).unwrap();
        assert_eq!(json(&refreshed), json(&moved), "«Обновить превью» wrote nothing");
        assert!(enrich_bookmark(&conn, b.id, old, b.revision, &meta).unwrap().is_none());
        assert_eq!(json(&get_bookmark_by_id(&conn, b.id).unwrap()), json(&moved), "nor did the capture's enrichment");
        // At its address it is written.
        let fresh = refresh_preview(&conn, b.id, &moved.url, &meta).unwrap();
        assert_eq!(fresh.image_url.as_deref(), Some("https://example.org/old.jpg"));
    }

    #[test]
    fn starter_links_come_once_into_the_inbox_of_a_new_library() {
        let conn = crate::test_support::memory_db();
        let link = |url: &str, title: &str| StarterLink { url: url.into(), title: title.into(), description: format!("About {title}") };
        let links = [
            link("https://koona.app/pin/#how", "Start here"),
            link("https://koona.app/pin/changelog/", "What's new"),
            link("ftp://example.com/", "Not a web page"),
            link("https://bun.com/", "Bun"),
            link("https://www.lunacyapp.com/", "Lunacy"),
        ];
        let names = ["Development", "Design", "Reading"].map(String::from);
        let made = create_starter_library(&conn, &names, &links).unwrap();
        assert_eq!(made.collections.len(), 3);
        let titles: Vec<_> = made.links.iter().map(|b| b.title.as_str()).collect();
        assert_eq!(titles, ["Start here", "What's new", "Bun", "Lunacy"]);
        // In the inbox, newest first in the order of the set, with the set's words.
        let list: Vec<_> = everything(&conn).into_iter().map(|b| (b.title, b.triaged_at, b.source, b.description)).collect();
        assert_eq!(list[0], ("Start here".into(), None, Some("app".into()), Some("About Start here".into())));
        assert_eq!(list.iter().map(|b| b.0.as_str()).collect::<Vec<_>>(), titles);
        let lunacy = &made.links[3];
        assert_eq!(lunacy.domain, "lunacyapp.com");
        // Search and the duplicate key know them like any saved link.
        let found = get_bookmarks(&conn, &BookmarkQuery { search: Some("lunacy".into()), ..Default::default() }).unwrap();
        assert_eq!(found.items.len(), 1);
        let key: Option<String> = conn.query_row("SELECT url_key FROM bookmarks WHERE id=?1", [lunacy.id], |r| r.get(0)).unwrap();
        assert!(key.is_some());
        let mut ids: Vec<_> = made.links.iter().map(|b| b.id).collect();
        ids.sort();
        assert_eq!(starter_link_ids(&conn).unwrap(), ids);
        // Once: a second call, or a library made before, gets nothing.
        let again = create_starter_library(&conn, &names, &links).unwrap();
        assert!(again.collections.is_empty() && again.links.is_empty());
        assert_eq!(everything(&conn).len(), 4);
        // A starter link sent to the trash and deleted for good drops out of the list.
        trash_bookmark(&conn, ids[0]).unwrap();
        purge_trash(&conn, Purge::One(ids[0])).unwrap();
        assert_eq!(starter_link_ids(&conn).unwrap(), ids[1..]);
    }

    #[test]
    fn a_library_without_starter_links_names_none() {
        let conn = setup_test_db();
        assert!(starter_link_ids(&conn).unwrap().is_empty());
    }

    fn setup_test_db() -> Connection {
        let conn = crate::test_support::memory_db();
        let names = ["Development", "Design & UI", "Articles / To read"].map(String::from);
        create_starter_collections(&conn, &names).unwrap();
        conn
    }

    /// A tag as an older version stored it, with a uid of `n`: the smaller survives a merge.
    fn old_tag(conn: &Connection, n: u128, name: &str) -> i64 {
        conn.execute(
            "INSERT INTO tags (uid, name, created_at) VALUES (?1, ?2, '2025-01-01T00:00:00.000Z')",
            params![uuid::Uuid::from_u128(n).to_string(), name],
        )
        .unwrap();
        conn.last_insert_rowid()
    }

    fn tag_rows(conn: &Connection) -> Vec<(String, String)> {
        conn.prepare("SELECT uid, name FROM tags ORDER BY name")
            .unwrap()
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
            .unwrap()
            .map(Result::unwrap)
            .collect()
    }

    #[test]
    fn tag_names_are_read_as_a_list_reads_them() {
        assert_eq!(tag_name("  Co\u{AD}Op  "), Some("coop".into()));
        assert_eq!(tag_name("open\u{200B}  source\t"), Some("open source".into()));
        assert_eq!(tag_name("\u{E0041}x\u{2060}"), Some("x".into()), "tag characters and word joiners go");
        // What is seen stays: an emoji sequence, a subdivision flag, a Sinhala joiner.
        for kept in ["👩\u{200D}💻", "\u{1F3F4}\u{E0067}\u{E0062}\u{E0077}\u{E006C}\u{E0073}\u{E007F}", "ශ්\u{200D}රී"] {
            assert_eq!(tag_name(kept).as_deref(), Some(kept));
        }
        assert_eq!(tag_name("\u{200B}\u{AD} "), None);
    }

    #[test]
    fn an_edited_list_of_tags_keeps_what_came_meanwhile() {
        let list = |names: &[&str]| names.iter().map(|n| n.to_string()).collect::<Vec<_>>();
        let edited = |now: &[&str], before: &[&str], after: &[&str]| edited_tags(&list(now), &list(before), &list(after));
        assert_eq!(edited(&["a", "b", "new"], &["a", "b"], &["a", "c"]), ["a", "new", "c"]);
        assert_eq!(edited(&["b"], &["a", "b"], &["a", "b"]), ["b"], "one taken off meanwhile stays off");
        assert_eq!(edited(&["a", "c"], &["a"], &["a", "c"]), ["a", "c"], "added on both sides, once");
        assert!(edited(&["a"], &["a"], &[]).is_empty());
    }

    #[test]
    fn new_tags_are_written_clean() {
        let conn = setup_test_db();
        let b = insert_or_update_bookmark(&conn, "https://a.example/", "A", None, None, None, "a.example", None,
            Some(&["Co\u{AD}op".into(), "\u{200B}".into()]), Source::App).unwrap();
        assert_eq!(b.tags.unwrap(), ["coop"]);
        set_tags(&conn, b.id, &["co\u{200B}op".into(), "we\u{AD}b".into()], &now()).unwrap();
        bulk_in(&conn, &[b.id], &Bulk::Tag("Ru\u{AD}st ".into())).unwrap();
        let (count, changed) = bulk_in(&conn, &[b.id], &Bulk::Tag("\u{AD}".into())).unwrap();
        assert_eq!((count, changed.len()), (0, 0), "applies to none");
        assert_eq!(get_bookmark_by_id(&conn, b.id).unwrap().tags.unwrap(), ["coop", "web", "rust"]);
        let names: Vec<String> = tag_rows(&conn).into_iter().map(|(_, name)| name).collect();
        assert_eq!(names, ["coop", "rust", "web"]);
    }

    #[test]
    fn stored_tags_are_renamed_and_look_alikes_merged() {
        let conn = setup_test_db();
        let ids: Vec<i64> = ["https://a.example/", "https://b.example/", "https://c.example/"]
            .iter()
            .map(|url| insert_or_update_bookmark(&conn, url, "T", None, None, None, "x", None, None, Source::App).unwrap().id)
            .collect();
        let link = |bookmark: i64, tag: i64| {
            conn.execute("INSERT INTO bookmark_tags (bookmark_id, tag_id) VALUES (?1, ?2)", [bookmark, tag]).unwrap();
        };
        // Three that look like «coop»; the dirty one has the smallest uid and survives, renamed.
        let (soft, clean, zero) = (old_tag(&conn, 1, "co\u{AD}op"), old_tag(&conn, 2, "coop"), old_tag(&conn, 3, "co\u{200B}op"));
        link(ids[0], soft);
        link(ids[1], clean);
        link(ids[2], zero);
        link(ids[2], clean);
        // Only a rename; what has nothing visible left goes; what is clean stays.
        let spaced = old_tag(&conn, 4, "open  source");
        link(ids[0], spaced);
        let invisible = old_tag(&conn, 5, "\u{200B}");
        link(ids[1], invisible);
        old_tag(&conn, 6, "👩\u{200D}💻");
        assert!(found(&conn, "coop").len() < 3);

        let cleaned = clean_tag_names(&conn).unwrap();
        assert_eq!(cleaned, 5, "two merged away, two renamed, one gone");
        let uid = |n: u128| uuid::Uuid::from_u128(n).to_string();
        assert_eq!(tag_rows(&conn), [(uid(1), "coop".into()), (uid(4), "open source".into()), (uid(6), "👩\u{200D}💻".into())]);
        assert_eq!(get_bookmark_by_id(&conn, ids[1]).unwrap().tags.unwrap(), ["coop"]);
        let mut coop = found(&conn, "coop");
        coop.sort();
        assert_eq!(coop, ids, "search finds every one by the name typed");
        for id in &ids {
            assert_eq!(get_bookmark_by_id(&conn, *id).unwrap().tags.unwrap().iter().filter(|t| *t == "coop").count(), 1);
        }
        assert_eq!(clean_tag_names(&conn).unwrap(), 0, "the second time finds nothing");
    }

    /// The record: one row per entry, a long list of bookmarks counted rather
    /// than named, the latest entries kept, and one that does not read skipped.
    #[test]
    fn the_cleaning_record_stays_small_and_keeps_what_reads() {
        let conn = setup_test_db();
        let bookmarks = TAG_CLEANUP_BOOKMARKS + 5;
        let look_alike = old_tag(&conn, 1, "re\u{AD}ad");
        for n in 0..bookmarks {
            let b = insert_or_update_bookmark(&conn, &format!("https://a.example/{n}"), "T", None, None, None, "a.example", None, None, Source::App).unwrap();
            conn.execute("INSERT INTO bookmark_tags (bookmark_id, tag_id) VALUES (?1, ?2)", [b.id, look_alike]).unwrap();
        }
        old_tag(&conn, 2, "read");
        // One the other way round: the look-alike survives, its clean twin goes in.
        assert_eq!(clean_tag_names(&conn).unwrap(), 2);
        let record = tag_cleanup_log(&conn).unwrap();
        let merged = record.iter().find(|e| e.action == TagCleanupAction::Merged).unwrap();
        assert_eq!((merged.bookmarks.len(), merged.more_bookmarks), (0, 0), "the clean twin was on none");
        let renamed = record.iter().find(|e| e.action == TagCleanupAction::Renamed).unwrap();
        assert_eq!(renamed.name, "re\u{AD}ad");

        // A removal of a tag on many bookmarks names the first and counts the rest.
        let invisible = old_tag(&conn, 3, "\u{200B}");
        conn.execute("INSERT INTO bookmark_tags (bookmark_id, tag_id) SELECT id, ?1 FROM bookmarks", [invisible]).unwrap();
        clean_tag_names(&conn).unwrap();
        let removed = tag_cleanup_log(&conn).unwrap().into_iter().find(|e| e.action == TagCleanupAction::Removed).unwrap();
        assert_eq!((removed.bookmarks.len(), removed.more_bookmarks), (TAG_CLEANUP_BOOKMARKS, 5));

        // An entry another version wrote that does not read hides nothing and is not overwritten.
        set_setting(&conn, &format!("{TAG_CLEANUP_LOG}0000/000000/x"), "{not json").unwrap();
        assert_eq!(tag_cleanup_log(&conn).unwrap().len(), 3);
        assert_eq!(setting(&conn, &format!("{TAG_CLEANUP_LOG}0000/000000/x")).unwrap(), "{not json");

        // The latest entries are kept, as many as the record holds. Dated far ahead: the entries
        // above carry today's date and must stay older than these.
        let entry = |n: usize| TagCleanup {
            at: format!("9999-01-01T00:00:00.{n:06}Z"),
            action: TagCleanupAction::Renamed,
            uid: format!("u{n}"),
            name: "x".into(),
            now_named: None,
            into: None,
            bookmarks: Vec::new(),
            more_bookmarks: 0,
        };
        let many: Vec<TagCleanup> = (0..TAG_CLEANUP_LOG_LEN + 10).map(entry).collect();
        write_tag_cleanups(&conn, &many).unwrap();
        let kept = tag_cleanup_log(&conn).unwrap();
        assert_eq!(kept.len(), TAG_CLEANUP_LOG_LEN);
        assert_eq!(kept.last().unwrap().uid, format!("u{}", TAG_CLEANUP_LOG_LEN + 9));
    }

    /// Settings' view of the record: newest first, bookmarks counted with the ones not named.
    #[test]
    fn cleaned_tags_are_newest_first_with_their_bookmarks_counted() {
        let conn = setup_test_db();
        assert!(cleaned_tags(&conn).unwrap().is_empty(), "nothing cleaned, nothing to show");
        let entry = |at: &str, action, bookmarks: usize, more_bookmarks| TagCleanup {
            at: at.into(),
            action,
            uid: format!("u-{at}"),
            name: "co\u{AD}op".into(),
            now_named: Some("coop".into()),
            into: None,
            bookmarks: (0..bookmarks).map(|n| format!("b{n}")).collect(),
            more_bookmarks,
        };
        write_tag_cleanups(&conn, &[entry("2026-01-01T00:00:00Z", TagCleanupAction::Merged, 3, 0)]).unwrap();
        write_tag_cleanups(&conn, &[entry("2026-02-01T00:00:00Z", TagCleanupAction::Removed, TAG_CLEANUP_BOOKMARKS, 7)]).unwrap();
        let shown = cleaned_tags(&conn).unwrap();
        assert_eq!(shown.len(), 2);
        assert_eq!((shown[0].action, shown[0].bookmarks), (TagCleanupAction::Removed, TAG_CLEANUP_BOOKMARKS as u32 + 7));
        assert_eq!((shown[1].action, shown[1].bookmarks), (TagCleanupAction::Merged, 3));
        let part = |text: &str, unseen| NamePart { text: text.into(), unseen };
        assert_eq!(shown[1].parts, [part("co", false), part("U+00AD", true), part("op", false)], "what the cleaning took out, by its code");
        assert_eq!(serde_json::to_value(&shown[1]).unwrap()["action"], "merged");

        // An entry of another version without a time still shows, its time empty.
        set_setting(&conn, &format!("{TAG_CLEANUP_LOG}0000/000000/y"), &serde_json::json!({"action": "removed", "name": "\u{200B}"}).to_string()).unwrap();
        let oldest = cleaned_tags(&conn).unwrap().pop().unwrap();
        assert_eq!((oldest.at.as_str(), oldest.bookmarks), ("", 0));
        assert_eq!(oldest.parts, [part("U+200B", true)]);
    }

    /// The parts follow the cleaning's own rule: extra spaces are shown, a
    /// joiner after an emoji and before nothing is shown, one inside an emoji is not.
    #[test]
    fn name_parts_show_what_the_cleaning_took_out() {
        let shown = |name: &str| name_parts(name).iter().map(|p| if p.unseen { format!("[{}]", p.text) } else { p.text.clone() }).collect::<String>();
        assert_eq!(shown(" coop "), "[U+0020]coop[U+0020]");
        // A tab alone between two words became the space: its code, then the space, so they do not read as joined.
        assert_eq!(shown("to  read\tlater"), "to [U+0020]read[U+0009] later");
        assert_eq!(shown("to\t read"), "to[U+0009] read", "the plain space of the run stays, the tab went");
        assert_eq!(shown("\u{1F4DA}\u{200D}"), "\u{1F4DA}[U+200D]");
        assert_eq!(shown("\u{1F469}\u{200D}\u{1F4BB}"), "\u{1F469}\u{200D}\u{1F4BB}");
        assert_eq!(shown("Coop"), "Coop", "a capital is seen: no mark, the new name shows the change");
    }

    /// The record reads in the order of its time, one cleaning's in the order
    /// they were done, and Settings gets each with a key of its own.
    #[test]
    fn the_record_is_in_the_order_of_its_time_each_with_its_key() {
        let conn = setup_test_db();
        let entry = |at: &str, uid: &str| TagCleanup {
            at: at.into(),
            action: TagCleanupAction::Renamed,
            uid: uid.into(),
            name: "x".into(),
            now_named: None,
            into: None,
            bookmarks: Vec::new(),
            more_bookmarks: 0,
        };
        write_tag_cleanups(&conn, &[entry("2026-10-03T00:00:00.000Z", "late")]).unwrap();
        // One cleaning: its uids out of order, its entries in the order they were done.
        write_tag_cleanups(&conn, &[entry("2026-10-01T00:00:00.000Z", "z-first"), entry("2026-10-01T00:00:00.000Z", "a-second")]).unwrap();
        let order = tag_cleanup_log(&conn).unwrap().into_iter().map(|e| e.uid).collect::<Vec<_>>();
        assert_eq!(order, ["z-first", "a-second", "late"]);
        let keys: Vec<String> = cleaned_tags(&conn).unwrap().into_iter().map(|e| e.key).collect();
        assert_eq!(keys.len(), 3);
        assert_eq!(keys.iter().collect::<std::collections::HashSet<_>>().len(), 3, "one key each");
        assert!(keys[0].ends_with("/late"), "newest first: {keys:?}");
    }

    /// The whole list in one page.
    fn everything(conn: &Connection) -> Vec<Bookmark> {
        let query = BookmarkQuery {
            limit: Some(MAX_PAGE_SIZE),
            ..Default::default()
        };
        get_bookmarks(conn, &query).unwrap().items
    }

    /// Ids found by `search` on every page, in list order; the total must agree.
    fn found(conn: &Connection, search: &str) -> Vec<i64> {
        let mut query = BookmarkQuery {
            search: Some(search.into()),
            limit: Some(MAX_PAGE_SIZE),
            ..Default::default()
        };
        let mut ids = Vec::new();
        let mut total = None;
        loop {
            let page = get_bookmarks(conn, &query).unwrap();
            // Counted on the first page only.
            assert_eq!(page.total.is_some(), query.after.is_none());
            total = total.or(page.total);
            ids.extend(page.items.iter().map(|b| b.id));
            match page.next {
                Some(next) => query.after = Some(next),
                None => {
                    assert_eq!(total, Some(ids.len() as i64), "{search}");
                    return ids;
                }
            }
        }
    }

    fn add(conn: &Connection, url: &str, title: &str, tags: &[&str]) -> Bookmark {
        let tags: Vec<String> = tags.iter().map(|t| t.to_string()).collect();
        insert_or_update_bookmark(
            conn,
            url,
            title,
            None,
            None,
            None,
            url.split('/').nth(2).unwrap(),
            None,
            Some(&tags),
            Source::App,
        )
        .unwrap()
    }

    #[test]
    fn search_folds_case_and_yo_in_every_field() {
        let conn = setup_test_db();
        let tree = add(&conn, "https://example.com/a", "Новогодняя Ёлка", &[]);
        let hedgehog = add(&conn, "https://пример.рф/ёж", "Без названия", &["Ёжики"]);
        let noted = add(&conn, "https://example.org/b", "Заметка", &[]);
        update_bookmark(
            &conn,
            noted.id,
            None,
            Some("Про ЁЖИКОВ и ёлки".into()),
            None,
            None,
            None,
        )
        .unwrap();
        let described = add(&conn, "https://example.net/c", "Описание", &[]);
        conn.execute(
            "UPDATE bookmarks SET description = 'Елочные игрушки' WHERE id = ?1",
            [described.id],
        )
        .unwrap();

        assert_eq!(found(&conn, "елка"), [tree.id]);
        assert_eq!(found(&conn, "ЁЛКА"), [tree.id]);
        assert_eq!(found(&conn, "ёлоч"), [described.id]);
        assert_eq!(
            found(&conn, "ежик"),
            [noted.id, hedgehog.id],
            "tags and notes"
        );
        assert_eq!(found(&conn, "ПРИМЕР.РФ"), [hedgehog.id], "domain");
        assert_eq!(found(&conn, "example.org/b"), [noted.id], "url");
        assert!(found(&conn, "ёлкин").is_empty());

        // The sidebar counts don't follow the search.
        update_bookmark(&conn, tree.id, None, None, Some(true), None, None).unwrap();
        assert!(found(&conn, "ёлкин").is_empty());
        let counts = get_counts(&conn).unwrap();
        assert_eq!((counts.total, counts.favorites), (4, 1));
    }

    #[test]
    fn every_word_must_match_in_any_order_and_field() {
        let conn = setup_test_db();
        let guide = add(
            &conn,
            "https://doc.rust-lang.org/book",
            "Руководство",
            &["rust"],
        );
        let other = add(&conn, "https://example.com/guide", "Руководство по Go", &[]);
        assert_eq!(found(&conn, "руководство rust"), [guide.id]);
        assert_eq!(found(&conn, "  RUST   руковод "), [guide.id]);
        assert_eq!(found(&conn, "руководство"), [other.id, guide.id]);
        // Words shorter than a trigram are still found, alone and with others.
        assert_eq!(found(&conn, "go"), [other.id]);
        assert_eq!(found(&conn, "go руководство"), [other.id]);
        assert_eq!(found(&conn, "о"), [other.id, guide.id]);
        assert!(found(&conn, "go rust").is_empty());
        // Query syntax is text, not an FTS5 expression.
        assert!(found(&conn, "\"rust\" OR NOT").is_empty());
        assert_eq!(found(&conn, "rust*"), Vec::<i64>::new());
        assert_eq!(found(&conn, ""), [other.id, guide.id]);
    }

    #[test]
    fn query_words_fold_as_the_index_folds_the_text() {
        let conn = setup_test_db();
        let street = add(&conn, "https://example.gr/a", "ΟΔΟΣ Ερμού", &[]);
        let city = add(&conn, "https://example.tr/b", "İstanbul rehberi", &[]);
        let sea = add(&conn, "https://example.gr/c", "Νησος", &[]);
        assert_eq!(found(&conn, "οδος"), [street.id]);
        assert_eq!(found(&conn, "ΟΔΟΣ"), [street.id]);
        assert_eq!(found(&conn, "İSTANBUL"), [city.id]);
        assert_eq!(found(&conn, "İstanbul"), [city.id]);
        // Short words: final sigma is the same letter.
        assert_eq!(found(&conn, "ος"), [sea.id, street.id]);
        assert_eq!(found(&conn, "ΟΣ"), [sea.id, street.id]);
    }

    #[test]
    fn two_character_cjk_words_are_found_inside_text_without_spaces() {
        // Chinese and Japanese write without spaces, and their words are
        // often two characters: shorter than a trigram (NP-090).
        let conn = setup_test_db();
        let tokyo = add(&conn, "https://example.jp/a", "东京旅行指南", &[]);
        let search = add(&conn, "https://example.jp/b", "全文検索の仕組み", &["読書"]);
        let korean = add(&conn, "https://example.kr/c", "여행 검색 도구", &[]);
        assert_eq!(found(&conn, "东京"), [tokyo.id]);
        assert_eq!(found(&conn, "旅行"), [tokyo.id]);
        assert_eq!(found(&conn, "検索"), [search.id]);
        assert_eq!(found(&conn, "読書"), [search.id]);
        assert_eq!(found(&conn, "검색"), [korean.id]);
        // Two short words, and a short word with an indexed one.
        assert_eq!(found(&conn, "东京 指南"), [tokyo.id]);
        assert_eq!(found(&conn, "検索 仕組み"), [search.id]);
        assert_eq!(found(&conn, "旅行指南"), [tokyo.id]);
        assert_eq!(found(&conn, "の"), [search.id]);
        assert!(found(&conn, "东京 검색").is_empty());
    }

    #[test]
    fn id_asks_whether_one_bookmark_belongs_to_the_list() {
        let conn = setup_test_db();
        let rust = add(&conn, "https://example.com/r", "Rust guide", &[]);
        let other = add(&conn, "https://example.com/o", "Other", &[]);
        let matches = |id: i64, search: &str| {
            let query = BookmarkQuery {
                id: Some(id),
                search: Some(search.into()),
                ..Default::default()
            };
            get_bookmarks(&conn, &query).unwrap().total == Some(1)
        };
        assert!(matches(rust.id, "guide"));
        assert!(!matches(other.id, "guide"));
        assert!(!matches(rust.id, "nothing"));
    }

    #[test]
    fn index_follows_every_write() {
        let conn = setup_test_db();
        let b = add(&conn, "https://example.com/x", "Первое", &["alpha"]);
        update_bookmark(&conn, b.id, Some("Второе".into()), None, None, None, None).unwrap();
        assert!(found(&conn, "первое").is_empty());
        assert_eq!(found(&conn, "второе"), [b.id]);

        update_bookmark(
            &conn,
            b.id,
            None,
            None,
            None,
            None,
            Some(vec!["beta".into()]),
        )
        .unwrap();
        assert!(found(&conn, "alpha").is_empty());
        assert_eq!(found(&conn, "beta"), [b.id]);

        let meta = crate::metadata::PageMetadata {
            title: Some("Из метаданных".into()),
            description: Some("Описание страницы".into()),
            image_url: None,
            favicon_url: None,
            site_name: None,
            domain: "example.com".into(),
        };
        let revision = get_bookmark_by_id(&conn, b.id).unwrap().revision;
        enrich_bookmark(&conn, b.id, &b.url, revision, &meta).unwrap();
        assert_eq!(found(&conn, "метаданных"), [b.id]);
        assert_eq!(found(&conn, "страницы"), [b.id]);

        conn.execute("UPDATE tags SET name = 'gamma' WHERE name = 'beta'", [])
            .unwrap();
        assert_eq!(found(&conn, "gamma"), [b.id]);
        conn.execute("DELETE FROM tags WHERE name = 'gamma'", [])
            .unwrap();
        assert!(found(&conn, "gamma").is_empty());
        assert_eq!(found(&conn, "метаданных"), [b.id], "the rest stays indexed");

        trash_bookmark(&conn, b.id).unwrap();
        purge_trash(&conn, Purge::One(b.id)).unwrap();
        assert!(found(&conn, "метаданных").is_empty());
        let indexed: i64 = conn
            .query_row("SELECT count(*) FROM bookmarks_search", [], |r| r.get(0))
            .unwrap();
        assert_eq!(indexed, 0);
    }

    #[test]
    fn a_failed_write_leaves_the_index_as_it_was() {
        let conn = setup_test_db();
        conn.execute_batch("PRAGMA foreign_keys=ON;").unwrap();
        let b = add(&conn, "https://example.com/x", "Исходное", &[]);
        assert!(update_bookmark(
            &conn,
            b.id,
            Some("Откатится".into()),
            None,
            None,
            Some(Some(9999)),
            None
        )
        .is_err());
        assert_eq!(found(&conn, "исходное"), [b.id]);
        assert!(found(&conn, "откатится").is_empty());
    }

    #[test]
    fn pages_cover_the_list_once_in_order() {
        let conn = setup_test_db();
        let collection = create_collection(&conn, "Полка", None, None).unwrap();
        for i in 0..250 {
            let b = add(
                &conn,
                &format!("https://example.com/{i}"),
                &format!("Запись {i}"),
                &[],
            );
            if i % 2 == 0 {
                update_bookmark(
                    &conn,
                    b.id,
                    None,
                    None,
                    None,
                    Some(Some(collection.id)),
                    None,
                )
                .unwrap();
            }
        }
        // Equal times: the order and the cursor rely on the id.
        conn.execute(
            "UPDATE bookmarks SET created_at = '2026-01-01T00:00:00.000Z' WHERE id % 3 = 0",
            [],
        )
        .unwrap();
        let read_all = |base: BookmarkQuery| {
            let mut seen = Vec::new();
            let mut total = 0;
            let mut query = BookmarkQuery {
                limit: Some(40),
                ..base
            };
            loop {
                let page = get_bookmarks(&conn, &query).unwrap();
                assert!(page.items.len() <= 40);
                total = page.total.unwrap_or(total);
                seen.extend(page.items.iter().map(|b| (b.created_at.clone(), b.id)));
                match page.next {
                    Some(next) => query.after = Some(next),
                    None => return (seen, total),
                }
            }
        };
        let ids = |rows: &[(String, i64)]| rows.iter().map(|(_, id)| *id).collect::<Vec<_>>();
        let (all, total) = read_all(BookmarkQuery::default());
        assert_eq!(total, 250);
        let mut expected = all.clone();
        expected.sort_by(|a, b| b.cmp(a));
        expected.dedup();
        assert_eq!(all, expected, "newest first, no repeats");
        assert_eq!(all.len(), 250);
        // `Ctrl A`: the same bookmarks in the same order, without pages.
        assert_eq!(
            get_bookmark_ids(&conn, &BookmarkQuery::default()).unwrap(),
            ids(&all)
        );

        let filtered = BookmarkQuery {
            collection_id: Some(collection.id),
            search: Some("запись 1".into()),
            ..Default::default()
        };
        let (shelf, total) = read_all(filtered.clone());
        // "запись 1" means both words: "запись" and "1".
        let expected = (0..250)
            .filter(|i| i % 2 == 0 && i.to_string().contains('1'))
            .count();
        assert_eq!((shelf.len(), total), (expected, expected as i64));
        assert_eq!(get_bookmark_ids(&conn, &filtered).unwrap(), ids(&shelf));
    }

    #[test]
    fn ids_of_a_large_section_answer_quickly() {
        let conn = setup_test_db();
        conn.execute_batch(
            "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 500)
             INSERT INTO bookmarks (uid, url, title, domain, created_at, updated_at, triaged_at)
             SELECT 'uid-' || i, 'https://example.com/' || i, 'Запись ' || i, 'example.com',
                    printf('2026-01-01T00:00:%05d', i), '2026-01-01', NULL FROM n;",
        )
        .unwrap();
        let started = std::time::Instant::now();
        let ids = get_bookmark_ids(
            &conn,
            &BookmarkQuery {
                only_inbox: true,
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(ids.len(), 500);
        assert_eq!((ids[0], ids[499]), (500, 1));
        // Generous for a debug build on a busy runner; release is far below.
        assert!(started.elapsed() < std::time::Duration::from_millis(500));
    }

    #[test]
    fn first_page_counts_matches_since_each_time() {
        let conn = setup_test_db();
        for (i, created) in [
            "2026-10-03T08:00:00.000Z",
            "2026-10-02T20:00:00.000Z",
            "2026-09-29T10:00:00.000Z",
            "2026-01-01T00:00:00.000Z",
        ]
        .iter()
        .enumerate()
        {
            let b = add(&conn, &format!("https://example.com/{i}"), "Запись", &[]);
            conn.execute(
                "UPDATE bookmarks SET created_at = ?1 WHERE id = ?2",
                params![created, b.id],
            )
            .unwrap();
        }
        let since = vec![
            "2026-10-03T00:00:00.000Z".to_string(),
            "2026-10-02T00:00:00.000Z".to_string(),
            "2026-09-26T00:00:00.000Z".to_string(),
        ];
        let query = BookmarkQuery {
            since: Some(since.clone()),
            limit: Some(2),
            ..Default::default()
        };
        let first = get_bookmarks(&conn, &query).unwrap();
        assert_eq!(first.total, Some(4));
        assert_eq!(first.since_counts, Some(vec![1, 2, 3]));
        let second = get_bookmarks(
            &conn,
            &BookmarkQuery {
                after: first.next,
                ..query.clone()
            },
        )
        .unwrap();
        assert_eq!((second.total, second.since_counts), (None, None));
        // With a filter, and nothing found.
        let none = BookmarkQuery {
            search: Some("нет-такого".into()),
            since: Some(since),
            ..Default::default()
        };
        assert_eq!(
            get_bookmarks(&conn, &none).unwrap().since_counts,
            Some(vec![0, 0, 0])
        );
        assert_eq!(
            get_bookmarks(&conn, &BookmarkQuery::default())
                .unwrap()
                .since_counts,
            None
        );
    }

    /// Every page of `base` through the cursor, `size` at a time, and the total.
    fn read_pages(conn: &Connection, base: &BookmarkQuery, size: u32) -> (Vec<i64>, i64) {
        let mut query = BookmarkQuery { limit: Some(size), ..base.clone() };
        let (mut ids, mut total) = (Vec::new(), 0);
        loop {
            let page = get_bookmarks(conn, &query).unwrap();
            total = page.total.unwrap_or(total);
            ids.extend(page.items.iter().map(|b| b.id));
            match page.next {
                Some(next) => query.after = Some(next),
                None => return (ids, total),
            }
        }
    }

    /// Ties everywhere: nine titles and four sites repeated, three bookmarks
    /// per second. Every order, alone and with filters, reads each matching
    /// bookmark once in the order the collator gives, pages of 7 cutting
    /// through equal keys and times; `Ctrl A` gives the same ids.
    #[test]
    fn every_order_pages_through_the_list_once() {
        use std::cmp::Reverse;
        let conn = setup_test_db();
        let shelf = create_collection(&conn, "Полка", None, None).unwrap();
        let titles = ["Zebra", "äpfel", "Apfel", "Chapter 10", "Chapter 9", "Bär", "apfel", "Ёж", "ель"];
        let sites = ["www.b.example", "a.example", "B.example", "c.example"];
        for i in 0..90usize {
            let url = format!("https://{}/{i}", sites[i % sites.len()]);
            let tags = if i % 5 == 0 { vec!["пятый".to_string()] } else { Vec::new() };
            let b = insert_or_update_bookmark(&conn, &url, titles[i % titles.len()], None, None, None, sites[i % sites.len()], None, Some(&tags), Source::App).unwrap();
            conn.execute(
                "UPDATE bookmarks SET created_at = ?1, collection_id = ?2 WHERE id = ?3",
                params![format!("2026-01-01T00:00:{:02}.000Z", i / 3), (i % 2 == 0).then_some(shelf.id), b.id],
            )
            .unwrap();
        }
        trash_bookmark(&conn, 5).unwrap();
        let rows = everything(&conn);
        let collator = crate::sorting::collator("en");
        let key = |text: &str| crate::sorting::key(&collator, text);
        let filters = [
            BookmarkQuery::default(),
            BookmarkQuery { collection_id: Some(shelf.id), ..Default::default() },
            BookmarkQuery { tag: Some("пятый".into()), ..Default::default() },
            BookmarkQuery { search: Some("apfel".into()), ..Default::default() },
        ];
        for sort in [BookmarkSort::Newest, BookmarkSort::Oldest, BookmarkSort::Title, BookmarkSort::Site] {
            for filter in &filters {
                let query = BookmarkQuery { sort: Some(sort), ..filter.clone() };
                let ids: std::collections::HashSet<i64> = get_bookmark_ids(&conn, &BookmarkQuery::default()).unwrap().into_iter().collect();
                let mut expected: Vec<&Bookmark> = rows
                    .iter()
                    .filter(|b| ids.contains(&b.id))
                    .filter(|b| filter.collection_id.is_none_or(|c| b.collection_id == Some(c)))
                    .filter(|b| filter.tag.is_none() || b.tags.as_ref().unwrap().contains(&"пятый".to_string()))
                    .filter(|b| filter.search.is_none() || key(&b.title) == key("apfel"))
                    .collect();
                match sort {
                    BookmarkSort::Newest => expected.sort_by_key(|b| Reverse((b.created_at.clone(), b.id))),
                    BookmarkSort::Oldest => expected.sort_by_key(|b| (b.created_at.clone(), b.id)),
                    BookmarkSort::Title => expected.sort_by_key(|b| (key(&b.title), Reverse((b.created_at.clone(), b.id)))),
                    BookmarkSort::Site => {
                        expected.sort_by_key(|b| (key(crate::sorting::site(&b.domain)), Reverse((b.created_at.clone(), b.id))))
                    }
                }
                let expected: Vec<i64> = expected.iter().map(|b| b.id).collect();
                let (paged, total) = read_pages(&conn, &query, 7);
                assert_eq!(paged, expected, "{sort:?} {filter:?}");
                assert_eq!(total, expected.len() as i64);
                assert_eq!(get_bookmark_ids(&conn, &query).unwrap(), expected, "Ctrl A, {sort:?}");
            }
        }
        // The title order as a person reads it (case aside, so «Apfel» and
        // «apfel» mix by time), and «www.» left out of the site.
        let mut first: Vec<String> = get_bookmarks(&conn, &BookmarkQuery { sort: Some(BookmarkSort::Title), limit: Some(90), ..Default::default() })
            .unwrap()
            .items
            .iter()
            .map(|b| b.title.to_lowercase())
            .collect();
        first.dedup();
        assert_eq!(first, ["apfel", "äpfel", "bär", "chapter 9", "chapter 10", "zebra", "ёж", "ель"]);
        let page = get_bookmarks(&conn, &BookmarkQuery { sort: Some(BookmarkSort::Site), limit: Some(90), ..Default::default() }).unwrap();
        let first_sites: Vec<&str> = page.items.iter().map(|b| crate::sorting::site(&b.domain)).collect();
        assert_eq!(first_sites.first(), Some(&"a.example"));
        assert!(first_sites.windows(2).all(|w| key(w[0]) <= key(w[1])));
        // The trash keeps its own order whatever is chosen.
        let trash = BookmarkQuery { only_trash: true, sort: Some(BookmarkSort::Title), ..Default::default() };
        assert_eq!(read_pages(&conn, &trash, 7).0, [5]);
    }

    #[test]
    fn the_title_order_follows_the_interface_language() {
        let conn = setup_test_db();
        for title in ["cvet", "čaj", "zec"] {
            add(&conn, &format!("https://example.com/{title}"), title, &[]);
        }
        let titles = |conn: &Connection| -> Vec<String> {
            let query = BookmarkQuery { sort: Some(BookmarkSort::Title), ..Default::default() };
            get_bookmarks(conn, &query).unwrap().items.into_iter().map(|b| b.title).collect()
        };
        // English keeps «č» with «c»; Serbian Latin has it as a letter after «c».
        assert_eq!(titles(&conn), ["čaj", "cvet", "zec"]);
        assert!(crate::sorting::set_language(&conn, "sr-Latn").unwrap());
        assert_eq!(titles(&conn), ["cvet", "čaj", "zec"]);
        assert!(!crate::sorting::set_language(&conn, "sr-Latn").unwrap(), "the same language writes nothing");
        // Saved and renamed after the change: keys of the same language.
        add(&conn, "https://example.com/c", "ćup", &[]);
        let renamed = add(&conn, "https://example.com/r", "ako", &[]);
        update_bookmark(&conn, renamed.id, Some("džep".into()), None, None, None, None).unwrap();
        assert_eq!(titles(&conn), ["cvet", "čaj", "ćup", "džep", "zec"]);
        assert_eq!(crate::sorting::stored_language(&conn).as_deref(), Some("sr-Latn"));
        // Keys of other collation data (an update of ICU4X) are written anew.
        set_setting(&conn, "sort_keys", "0.0.0").unwrap();
        assert!(crate::sorting::set_language(&conn, "sr-Latn").unwrap());
        assert_eq!(titles(&conn), ["cvet", "čaj", "ćup", "džep", "zec"]);
    }

    #[test]
    fn collections_keep_the_order_the_person_gives_them() {
        let conn = setup_test_db();
        let names = |conn: &Connection| get_collections(conn).unwrap().into_iter().map(|c| c.name).collect::<Vec<_>>();
        // Never moved: by name.
        assert_eq!(names(&conn), ["Articles / To read", "Design & UI", "Development"]);
        let ids: Vec<i64> = get_collections(&conn).unwrap().iter().map(|c| c.id).collect();
        // The first move to the end among unplaced siblings places them all.
        move_collection(&conn, ids[0], None, None).unwrap();
        move_collection(&conn, ids[1], None, None).unwrap();
        assert_eq!(names(&conn), ["Development", "Articles / To read", "Design & UI"]);
        assert_eq!(get_collections(&conn).unwrap()[0].position, Some(0));
        // A new one goes to the end whatever its name; an unknown id changes nothing.
        create_collection(&conn, "Aardvark", None, None).unwrap();
        assert!(matches!(move_collection(&conn, 9_999, None, None), Err(CollectionError::NotFound)));
        assert_eq!(names(&conn), ["Development", "Articles / To read", "Design & UI", "Aardvark"]);
        delete_collection(&conn, ids[0]).unwrap();
        assert_eq!(names(&conn), ["Development", "Design & UI", "Aardvark"]);
        // Moving again: the last first, the first last.
        let ids: Vec<i64> = get_collections(&conn).unwrap().iter().map(|c| c.id).collect();
        move_collection(&conn, ids[2], None, Some(ids[0])).unwrap();
        move_collection(&conn, ids[0], None, None).unwrap();
        assert_eq!(names(&conn), ["Aardvark", "Design & UI", "Development"]);
    }

    #[test]
    fn rebuild_repairs_a_lost_index() {
        let conn = setup_test_db();
        let b = add(&conn, "https://example.com/x", "Потерянное", &["тег"]);
        conn.execute(
            "INSERT INTO bookmarks_search (bookmarks_search) VALUES ('delete-all')",
            [],
        )
        .unwrap();
        assert!(found(&conn, "потерянное").is_empty());
        assert_eq!(rebuild_search(&conn).unwrap(), 1);
        assert_eq!(found(&conn, "потерянное"), [b.id]);
        assert_eq!(found(&conn, "тег"), [b.id]);
    }

    /// The search before NP-011, kept as the reference: the fields joined,
    /// lower case. Now also «ё» as «е» and every word on its own.
    fn reference(conn: &Connection, search: &str) -> Vec<i64> {
        let words: Vec<String> = fold(search).split_whitespace().map(String::from).collect();
        let mut statement = conn
            .prepare("SELECT id FROM bookmarks ORDER BY created_at DESC, id DESC")
            .unwrap();
        let ids: Vec<i64> = statement
            .query_map([], |r| r.get(0))
            .unwrap()
            .collect::<Result<_>>()
            .unwrap();
        ids.into_iter()
            .filter(|id| {
                let b = get_bookmark_by_id(conn, *id).unwrap();
                let haystack = fold(&format!(
                    "{} {} {} {} {} {}",
                    b.title,
                    b.url,
                    b.domain,
                    b.notes.as_deref().unwrap_or(""),
                    b.description.as_deref().unwrap_or(""),
                    b.tags.unwrap_or_default().join(" ")
                ));
                words.iter().all(|w| haystack.contains(w.as_str()))
            })
            .collect()
    }

    #[test]
    fn migrated_library_finds_what_the_old_search_found() {
        use crate::{migrations, test_libraries as fixtures};
        let folder = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../.test-data")
            .join(format!("search-reference-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&folder).unwrap();
        let path = folder.join("koonapin.db");
        let conn = fixtures::fresh_at(&path, 1);
        // Words include «ёлка», domains «пример.рф»; tags, notes, descriptions vary.
        fixtures::generated(&conn, 100, 11);
        fixtures::finish(conn);

        let mut conn = Connection::open(&path).unwrap();
        crate::library::configure(&conn).unwrap();
        migrations::migrate(&mut conn, Some(&folder.join("backups"))).unwrap();
        let version = migrations::SCHEMA_VERSION;
        assert_eq!(migrations::user_version(&conn).unwrap(), version);
        assert!(folder
            .join(format!("backups/koonapin.before-v{version}.db"))
            .exists());

        let queries = [
            "архитект",
            "АРХИТЕКТУРА",
            "елка",
            "Ёлка",
            "ёж",
            "rust",
            "TAURI",
            "заметка",
            "example.com",
            "пример.рф",
            "github.com/1",
            "/12",
            "12",
            "1",
            "а",
            "ё",
            "s",
            "дизайн rust",
            "rust дизайн",
            "свет поиск музыка",
            "кириллица 99",
            "нет-такого",
        ];
        for query in queries {
            assert_eq!(found(&conn, query), reference(&conn, query), "{query}");
        }
    }

    #[test]
    fn collections_are_listed_and_get_domains_counts_their_bookmarks() {
        let conn = setup_test_db();
        let col = create_collection(&conn, "Книги", Some("#10b981"), None).unwrap();
        assert_eq!(col.name, "Книги");

        let cols = get_collections(&conn).unwrap();
        assert!(cols.iter().any(|c| c.name == "Книги"));

        // Insert 2 bookmarks for domain grouping
        insert_or_update_bookmark(
            &conn,
            "https://github.com/1",
            "GH 1",
            None,
            None,
            None,
            "github.com",
            Some(col.id),
            None,
            Source::App,
        )
        .unwrap();
        insert_or_update_bookmark(
            &conn,
            "https://github.com/2",
            "GH 2",
            None,
            None,
            None,
            "github.com",
            Some(col.id),
            None,
            Source::App,
        )
        .unwrap();

        let domains = get_domains(&conn).unwrap();
        let gh = domains.iter().find(|d| d.domain == "github.com").unwrap();
        assert_eq!(gh.count, 2);
    }

    fn tree(conn: &Connection) -> Vec<(String, Option<String>)> {
        let all = get_collections(conn).unwrap();
        let name = |id: Option<i64>| id.and_then(|id| all.iter().find(|c| c.id == id).map(|c| c.name.clone()));
        all.iter().map(|c| (c.name.clone(), name(c.parent_id))).collect()
    }

    fn pair(name: &str, parent: Option<&str>) -> (String, Option<String>) {
        (name.to_string(), parent.map(str::to_string))
    }

    /// Nested collections (2.19.0): the tree in pre-order, a parent's list with
    /// its descendants' bookmarks unless only its own are asked for, its own
    /// count, names unique in any case, and at most three levels.
    #[test]
    fn collections_nest_and_a_parent_shows_what_is_inside() {
        let conn = setup_test_db();
        conn.execute("DELETE FROM collections", []).unwrap();
        let work = create_collection_in(&conn, " Work ", None, Some("blue"), Some("briefcase")).unwrap();
        let home = create_collection_in(&conn, "Home", None, None, None).unwrap();
        let docs = create_collection_in(&conn, "Docs", Some(work.id), None, None).unwrap();
        let rust = create_collection_in(&conn, "Rust", Some(docs.id), None, Some("🦀")).unwrap();
        assert_eq!((work.name.as_str(), docs.parent_id), ("Work", Some(work.id)));
        assert!(matches!(create_collection_in(&conn, "Deeper", Some(rust.id), None, None), Err(CollectionError::TooDeep)));
        assert!(matches!(create_collection_in(&conn, "work", None, None, None), Err(CollectionError::NameTaken)));
        assert!(matches!(create_collection_in(&conn, "  ", None, None, None), Err(CollectionError::EmptyName)));
        assert!(matches!(create_collection_in(&conn, "X", Some(9_999), None, None), Err(CollectionError::NotFound)));
        assert!(matches!(create_collection_in(&conn, "X", None, Some("#ff0000"), None), Err(CollectionError::InvalidStyle)));
        // Never ordered by hand: siblings by name, each followed by its children.
        assert_eq!(tree(&conn), [pair("Home", None), pair("Work", None), pair("Docs", Some("Work")), pair("Rust", Some("Docs"))]);
        assert_eq!(collection_subtree(&conn, work.id).unwrap(), [work.id, docs.id, rust.id]);
        assert_eq!(collection_subtree(&conn, home.id).unwrap(), [home.id]);
        assert!(collection_subtree(&conn, 9_999).unwrap().is_empty());
        assert_eq!(collection_path(&conn, rust.id).unwrap(), ["Work", "Docs", "Rust"]);

        let file = |url: &str, collection: i64| {
            let b = insert_or_update_bookmark(&conn, url, url, None, None, None, "example.com", Some(collection), None, Source::App).unwrap();
            b.id
        };
        let (w, d, r, h) = (file("https://example.com/w", work.id), file("https://example.com/d", docs.id), file("https://example.com/r", rust.id), file("https://example.com/h", home.id));
        let ids = |collection: i64, only: bool| {
            let query = BookmarkQuery { collection_id: Some(collection), only_collection: only, ..Default::default() };
            let mut ids = get_bookmark_ids(&conn, &query).unwrap();
            ids.sort();
            assert_eq!(get_bookmarks(&conn, &query).unwrap().items.len(), ids.len());
            ids
        };
        assert_eq!(ids(work.id, false), [w, d, r]);
        assert_eq!(ids(work.id, true), [w]);
        assert_eq!(ids(docs.id, false), [d, r]);
        assert_eq!(ids(home.id, false), [h]);
        assert!(get_collections(&conn).unwrap().iter().all(|c| c.count == Some(1)), "own bookmarks only");
        let counts = search_counts(&conn, None).unwrap();
        assert_eq!(counts.collections.len(), 4, "per collection, its own");

        assert!(matches!(rename_collection(&conn, docs.id, "HOME"), Err(CollectionError::NameTaken)));
        rename_collection(&conn, docs.id, " docs ").unwrap();
        assert!(matches!(rename_collection(&conn, docs.id, ""), Err(CollectionError::EmptyName)));
        assert!(matches!(rename_collection(&conn, 9_999, "New"), Err(CollectionError::NotFound)));
        assert_eq!(collection_path(&conn, rust.id).unwrap(), ["Work", "docs", "Rust"]);
    }

    /// A move (2.19.0) refuses a loop, a tree deeper than three levels, a
    /// `before` elsewhere and unknown ids, and writes only the moved row once
    /// its new neighbours have keys.
    #[test]
    fn a_collection_moves_into_another_and_writes_only_itself() {
        let conn = setup_test_db();
        conn.execute("DELETE FROM collections", []).unwrap();
        let make = |name: &str, parent: Option<i64>| create_collection_in(&conn, name, parent, None, None).unwrap().id;
        let (a, b, c) = (make("A", None), make("B", None), make("C", None));
        let a1 = make("A1", Some(a));
        let a11 = make("A11", Some(a1));
        let refused = |id, parent, before| move_collection(&conn, id, parent, before).unwrap_err();
        assert!(matches!(refused(a, Some(a), None), CollectionError::Cycle));
        assert!(matches!(refused(a, Some(a11), None), CollectionError::Cycle));
        assert!(matches!(refused(b, Some(a11), None), CollectionError::TooDeep));
        assert!(matches!(refused(c, Some(b), Some(a)), CollectionError::NotASibling));
        assert!(matches!(refused(9_999, None, None), CollectionError::NotFound));
        assert!(matches!(refused(a, Some(9_999), None), CollectionError::NotFound));

        // Three levels fit: A1 (with A11) into B.
        move_collection(&conn, a1, Some(b), None).unwrap();
        assert_eq!(tree(&conn), [pair("A", None), pair("B", None), pair("A1", Some("B")), pair("A11", Some("A1")), pair("C", None)]);
        let rows = |conn: &Connection| -> Vec<(i64, Option<i64>, Option<String>)> {
            conn.prepare("SELECT id, parent_id, position_key FROM collections ORDER BY id")
                .unwrap()
                .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
                .unwrap()
                .collect::<Result<_>>()
                .unwrap()
        };
        let moved = |id, parent, before| {
            let before_rows = rows(&conn);
            move_collection(&conn, id, parent, before).unwrap();
            let after = rows(&conn);
            before_rows.iter().zip(&after).filter(|(x, y)| x != y).map(|(x, _)| x.0).collect::<Vec<i64>>()
        };
        // One row per move: C first, B between C and A, A into B after A1, A11 out between C and B.
        assert_eq!(moved(c, None, Some(a)), [c]);
        assert_eq!(moved(b, None, Some(a)), [b]);
        assert_eq!(moved(a, Some(b), None), [a]);
        assert_eq!(moved(a11, None, Some(b)), [a11]);
        assert_eq!(tree(&conn), [pair("C", None), pair("A11", None), pair("B", None), pair("A1", Some("B")), pair("A", Some("B"))]);
        // A move to where it is changes nothing.
        assert!(moved(a, Some(b), None).is_empty());
        assert!(moved(a1, Some(b), Some(a)).is_empty());
        // Siblings never ordered by hand have no keys to go between: the first
        // move to the end among them gives each one a key.
        let (g, h, i) = (make("G", Some(c)), make("H", Some(c)), make("I", Some(c)));
        assert_eq!(moved(g, Some(c), None), [g, h, i]);
        let names: Vec<String> = tree(&conn).into_iter().filter(|t| t.1.as_deref() == Some("C")).map(|t| t.0).collect();
        assert_eq!(names, ["H", "I", "G"]);
    }

    /// Deleting a parent (2.19.0): its bookmarks leave all collections, its
    /// children move up with what is inside them and take its place.
    #[test]
    fn a_deleted_parent_leaves_its_children_in_its_place() {
        let conn = setup_test_db();
        conn.execute("DELETE FROM collections", []).unwrap();
        let make = |name: &str, parent: Option<i64>| create_collection_in(&conn, name, parent, None, None).unwrap().id;
        let (a, b, c) = (make("A", None), make("B", None), make("C", None));
        let (x, y) = (make("X", Some(b)), make("Y", Some(b)));
        let z = make("Z", Some(y));
        // Placed by hand: C, B, A.
        move_collection(&conn, c, None, Some(a)).unwrap();
        move_collection(&conn, b, None, Some(a)).unwrap();
        assert_eq!(tree(&conn), [pair("C", None), pair("B", None), pair("X", Some("B")), pair("Y", Some("B")), pair("Z", Some("Y")), pair("A", None)]);
        let kept = insert_or_update_bookmark(&conn, "https://example.com/b", "B", None, None, None, "example.com", Some(b), None, Source::App).unwrap();
        delete_collection(&conn, b).unwrap();
        assert_eq!(tree(&conn), [pair("C", None), pair("X", None), pair("Y", None), pair("Z", Some("Y")), pair("A", None)]);
        assert_eq!(get_bookmark_by_id(&conn, kept.id).unwrap().collection_id, None);
        // A placed one's child takes its key's place; among siblings never
        // ordered (Z's) a child goes by name.
        let (p, _q) = (make("P", Some(z)), make("Q", Some(x)));
        delete_collection(&conn, x).unwrap();
        delete_collection(&conn, z).unwrap();
        assert_eq!(tree(&conn), [pair("C", None), pair("Q", None), pair("Y", None), pair("P", Some("Y")), pair("A", None)]);
        assert_eq!(get_collections(&conn).unwrap().iter().find(|col| col.id == p).unwrap().position, None);
        delete_collection(&conn, 9_999).unwrap();
    }

    /// An unplaced parent (2.19.0): its children keep the order they were
    /// given, after the placed siblings, not back by name.
    #[test]
    fn children_of_an_unplaced_parent_keep_their_order() {
        let conn = setup_test_db();
        conn.execute("DELETE FROM collections", []).unwrap();
        let make = |name: &str, parent: Option<i64>| create_collection_in(&conn, name, parent, None, None).unwrap().id;
        let m = (make("A", None), make("M", None)).1;
        let (x, y) = (make("X", Some(m)), make("Y", Some(m)));
        // Y before X by hand; M itself never placed.
        move_collection(&conn, y, Some(m), Some(x)).unwrap();
        assert_eq!(get_collections(&conn).unwrap().iter().find(|c| c.id == m).unwrap().position, None);
        delete_collection(&conn, m).unwrap();
        // M stood after A by name: Y and X take its spot there.
        assert_eq!(tree(&conn), [pair("A", None), pair("Y", None), pair("X", None)]);
        // Unplaced children of an unplaced parent: after the placed siblings
        // (B has a key from the start), by name among themselves.
        let p = (make("B", None), make("P", None)).1;
        make("R", Some(p));
        make("Q", Some(p));
        conn.execute("UPDATE collections SET position_key = NULL WHERE parent_id = ?1 OR id = ?1", [p]).unwrap();
        delete_collection(&conn, p).unwrap();
        let names: Vec<String> = tree(&conn).into_iter().map(|t| t.0).collect();
        let at = |n: &str| names.iter().position(|x| x == n).unwrap();
        assert!(at("Q") < at("R"), "by name among themselves: {names:?}");
        assert!(at("B") < at("Q"), "after the placed ones: {names:?}");
        // Into the parent's spot among unplaced siblings, not ahead of them.
        let mixed = setup_test_db();
        mixed.execute("DELETE FROM collections", []).unwrap();
        let add = |name: &str, parent: Option<i64>| create_collection_in(&mixed, name, parent, None, None).unwrap().id;
        let (_, _, q, _) = (add("A", None), add("M", None), add("Q", None), add("Z", None));
        add("K", Some(q));
        add("J", Some(q));
        // A placed; K before J by hand under Q; M, Q and Z by name.
        mixed.execute("UPDATE collections SET position_key = CASE name WHEN 'A' THEN 'V' WHEN 'K' THEN 'M' WHEN 'J' THEN 'T' ELSE NULL END", []).unwrap();
        delete_collection(&mixed, q).unwrap();
        assert_eq!(tree(&mixed).into_iter().map(|t| t.0).collect::<Vec<_>>(), ["A", "M", "K", "J", "Z"].map(String::from), "K, J in Q's spot");
        // Children never ordered join the unplaced siblings by name; nobody else gets a key.
        let plain = setup_test_db();
        plain.execute("DELETE FROM collections", []).unwrap();
        let add = |name: &str, parent: Option<i64>| create_collection_in(&plain, name, parent, None, None).unwrap().id;
        let (_, _, q, _) = (add("A", None), add("M", None), add("Q", None), add("Z", None));
        add("B", Some(q));
        plain.execute("UPDATE collections SET position_key = CASE name WHEN 'A' THEN 'V' ELSE NULL END", []).unwrap();
        delete_collection(&plain, q).unwrap();
        assert_eq!(tree(&plain).into_iter().map(|t| t.0).collect::<Vec<_>>(), ["A", "B", "M", "Z"].map(String::from));
        let keyed: i64 = plain.query_row("SELECT count(*) FROM collections WHERE position_key IS NOT NULL", [], |r| r.get(0)).unwrap();
        assert_eq!(keyed, 1, "only A");
        let empty = setup_test_db();
        empty.execute("DELETE FROM collections", []).unwrap();
        let made = |name: &str, parent: Option<i64>| create_collection_in(&empty, name, parent, None, None).unwrap().id;
        let d = (made("C", None), made("D", None)).1;
        made("T", Some(d));
        made("S", Some(d));
        delete_collection(&empty, d).unwrap();
        assert!(get_collections(&empty).unwrap().iter().all(|c| c.position.is_none()), "no keys anywhere: still none");
        assert_eq!(tree(&empty).into_iter().map(|t| t.0).collect::<Vec<_>>(), ["C", "S", "T"]);
    }

    /// A tree synced deeper than the limit still moves among its siblings and
    /// out, only never deeper than it is.
    #[test]
    fn a_tree_deeper_than_the_limit_moves_where_it_gets_no_deeper() {
        let conn = setup_test_db();
        conn.execute("DELETE FROM collections", []).unwrap();
        let make = |name: &str, parent: Option<i64>| create_collection_under(&conn, name, parent, None, None).unwrap().id;
        let (s, t) = (make("S", None), make("T", None));
        let a = make("A", Some(t));
        let b = make("B", Some(a));
        make("C", Some(b));
        move_collection(&conn, t, None, Some(s)).unwrap();
        assert_eq!(tree(&conn)[0].0, "T");
        assert!(matches!(move_collection(&conn, t, Some(s), None), Err(CollectionError::TooDeep)));
        move_collection(&conn, b, None, None).unwrap();
        assert!(matches!(move_collection(&conn, b, Some(a), None), Err(CollectionError::TooDeep)), "out, it may not go back past the limit");
    }

    #[test]
    fn an_emoji_icon_is_an_emoji() {
        for icon in ["📚", "🇷🇸", "👍🏽", "👩‍💻", "❤️", "☕", "rocket"] {
            assert!(valid_icon(icon), "{icon}");
        }
        for icon in ["Р", "Работа", "é", "rocketship", "a", "📚a", "\u{200D}📚", "1\u{FE0F}\u{20E3}", "📚📚📚📚📚", ""] {
            assert!(!valid_icon(icon), "{icon:?}");
        }
    }

    #[test]
    fn a_collection_takes_a_palette_colour_and_an_icon_or_an_emoji() {
        let conn = setup_test_db();
        let id = get_collections(&conn).unwrap()[0].id;
        assert!(get_collections(&conn).unwrap().iter().all(|c| c.color.as_deref().is_some_and(|c| PALETTE.contains(&c))), "starters too");
        set_collection_style(&conn, id, Some("lilac"), Some("rocket")).unwrap();
        set_collection_style(&conn, id, None, Some("📚")).unwrap();
        let style = get_collections(&conn).unwrap().into_iter().find(|c| c.id == id).unwrap();
        assert_eq!((style.color, style.icon.as_deref()), (None, Some("📚")));
        for (color, icon) in [(Some("#6366f1"), None), (Some("Lilac"), None), (None, Some("rocketship")), (None, Some("a b")), (None, Some("📚📚📚📚📚"))] {
            assert!(matches!(set_collection_style(&conn, id, color, icon), Err(CollectionError::InvalidStyle)), "{color:?} {icon:?}");
        }
        set_collection_style(&conn, id, None, None).unwrap();
        assert!(matches!(set_collection_style(&conn, 9_999, None, None), Err(CollectionError::NotFound)));
        assert_eq!(ICONS.len(), ICONS.iter().collect::<std::collections::BTreeSet<_>>().len());
    }

    /// The list of a parent reads the subtree's ids, then each one's bookmarks
    /// from `idx_bookmarks_collection`, as the list of one collection does.
    #[test]
    fn a_parents_list_reads_the_collection_index() {
        let conn = setup_test_db();
        for only_collection in [true, false] {
            let query = BookmarkQuery { collection_id: Some(1), only_collection, ..Default::default() };
            let (filter, at, values) = query_filter(&query);
            let sql = format!("EXPLAIN QUERY PLAN SELECT b.id FROM bookmarks b{filter} ORDER BY {}", order_by(query.order(), at));
            let plan: Vec<String> = conn
                .prepare(&sql)
                .unwrap()
                .query_map(rusqlite::params_from_iter(&values), |r| r.get::<_, String>(3))
                .unwrap()
                .collect::<Result<_>>()
                .unwrap();
            assert!(plan.iter().any(|p| p.contains("idx_bookmarks_collection")), "{only_collection}: {plan:?}");
        }
    }

    #[test]
    fn update_bookmark_with_description_trims_clears_indexes_fts_and_resists_stale_enrichment() {
        let conn = setup_test_db();
        let saved = insert_or_update_bookmark(
            &conn,
            "https://example.org/craft",
            "Craft",
            None,
            None,
            None,
            "example.org",
            Some(1),
            None,
            Source::App,
        )
        .unwrap();
        let initial_rev = saved.revision;

        // Trims surrounding whitespace and updates FTS5 search index.
        let edited = update_bookmark_with_description(
            &conn,
            saved.id,
            None,
            Some("  Curated typography guide  ".into()),
            None,
            None,
            None,
            None,
        )
        .unwrap();
        assert_eq!(edited.description.as_deref(), Some("Curated typography guide"));
        assert_eq!(edited.revision, initial_rev + 1);
        let hits = get_bookmarks(&conn, &BookmarkQuery { search: Some("typography".into()), ..Default::default() }).unwrap();
        assert_eq!(hits.items.iter().map(|b| b.id).collect::<Vec<_>>(), vec![saved.id]);

        // Stale background enrichment preserves the edited description while still filling preview fields.
        let meta = crate::metadata::PageMetadata {
            title: Some("Scraped Title".into()),
            description: Some("Scraped SEO description".into()),
            image_url: Some("https://example.org/og.png".into()),
            favicon_url: Some("https://example.org/favicon.ico".into()),
            site_name: Some("Example".into()),
            domain: "example.org".into(),
        };
        let enriched = enrich_bookmark(&conn, saved.id, &saved.url, initial_rev, &meta).unwrap().unwrap();
        assert_eq!(enriched.title, "Craft");
        assert_eq!(enriched.description.as_deref(), Some("Curated typography guide"));
        assert_eq!(enriched.image_url.as_deref(), Some("https://example.org/og.png"));
        assert_eq!(enriched.site_name.as_deref(), Some("Example"));

        // Blank/whitespace description clears to None and drops old FTS5 token.
        let cleared = update_bookmark_with_description(
            &conn,
            saved.id,
            None,
            Some("   \t\n ".into()),
            None,
            None,
            None,
            None,
        )
        .unwrap();
        assert_eq!(cleared.description, None);
        let after_clear = get_bookmarks(&conn, &BookmarkQuery { search: Some("typography".into()), ..Default::default() }).unwrap();
        assert!(after_clear.items.is_empty());
    }
}
