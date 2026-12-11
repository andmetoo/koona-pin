//! Persistent one-time state for the Thank-You dialog and phone sheet.
//!
//! Stored separately from `koonapin.db` and `localStorage` inside the library folder so
//! upgrades, database restores, and corrupt preferences never reset the prompt and nag
//! the user again. Only a clean reinstall that removes user data resets it.

use crate::{
    error::CommandError,
    export::write_atomically,
    library_state::{Library, LibraryStatus},
};
use chrono::Utc;
use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::{ErrorKind, Read},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};
use tauri::State;

/// Minimum elapsed time since first use before showing the one-time thank-you prompt (7 days).
pub const MIN_ELAPSED_SECS: i64 = 7 * 24 * 60 * 60;
/// Minimum number of app opens before showing the prompt.
pub const MIN_OPENS: u32 = 3;
/// Cooldown between recorded opens in a single long-running process (tray / mobile resident).
/// Prevents StrictMode double-mounts or quick focus toggles from inflating `opens`, while still
/// counting multi-day sessions that stay alive in memory.
pub const OPEN_COOLDOWN_SECS: i64 = 4 * 60 * 60;

const STATE_FILE: &str = "thanks-prompt.json";
const MAX_STATE_BYTES: u64 = 64 * 1024;

#[derive(Debug, Default, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct ThanksState {
    pub shown: bool,
    pub first_seen_at: Option<i64>,
    pub opens: u32,
}

#[derive(Debug, Clone)]
pub struct ThanksStore {
    path: PathBuf,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum OpenOutcome {
    AlreadyShown,
    Recorded { eligible: bool },
    SaveFailed,
}

impl ThanksStore {
    pub fn new(data_dir: impl AsRef<Path>) -> Self {
        Self {
            path: data_dir.as_ref().join(STATE_FILE),
        }
    }

    pub fn file_path(&self) -> &Path {
        &self.path
    }

    /// Reads the persisted state. Any existing unreadable, non-file, oversized, or corrupted
    /// state fails closed (`shown: true`) without overwriting the file so broken disk state
    /// never causes repeated prompts.
    pub fn load(&self) -> ThanksState {
        let fail_closed = ThanksState {
            shown: true,
            ..ThanksState::default()
        };
        let metadata = match fs::metadata(&self.path) {
            Ok(meta) => meta,
            Err(err) if err.kind() == ErrorKind::NotFound => return ThanksState::default(),
            Err(_) => return fail_closed,
        };
        if !metadata.is_file() || metadata.len() > MAX_STATE_BYTES {
            return fail_closed;
        }
        let file = match fs::File::open(&self.path) {
            Ok(file) => file,
            Err(err) if err.kind() == ErrorKind::NotFound => return ThanksState::default(),
            Err(_) => return fail_closed,
        };
        let mut bytes = Vec::new();
        if file
            .take(MAX_STATE_BYTES + 1)
            .read_to_end(&mut bytes)
            .is_err()
            || bytes.len() as u64 > MAX_STATE_BYTES
        {
            return fail_closed;
        }
        serde_json::from_slice(&bytes).unwrap_or(fail_closed)
    }

    pub fn save(&self, state: &ThanksState) -> std::io::Result<()> {
        if let Some(parent) = self.path.parent() {
            fs::create_dir_all(parent)?;
        }
        let payload = serde_json::to_vec_pretty(state)
            .map_err(|err| std::io::Error::new(ErrorKind::InvalidData, err))?;
        write_atomically(&self.path, &payload)
    }

    /// Records an app open at `now_secs` (UTC epoch seconds) and returns whether the prompt is
    /// now eligible to be shown (at least `MIN_ELAPSED_SECS` since `first_seen_at` and at least
    /// `MIN_OPENS` opens, and not already `shown`). Fails closed (`false`) if saving fails.
    pub fn record_open_at(&self, now_secs: i64) -> bool {
        matches!(
            self.record_open_outcome(now_secs),
            OpenOutcome::Recorded { eligible: true }
        )
    }

    fn record_open_outcome(&self, now_secs: i64) -> OpenOutcome {
        let mut state = self.load();
        if state.shown {
            return OpenOutcome::AlreadyShown;
        }
        let first_seen = *state.first_seen_at.get_or_insert(now_secs);
        state.opens = state.opens.saturating_add(1);
        if self.save(&state).is_err() {
            return OpenOutcome::SaveFailed;
        }
        let eligible =
            state.opens >= MIN_OPENS && now_secs.saturating_sub(first_seen) >= MIN_ELAPSED_SECS;
        OpenOutcome::Recorded { eligible }
    }

