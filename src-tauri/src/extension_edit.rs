//! Editing a saved link from the browser extension: its editor asks for the
//! link by address, gets what it shows and the names to choose from, and sends
//! back only the fields the person changed. The app stays the only writer, on
//! the path of its own editor: the journal (`Ctrl Z`), the revision, sync.
//!
//! A link is found by its address as a capture compares it, never by an id
//! alone; one in the trash is not there. An answer nobody could have typed
//! into the editor is refused.

use crate::{
    db::{self, Bookmark},
    journal::{Action, Journal},
};
use rusqlite::{Connection, OptionalExtension};
use serde::{Deserialize, Deserializer};
use serde_json::{json, Value};

/// Tags offered while typing: the most used ones. Chrome takes at most 1 MB from a host.
const TAGS: usize = 1000;
/// A longer note is left to the app: the editor does not show it, so it cannot cut it either.
const NOTES: usize = 50_000;
const TITLE: usize = 2_000;
/// More tags, or a longer one, is not a list someone typed.
const MOST_TAGS: usize = 200;
const TAG: usize = 200;

/// The fields that change; one left out stays.
#[derive(Debug, Default, Deserialize)]
pub struct Edit {
    pub url: String,
    /// The revision the editor showed; another one now is a conflict.
    pub revision: i64,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub tags: Option<Vec<String>>,
    /// The tags the editor showed. Sync adds and removes a tag without a new revision, so the list is
    /// not written over the one there is now ([`db::edited_tags`]).
    #[serde(default)]
    pub tags_before: Option<Vec<String>>,
    /// `null` is «no collection»; left out, it stays.
    #[serde(default, deserialize_with = "given")]
    pub collection_id: Option<Option<i64>>,
    #[serde(default)]
    pub notes: Option<String>,
}

fn given<'de, D: Deserializer<'de>>(d: D) -> Result<Option<Option<i64>>, D::Error> {
    Option::<i64>::deserialize(d).map(Some)
}

fn find(conn: &Connection, url: &str) -> rusqlite::Result<Option<Bookmark>> {
    conn.query_row("SELECT id FROM bookmarks WHERE url = ?1 AND deleted_at IS NULL", [url.trim()], |r| r.get(0))
        .optional()?
        .map(|id| db::get_bookmark_by_id(conn, id))
        .transpose()
}

/// What the editor shows of the link and offers to choose from; `saved: false` when it is not there.
pub fn read(conn: &Connection, url: &str) -> rusqlite::Result<Value> {
    let Some(bookmark) = find(conn, url)? else {
        return Ok(json!({ "ok": true, "saved": false }));
    };
    let collections: Vec<Value> = db::get_collections(conn)?
        .into_iter()
        .map(|c| json!({ "id": c.id, "name": c.name, "color": c.color, "parent_id": c.parent_id }))
        .collect();
    let tags: Vec<String> = db::get_tags(conn)?.into_iter().take(TAGS).map(|t| t.name).collect();
    let notes = bookmark.notes.unwrap_or_default();
    let shown = (notes.chars().count() <= NOTES).then_some(notes);
    Ok(json!({
        "ok": true,
        "saved": true,
        "bookmark": {
            "url": bookmark.url,
            "domain": bookmark.domain,
            "revision": bookmark.revision,
            "title": bookmark.title,
            "tags": bookmark.tags.unwrap_or_default(),
            "collection_id": bookmark.collection_id,
            // null: too long for the editor.
            "notes": shown,
            // Nobody has sorted or edited it: a title that changed is the site's, and one typed in the editor wins.
            "untouched": bookmark.triaged_at.is_none(),
        },
        "collections": collections,
        "tags": tags,
    }))
}

/// The reply, and the bookmark when the edit changed it.
pub type Edited = (Value, Option<Bookmark>);

