//! Koona Pin Commercial License (LICENSE-COMMERCIAL.md, see NOTICE.md in `commercial`).
//!
//! The iCloud sync driver: between the sync engine (`koona-sync`), which joins two copies of a
//! record field by field, and the transport ([`crate::bridge`]), which moves whole records. It
//! decides which records to send, what a record holds, what to do with a fetched one, with a
//! conflict, and with what the account and the zone report. README.md, "The driver", is its
//! interface for the app.
//!
//! How it keeps every device on one state:
//!
//! - **One copy per record, always a join.** What is sent under a name is the library's state of
//!   that record joined with the copy last fetched ([`State::join`]), so a save never takes
//!   away what the server's copy held: a field the library has only a placeholder for, a value
//!   that waits for the record it refers to, a field or section of a newer build.
//! - **The held copy.** The copy last fetched is kept (`icloud_records.held`) only while it holds
//!   something the library does not ([`State::exceeds`]). The inbox is the held copies the
//!   engine deferred; they are applied again after every fetch, and after a restart.
//! - **To send.** A record is flagged to send when this replica changed it
//!   ([`koona_sync::changed_since`]) or when a fetched copy turns out to hold less than the
//!   library. The flag is the driver's own and outlives the transport's pending list, which an
//!   account change or a lost state clears.
//! - **Kept whole.** A record of a kind this build does not know, for a newer model (`m`) or that
//!   does not read is stored as it came, never applied and never written over.
//!
//! Threads (the transport's rules): commands run on the caller's thread, which must be a blocking
//! task. The handler never calls a command: it writes to the library and leaves what needs a
//! command (following a closed zone, making a zone again) for the next call of [`Driver::sync`].
//! The engine sits in its own lock that no handler takes, so it is never dropped under a lock its
//! handler waits for.

use crate::bridge::{
    self, AccountChange, AccountStatus, Engine, EngineKind, Event, Failure, FailureCode, Options, Record, Reply,
    ZoneDeletionReason,
};
use crate::codec::{self, State, Unreadable, LIBRARY_KIND, LIBRARY_NAME, MODEL};
use crate::zone::{self, LibraryState, Successor};
use koona_sync::model::{Entity, Group, Vector};
use koona_sync::Applied;
use rusqlite::{params, Connection, OptionalExtension};
use std::collections::{BTreeMap, BTreeSet};
use std::sync::{Arc, Mutex, MutexGuard};
use uuid::Uuid;

/// The record is to be sent: the library holds more of it than the zone.
const UNSENT: i64 = 1;
/// The engine deferred the held copy: it waits for a record it refers to.
const INBOX: i64 = 2;
/// The held copy is kept whole: never applied, never written over.
const KEPT: i64 = 4;
/// Too large to send as it is.
const OVERSIZE: i64 = 8;
/// The zone reported the record deleted, which Koona Pin never does. It goes up again once the
/// fetch that reported it ends without the zone asking for a newer build: only that build knows
/// what such a deletion means.
const LOST: i64 = 16;

/// The code of a fetch the transport answered without running it (`Status::last_error`).
pub const FETCH_NOT_RUN: &str = "fetchNotRun";

/// The most rounds of fetch and send one [`Driver::sync`] makes: enough for a conflict to be
/// joined and sent again, bounded so two devices editing at once cannot keep one call running.
const ROUNDS: usize = 8;

/// The library the driver syncs. The driver never owns the connection: the app takes its own
/// lock for each call, so its other code writes between calls.
pub trait Library: Send + Sync + 'static {
    /// Calls `work` once with the library's connection. The connection has the engine's
    /// functions ([`koona_sync::register`]) and the app's, as every connection that writes has.
    fn with(&self, work: &mut dyn FnMut(&Connection));
}

impl Library for Mutex<Connection> {
    fn with(&self, work: &mut dyn FnMut(&Connection)) {
        let conn = self.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        work(&conn);
    }
}

#[derive(Debug)]
pub enum Error {
    Sql(rusqlite::Error),
    Engine(koona_sync::Error),
    /// The transport refused a command; `code` is CloudKit's (`notAuthenticated`,
    /// `networkUnavailable`…) or the bridge's.
    Cloud(bridge::Error),
    /// iCloud sync is not turned on for this library ([`Driver::start`]).
    Off,
    /// Sync waits for the person ([`Status::pause`]); nothing is sent or fetched until then.
    Paused(Pause),
    /// [`Start::Join`] named a zone the account does not have.
    NoSuchZone(String),
    /// The library gave no connection, or a write in an event handler failed: the engine was
    /// closed and opens from its last saved state with the next call.
    Library(String),
}

impl From<rusqlite::Error> for Error {
    fn from(e: rusqlite::Error) -> Error {
        Error::Sql(e)
    }
}

impl From<koona_sync::Error> for Error {
    fn from(e: koona_sync::Error) -> Error {
        Error::Engine(e)
    }
}

impl From<bridge::Error> for Error {
    fn from(e: bridge::Error) -> Error {
        Error::Cloud(e)
    }
}

impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Error::Sql(e) => write!(f, "{e}"),
            Error::Engine(e) => write!(f, "{e}"),
            Error::Cloud(e) => write!(f, "{e}"),
            Error::Off => write!(f, "iCloud sync is off"),
            Error::Paused(pause) => write!(f, "iCloud sync is paused: {pause:?}"),
            Error::NoSuchZone(zone) => write!(f, "no zone {zone}"),
            Error::Library(what) => write!(f, "the library: {what}"),
        }
    }
}

impl std::error::Error for Error {}

pub type Result<T> = std::result::Result<T, Error>;

/// Why sync stopped until the person decides. Kept in the library, so it holds across restarts.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Pause {
    /// The iCloud account signed out. Sync goes on by itself when the same account is back; if
    /// another one is, this becomes [`Pause::AccountSwitched`].
    SignedOut,
    /// Another iCloud account is signed in. Ask: [`Driver::start`] puts this library into that
    /// account (a new zone, or joined with one there), [`Driver::turn_off`] leaves it on the
    /// device.
    AccountSwitched,
    /// The library's zone was deleted by the app on another device ("turn off and delete the
    /// iCloud copy"). Nothing is uploaded again by itself.
    ZoneDeleted,
    /// The person deleted the app's iCloud data in Settings. Nothing is uploaded again by itself.
    ZonePurged,
    /// Only a newer build may sync this library: it moved to a place only that build can reach,
    /// or its zone's own record asks for a newer build (a newer layout, or a minimum model above
    /// this build's). Nothing is sent and nothing more is fetched (the page that brought the
    /// zone's record is in the library); the update goes on by itself.
    UpdateNeeded,
}

impl Pause {
    fn name(self) -> &'static str {
        match self {
            Pause::SignedOut => "signed_out",
            Pause::AccountSwitched => "account_switched",
            Pause::ZoneDeleted => "zone_deleted",
            Pause::ZonePurged => "zone_purged",
            Pause::UpdateNeeded => "update_needed",
        }
    }

    fn named(name: &str) -> Option<Pause> {
        [Pause::SignedOut, Pause::AccountSwitched, Pause::ZoneDeleted, Pause::ZonePurged, Pause::UpdateNeeded]
            .into_iter()
            .find(|pause| pause.name() == name)
    }
}

/// Where sync stands, for the app to show.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Status {
    /// The library's zone; none while iCloud sync is off.
    pub zone: Option<String>,
    /// Sync waits for the person.
    pub pause: Option<Pause>,
    /// Records still to send.
    pub unsent: usize,
    /// Of those, saves the transport keeps retrying by itself (rate limit, network): waiting,
    /// not done.
    pub waiting: usize,
    /// Fetched records that wait for a record they refer to.
    pub inbox: usize,
    /// Records kept whole because only a newer build may read them (or nothing can).
    pub kept: usize,
    /// The account's iCloud storage was full at the last send. [`Driver::sync`] tries again.
    pub quota_full: bool,
    /// Records that are too large to send, by name (the record's uid): a note over the cap, or a
    /// state over CloudKit's limit.
    pub too_large: Vec<String>,
    /// The library is moving to this zone (its own was closed, or an older one was made at the
    /// same moment).
    pub moving_to: Option<String>,
    /// The move waits: this device must close its zone, and the zone's own record does not
    /// read. Sync goes on where it is.
    pub move_needs_update: bool,
    /// The last failure by CloudKit's code, of a command, a fetch or a save; none after a clean
    /// round.
    pub last_error: Option<String>,
}

/// What the driver tells the app as it happens, on whatever thread the transport runs.
#[derive(Debug, Clone)]
pub enum Notice {
    /// Records of other devices were applied: read the library again.
    Applied(Applied),
    /// [`Driver::status`] changed, or there is work for [`Driver::sync`].
    Status,
}

/// How to turn iCloud sync on.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Start {
    /// A new zone for this library.
    New,
    /// One of the account's library zones ([`Driver::zones`]): the two libraries become one.
    Join(String),
}

/// How the driver runs.
#[derive(Clone)]
pub struct Config {
    pub engine: EngineKind,
    /// Sync only on the driver's calls; otherwise CKSyncEngine also syncs by itself and on
    /// pushes, and the driver's handler takes what it brings. Use `true`: a CKSyncEngine that
    /// syncs by itself, opened again on its saved state, was seen never to fetch, on its own or
    /// when asked (README.md); such a fetch fails with [`FETCH_NOT_RUN`].
    pub manual: bool,
    /// Called with every [`Notice`].
    pub notify: Option<Arc<dyn Fn(Notice) + Send + Sync>>,
}

