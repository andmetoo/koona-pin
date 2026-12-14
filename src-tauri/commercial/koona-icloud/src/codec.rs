//! Koona Pin Commercial License (LICENSE-COMMERCIAL.md, see NOTICE.md in `commercial`).
//!
//! What a record holds in iCloud: the engine's groups of one record ([`koona_sync::record_state`])
//! to and from the bytes of `s`, and the kind and model version that go beside them in `k` and `n`.
//!
//! `s` is raw deflate of one JSON object, fixed for good:
//!
//! ```json
//! {"v":1,
//!  "r":["<replica uuid>", …],
//!  "f":{"<field>":[value, hlc, r, counter]},
//!  "l":{"<tag uid>":[true|false, hlc, r, counter]},
//!  "g":[hlc, r, counter, "<merged into uid>"|null],
//!  "m":<minimum model>}
//! ```
//!
//! - `v` is the version of this layout. A larger one is kept whole and never read.
//! - `r` names the replicas of the clocks below; a clock refers to one by its place in `r`.
//! - `f` holds every field with the clock it was last written at, `l` the tags a bookmark has
//!   (`true`) or had (`false`), `g` the tombstone. A record with `g` is gone for good: it carries
//!   no `f` and no `l`.
//! - `m` is the minimum reader: a build whose model is older keeps the record whole, applies none
//!   of it and never writes over it.
//!
//! What a build does not know it keeps and sends on with its own edits: a field of `f` it has no
//! column for (the value byte for byte), elements after the fourth of an entry, and members of the
//! object it has no name for (byte for byte). Two rules for whoever adds one: a new member must not
//! refer to `r` by place, because `r` is written anew with every save; and a change that an older
//! build must not join field by field sets `m`.

use flate2::read::DeflateDecoder;
use flate2::write::DeflateEncoder;
use flate2::Compression;
use koona_sync::model::{Clock, Entity, FieldChange, Gone, Group, Hlc};
use serde::{Deserialize, Serialize};
use serde_json::value::RawValue;
use std::collections::BTreeMap;
use std::io::{Read as _, Write as _};
use uuid::Uuid;

/// The layout of `s` this build writes and the newest it reads (`v`).
pub const FORMAT: u64 = 1;
/// The model version of this build (`n`): the engine's schema of synced fields. A new synced
/// field, kind or section moves it on.
pub const MODEL: i64 = koona_sync::library::SCHEMA as i64;
/// A note's text may take this many bytes; a longer one is not sent (and reported), so that a
/// long note does not make every edit of its bookmark a large upload.
pub const NOTE_CAP: usize = 500_000;
/// The most bytes of `s` that are sent: CloudKit refuses a record of about 1 MB, system fields
/// and the two other fields included.
pub const STATE_CAP: usize = 900 * 1024;
/// A state inflates to no more than this; anything larger is not one of ours.
const MAX_INFLATED: usize = 16 << 20;

/// The kind (`k`) and name of a zone's own record.
pub const LIBRARY_KIND: &str = "Library";
pub const LIBRARY_NAME: &str = "library";

/// The kind (`k`) of an entity's records. A bookmark's tags travel inside the bookmark.
pub fn kind_of(entity: Entity) -> Option<&'static str> {
    match entity {
        Entity::Collection => Some("Collection"),
        Entity::Tag => Some("Tag"),
        Entity::Bookmark => Some("Bookmark"),
        Entity::Feed => Some("Feed"),
        Entity::Link => None,
    }
}

/// The entity of a kind this build knows.
pub fn entity_of(kind: &str) -> Option<Entity> {
    match kind {
        "Collection" => Some(Entity::Collection),
        "Tag" => Some(Entity::Tag),
        "Bookmark" => Some(Entity::Bookmark),
        "Feed" => Some(Entity::Feed),
        _ => None,
    }
}

/// JSON kept exactly as it was read.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(transparent)]
pub struct Raw(pub Box<RawValue>);