/// Writes the edit. A stale revision, a link gone meanwhile or a collection gone meanwhile write
/// nothing: `conflict`, with the values of now for the editor to show.
pub fn write(conn: &Connection, journal: &mut Journal, edit: Edit) -> rusqlite::Result<Edited> {
    let conflict = |conn: &Connection| -> rusqlite::Result<Edited> {
        let mut reply = read(conn, &edit.url)?;
        reply["ok"] = json!(false);
        reply["code"] = json!("conflict");
        reply["message"] = json!("The link changed meanwhile");
        Ok((reply, None))
    };
    let title = edit.title.as_deref().map(str::trim);
    let too_long = |text: &str, most: usize| text.chars().count() > most;
    if title.is_some_and(|t| t.is_empty() || too_long(t, TITLE))
        || edit.notes.as_deref().is_some_and(|n| too_long(n, NOTES))
        || edit.tags.as_ref().is_some_and(|tags| tags.len() > MOST_TAGS || tags.iter().any(|t| too_long(t, TAG)))
    {
        return Ok((crate::capture_channel::failure("invalid_fields", "A field is empty or too long"), None));
    }
    let Some(before) = find(conn, &edit.url)? else {
        return conflict(conn);
    };
    let collection_there = match edit.collection_id {
        Some(Some(id)) => conn.query_row("SELECT EXISTS (SELECT 1 FROM collections WHERE id = ?1)", [id], |r| r.get(0))?,
        _ => true,
    };
    if before.revision != edit.revision || !collection_there {
        return conflict(conn);
    }
    let title = title.map(str::to_owned);
    let tags = match (edit.tags, edit.tags_before) {
        (Some(tags), Some(shown)) => Some(db::edited_tags(before.tags.as_deref().unwrap_or_default(), &shown, &tags)),
        (tags, _) => tags,
    };
    let (mut bookmarks, command) = journal.record(conn, Action::Edit, &[before.id], |conn| {
        db::update_bookmark(conn, before.id, title, edit.notes, None, edit.collection_id, tags).map(|b| vec![b])
    })?;
    let bookmark = bookmarks.remove(0);
    let reply = json!({ "ok": true, "revision": bookmark.revision });
    Ok((reply, command.is_some().then_some(bookmark)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::Source;

    const URL: &str = "https://sqlite.org/fts5.html";

    fn library() -> Connection {
        let conn = crate::test_support::memory_db();
        db::insert_or_update_bookmark(&conn, URL, "FTS5", None, None, None, "sqlite.org", None, Some(&["sqlite".into()]), Source::Chrome).unwrap();
        conn
    }
    fn edit(value: Value) -> Edit {
        serde_json::from_value(value).unwrap()
    }
    fn revision(conn: &Connection) -> i64 {
        read(conn, URL).unwrap()["bookmark"]["revision"].as_i64().unwrap()
    }

    #[test]
    fn reads_only_the_link_of_that_address_and_never_the_trash() {
        let conn = library();
        let dev = db::create_collection(&conn, "Dev", None, None).unwrap().id;
        let reply = read(&conn, &format!(" {URL} ")).unwrap();
        assert_eq!(reply["bookmark"]["title"], "FTS5");
        assert_eq!(reply["bookmark"]["tags"], json!(["sqlite"]));
        assert_eq!(reply["bookmark"]["notes"], "");
        assert_eq!(reply["bookmark"]["untouched"], true);
        assert_eq!(reply["collections"][0]["id"], dev);
        assert_eq!(reply["tags"], json!(["sqlite"]));
        assert!(reply["bookmark"].get("id").is_none(), "the address is the key");
        assert_eq!(read(&conn, "https://sqlite.org/").unwrap(), json!({ "ok": true, "saved": false }));
        db::trash_bookmark(&conn, find(&conn, URL).unwrap().unwrap().id).unwrap();
        assert_eq!(read(&conn, URL).unwrap()["saved"], false);
    }

    #[test]
    fn writes_the_given_fields_only_and_ctrl_z_takes_them_back() {
        let conn = library();
        let mut journal = Journal::default();
        let dev = db::create_collection(&conn, "Dev", None, None).unwrap().id;
        let (reply, changed) = write(&conn, &mut journal, edit(json!({
            "url": URL, "revision": revision(&conn), "title": " SQLite FTS5 ", "tags": ["SQLite", "search"], "collection_id": dev,
        }))).unwrap();
        assert_eq!(reply["ok"], true);
        let b = changed.unwrap();
        assert_eq!((b.title.as_str(), b.collection_id, b.notes.as_deref()), ("SQLite FTS5", Some(dev), None));
        assert_eq!(b.tags.unwrap(), ["sqlite", "search"]);
        assert!(b.triaged_at.is_some(), "sorted, as by the app's editor");
        assert_eq!(reply["revision"], b.revision);
        // Out of the collection, the rest stays.
        let (_, changed) = write(&conn, &mut journal, edit(json!({ "url": URL, "revision": b.revision, "collection_id": null, "notes": "See 4.3.4" }))).unwrap();
        let b = changed.unwrap();
        assert_eq!((b.title.as_str(), b.collection_id, b.notes.as_deref()), ("SQLite FTS5", None, Some("See 4.3.4")));
        for _ in 0..2 {
            assert!(matches!(journal.undo(&conn, None).unwrap(), crate::journal::Undo::Undone { .. }));
        }
        let back = read(&conn, URL).unwrap();
        assert_eq!((&back["bookmark"]["title"], &back["bookmark"]["tags"]), (&json!("FTS5"), &json!(["sqlite"])));
    }

    /// Sync writes a tag's link and leaves the revision (`koona_sync`'s `set_link`).
    #[test]
    fn a_tag_that_came_by_sync_meanwhile_stays() {
        let conn = library();
        let at = revision(&conn);
        let id = find(&conn, URL).unwrap().unwrap().id;
        db::link_tags(&conn, id, &["work".into()], &db::now()).unwrap();
        assert_eq!(revision(&conn), at);
        let message = json!({ "url": URL, "revision": at, "tags": ["search"], "tags_before": ["sqlite"] });
        let (reply, changed) = write(&conn, &mut Journal::default(), edit(message)).unwrap();
        assert_eq!(reply["ok"], true);
        let mut tags = changed.unwrap().tags.unwrap();
        tags.sort();
        assert_eq!(tags, ["search", "work"]);
    }

    #[test]
    fn a_change_made_meanwhile_is_a_conflict_with_the_new_values() {
        let conn = library();
        let mut journal = Journal::default();
        let stale = revision(&conn);
        let id = find(&conn, URL).unwrap().unwrap().id;
        db::update_bookmark(&conn, id, Some("From the app".into()), None, None, None, None).unwrap();
        let (reply, changed) = write(&conn, &mut journal, edit(json!({ "url": URL, "revision": stale, "title": "Mine" }))).unwrap();
        assert!(changed.is_none());
        assert_eq!((&reply["ok"], &reply["code"], &reply["bookmark"]["title"]), (&json!(false), &json!("conflict"), &json!("From the app")));
        assert_eq!(reply["bookmark"]["untouched"], false, "a person's title, not the site's");
        // A collection deleted meanwhile, then the link itself.
        let (reply, _) = write(&conn, &mut journal, edit(json!({ "url": URL, "revision": revision(&conn), "collection_id": 99 }))).unwrap();
        assert_eq!((&reply["code"], &reply["saved"]), (&json!("conflict"), &json!(true)));
        db::trash_bookmark(&conn, id).unwrap();
        let (reply, _) = write(&conn, &mut journal, edit(json!({ "url": URL, "revision": stale, "title": "Mine" }))).unwrap();
        assert_eq!((&reply["code"], &reply["saved"]), (&json!("conflict"), &json!(false)));
    }

    #[test]
    fn what_nobody_types_is_refused_and_a_long_note_is_not_shown() {
        let conn = library();
        let mut journal = Journal::default();
        let at = revision(&conn);
        for bad in [
            json!({ "title": "  " }),
            json!({ "title": "x".repeat(TITLE + 1) }),
            json!({ "tags": vec!["x"; MOST_TAGS + 1] }),
            json!({ "tags": ["x".repeat(TAG + 1)] }),
            json!({ "notes": "x".repeat(NOTES + 1) }),
        ] {
            let mut message = bad.clone();
            message["url"] = json!(URL);
            message["revision"] = json!(at);
            let (reply, changed) = write(&conn, &mut journal, edit(message)).unwrap();
            assert_eq!(reply["code"], "invalid_fields");
            assert!(changed.is_none());
        }
        assert_eq!(revision(&conn), at);
        let id = find(&conn, URL).unwrap().unwrap().id;
        db::update_bookmark(&conn, id, None, Some("x".repeat(NOTES + 1)), None, None, None).unwrap();
        assert_eq!(read(&conn, URL).unwrap()["bookmark"]["notes"], Value::Null);
    }
}
