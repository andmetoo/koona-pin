//! Koona Pin Commercial License (LICENSE-COMMERCIAL.md, see NOTICE.md in `commercial`).
//!
//! What a store of whole records (iCloud) needs of the engine: the state of one record
//! (`record_state`), the records this replica changed (`changed_since`), and the records a batch
//! left waiting (`Applied::deferred_uids`).

use crate::common::*;
use koona_sync::model::{Entity, FieldChange, Group, Vector};
use rusqlite::types::Value;
use rusqlite::Connection;
use uuid::Uuid;

fn uid(n: u128) -> Uuid {
    Uuid::from_u128(n)
}

fn field<'g>(group: &'g Group, name: &str) -> Option<&'g FieldChange> {
    group.fields.iter().find(|f| f.field == name)
}

fn own_counter(conn: &Connection) -> u64 {
    vector(conn).get(&koona_sync::replica(conn).unwrap().expect("attached"))
}

/// Every record and tombstone of a library through `record_state`, as a store of whole records
/// would hold them.
fn every_state(conn: &Connection) -> Vec<Group> {
    let mut groups = Vec::new();
    for (entity, table) in
        [(Entity::Collection, "collections"), (Entity::Tag, "tags"), (Entity::Bookmark, "bookmarks"), (Entity::Feed, "feeds")]
    {
        let kind = format!("{entity:?}").to_lowercase();
        let sql = format!("SELECT uid FROM {table} UNION SELECT uid FROM tombstones WHERE kind = '{kind}' ORDER BY 1");
        let uids: Vec<String> = conn.prepare(&sql).unwrap().query_map([], |r| r.get(0)).unwrap().map(Result::unwrap).collect();
        for u in uids {
            groups.extend(koona_sync::record_state(conn, entity, Uuid::parse_str(&u).unwrap()).unwrap());
        }
    }
    groups
}

#[test]
fn the_state_of_a_live_record_has_every_field_with_its_clock() {
    let a = library(replica_id(1));
    let id = add_bookmark(&a, uid(10), "https://example.com/a", "A").unwrap();
    set_bookmark(&a, id, "notes", Value::Text("read later".into()));
    let state = koona_sync::record_state(&a, Entity::Bookmark, uid(10)).unwrap();
    assert_eq!(state.len(), 1, "no tags, no tombstone: {state:?}");
    let record = &state[0];
    assert_eq!((record.entity, record.uid, record.gone.is_none()), (Entity::Bookmark, uid(10), true));
    assert_eq!(record.fields.len(), koona_sync::model::BOOKMARK_FIELDS.len(), "every field");
    let title = field(record, "title").unwrap();
    let notes = field(record, "notes").unwrap();
    assert_eq!(title.value, serde_json::json!("A"));
    assert_eq!(notes.value, serde_json::json!("read later"));
    assert!(notes.clock.counter > title.clock.counter, "the edit has its own, later clock");
    assert_eq!(title.clock.replica, replica_id(1));

    // The same as the full delta carries of it.
    let delta: Vec<Group> =
        koona_sync::delta_all(&a, &Vector::default(), 1 << 20).unwrap().into_iter().flat_map(|c| c.groups).collect();
    assert_eq!(delta, state);

    // A collection and a feed too; a uid never seen gives nothing.
    add_collection(&a, uid(5), "Work").unwrap();
    follow(&a, uid(6), "https://example.com/feed.xml", Some("Feed"), "feeds").unwrap();
    let collection = koona_sync::record_state(&a, Entity::Collection, uid(5)).unwrap();
    assert_eq!(field(&collection[0], "name").unwrap().value, serde_json::json!("Work"));
    let feed = koona_sync::record_state(&a, Entity::Feed, uid(6)).unwrap();
    assert_eq!(field(&feed[0], "title").unwrap().value, serde_json::json!("Feed"));
    assert!(koona_sync::record_state(&a, Entity::Bookmark, uid(99)).unwrap().is_empty());
    assert!(koona_sync::record_state(&a, Entity::Collection, uid(10)).unwrap().is_empty(), "the kind must match");
    assert!(
        matches!(koona_sync::record_state(&a, Entity::Link, uid(10)), Err(koona_sync::Error::NotARecord(Entity::Link))),
        "tags of a bookmark are not a record"
    );
    assert!(matches!(koona_sync::placeholder_fields(&a, Entity::Link, uid(10)), Err(koona_sync::Error::NotARecord(_))));
    assert!(koona_sync::placeholder_fields(&a, Entity::Bookmark, uid(10)).unwrap().is_empty());
    assert!(koona_sync::placeholder_fields(&a, Entity::Bookmark, uid(99)).unwrap().is_empty());
}

