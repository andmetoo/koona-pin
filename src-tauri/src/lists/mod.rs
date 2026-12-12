//! Shareable lists, the `.kpin` format (NP-136, NP-137, Р-71): a list of
//! links and feeds someone published, read, previewed and imported.
//!
//! - [`format`]: the envelope, versions and payload, text and address checks;
//! - [`preview`]: what a list would do to this library, writing nothing;
//! - [`apply`]: the import, one transaction by the rules of Р-29;
//! - [`download`]: a list from a `koonapin://` link, and a file the system opened;
//! - [`export`]: making a list of collections, a selection or feeds (NP-140);
//! - [`bundle`]: making a list of what the bundle holds.
//!
//! The interface sends the text it has (a dropped or picked file, a
//! download) with both commands; nothing is kept between them.

pub mod apply;
pub mod bundle;
#[cfg(test)]
pub(crate) mod conformance;
pub mod download;
pub mod export;
pub mod format;
pub mod preview;

use crate::{
    commands::{blocking, ImportProgress},
    db::DbState,
    error::{CommandError, ErrorCode, ErrorDetail},
    feeds::{self, cache},
    refresh,
};
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use tauri::{AppHandle, Emitter, Manager, State};
use ts_rs::TS;

/// Why a text is not a list this app can import. Each is a state of the dialog (K3).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ListError {
    /// Not JSON, not an object, the wrong `format`, a broken envelope or structure, no title.
    NotAList,
    /// A MAJOR newer than this reader's, or a `kind` it does not know.
    NeedsNewerApp,
    /// A list for another Koona app, named by its `app`.
    OtherApp(String),
    /// More than 2 MB, or more than 5 000 items.
    TooBig,
    /// No items at all.
    Empty,
    /// The file could not be read.
    Unreadable,
}

impl ListError {
    fn message(&self) -> String {
        match self {
            ListError::NotAList => "This file isn't a Koona list".into(),
            ListError::NeedsNewerApp => "This list needs a newer Koona Pin".into(),
            ListError::OtherApp(app) => format!("This list is for Koona app \"{app}\""),
            ListError::TooBig => "A list is at most 2 MB and 5,000 items".into(),
            ListError::Empty => "This list is empty".into(),
            ListError::Unreadable => "The file could not be read".into(),
        }
    }
}

impl From<ListError> for CommandError {
    fn from(error: ListError) -> Self {
        CommandError::new(ErrorCode::InvalidRequest, error.message())
    }
}

/// Reads a `.kpin` file for the entry points (a path from the system): a
/// regular file (a link is followed to one), at most 2 MB and UTF-8. The
/// size is checked before reading and again while reading, so a file that
/// grows meanwhile, or a device that lies about its size, is cut off at
/// 2 MB + 1 byte and refused.
pub fn read_file(path: &std::path::Path) -> Result<String, ListError> {
    use std::io::Read;
    let metadata = std::fs::metadata(path).map_err(|_| ListError::Unreadable)?;
    if !metadata.is_file() {
        return Err(ListError::Unreadable);
    }
    if metadata.len() > format::MAX_BYTES as u64 {
        return Err(ListError::TooBig);
    }
    let file = std::fs::File::open(path).map_err(|_| ListError::Unreadable)?;
    let mut bytes = Vec::with_capacity(metadata.len() as usize);
    file.take(format::MAX_BYTES as u64 + 1).read_to_end(&mut bytes).map_err(|_| ListError::Unreadable)?;
    if bytes.len() > format::MAX_BYTES {
        return Err(ListError::TooBig);
    }
    String::from_utf8(bytes).map_err(|_| ListError::NotAList)
}

/// A link under `author.links` or `authors[*].links` (`.kpin 1.1`).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, TS)]
#[ts(export)]
pub struct ListAuthorLink {
    pub label: Option<String>,
    pub url: String,
}

/// An additional author of the list under `authors` (`.kpin 1.1`).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, TS)]
#[ts(export)]
pub struct ListAuthor {
    pub name: Option<String>,
    pub url: Option<String>,
    pub bio: Option<String>,
    pub links: Vec<ListAuthorLink>,
}

/// Where a curated list originated (`origin`, `.kpin 1.1`).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, TS)]
#[ts(export)]
pub struct ListOrigin {
    pub title: Option<String>,
    pub url: String,
}

