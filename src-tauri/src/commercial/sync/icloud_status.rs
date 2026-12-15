//! Koona Pin Commercial License (LICENSE-COMMERCIAL.md, see NOTICE.md in `commercial`).
//!
//! What the interface is told of iCloud sync (`icloud.rs`). The types are in every build, never
//! behind a `cfg`, so `src/bindings` are the same whichever target wrote them; only an App Store
//! build has the commands that answer with them (`capabilities.icloud_sync`).
//!
//! Machine codes only: the interface has the words. A command that is refused says so in its
//! answer ([`IcloudRefusal`]) with the status as it stands, not as a `CommandError`: the errors'
//! details each need a sentence in every language, and these get theirs with the interface.

use chrono::{DateTime, Utc};
use serde::Serialize;
use ts_rs::TS;

/// The event that carries an [`IcloudStatus`] whenever it changes.
pub const EVENT: &str = "icloud-status";

/// Where iCloud sync of this library stands.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum IcloudPhase {
    /// Not turned on for this library.
    Off,
    /// On and at rest.
    Idle,
    /// On, an exchange with iCloud is under way.
    Syncing,
    /// On and waiting: `pause` says for what.
    Paused,
}

/// Why iCloud sync waits. Nothing is deleted by any of them, on the device or in iCloud.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum IcloudPause {
    /// The iCloud account signed out; sync goes on by itself when the same account is back.
    SignedOut,
    /// Another iCloud account is signed in: turn sync on again (this library into that account)
    /// or off.
    AccountSwitched,
    /// The iCloud copy was deleted from another device: turn sync on again or off.
    ZoneDeleted,
    /// The person deleted the app's iCloud data in the system's settings: turn on again or off.
    ZonePurged,
    /// The library moved to a place only a newer build reaches.
    UpdateNeeded,
    /// Supporter is gone from this device (no plan and no App Store purchase): sync goes on by
    /// itself when it is back.
    NotSupporter,
    /// Sync through the relay is on for this library as well: one of the two has to be turned off.
    RelaySyncOn,
}

/// Something to tell the person while iCloud sync is on, beside the pause.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum IcloudNotice {
    /// Records too large to send as they are (`too_large`): a note over the cap.
    TooLarge,
    /// Records kept as they came because only a newer build reads them (`kept`): update to see them.
    NewerRecords,
    /// Only a newer build may sync the library: it moved to a place only that build reaches,
    /// or its zone asks for a newer build (the `update_needed` pause).
    UpdateNeeded,
    /// The library cannot move to its new place yet: its zone's own record does not read
    /// (`move_needs_update`). An update may be what reads it.
    MoveBlocked,
    /// The iCloud storage of the account is full: changes wait on the device.
    QuotaFull,
    /// The iCloud account signed out, changed, or cannot be used (restricted, not determined).
    Account,
    /// The iCloud copy is gone (deleted from another device, or in the system's settings).
    CopyGone,
    /// The last exchange failed otherwise (`last_error` has iCloud's code): it is tried again.
    Failed,
}

/// iCloud sync of the open library, as the interface shows it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[ts(export)]
pub struct IcloudStatus {
    pub phase: IcloudPhase,
    /// Turned on for this library: it has a place in the iCloud account. A pause keeps it on.
    pub enabled: bool,
    /// This device may use iCloud sync now: Supporter by the plan or by the App Store purchase,
    /// checked on the device.
    pub allowed: bool,
    /// Sync through the relay is on for this library: iCloud sync cannot be turned on beside it.
    pub relay_on: bool,
    /// The library's zone in the account; none while off.
    pub zone: Option<String>,
    pub pause: Option<IcloudPause>,
    /// When an exchange with iCloud last finished without a failure.
    #[ts(type = "string | null")]
    pub last_sync_at: Option<DateTime<Utc>>,
    /// Records still to send.
    pub unsent: u32,
    /// Of those, saves iCloud retries by itself (rate limit, network): waiting, not failed.
    pub waiting: u32,
    /// Fetched records that wait for a record they refer to.
    pub inbox: u32,
    /// Records only a newer build may read, kept as they came.
    pub kept: u32,
    pub quota_full: bool,
    /// The records too large to send, by uid.
    pub too_large: Vec<String>,
    /// The library is moving to this zone.
    pub moving_to: Option<String>,
    /// That move waits for an app update.
    pub move_needs_update: bool,
    /// iCloud's code of the last failure (`networkUnavailable`, `notAuthenticated`…), or one of the
    /// app's own: `library`, `database`, `engine`. None after a clean exchange.
    pub last_error: Option<String>,
    pub notices: Vec<IcloudNotice>,
}