#[test]
fn the_state_of_a_bookmark_has_its_tags_with_their_clocks() {
    let a = library(replica_id(1));
    let id = add_bookmark(&a, uid(10), "https://example.com/a", "A").unwrap();
    tag(&a, id, uid(40), "rust");
    tag(&a, id, uid(41), "sqlite");
    let sqlite: i64 = one(&a, "SELECT id FROM tags WHERE name = 'sqlite'");
    untag(&a, id, sqlite);
    let state = koona_sync::record_state(&a, Entity::Bookmark, uid(10)).unwrap();
    assert_eq!(state.iter().map(|g| g.entity).collect::<Vec<_>>(), [Entity::Bookmark, Entity::Link]);
    let links = &state[1];
    assert_eq!(links.uid, uid(10), "the tags go by the bookmark's uid");
    let rust = field(links, &uid(40).to_string()).unwrap();
    let removed = field(links, &uid(41).to_string()).unwrap();
    assert_eq!(rust.value, serde_json::json!(true));
    assert_eq!(removed.value, serde_json::json!(false), "a removed tag stays, so the removal wins elsewhere");
    assert!(removed.clock.counter > rust.clock.counter);
    // The tags themselves are records of their own.
    let tag_state = koona_sync::record_state(&a, Entity::Tag, uid(40)).unwrap();
    assert_eq!(field(&tag_state[0], "name").unwrap().value, serde_json::json!("rust"));
}

#[test]
fn the_state_of_a_purged_record_is_its_tombstone() {
    let a = library(replica_id(1));
    let id = add_bookmark(&a, uid(10), "https://example.com/a", "A").unwrap();
    tag(&a, id, uid(40), "rust");
    set_bookmark(&a, id, "deleted_at", Value::Text(now(&a)));
    purge(&a, id);
    let state = koona_sync::record_state(&a, Entity::Bookmark, uid(10)).unwrap();
    assert_eq!(state.len(), 1, "{state:?}");
    let gone = state[0].gone.as_ref().expect("a tombstone");
    assert_eq!((state[0].entity, state[0].uid, state[0].fields.is_empty()), (Entity::Bookmark, uid(10), true));
    assert_eq!((gone.merged_into, gone.clock.replica), (None, replica_id(1)));
    assert!(gone.clock.counter > 0);

    // Applied on another replica that has the record, it goes there too.
    let b = library(replica_id(2));
    assert!(sync(&a, &b, 1 << 20));
    assert_eq!(one::<i64>(&b, "SELECT count(*) FROM bookmarks"), 0);
}

#[test]
fn the_state_of_a_merged_record_names_the_survivor() {
    let a = library(replica_id(1));
    let b = library(replica_id(2));
    add_bookmark(&a, uid(30), "https://example.com/same", "on a").unwrap();
    add_bookmark(&b, uid(20), "https://example.com/same", "on b").unwrap();
    assert!(sync(&b, &a, 1 << 20));
    let merged = koona_sync::record_state(&a, Entity::Bookmark, uid(30)).unwrap();
    assert_eq!(merged.len(), 1, "{merged:?}");
    assert!(merged[0].fields.is_empty());
    assert_eq!(merged[0].gone.as_ref().unwrap().merged_into, Some(uid(20)));
    let survivor = koona_sync::record_state(&a, Entity::Bookmark, uid(20)).unwrap();
    assert_eq!((survivor.len(), survivor[0].gone.is_none()), (1, true));
}