/// The list's own description of itself, cleaned and capped.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, TS)]
#[ts(export)]
pub struct ListMeta {
    pub title: String,
    pub description: Option<String>,
    pub icon: Option<String>,
    pub author_name: Option<String>,
    /// http(s) only; anything else is dropped.
    pub author_url: Option<String>,
    pub author_bio: Option<String>,
    pub author_links: Vec<ListAuthorLink>,
    pub authors: Vec<ListAuthor>,
    /// An SPDX id as the file gives it, e.g. `CC0-1.0`.
    pub license: Option<String>,
    pub language: Option<String>,
    /// `YYYY-MM-DD`.
    pub updated: Option<String>,
    pub homepage: Option<String>,
    pub origin: Option<ListOrigin>,
    /// `https` canonical link where updates of this list can be fetched.
    pub self_url: Option<String>,
    /// The slug that marks the same list across updates.
    pub id: Option<String>,
    /// What wrote the file, for diagnostics only.
    pub generator: Option<String>,
    /// `MAJOR.MINOR` of the file.
    pub version: String,
}

/// A feed of the list not followed yet: a row of «Follow N feeds».
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[ts(export)]
pub struct ListFeedEntry {
    /// The address to send back in `ListImportOptions::follow_feeds`.
    pub url: String,
    pub title: Option<String>,
    pub site: Option<String>,
    /// Shown only: feeds have no tags or collection.
    pub section: Option<String>,
}

/// What a row of the preview is.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum ListPreviewKind {
    Link,
    Feed,
}

/// What a row is to this library: a link is new, saved or in the trash; a feed is new or followed.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum ListPreviewStatus {
    New,
    Saved,
    InTrash,
    Followed,
}

/// A row of the preview (K10): a link or a feed of the list, once.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[ts(export)]
pub struct ListPreviewItem {
    pub kind: ListPreviewKind,
    pub url: String,
    pub title: Option<String>,
    /// Curator note from `.kpin 1.1`, kept separate from the page description.
    pub note: Option<String>,
    /// Optional site display name from `.kpin 1.1`.
    pub site_name: Option<String>,
    /// The address's host without `www.`, as bookmarks show it.
    pub host: String,
    /// A feed's site, as the list gives it; a link has none.
    pub site: Option<String>,
    pub status: ListPreviewStatus,
    /// The saved bookmark (Saved, In Trash), for its icon: `kpimg` `b/<id>/icon`.
    pub bookmark_id: Option<i64>,
    /// The followed feed, for its icon: `kpimg` `f/<uid>/icon`.
    pub feed_uid: Option<String>,
}

/// A section of the list as the preview shows it, or its top level (no name).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[ts(export)]
pub struct ListPreviewGroup {
    pub name: Option<String>,
    /// Section description from `.kpin 1.1`.
    pub description: Option<String>,
    /// Section single emoji icon from `.kpin 1.1`.
    pub icon: Option<String>,
    /// The tag the section becomes on import; none at the top level or for feeds only.
    pub tag: Option<String>,
    pub items: Vec<ListPreviewItem>,
}

/// A collection whose name is the list's title, case aside (Р-29).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[ts(export)]
pub struct CollectionMatch {
    pub id: i64,
    pub name: String,
}

/// What importing the list would do (K1).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[ts(export)]
pub struct ListPreview {
    pub meta: ListMeta,
    /// Where it came from: a file name or a host, as the interface gave it.
    pub source: String,
    /// Made in a newer Koona Pin (a newer MINOR): show what was skipped.
    pub newer: bool,
    /// Links and feeds that can be imported, repeats counted once.
    pub links: u32,
    pub feeds: u32,
    pub sections: u32,
    /// Links under a section: «Sections» changes something only when there are any.
    pub sectioned_links: u32,
    /// Links that are not in the library yet.
    pub new_links: u32,
    /// The same address is saved, out of the trash: left as it is, or given the list's tags.
    pub already_saved: u32,
    /// The same address is in the trash: it stays there.
    pub in_trash: u32,
    /// Links and feeds whose address came earlier in the file, in one count:
    /// a link's repeat (same `url_key`) is merged into the first.
    pub repeated: u32,
    pub not_web: u32,
    pub invalid: u32,
    pub feeds_followed: u32,
    /// Fields this reader does not know, counted in a newer MINOR only.
    pub skipped_details: u32,
    /// Items of a type this reader does not know.
    pub skipped_items: u32,
    pub new_feeds: Vec<ListFeedEntry>,
    pub existing_collection: Option<CollectionMatch>,
    /// Every link and feed by section: the top level first, then the sections
    /// as they first appear; a link under its first section, as the import tags it.
    pub groups: Vec<ListPreviewGroup>,
}