/// A library in the iCloud account that this one can be joined with.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[ts(export)]
pub struct IcloudLibrary {
    /// What `enable_icloud_sync` takes to join it.
    pub zone: String,
    /// When the first device made it, read from its id.
    #[ts(type = "string | null")]
    pub created_at: Option<DateTime<Utc>>,
    /// The one this library syncs with now.
    pub current: bool,
}

/// Why a command did nothing.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum IcloudRefusal {
    /// No Supporter on this device: no plan and no App Store purchase.
    NotSupporter,
    /// One sync mode a library: sync through the relay is on for it.
    RelaySyncOn,
    /// iCloud sync is on already.
    AlreadyOn,
    /// iCloud sync is off.
    Off,
    /// iCloud sync waits for the person (`status.pause`): the command does not apply meanwhile.
    Paused,
    /// The iCloud account has no library of that name to join.
    NoSuchLibrary,
    /// The library is still opening.
    LibraryOpening,
    /// iCloud or the library failed; `code` says how.
    Failed,
}

/// A refusal with its code.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Refused {
    pub why: IcloudRefusal,
    /// For [`IcloudRefusal::Failed`]: iCloud's code (`notAuthenticated`, `networkUnavailable`,
    /// `quotaExceeded`…), or the app's own (`database`, `engine`, `library`).
    pub code: Option<String>,
}

impl Refused {
    pub fn because(why: IcloudRefusal) -> Refused {
        Refused { why, code: None }
    }

    pub fn failed(code: impl Into<String>) -> Refused {
        Refused { why: IcloudRefusal::Failed, code: Some(code.into()) }
    }
}

/// What `enable_icloud_sync`, `disable_icloud_sync` and `icloud_sync_now` answer: where sync
/// stands now, and why the command did nothing if it did not.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[ts(export)]
pub struct IcloudAnswer {
    pub status: IcloudStatus,
    pub refused: Option<IcloudRefusal>,
    /// With `refused` = `failed`: the code of the failure.
    pub code: Option<String>,
}

/// What `get_icloud_libraries` answers.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[ts(export)]
pub struct IcloudLibraries {
    /// The oldest first; empty when refused.
    pub libraries: Vec<IcloudLibrary>,
    pub refused: Option<IcloudRefusal>,
    pub code: Option<String>,
}

impl IcloudStatus {
    /// iCloud sync off, as every build without it and every library that never turned it on says.
    pub fn off(allowed: bool, relay_on: bool) -> IcloudStatus {
        IcloudStatus {
            phase: IcloudPhase::Off,
            enabled: false,
            allowed,
            relay_on,
            zone: None,
            pause: None,
            last_sync_at: None,
            unsent: 0,
            waiting: 0,
            inbox: 0,
            kept: 0,
            quota_full: false,
            too_large: Vec::new(),
            moving_to: None,
            move_needs_update: false,
            last_error: None,
            notices: Vec::new(),
        }
    }