/// A field this replica holds no value for yet has a placeholder clock (counter 0): its state
/// leaves it out, as a delta does, and `changed_since` never names the record for it.
#[test]
fn placeholder_clocks_are_left_out() {
    let a = library(replica_id(1));
    let parent = add_collection(&a, uid(50), "Parent").unwrap();
    let child = add_collection(&a, uid(7), "Child").unwrap();
    set_parent(&a, child, Some(parent));
    let child_state = koona_sync::record_state(&a, Entity::Collection, uid(7)).unwrap();

    // The child alone: its parent is unknown, so the parent waits behind a placeholder.
    let b = library(replica_id(2));
    let before = own_counter(&b);
    let applied = koona_sync::apply(&b, &child_state).unwrap();
    assert_eq!(applied.deferred_uids, [uid(7)]);
    let child_b: i64 = one(&b, "SELECT id FROM collections WHERE name = 'Child'");
    assert_eq!(
        one::<i64>(&b, &format!("SELECT counter FROM sync_clock WHERE entity = 0 AND row = {child_b} AND field = 4")),
        0,
        "a placeholder"
    );
    let state = koona_sync::record_state(&b, Entity::Collection, uid(7)).unwrap();
    assert!(field(&state[0], "parent").is_none(), "{state:?}");
    assert!(field(&state[0], "name").is_some());
    assert_eq!(koona_sync::placeholder_fields(&b, Entity::Collection, uid(7)).unwrap(), ["parent"]);
    assert!(koona_sync::changed_since(&b, before).unwrap().is_empty(), "nothing of b's own");
    assert!(koona_sync::changed_since(&b, 0).unwrap().is_empty());

    // b renames the child: its own state is not whole, so a replica that never had the child
    // defers it on b's state alone.
    b.execute("UPDATE collections SET name = 'Renamed' WHERE id = ?1", [child_b]).unwrap();
    let renamed = koona_sync::record_state(&b, Entity::Collection, uid(7)).unwrap();
    let fresh = library(replica_id(3));
    assert_eq!(koona_sync::apply(&fresh, &renamed).unwrap().deferred_uids, [uid(7)]);
    assert_eq!(one::<i64>(&fresh, "SELECT count(*) FROM collections"), 0);

    // A store of one copy per record keeps the placeholder fields from the copy it holds (a's):
    // the joined copy is whole, and with its parent it lands nested and renamed.
    let mut joined = renamed.clone();
    for name in koona_sync::placeholder_fields(&b, Entity::Collection, uid(7)).unwrap() {
        if field(&joined[0], &name).is_none() {
            joined[0].fields.push(field(&child_state[0], &name).unwrap().clone());
        }
    }
    let mut batch = koona_sync::record_state(&a, Entity::Collection, uid(50)).unwrap();
    batch.extend(joined);
    let applied = koona_sync::apply(&fresh, &batch).unwrap();
    assert!(applied.deferred_uids.is_empty(), "{:?}", applied.deferred_uids);
    assert_eq!(
        one::<String>(&fresh, "SELECT c.name || ' in ' || p.name FROM collections c JOIN collections p ON p.id = c.parent_id"),
        "Renamed in Parent"
    );

    // Once b gets the parent, the placeholder is gone.
    let applied = koona_sync::apply(&b, &koona_sync::record_state(&a, Entity::Collection, uid(50)).unwrap()).unwrap();
    assert!(applied.deferred_uids.is_empty());
    assert!(koona_sync::apply(&b, &child_state).unwrap().deferred_uids.is_empty());
    assert!(koona_sync::placeholder_fields(&b, Entity::Collection, uid(7)).unwrap().is_empty());
}

#[test]
fn changed_since_names_only_this_replicas_changes() {
    let a = library(replica_id(1));
    let b = library(replica_id(2));
    let peer = add_bookmark(&a, uid(10), "https://example.com/a", "A").unwrap();
    tag(&a, peer, uid(40), "rust");
    add_collection(&a, uid(5), "Work").unwrap();
    add_bookmark(&b, uid(11), "https://example.com/b", "B").unwrap();
    let before = own_counter(&b);
    assert!(sync(&a, &b, 1 << 20));
    assert_eq!(own_counter(&b), before, "applying a peer's changes is none of b's");
    assert!(koona_sync::changed_since(&b, before).unwrap().is_empty());
    assert_eq!(koona_sync::changed_since(&b, 0).unwrap(), [(Entity::Bookmark, uid(11))]);

    // b's own edits after the counter: a peer's bookmark retitled, retagged, a new collection,
    // a purge, a feed. Ordered by entity, then uid.
    let id: i64 = one(&b, &format!("SELECT id FROM bookmarks WHERE uid = '{}'", uid(10)));
    set_bookmark(&b, id, "title", Value::Text("A, edited".into()));
    add_collection(&b, uid(6), "Home").unwrap();
    let own: i64 = one(&b, &format!("SELECT id FROM bookmarks WHERE uid = '{}'", uid(11)));
    tag(&b, own, uid(40), "rust");
    set_bookmark(&b, own, "deleted_at", Value::Text(now(&b)));
    purge(&b, own);
    follow(&b, uid(7), "https://example.com/feed.xml", None, "feeds").unwrap();
    assert_eq!(
        koona_sync::changed_since(&b, before).unwrap(),
        [(Entity::Collection, uid(6)), (Entity::Bookmark, uid(10)), (Entity::Bookmark, uid(11)), (Entity::Feed, uid(7))]
    );
    // Only what came after the given counter.
    let later = own_counter(&b);
    let tagged = add_bookmark(&b, uid(12), "https://example.com/c", "C").unwrap();
    tag(&b, tagged, uid(41), "new");
    assert_eq!(koona_sync::changed_since(&b, later).unwrap(), [(Entity::Tag, uid(41)), (Entity::Bookmark, uid(12))]);
    assert!(koona_sync::changed_since(&b, own_counter(&b)).unwrap().is_empty());
}