/// The answer of `preview_list`: a preview, or why there is none.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(tag = "outcome", rename_all = "snake_case")]
#[ts(export)]
pub enum ListCheck {
    Ready { preview: ListPreview },
    NotAList,
    NeedsNewerApp,
    OtherApp { app: String },
    TooBig,
    Empty,
    Unreadable,
}

impl From<ListError> for ListCheck {
    fn from(error: ListError) -> Self {
        match error {
            ListError::NotAList => ListCheck::NotAList,
            ListError::NeedsNewerApp => ListCheck::NeedsNewerApp,
            ListError::OtherApp(app) => ListCheck::OtherApp { app },
            ListError::TooBig => ListCheck::TooBig,
            ListError::Empty => ListCheck::Empty,
            ListError::Unreadable => ListCheck::Unreadable,
        }
    }
}

/// «Put links into».
#[derive(Debug, Clone, PartialEq, Eq, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case")]
#[ts(export)]
pub enum ListCollection {
    /// A collection of this name; one with the same name, case aside, is reused.
    New { name: String },
    Existing { id: i64 },
    None,
}

/// «Links you already have».
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum ExistingLinks {
    Leave,
    /// They get the list's tags; their collection never changes.
    AddTags,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize, TS)]
#[ts(export)]
pub struct ListImportOptions {
    pub collection: ListCollection,
    /// «Keep new links in Inbox»: off, they count as sorted.
    pub to_inbox: bool,
    /// Sections become tags.
    pub sections_as_tags: bool,
    /// Sections become child collections inside the target collection.
    #[serde(default)]
    pub sections_as_subcollections: bool,
    pub existing_links: ExistingLinks,
    /// The feeds to follow, from `ListPreview::new_feeds`; an address not in the list is ignored.
    pub follow_feeds: Vec<String>,
    /// New links the person unchecked in the preview, by `ListPreviewItem::url`: they are not added.
    pub leave_out: Vec<String>,
}

/// What an import did (K3, state 7).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, TS)]
#[ts(export)]
pub struct ListImportReport {
    pub added: u32,
    pub already_saved: u32,
    pub in_trash: u32,
    pub repeated: u32,
    pub not_web: u32,
    pub invalid: u32,
    pub skipped_items: u32,
    pub feeds_followed: u32,
    pub feeds_already: u32,
    /// Where the new links went, for «Show collection»; none without a collection
    /// or when no new link needed the new one.
    pub collection_id: Option<i64>,
}

/// The list's preview (K1). Writes nothing.
#[tauri::command]
pub async fn preview_list(state: State<'_, Arc<DbState>>, text: String, source: String) -> Result<ListCheck, CommandError> {
    let parsed = tauri::async_runtime::spawn_blocking(move || format::parse(&text)).await.map_err(CommandError::internal)?;
    let list = match parsed {
        Ok(list) => list,
        Err(error) => return Ok(error.into()),
    };
    let preview = blocking(&state, move |conn| Ok(preview::preview(conn, &list, &source)?)).await?;
    Ok(ListCheck::Ready { preview })
}

