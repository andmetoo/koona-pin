//! Koona Pin Commercial License (LICENSE-COMMERCIAL.md, see NOTICE.md in `commercial`).
//!
//! The edits a person makes, drawn at random from small pools of addresses, names, tags and feeds
//! (so they collide, also when an address or a name is changed), and applied as the app's own
//! writes. Shared by the convergence tests of the engine and of the stores built on it (the
//! iCloud driver includes this file and `common.rs` by path).

#![allow(dead_code)]

use crate::common::*;
use proptest::prelude::*;
use rusqlite::types::Value;
use rusqlite::Connection;
use uuid::Uuid;

pub const URLS: usize = 6;
pub const COLLECTION_NAMES: [&str; 3] = ["Reading", "Work", "Later"];
pub const TAG_NAMES: [&str; 4] = ["rust", "sqlite", "news", "music"];
/// Few feed addresses, so two replicas follow the same one (NP-130).
pub const FEED_URLS: usize = 3;
/// `later` stands for a place a newer build knows: it travels as it is.
pub const DESTINATIONS: [&str; 4] = ["feeds", "inbox", "notify", "later"];

#[derive(Debug, Clone)]
pub enum Op {
    Add { url: usize, title: u8, uid: u128 },
    Title { pick: u16, title: u8 },
    Notes { pick: u16, notes: u8 },
    Favorite { pick: u16 },
    Move { pick: u16, to: u16 },
    NewCollection { name: usize, uid: u128 },
    Tag { pick: u16, name: usize, uid: u128 },
    Untag { pick: u16, which: u16 },
    Trash { pick: u16 },
    Restore { pick: u16 },
    Purge { pick: u16 },
    DeleteCollection { pick: u16 },
    /// A collection into another, or to the top level; refused, as in the app, into itself or
    /// one of its own (schema 15).
    Nest { pick: u16, to: u16 },
    /// A new address; refused, as in the app, when another bookmark has it.
    Address { pick: u16, url: usize },
    Rename { pick: u16, name: usize },
    /// Into Reading (unread, from the start) or out of it (Р-69).
    Reading { pick: u16 },
    /// Read so far; at 1 it is read.
    Progress { pick: u16, tenths: u8 },
    /// Marked read, or unread again.
    Read { pick: u16 },
    /// Follows a feed; an address already followed here is left as it is (NP-130).
    Follow { url: usize, title: Option<u8>, destination: usize, uid: u128 },
    /// The person's name for a feed, or none.
    FeedTitle { pick: u16, title: Option<u8> },
    Destination { pick: u16, destination: usize },
    Unfollow { pick: u16 },
    /// A feed moved to another address; refused when another feed has it.
    FeedAddress { pick: u16, url: usize },
}

pub fn op() -> impl Strategy<Value = Op> {
    let pick = any::<u16>();
    prop_oneof![
        4 => (0..URLS, any::<u8>(), any::<u128>()).prop_map(|(url, title, uid)| Op::Add { url, title, uid }),
        2 => (pick, any::<u8>()).prop_map(|(pick, title)| Op::Title { pick, title }),
        1 => (pick, any::<u8>()).prop_map(|(pick, notes)| Op::Notes { pick, notes }),
        1 => pick.prop_map(|pick| Op::Favorite { pick }),
        2 => (pick, any::<u16>()).prop_map(|(pick, to)| Op::Move { pick, to }),
        2 => (0..COLLECTION_NAMES.len(), any::<u128>()).prop_map(|(name, uid)| Op::NewCollection { name, uid }),
        3 => (pick, 0..TAG_NAMES.len(), any::<u128>()).prop_map(|(pick, name, uid)| Op::Tag { pick, name, uid }),
        1 => (pick, any::<u16>()).prop_map(|(pick, which)| Op::Untag { pick, which }),
        2 => pick.prop_map(|pick| Op::Trash { pick }),
        1 => pick.prop_map(|pick| Op::Restore { pick }),
        2 => pick.prop_map(|pick| Op::Purge { pick }),
        1 => pick.prop_map(|pick| Op::DeleteCollection { pick }),
        2 => (pick, any::<u16>()).prop_map(|(pick, to)| Op::Nest { pick, to }),
        1 => (pick, 0..URLS).prop_map(|(pick, url)| Op::Address { pick, url }),
        1 => (pick, 0..COLLECTION_NAMES.len()).prop_map(|(pick, name)| Op::Rename { pick, name }),
        2 => pick.prop_map(|pick| Op::Reading { pick }),
        2 => (pick, 0u8..=10).prop_map(|(pick, tenths)| Op::Progress { pick, tenths }),
        1 => pick.prop_map(|pick| Op::Read { pick }),
        3 => (0..FEED_URLS, prop::option::of(0u8..3), 0..DESTINATIONS.len(), any::<u128>())
            .prop_map(|(url, title, destination, uid)| Op::Follow { url, title, destination, uid }),
        1 => (pick, prop::option::of(0u8..3)).prop_map(|(pick, title)| Op::FeedTitle { pick, title }),
        1 => (pick, 0..DESTINATIONS.len()).prop_map(|(pick, destination)| Op::Destination { pick, destination }),
        1 => pick.prop_map(|pick| Op::Unfollow { pick }),
        1 => (pick, 0..FEED_URLS).prop_map(|(pick, url)| Op::FeedAddress { pick, url }),
    ]
}