#[test]
fn a_tag_change_alone_names_its_bookmark() {
    let a = library(replica_id(1));
    let id = add_bookmark(&a, uid(10), "https://example.com/a", "A").unwrap();
    tag(&a, id, uid(40), "rust");
    let before = own_counter(&a);
    let rust: i64 = one(&a, "SELECT id FROM tags WHERE name = 'rust'");
    untag(&a, id, rust);
    assert_eq!(koona_sync::changed_since(&a, before).unwrap(), [(Entity::Bookmark, uid(10))]);
}

#[test]
fn changed_since_reads_on_the_change_indexes() {
    let a = library(replica_id(1));
    let plan = |sql: &str| -> String {
        let mut stmt = a.prepare(&format!("EXPLAIN QUERY PLAN {sql}")).unwrap();
        let rows: Vec<String> = stmt.query_map([1, 0], |r| r.get(3)).unwrap().map(Result::unwrap).collect();
        rows.join("; ")
    };
    let clocks = plan("SELECT entity, row FROM sync_clock WHERE origin = ?1 AND counter > ?2");
    assert!(clocks.contains("COVERING INDEX sync_clock_change"), "{clocks}");
    let gone = plan("SELECT kind, uid FROM tombstones WHERE origin = ?1 AND counter > ?2");
    assert!(gone.contains("INDEX tombstones_change"), "{gone}");
}

#[test]
fn changed_since_needs_sync_turned_on() {
    // A library never attached: the engine's functions answer replica 0.
    let fresh = rusqlite::Connection::open_in_memory().unwrap();
    stub_app_functions(&fresh);
    koona_sync::register(&fresh).unwrap();
    assert!(matches!(koona_sync::changed_since(&fresh, 0), Err(koona_sync::Error::NotAttached)));
}

#[test]
fn deferred_uids_name_the_waiting_records_until_what_they_need_arrives() {
    let a = library(replica_id(1));
    let work = add_collection(&a, uid(5), "Work").unwrap();
    let filed = add_bookmark(&a, uid(10), "https://example.com/a", "A").unwrap();
    set_bookmark(&a, filed, "collection_id", Value::Integer(work));
    let tagged = add_bookmark(&a, uid(11), "https://example.com/b", "B").unwrap();
    tag(&a, tagged, uid(40), "rust");
    add_bookmark(&a, uid(12), "https://example.com/c", "C").unwrap();

    let state = |entity, n| koona_sync::record_state(&a, entity, uid(n)).unwrap();
    let b = library(replica_id(2));
    // The bookmarks first: one waits for its collection, one's tags wait for their tag.
    let mut batch = state(Entity::Bookmark, 10);
    batch.extend(state(Entity::Bookmark, 11));
    batch.extend(state(Entity::Bookmark, 12));
    let applied = koona_sync::apply(&b, &batch).unwrap();
    assert_eq!(applied.deferred_uids, [uid(10), uid(11)]);
    assert_eq!(applied.deferred, 2);
    assert_eq!(one::<i64>(&b, "SELECT count(*) FROM bookmarks"), 2, "the tagged one is here, its tag is not");

    // Applying the same again changes nothing and still names them.
    assert_eq!(koona_sync::apply(&b, &batch).unwrap().deferred_uids, [uid(10), uid(11)]);

    // The collection and the tag arrive; the waiting ones apply cleanly with them.
    let mut batch = state(Entity::Collection, 5);
    batch.extend(state(Entity::Tag, 40));
    batch.extend(state(Entity::Bookmark, 10));
    batch.extend(state(Entity::Bookmark, 11));
    let applied = koona_sync::apply(&b, &batch).unwrap();
    assert!(applied.deferred_uids.is_empty(), "{:?}", applied.deferred_uids);
    assert_eq!(applied.deferred, 0);
    assert_eq!(dump(&a), dump(&b));
}