// The driver's state by key in `icloud_meta`.
const ZONE: &str = "zone";
const ENGINE_STATE: &str = "engine_state";
const PAUSE: &str = "pause";
/// This replica's counter up to which its changes are flagged to send.
const QUEUED: &str = "queued";
/// `1`: this device made the zone.
const MADE_HERE: &str = "made_here";
/// `1`: the zone is known to exist.
const ZONE_MADE: &str = "zone_made";
/// JSON: the library zones in the account when this device made its own.
const SEEN: &str = "seen";
/// `1`: after the next whole fetch, everything the zone does not have is flagged to send.
const UPLOAD_ALL: &str = "upload_all";
/// The zone the library moves to; `MOVING_CLOSE` `1` when this device closes its own first,
/// `MOVING_CONTAINER` the container of that zone when its record named one.
const MOVING_TO: &str = "moving_to";
const MOVING_CLOSE: &str = "moving_close";
const MOVING_CONTAINER: &str = "moving_container";
/// `1`: the move waits for a build that reads the zone's own record.
const MOVING_BLOCKED: &str = "moving_blocked";
/// The model the kept records were last read with: a build of another model reads them again.
const MODEL_SEEN: &str = "model";
/// The replica `QUEUED` counts for: a library that became another replica starts from nothing.
const QUEUED_BY: &str = "queued_by";
/// `1`: encrypted data was reset; the zone is made and filled again by the next call.
const REUPLOAD: &str = "reupload";

fn meta(conn: &Connection, key: &str) -> Result<Option<String>> {
    Ok(conn
        .prepare_cached("SELECT CAST(value AS TEXT) FROM icloud_meta WHERE key = ?1")?
        .query_row([key], |r| r.get::<_, Option<String>>(0))
        .optional()?
        .flatten())
}

fn set_meta(conn: &Connection, key: &str, value: Option<&str>) -> Result<()> {
    match value {
        Some(value) => conn
            .prepare_cached("INSERT INTO icloud_meta (key, value) VALUES (?1, ?2) ON CONFLICT (key) DO UPDATE SET value = excluded.value")?
            .execute(params![key, value])?,
        None => conn.prepare_cached("DELETE FROM icloud_meta WHERE key = ?1")?.execute([key])?,
    };
    Ok(())
}

fn flag(conn: &Connection, key: &str) -> Result<bool> {
    Ok(meta(conn, key)?.as_deref() == Some("1"))
}

/// One row of `icloud_records`.
#[derive(Debug, Clone, Default)]
struct Row {
    name: String,
    kind: String,
    version: i64,
    system: Option<Vec<u8>>,
    held: Option<Vec<u8>>,
    flags: i64,
}

fn row(conn: &Connection, name: &str) -> Result<Option<Row>> {
    Ok(conn
        .prepare_cached("SELECT name, kind, version, system, held, flags FROM icloud_records WHERE name = ?1")?
        .query_row([name], |r| {
            Ok(Row { name: r.get(0)?, kind: r.get(1)?, version: r.get(2)?, system: r.get(3)?, held: r.get(4)?, flags: r.get(5)? })
        })
        .optional()?)
}

fn put(conn: &Connection, row: &Row) -> Result<()> {
    conn.prepare_cached(
        "INSERT INTO icloud_records (name, kind, version, system, held, flags) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
         ON CONFLICT (name) DO UPDATE SET kind = excluded.kind, version = excluded.version, system = excluded.system,
             held = excluded.held, flags = excluded.flags",
    )?
    .execute(params![row.name, row.kind, row.version, row.system, row.held, row.flags])?;
    Ok(())
}