impl Raw {
    pub fn get(&self) -> &str {
        self.0.get()
    }

    fn of(value: &serde_json::Value) -> Raw {
        Raw(serde_json::value::to_raw_value(value).unwrap_or_else(|_| null()))
    }

    fn value(&self) -> serde_json::Value {
        serde_json::from_str(self.get()).unwrap_or(serde_json::Value::Null)
    }
}

fn null() -> Box<RawValue> {
    RawValue::from_string("null".into()).expect("null is JSON")
}

impl PartialEq for Raw {
    fn eq(&self, other: &Raw) -> bool {
        self.get() == other.get()
    }
}

/// Why a state cannot be read by this build.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Unreadable {
    /// Written in a newer layout (`v`), or for a newer model only (`m`).
    Newer,
    /// Not a state at all.
    Damaged(String),
}

/// Why a record is not sent.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TooLarge {
    /// Its note is over [`NOTE_CAP`]; the bytes of the note.
    Note(usize),
    /// Its state is over [`STATE_CAP`]; the bytes of the state.
    State(usize),
}

/// One value with the clock it was written at.
#[derive(Debug, Clone, PartialEq)]
pub struct Entry {
    pub value: Raw,
    pub clock: Clock,
    /// Elements after the fourth, of a newer build.
    pub rest: Vec<Raw>,
}

/// A tombstone.
#[derive(Debug, Clone, PartialEq)]
pub struct Tomb {
    pub gone: Gone,
    /// Elements after the fourth, of a newer build.
    pub rest: Vec<Raw>,
}

/// A purge beats a merge (it is final); otherwise the later tombstone wins: the engine's rule.
fn beats(a: &Gone, b: &Gone) -> bool {
    match (a.merged_into.is_some(), b.merged_into.is_some()) {
        (false, true) => true,
        (true, false) => false,
        _ => a.clock.wins_over(&b.clock),
    }
}

/// The whole state of one record: what `s` holds.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct State {
    /// `f`, by field name; also fields this build has no column for.
    pub fields: BTreeMap<String, Entry>,
    /// `l`, by tag uid.
    pub links: BTreeMap<String, Entry>,
    /// `g`.
    pub gone: Option<Tomb>,
    /// `m`.
    pub min: Option<i64>,
    /// Members of a newer build, by name.
    pub sections: BTreeMap<String, Raw>,
}

fn damaged(what: impl std::fmt::Display) -> Unreadable {
    Unreadable::Damaged(what.to_string())
}

pub(crate) fn inflate(bytes: &[u8]) -> Result<Vec<u8>, Unreadable> {
    let mut json = Vec::new();
    DeflateDecoder::new(bytes)
        .take(MAX_INFLATED as u64 + 1)
        .read_to_end(&mut json)
        .map_err(|e| damaged(format!("inflate: {e}")))?;
    if json.len() > MAX_INFLATED {
        return Err(damaged("too large"));
    }
    Ok(json)
}

pub(crate) fn deflate(json: &[u8]) -> Vec<u8> {
    let mut encoder = DeflateEncoder::new(Vec::new(), Compression::default());
    // Writing to a Vec does not fail.
    let _ = encoder.write_all(json);
    encoder.finish().unwrap_or_default()
}

fn part<T: serde::de::DeserializeOwned>(raw: &Raw, what: &str) -> Result<T, Unreadable> {
    serde_json::from_str(raw.get()).map_err(|e| damaged(format!("{what}: {e}")))
}

fn clock(parts: &[Raw], replicas: &[Uuid], what: &str) -> Result<Clock, Unreadable> {
    let [hlc, replica, counter] = parts else {
        return Err(damaged(format!("{what}: a clock has three parts")));
    };
    let replica: usize = part(replica, what)?;
    let replica = *replicas.get(replica).ok_or_else(|| damaged(format!("{what}: no replica {replica}")))?;
    Ok(Clock { hlc: Hlc(part(hlc, what)?), replica, counter: part(counter, what)? })
}