    /// The notices that follow from the rest of the status, in the order they matter.
    pub fn with_notices(mut self) -> IcloudStatus {
        let mut notices = Vec::new();
        match self.pause {
            Some(IcloudPause::SignedOut | IcloudPause::AccountSwitched) => notices.push(IcloudNotice::Account),
            Some(IcloudPause::ZoneDeleted | IcloudPause::ZonePurged) => notices.push(IcloudNotice::CopyGone),
            Some(IcloudPause::UpdateNeeded) => notices.push(IcloudNotice::UpdateNeeded),
            Some(IcloudPause::NotSupporter | IcloudPause::RelaySyncOn) | None => {}
        }
        if self.enabled {
            let account = matches!(self.last_error.as_deref(), Some("notAuthenticated" | "accountTemporarilyUnavailable" | "managedAccountRestricted"));
            if account && !notices.contains(&IcloudNotice::Account) {
                notices.push(IcloudNotice::Account);
            }
            if self.quota_full {
                notices.push(IcloudNotice::QuotaFull);
            }
            if self.move_needs_update {
                notices.push(IcloudNotice::MoveBlocked);
            }
            if self.kept > 0 {
                notices.push(IcloudNotice::NewerRecords);
            }
            if !self.too_large.is_empty() {
                notices.push(IcloudNotice::TooLarge);
            }
            if self.last_error.is_some() && !account && !self.quota_full && self.pause.is_none() {
                notices.push(IcloudNotice::Failed);
            }
        }
        self.notices = notices;
        self
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn on() -> IcloudStatus {
        IcloudStatus { phase: IcloudPhase::Idle, enabled: true, zone: Some("library-1".into()), ..IcloudStatus::off(true, false) }
    }

    #[test]
    fn a_clean_status_has_no_notice() {
        assert!(on().with_notices().notices.is_empty());
        assert!(IcloudStatus::off(false, true).with_notices().notices.is_empty());
    }

    #[test]
    fn every_trouble_has_its_notice() {
        let notices = |status: IcloudStatus| status.with_notices().notices;
        assert_eq!(notices(IcloudStatus { pause: Some(IcloudPause::SignedOut), ..on() }), [IcloudNotice::Account]);
        assert_eq!(notices(IcloudStatus { pause: Some(IcloudPause::AccountSwitched), ..on() }), [IcloudNotice::Account]);
        assert_eq!(notices(IcloudStatus { pause: Some(IcloudPause::ZoneDeleted), ..on() }), [IcloudNotice::CopyGone]);
        assert_eq!(notices(IcloudStatus { pause: Some(IcloudPause::ZonePurged), ..on() }), [IcloudNotice::CopyGone]);
        assert_eq!(notices(IcloudStatus { pause: Some(IcloudPause::UpdateNeeded), ..on() }), [IcloudNotice::UpdateNeeded]);
        assert!(notices(IcloudStatus { pause: Some(IcloudPause::NotSupporter), ..on() }).is_empty());
        assert_eq!(notices(IcloudStatus { quota_full: true, last_error: Some("quotaExceeded".into()), ..on() }), [IcloudNotice::QuotaFull]);
        assert_eq!(notices(IcloudStatus { move_needs_update: true, moving_to: Some("library-2".into()), ..on() }), [IcloudNotice::MoveBlocked]);
        assert_eq!(notices(IcloudStatus { kept: 2, ..on() }), [IcloudNotice::NewerRecords]);
        assert_eq!(notices(IcloudStatus { too_large: vec!["a".into()], ..on() }), [IcloudNotice::TooLarge]);
        assert_eq!(notices(IcloudStatus { last_error: Some("notAuthenticated".into()), ..on() }), [IcloudNotice::Account]);
        assert_eq!(notices(IcloudStatus { last_error: Some("networkUnavailable".into()), ..on() }), [IcloudNotice::Failed]);
    }

    #[test]
    fn the_codes_are_named_as_the_interface_reads_them() {
        assert_eq!(serde_json::to_string(&IcloudPause::AccountSwitched).unwrap(), r#""account_switched""#);
        assert_eq!(serde_json::to_string(&IcloudPause::RelaySyncOn).unwrap(), r#""relay_sync_on""#);
        assert_eq!(serde_json::to_string(&IcloudNotice::NewerRecords).unwrap(), r#""newer_records""#);
        assert_eq!(serde_json::to_string(&IcloudPhase::Syncing).unwrap(), r#""syncing""#);
        assert_eq!(serde_json::to_string(&IcloudRefusal::RelaySyncOn).unwrap(), r#""relay_sync_on""#);
        assert_eq!(serde_json::to_string(&IcloudRefusal::NoSuchLibrary).unwrap(), r#""no_such_library""#);
    }
}