fn names_flagged(conn: &Connection, bit: i64) -> Result<Vec<String>> {
    let mut stmt = conn.prepare_cached("SELECT name FROM icloud_records WHERE flags != 0 AND flags & ?1 != 0 ORDER BY name")?;
    let names = stmt.query_map([bit], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?;
    Ok(names)
}

/// Flags a record of the library to send. A record kept whole is never written over.
fn flag_unsent(conn: &Connection, name: &str, kind: &str) -> Result<()> {
    conn.prepare_cached(
        "INSERT INTO icloud_records (name, kind, flags) VALUES (?1, ?2, ?3)
         ON CONFLICT (name) DO UPDATE SET flags = (flags | ?3) & ~?4, kind = excluded.kind WHERE flags & ?5 = 0",
    )?
    .execute(params![name, kind, UNSENT, OVERSIZE, KEPT])?;
    Ok(())
}

/// One savepoint around `work`: all of it or none.
fn atomic<T>(conn: &Connection, work: impl FnOnce(&Connection) -> Result<T>) -> Result<T> {
    conn.execute_batch("SAVEPOINT koona_icloud")?;
    match work(conn) {
        Ok(value) => {
            conn.execute_batch("RELEASE koona_icloud")?;
            Ok(value)
        }
        Err(e) => {
            let _ = conn.execute_batch("ROLLBACK TO koona_icloud; RELEASE koona_icloud");
            Err(e)
        }
    }
}

/// This replica's counter: the number of its last change.
fn own_counter(conn: &Connection) -> Result<u64> {
    let replica = koona_sync::replica(conn)?.ok_or(koona_sync::Error::NotAttached)?;
    Ok(koona_sync::vector(conn)?.get(&replica))
}

/// This replica's counter up to which its changes are flagged to send. A library that became
/// another replica (a restore) has flagged none of that replica's changes.
fn queued(conn: &Connection) -> Result<u64> {
    let replica = koona_sync::replica(conn)?.ok_or(koona_sync::Error::NotAttached)?;
    if meta(conn, QUEUED_BY)?.as_deref() != Some(replica.to_string().as_str()) {
        return Ok(0);
    }
    Ok(meta(conn, QUEUED)?.and_then(|q| q.parse().ok()).unwrap_or(0))
}

/// A closed zone: the library goes where its record points.
fn follow(conn: &Connection, zone: &str, library: Option<&LibraryState>) -> Result<()> {
    if let Some(Successor { zone: to, container, .. }) = library.and_then(|l| l.closed.clone()) {
        if to != zone && meta(conn, MOVING_TO)?.is_none() {
            set_meta(conn, MOVING_TO, Some(&to))?;
            set_meta(conn, MOVING_CLOSE, None)?;
            set_meta(conn, MOVING_CONTAINER, container.as_deref())?;
        }
    }
    Ok(())
}

/// The zone's own record asks for a newer build: its layout is newer, or its minimum model is
/// above this build's. Such a zone is not this build's to write to or to read on: whatever the
/// newer build changed about the zone, this build would undo it.
fn gated(conn: &Connection) -> Result<bool> {
    let kept = row(conn, LIBRARY_NAME)?.filter(|row| row.flags & KEPT != 0).and_then(|row| row.held);
    Ok(kept.is_some_and(|held| matches!(LibraryState::decode(&held), Err(Unreadable::Newer))))
}

/// After a fetch that ended with the zone open to this build: what the zone reported deleted and
/// the library still holds goes up again.
fn restore_lost(conn: &Connection) -> Result<()> {
    conn.execute(
        "UPDATE icloud_records SET system = NULL, flags = (flags | ?1) & ~?2 WHERE flags != 0 AND flags & ?2 != 0",
        params![UNSENT, LOST],
    )?;
    Ok(())
}

/// Flags what this replica changed since the last call.
fn mark_local(conn: &Connection) -> Result<()> {
    let own = own_counter(conn)?;
    let queued = queued(conn)?;
    if own > queued {
        for (entity, uid) in koona_sync::changed_since(conn, queued)? {
            if let Some(kind) = codec::kind_of(entity) {
                flag_unsent(conn, &uid.to_string(), kind)?;
            }
        }
        set_meta(conn, QUEUED, Some(&own.to_string()))?;
    }
    let replica = koona_sync::replica(conn)?.ok_or(koona_sync::Error::NotAttached)?;
    set_meta(conn, QUEUED_BY, Some(&replica.to_string()))?;
    Ok(())
}

/// Flags everything the zone has never given this device a copy of: every record and tombstone
/// of the library, and what is kept of a newer build from a zone the library was in before.
fn mark_everything(conn: &Connection) -> Result<()> {
    let mut names: BTreeSet<(Uuid, &'static str)> = BTreeSet::new();
    let mut delta = koona_sync::Delta::new(conn, &Vector::default())?;
    while let Some(chunk) = delta.next_chunk(1 << 20)? {
        for group in chunk.groups {
            let entity = if group.entity == Entity::Link { Entity::Bookmark } else { group.entity };
            if let Some(kind) = codec::kind_of(entity) {
                names.insert((group.uid, kind));
            }
        }
    }
    for (uid, kind) in names {
        let name = uid.to_string();
        if row(conn, &name)?.is_none_or(|row| row.system.is_none()) {
            flag_unsent(conn, &name, kind)?;
        }
    }
    conn.execute(
        "UPDATE icloud_records SET flags = flags | ?1 WHERE system IS NULL AND held IS NOT NULL",
        [UNSENT],
    )?;
    Ok(())
}

/// What goes out under a name now: nothing when the driver holds nothing under it.
fn build(conn: &Connection, zone: &str, name: &str) -> Result<std::result::Result<Option<Record>, codec::TooLarge>> {
    let found = row(conn, name)?;
    let system = found.as_ref().and_then(|row| row.system.clone());
    let record = |kind: &str, version: i64, state: Vec<u8>| Record {
        zone: zone.to_string(),
        name: name.to_string(),
        kind: kind.to_string(),
        version,
        state,
        system: system.clone(),
    };
    if name == LIBRARY_NAME {
        let Some(found) = &found else { return Ok(Ok(None)) };
        if found.flags & KEPT != 0 {
            return Ok(Ok(None));
        }
        let state = found.held.clone().unwrap_or_else(|| LibraryState::default().encode());
        return Ok(Ok(Some(record(LIBRARY_KIND, MODEL, state))));
    }
    if let Some(found) = found.as_ref().filter(|row| row.flags & KEPT != 0) {
        // Kept whole: it goes as it came into a zone that has no copy of it, and nowhere else.
        return Ok(Ok(match (&found.system, &found.held) {
            (None, Some(held)) => Some(record(&found.kind, found.version, held.clone())),
            _ => None,
        }));
    }
    let Ok(uid) = Uuid::parse_str(name) else { return Ok(Ok(None)) };
    let entities: Vec<Entity> = match found.as_ref().and_then(|row| codec::entity_of(&row.kind)) {
        Some(entity) => vec![entity],
        None => vec![Entity::Collection, Entity::Tag, Entity::Bookmark, Entity::Feed],
    };
    for entity in entities {
        let mut state = State::from_groups(&koona_sync::record_state(conn, entity, uid)?);
        if let Some(held) = found.as_ref().and_then(|row| row.held.as_deref()).and_then(|held| State::decode(held).ok()) {
            state.join(&held);
        }
        if state.is_empty() {
            continue;
        }
        let kind = codec::kind_of(entity).unwrap_or_default();
        return Ok(state.encode_checked().map(|bytes| Some(record(kind, MODEL, bytes))));
    }
    Ok(Ok(None))
}

/// A copy of a record to take in: one the zone gave (`fresh`, with its system fields), or a held
/// one applied again.
struct Incoming {
    name: String,
    kind: String,
    version: i64,
    state: Vec<u8>,
    system: Option<Vec<u8>>,
    fresh: bool,
}

#[derive(Default)]
struct Absorbed {
    applied: Applied,
    /// The zone's own record, when it was among them.
    library: Option<LibraryState>,
}

struct Known {
    incoming: Incoming,
    entity: Entity,
    uid: Uuid,
    /// The copy, joined with one carried over from an earlier zone.
    state: State,
    /// Whether `state` is the incoming bytes as they came.
    verbatim: bool,
    /// The library must send: the carried copy held more than the zone's, or the flag was set.
    unsent: bool,
    groups: Vec<Group>,
}

fn keep_whole(conn: &Connection, incoming: &Incoming, old: Option<&Row>) -> Result<()> {
    let system = if incoming.fresh { incoming.system.clone() } else { old.and_then(|row| row.system.clone()) };
    put(
        conn,
        &Row {
            name: incoming.name.clone(),
            kind: incoming.kind.clone(),
            version: incoming.version,
            system,
            held: Some(incoming.state.clone()),
            flags: KEPT | old.filter(|_| !incoming.fresh).map_or(0, |row| row.flags & UNSENT),
        },
    )
}

fn merge_applied(into: &mut Applied, more: Applied) {
    let ids: BTreeSet<i64> = into.bookmark_ids.drain(..).chain(more.bookmark_ids).collect();
    into.bookmark_ids = ids.into_iter().collect();
    into.structure_changed |= more.structure_changed;
    into.feeds_changed |= more.feeds_changed;
    let gone: BTreeSet<Uuid> = into.feeds_gone.drain(..).chain(more.feeds_gone).collect();
    into.feeds_gone = gone.into_iter().collect();
    let deferred: BTreeSet<Uuid> = into.deferred_uids.drain(..).chain(more.deferred_uids).collect();
    into.deferred = deferred.len();
    into.deferred_uids = deferred.into_iter().collect();
}

/// Takes copies of records into the library: joins them through the engine, and writes for each
/// what the driver keeps of it. In the caller's savepoint.
fn absorb(conn: &Connection, incoming: Vec<Incoming>) -> Result<Absorbed> {
    let mut out = Absorbed::default();
    let mut known: Vec<Known> = Vec::new();
    for incoming in incoming {
        let old = row(conn, &incoming.name)?;
        if incoming.name == LIBRARY_NAME || incoming.kind == LIBRARY_KIND {
            if incoming.name != LIBRARY_NAME {
                // A second record of the kind is none of this build's.
                keep_whole(conn, &incoming, old.as_ref())?;
                continue;
            }
            match LibraryState::decode(&incoming.state) {
                Ok(server) => {
                    let mut joined = server.clone();
                    let mine = old.as_ref().filter(|row| row.flags & KEPT == 0).and_then(|row| row.held.as_deref());
                    if let Some(mine) = mine.and_then(|held| LibraryState::decode(held).ok()) {
                        joined.join(&mine);
                    }
                    put(
                        conn,
                        &Row {
                            name: incoming.name.clone(),
                            kind: LIBRARY_KIND.into(),
                            version: incoming.version,
                            // A copy applied again (not one the zone just gave) keeps the
                            // system fields the zone gave with it.
                            system: if incoming.fresh { incoming.system.clone() } else { old.as_ref().and_then(|row| row.system.clone()) },
                            held: Some(joined.encode()),
                            flags: if joined != server { UNSENT } else { 0 },
                        },
                    )?;
                    out.library = Some(joined);
                }
                Err(_) => keep_whole(conn, &incoming, old.as_ref())?,
            }
            continue;
        }
        let parsed = match (codec::entity_of(&incoming.kind), Uuid::parse_str(&incoming.name)) {
            (Some(entity), Ok(uid)) => State::decode(&incoming.state).map(|state| (entity, uid, state)),
            _ => Err(Unreadable::Newer),
        };
        let Ok((entity, uid, mut state)) = parsed else {
            keep_whole(conn, &incoming, old.as_ref())?;
            continue;
        };
        let mut verbatim = true;
        let mut unsent = !incoming.fresh && old.as_ref().is_some_and(|row| row.flags & UNSENT != 0);
        // A copy from a zone the library was in before joins the first one this zone gives.
        let carried = old.as_ref().filter(|row| incoming.fresh && row.system.is_none() && row.flags & KEPT == 0);
        if let Some(carried) = carried.and_then(|row| row.held.as_deref()).and_then(|held| State::decode(held).ok()) {
            if carried.exceeds(&state) {
                state.join(&carried);
                verbatim = false;
                unsent = true;
            }
        }
        let groups = state.groups(entity, uid);
        known.push(Known { incoming, entity, uid, state, verbatim, unsent, groups });
    }

    // One batch, so a record and what it refers to resolve whatever their order. A batch the
    // engine refuses is taken record by record, and the record it refuses is kept whole: bad
    // data from one device must not stop the rest.
    let batch: Vec<Group> = known.iter().flat_map(|k| k.groups.iter().cloned()).collect();
    let mut refused: BTreeSet<Uuid> = BTreeSet::new();
    match if batch.is_empty() { Ok(Applied::default()) } else { koona_sync::apply(conn, &batch) } {
        Ok(applied) => out.applied = applied,
        Err(_) => {
            for k in &known {
                match koona_sync::apply(conn, &k.groups) {
                    Ok(applied) => merge_applied(&mut out.applied, applied),
                    Err(error) => {
                        eprintln!("Koona Pin: an iCloud record the engine refuses is kept as it came: {error}");
                        refused.insert(k.uid);
                    }
                }
            }
        }
    }
    let deferred: BTreeSet<Uuid> = out.applied.deferred_uids.iter().copied().collect();
    for k in known {
        let old = row(conn, &k.incoming.name)?;
        if refused.contains(&k.uid) {
            keep_whole(conn, &k.incoming, old.as_ref())?;
            continue;
        }
        let local = State::from_groups(&koona_sync::record_state(conn, k.entity, k.uid)?);
        let waits = deferred.contains(&k.uid);
        let held = (waits || k.state.exceeds(&local)).then(|| if k.verbatim { k.incoming.state.clone() } else { k.state.encode() });
        let unsent = k.unsent || local.exceeds(&k.state);
        let mut flags = if waits { INBOX } else { 0 };
        if unsent {
            flags |= UNSENT;
        }
        put(
            conn,
            &Row {
                name: k.incoming.name.clone(),
                kind: k.incoming.kind.clone(),
                version: k.incoming.version,
                system: if k.incoming.fresh { k.incoming.system.clone() } else { old.and_then(|row| row.system) },
                held,
                flags,
            },
        )?;
    }
    Ok(out)
}

/// The held copies that wait (and, after an update of the app, those kept whole) applied again,
/// until a pass places none of them.
fn settle(conn: &Connection, kept_too: bool) -> Result<Applied> {
    let mut total = Applied::default();
    let mut bits = INBOX | if kept_too { KEPT } else { 0 };
    loop {
        let names = names_flagged(conn, bits)?;
        if names.is_empty() {
            break;
        }
        let mut incoming = Vec::new();
        for name in &names {
            if let Some(Row { name, kind, version, held: Some(state), .. }) = row(conn, name)? {
                incoming.push(Incoming { name, kind, version, state, system: None, fresh: false });
            }
        }
        let applied = absorb(conn, incoming)?.applied;
        let changed = !applied.bookmark_ids.is_empty() || applied.structure_changed;
        merge_applied(&mut total, applied);
        bits = INBOX;
        // Again only while it helps: a record placed now may be what another one waits for.
        if !changed || names_flagged(conn, INBOX)?.len() >= names.len() {
            break;
        }
    }
    total.deferred_uids = names_flagged(conn, INBOX)?.iter().filter_map(|name| Uuid::parse_str(name).ok()).collect();
    total.deferred = total.deferred_uids.len();
    Ok(total)
}

/// What the handler and the caller's thread share. Held only for a moment, never across a
/// command or a call into the library.
#[derive(Default)]
struct Shared {
    zone: Option<String>,
    pause: Option<Pause>,
    /// Whether the zone is known to exist; while it is not, a missing zone is made.
    zone_made: bool,
    made_here: bool,
    seen: Vec<String>,
    moving: bool,
    /// Fetched pages, written with the transport's next state.
    pages: Vec<Record>,
    /// CloudKit deletions of records, which Koona Pin never makes: taken as "the zone lost it".
    lost: Vec<String>,
    /// Encrypted data was reset: the zone is made and filled again by the next call (`REUPLOAD`).
    reupload: bool,
    /// The zone's deletion was saved, or the zone was not there to delete ([`Driver::turn_off`]).
    zone_deleted: bool,
    /// A save found no zone where one was: the next fetch says why (deleted, purged, reset).
    zone_missing: bool,
    /// The fetch after such a save explained nothing: one more send is tried, not more.
    unexplained: bool,
    waiting: usize,
    quota_full: bool,
    last_error: Option<String>,
    /// A send asked for another one: a conflict joined, a zone to make.
    again: bool,
    fetch_failed: bool,
    /// A write in a handler failed: the engine is closed after the command.
    broken: Option<String>,
    /// Every event the transport reported, counted: a fetch that reports none did not run.
    events: u64,
}

struct Core {
    library: Arc<dyn Library>,
    config: Config,
    shared: Mutex<Shared>,
}

impl Core {
    fn shared(&self) -> MutexGuard<'_, Shared> {
        self.shared.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// `work` in one savepoint on the library's connection.
    fn tx<T>(&self, work: impl FnOnce(&Connection) -> Result<T>) -> Result<T> {
        let mut work = Some(work);
        let mut out = None;
        self.library.with(&mut |conn| {
            if let Some(work) = work.take() {
                out = Some(atomic(conn, work));
            }
        });
        out.unwrap_or_else(|| Err(Error::Library("no connection".into())))
    }

    /// Sync is on in memory and the library says nothing of it: the library was replaced under
    /// the driver (a restore), and what is in memory is of the library that was there before.
    fn orphaned(&self) -> bool {
        self.shared().zone.is_some() && matches!(self.tx(|conn| meta(conn, ZONE)), Ok(None))
    }

    fn notify(&self, notice: Notice) {
        if let Some(notify) = &self.config.notify {
            notify(notice);
        }
    }

    fn applied(&self, applied: Applied) {
        if !applied.bookmark_ids.is_empty() || applied.structure_changed || applied.feeds_changed || !applied.feeds_gone.is_empty() {
            self.notify(Notice::Applied(applied));
        }
    }

    fn pause(&self, pause: Pause) {
        self.shared().pause = Some(pause);
        if let Err(error) = self.tx(|conn| set_meta(conn, PAUSE, Some(pause.name()))) {
            self.shared().broken = Some(error.to_string());
        }
        self.notify(Notice::Status);
    }

    /// The transport's events. Never a command, never a panic: a failure is noted, answered with
    /// nothing, and the caller closes the engine.
    fn handle(&self, event: Event) -> Reply {
        self.shared().events += 1;
        let provider = matches!(event, Event::Record { .. });
        let sent = matches!(event, Event::Sent { .. });
        // Broken, or the library was replaced under the driver: nothing is taken and nothing is
        // given, until the next call closes the engine.
        if self.shared().broken.is_some() || self.orphaned() {
            return if sent { Reply::Sent { requeue: Vec::new(), create_zone: false } } else { Reply::Nothing };
        }
        match self.event(event) {
            Ok(reply) => reply,
            Err(error) => {
                eprintln!("Koona Pin: iCloud sync could not take an event: {error}");
                // The provider keeps its save pending; anything else stops the engine.
                if !provider {
                    self.shared().broken = Some(error.to_string());
                }
                if sent {
                    Reply::Sent { requeue: Vec::new(), create_zone: false }
                } else {
                    Reply::Nothing
                }
            }
        }
    }

    fn event(&self, event: Event) -> Result<Reply> {
        let (zone, paused) = {
            let shared = self.shared();
            (shared.zone.clone().unwrap_or_default(), shared.pause.is_some())
        };
        match event {
            Event::Record { zone: asked, name } => {
                // Paused: nothing goes out; the save stays pending.
                if paused {
                    return Ok(Reply::Nothing);
                }
                if asked != zone {
                    return Ok(Reply::Record(None));
                }
                let built = self.tx(|conn| {
                    let built = build(conn, &zone, &name)?;
                    match &built {
                        Ok(Some(_)) => {}
                        // Nothing under the name: nothing to send any more.
                        Ok(None) => {
                            conn.execute("UPDATE icloud_records SET flags = flags & ~?1 WHERE name = ?2", params![UNSENT, name])?;
                        }
                        Err(_) => {
                            conn.execute(
                                "UPDATE icloud_records SET flags = (flags | ?1) & ~?2 WHERE name = ?3",
                                params![OVERSIZE, UNSENT, name],
                            )?;
                        }
                    }
                    Ok(built)
                })?;
                Ok(Reply::Record(built.unwrap_or(None)))
            }
            Event::Fetched { modified, deleted } => {
                let mut shared = self.shared();
                if !paused {
                    shared.pages.extend(modified.into_iter().filter(|record| record.zone == zone));
                    shared.lost.extend(deleted.into_iter().filter(|id| id.zone == zone).map(|id| id.name));
                }
                Ok(Reply::Nothing)
            }
            Event::State { state } => {
                let (pages, lost) = {
                    let mut shared = self.shared();
                    (std::mem::take(&mut shared.pages), std::mem::take(&mut shared.lost))
                };
                // Paused: the pages were not taken, so the state that covers them is not kept.
                if paused {
                    return Ok(Reply::Nothing);
                }
                let fetched = !pages.is_empty();
                let absorbed = self.tx(|conn| {
                    let incoming = pages
                        .into_iter()
                        .map(|r| Incoming { name: r.name, kind: r.kind, version: r.version, state: r.state, system: r.system, fresh: true })
                        .collect();
                    let absorbed = absorb(conn, incoming)?;
                    for name in &lost {
                        // The zone no longer has it; the library does. Whether it goes up again
                        // is decided when the fetch ends (`restore_lost`).
                        conn.execute(
                            "UPDATE icloud_records SET flags = flags | ?1 WHERE name = ?2 AND flags & ?3 = 0",
                            params![LOST, name, KEPT],
                        )?;
                    }
                    if fetched {
                        set_meta(conn, ZONE_MADE, Some("1"))?;
                    }
                    follow(conn, &zone, absorbed.library.as_ref())?;
                    set_meta(conn, ENGINE_STATE, Some(&state))?;
                    Ok((absorbed, meta(conn, MOVING_TO)?.is_some(), gated(conn)?))
                })?;
                let (absorbed, moving, gated) = absorbed;
                {
                    let mut shared = self.shared();
                    shared.zone_made |= fetched;
                    shared.moving = moving;
                }
                self.applied(absorbed.applied);
                if gated {
                    // The page was taken, with the state that covers it; nothing more is.
                    self.pause(Pause::UpdateNeeded);
                } else if fetched {
                    self.notify(Notice::Status);
                }
                Ok(Reply::Nothing)
            }
            Event::Account { change } => {
                match change {
                    AccountChange::SignOut => self.pause(Pause::SignedOut),
                    AccountChange::SwitchAccounts => self.pause(Pause::AccountSwitched),
                    AccountChange::SignIn | AccountChange::Unknown => {}
                }
                Ok(Reply::Nothing)
            }
            Event::Database { modified, deleted } => {
                let exists = modified.contains(&zone);
                if let Some(deletion) = deleted.iter().find(|d| d.zone == zone && !exists && !paused) {
                    match deletion.reason {
                        ZoneDeletionReason::Purged => self.pause(Pause::ZonePurged),
                        ZoneDeletionReason::EncryptedDataReset => {
                            self.tx(|conn| set_meta(conn, REUPLOAD, Some("1")))?;
                            self.shared().reupload = true;
                            self.notify(Notice::Status);
                        }
                        ZoneDeletionReason::Deleted | ZoneDeletionReason::Unknown => self.pause(Pause::ZoneDeleted),
                    }
                }
                // An older library zone that was not there when this device made its own: both
                // were made at the same moment, and the older stays.
                let (made_here, seen) = {
                    let shared = self.shared();
                    (shared.made_here, shared.seen.clone())
                };
                if made_here && !paused {
                    if let Some(rival) = zone::rival(&zone, &seen, &modified) {
                        let moving = self.tx(|conn| {
                            if meta(conn, MOVING_TO)?.is_none() {
                                set_meta(conn, MOVING_TO, Some(&rival))?;
                                set_meta(conn, MOVING_CLOSE, Some("1"))?;
                                set_meta(conn, MOVING_CONTAINER, None)?;
                            }
                            Ok(true)
                        })?;
                        self.shared().moving = moving;
                        self.notify(Notice::Status);
                    }
                }
                Ok(Reply::Nothing)
            }
            Event::Sent { saved, failed, waiting } => self.sent(&zone, paused, saved, failed, waiting),
            Event::SentDatabase { saved, deleted, failed } => {
                if saved.contains(&zone) {
                    self.tx(|conn| set_meta(conn, ZONE_MADE, Some("1")))?;
                    self.shared().zone_made = true;
                }
                if deleted.contains(&zone) {
                    self.shared().zone_deleted = true;
                }
                for failure in failed.iter().filter(|f| f.zone == zone) {
                    // A zone that is not there is as good as deleted.
                    if matches!(failure.code, FailureCode::ZoneNotFound | FailureCode::UserDeletedZone) {
                        self.shared().zone_deleted = true;
                    }
                    match &failure.code {
                        FailureCode::QuotaExceeded => self.shared().quota_full = true,
                        FailureCode::UserDeletedZone => self.pause(Pause::ZonePurged),
                        code => self.shared().last_error = Some(code_name(code)),
                    }
                }
                Ok(Reply::Nothing)
            }
            Event::FetchFailed { zone: failed, code } => {
                if failed == zone {
                    // After an encrypted data reset the zone is this device's to make again.
                    let made = {
                        let mut shared = self.shared();
                        shared.fetch_failed = true;
                        shared.zone_made && !shared.reupload
                    };
                    match code {
                        FailureCode::UserDeletedZone if !paused => self.pause(Pause::ZonePurged),
                        FailureCode::ZoneNotFound if made && !paused => self.pause(Pause::ZoneDeleted),
                        // Not made yet: the next send makes it.
                        FailureCode::ZoneNotFound => {}
                        code => self.shared().last_error = Some(code_name(&code)),
                    }
                }
                Ok(Reply::Nothing)
            }
        }
    }

    fn sent(&self, zone: &str, paused: bool, saved: Vec<bridge::Saved>, failed: Vec<Failure>, waiting: Vec<Failure>) -> Result<Reply> {
        let zone_made = {
            let shared = self.shared();
            shared.zone_made && !shared.reupload
        };
        let mut requeue: Vec<String> = Vec::new();
        let mut create_zone = false;
        let mut pause = None;
        let mut zone_missing = false;
        let mut quota_full = false;
        let mut last_error = None;
        let applied = self.tx(|conn| {
            let mut applied = Applied::default();
            for saved in saved.iter().filter(|s| s.zone == zone) {
                conn.prepare_cached("UPDATE icloud_records SET system = ?1, flags = flags & ~?2 WHERE name = ?3")?
                    .execute(params![saved.system, UNSENT, saved.name])?;
            }
            for failure in failed.iter().filter(|f| f.zone == zone) {
                match &failure.code {
                    FailureCode::ServerRecordChanged => {
                        let Some(server) = failure.server.clone() else { continue };
                        // The server's copy joins the library like a fetched one; what the library
                        // still holds beyond it goes again, on the server's change tag.
                        let incoming = Incoming {
                            name: server.name,
                            kind: server.kind,
                            version: server.version,
                            state: server.state,
                            system: server.system,
                            fresh: true,
                        };
                        let absorbed = absorb(conn, vec![incoming])?;
                        // The zone's own record may say the zone is closed, as a fetched one may.
                        follow(conn, zone, absorbed.library.as_ref())?;
                        // Or that it asks for a newer build.
                        if gated(conn)? {
                            pause = Some(Pause::UpdateNeeded);
                        }
                        merge_applied(&mut applied, absorbed.applied);
                        if row(conn, &failure.name)?.is_some_and(|row| row.flags & UNSENT != 0) {
                            requeue.push(failure.name.clone());
                        }
                    }
                    FailureCode::QuotaExceeded => quota_full = true,
                    FailureCode::ZoneNotFound if !zone_made => {
                        create_zone = true;
                        requeue.push(failure.name.clone());
                    }
                    // The zone was there and is not: a save cannot tell a deletion from an
                    // encrypted data reset, the fetch after it can.
                    FailureCode::ZoneNotFound => zone_missing = true,
                    FailureCode::UserDeletedZone => pause = Some(Pause::ZonePurged),
                    FailureCode::UnknownItem => {
                        conn.execute("UPDATE icloud_records SET system = NULL WHERE name = ?1", [&failure.name])?;
                        requeue.push(failure.name.clone());
                    }
                    FailureCode::LimitExceeded => {
                        conn.execute(
                            "UPDATE icloud_records SET flags = (flags | ?1) & ~?2 WHERE name = ?3",
                            params![OVERSIZE, UNSENT, failure.name],
                        )?;
                    }
                    code @ FailureCode::Other(_) => {
                        eprintln!("Koona Pin: iCloud did not save a record: {}", code_name(code));
                        last_error = Some(code_name(code));
                    }
                }
            }
            Ok((applied, meta(conn, MOVING_TO)?.is_some()))
        })?;
        let (applied, moving) = applied;
        if paused || pause.is_some() {
            requeue.clear();
            create_zone = false;
        }
        {
            let mut shared = self.shared();
            shared.waiting = waiting.len();
            shared.zone_missing |= zone_missing;
            shared.moving = moving;
            shared.quota_full |= quota_full;
            shared.again |= !requeue.is_empty() || create_zone;
            if last_error.is_some() {
                shared.last_error = last_error;
            }
        }
        if let Some(pause) = pause.filter(|_| !paused) {
            self.pause(pause);
        }
        if zone_missing {
            // Work for `Driver::sync`, also when the transport sent by itself.
            self.notify(Notice::Status);
        }
        self.applied(applied);
        Ok(Reply::Sent { requeue, create_zone })
    }
}

fn code_name(code: &FailureCode) -> String {
    match code {
        FailureCode::ServerRecordChanged => "serverRecordChanged".into(),
        FailureCode::QuotaExceeded => "quotaExceeded".into(),
        FailureCode::ZoneNotFound => "zoneNotFound".into(),
        FailureCode::UserDeletedZone => "userDeletedZone".into(),
        FailureCode::UnknownItem => "unknownItem".into(),
        FailureCode::LimitExceeded => "limitExceeded".into(),
        FailureCode::Other(name) => name.clone(),
    }
}

/// iCloud sync of one library. Every method that reaches iCloud blocks: call it from a blocking
/// task, never from the main thread, and drop the driver there too.
pub struct Driver {
    core: Arc<Core>,
    /// The transport's engine, opened by the first call that needs it. Only callers take this
    /// lock, never the handler, so the engine may be dropped while it is held.
    engine: Mutex<Option<Engine>>,
}

type EngineGuard<'a> = MutexGuard<'a, Option<Engine>>;

impl Driver {
    /// Reads where sync stands from the library. Reaches nothing outside it.
    pub fn open(library: Arc<dyn Library>, config: Config) -> Result<Driver> {
        let core = Arc::new(Core { library, config, shared: Mutex::new(Shared::default()) });
        let shared = core.tx(|conn| {
            Ok(Shared {
                zone: meta(conn, ZONE)?,
                pause: meta(conn, PAUSE)?.and_then(|name| Pause::named(&name)),
                zone_made: flag(conn, ZONE_MADE)?,
                made_here: flag(conn, MADE_HERE)?,
                seen: meta(conn, SEEN)?.and_then(|seen| serde_json::from_str(&seen).ok()).unwrap_or_default(),
                moving: meta(conn, MOVING_TO)?.is_some(),
                reupload: flag(conn, REUPLOAD)?,
                ..Shared::default()
            })
        })?;
        *core.shared() = shared;
        Ok(Driver { core, engine: Mutex::new(None) })
    }

    fn engine(&self) -> EngineGuard<'_> {
        self.engine.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// The engine, opened on the library's zone with the state last saved.
    fn opened<'g>(&self, guard: &'g mut EngineGuard<'_>) -> Result<&'g Engine> {
        if guard.is_none() {
            let zone = self.core.shared().zone.clone().ok_or(Error::Off)?;
            let state = self.core.tx(|conn| meta(conn, ENGINE_STATE))?;
            let open = |state: Option<String>| {
                let core = self.core.clone();
                let options = Options { engine: self.core.config.engine, zone: zone.clone(), state, manual: self.core.config.manual };
                Engine::open(options, move |event| core.handle(event))
            };
            let fresh = state.is_none();
            let (engine, fresh) = match open(state) {
                Ok(engine) => (engine, fresh),
                // A state that does not decode is dropped: the zone is fetched from the start, and
                // what was pending is sent from the driver's own flags.
                Err(error) if error.code == "badState" => {
                    self.core.tx(|conn| set_meta(conn, ENGINE_STATE, None))?;
                    (open(None)?, true)
                }
                Err(error) => return Err(error.into()),
            };
            let make = fresh && {
                let shared = self.core.shared();
                shared.made_here && !shared.zone_made
            };
            if make {
                engine.create_zone()?;
            }
            **guard = Some(engine);
        }
        self.broken(guard)?;
        guard.as_ref().ok_or(Error::Off)
    }

    /// After a command: a handler that could not write closes the engine, which then opens from
    /// the state last saved, so nothing it reported since is skipped.
    fn broken(&self, guard: &mut EngineGuard<'_>) -> Result<()> {
        let broken = self.core.shared().broken.take();
        match broken {
            Some(what) => {
                **guard = None;
                let mut shared = self.core.shared();
                shared.pages.clear();
                shared.lost.clear();
                Err(Error::Library(what))
            }
            None => Ok(()),
        }
    }

    fn command(&self, guard: &mut EngineGuard<'_>, run: impl FnOnce(&Engine) -> std::result::Result<(), bridge::Error>) -> Result<()> {
        let result = run(self.opened(guard)?);
        self.broken(guard)?;
        if let Err(error) = &result {
            self.core.shared().last_error = Some(error.code.clone());
        }
        Ok(result?)
    }

    fn paused(&self) -> Result<()> {
        let shared = self.core.shared();
        match (&shared.zone, shared.pause) {
            (None, _) => Err(Error::Off),
            (_, Some(pause)) => Err(Error::Paused(pause)),
            _ => Ok(()),
        }
    }

    /// The account's library zones, the oldest first: what [`Start::Join`] may name. One request.
    pub fn zones(&self) -> Result<Vec<String>> {
        Ok(zone::libraries(&bridge::list_zones(self.core.config.engine)?))
    }

    /// Turns iCloud sync on for the library, or on again after a pause that asked the person
    /// (another account, a deleted zone). The library must be a replica of the engine already
    /// ([`koona_sync::attach`] and [`koona_sync::baseline`]). Nothing is sent or fetched yet:
    /// [`Driver::sync`] does that.
    pub fn start(&self, how: Start) -> Result<()> {
        let zones = self.zones()?;
        let (zone, made_here) = match how {
            Start::New => (zone::new_name(), true),
            Start::Join(zone) if zones.contains(&zone) => (zone, false),
            Start::Join(zone) => return Err(Error::NoSuchZone(zone)),
        };
        let mut guard = self.engine();
        *guard = None;
        self.core.tx(|conn| {
            own_counter(conn)?;
            set_meta(conn, ZONE, Some(&zone))?;
            set_meta(conn, MADE_HERE, Some(if made_here { "1" } else { "0" }))?;
            set_meta(conn, ZONE_MADE, Some(if made_here { "0" } else { "1" }))?;
            set_meta(conn, SEEN, Some(&serde_json::to_string(&zones).unwrap_or_else(|_| "[]".into())))?;
            set_meta(conn, UPLOAD_ALL, Some("1"))?;
            for key in [ENGINE_STATE, PAUSE, MOVING_TO, MOVING_CLOSE, MOVING_CONTAINER, MOVING_BLOCKED, REUPLOAD] {
                set_meta(conn, key, None)?;
            }
            leave_zone(conn)?;
            if made_here {
                put(conn, &Row { name: LIBRARY_NAME.into(), kind: LIBRARY_KIND.into(), version: MODEL, flags: UNSENT, ..Row::default() })?;
            }
            Ok(())
        })?;
        {
            let mut shared = self.core.shared();
            *shared = Shared { zone: Some(zone), zone_made: !made_here, made_here, seen: zones, ..Shared::default() };
        }
        self.opened(&mut guard)?;
        self.core.notify(Notice::Status);
        Ok(())
    }

    /// Fetches what the zone has that this device has not seen, applies it, and applies the
    /// records that waited for it.
    pub fn fetch(&self) -> Result<()> {
        let mut guard = self.engine();
        self.resume(&mut guard)?;
        self.paused()?;
        self.fetch_with(&mut guard)?;
        self.paused()
    }

    fn fetch_with(&self, guard: &mut EngineGuard<'_>) -> Result<()> {
        {
            // This fetch says why a zone is gone, if a save found it gone.
            let mut shared = self.core.shared();
            shared.fetch_failed = false;
            shared.zone_missing = false;
        }
        // Opened first: an engine may report its account as it opens, which is no fetch.
        self.opened(guard)?;
        let before = self.core.shared().events;
        self.command(guard, |engine| engine.fetch())?;
        if self.core.shared().events == before {
            // Every fetch that runs reports at least the transport's state, also when nothing
            // changed (seen on the real container). One that reports nothing did not run: a
            // CKSyncEngine that syncs by itself, opened again on its saved state, answers every
            // fetch so and never fetches (seen on the real container; README.md, "What the fake
            // does like CloudKit"). It is a failure, never a clean round that looks synced, and the
            // engine opens again from its saved state with the next call.
            **guard = None;
            self.core.shared().last_error = Some(FETCH_NOT_RUN.into());
            return Err(Error::Cloud(bridge::Error { code: FETCH_NOT_RUN.into(), message: "the fetch reported nothing: it did not run".into() }));
        }
        if self.core.shared().pause == Some(Pause::UpdateNeeded) {
            // The zone asks for a newer build: what this fetch brought before it said so is in
            // the library, and nothing follows from it. No deletion is undone, nothing is
            // flagged to go up.
            return Ok(());
        }
        let clean = !self.core.shared().fetch_failed;
        self.zone_reset(guard)?;
        let made = self.core.shared().zone_made;
        let applied = self.core.tx(|conn| {
            // A build of another model than the one that last read them reads the kept records
            // again; the model is noted only with the pass that did.
            let model = MODEL.to_string();
            let kept_too = meta(conn, MODEL_SEEN)?.as_deref() != Some(model.as_str());
            // Before the copies that wait are applied again: that writes their rows anew.
            if clean {
                restore_lost(conn)?;
            }
            let applied = settle(conn, kept_too)?;
            if kept_too {
                set_meta(conn, MODEL_SEEN, Some(&model))?;
                // The zone's own record may be one this build reads now, and say it is closed.
                let library = row(conn, LIBRARY_NAME)?.filter(|row| row.flags & KEPT == 0);
                let library = library.and_then(|row| row.held).and_then(|held| LibraryState::decode(&held).ok());
                if let Some(zone) = meta(conn, ZONE)? {
                    follow(conn, &zone, library.as_ref())?;
                }
            }
            // Once the zone was read whole (or is this device's to make): what it lacks goes up.
            // Not into a zone the library is about to leave, unless the move waits for an update.
            let staying = meta(conn, MOVING_TO)?.is_none() || flag(conn, MOVING_BLOCKED)?;
            if flag(conn, UPLOAD_ALL)? && (clean || !made) && staying {
                mark_everything(conn)?;
                set_meta(conn, UPLOAD_ALL, None)?;
            }
            Ok(applied)
        })?;
        self.core.applied(applied);
        Ok(())
    }

    /// After an encrypted data reset: the zone is made again and everything goes up again.
    fn zone_reset(&self, guard: &mut EngineGuard<'_>) -> Result<()> {
        if !self.core.shared().reupload {
            return Ok(());
        }
        self.core.tx(|conn| {
            conn.execute("UPDATE icloud_records SET system = NULL", [])?;
            conn.execute(
                "INSERT INTO icloud_records (name, kind, version, flags) VALUES (?1, ?2, ?3, ?4)
                 ON CONFLICT (name) DO UPDATE SET flags = flags | ?4",
                params![LIBRARY_NAME, LIBRARY_KIND, MODEL, UNSENT],
            )?;
            set_meta(conn, ZONE_MADE, Some("0"))?;
            set_meta(conn, MADE_HERE, Some("1"))?;
            // The zone is empty: everything goes up, whichever of fetch and send comes first.
            mark_everything(conn)?;
            set_meta(conn, UPLOAD_ALL, None)?;
            set_meta(conn, REUPLOAD, None)
        })?;
        {
            let mut shared = self.core.shared();
            shared.zone_made = false;
            shared.made_here = true;
            shared.reupload = false;
        }
        self.command(guard, |engine| engine.create_zone())
    }

    /// Flags what this device changed, and sends everything flagged that fits. Answers whether
    /// another round is due: a conflict was joined and goes again, or the join itself changed the
    /// library.
    ///
    /// It does not fetch, and a zone says that it asks for a newer build only to a fetch: call
    /// [`Driver::fetch`] first (or [`Driver::sync`]), or this build may write into such a zone.
    pub fn send(&self) -> Result<bool> {
        let mut guard = self.engine();
        self.resume(&mut guard)?;
        self.paused()?;
        self.send_with(&mut guard)
    }

    fn send_with(&self, guard: &mut EngineGuard<'_>) -> Result<bool> {
        let zone = self.core.shared().zone.clone().ok_or(Error::Off)?;
        self.zone_reset(guard)?;
        let names = self.core.tx(|conn| {
            mark_local(conn)?;
            let mut names = Vec::new();
            for name in names_flagged(conn, UNSENT)? {
                // The size is checked before a save is queued: a record that cannot fit is
                // flagged and reported, not sent to be refused.
                match build(conn, &zone, &name)? {
                    Ok(Some(_)) => names.push(name),
                    Ok(None) => {
                        conn.execute("UPDATE icloud_records SET flags = flags & ~?1 WHERE name = ?2", params![UNSENT, name])?;
                    }
                    Err(_) => {
                        conn.execute(
                            "UPDATE icloud_records SET flags = (flags | ?1) & ~?2 WHERE name = ?3",
                            params![OVERSIZE, UNSENT, name],
                        )?;
                    }
                }
            }
            Ok(names)
        })?;
        {
            let mut shared = self.core.shared();
            shared.again = false;
            shared.waiting = 0;
            shared.quota_full = false;
            shared.last_error = None;
        }
        if names.iter().any(|name| name == LIBRARY_NAME) {
            // The zone's own record goes first and alone: a conflict on it may say that the zone
            // asks for a newer build, and then nothing else goes.
            self.command(guard, |engine| engine.queue(&[LIBRARY_NAME.to_string()]))?;
            self.command(guard, |engine| engine.send())?;
            self.paused()?;
        }
        let names: Vec<String> = names.into_iter().filter(|name| name != LIBRARY_NAME).collect();
        if !names.is_empty() {
            self.command(guard, |engine| engine.queue(&names))?;
        }
        self.command(guard, |engine| engine.send())?;
        self.paused()?;
        if std::mem::take(&mut self.core.shared().zone_missing) {
            // The fetch reports why the zone is gone: it pauses, or the zone is there again
            // (made by this device or another) and what failed goes once more. A fetch that
            // failed itself says nothing, and nothing more is due.
            self.fetch_with(guard)?;
            self.paused()?;
            self.core.notify(Notice::Status);
            let mut shared = self.core.shared();
            // Explained nothing twice in a row: no further round is asked for.
            let made = shared.zone_made;
            let repeated = std::mem::replace(&mut shared.unexplained, made);
            return Ok(!made || !(shared.fetch_failed || repeated));
        }
        let again = {
            let mut shared = self.core.shared();
            shared.unexplained = false;
            shared.again
        };
        let changed = self.core.tx(|conn| Ok(own_counter(conn)? > queued(conn)?))?;
        self.core.notify(Notice::Status);
        Ok(again || changed)
    }

    /// One whole sync: fetch, follow the library if its zone moved, send, and again while a
    /// conflict or a join left more to do. Answers where sync stands afterwards.
    pub fn sync(&self) -> Result<Status> {
        let mut guard = self.engine();
        self.resume(&mut guard)?;
        self.paused()?;
        for _ in 0..ROUNDS {
            self.fetch_with(&mut guard)?;
            self.paused()?;
            if self.relocate(&mut guard)? {
                continue;
            }
            self.paused()?;
            if !self.send_with(&mut guard)? {
                break;
            }
        }
        drop(guard);
        self.status()
    }

    /// The library was replaced under the driver: a restore clears what iCloud sync keeps, as it
    /// clears the engine's state, and a restored library has sync off until the person turns it
    /// on again ([`Driver::start`]), so that the zone's newer state does not undo the restore
    /// unasked. The driver turns itself off: the engine is closed, nothing more is fetched or
    /// sent, and the call that found it answers [`Error::Off`] like any call on a library with
    /// sync off.
    fn replaced(&self, guard: &mut EngineGuard<'_>) -> Result<()> {
        if !self.core.orphaned() {
            return Ok(());
        }
        **guard = None;
        // What a handler may have written since the restore belongs to no zone of this library.
        self.core.tx(|conn| {
            conn.execute("DELETE FROM icloud_meta", [])?;
            conn.execute("DELETE FROM icloud_records", [])?;
            Ok(())
        })?;
        *self.core.shared() = Shared::default();
        self.core.notify(Notice::Status);
        Ok(())
    }

    /// Before every call that reaches iCloud: a pause that ended by itself is lifted, and a zone
    /// whose own record asks for a newer build pauses, whatever else paused sync since it came.
    fn resume(&self, guard: &mut EngineGuard<'_>) -> Result<()> {
        self.replaced(guard)?;
        self.lift(guard)?;
        let open = {
            let shared = self.core.shared();
            shared.zone.is_some() && shared.pause.is_none()
        };
        if open && self.core.tx(gated)? {
            self.core.pause(Pause::UpdateNeeded);
        }
        Ok(())
    }

    /// After a sign-out: sync goes on when the same account is back (the library's zone is in
    /// it), and waits for the person when another one is. After an update of the app: sync goes
    /// on when this build is the one the library waited for.
    fn lift(&self, guard: &mut EngineGuard<'_>) -> Result<()> {
        let pause = self.core.shared().pause;
        if pause == Some(Pause::UpdateNeeded) {
            // This build may be the update: it goes on once it reaches the container the
            // library moved to, and reads the zone's own record.
            let (container, gated) = self.core.tx(|conn| Ok((meta(conn, MOVING_CONTAINER)?, gated(conn)?)))?;
            let reachable = match container {
                // Not knowing this build's container keeps the pause.
                Some(container) => bridge::container().is_ok_and(|own| own == container),
                None => true,
            };
            if reachable && !gated {
                self.core.tx(|conn| {
                    if row(conn, LIBRARY_NAME)?.is_some_and(|row| row.flags & KEPT != 0) {
                        // The zone's record is this build's to read now: the next fetch reads
                        // it again with everything else that was kept, whatever model was noted.
                        set_meta(conn, MODEL_SEEN, None)?;
                    }
                    set_meta(conn, PAUSE, None)
                })?;
                self.core.shared().pause = None;
                self.core.notify(Notice::Status);
            }
            return Ok(());
        }
        if pause != Some(Pause::SignedOut) {
            return Ok(());
        }
        let kind = self.core.config.engine;
        if bridge::account_status(kind)? != AccountStatus::Available {
            return Ok(());
        }
        let zone = self.core.shared().zone.clone().ok_or(Error::Off)?;
        if bridge::list_zones(kind)?.contains(&zone) {
            // The engine dropped what was pending and may have dropped its tokens: it starts
            // over, and the driver's own flags say what is still to send.
            **guard = None;
            self.core.tx(|conn| {
                set_meta(conn, PAUSE, None)?;
                set_meta(conn, ENGINE_STATE, None)
            })?;
            self.core.shared().pause = None;
            self.core.notify(Notice::Status);
        } else {
            self.core.pause(Pause::AccountSwitched);
        }
        Ok(())
    }

    /// Moves the library to the zone it was told to: after closing its own when this device made
    /// the newer of two zones, or following a zone another device closed. Answers whether it
    /// moved.
    fn relocate(&self, guard: &mut EngineGuard<'_>) -> Result<bool> {
        let moving = self.core.tx(|conn| Ok((meta(conn, MOVING_TO)?, flag(conn, MOVING_CLOSE)?, meta(conn, MOVING_CONTAINER)?)))?;
        let (Some(target), close, container) = moving else { return Ok(false) };
        if let Some(container) = container {
            // Another container: only a build that lists it can follow. Not knowing this
            // build's own is no reason to move.
            if bridge::container()? != container {
                self.core.pause(Pause::UpdateNeeded);
                return Ok(false);
            }
        }
        let blocked = close
            && self.core.tx(|conn| {
                let blocked = row(conn, LIBRARY_NAME)?.is_some_and(|row| row.flags & KEPT != 0);
                set_meta(conn, MOVING_BLOCKED, blocked.then_some("1"))?;
                Ok(blocked)
            })?;
        if blocked {
            // The zone's record does not read (one that asks for a newer build pauses sync
            // before this): this build cannot close the zone. Only the move waits
            // (`Status::moving_to` and `kept` say so): the library goes on syncing where it is,
            // as the other devices in the zone do.
            return Ok(false);
        }
        if close {
            // The zone's record says where the library went, for every device still in it.
            self.core.tx(|conn| {
                let old = row(conn, LIBRARY_NAME)?.filter(|row| row.flags & KEPT == 0);
                let mut state = old.as_ref().and_then(|row| row.held.as_deref()).and_then(|held| LibraryState::decode(held).ok()).unwrap_or_default();
                let closed = LibraryState { closed: Some(Successor { zone: target.clone(), container: None, more: BTreeMap::new() }), ..LibraryState::default() };
                if state.closed.is_none() {
                    state.join(&closed);
                    put(
                        conn,
                        &Row {
                            name: LIBRARY_NAME.into(),
                            kind: LIBRARY_KIND.into(),
                            version: MODEL,
                            system: old.and_then(|row| row.system),
                            held: Some(state.encode()),
                            flags: UNSENT,
                        },
                    )?;
                }
                Ok(())
            })?;
            for _ in 0..3 {
                self.command(guard, |engine| engine.queue(&[LIBRARY_NAME.to_string()]))?;
                self.command(guard, |engine| engine.send())?;
                self.paused()?;
                if self.core.tx(|conn| Ok(row(conn, LIBRARY_NAME)?.is_none_or(|row| row.flags & UNSENT == 0)))? {
                    break;
                }
            }
            if self.core.tx(|conn| Ok(row(conn, LIBRARY_NAME)?.is_none_or(|row| row.flags & (UNSENT | KEPT) != 0)))? {
                // Not saved (offline, rate limit), or the zone now holds a record this build
                // may not read: the library stays until its zone says where it went.
                return Ok(false);
            }
        }
        **guard = None;
        self.core.tx(|conn| {
            set_meta(conn, ZONE, Some(&target))?;
            set_meta(conn, MADE_HERE, Some("0"))?;
            set_meta(conn, ZONE_MADE, Some("1"))?;
            set_meta(conn, UPLOAD_ALL, Some("1"))?;
            for key in [ENGINE_STATE, MOVING_TO, MOVING_CLOSE, MOVING_CONTAINER, MOVING_BLOCKED] {
                set_meta(conn, key, None)?;
            }
            leave_zone(conn)
        })?;
        {
            let mut shared = self.core.shared();
            shared.zone = Some(target);
            shared.zone_made = true;
            shared.made_here = false;
            shared.moving = false;
            shared.pages.clear();
            shared.lost.clear();
        }
        self.opened(guard)?;
        self.core.notify(Notice::Status);
        Ok(true)
    }

    /// Where sync stands. Reads the library only.
    pub fn status(&self) -> Result<Status> {
        let (unsent, inbox, kept, too_large, moving_to, move_needs_update) = self.core.tx(|conn| {
            let count = |bit: i64| -> Result<usize> {
                Ok(conn
                    .prepare_cached("SELECT count(*) FROM icloud_records WHERE flags != 0 AND flags & ?1 != 0")?
                    .query_row([bit], |r| r.get::<_, i64>(0))? as usize)
            };
            let moving_to = meta(conn, MOVING_TO)?;
            let blocked = moving_to.is_some() && flag(conn, MOVING_BLOCKED)?;
            Ok((count(UNSENT)?, count(INBOX)?, count(KEPT)?, names_flagged(conn, OVERSIZE)?, moving_to, blocked))
        })?;
        let shared = self.core.shared();
        Ok(Status {
            zone: shared.zone.clone(),
            pause: shared.pause,
            unsent,
            waiting: shared.waiting.min(unsent),
            inbox,
            kept,
            quota_full: shared.quota_full,
            too_large,
            moving_to,
            move_needs_update,
            last_error: shared.last_error.clone(),
        })
    }

    /// Closes the engine and keeps everything: the next call opens it from its saved state.
    pub fn stop(&self) {
        let engine = self.engine().take();
        drop(engine);
    }

    /// Turns iCloud sync off for the library, which stays on the device as it is. With
    /// `delete_copy` the zone and every record in it are deleted first ("turn off and delete the
    /// iCloud copy"); the other devices then stop and ask. If the deletion does not go through,
    /// this is an error and sync stays on; so it is while the account is signed out or another
    /// one is signed in ([`Pause::SignedOut`], [`Pause::AccountSwitched`]): the copy is not there.
    pub fn turn_off(&self, delete_copy: bool) -> Result<()> {
        let mut guard = self.engine();
        // The copy is in the account that was signed in when sync ran: it cannot be deleted
        // while that account is signed out or another one is signed in, and saying it was
        // would be untrue.
        let other_account = |core: &Core| core.shared().pause.filter(|pause| matches!(pause, Pause::AccountSwitched | Pause::SignedOut));
        if delete_copy {
            // A sign-out may have been followed by another account, or by the same one.
            let _ = self.resume(&mut guard);
            if let Some(pause) = other_account(&self.core) {
                return Err(Error::Paused(pause));
            }
        }
        if delete_copy && self.core.shared().zone.is_some() {
            {
                let mut shared = self.core.shared();
                shared.zone_deleted = false;
                shared.last_error = None;
            }
            let zone = self.core.shared().zone.clone().unwrap_or_default();
            let before = self.core.tx(|conn| meta(conn, ENGINE_STATE))?;
            let attempt = self
                .command(&mut guard, |engine| engine.delete_zone())
                .and_then(|()| self.command(&mut guard, |engine| engine.send()));
            // Deleted when the transport said so, or when the account no longer lists the zone.
            // An account change noticed during the attempt: nothing was deleted of this library's.
            let account = other_account(&self.core);
            let deleted = account.is_none()
                && (self.core.shared().zone_deleted
                    || bridge::list_zones(self.core.config.engine).is_ok_and(|zones| !zones.contains(&zone)));
            if !deleted {
                // Not deleted (offline, rate limit): sync stays as it is, for another try. The
                // deletion must not stay pending in the transport, where a later send would
                // carry it out: the engine opens again from the state it had before.
                *guard = None;
                self.core.tx(|conn| set_meta(conn, ENGINE_STATE, before.as_deref()))?;
                if let Some(pause) = account {
                    return Err(Error::Paused(pause));
                }
                let code = self.core.shared().last_error.clone();
                return Err(attempt.err().unwrap_or_else(|| {
                    Error::Cloud(bridge::Error {
                        code: code.unwrap_or_else(|| "zoneNotDeleted".into()),
                        message: "the zone was not deleted".into(),
                    })
                }));
            }
        }
        *guard = None;
        self.core.tx(|conn| {
            for key in [ZONE, ENGINE_STATE, PAUSE, QUEUED, QUEUED_BY, REUPLOAD, MADE_HERE, ZONE_MADE, SEEN, UPLOAD_ALL, MOVING_TO, MOVING_CLOSE, MOVING_CONTAINER, MOVING_BLOCKED] {
                set_meta(conn, key, None)?;
            }
            leave_zone(conn)
        })?;
        *self.core.shared() = Shared::default();
        self.core.notify(Notice::Status);
        Ok(())
    }
}

/// The library leaves its zone: no record has system fields any more, the zone's own record is
/// not the library's, and only what the library cannot hold itself stays (copies that wait, and
/// what is kept of a newer build), to go into the next zone with the library.
fn leave_zone(conn: &Connection) -> Result<()> {
    conn.execute("DELETE FROM icloud_records WHERE name = ?1 OR held IS NULL", [LIBRARY_NAME])?;
    conn.execute("UPDATE icloud_records SET system = NULL, flags = flags & ~?1", [UNSENT | OVERSIZE | LOST])?;
    Ok(())
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::*;
    use crate::bridge::ZoneDeletion;

    const ZONE: &str = "library-0193a0c4-7b2e-7c3d-9e4f-000000000001";

    /// The driver's own tables are all these events touch.
    fn core(pause: Option<Pause>) -> (Core, Arc<Mutex<Connection>>) {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(koona_sync::SCHEMA_18).unwrap();
        set_meta(&conn, super::ZONE, Some(ZONE)).unwrap();
        let library = Arc::new(Mutex::new(conn));
        let config = Config { engine: EngineKind::Fake, manual: true, notify: None };
        let shared = Shared { zone: Some(ZONE.into()), zone_made: true, pause, ..Shared::default() };
        (Core { library: library.clone(), config, shared: Mutex::new(shared) }, library)
    }

    fn record(name: &str) -> Record {
        Record { zone: ZONE.into(), name: name.into(), kind: "Highlight".into(), version: MODEL, state: vec![1], system: None }
    }

    #[test]
    fn the_state_that_covers_pages_dropped_while_paused_is_not_kept() {
        let (core, library) = core(Some(Pause::ZoneDeleted));
        core.handle(Event::Fetched { modified: vec![record("a")], deleted: Vec::new() });
        core.handle(Event::State { state: "after the page".into() });
        let conn = library.lock().unwrap();
        assert_eq!(meta(&conn, ENGINE_STATE).unwrap(), None, "the page would never be fetched again");
        assert!(row(&conn, "a").unwrap().is_none());
        drop(conn);

        // Not paused: the page and the state that covers it are written together.
        let (core, library) = self::core(None);
        core.handle(Event::Fetched { modified: vec![record("a")], deleted: Vec::new() });
        core.handle(Event::State { state: "after the page".into() });
        let conn = library.lock().unwrap();
        assert_eq!(meta(&conn, ENGINE_STATE).unwrap().as_deref(), Some("after the page"));
        assert!(row(&conn, "a").unwrap().is_some());
    }

    #[test]
    fn nothing_is_taken_or_given_once_the_library_was_replaced() {
        let (core, library) = core(None);
        library.lock().unwrap().execute_batch("DELETE FROM icloud_records; DELETE FROM icloud_meta;").unwrap();
        core.handle(Event::Fetched { modified: vec![record("a")], deleted: Vec::new() });
        core.handle(Event::State { state: "after the restore".into() });
        assert_eq!(core.handle(Event::Record { zone: ZONE.into(), name: "a".into() }), Reply::Nothing);
        let conn = library.lock().unwrap();
        assert_eq!(meta(&conn, ENGINE_STATE).unwrap(), None);
        assert!(row(&conn, "a").unwrap().is_none());
    }

    #[test]
    fn a_zone_record_kept_whole_is_read_again_with_the_other_kept_records() {
        let (_core, library) = core(None);
        let conn = library.lock().unwrap();
        // As a build that could not read it left it; this build can.
        let closed = LibraryState { closed: Some(Successor { zone: "library-0193a0c4-7b2e-7c3d-9e4f-000000000002".into(), container: None, more: BTreeMap::new() }), ..LibraryState::default() };
        put(&conn, &Row { name: LIBRARY_NAME.into(), kind: LIBRARY_KIND.into(), version: MODEL, system: Some(vec![7]), held: Some(closed.encode()), flags: KEPT }).unwrap();
        settle(&conn, true).unwrap();
        let row = row(&conn, LIBRARY_NAME).unwrap().unwrap();
        assert_eq!((row.flags & KEPT, row.system), (0, Some(vec![7])), "read, on the tag the zone gave");
        assert_eq!(LibraryState::decode(&row.held.unwrap()).unwrap(), closed);
    }

    #[test]
    fn a_record_the_zone_reports_deleted_goes_up_again_only_when_the_fetch_ends_open() {
        use crate::bridge::RecordId;
        let deleted = |name: &str| Event::Fetched { modified: Vec::new(), deleted: vec![RecordId { zone: ZONE.into(), name: name.into() }] };
        let held = |name: &str| Row { name: name.into(), kind: "Bookmark".into(), version: MODEL, system: Some(vec![7]), ..Row::default() };

        let (core, library) = core(None);
        put(&library.lock().unwrap(), &held("a")).unwrap();
        core.handle(deleted("a"));
        core.handle(Event::State { state: "after the deletion".into() });
        let conn = library.lock().unwrap();
        let row_a = row(&conn, "a").unwrap().unwrap();
        assert_eq!((row_a.flags, row_a.system.clone()), (LOST, Some(vec![7])), "noted, and nothing more yet");
        restore_lost(&conn).unwrap();
        let row_a = row(&conn, "a").unwrap().unwrap();
        assert_eq!((row_a.flags, row_a.system), (UNSENT, None), "the fetch ended open: it goes up again");
        drop(conn);

        // The zone asks for a newer build, in the same page or a later one: the deletion is that
        // build's to read, and stays noted.
        let (core, library) = self::core(None);
        put(&library.lock().unwrap(), &held("a")).unwrap();
        core.handle(deleted("a"));
        core.handle(Event::State { state: "a page".into() });
        let asks = crate::codec::deflate(format!("{{\"v\":1,\"m\":{}}}", MODEL + 1).as_bytes());
        let zone_record = Record { zone: ZONE.into(), name: LIBRARY_NAME.into(), kind: LIBRARY_KIND.into(), version: MODEL + 1, state: asks, system: None };
        core.handle(Event::Fetched { modified: vec![zone_record], deleted: Vec::new() });
        core.handle(Event::State { state: "the next page".into() });
        assert_eq!(core.shared().pause, Some(Pause::UpdateNeeded));
        let conn = library.lock().unwrap();
        let row_a = row(&conn, "a").unwrap().unwrap();
        assert_eq!((row_a.flags, row_a.system), (LOST, Some(vec![7])));
        // A copy that waits in the inbox and was reported deleted: it is flagged to go up
        // before the inbox is applied again, which keeps that flag and no other of the two.
        put(&conn, &held("c")).unwrap();
        conn.execute("UPDATE icloud_records SET flags = ?1, held = x'00' WHERE name = 'c'", [INBOX | LOST]).unwrap();
        conn.execute("UPDATE icloud_records SET flags = flags & ~?1 WHERE name = 'a'", [LOST]).unwrap();
        restore_lost(&conn).unwrap();
        settle(&conn, false).unwrap();
        let row_c = row(&conn, "c").unwrap().unwrap();
        assert_eq!((row_c.flags & UNSENT, row_c.flags & LOST, row_c.system), (UNSENT, 0, None));
        // A record the zone gives again is no longer lost; one the library leaves the zone with
        // is not either.
        put(&conn, &held("b")).unwrap();
        conn.execute("UPDATE icloud_records SET flags = ?1, held = x'00' WHERE name = 'b'", [LOST]).unwrap();
        leave_zone(&conn).unwrap();
        assert_eq!(row(&conn, "b").unwrap().unwrap().flags, 0);
    }

    #[test]
    fn a_save_the_transport_made_by_itself_into_a_missing_zone_is_told() {
        let (mut core, _library) = core(None);
        let notices = Arc::new(Mutex::new(0));
        let count = notices.clone();
        core.config.notify = Some(Arc::new(move |notice| {
            if matches!(notice, Notice::Status) {
                *count.lock().unwrap() += 1;
            }
        }));
        let failure = Failure { zone: ZONE.into(), name: "a".into(), code: FailureCode::ZoneNotFound, server: None };
        core.handle(Event::Sent { saved: Vec::new(), failed: vec![failure], waiting: Vec::new() });
        assert!(core.shared().zone_missing);
        assert_eq!(*notices.lock().unwrap(), 1, "there is work for a sync");
    }

    #[test]
    fn an_encrypted_data_reset_is_kept_in_the_library_and_is_no_deleted_zone() {
        let (core, library) = core(None);
        let reset = ZoneDeletion { zone: ZONE.into(), reason: ZoneDeletionReason::EncryptedDataReset };
        core.handle(Event::Database { modified: Vec::new(), deleted: vec![reset] });
        assert!(flag(&library.lock().unwrap(), REUPLOAD).unwrap(), "known after a quit too");
        // The zone is not there until this device makes it again: that is no deletion to ask about.
        core.handle(Event::FetchFailed { zone: ZONE.into(), code: FailureCode::ZoneNotFound });
        assert_eq!(core.shared().pause, None);

        // Without a reset a zone that was there and is gone pauses.
        let (core, _library) = self::core(None);
        core.handle(Event::FetchFailed { zone: ZONE.into(), code: FailureCode::ZoneNotFound });
        assert_eq!(core.shared().pause, Some(Pause::ZoneDeleted));
    }
}
