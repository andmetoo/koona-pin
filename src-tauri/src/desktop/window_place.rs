//! Main desktop window geometry persistence (`window.json`), keeping outer position,
//! inner size, maximized state, and the monitor layout snapshot alongside the library folder.
//!
//! Uses a separate file from SQLite/settings and writes atomically after the window settles
//! for `QUIET`, ignoring minimized/fullscreen/hidden states and restoring onto valid monitor
//! work areas when screens, scales, or taskbars change.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock, PoisonError};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::{
    AppHandle, LogicalPosition, LogicalSize, Manager, PhysicalPosition, PhysicalSize, Position,
    Size, WebviewWindow,
};

pub const FILE: &str = "window.json";
const LABEL: &str = "main";
const SHOTS_ENV: &str = "KOONAPIN_SHOTS_SOCKET";
/// Debounce interval before persisting window moves/resizes.
const QUIET: Duration = Duration::from_millis(400);
/// Grace window while OS rearranges displays after unplugging a monitor.
const SETTLE: Duration = Duration::from_secs(3);
/// Minimum visible strip (logical px along/down the top chrome) required for dragging.
const GRIP: (f64, f64) = (120.0, 16.0);
/// Integrated top chrome height in Koona Pin (logical px).
const TOP: f64 = 52.0;

#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Policy {
    Full,
    SizeOnly,
    Skip,
}

static POLICY: OnceLock<Policy> = OnceLock::new();

/// Computes and caches the display-server placement policy on the main thread so
/// background show paths never call GTK/GDK APIs off the UI thread.
pub fn init_policy(window: &WebviewWindow) {
    let computed = compute_policy(window);
    let _ = POLICY.set(computed);
}

fn compute_policy(window: &WebviewWindow) -> Policy {
    #[cfg(target_os = "linux")]
    {
        if super::window::linux::is_hyprland() {
            Policy::Skip
        } else if super::window::linux::is_wayland(window) {
            Policy::SizeOnly
        } else {
            Policy::Full
        }
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = window;
        Policy::Full
    }
}

fn current_policy() -> Policy {
    if let Some(&cached) = POLICY.get() {
        return cached;
    }
    #[cfg(target_os = "linux")]
    {
        if super::window::linux::is_hyprland() {
            Policy::Skip
        } else if std::env::var_os("WAYLAND_DISPLAY").is_some_and(|v| !v.is_empty()) {
            Policy::SizeOnly
        } else {
            Policy::Full
        }
    }
    #[cfg(not(target_os = "linux"))]
    {
        Policy::Full
    }
}

fn disabled() -> bool {
    std::env::var_os(SHOTS_ENV).is_some_and(|v| !v.is_empty())
}

fn folder(app: &AppHandle) -> Option<PathBuf> {
    let library = app.try_state::<Arc<crate::library_state::Library>>()?;
    let dir = library.paths.folder();
    (!dir.as_os_str().is_empty()).then_some(dir)
}

/// Converts raw pixels at `scale` into stored coordinates: points on macOS, physical px elsewhere.
fn unit(px: f64, scale: f64) -> f64 {
    if cfg!(target_os = "macos") {
        (px / scale).round()
    } else {
        px
    }
}

fn unit_scale(scale: f64) -> f64 {
    if cfg!(target_os = "macos") {
        1.0
    } else {
        scale
    }
}

fn position(x: i32, y: i32) -> Position {
    if cfg!(target_os = "macos") {
        LogicalPosition::new(x, y).into()
    } else {
        PhysicalPosition::new(x, y).into()
    }
}

fn size(width: u32, height: u32) -> Size {
    if cfg!(target_os = "macos") {
        LogicalSize::new(width, height).into()
    } else {
        PhysicalSize::new(width, height).into()
    }
}

/// Window outer position, inner size, scale factor, and maximized flag.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Placement {
    x: i32,
    y: i32,
    width: u32,
    height: u32,
    scale: f64,
    #[serde(default)]
    maximized: bool,
}

impl Placement {
    fn sane(&self) -> bool {
        let at = |v: i32| v.abs() <= 100_000;
        let len = |v: u32| (1..=100_000).contains(&v);
        at(self.x)
            && at(self.y)
            && len(self.width)
            && len(self.height)
            && (0.5..=8.0).contains(&self.scale)
    }
}

/// Monitor work area and scale factor, plus taskbar/Dock bars (`left, top, right, bottom`).
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
struct Screen {
    x: i32,
    y: i32,
    width: i32,
    height: i32,
    scale: f64,
    #[serde(default)]
    bars: [i32; 4],
}

impl Screen {
    fn full(&self) -> Screen {
        let [left, top, right, bottom] = self.bars;
        Screen {
            x: self.x - left,
            y: self.y - top,
            width: self.width + left + right,
            height: self.height + top + bottom,
            scale: self.scale,
            bars: [0; 4],
        }
    }

    fn sane(&self) -> bool {
        let len = |v: i32| (1..=100_000).contains(&v);
        self.x.abs() <= 100_000
            && self.y.abs() <= 100_000
            && len(self.width)
            && len(self.height)
            && (0.5..=8.0).contains(&self.scale)
            && self.bars.iter().all(|b| (0..=100_000).contains(b))
    }

    fn grip(&self, x: i32, y: i32, width: i32, top: i32) -> (i32, i32) {
        (
            (x + width).min(self.x + self.width) - x.max(self.x),
            (y + top).min(self.y + self.height) - y.max(self.y),
        )
    }

    fn holds(&self, p: &Placement) -> bool {
        let top = (TOP * self.scale) as i32;
        let (along, down) = self.grip(p.x, p.y, p.width as i32, top);
        f64::from(along) >= GRIP.0 * self.scale && f64::from(down) >= GRIP.1 * self.scale
    }

    fn area(&self, p: &Placement) -> i64 {
        let (along, down) = self.grip(p.x, p.y, p.width as i32, p.height as i32);
        i64::from(along.max(0)) * i64::from(down.max(0))
    }
}