fn entries(raw: Option<Raw>, replicas: &[Uuid], what: &str) -> Result<BTreeMap<String, Entry>, Unreadable> {
    let Some(raw) = raw else {
        return Ok(BTreeMap::new());
    };
    let map: BTreeMap<String, Vec<Raw>> = part(&raw, what)?;
    let mut entries = BTreeMap::new();
    for (name, mut parts) in map {
        if parts.len() < 4 {
            return Err(damaged(format!("{what}.{name}: four parts")));
        }
        let rest = parts.split_off(4);
        let clock = clock(&parts[1..4], replicas, what)?;
        let value = parts.swap_remove(0);
        entries.insert(name, Entry { value, clock, rest });
    }
    Ok(entries)
}

impl State {
    /// Reads `s`. A state of a newer layout or for a newer model is [`Unreadable::Newer`].
    pub fn decode(bytes: &[u8]) -> Result<State, Unreadable> {
        let json = inflate(bytes)?;
        let mut top: BTreeMap<String, Raw> = serde_json::from_slice(&json).map_err(damaged)?;
        let version: u64 = part(&top.remove("v").ok_or_else(|| damaged("no v"))?, "v")?;
        if version > FORMAT {
            return Err(Unreadable::Newer);
        }
        let min: Option<i64> = top.remove("m").map(|m| part(&m, "m")).transpose()?;
        if min.is_some_and(|m| m > MODEL) {
            return Err(Unreadable::Newer);
        }
        let replicas: Vec<Uuid> = top.remove("r").map(|r| part(&r, "r")).transpose()?.unwrap_or_default();
        let fields = entries(top.remove("f"), &replicas, "f")?;
        let links = entries(top.remove("l"), &replicas, "l")?;
        let gone = match top.remove("g") {
            None => None,
            Some(raw) => {
                let mut parts: Vec<Raw> = part(&raw, "g")?;
                if parts.len() < 4 {
                    return Err(damaged("g: four parts"));
                }
                let rest = parts.split_off(4);
                let merged_into: Option<Uuid> = part(&parts[3], "g")?;
                Some(Tomb { gone: Gone { clock: clock(&parts[..3], &replicas, "g")?, merged_into }, rest })
            }
        };
        Ok(State { fields, links, gone, min, sections: top })
    }

    /// Writes `s`. A record that is gone carries its tombstone and nothing of `f` and `l`.
    pub fn encode(&self) -> Vec<u8> {
        let live = self.gone.is_none();
        let fields = self.fields.iter().filter(|_| live);
        let links = self.links.iter().filter(|_| live);
        let mut replicas: Vec<Uuid> = Vec::new();
        let mut place = |replica: Uuid| match replicas.iter().position(|r| *r == replica) {
            Some(at) => at,
            None => {
                replicas.push(replica);
                replicas.len() - 1
            }
        };
        let mut body = String::new();
        let mut section = |body: &mut String, name: &str, entries: &mut dyn Iterator<Item = (&String, &Entry)>| {
            let mut first = true;
            for (key, entry) in entries {
                body.push_str(if first { name } else { "," });
                first = false;
                body.push_str(&serde_json::to_string(key).unwrap_or_default());
                body.push_str(&format!(":[{},{},{},{}", entry.value.get(), entry.clock.hlc.0, place(entry.clock.replica), entry.clock.counter));
                for more in &entry.rest {
                    body.push(',');
                    body.push_str(more.get());
                }
                body.push(']');
            }
            if !first {
                body.push('}');
            }
        };
        section(&mut body, ",\"f\":{", &mut { fields });
        section(&mut body, ",\"l\":{", &mut { links });
        if let Some(tomb) = &self.gone {
            let clock = &tomb.gone.clock;
            let merged = tomb.gone.merged_into.map_or("null".to_string(), |uid| format!("\"{uid}\""));
            body.push_str(&format!(",\"g\":[{},{},{},{merged}", clock.hlc.0, place(clock.replica), clock.counter));
            for more in &tomb.rest {
                body.push(',');
                body.push_str(more.get());
            }
            body.push(']');
        }
        if let Some(min) = self.min {
            body.push_str(&format!(",\"m\":{min}"));
        }
        for (name, raw) in &self.sections {
            body.push(',');
            body.push_str(&serde_json::to_string(name).unwrap_or_default());
            body.push(':');
            body.push_str(raw.get());
        }
        let replicas: Vec<String> = replicas.iter().map(|r| format!("\"{r}\"")).collect();
        let json = format!("{{\"v\":{FORMAT},\"r\":[{}]{body}}}", replicas.join(","));
        deflate(json.as_bytes())
    }

