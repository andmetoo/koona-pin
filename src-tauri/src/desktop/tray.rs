//! The tray icon and its menu. The words come from the interface, in its
//! language, at start and on every switch; until then they are English, the
//! source language of the app (NP-085, Р-8).
//!
//! Windows and Linux always have the icon. On a Mac it is the menu bar's, and
//! the person's choice (`app_settings.menu_bar_icon`, Settings → General): the
//! menu is built at start, the icon is made and removed by [`apply`].

use crate::error::CommandError;
use serde::{Deserialize, Serialize};
use std::sync::Mutex;
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Manager, State, Wry,
};
use ts_rs::TS;

const ID: &str = "main";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct TrayLabels {
    pub open: String,
    pub quit: String,
    pub tooltip: String,
}

impl Default for TrayLabels {
    fn default() -> Self {
        TrayLabels {
            open: "Open Koona Pin".into(),
            quit: "Quit".into(),
            tooltip: "Koona Pin — your link library".into(),
        }
    }
}

pub struct Tray {
    open: MenuItem<Wry>,
    quit: MenuItem<Wry>,
    menu: Menu<Wry>,
    labels: Mutex<TrayLabels>,
}

/// The menu, and on Windows and Linux the icon with it.
pub fn build(app: &tauri::App) -> tauri::Result<()> {
    let labels = TrayLabels::default();
    let open = MenuItem::with_id(app, "open", &labels.open, true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", &labels.quit, true, None::<&str>)?;
    // On Linux the menu is all the icon has (sheet 40): «Open» first, then a line.
    #[cfg(target_os = "linux")]
    let menu = Menu::with_items(app, &[&open, &tauri::menu::PredefinedMenuItem::separator(app)?, &quit])?;
    #[cfg(not(target_os = "linux"))]
    let menu = Menu::with_items(app, &[&open, &quit])?;
    app.manage(Tray {
        open,
        quit,
        menu,
        labels: Mutex::new(labels),
    });
    // A Mac waits for the library, which knows whether the person wants the icon (`apply`).
    #[cfg(not(target_os = "macos"))]
    show(app.handle())?;
    Ok(())
}

/// Makes the icon, unless it is there. On the main thread.
fn show(app: &AppHandle) -> tauri::Result<()> {
    if app.tray_by_id(ID).is_some() {
        return Ok(());
    }
    let state = app.state::<Tray>();
    let tooltip = state.labels.lock().map(|labels| labels.tooltip.clone()).unwrap_or_default();
    let mut tray = TrayIconBuilder::with_id(ID)
        .menu(&state.menu)
        .tooltip(&tooltip)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "open" => crate::show_window(app),
            "quit" => app.exit(0),
            _ => {}
        })
        // Windows only: Tauri 2 sends no click of the icon on Linux.
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                crate::show_window(tray.app_handle());
            }
        });
    // macOS: the one-colour mark as a template image, painted by the system for the bar and its
    // theme (scripts/brand-icons.mjs). Elsewhere the app's icon.
    #[cfg(target_os = "macos")]
    {
        tray = tray
            .icon(tauri::include_image!("icons/tray-macos.png"))
            .icon_as_template(true);
    }
    #[cfg(not(target_os = "macos"))]
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    Ok(())
}

/// The Mac's menu bar icon is shown: what [`apply`] was last asked for, and whether it worked.
#[cfg(target_os = "macos")]
static SHOWN: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

#[cfg(target_os = "macos")]
pub fn shown() -> bool {
    SHOWN.load(std::sync::atomic::Ordering::Relaxed)
}

/// After the library opened, was restored, or the setting changed: a Mac shows or removes its
/// menu bar icon as the library says. Windows and Linux keep the icon they got at start.
pub fn apply(app: &AppHandle, state: &crate::db::DbState) {
    #[cfg(target_os = "macos")]
    {
        use std::sync::atomic::Ordering;
        let wanted = state.menu_bar_icon.load(Ordering::Relaxed);
        // Known at once to the close handler and to `get_desktop`; the icon itself is the main
        // thread's to make and to drop.
        SHOWN.store(wanted, Ordering::Relaxed);
        let handle = app.clone();
        let asked = app.run_on_main_thread(move || {
            if !wanted {
                drop(handle.remove_tray_by_id(ID));
            } else if let Err(error) = show(&handle) {
                eprintln!("The menu bar icon could not be made: {error}");
                SHOWN.store(false, Ordering::Relaxed);
            }
        });
        // The event loop is gone (the app is quitting): what is there is what `tray_by_id` says.
        if asked.is_err() {
            SHOWN.store(app.tray_by_id(ID).is_some(), Ordering::Relaxed);
        }
    }
    #[cfg(not(target_os = "macos"))]
    let _ = (app, state);
}

/// The menu and the tooltip in the interface's language.
#[tauri::command]
pub async fn set_tray_labels(
    app: AppHandle,
    tray: State<'_, Tray>,
    labels: TrayLabels,
) -> Result<(), CommandError> {
    tray.open
        .set_text(&labels.open)
        .map_err(CommandError::internal)?;
    tray.quit
        .set_text(&labels.quit)
        .map_err(CommandError::internal)?;
    if let Some(icon) = app.tray_by_id(ID) {
        icon.set_tooltip(Some(&labels.tooltip))
            .map_err(CommandError::internal)?;
    }
    *tray.labels.lock().map_err(CommandError::internal)? = labels;
    Ok(())
}

/// What the tray says now: the native tests read it, a menu cannot be.
#[tauri::command]
pub async fn get_tray_labels(tray: State<'_, Tray>) -> Result<TrayLabels, CommandError> {
    Ok(tray.labels.lock().map_err(CommandError::internal)?.clone())
}