    /// Marks the prompt as permanently shown and persists the marker atomically.
    /// Returns `true` strictly once ever, and fails closed (`false`) if persistence fails.
    pub fn claim_show(&self) -> bool {
        let mut state = self.load();
        if state.shown {
            return false;
        }
        state.shown = true;
        self.save(&state).is_ok()
    }
}

/// Process-wide serialized runtime around [`ThanksStore`].
///
/// Enforces [`OPEN_COOLDOWN_SECS`] between recorded opens so React StrictMode re-mounts or
/// quick window switches never double-count, while multi-day tray/mobile resident sessions
/// still progress naturally. Once claimed (`shown: true`), all future calls return `false`.
pub struct ThanksRuntime {
    inner: Mutex<RuntimeInner>,
}

struct RuntimeInner {
    store: ThanksStore,
    last_recorded_at: Option<i64>,
    eligible: bool,
    shown: bool,
}

impl ThanksRuntime {
    pub fn new(data_dir: impl AsRef<Path>) -> Self {
        Self {
            inner: Mutex::new(RuntimeInner {
                store: ThanksStore::new(data_dir),
                last_recorded_at: None,
                eligible: false,
                shown: false,
            }),
        }
    }

    pub fn record_open_at(&self, now_secs: i64) -> bool {
        let mut inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        if inner.shown {
            return false;
        }
        let due = inner
            .last_recorded_at
            .is_none_or(|prev| now_secs.saturating_sub(prev) >= OPEN_COOLDOWN_SECS);
        if due {
            match inner.store.record_open_outcome(now_secs) {
                OpenOutcome::AlreadyShown => {
                    inner.shown = true;
                    inner.eligible = false;
                }
                OpenOutcome::Recorded { eligible } => {
                    inner.last_recorded_at = Some(now_secs);
                    inner.eligible = eligible;
                }
                OpenOutcome::SaveFailed => {
                    inner.eligible = false;
                }
            }
        }
        inner.eligible
    }

    pub fn claim_show(&self) -> bool {
        let mut inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        if inner.shown || !inner.eligible {
            return false;
        }
        let claimed = inner.store.claim_show();
        inner.eligible = false;
        if claimed {
            inner.shown = true;
        }
        claimed
    }
}

fn library_calm(library: &Library) -> bool {
    matches!(
        library.status(),
        LibraryStatus::Ready {
            damaged: false,
            moved_aside: None,
        }
    )
}

fn window_visible(window: &tauri::WebviewWindow) -> bool {
    #[cfg(desktop)]
    {
        window.is_visible().unwrap_or(false)
    }
    #[cfg(not(desktop))]
    {
        let _ = window;
        true
    }
}

/// Records an app open once the library is open, healthy, and the window is visible; answers
/// whether the one-time thank-you prompt is eligible to be shown during this session.
#[tauri::command]
pub async fn record_thanks_open(
    window: tauri::WebviewWindow,
    library: State<'_, Arc<Library>>,
    runtime: State<'_, Arc<ThanksRuntime>>,
) -> Result<bool, CommandError> {
    if !library_calm(&library) || !window_visible(&window) {
        return Ok(false);
    }
    let runtime = runtime.inner().clone();
    let now = Utc::now().timestamp();
    tauri::async_runtime::spawn_blocking(move || runtime.record_open_at(now))
        .await
        .map_err(CommandError::internal)
}

/// Atomically persists `shown: true` before the interface displays the one-time thank-you
/// prompt. Returns `true` only when the marker was safely written and never shown before.
#[tauri::command]
pub async fn claim_thanks_prompt(
    window: tauri::WebviewWindow,
    library: State<'_, Arc<Library>>,
    runtime: State<'_, Arc<ThanksRuntime>>,
) -> Result<bool, CommandError> {
    if !library_calm(&library) || !window_visible(&window) {
        return Ok(false);
    }
    let runtime = runtime.inner().clone();
    tauri::async_runtime::spawn_blocking(move || runtime.claim_show())
        .await
        .map_err(CommandError::internal)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};

    static COUNTER: AtomicU64 = AtomicU64::new(0);

