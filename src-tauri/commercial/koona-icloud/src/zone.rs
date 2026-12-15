//! Koona Pin Commercial License (LICENSE-COMMERCIAL.md, see NOTICE.md in `commercial`).
//!
//! A library's zone: its name, which of two zones made at the same moment stays, and the zone's
//! own `Library` record, which can say that the zone is closed and where the library went.
//!
//! A zone is named `library-<uuidv7>`. The first device to turn iCloud sync on makes it; the
//! others find it in the account's zone list. A UUIDv7 starts with the time it was made, so of two
//! names the smaller is the older, and the rule for two devices that each made a zone because
//! neither saw the other's is: **the older stays**. The device that made the newer one closes it
//! (its `Library` record names the older zone) and moves its library over; a device that was
//! already syncing into the closed zone reads that record and follows.

use crate::codec::{self, Raw, Unreadable};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use uuid::Uuid;

/// What every library zone's name starts with.
pub const PREFIX: &str = "library-";

/// A name for a new library's zone.
pub fn new_name() -> String {
    format!("{PREFIX}{}", Uuid::now_v7())
}

/// The id in a library zone's name; none for any other zone of the account.
pub fn id_of(zone: &str) -> Option<Uuid> {
    Uuid::parse_str(zone.strip_prefix(PREFIX)?).ok()
}

/// The library zones among an account's zones, the oldest first.
pub fn libraries(zones: &[String]) -> Vec<String> {
    let mut found: Vec<(Uuid, &String)> = zones.iter().filter_map(|zone| Some((id_of(zone)?, zone))).collect();
    found.sort();
    found.into_iter().map(|(_, zone)| zone.clone()).collect()
}

/// The zone a device that made `own` must move into: the oldest library zone that is older than
/// its own and was not in the account when it made its own (`seen`). A zone that was there is
/// another library, which the person chose not to join.
pub fn rival(own: &str, seen: &[String], zones: &[String]) -> Option<String> {
    let own_id = id_of(own)?;
    libraries(zones).into_iter().find(|zone| id_of(zone).is_some_and(|id| id < own_id) && !seen.contains(zone))
}

/// Where a closed zone's library went.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Successor {
    /// The zone it is in now.
    pub zone: String,
    /// The container of that zone, when it is not the one this record is in.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub container: Option<String>,
    /// What a newer build added.
    #[serde(flatten)]
    pub more: BTreeMap<String, serde_json::Value>,
}

/// The state (`s`) of a zone's `Library` record: raw deflate of
/// `{"v":1,"m":17,"closed":{"zone":"library-…","container":"…"}}`, `closed` only once the zone is
/// and `m` only once a build asked for it. Members of a newer build are kept as they came.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct LibraryState {
    /// The model (`codec::MODEL`) a build needs to sync with this zone at all; none while every
    /// build may. It only ever rises. A record that asks for more than this build has does not
    /// decode ([`Unreadable::Newer`]), and the driver stops syncing until the app is updated.
    pub min: Option<i64>,
    pub closed: Option<Successor>,
    pub sections: BTreeMap<String, Raw>,
}

impl LibraryState {
    pub fn decode(bytes: &[u8]) -> Result<LibraryState, Unreadable> {
        let damaged = |e: serde_json::Error| Unreadable::Damaged(e.to_string());
        let json = codec::inflate(bytes)?;
        let mut top: BTreeMap<String, Raw> = serde_json::from_slice(&json).map_err(damaged)?;
        let version = top.remove("v").ok_or_else(|| Unreadable::Damaged("no v".into()))?;
        if serde_json::from_str::<u64>(version.get()).map_err(damaged)? > codec::FORMAT {
            return Err(Unreadable::Newer);
        }
        // A minimum that is no number this build reads can only be a newer build's.
        let min = top.remove("m").map(|raw| serde_json::from_str::<i64>(raw.get()).map_err(|_| Unreadable::Newer)).transpose()?;
        if min.is_some_and(|min| min > codec::MODEL) {
            return Err(Unreadable::Newer);
        }
        let closed = top.remove("closed").map(|raw| serde_json::from_str(raw.get()).map_err(damaged)).transpose()?;
        Ok(LibraryState { min, closed, sections: top })
    }

    pub fn encode(&self) -> Vec<u8> {
        let mut json = format!("{{\"v\":{}", codec::FORMAT);
        if let Some(min) = self.min {
            json.push_str(&format!(",\"m\":{min}"));
        }
        if let Some(closed) = &self.closed {
            json.push_str(",\"closed\":");
            json.push_str(&serde_json::to_string(closed).unwrap_or_else(|_| "null".into()));
        }
        for (name, raw) in &self.sections {
            json.push(',');
            json.push_str(&serde_json::to_string(name).unwrap_or_default());
            json.push(':');
            json.push_str(raw.get());
        }
        json.push('}');
        codec::deflate(json.as_bytes())
    }