#[test]
fn a_record_merged_into_one_not_here_waits_by_its_own_uid() {
    let a = library(replica_id(1));
    let b = library(replica_id(2));
    add_bookmark(&a, uid(30), "https://example.com/same", "on a").unwrap();
    add_bookmark(&b, uid(20), "https://example.com/same", "on b").unwrap();
    assert!(sync(&b, &a, 1 << 20));
    let c = library(replica_id(3));
    // c gets the merged record's state (tombstone with `merged_into`) and a change for it.
    let applied = koona_sync::apply(&c, &koona_sync::record_state(&a, Entity::Bookmark, uid(30)).unwrap()).unwrap();
    assert!(applied.deferred_uids.is_empty(), "a tombstone of a record not here just waits as a tombstone");
    let edit = Group {
        entity: Entity::Bookmark,
        uid: uid(30),
        fields: koona_sync::record_state(&a, Entity::Bookmark, uid(20)).unwrap()[0].fields.clone(),
        gone: None,
    };
    let applied = koona_sync::apply(&c, &[edit]).unwrap();
    assert_eq!(applied.deferred_uids, [uid(30)]);
    let applied = koona_sync::apply(&c, &every_state(&a)).unwrap();
    assert!(applied.deferred_uids.is_empty());
    assert_eq!(dump(&a), dump(&c));
}

/// Every record's state, applied on an empty replica in one batch, gives the same library.
#[test]
fn every_records_state_rebuilds_the_library() {
    let a = library(replica_id(1));
    let b = library(replica_id(2));
    let work = add_collection(&a, uid(5), "Work").unwrap();
    let docs = add_collection(&a, uid(6), "Docs").unwrap();
    set_parent(&a, docs, Some(work));
    let one_id = add_bookmark(&a, uid(10), "https://example.com/a", "A").unwrap();
    set_bookmark(&a, one_id, "collection_id", Value::Integer(docs));
    tag(&a, one_id, uid(40), "rust");
    tag(&a, one_id, uid(41), "sqlite");
    let gone = add_bookmark(&a, uid(11), "https://example.com/b", "B").unwrap();
    set_bookmark(&a, gone, "deleted_at", Value::Text(now(&a)));
    purge(&a, gone);
    add_bookmark(&a, uid(30), "https://example.com/same", "on a").unwrap();
    add_bookmark(&b, uid(20), "https://example.com/same", "on b").unwrap();
    follow(&a, uid(7), "https://example.com/feed.xml", None, "feeds").unwrap();
    assert!(sync(&b, &a, 1 << 20));

    let c = library(replica_id(3));
    let applied = koona_sync::apply(&c, &every_state(&a)).unwrap();
    assert!(applied.deferred_uids.is_empty(), "{:?}", applied.deferred_uids);
    assert_eq!(dump(&a), dump(&c));
    check_invariants(&c);
}

/// A whole record joined from two copies may name a field twice: a new record takes the later
/// clock whatever the order, as a record that is here does.
#[test]
fn a_field_named_twice_takes_the_later_clock_on_a_new_record() {
    let a = library(replica_id(1));
    let id = add_bookmark(&a, uid(10), "https://example.com/a", "Old").unwrap();
    let old = koona_sync::record_state(&a, Entity::Bookmark, uid(10)).unwrap();
    set_bookmark(&a, id, "title", Value::Text("New".into()));
    let new = koona_sync::record_state(&a, Entity::Bookmark, uid(10)).unwrap();
    let stale_title = field(&old[0], "title").unwrap().clone();
    for (n, stale_first) in [(2u8, true), (3, false)] {
        let mut group = new[0].clone();
        if stale_first {
            group.fields.insert(0, stale_title.clone());
        } else {
            group.fields.push(stale_title.clone());
        }
        let b = library(replica_id(n));
        assert!(koona_sync::apply(&b, &[group]).unwrap().deferred_uids.is_empty());
        assert_eq!(one::<String>(&b, "SELECT title FROM bookmarks"), "New", "stale title first: {stale_first}");
        assert_eq!(dump(&a), dump(&b));
    }
}