pub fn pick(conn: &Connection, sql: &str, n: u16) -> Option<i64> {
    let all = ids(conn, sql);
    (!all.is_empty()).then(|| all[n as usize % all.len()])
}

/// A uid from the generated number: random high bits (which record survives a merge), a serial
/// below, so two records never share one.
pub fn uid_from(n: u128, serial: &mut u64) -> Uuid {
    *serial += 1;
    Uuid::from_u128((n >> 64) << 64 | u128::from(*serial))
}

pub fn feed_url(n: usize) -> String {
    format!("https://site{n}.example/feed.xml")
}

pub fn edit(conn: &Connection, op: &Op, serial: &mut u64) {
    let bookmark = |n| pick(conn, "SELECT id FROM bookmarks ORDER BY id", n);
    let feed = |n| pick(conn, "SELECT id FROM feeds ORDER BY id", n);
    match op {
        Op::Follow { url, title, destination, uid } => {
            let title = title.map(|t| format!("feed {t}"));
            follow(conn, uid_from(*uid, serial), &feed_url(*url), title.as_deref(), DESTINATIONS[*destination]);
        }
        Op::FeedTitle { pick, title } => {
            if let Some(id) = feed(*pick) {
                set_feed(conn, id, "title", title.map_or(Value::Null, |t| Value::Text(format!("feed {t}"))));
            }
        }
        Op::Destination { pick, destination } => {
            if let Some(id) = feed(*pick) {
                set_feed(conn, id, "destination", Value::Text(DESTINATIONS[*destination].into()));
            }
        }
        Op::Unfollow { pick } => {
            if let Some(id) = feed(*pick) {
                unfollow(conn, id);
            }
        }
        Op::FeedAddress { pick, url } => {
            if let Some(id) = feed(*pick) {
                conn.execute("UPDATE OR IGNORE feeds SET url = ?1 WHERE id = ?2", rusqlite::params![feed_url(*url), id])
                    .unwrap();
            }
        }
        Op::Add { url, title, uid } => {
            add_bookmark(conn, uid_from(*uid, serial), &format!("https://site{url}.example/page"), &format!("title {title}"));
        }
        Op::Address { pick, url } => {
            if let Some(id) = bookmark(*pick) {
                let url = format!("https://site{url}.example/page");
                let taken: bool = one(conn, &format!("SELECT EXISTS (SELECT 1 FROM bookmarks WHERE url = '{url}')"));
                if !taken {
                    conn.execute(
                        "UPDATE bookmarks SET url = ?1, domain = np_domain(?1), url_key = np_url_key(?1) WHERE id = ?2",
                        rusqlite::params![url, id],
                    )
                    .unwrap();
                }
            }
        }
        Op::Rename { pick: p, name } => {
            if let Some(id) = pick(conn, "SELECT id FROM collections ORDER BY id", *p) {
                conn.execute(
                    "UPDATE OR IGNORE collections SET name = ?1 WHERE id = ?2",
                    rusqlite::params![COLLECTION_NAMES[*name], id],
                )
                .unwrap();
            }
        }
        Op::Title { pick, title } => {
            if let Some(id) = bookmark(*pick) {
                set_bookmark(conn, id, "title", Value::Text(format!("title {}", title % 5)));
            }
        }
        Op::Notes { pick, notes } => {
            if let Some(id) = bookmark(*pick) {
                let value = if notes % 3 == 0 { Value::Null } else { Value::Text(format!("notes {}", notes % 4)) };
                set_bookmark(conn, id, "notes", value);
            }
        }
        Op::Favorite { pick } => {
            if let Some(id) = bookmark(*pick) {
                let fav: i64 = one(conn, &format!("SELECT is_favorite FROM bookmarks WHERE id = {id}"));
                set_bookmark(conn, id, "is_favorite", Value::Integer(1 - fav));
            }
        }
        Op::Move { pick: b, to } => {
            if let Some(id) = bookmark(*b) {
                let collections = ids(conn, "SELECT id FROM collections ORDER BY id");
                let target = match *to as usize % (collections.len() + 1) {
                    0 => Value::Null,
                    i => Value::Integer(collections[i - 1]),
                };
                set_bookmark(conn, id, "collection_id", target);
            }
        }
        Op::NewCollection { name, uid } => {
            add_collection(conn, uid_from(*uid, serial), COLLECTION_NAMES[*name]);
        }
        Op::Tag { pick, name, uid } => {
            if let Some(id) = bookmark(*pick) {
                tag(conn, id, uid_from(*uid, serial), TAG_NAMES[*name]);
            }
        }
        Op::Untag { pick: p, which } => {
            if let Some(id) = bookmark(*p) {
                if let Some(t) = pick(conn, &format!("SELECT tag_id FROM bookmark_tags WHERE bookmark_id = {id} ORDER BY tag_id"), *which) {
                    untag(conn, id, t);
                }
            }
        }
        Op::Trash { pick } => {
            if let Some(id) = bookmark(*pick) {
                set_bookmark(conn, id, "deleted_at", Value::Text(now(conn)));
            }
        }
        Op::Restore { pick: p } => {
            if let Some(id) = pick(conn, "SELECT id FROM bookmarks WHERE deleted_at IS NOT NULL ORDER BY id", *p) {
                set_bookmark(conn, id, "deleted_at", Value::Null);
            }
        }
        Op::Purge { pick: p } => {
            if let Some(id) = pick(conn, "SELECT id FROM bookmarks WHERE deleted_at IS NOT NULL ORDER BY id", *p) {
                purge(conn, id);
            }
        }
        Op::DeleteCollection { pick: p } => {
            if let Some(id) = pick(conn, "SELECT id FROM collections ORDER BY id", *p) {
                delete_collection(conn, id);
            }
        }
        Op::Nest { pick: p, to } => {
            if let Some(id) = pick(conn, "SELECT id FROM collections ORDER BY id", *p) {
                let collections = ids(conn, "SELECT id FROM collections ORDER BY id");
                let target = match *to as usize % (collections.len() + 1) {
                    0 => None,
                    i => Some(collections[i - 1]),
                };
                let inside: bool = target.is_some_and(|t| {
                    one(conn, &format!("WITH RECURSIVE up(id) AS (SELECT {t} UNION SELECT c.parent_id FROM collections c JOIN up ON c.id = up.id WHERE c.parent_id IS NOT NULL) SELECT EXISTS (SELECT 1 FROM up WHERE id = {id})"))
                });
                if !inside {
                    set_parent(conn, id, target);
                }
            }
        }
        // The writes of `reading.rs`: several fields in one statement.
        Op::Reading { pick } => {
            if let Some(id) = bookmark(*pick) {
                conn.execute(
                    "UPDATE bookmarks SET reading_at = CASE WHEN reading_at IS NULL THEN ?2 END,
                         read_at = CASE WHEN reading_at IS NULL THEN NULL ELSE read_at END,
                         reading_progress = CASE WHEN reading_at IS NULL AND read_at IS NOT NULL THEN 0 ELSE reading_progress END
                     WHERE id = ?1",
                    rusqlite::params![id, now(conn)],
                )
                .unwrap();
            }
        }
        Op::Progress { pick, tenths } => {
            if let Some(id) = bookmark(*pick) {
                conn.execute(
                    "UPDATE bookmarks SET reading_progress = ?2,
                         read_at = CASE WHEN ?2 >= 1 THEN COALESCE(read_at, ?3) ELSE read_at END
                     WHERE id = ?1",
                    rusqlite::params![id, f64::from(*tenths) / 10.0, now(conn)],
                )
                .unwrap();
            }
        }
        Op::Read { pick } => {
            if let Some(id) = bookmark(*pick) {
                conn.execute(
                    "UPDATE bookmarks SET read_at = CASE WHEN read_at IS NULL THEN ?2 END,
                         reading_progress = CASE WHEN read_at IS NULL THEN 1 ELSE 0 END
                     WHERE id = ?1",
                    rusqlite::params![id, now(conn)],
                )
                .unwrap();
            }
        }
    }
}