    fn temp_dir(label: &str) -> PathBuf {
        let id = COUNTER.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!(
            "koonapin-thanks-{label}-{}-{id}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        dir
    }

    #[test]
    fn requires_both_seven_days_and_minimum_opens_then_claims_strictly_once() {
        let dir = temp_dir("threshold");
        let t0 = 1_760_000_000i64;
        let store = ThanksStore::new(&dir);

        // 5 opens within 6 days must not become eligible.
        assert!(!store.record_open_at(t0));
        assert!(!store.record_open_at(t0 + 86_400));
        assert!(!store.record_open_at(t0 + 2 * 86_400));
        assert!(!store.record_open_at(t0 + 6 * 86_400));
        assert!(!store.record_open_at(t0 + MIN_ELAPSED_SECS - 1));

        // At 7 days elapsed (and >= 3 opens), it becomes eligible.
        assert!(store.record_open_at(t0 + MIN_ELAPSED_SECS));

        // Claiming succeeds strictly once and persists shown: true across store recreation.
        assert!(store.claim_show());
        assert!(!store.claim_show());

        let reopened = ThanksStore::new(&dir);
        assert!(reopened.load().shown);
        assert!(!reopened.record_open_at(t0 + 30 * 86_400));
        assert!(!reopened.claim_show());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn requires_minimum_opens_even_after_a_month() {
        let dir = temp_dir("min_opens");
        let t0 = 1_760_000_000i64;
        let store = ThanksStore::new(&dir);

        assert!(!store.record_open_at(t0));
        assert!(!store.record_open_at(t0 + 30 * 86_400));
        // Third open after >= 7 days satisfies both thresholds.
        assert!(store.record_open_at(t0 + 31 * 86_400));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn backward_clock_jump_does_not_trigger_early() {
        let dir = temp_dir("clock_back");
        let t0 = 1_760_000_000i64;
        let store = ThanksStore::new(&dir);

        assert!(!store.record_open_at(t0));
        assert!(!store.record_open_at(t0 - 10 * 86_400));
        assert!(!store.record_open_at(t0 - 1));
        assert!(store.record_open_at(t0 + MIN_ELAPSED_SECS));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn runtime_throttles_within_cooldown_but_progresses_across_resident_days_and_claims_once() {
        let dir = temp_dir("runtime");
        let t0 = 1_760_000_000i64;

        let runtime = ThanksRuntime::new(&dir);
        assert!(!runtime.record_open_at(t0));
        // StrictMode / quick focus toggles within cooldown do not inflate opens.
        assert!(!runtime.record_open_at(t0 + 10));
        assert!(!runtime.record_open_at(t0 + OPEN_COOLDOWN_SECS - 1));
        assert_eq!(ThanksStore::new(&dir).load().opens, 1);

        // Resident process woken days later counts as a new open.
        assert!(!runtime.record_open_at(t0 + 3 * 86_400));
        assert_eq!(ThanksStore::new(&dir).load().opens, 2);

        // Day 7 in the same resident process becomes eligible and claims strictly once.
        assert!(runtime.record_open_at(t0 + MIN_ELAPSED_SECS));
        assert!(runtime.record_open_at(t0 + MIN_ELAPSED_SECS + 5));
        assert_eq!(ThanksStore::new(&dir).load().opens, 3);
        assert!(runtime.claim_show());
        assert!(!runtime.claim_show());
        // Even weeks later in the same or fresh runtime, never triggers again.
        assert!(!runtime.record_open_at(t0 + 30 * 86_400));
        assert!(!ThanksRuntime::new(&dir).record_open_at(t0 + 60 * 86_400));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn corrupt_existing_state_fails_closed_without_overwriting() {
        let dir = temp_dir("corrupt");
        fs::create_dir_all(&dir).unwrap();
        let store = ThanksStore::new(&dir);
        let raw = b"{not valid json";
        fs::write(store.file_path(), raw).unwrap();

        let t0 = 1_760_000_000i64;
        assert!(!store.record_open_at(t0));
        assert!(!store.record_open_at(t0 + 10 * 86_400));
        assert!(!store.claim_show());
        assert_eq!(fs::read(store.file_path()).unwrap(), raw);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn directory_at_state_path_fails_closed() {
        let dir = temp_dir("directory");
        let store = ThanksStore::new(&dir);
        fs::create_dir_all(store.file_path()).unwrap();

        assert!(store.load().shown);
        assert!(!store.record_open_at(1_760_000_000));
        assert!(!store.claim_show());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn oversized_state_file_fails_closed_without_overwriting() {
        let dir = temp_dir("oversized");
        fs::create_dir_all(&dir).unwrap();
        let store = ThanksStore::new(&dir);
        let oversized = vec![b' '; (MAX_STATE_BYTES as usize) + 16];
        fs::write(store.file_path(), &oversized).unwrap();

        assert!(store.load().shown);
        assert!(!store.record_open_at(1_760_000_000));
        assert!(!store.claim_show());
        assert_eq!(fs::read(store.file_path()).unwrap().len(), oversized.len());

        let _ = fs::remove_dir_all(&dir);
    }
}