/// The later copy of a field named twice refers to a collection not here yet: the new record
/// waits for it, whatever the order, instead of taking the older copy.
#[test]
fn a_later_copy_that_waits_keeps_a_new_record_waiting() {
    let a = library(replica_id(1));
    let first = add_collection(&a, uid(5), "First").unwrap();
    let second = add_collection(&a, uid(6), "Second").unwrap();
    let id = add_bookmark(&a, uid(10), "https://example.com/a", "A").unwrap();
    set_bookmark(&a, id, "collection_id", Value::Integer(first));
    let older = field(&koona_sync::record_state(&a, Entity::Bookmark, uid(10)).unwrap()[0], "collection").unwrap().clone();
    set_bookmark(&a, id, "collection_id", Value::Integer(second));
    let newer = koona_sync::record_state(&a, Entity::Bookmark, uid(10)).unwrap();
    let first_state = koona_sync::record_state(&a, Entity::Collection, uid(5)).unwrap();
    for (n, older_first) in [(2u8, true), (3, false)] {
        let mut group = newer[0].clone();
        if older_first {
            group.fields.insert(0, older.clone());
        } else {
            group.fields.push(older.clone());
        }
        let b = library(replica_id(n));
        // Only the older collection is here.
        koona_sync::apply(&b, &first_state).unwrap();
        let applied = koona_sync::apply(&b, &[group]).unwrap();
        assert_eq!(applied.deferred_uids, [uid(10)], "older copy first: {older_first}");
        assert_eq!(one::<i64>(&b, "SELECT count(*) FROM bookmarks"), 0);
        let mut rest = koona_sync::record_state(&a, Entity::Collection, uid(6)).unwrap();
        rest.extend(newer.clone());
        assert!(koona_sync::apply(&b, &rest).unwrap().deferred_uids.is_empty());
        assert_eq!(dump(&a), dump(&b));
    }
}

/// A newer copy of a repeated field that the field does not take is ignored, as it is for a
/// record that is here: the older valid copy makes the record, whatever the order.
#[test]
fn an_invalid_newer_copy_is_ignored_on_a_new_record() {
    let a = library(replica_id(1));
    add_bookmark(&a, uid(10), "https://example.com/a", "A").unwrap();
    let state = koona_sync::record_state(&a, Entity::Bookmark, uid(10)).unwrap();
    let valid = field(&state[0], "reading_progress").unwrap().clone();
    let mut invalid = valid.clone();
    invalid.value = serde_json::json!(1.7);
    invalid.clock.hlc = koona_sync::model::Hlc(valid.clock.hlc.0 + 1);
    for (n, invalid_first) in [(2u8, true), (3, false)] {
        let mut group = state[0].clone();
        group.fields.retain(|f| f.field != "reading_progress");
        if invalid_first {
            group.fields.extend([invalid.clone(), valid.clone()]);
        } else {
            group.fields.extend([valid.clone(), invalid.clone()]);
        }
        let b = library(replica_id(n));
        let applied = koona_sync::apply(&b, &[group]).unwrap();
        assert!(applied.deferred_uids.is_empty(), "invalid copy first: {invalid_first}");
        assert_eq!(dump(&a), dump(&b));
    }
}

/// A field with no clock at all (here: a record whose clocks are lost) is left out of the state
/// and named by `placeholder_fields`, so the two always agree.
#[test]
fn a_field_without_any_clock_is_named_as_a_placeholder() {
    let a = library(replica_id(1));
    let id = add_bookmark(&a, uid(10), "https://example.com/a", "A").unwrap();
    set_bookmark(&a, id, "title", Value::Text("B".into()));
    a.execute("DELETE FROM sync_clock WHERE entity = 2 AND row = ?1 AND field = -1", [id]).unwrap();
    let state = koona_sync::record_state(&a, Entity::Bookmark, uid(10)).unwrap();
    let kept: Vec<&str> = state[0].fields.iter().map(|f| f.field.as_str()).collect();
    assert_eq!(kept, ["title"], "only the field with its own clock");
    let placeholders = koona_sync::placeholder_fields(&a, Entity::Bookmark, uid(10)).unwrap();
    let mut all: Vec<&str> = kept.iter().copied().chain(placeholders.iter().map(String::as_str)).collect();
    all.sort_unstable();
    let mut expected: Vec<&str> = koona_sync::model::BOOKMARK_FIELDS.to_vec();
    expected.sort_unstable();
    assert_eq!(all, expected, "every field is either in the state or a placeholder");
}