    /// [`State::encode`], refused when the record is too large to send.
    pub fn encode_checked(&self) -> Result<Vec<u8>, TooLarge> {
        if self.gone.is_none() {
            // The JSON text of the note, quotes and escapes included: about its bytes.
            // Only a note whose JSON text is over the cap is read: its bytes, not its escapes, count.
            if let Some(note) = self.fields.get("notes").filter(|n| n.value.get().len() > NOTE_CAP + 2) {
                let bytes = serde_json::from_str::<String>(note.value.get()).map_or(note.value.get().len() - 2, |text| text.len());
                if bytes > NOTE_CAP {
                    return Err(TooLarge::Note(bytes));
                }
            }
        }
        let bytes = self.encode();
        if bytes.len() > STATE_CAP {
            return Err(TooLarge::State(bytes.len()));
        }
        Ok(bytes)
    }

    /// The state the engine gave for one record ([`koona_sync::record_state`]).
    pub fn from_groups(groups: &[Group]) -> State {
        let mut state = State::default();
        for group in groups {
            let entries = if group.entity == Entity::Link { &mut state.links } else { &mut state.fields };
            for change in &group.fields {
                let entry = Entry { value: Raw::of(&change.value), clock: change.clock, rest: Vec::new() };
                // A field named twice keeps the later clock.
                if entries.get(&change.field).is_none_or(|held| entry.clock.wins_over(&held.clock)) {
                    entries.insert(change.field.clone(), entry);
                }
            }
            if let Some(gone) = &group.gone {
                if state.gone.as_ref().is_none_or(|held| beats(gone, &held.gone)) {
                    state.gone = Some(Tomb { gone: gone.clone(), rest: Vec::new() });
                }
            }
        }
        state
    }

    /// The groups the engine applies: the record, a bookmark's tags, or the tombstone alone for a
    /// record that is gone. Fields the engine has no column for go along; it skips them.
    pub fn groups(&self, entity: Entity, uid: Uuid) -> Vec<Group> {
        if let Some(tomb) = &self.gone {
            return vec![Group { entity, uid, fields: Vec::new(), gone: Some(tomb.gone.clone()) }];
        }
        let changes = |entries: &BTreeMap<String, Entry>| -> Vec<FieldChange> {
            entries
                .iter()
                .map(|(name, entry)| FieldChange { field: name.clone(), value: entry.value.value(), clock: entry.clock })
                .collect()
        };
        let mut groups = Vec::new();
        if !self.fields.is_empty() {
            groups.push(Group { entity, uid, fields: changes(&self.fields), gone: None });
        }
        if entity == Entity::Bookmark && !self.links.is_empty() {
            groups.push(Group { entity: Entity::Link, uid, fields: changes(&self.links), gone: None });
        }
        groups
    }

    /// Nothing to send: no field, tag or tombstone, and nothing kept of a newer build.
    pub fn is_empty(&self) -> bool {
        self.fields.is_empty() && self.links.is_empty() && self.gone.is_none() && self.sections.is_empty()
    }