    /// Joins another copy in. The higher minimum model stays. A closed zone stays closed; of two
    /// successors the older zone stays, as it does between two zones.
    pub fn join(&mut self, other: &LibraryState) {
        self.min = self.min.max(other.min);
        if let Some(theirs) = &other.closed {
            // A successor that is no library zone never replaces one that is.
            let older = |mine: &Successor| match (id_of(&theirs.zone), id_of(&mine.zone)) {
                (Some(theirs), Some(mine)) => theirs < mine,
                (Some(_), None) => true,
                (None, _) => false,
            };
            if self.closed.as_ref().is_none_or(older) {
                self.closed = Some(theirs.clone());
            }
        }
        for (name, raw) in &other.sections {
            self.sections.entry(name.clone()).or_insert_with(|| raw.clone());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const OLD: &str = "library-0193a0c4-7b2e-7c3d-9e4f-000000000001";
    const MID: &str = "library-0193a0c5-0000-7000-8000-000000000002";
    const NEW: &str = "library-0193a0c6-0000-7000-8000-000000000003";

    #[test]
    fn a_new_name_is_a_library_zone_and_later_ones_are_newer() {
        let first = new_name();
        std::thread::sleep(std::time::Duration::from_millis(2));
        let second = new_name();
        assert!(id_of(&first).unwrap() < id_of(&second).unwrap());
        assert_eq!(id_of("com.apple.coredata.cloudkit.zone"), None);
        assert_eq!(id_of("library-nope"), None);
        let zones = vec![NEW.to_string(), "other".to_string(), OLD.to_string(), MID.to_string()];
        assert_eq!(libraries(&zones), [OLD, MID, NEW]);
    }

    #[test]
    fn the_older_zone_stays_unless_it_was_there_to_see() {
        let zones = vec![NEW.to_string(), MID.to_string(), OLD.to_string()];
        assert_eq!(rival(NEW, &[], &zones).as_deref(), Some(OLD), "the oldest of the older ones");
        assert_eq!(rival(MID, &[], &zones).as_deref(), Some(OLD));
        assert_eq!(rival(OLD, &[], &zones), None, "the oldest stays where it is");
        // A zone that was there when this one was made is another library.
        assert_eq!(rival(NEW, &[OLD.to_string()], &zones).as_deref(), Some(MID));
        assert_eq!(rival(NEW, &[OLD.to_string(), MID.to_string()], &zones), None);
        assert_eq!(rival("not a library", &[], &zones), None);
    }

    #[test]
    fn the_library_record_closes_and_keeps_what_it_does_not_know() {
        let open = LibraryState::default();
        assert_eq!(String::from_utf8(codec::inflate(&open.encode()).unwrap()).unwrap(), "{\"v\":1}");
        assert_eq!(LibraryState::decode(&open.encode()).unwrap(), open);

        let json = format!("{{\"v\":1,\"closed\":{{\"zone\":\"{OLD}\",\"until\":7}},\"later\":[ 1,2 ]}}");
        let mut state = LibraryState::decode(&codec::deflate(json.as_bytes())).unwrap();
        assert_eq!(state.closed.as_ref().unwrap().zone, OLD);
        assert_eq!(String::from_utf8(codec::inflate(&state.encode()).unwrap()).unwrap(), json);

        // Closed stays closed, and of two successors the older zone stays.
        state.join(&open);
        assert_eq!(state.closed.as_ref().unwrap().zone, OLD);
        let mut other = LibraryState { closed: Some(Successor { zone: MID.into(), container: None, more: BTreeMap::new() }), ..LibraryState::default() };
        other.join(&state);
        assert_eq!(other.closed.as_ref().unwrap().zone, OLD);
        assert!(other.sections.contains_key("later"));
        // A successor that is no library zone does not take a library zone's place.
        other.join(&LibraryState { closed: Some(Successor { zone: "elsewhere".into(), container: None, more: BTreeMap::new() }), ..LibraryState::default() });
        assert_eq!(other.closed.as_ref().unwrap().zone, OLD);

        assert_eq!(LibraryState::decode(&codec::deflate(b"{\"v\":2}")), Err(Unreadable::Newer));
        assert!(matches!(LibraryState::decode(&codec::deflate(b"{\"v\":1,\"closed\":5}")), Err(Unreadable::Damaged(_))));
        assert!(matches!(LibraryState::decode(b"junk"), Err(Unreadable::Damaged(_))));
    }

    #[test]
    fn the_library_record_can_ask_for_a_newer_build() {
        let model = codec::MODEL;
        // A minimum this build meets is read, kept as it came, and only ever rises.
        let json = format!("{{\"v\":1,\"m\":{model},\"closed\":{{\"zone\":\"{OLD}\"}}}}");
        let mut state = LibraryState::decode(&codec::deflate(json.as_bytes())).unwrap();
        assert_eq!(state.min, Some(model));
        assert_eq!(String::from_utf8(codec::inflate(&state.encode()).unwrap()).unwrap(), json);
        state.join(&LibraryState::default());
        assert_eq!(state.min, Some(model));
        let mut open = LibraryState { min: Some(model - 1), ..LibraryState::default() };
        open.join(&state);
        assert_eq!(open.min, Some(model));
        open.join(&LibraryState { min: Some(model - 2), ..LibraryState::default() });
        assert_eq!(open.min, Some(model));

        // One above this build's is not this build's to read.
        let newer = format!("{{\"v\":1,\"m\":{}}}", model + 1);
        assert_eq!(LibraryState::decode(&codec::deflate(newer.as_bytes())), Err(Unreadable::Newer));
        // Nor is one written in a way this build does not read.
        for odd in ["\"18\"", "18.5", "99999999999999999999", "null", "{}"] {
            let json = format!("{{\"v\":1,\"m\":{odd}}}");
            assert_eq!(LibraryState::decode(&codec::deflate(json.as_bytes())), Err(Unreadable::Newer), "{odd}");
        }
    }
}