/// Union area of `p` covered across `screens` (overlapping/mirrored screens counted once).
fn seen(p: &Placement, screens: &[Screen]) -> i64 {
    let cuts = |lo: i32, len: u32, edges: Vec<i32>| {
        let hi = lo + len as i32;
        let mut cuts: Vec<i32> = edges.into_iter().map(|e| e.clamp(lo, hi)).collect();
        cuts.extend([lo, hi]);
        cuts.sort_unstable();
        cuts.dedup();
        cuts
    };
    let across = screens.iter().flat_map(|s| [s.x, s.x + s.width]).collect();
    let down = screens.iter().flat_map(|s| [s.y, s.y + s.height]).collect();
    let (xs, ys) = (cuts(p.x, p.width, across), cuts(p.y, p.height, down));
    let mut on = 0;
    for x in xs.windows(2) {
        for y in ys.windows(2) {
            let within = |s: &Screen| {
                s.x <= x[0] && x[1] <= s.x + s.width && s.y <= y[0] && y[1] <= s.y + s.height
            };
            if screens.iter().any(within) {
                on += i64::from(x[1] - x[0]) * i64::from(y[1] - y[0]);
            }
        }
    }
    on
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
struct Saved {
    #[serde(flatten)]
    place: Placement,
    #[serde(default)]
    screens: Vec<Screen>,
}

impl Saved {
    fn same(&self, now: &[Screen]) -> bool {
        let on = |of: &[Screen]| -> Vec<Screen> {
            of.iter()
                .map(Screen::full)
                .filter(|s| s.area(&self.place) > 0)
                .collect()
        };
        let (was, is) = (on(&self.screens), on(now));
        !was.is_empty() && was.len() == is.len() && was.iter().all(|s| is.contains(s))
    }

    fn all(&self, frame: &Frame) -> Placement {
        let p = &self.place;
        let inset = |v: i32| (f64::from(v) / frame.scale * p.scale).round() as i32;
        Placement {
            x: p.x + inset(frame.inset.0),
            y: p.y + inset(frame.inset.1),
            width: p.width + frame.visible.0,
            height: p.height + frame.visible.1,
            ..*p
        }
    }

    fn covered(&self, screens: &[Screen], frame: &Frame) -> bool {
        let all = self.all(frame);
        let on = || screens.iter().filter(|s| s.area(&all) > 0);
        let within = |at: i32, len: u32, lo: fn(&Screen) -> i32, size: fn(&Screen) -> i32| {
            let start = on().map(lo).min();
            let end = on().map(|s| lo(s) + size(s)).max();
            start.is_some_and(|start| at >= start) && end.is_some_and(|end| at + len as i32 <= end)
        };
        within(all.x, all.width, |s| s.x, |s| s.width)
            && within(all.y, all.height, |s| s.y, |s| s.height)
            && seen(&all, screens) * 3 >= i64::from(all.width) * i64::from(all.height) * 2
    }
}

#[derive(Debug, Clone, Copy)]
struct Frame {
    visible: (u32, u32),
    inset: (i32, i32),
    scale: f64,
    least: (f64, f64),
}

fn home<'a>(p: &Placement, screens: &'a [Screen]) -> Option<&'a Screen> {
    screens
        .iter()
        .map(|s| {
            let top = (TOP * s.scale) as i32;
            (s, s.grip(p.x, p.y, p.width as i32, top))
        })
        .filter(|(s, (along, down))| {
            f64::from(*along) >= GRIP.0 * s.scale && f64::from(*down) >= GRIP.1 * s.scale
        })
        .max_by_key(|(_, (along, _))| *along)
        .map(|(s, _)| s)
}

#[derive(Debug, Clone, Copy, PartialEq)]
struct Fit {
    size: (u32, u32),
    at: Option<(i32, i32)>,
    logical: bool,
}

fn fit_for(saved: &Saved, screens: &[Screen], frame: &Frame, policy: Policy) -> Fit {
    if policy == Policy::SizeOnly {
        let p = &saved.place;
        let mut width = (f64::from(p.width) / p.scale).round().max(1.0) as u32;
        let mut height = (f64::from(p.height) / p.scale).round().max(1.0) as u32;
        if let Some(screen) = screens.first() {
            let max_w = ((f64::from(screen.width) / screen.scale).floor() as u32)
                .saturating_sub(frame.visible.0);
            let max_h = ((f64::from(screen.height) / screen.scale).floor() as u32)
                .saturating_sub(frame.visible.1);
            if max_w > 0 {
                width = width.min(max_w);
            }
            if max_h > 0 {
                height = height.min(max_h);
            }
        }
        width = width.max(frame.least.0.round() as u32);
        height = height.max(frame.least.1.round() as u32);
        return Fit {
            size: (width, height),
            at: None,
            logical: true,
        };
    }
    fit(saved, screens, frame)
}

fn fit(saved: &Saved, screens: &[Screen], frame: &Frame) -> Fit {
    let p = &saved.place;
    let there = home(p, screens);
    if there.is_some() && saved.same(screens) {
        if saved.covered(screens, frame) {
            return Fit {
                size: (p.width, p.height),
                at: Some((p.x, p.y)),
                logical: false,
            };
        }
        let (wide, scale) = bring(saved, screens, frame, there, true);
        if let Some((x, y)) = wide.at {
            let back = Saved {
                place: Placement {
                    x,
                    y,
                    width: wide.size.0,
                    height: wide.size.1,
                    scale,
                    ..*p
                },
                screens: Vec::new(),
            };
            if back.covered(screens, frame) {
                return wide;
            }
        }
    }
    bring(saved, screens, frame, there, false).0
}

fn bring(
    saved: &Saved,
    screens: &[Screen],
    frame: &Frame,
    there: Option<&Screen>,
    wide: bool,
) -> (Fit, f64) {
    let p = &saved.place;
    let (scale, of): (f64, Vec<Screen>) = match there {
        Some(home) => {
            let most = screens.iter().max_by_key(|s| s.area(p)).unwrap_or(home);
            let third = i64::from(p.width) * i64::from(p.height) / 3;
            let of = screens
                .iter()
                .filter(|s| *s == home || s.area(p) >= third || (wide && s.holds(p)))
                .copied()
                .collect();
            (most.scale, of)
        }
        None => (
            screens.first().map_or(p.scale, |s| s.scale),
            screens.first().copied().into_iter().collect(),
        ),
    };
    let room = |lo: fn(&Screen) -> i32, len: fn(&Screen) -> i32| {
        let start = of.iter().map(lo).min().unwrap_or(0);
        let end = of.iter().map(|s| lo(s) + len(s)).max().unwrap_or(0);
        (start, end - start)
    };
    let one = |at: i32, len: u32, room: (i32, i32), visible: u32, inset: i32, least: f64| {
        let want = (f64::from(len) / p.scale * scale).round() as u32;
        let most = match u32::try_from(room.1).unwrap_or(0).saturating_sub(visible) {
            0 => want,
            most => want.min(most),
        };
        let size = most.max((least * scale).round() as u32);
        let spare = (room.1 - (size + visible) as i32).max(0);
        let inset = (f64::from(inset) / frame.scale * scale).round() as i32;
        let seen = match there {
            Some(_) => (at + inset).clamp(room.0, room.0 + spare),
            None => room.0 + spare / 2,
        };
        (size, seen - inset)
    };
    let (width, x) = one(
        p.x,
        p.width,
        room(|s| s.x, |s| s.width),
        frame.visible.0,
        frame.inset.0,
        frame.least.0,
    );
    let (height, y) = one(
        p.y,
        p.height,
        room(|s| s.y, |s| s.height),
        frame.visible.1,
        frame.inset.1,
        frame.least.1,
    );
    let fit = Fit {
        size: (width, height),
        at: (!screens.is_empty()).then_some((x, y)),
        logical: false,
    };
    (fit, scale)
}

fn load(dir: &Path) -> Option<Saved> {
    let bytes = std::fs::read(dir.join(FILE)).ok()?;
    let mut saved = serde_json::from_slice::<Saved>(&bytes)
        .ok()
        .filter(|s| s.place.sane())?;
    saved.screens.retain(Screen::sane);
    Some(saved)
}

fn store(dir: &Path, saved: &Saved) -> std::io::Result<()> {
    std::fs::create_dir_all(dir)?;
    let json = serde_json::to_vec_pretty(saved).map_err(std::io::Error::other)?;
    crate::export::write_atomically(&dir.join(FILE), &json)
}