    /// Whether this state holds something `other` does not: a field, tag or tombstone that is
    /// missing there or older there, a member of a newer build that is missing there, a larger
    /// minimum reader. Against a tombstone only a tombstone that beats it counts.
    pub fn exceeds(&self, other: &State) -> bool {
        let extras = self.sections.keys().any(|name| !other.sections.contains_key(name)) || self.min > other.min;
        match (&self.gone, &other.gone) {
            (Some(mine), Some(theirs)) => {
                extras || beats(&mine.gone, &theirs.gone) || (mine.gone == theirs.gone && !mine.rest.is_empty() && theirs.rest.is_empty())
            }
            (Some(_), None) => true,
            (None, Some(_)) => extras,
            (None, None) => {
                let newer = |mine: &BTreeMap<String, Entry>, theirs: &BTreeMap<String, Entry>| {
                    mine.iter().any(|(name, entry)| {
                        theirs.get(name).is_none_or(|held| {
                            // The same write, with elements of a newer build the other lacks.
                            entry.clock.wins_over(&held.clock) || (entry.clock == held.clock && !entry.rest.is_empty() && held.rest.is_empty())
                        })
                    })
                };
                extras || newer(&self.fields, &other.fields) || newer(&self.links, &other.links)
            }
        }
    }

    /// Joins `other` into this state, as the engine joins two copies of a record: the later clock
    /// of each field and tag, the tombstone that beats the other. Where both hold the same clock
    /// or a member of the same name, this state's stays.
    pub fn join(&mut self, other: &State) {
        let take = |mine: &mut BTreeMap<String, Entry>, theirs: &BTreeMap<String, Entry>| {
            for (name, entry) in theirs {
                match mine.get_mut(name) {
                    // The same write: what a newer build put after it stays with it.
                    Some(held) if held.clock == entry.clock => {
                        if held.rest.is_empty() {
                            held.rest = entry.rest.clone();
                        }
                    }
                    Some(held) if !entry.clock.wins_over(&held.clock) => {}
                    _ => {
                        mine.insert(name.clone(), entry.clone());
                    }
                }
            }
        };
        take(&mut self.fields, &other.fields);
        take(&mut self.links, &other.links);
        if let Some(theirs) = &other.gone {
            match &mut self.gone {
                Some(mine) if mine.gone == theirs.gone => {
                    if mine.rest.is_empty() {
                        mine.rest = theirs.rest.clone();
                    }
                }
                Some(mine) if !beats(&theirs.gone, &mine.gone) => {}
                _ => self.gone = Some(theirs.clone()),
            }
        }
        self.min = self.min.max(other.min);
        for (name, raw) in &other.sections {
            self.sections.entry(name.clone()).or_insert_with(|| raw.clone());
        }
        if self.gone.is_some() {
            self.fields.clear();
            self.links.clear();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn replica(n: u8) -> Uuid {
        Uuid::from_bytes([n; 16])
    }

    fn at(ms: u64, replica_n: u8, counter: u64) -> Clock {
        Clock { hlc: Hlc::new(ms, 0), replica: replica(replica_n), counter }
    }

    fn change(field: &str, value: serde_json::Value, clock: Clock) -> FieldChange {
        FieldChange { field: field.into(), value, clock }
    }

    fn uid(n: u128) -> Uuid {
        Uuid::from_u128(n)
    }

    fn text(bytes: &[u8]) -> String {
        String::from_utf8(inflate(bytes).unwrap()).unwrap()
    }

    fn state_of(json: &str) -> Vec<u8> {
        deflate(json.as_bytes())
    }

    fn bookmark() -> Vec<Group> {
        vec![
            Group {
                entity: Entity::Bookmark,
                uid: uid(10),
                fields: vec![
                    change("url", json!("https://example.com/a"), at(5, 1, 1)),
                    change("title", json!("A \"quoted\" title"), at(9, 2, 4)),
                    change("is_favorite", json!(true), at(5, 1, 1)),
                    change("reading_progress", json!(0.3), at(7, 1, 3)),
                    change("collection", json!(null), at(5, 1, 1)),
                ],
                gone: None,
            },
            Group {
                entity: Entity::Link,
                uid: uid(10),
                fields: vec![
                    change(&uid(40).to_string(), json!(true), at(6, 1, 2)),
                    change(&uid(41).to_string(), json!(false), at(8, 2, 3)),
                ],
                gone: None,
            },
        ]
    }

    #[test]
    fn the_layout_is_the_one_written_down() {
        let bytes = State::from_groups(&bookmark()).encode();
        assert_eq!(
            text(&bytes),
            format!(
                "{{\"v\":1,\"r\":[\"{r1}\",\"{r2}\"],\"f\":{{\"collection\":[null,327680,0,1],\"is_favorite\":[true,327680,0,1],\
                 \"reading_progress\":[0.3,458752,0,3],\"title\":[\"A \\\"quoted\\\" title\",589824,1,4],\
                 \"url\":[\"https://example.com/a\",327680,0,1]}},\"l\":{{\"{t40}\":[true,393216,0,2],\"{t41}\":[false,524288,1,3]}}}}",
                r1 = replica(1),
                r2 = replica(2),
                t40 = uid(40),
                t41 = uid(41),
            )
        );
        let tomb = Group { entity: Entity::Bookmark, uid: uid(10), fields: vec![], gone: Some(Gone { clock: at(9, 3, 7), merged_into: Some(uid(4)) }) };
        assert_eq!(text(&State::from_groups(&[tomb]).encode()), format!("{{\"v\":1,\"r\":[\"{}\"],\"g\":[589824,0,7,\"{}\"]}}", replica(3), uid(4)));
    }

    #[test]
    fn groups_round_trip_through_the_bytes() {
        let groups = bookmark();
        let state = State::decode(&State::from_groups(&groups).encode()).unwrap();
        let mut back = state.groups(Entity::Bookmark, uid(10));
        // The codec orders fields by name; the engine does not care.
        let sorted = |mut group: Group| {
            group.fields.sort_by(|a, b| a.field.cmp(&b.field));
            group
        };
        assert_eq!(back.drain(..).map(sorted).collect::<Vec<_>>(), groups.into_iter().map(sorted).collect::<Vec<_>>());

        let purge = vec![Group { entity: Entity::Feed, uid: uid(7), fields: vec![], gone: Some(Gone { clock: at(3, 1, 2), merged_into: None }) }];
        let state = State::decode(&State::from_groups(&purge).encode()).unwrap();
        assert_eq!(state.groups(Entity::Feed, uid(7)), purge);
        assert!(State::default().is_empty());
        assert!(State::default().groups(Entity::Tag, uid(1)).is_empty());
    }

    /// What a newer build wrote stays byte for byte through a decode and an encode, with this
    /// build's own edit beside it: a field with no column here, more elements of an entry and of
    /// the tombstone, members with no name here, odd spacing and number forms included.
    #[test]
    fn what_a_newer_build_wrote_is_kept_byte_for_byte() {
        let odd = r#"{"deep":[1.50, 2e3,  {"k":"v"}], "big":123456789012345678901234567890}"#;
        let json = format!(
            "{{\"v\":1,\"x\":{odd},\"r\":[\"{r}\"],\"f\":{{\"title\":[\"old\",65536,0,1],\"mood\":[{odd},131072,0,2,\"extra\",{{\"a\":  1}}]}},\"m\":3,\"zz\":[ 1 ,2]}}",
            r = replica(9)
        );
        let mut state = State::decode(&state_of(&json)).unwrap();
        assert_eq!(state.min, Some(3));
        assert_eq!(state.sections.keys().collect::<Vec<_>>(), ["x", "zz"]);
        // The engine sees the unknown field too, and skips it.
        assert_eq!(state.groups(Entity::Bookmark, uid(1))[0].fields.len(), 2);

        // This build's edit of the title, joined with the copy it holds.
        let mut local = State::from_groups(&[Group { entity: Entity::Bookmark, uid: uid(1), fields: vec![change("title", json!("new"), at(9, 1, 5))], gone: None }]);
        assert!(local.exceeds(&state) && state.exceeds(&local));
        local.join(&state);
        state.join(&local);
        assert_eq!(state, local, "a join gives the same state from either side");
        let out = text(&local.encode());
        assert_eq!(
            out,
            format!(
                "{{\"v\":1,\"r\":[\"{r9}\",\"{r1}\"],\"f\":{{\"mood\":[{odd},131072,0,2,\"extra\",{{\"a\":  1}}],\"title\":[\"new\",589824,1,5]}},\"m\":3,\"x\":{odd},\"zz\":[ 1 ,2]}}",
                r9 = replica(9),
                r1 = replica(1),
            )
        );
        // And again: stable from then on.
        assert_eq!(text(&State::decode(&local.encode()).unwrap().encode()), out);

        // A tombstone with more elements, and a member beside it.
        let json = format!("{{\"v\":1,\"r\":[\"{}\"],\"g\":[65536,0,3,null,{{\"why\":\"x\"}}],\"later\":{odd}}}", replica(2));
        let state = State::decode(&state_of(&json)).unwrap();
        assert_eq!(text(&state.encode()), json);
    }

    #[test]
    fn the_minimum_reader_and_a_newer_layout_are_not_read() {
        let newer_model = format!("{{\"v\":1,\"r\":[],\"m\":{}}}", MODEL + 1);
        assert_eq!(State::decode(&state_of(&newer_model)), Err(Unreadable::Newer));
        let this_model = format!("{{\"v\":1,\"r\":[],\"m\":{MODEL}}}");
        assert_eq!(State::decode(&state_of(&this_model)).unwrap().min, Some(MODEL));
        assert_eq!(State::decode(&state_of("{\"v\":2,\"whatever\":true}")), Err(Unreadable::Newer));
    }

    #[test]
    fn bad_bytes_are_damaged_never_a_panic() {
        let r = replica(1);
        for json in [
            "".to_string(),
            "[]".to_string(),
            "{}".to_string(),
            "{\"v\":\"one\"}".to_string(),
            "{\"v\":1,\"r\":[\"not a uuid\"]}".to_string(),
            "{\"v\":1,\"r\":[],\"f\":{\"title\":[\"x\",1,0,1]}}".to_string(),
            format!("{{\"v\":1,\"r\":[\"{r}\"],\"f\":{{\"title\":[\"x\",1,0]}}}}"),
            format!("{{\"v\":1,\"r\":[\"{r}\"],\"f\":{{\"title\":[\"x\",-1,0,1]}}}}"),
            format!("{{\"v\":1,\"r\":[\"{r}\"],\"f\":[1,2]}}"),
            format!("{{\"v\":1,\"r\":[\"{r}\"],\"g\":[1,0,1]}}"),
            format!("{{\"v\":1,\"r\":[\"{r}\"],\"g\":[1,0,1,\"nope\"]}}"),
            format!("{{\"v\":1,\"r\":[\"{r}\"],\"m\":\"x\"}}"),
        ] {
            assert!(matches!(State::decode(&state_of(&json)), Err(Unreadable::Damaged(_))), "{json}");
        }
        assert!(matches!(State::decode(b"\xff\xff not deflate"), Err(Unreadable::Damaged(_))));
        // An empty state of this layout is fine.
        assert!(State::decode(&state_of("{\"v\":1}")).unwrap().is_empty());
    }

    #[test]
    fn a_join_takes_the_later_clock_and_the_final_tombstone() {
        let field = |value: &str, clock| State::from_groups(&[Group { entity: Entity::Tag, uid: uid(1), fields: vec![change("name", json!(value), clock)], gone: None }]);
        let gone = |clock, merged_into| State::from_groups(&[Group { entity: Entity::Tag, uid: uid(1), fields: vec![], gone: Some(Gone { clock, merged_into }) }]);
        let (old, new) = (field("old", at(1, 1, 1)), field("new", at(2, 1, 2)));
        assert!(new.exceeds(&old) && !old.exceeds(&new) && !old.exceeds(&old));
        let mut joined = old.clone();
        joined.join(&new);
        assert_eq!(joined, new);
        // At the same moment the larger replica wins, as in the engine.
        let (a, b) = (field("a", at(2, 1, 9)), field("b", at(2, 2, 1)));
        assert!(b.exceeds(&a) && !a.exceeds(&b));

        // A tombstone ends the record: its fields go, and no later field brings it back.
        let merged = gone(at(3, 1, 3), Some(uid(2)));
        let mut joined = new.clone();
        joined.join(&merged);
        assert_eq!(joined, merged);
        let late = field("late", at(99, 1, 9));
        assert!(!late.exceeds(&merged) && merged.exceeds(&late));
        let mut joined = merged.clone();
        joined.join(&late);
        assert_eq!(joined, merged);
        // A purge beats a merge whatever the clocks; between two of a kind the later one wins.
        let purged = gone(at(1, 1, 1), None);
        assert!(purged.exceeds(&merged) && !merged.exceeds(&purged));
        let later_merge = gone(at(4, 1, 4), Some(uid(3)));
        assert!(later_merge.exceeds(&merged) && !merged.exceeds(&later_merge));
    }

    #[test]
    fn a_long_note_and_a_large_state_are_refused() {
        let note = |bytes: usize| State::from_groups(&[Group { entity: Entity::Bookmark, uid: uid(1), fields: vec![change("notes", json!("n".repeat(bytes)), at(1, 1, 1))], gone: None }]);
        assert!(note(NOTE_CAP).encode_checked().is_ok());
        assert_eq!(note(NOTE_CAP + 1).encode_checked(), Err(TooLarge::Note(NOTE_CAP + 1)));
        // Its bytes count, not what JSON makes of them.
        let breaks = State::from_groups(&[Group { entity: Entity::Bookmark, uid: uid(1), fields: vec![change("notes", json!("\n".repeat(NOTE_CAP)), at(1, 1, 1))], gone: None }]);
        assert!(breaks.encode_checked().is_ok());
        // Text that deflates to half: a state over the cap with no note in it.
        let mut seed = 0x9E37_79B9_7F4A_7C15u64;
        let mut noise = String::new();
        while noise.len() < STATE_CAP * 3 {
            seed ^= seed << 13;
            seed ^= seed >> 7;
            seed ^= seed << 17;
            noise.push_str(&format!("{seed:016x}"));
        }
        let state = State::from_groups(&[Group {
            entity: Entity::Bookmark,
            uid: uid(1),
            fields: (0..4).map(|i| change(&format!("field{i}"), json!(&noise[i * noise.len() / 4..(i + 1) * noise.len() / 4]), at(1, 1, 1))).collect(),
            gone: None,
        }]);
        assert!(matches!(state.encode_checked(), Err(TooLarge::State(bytes)) if bytes > STATE_CAP));
    }

    #[test]
    fn kinds_by_name() {
        for entity in [Entity::Collection, Entity::Tag, Entity::Bookmark, Entity::Feed] {
            assert_eq!(entity_of(kind_of(entity).unwrap()), Some(entity));
        }
        assert_eq!(kind_of(Entity::Link), None);
        assert_eq!(entity_of(LIBRARY_KIND), None);
        assert_eq!(entity_of("Highlight"), None);
    }
}