/// Imports the list in one transaction off the main thread; the dialog
/// follows `import-progress`, as for a bookmarks file.
#[tauri::command]
pub async fn import_list(
    app: AppHandle,
    state: State<'_, Arc<DbState>>,
    text: String,
    options: ListImportOptions,
) -> Result<ListImportReport, CommandError> {
    if let ListCollection::New { name } = &options.collection {
        if name.trim().is_empty() {
            return Err(CommandError::detailed(ErrorCode::InvalidRequest, ErrorDetail::EmptyCollectionName, "Enter a collection name"));
        }
    }
    let list = tauri::async_runtime::spawn_blocking(move || format::parse(&text)).await.map_err(CommandError::internal)??;
    let progress = app.clone();
    let applied = blocking(&state, move |conn| {
        Ok(apply::apply(conn, &list, &options, |done, total| {
            let _ = progress.emit("import-progress", ImportProgress { done: done as u32, total: total as u32 });
        })?)
    })
    .await?;
    // The import is committed: from here on nothing turns it into an error.
    // What fails is logged; the feeds' names and counts come with their first fetch.
    let _ = app.emit("library-invalidated", ());
    if applied.report.feeds_followed > 0 {
        if let Err(error) = feeds_followed(&app, &state, applied.named).await {
            eprintln!("The feeds of a list were followed, telling the interface failed: {}", error.message);
        }
        feeds::schedule::fetch_soon(&app, None);
    }
    // The new bookmarks have only their addresses and the list's words:
    // their pages are read for pictures and icons in the background.
    if !applied.created.is_empty() {
        let (state, ids) = (state.inner().clone(), applied.created);
        match tauri::async_runtime::spawn_blocking(move || refresh::start(app, state, refresh::Target::Ids(ids), true)).await {
            Ok(Ok(_)) => {}
            Ok(Err(error)) => eprintln!("The previews of a list's links were not started: {error}"),
            Err(error) => eprintln!("The previews of a list's links were not started: {error}"),
        }
    }
    Ok(applied.report)
}

/// After an import that followed feeds: the list's names for them go to the
/// cache, shown until their first fetch, and the interface gets every
/// subscription as `list_feeds` answers.
async fn feeds_followed(
    app: &AppHandle,
    state: &State<'_, Arc<DbState>>,
    named: Vec<(String, String)>,
) -> Result<(), CommandError> {
    let feed_cache = app.try_state::<Arc<cache::FeedCache>>();
    if let Some(feed_cache) = &feed_cache {
        if let Err(error) = cache::blocking(feed_cache, move |conn| Ok(cache::name_feeds(conn, &named)?)).await {
            eprintln!("The names of a list's feeds were not kept: {}", error.message);
        }
    }
    // Every subscription as `list_feeds` answers; if the cache can't add its counts and health,
    // as the library has them.
    let list = match feeds::all_feeds(app, state).await {
        Ok(list) => list,
        Err(_) => blocking(state, |conn| Ok(feeds::feeds(conn)?)).await?,
    };
    feeds::emit_changed(app, list);
    Ok(())
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use rusqlite::Connection;

    /// An empty library at the current schema, without starter collections.
    pub(crate) fn database() -> Connection {
        crate::test_support::memory_db()
    }

    #[test]
    fn read_file_caps_the_size_and_wants_utf8() {
        let dir = std::env::temp_dir().join(format!("kpin-read-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let good = dir.join("good.kpin");
        std::fs::write(&good, include_str!("../../../docs/kpin/conformance/lists/valid.kpin")).unwrap();
        assert!(format::parse(&read_file(&good).unwrap()).is_ok());
        let big = dir.join("big.kpin");
        std::fs::write(&big, vec![b' '; format::MAX_BYTES + 1]).unwrap();
        assert_eq!(read_file(&big), Err(ListError::TooBig));
        let latin = dir.join("latin.kpin");
        std::fs::write(&latin, [b'{', 0xe9, b'}']).unwrap();
        assert_eq!(read_file(&latin), Err(ListError::NotAList));
        assert_eq!(read_file(&dir.join("missing.kpin")), Err(ListError::Unreadable));
        // Not a regular file: a folder named like a list.
        let folder = dir.join("folder.kpin");
        std::fs::create_dir(&folder).unwrap();
        assert_eq!(read_file(&folder), Err(ListError::Unreadable));
        // A link is followed to the file it names.
        #[cfg(unix)]
        {
            let link = dir.join("link.kpin");
            std::os::unix::fs::symlink(&good, &link).unwrap();
            assert!(read_file(&link).is_ok());
            let to_folder = dir.join("to-folder.kpin");
            std::os::unix::fs::symlink(&folder, &to_folder).unwrap();
            assert_eq!(read_file(&to_folder), Err(ListError::Unreadable));
            // A FIFO is not a regular file: refused before anything blocks on it.
            let fifo = dir.join("fifo.kpin");
            let made = std::process::Command::new("mkfifo").arg(&fifo).status();
            if made.is_ok_and(|s| s.success()) {
                assert_eq!(read_file(&fifo), Err(ListError::Unreadable));
            }
        }
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