fn next(kept: Option<Placement>, now: Placement, screens: &[Screen]) -> Placement {
    let Some(kept) = kept.filter(|_| now.maximized) else {
        return now;
    };
    let here = home(&kept, screens) == home(&now, screens);
    if here {
        return Placement {
            maximized: true,
            ..kept
        };
    }
    let scaled = |v: u32, most: u32| {
        ((f64::from(v) / kept.scale * now.scale).round() as u32).clamp(1, most.max(1))
    };
    let (width, height) = (
        scaled(kept.width, now.width),
        scaled(kept.height, now.height),
    );
    Placement {
        x: now.x + ((now.width - width) / 2) as i32,
        y: now.y + ((now.height - height) / 2) as i32,
        width,
        height,
        ..now
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
enum Opened {
    Own,
    Elsewhere,
    At(Placement),
}

impl Opened {
    fn own(&mut self, now: Placement) -> bool {
        *self = match *self {
            Opened::Elsewhere => Opened::At(now),
            Opened::At(p) if p == now => return false,
            Opened::At(_) | Opened::Own => Opened::Own,
        };
        *self == Opened::Own
    }
}

struct Kept {
    seen: Option<Saved>,
    written: Option<Saved>,
    opened: Opened,
    screens: Vec<Screen>,
    settling: Option<Instant>,
}

impl Kept {
    fn take(&mut self, now: Placement, screens: Vec<Screen>, time: Instant) {
        if !screens.is_empty() && self.screens != screens {
            let changed = self.seen.as_ref().is_some_and(|seen| {
                let before = Saved {
                    place: seen.place,
                    screens: std::mem::take(&mut self.screens),
                };
                let known = !before.screens.is_empty();
                let gone = home(&seen.place, &screens).is_none() || !before.same(&screens);
                known && gone && !seen.same(&screens)
            });
            if changed {
                self.opened = Opened::Elsewhere;
                self.settling = Some(time + SETTLE);
            }
            self.screens = screens;
        }
        if matches!(self.opened, Opened::At(_))
            && self.settling.is_some_and(|until| time < until)
            && !self.back(now)
        {
            self.opened = Opened::Elsewhere;
        }
        if !self.opened.own(now) {
            return;
        }
        self.settling = None;
        let was = self.seen.take();
        let place = next(was.as_ref().map(|s| s.place), now, &self.screens);
        let screens = match was {
            Some(was)
                if place.maximized
                    && Placement {
                        maximized: was.place.maximized,
                        ..place
                    } == was.place =>
            {
                was.screens
            }
            _ => self.screens.clone(),
        };
        self.seen = Some(Saved { place, screens });
    }

    fn back(&self, now: Placement) -> bool {
        self.seen.as_ref().is_some_and(|s| s.place == now)
    }
}

static KEPT: Mutex<Kept> = Mutex::new(Kept {
    seen: None,
    written: None,
    opened: Opened::Own,
    screens: Vec::new(),
    settling: None,
});
static WRITING: Mutex<()> = Mutex::new(());
static MOVES: AtomicU64 = AtomicU64::new(0);
static FIRST_SHOWN: AtomicBool = AtomicBool::new(false);
static SHOWN: AtomicBool = AtomicBool::new(false);
static MAXIMIZE: AtomicBool = AtomicBool::new(false);
static WANTED: Mutex<Option<(Fit, bool)>> = Mutex::new(None);
#[cfg(windows)]
static NORMAL: Mutex<Option<windows_sys::Win32::Foundation::RECT>> = Mutex::new(None);

trait Win {
    const AT_ONCE: bool;
    fn set_position(&self, at: (i32, i32));
    fn set_size(&self, size: (u32, u32), logical: bool);
    fn inner_size(&self) -> Option<(u32, u32)>;
    fn placed(&self) -> Option<Placement>;
    fn note_normal(&self);
    fn keep_normal(&self);
    fn maximize(&self);
}

impl Win for WebviewWindow {
    const AT_ONCE: bool = cfg!(windows);

    fn set_position(&self, (x, y): (i32, i32)) {
        let _ = WebviewWindow::set_position(self, position(x, y));
    }

    fn set_size(&self, (width, height): (u32, u32), logical: bool) {
        let target = if logical {
            LogicalSize::new(width, height).into()
        } else {
            size(width, height)
        };
        let _ = WebviewWindow::set_size(self, target);
    }

    fn inner_size(&self) -> Option<(u32, u32)> {
        let size = WebviewWindow::inner_size(self).ok()?;
        Some((size.width, size.height))
    }

    fn placed(&self) -> Option<Placement> {
        placed(self)
    }

    fn note_normal(&self) {
        #[cfg(windows)]
        {
            *NORMAL.lock().unwrap_or_else(PoisonError::into_inner) =
                normal::placement(self).map(|p| p.rcNormalPosition);
        }
    }

    fn keep_normal(&self) {
        #[cfg(windows)]
        {
            let normal = NORMAL.lock().unwrap_or_else(PoisonError::into_inner).take();
            if let Some(normal) = normal {
                normal::keep(self, normal);
            }
        }
    }

    fn maximize(&self) {
        let _ = WebviewWindow::maximize(self);
    }
}

/// Restores saved position/size onto the main window against live monitors at first show.
fn restore(window: &WebviewWindow, policy: Policy) {
    let Some(dir) = folder(window.app_handle()) else {
        return;
    };
    let Some(kept) = load(&dir) else {
        return;
    };
    let maximized = kept.place.maximized;
    let screens = screens(window);
    let fit = fit_for(&kept, &screens, &frame(window), policy);
    MAXIMIZE.store(maximized, Ordering::Release);
    *WANTED.lock().unwrap_or_else(PoisonError::into_inner) = Some((fit, maximized));
    *KEPT.lock().unwrap_or_else(PoisonError::into_inner) = opened(kept, fit, screens, policy);
    place(window, fit);
}

fn opened(kept: Saved, fit: Fit, screens: Vec<Screen>, policy: Policy) -> Kept {
    let p = kept.place;
    let left = if policy == Policy::SizeOnly {
        let want = (
            (f64::from(p.width) / p.scale).round().max(1.0) as u32,
            (f64::from(p.height) / p.scale).round().max(1.0) as u32,
        );
        fit.size == want
    } else {
        (fit.at, fit.size) == (Some((p.x, p.y)), (p.width, p.height))
    };
    let on = screens.iter().any(|s| s.full().area(&p) > 0);
    let own = left || (policy != Policy::SizeOnly && on && kept.same(&screens));
    let seen = match fit.at {
        Some((x, y)) if own && !left => {
            let place = Placement {
                x,
                y,
                width: fit.size.0,
                height: fit.size.1,
                ..p
            };
            let scale = home(&place, &screens).map_or(p.scale, |s| s.scale);
            Saved {
                place: Placement { scale, ..place },
                screens: screens.clone(),
            }
        }
        _ => kept.clone(),
    };
    Kept {
        seen: Some(seen),
        written: Some(kept),
        opened: if own { Opened::Own } else { Opened::Elsewhere },
        screens,
        settling: None,
    }
}

fn place<W: Win>(window: &W, fit: Fit) {
    for _ in 0..2 {
        if let Some(at) = fit.at {
            window.set_position(at);
        }
        window.set_size(fit.size, fit.logical);
        if let Some(at) = fit.at {
            window.set_position(at);
        }
        if !W::AT_ONCE || window.inner_size() == Some(fit.size) {
            return;
        }
    }
}

fn screens(window: &WebviewWindow) -> Vec<Screen> {
    let primary = window.primary_monitor().ok().flatten();
    let mut screens: Vec<(bool, Screen)> = window
        .available_monitors()
        .unwrap_or_default()
        .iter()
        .map(|m| {
            let area = m.work_area();
            let first = primary
                .as_ref()
                .is_some_and(|p| p.position() == m.position());
            let scale = m.scale_factor();
            let at = |v: i32| unit(f64::from(v), scale) as i32;
            let len = |v: u32| unit(f64::from(v), scale) as i32;
            let (x, y) = (at(area.position.x), at(area.position.y));
            let (width, height) = (len(area.size.width), len(area.size.height));
            let (left, top) = (at(m.position().x), at(m.position().y));
            let (right, bottom) = (left + len(m.size().width), top + len(m.size().height));
            let screen = Screen {
                x,
                y,
                width,
                height,
                scale: unit_scale(scale),
                bars: [x - left, y - top, right - x - width, bottom - y - height]
                    .map(|bar| bar.max(0)),
            };
            (first, screen)
        })
        .collect();
    screens.sort_by_key(|(first, _)| !first);
    screens.into_iter().map(|(_, s)| s).collect()
}

fn frame(window: &WebviewWindow) -> Frame {
    let least = window
        .config()
        .app
        .windows
        .iter()
        .find(|w| w.label == LABEL)
        .map_or((0.0, 0.0), |w| {
            (w.min_width.unwrap_or(0.0), w.min_height.unwrap_or(0.0))
        });
    let none = Frame {
        visible: (0, 0),
        inset: (0, 0),
        scale: 1.0,
        least,
    };
    #[cfg(target_os = "macos")]
    {
        let (Ok(scale), Ok(outer), Ok(inner)) =
            (window.scale_factor(), window.outer_size(), window.inner_size())
        else {
            return none;
        };
        let add = |o: u32, i: u32| unit(f64::from(o.saturating_sub(i)), scale) as u32;
        Frame {
            visible: (add(outer.width, inner.width), add(outer.height, inner.height)),
            ..none
        }
    }
    #[cfg(windows)]
    {
        let (Ok(scale), Ok(outer), Ok(inner)) = (
            window.scale_factor(),
            window.outer_position(),
            window.inner_position(),
        ) else {
            return none;
        };
        Frame {
            inset: edges(inner.x - outer.x, inner.y - outer.y, scale),
            scale,
            ..none
        }
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    {
        let _ = window;
        none
    }
}

#[cfg(any(windows, test))]
fn edges(side: i32, top: i32, scale: f64) -> (i32, i32) {
    let most = (4.0 * scale).round() as i32;
    (side, if top > most { 0 } else { top })
}

/// Restores saved placement onto live monitors and applies maximize before first show.
pub fn first_show(window: &WebviewWindow) {
    init_policy(window);
    let policy = current_policy();
    if disabled() || policy == Policy::Skip {
        return;
    }
    if FIRST_SHOWN.swap(true, Ordering::AcqRel) {
        return;
    }
    restore(window, policy);
    if MAXIMIZE.swap(false, Ordering::AcqRel) {
        maximise(window);
    }
    SHOWN.store(true, Ordering::Release);
    changed(window.app_handle());
}

fn maximise<W: Win>(window: &W) {
    window.note_normal();
    window.maximize();
}

/// Re-checks scale-adjusted size and normal placement right after `window.show()`.
pub fn shown(window: &WebviewWindow) {
    if disabled() || current_policy() == Policy::Skip {
        return;
    }
    let _ = window;
    let wanted = WANTED.lock().unwrap_or_else(PoisonError::into_inner).take();
    if let Some((fit, maximized)) = wanted {
        check_shown(window, fit, maximized, &KEPT);
    }
}

fn check_shown<W: Win>(window: &W, fit: Fit, maximized: bool, kept: &Mutex<Kept>) {
    if maximized {
        window.keep_normal();
    } else if W::AT_ONCE && window.inner_size().is_some_and(|s| s != fit.size) {
        place(window, fit);
    }
    if W::AT_ONCE {
        if let Some(now) = window.placed() {
            let mut kept = kept.lock().unwrap_or_else(PoisonError::into_inner);
            if kept.opened == Opened::Elsewhere {
                kept.opened = Opened::At(now);
            }
        }
    }
}

#[cfg(windows)]
mod normal {
    use tauri::WebviewWindow;
    use windows_sys::Win32::Foundation::RECT;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GetWindowPlacement, SetWindowPlacement, WINDOWPLACEMENT,
    };

    pub fn placement(window: &WebviewWindow) -> Option<WINDOWPLACEMENT> {
        let hwnd = window.hwnd().ok()?.0;
        let mut placement = WINDOWPLACEMENT {
            length: size_of::<WINDOWPLACEMENT>() as u32,
            ..Default::default()
        };
        // SAFETY: `hwnd` belongs to the live window and `length` matches `WINDOWPLACEMENT`.
        (unsafe { GetWindowPlacement(hwnd as _, &mut placement) } != 0).then_some(placement)
    }

    pub fn keep(window: &WebviewWindow, normal: RECT) {
        let (Some(now), Ok(hwnd)) = (placement(window), window.hwnd()) else {
            return;
        };
        let edges = |r: RECT| (r.left, r.top, r.right, r.bottom);
        if edges(now.rcNormalPosition) == edges(normal) {
            return;
        }
        let put = WINDOWPLACEMENT {
            rcNormalPosition: normal,
            ..now
        };
        // SAFETY: `hwnd` belongs to the live window and `put` was read from `GetWindowPlacement`.
        unsafe { SetWindowPlacement(hwnd.0 as _, &put) };
    }
}

/// Schedules a debounced write after window movement or resizing stops.
pub fn changed(app: &AppHandle) {
    if !SHOWN.load(Ordering::Acquire) || disabled() || current_policy() == Policy::Skip {
        return;
    }
    let mine = MOVES.fetch_add(1, Ordering::AcqRel) + 1;
    static WAITING: AtomicBool = AtomicBool::new(false);
    if WAITING.swap(true, Ordering::AcqRel) {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        let mut seen = mine;
        loop {
            std::thread::sleep(QUIET);
            let now = MOVES.load(Ordering::Acquire);
            if now == seen {
                WAITING.store(false, Ordering::Release);
                let after = MOVES.load(Ordering::Acquire);
                if after != seen && !WAITING.swap(true, Ordering::AcqRel) {
                    seen = after;
                    continue;
                }
                break;
            }
            seen = now;
        }
        let (done, read) = std::sync::mpsc::channel();
        let main = app.clone();
        let asked = app.run_on_main_thread(move || {
            see(&main);
            let _ = done.send(());
        });
        if asked.is_ok() && read.recv_timeout(Duration::from_secs(2)).is_ok() {
            write(&app);
        }
    });
}

/// Flushes the current window bounds immediately on hide, close, or quit. Main thread only.
pub fn keep(app: &AppHandle) {
    if disabled() || current_policy() == Policy::Skip {
        return;
    }
    see(app);
    write(app);
}

fn see(app: &AppHandle) {
    if !SHOWN.load(Ordering::Acquire) || current_policy() == Policy::Skip {
        return;
    }
    let Some(window) = app.get_webview_window(LABEL) else {
        return;
    };
    let Some(now) = read(&window) else {
        return;
    };
    let screens = screens(&window);
    KEPT.lock()
        .unwrap_or_else(PoisonError::into_inner)
        .take(now, screens, Instant::now());
}

fn write(app: &AppHandle) {
    if !SHOWN.load(Ordering::Acquire) {
        return;
    }
    let Some(dir) = folder(app) else {
        return;
    };
    write_to(&dir, &KEPT);
}

fn write_to(dir: &Path, kept: &Mutex<Kept>) {
    let _one = WRITING.lock().unwrap_or_else(PoisonError::into_inner);
    let lock = || kept.lock().unwrap_or_else(PoisonError::into_inner);
    let seen = {
        let kept = lock();
        match &kept.seen {
            Some(seen) if kept.written.as_ref() != Some(seen) => seen.clone(),
            _ => return,
        }
    };
    match store(dir, &seen) {
        Ok(()) => lock().written = Some(seen),
        Err(e) => eprintln!("window place: {e}"),
    }
}

fn read(window: &WebviewWindow) -> Option<Placement> {
    if !window.is_visible().ok()? {
        return None;
    }
    placed(window)
}

fn placed(window: &WebviewWindow) -> Option<Placement> {
    if window.is_minimized().ok()? || window.is_fullscreen().ok()? {
        return None;
    }
    let at = window.outer_position().ok()?;
    let size = window.inner_size().ok()?;
    let scale = window.scale_factor().ok()?;
    let len = |v: u32| unit(f64::from(v), scale) as u32;
    Some(Placement {
        x: unit(f64::from(at.x), scale) as i32,
        y: unit(f64::from(at.y), scale) as i32,
        width: len(size.width),
        height: len(size.height),
        scale: unit_scale(scale),
        maximized: window.is_maximized().ok()?,
    })
    .filter(Placement::sane)
}

#[cfg(test)]
mod tests {
    use super::*;

    struct TempDir(PathBuf);

    impl TempDir {
        fn new(name: &str) -> Self {
            let path = std::env::temp_dir().join(format!(
                "koonapin-{name}-{}",
                uuid::Uuid::new_v4().simple()
            ));
            std::fs::create_dir_all(&path).unwrap();
            Self(path)
        }
    }

    impl std::ops::Deref for TempDir {
        type Target = Path;

        fn deref(&self) -> &Path {
            &self.0
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    const FULL_HD: Screen = Screen {
        x: 0,
        y: 0,
        width: 1920,
        height: 1040,
        scale: 1.0,
        bars: [0; 4],
    };
    const NONE: Frame = Frame {
        visible: (0, 0),
        inset: (0, 0),
        scale: 1.0,
        least: (0.0, 0.0),
    };
    const AT: Placement = Placement {
        x: 300,
        y: 120,
        width: 1400,
        height: 820,
        scale: 1.0,
        maximized: false,
    };

    fn same(p: Placement, screens: &[Screen]) -> Saved {
        Saved {
            place: p,
            screens: screens.to_vec(),
        }
    }

    fn put(p: &Placement, screens: &[Screen], frame: &Frame) -> Fit {
        fit(&same(*p, &[]), screens, frame)
    }

    const fn phys(size: (u32, u32), at: Option<(i32, i32)>) -> Fit {
        Fit {
            size,
            at,
            logical: false,
        }
    }

    #[test]
    fn comes_back_where_it_was() {
        let right = Screen { x: 1920, ..FULL_HD };
        let left = Screen {
            x: -1920,
            ..FULL_HD
        };
        let edges = Frame {
            inset: (8, 1),
            least: (800.0, 550.0),
            ..NONE
        };
        for p in [
            AT,
            Placement { x: -1000, ..AT },
            Placement { width: 3000, ..AT },
            Placement {
                x: 0,
                width: 2400,
                ..AT
            },
            Placement { x: -1800, ..AT },
            Placement {
                x: -8,
                y: 0,
                width: 960,
                height: 1039,
                ..AT
            },
        ] {
            let exact = phys((p.width, p.height), Some((p.x, p.y)));
            let screens = [FULL_HD, right, left];
            assert_eq!(fit(&same(p, &screens), &screens, &edges), exact, "{p:?}");
            assert_eq!(
                fit(&same(p, &screens), &[left, FULL_HD, right], &edges),
                exact,
                "{p:?}"
            );
        }
        let off = Placement { x: 1000, ..AT };
        let one = same(
            Placement {
                x: 100,
                y: 200,
                ..off
            },
            &[FULL_HD],
        );
        assert_eq!(fit(&one, &[FULL_HD, right], &NONE).at, Some((100, 200)));
    }

    #[test]
    fn left_partly_off_the_screen_it_opens_all_on_it() {
        let edges = Frame {
            inset: (12, 0),
            scale: 1.5,
            ..NONE
        };
        let screen = Screen {
            width: 3840,
            height: 2088,
            scale: 1.5,
            bars: [0, 0, 0, 72],
            ..FULL_HD
        };
        let size = (2465, 1864);
        let left = |x: i32, y: i32| Placement {
            x,
            y,
            width: size.0,
            height: size.1,
            scale: 1.5,
            maximized: false,
        };
        for (p, at) in [
            (left(-2115, 165), (-12, 165)),
            (left(3000, 165), (3840 - 2465 - 12, 165)),
            (left(444, 1500), (444, 2088 - 1864)),
            (left(-13, 165), (-12, 165)),
            (left(-12, 165), (-12, 165)),
        ] {
            let fit = fit(&same(p, &[screen]), &[screen], &edges);
            assert_eq!(fit, phys(size, Some(at)), "{p:?}");
        }
        let right = Screen { x: 3840, ..screen };
        let over = left(3000, 165);
        assert_eq!(
            fit(&same(over, &[screen, right]), &[screen, right], &edges).at,
            Some((3000, 165))
        );
        let half = left(-1232, 165);
        assert_eq!(
            fit(&same(half, &[screen, screen]), &[screen, screen], &edges).at,
            Some((-12, 165))
        );
    }

    #[test]
    fn across_unequal_screens_it_comes_back_where_it_was() {
        let tall = Screen {
            x: 1920,
            width: 2560,
            height: 1400,
            ..FULL_HD
        };
        let screens = [FULL_HD, tall];
        let exact = |p: Placement| phys((p.width, p.height), Some((p.x, p.y)));
        let across = Placement {
            x: 1500,
            y: 100,
            height: 1200,
            ..AT
        };
        assert_eq!(fit(&same(across, &screens), &screens, &NONE), exact(across));
        let bar = Screen {
            height: 1000,
            bars: [0, 0, 0, 40],
            ..FULL_HD
        };
        let screens = [bar, tall];
        assert_eq!(fit(&same(across, &screens), &screens, &NONE), exact(across));
        let low = Placement { y: 400, ..across };
        assert_eq!(
            fit(&same(low, &screens), &screens, &NONE),
            phys((1400, 1200), Some((1500, 200)))
        );
        let over = Screen { x: 960, ..FULL_HD };
        let part = Placement {
            x: 960,
            y: 0,
            width: 960,
            height: 1040,
            ..AT
        };
        assert_eq!(seen(&part, &[FULL_HD, over]), 960 * 1040);
        assert_eq!(seen(&part, &[]), 0);
        assert_eq!(seen(&Placement { x: 1440, ..part }, &[FULL_HD]), 480 * 1040);
        let screens = [FULL_HD, tall];
        let hidden = Placement {
            x: 600,
            y: 900,
            ..AT
        };
        assert_eq!(
            fit(&same(hidden, &screens), &screens, &NONE).at,
            Some((520, 220))
        );
    }

    #[test]
    fn a_top_edge_as_tall_as_a_title_bar_is_none() {
        assert_eq!(edges(8, 1, 1.0), (8, 1));
        assert_eq!(edges(12, 2, 1.5), (12, 2));
        assert_eq!(edges(0, 1, 1.0), (0, 1));
        assert_eq!(edges(8, 31, 1.0), (8, 0));
        assert_eq!(edges(12, 46, 1.5), (12, 0));
    }

    #[test]
    fn its_title_bar_counts_where_it_has_one() {
        let bar = Frame {
            visible: (0, 28),
            ..NONE
        };
        let fits = Placement { y: 192, ..AT };
        assert_eq!(
            fit(&same(fits, &[FULL_HD]), &[FULL_HD], &bar).at,
            Some((300, 192))
        );
        let under = Placement { y: 200, ..AT };
        assert_eq!(
            fit(&same(under, &[FULL_HD]), &[FULL_HD], &bar),
            phys((1400, 820), Some((300, 192)))
        );
        let wide = Frame {
            visible: (30, 0),
            ..NONE
        };
        let side = Placement { x: 500, ..AT };
        assert_eq!(
            fit(&same(side, &[FULL_HD]), &[FULL_HD], &wide).at,
            Some((490, 120))
        );
    }

    #[test]
    fn is_all_on_a_screen_that_changed() {
        let scaled = Screen {
            scale: 1.5,
            ..FULL_HD
        };
        assert_eq!(
            fit(&same(AT, &[FULL_HD]), &[scaled], &NONE),
            phys((1920, 1040), Some((0, 0)))
        );
        let small = Screen {
            width: 1600,
            height: 860,
            ..FULL_HD
        };
        let right = Placement { x: 1000, ..AT };
        assert_eq!(
            fit(&same(right, &[FULL_HD]), &[small], &NONE),
            phys((1400, 820), Some((200, 40)))
        );
        let edges = Frame {
            inset: (8, 1),
            ..NONE
        };
        let left = Placement { x: -500, ..AT };
        assert_eq!(
            fit(&same(left, &[FULL_HD]), &[small], &edges).at,
            Some((-8, 40 - 1))
        );
    }

    #[test]
    fn a_changed_taskbar_is_the_same_screen() {
        let thin = Screen {
            bars: [0, 0, 0, 40],
            ..FULL_HD
        };
        let thick = Screen {
            height: 960,
            bars: [0, 0, 0, 120],
            ..FULL_HD
        };
        let edges = Frame {
            inset: (8, 0),
            ..NONE
        };
        let half = Placement {
            x: -8,
            y: 0,
            width: 960,
            height: 1040,
            ..AT
        };
        assert_eq!(
            fit(&same(half, &[thin]), &[thick], &edges),
            phys((960, 960), Some((-8, 0)))
        );
        let small = Placement { y: 20, ..AT };
        assert_eq!(
            fit(&same(small, &[thin]), &[thick], &NONE).at,
            Some((300, 20))
        );
    }

    #[test]
    fn counts_the_screens_it_is_spread_over() {
        let kept = put(&AT, &[FULL_HD], &NONE);
        assert_eq!((kept.size, kept.at), ((1400, 820), Some((300, 120))));
        let p = Placement { x: -1000, ..AT };
        assert_eq!(put(&p, &[FULL_HD], &NONE).at, Some((0, 120)));
        let right = Screen { x: 1920, ..FULL_HD };
        let wide = Placement { width: 3000, ..AT };
        assert_eq!(put(&wide, &[FULL_HD, right], &NONE).size, (3000, 820));
        let left = Screen {
            x: -1920,
            ..FULL_HD
        };
        let p = Placement { x: -1800, ..AT };
        assert_eq!(put(&p, &[FULL_HD, left], &NONE).at, Some((-1800, 120)));
    }

    #[test]
    fn is_centred_when_its_screen_is_gone() {
        for p in [
            Placement { x: 2400, ..AT },
            Placement { x: -1350, ..AT },
            Placement { y: -60, ..AT },
            Placement { y: 1035, ..AT },
        ] {
            let frame = Frame {
                visible: (20, 10),
                ..NONE
            };
            let kept = put(&p, &[FULL_HD], &frame);
            assert_eq!(kept.at, Some((250, 105)), "{p:?}");
            let edges = Frame {
                inset: (8, 2),
                ..NONE
            };
            assert_eq!(put(&p, &[FULL_HD], &edges).at, Some((252, 108)), "{p:?}");
            let scaled = Screen {
                width: 3840,
                height: 2080,
                scale: 2.0,
                ..FULL_HD
            };
            let away = Placement { x: 9000, ..p };
            assert_eq!(put(&away, &[scaled], &edges).at, Some((504, 216)), "{p:?}");
        }
        let big = Placement {
            x: 9000,
            width: 2500,
            height: 1400,
            ..AT
        };
        let right = Screen {
            x: 1920,
            width: 3840,
            height: 2100,
            ..FULL_HD
        };
        assert_eq!(
            put(&big, &[FULL_HD, right], &NONE),
            phys((1920, 1040), Some((0, 0)))
        );
        let frame = Frame {
            visible: (22, 13),
            ..NONE
        };
        assert_eq!(put(&big, &[FULL_HD], &frame).size, (1898, 1027));
        let tiny = Screen {
            width: 683,
            height: 400,
            ..FULL_HD
        };
        let frame = Frame {
            least: (800.0, 550.0),
            ..NONE
        };
        assert_eq!(
            put(&big, &[tiny], &frame),
            phys((800, 550), Some((0, 0)))
        );
        assert_eq!(put(&AT, &[], &NONE), phys((1400, 820), None));
    }

    #[test]
    fn follows_the_screens_size_and_scale() {
        let big = Placement {
            x: 0,
            y: 0,
            width: 2500,
            height: 1300,
            ..AT
        };
        assert_eq!(put(&big, &[FULL_HD], &NONE).size, (1920, 1040));
        let scaled = Screen {
            width: 3840,
            height: 2100,
            scale: 1.5,
            ..FULL_HD
        };
        assert_eq!(put(&AT, &[scaled], &NONE).size, (2100, 1230));
        let below = Screen {
            y: 1040,
            width: 2880,
            height: 1560,
            scale: 1.5,
            ..FULL_HD
        };
        let across = Placement {
            y: 900,
            scale: 1.5,
            ..AT
        };
        assert_eq!(
            put(&across, &[FULL_HD, below], &NONE),
            phys((1400, 820), Some((300, 900)))
        );
        let beside = Screen {
            x: 1920,
            width: 2560,
            height: 1400,
            ..FULL_HD
        };
        assert_eq!(put(&big, &[FULL_HD, beside], &NONE).size, (1920, 1040));
        let half = Placement {
            x: -8,
            y: 0,
            width: 960,
            height: 1040,
            ..AT
        };
        let edges = Frame {
            inset: (8, 1),
            ..NONE
        };
        assert_eq!(
            put(&half, &[FULL_HD], &edges),
            phys((960, 1040), Some((-8, -1)))
        );
    }

    #[test]
    fn wayland_policy_ignores_origin_and_uses_logical_size() {
        let big = Placement {
            x: 0,
            y: 0,
            width: 2500,
            height: 1400,
            ..AT
        };
        let gnome = Screen {
            y: 32,
            height: 1048,
            bars: [0, 32, 0, 0],
            ..FULL_HD
        };
        let fit = fit_for(&same(big, &[gnome]), &[gnome], &NONE, Policy::SizeOnly);
        assert_eq!(fit, Fit { size: (1920, 1048), at: None, logical: true });
        assert_eq!(
            opened(same(big, &[gnome]), fit, vec![gnome], Policy::SizeOnly).opened,
            Opened::Elsewhere
        );
        // Saved on a 2x external display while primary is 1x with GNOME top bar: keeps logical 1200x800.
        let hidpi = Placement {
            x: 0,
            y: 0,
            width: 2400,
            height: 1600,
            scale: 2.0,
            maximized: false,
        };
        let ext = Screen {
            x: 1920,
            width: 3840,
            height: 2160,
            scale: 2.0,
            ..FULL_HD
        };
        let exact = fit_for(&same(hidpi, &[gnome, ext]), &[gnome], &NONE, Policy::SizeOnly);
        assert_eq!(exact, Fit { size: (1200, 800), at: None, logical: true });
        assert_eq!(
            opened(same(hidpi, &[gnome, ext]), exact, vec![gnome], Policy::SizeOnly).opened,
            Opened::Own
        );
    }

    #[test]
    fn maximised_keeps_the_place_it_returns_to() {
        let full = Placement {
            x: -8,
            y: -8,
            width: 1920,
            height: 1040,
            scale: 1.0,
            maximized: true,
        };
        let kept = next(Some(AT), full, &[FULL_HD]);
        assert_eq!(
            kept,
            Placement {
                maximized: true,
                ..AT
            }
        );
        assert_eq!(next(Some(kept), AT, &[FULL_HD]), AT);
        assert_eq!(next(None, full, &[FULL_HD]), full);
        let off = Placement { x: -1000, ..AT };
        assert_eq!(next(Some(off), full, &[FULL_HD]).x, -1000);
        assert_eq!(next(Some(AT), full, &[]).x, AT.x);
        let there = Placement {
            x: 1920,
            y: 0,
            width: 3840,
            height: 2100,
            scale: 1.5,
            maximized: true,
        };
        assert_eq!(
            next(
                Some(AT),
                there,
                &[
                    FULL_HD,
                    Screen {
                        x: 1920,
                        y: 0,
                        width: 3840,
                        height: 2100,
                        scale: 1.5,
                        bars: [0; 4],
                    }
                ]
            ),
            Placement {
                x: 2790,
                y: 435,
                width: 2100,
                height: 1230,
                ..there
            }
        );
        let small = Placement {
            width: 1000,
            height: 700,
            scale: 1.0,
            ..there
        };
        let kept = next(
            Some(AT),
            small,
            &[
                FULL_HD,
                Screen {
                    x: 1920,
                    y: 0,
                    width: 1000,
                    height: 700,
                    scale: 1.0,
                    bars: [0; 4],
                },
            ],
        );
        assert_eq!(
            (kept.x, kept.y, kept.width, kept.height),
            (1920, 0, 1000, 700)
        );
    }

    #[test]
    fn put_elsewhere_it_is_not_kept_until_moved() {
        let mut own = Opened::Own;
        assert!(own.own(AT));
        let mut opened = Opened::Elsewhere;
        assert!(!opened.own(AT));
        assert!(!opened.own(AT));
        assert!(opened.own(Placement { x: 301, ..AT }));
        assert!(opened.own(AT));
    }

    fn kept(p: Placement, screens: &[Screen]) -> Kept {
        Kept {
            seen: Some(same(p, screens)),
            written: Some(same(p, screens)),
            opened: Opened::Own,
            screens: screens.to_vec(),
            settling: None,
        }
    }

    fn at(k: &Kept) -> Placement {
        k.seen.as_ref().unwrap().place
    }

    #[test]
    fn an_unplugged_screen_does_not_lose_the_place_on_it() {
        let start = Instant::now();
        let later = start + SETTLE;
        let right = Screen { x: 1920, ..FULL_HD };
        let there = Placement { x: 2400, ..AT };
        let moved = Placement { x: 500, ..AT };
        let mut k = kept(there, &[FULL_HD, right]);
        k.take(AT, vec![FULL_HD], start);
        assert_eq!(at(&k), there);
        k.take(moved, vec![FULL_HD], start + SETTLE / 2);
        assert_eq!(at(&k), there);
        k.take(moved, vec![FULL_HD], later);
        assert_eq!(at(&k), there);
        k.take(moved, vec![], later);
        assert_eq!(at(&k), there);
        k.take(there, vec![FULL_HD, right], later);
        assert_eq!(k.seen, Some(same(there, &[FULL_HD, right])));
        k.take(AT, vec![FULL_HD], later);
        k.take(moved, vec![FULL_HD], later + SETTLE);
        assert_eq!(k.seen, Some(same(moved, &[FULL_HD])));
        let mut k = kept(there, &[FULL_HD, right]);
        k.take(AT, vec![FULL_HD], start);
        k.take(there, vec![FULL_HD, right], start + SETTLE / 3);
        assert_eq!((at(&k), k.opened), (there, Opened::Own));
        let primary = Screen {
            width: 2560,
            height: 1400,
            ..FULL_HD
        };
        let beside = Screen { x: 2560, ..FULL_HD };
        let mut k = kept(AT, &[primary, beside]);
        k.take(moved, vec![FULL_HD], start);
        assert_eq!(k.seen, Some(same(AT, &[primary, beside])));
        k.take(AT, vec![primary, beside], later);
        assert_eq!((at(&k), k.opened), (AT, Opened::Own));
        let bar = Screen {
            height: 1000,
            bars: [0, 0, 0, 40],
            ..FULL_HD
        };
        let mut k = kept(AT, &[FULL_HD]);
        k.take(moved, vec![bar], start);
        assert_eq!(k.seen, Some(same(moved, &[bar])));
        let mut k = kept(AT, &[FULL_HD, right]);
        k.take(moved, vec![FULL_HD], start);
        assert_eq!(at(&k), moved);
        // Missing `screens` snapshot in `window.json` never reports `same == true` when unplugged.
        assert!(!same(there, &[]).same(&[FULL_HD]));
        let mut k = kept(there, &[]);
        k.screens = vec![FULL_HD, right];
        k.take(AT, vec![FULL_HD], start);
        assert_eq!(at(&k), there);
        assert_eq!(k.opened, Opened::At(AT));
        k.take(AT, vec![FULL_HD], later);
        assert_eq!(at(&k), there);
        k.take(moved, vec![FULL_HD], later);
        assert_eq!(at(&k), moved);
    }

    #[test]
    fn maximised_keeps_the_screens_of_the_place_it_returns_to() {
        let scaled = Screen {
            scale: 1.5,
            ..FULL_HD
        };
        let full = Placement {
            x: -8,
            y: -8,
            width: 1920,
            height: 1040,
            scale: 1.5,
            maximized: true,
        };
        let mut k = kept(AT, &[FULL_HD]);
        let before = Placement { scale: 1.0, ..full };
        k.take(before, vec![FULL_HD], Instant::now());
        k.take(full, vec![scaled], Instant::now());
        let saved = k.seen.unwrap();
        assert_eq!(
            saved,
            same(
                Placement {
                    maximized: true,
                    ..AT
                },
                &[FULL_HD]
            )
        );
        assert_eq!(fit(&saved, &[scaled], &NONE).size, (1920, 1040));
    }

    #[test]
    fn writes_only_a_place_that_changed() {
        let time = Instant::now();
        let dir = TempDir::new("window-place-write");
        let k = Mutex::new(kept(AT, &[FULL_HD]));
        write_to(&dir, &k);
        assert_eq!(load(&dir), None);
        let moved = Placement { x: 500, ..AT };
        k.lock().unwrap().take(moved, vec![FULL_HD], time);
        write_to(&dir, &k);
        assert_eq!(load(&dir), Some(same(moved, &[FULL_HD])));
        std::fs::remove_file(dir.join(FILE)).unwrap();
        write_to(&dir, &k);
        assert_eq!(load(&dir), None);
        k.lock().unwrap().take(AT, vec![FULL_HD], time);
        let blocker = dir.join("not-a-dir");
        std::fs::write(&blocker, b"x").unwrap();
        write_to(&blocker.join("folder"), &k);
        assert_eq!(k.lock().unwrap().written, Some(same(moved, &[FULL_HD])));
        write_to(&dir, &k);
        assert_eq!(load(&dir), Some(same(AT, &[FULL_HD])));
    }

    struct Fake<const AT_ONCE: bool> {
        place: std::cell::Cell<Placement>,
        resizes: std::cell::Cell<u32>,
        calls: std::cell::RefCell<Vec<&'static str>>,
    }

    impl<const AT_ONCE: bool> Fake<AT_ONCE> {
        fn new(place: Placement, resizes: u32) -> Self {
            Self {
                place: place.into(),
                resizes: resizes.into(),
                calls: Vec::new().into(),
            }
        }

        fn call(&self, name: &'static str) {
            self.calls.borrow_mut().push(name);
        }
    }

    impl<const AT_ONCE: bool> Win for Fake<AT_ONCE> {
        const AT_ONCE: bool = AT_ONCE;

        fn set_position(&self, (x, y): (i32, i32)) {
            self.call("position");
            self.place.set(Placement {
                x,
                y,
                ..self.place.get()
            });
        }

        fn set_size(&self, (width, height): (u32, u32), _logical: bool) {
            self.call("size");
            let by = if self.resizes.get() > 0 { 2 } else { 1 };
            self.resizes.set(self.resizes.get().saturating_sub(1));
            self.place.set(Placement {
                width: width * by,
                height: height * by,
                ..self.place.get()
            });
        }

        fn inner_size(&self) -> Option<(u32, u32)> {
            let p = self.place.get();
            Some((p.width, p.height))
        }

        fn placed(&self) -> Option<Placement> {
            Some(self.place.get())
        }

        fn note_normal(&self) {
            self.call("note");
        }

        fn keep_normal(&self) {
            self.call("keep");
        }

        fn maximize(&self) {
            self.call("maximize");
        }
    }

    const FIT: Fit = phys((1400, 820), Some((300, 120)));
    const FIRST: Placement = Placement {
        x: 0,
        y: 0,
        width: 1200,
        height: 800,
        ..AT
    };

    #[test]
    fn is_put_at_its_place_also_when_the_size_changes_its_scale() {
        let w = Fake::<true>::new(FIRST, 0);
        place(&w, FIT);
        assert_eq!(w.place.get(), AT);
        assert_eq!(*w.calls.borrow(), ["position", "size", "position"]);
        let w = Fake::<true>::new(FIRST, 1);
        place(&w, FIT);
        assert_eq!(w.place.get(), AT);
        place(&Fake::<true>::new(FIRST, 99), FIT);
        let w = Fake::<false>::new(FIRST, 1);
        place(&w, FIT);
        assert_eq!(w.calls.borrow().len(), 3);
    }

    #[test]
    fn is_checked_once_shown() {
        let w = Fake::<true>::new(Placement { width: 2800, ..AT }, 0);
        let k = Mutex::new(kept(AT, &[FULL_HD]));
        check_shown(&w, FIT, false, &k);
        assert_eq!(w.place.get(), AT);
        assert_eq!(k.lock().unwrap().opened, Opened::Own);
        let w = Fake::<true>::new(AT, 0);
        check_shown(&w, FIT, false, &k);
        assert!(w.calls.borrow().is_empty());
        let gone = Placement { x: 9000, ..AT };
        let k = Mutex::new(opened(same(gone, &[]), FIT, vec![FULL_HD], Policy::Full));
        assert_eq!(k.lock().unwrap().opened, Opened::Elsewhere);
        check_shown(&w, FIT, false, &k);
        assert_eq!(k.lock().unwrap().opened, Opened::At(AT));
        assert_eq!(
            opened(same(AT, &[]), FIT, vec![FULL_HD], Policy::Full).opened,
            Opened::Own
        );
        let dir = TempDir::new("window-place-brought-back");
        let off = Placement { x: -1000, ..AT };
        let back = Placement { x: 0, ..AT };
        let to = fit(&same(off, &[FULL_HD]), &[FULL_HD], &NONE);
        assert_eq!(to.at, Some((0, 120)));
        let brought = Mutex::new(opened(same(off, &[FULL_HD]), to, vec![FULL_HD], Policy::Full));
        check_shown(&Fake::<true>::new(back, 0), to, false, &brought);
        brought
            .lock()
            .unwrap()
            .take(back, vec![FULL_HD], Instant::now());
        write_to(&dir, &brought);
        assert_eq!(load(&dir), Some(same(back, &[FULL_HD])));
        let wide = Placement {
            maximized: true,
            ..off
        };
        let full = Placement {
            x: -8,
            y: -8,
            width: 1920,
            height: 1040,
            maximized: true,
            ..AT
        };
        let brought = Mutex::new(opened(same(wide, &[FULL_HD]), to, vec![FULL_HD], Policy::Full));
        brought
            .lock()
            .unwrap()
            .take(full, vec![FULL_HD], Instant::now());
        write_to(&dir, &brought);
        let returns = Placement {
            maximized: true,
            ..back
        };
        assert_eq!(load(&dir), Some(same(returns, &[FULL_HD])));
        let right = Screen { x: 1920, ..FULL_HD };
        let there = Placement { x: 2400, ..AT };
        let away = opened(same(there, &[FULL_HD, right]), FIT, vec![FULL_HD], Policy::Full);
        assert_eq!(away.opened, Opened::Elsewhere);
        assert_eq!(
            opened(same(off, &[FULL_HD]), FIT, vec![], Policy::Full).opened,
            Opened::Elsewhere
        );
        let w = Fake::<true>::new(AT, 0);
        maximise(&w);
        check_shown(&w, FIT, true, &k);
        assert_eq!(*w.calls.borrow(), ["note", "maximize", "keep"]);
        let k = Mutex::new(opened(same(gone, &[]), FIT, vec![FULL_HD], Policy::Full));
        check_shown(&Fake::<false>::new(AT, 0), FIT, true, &k);
        assert_eq!(k.lock().unwrap().opened, Opened::Elsewhere);
        // Async macOS/Linux must not snapshot pre-place() bounds on non-maximized show either.
        check_shown(&Fake::<false>::new(AT, 0), FIT, false, &k);
        assert_eq!(k.lock().unwrap().opened, Opened::Elsewhere);
    }

    #[test]
    fn round_trips_and_ignores_a_damaged_file() {
        let dir = TempDir::new("window-place");
        assert_eq!(load(&dir), None);
        let saved = same(AT, &[FULL_HD]);
        store(&dir, &saved).unwrap();
        assert_eq!(load(&dir), Some(saved));
        std::fs::write(
            dir.join(FILE),
            r#"{"x":0,"y":0,"width":900,"height":800,"scale":1,"screens":[{"x":2147483647,"y":0,"width":2147483647,"height":1,"scale":1}]}"#,
        )
        .unwrap();
        assert_eq!(load(&dir).unwrap().screens, []);
        for bad in [
            "{not json",
            "{}",
            r#"{"x":0,"y":0,"width":0,"height":800,"scale":1}"#,
            r#"{"x":2147483647,"y":0,"width":900,"height":800,"scale":1}"#,
            r#"{"x":0,"y":0,"width":900,"height":800,"scale":0}"#,
        ] {
            std::fs::write(dir.join(FILE), bad).unwrap();
            assert_eq!(load(&dir), None, "{bad}");
        }
    }
}
