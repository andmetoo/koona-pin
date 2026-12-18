//! What only a desktop has (NP-151, NP-072a): the window and the tray, the start at sign-in, the
//! updater, the AppImage, the browser host and its pipe, the MCP server's side, the file manager
//! and quitting. `run()` reaches this module as `platform` on a desktop build; `crate::mobile`
//! exports the same functions for phones. A phone never compiles any of it.
//!
//! The binaries `koonapin-host` and `koonapin-mcp` include `pipe_name.rs`, `channel_client.rs` and
//! `mcp_tools.rs` from here by path; those files stay free of `crate::` paths of the app.

pub mod appimage;
pub mod autostart;
pub mod capture_server;
pub mod commands;
pub mod mcp;
pub mod mcp_tools;
pub mod native_host;
pub mod pipe_name;
#[cfg(target_os = "macos")]
pub mod safari_socket;
pub mod tray;
pub mod updates;
pub mod window;
pub mod window_place;

#[cfg(target_os = "linux")]
pub use window::linux;
#[cfg(windows)]
pub use window::transitions;
pub use window::{activation_token, bring_forward, hide, tray_shown};

use crate::{capture_channel::ChannelState, db, library, open_requests};
use std::sync::atomic::Ordering;
use std::sync::Arc;
use tauri::{Emitter, Manager};

/// The window was closed without a tray for the first time, or on a Mac for the first time at
/// all: the page explains that the app keeps running (frame «40 · Без трея»).
pub const BACKGROUND_EVENT: &str = "close-to-background";

/// A step the installer or the uninstaller runs (NP-037), or the Linux package
/// build (NP-100): the app does it and exits with 0 or 1, without a window, the
/// tray or the library.
pub fn installer_step() -> Option<i32> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let ok = match args.first()?.as_str() {
        native_host::REGISTER_ARG => native_host::register_on_request().is_ok(),
        native_host::UNREGISTER_ARG => native_host::unregister().is_ok(),
        #[cfg(target_os = "linux")]
        native_host::linux::PACKAGE_ARG => return Some(native_host::linux::package_step(&args[1..])),
        _ => return None,
    };
    Some(if ok { 0 } else { 1 })
}

/// Before the app is built: true when this start only handed itself over to the copy already
/// running. A second start from the app menu brings its activation token along, or Wayland would
/// not let the window take the focus (NP-053).
pub fn hand_over(context: &tauri::Context<tauri::Wry>) -> bool {
    #[cfg(target_os = "linux")]
    {
        // Here because nothing of the app runs earlier: no other thread reads the environment yet.
        appimage::use_own_icu_data();
        linux::hand_over(&context.config().identifier)
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = context;
        // The Mac App Store build cannot remove the Launch Agent a direct-download build left in
        // the home folder, and that agent would start it at every login whatever «Open at login»
        // says (App Review 2.4.5(iii)). Its first start becomes the login item, the later ones end here.
        #[cfg(macstore)]
        return autostart::login_item::ends_old_agent_start(&library::Paths::from_env().database.with_file_name("launch-agent-adopted"));
        #[cfg(not(macstore))]
        false
    }
}

/// The desktop's plugins, registered before the shared ones: the single instance must come first.
pub fn plugins(builder: tauri::Builder<tauri::Wry>) -> tauri::Builder<tauri::Wry> {
    let builder = builder
        .plugin(tauri_plugin_single_instance::init(|app, args, cwd| {
            // A `.kpin` file or a `koonapin://` link opened while the app runs (NP-139, NP-142):
            // Windows and Linux start a second copy with it, which hands its arguments over. One
            // dropped because another waits, or refused because a list dialog is open, does not
            // bring the window forward.
            let kept = open_requests::keep_args(app, &args, std::path::Path::new(&cwd));
            // The native host starts the app with --autostart to save a link;
            // an app that is already running stays where it is.
            if !args.iter().any(|arg| arg == autostart::ARG) && kept != Some(false) {
                bring_forward(app, activation_token(&args))
            }
        }))
        // Registers `koonapin://` for macOS and Windows from `plugins.deep-link` at bundle time. The
        // links themselves come as arguments or `RunEvent::Opened` and are checked by open_requests;
        // the interface has no permission for the plugin's commands.
        .plugin(tauri_plugin_deep_link::init());
    // A Mac registers a login item itself (`autostart::login_item`): no Launch Agent there.
    #[cfg(not(target_os = "macos"))]
    let builder = builder.plugin(tauri_plugin_autostart::init(
        tauri_plugin_autostart::MacosLauncher::LaunchAgent,
        Some(vec![autostart::ARG]),
    ));
    // Called from Rust only (updates.rs, NP-038): no permission for the interface. The Mac App
    // Store build has no updater: the store updates it (App Review 2.4.5(vii)).
    #[cfg(not(macstore))]
    let builder = builder.plugin(tauri_plugin_updater::Builder::new().build());
    // The Mac App Store build's purchases (billing/appstore.rs): StoreKit 2, under the commercial
    // license. Called from Rust only: no permission for the interface.
    #[cfg(macstore)]
    let builder = builder.plugin(tauri_plugin_koona_appstore::init());
    builder
}

/// Where the library lives: the brand folder it always had (`db::db_path`).
pub fn library_paths(_app: &tauri::App) -> tauri::Result<library::Paths> {
    Ok(library::Paths::from_env())
}

/// Before the shared starts: a file or a link the app was started with waits for the interface
/// (cold start).
pub fn prepare(app: &tauri::App) {
    // First of all, and remembered: a Mac learns a start at login from the Apple event of the
    // start, which is there only while the app finishes launching.
    autostart::started_by_system();
    if let Some(request) = open_requests::from_args(std::env::args(), &std::env::current_dir().unwrap_or_default()) {
        let _ = app.state::<open_requests::PendingOpens>().offer(request);
    }
}

/// After the shared starts: the browsers pointed at the host, the window, the tray and the updater.
pub fn setup(app: &tauri::App, channel_state: Arc<ChannelState>) -> tauri::Result<()> {
    // The Mac App Store build writes nothing into the browsers' folders (App Review 2.4.5(i)): its
    // capture is the Safari extension alone.
    #[cfg(not(macstore))]
    {
        let handle = app.handle().clone();
        std::thread::spawn(move || capture_server::register_host(&handle, &channel_state));
    }
    #[cfg(macstore)]
    let _ = channel_state;
    // Remembered since `prepare`.
    let by_system = autostart::started_by_system();
    #[cfg(target_os = "macos")]
    autostart::login_item::adopt_launch_agent();
    if let Some(window) = app.get_webview_window("main") {
        window_place::init_policy(&window);
        // The window is created hidden; a start at sign-in stays in the tray (on a Mac: in the
        // menu bar, or only in the Dock without the icon).
        if !by_system {
            crate::show(&window);
        }
    }
    tray::build(app)?;
    updates::start(app.handle());
    // Screenshots for the site and the stores, from a test build only.
    #[cfg(all(unix, not(feature = "public-release")))]
    crate::shots::start(app.handle());
    Ok(())
}

/// What closing the main window does.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Closing {
    /// The window closes and the app ends with it.
    Quit,
    /// The app keeps running and has not said so yet: the window stays and explains.
    Explain,
    /// The window hides; the app keeps running.
    Hide,
}

/// Windows and Linux: «keep in the tray when closed» decides, and a desktop without a tray
/// explains the first time (NP-096). A Mac without the menu bar icon does what a Mac app does:
/// the window closes and the app stays in the Dock, whose click brings the window back
/// (`RunEvent::Reopen`); «keep in the menu bar» applies only while the icon is shown. Either way
/// a Mac explains the first time the app outlives its window.
fn on_close(mac: bool, tray: bool, close_to_tray: bool, explained: bool) -> Closing {
    let keeps_running = if mac { !tray || close_to_tray } else { close_to_tray };
    if !keeps_running {
        Closing::Quit
    } else if !explained && (mac || !tray) {
        Closing::Explain
    } else {
        Closing::Hide
    }
}

/// Records moves/resizes and persists bounds before hiding to tray or closing the window.
pub fn on_window_event(window: &tauri::Window, event: &tauri::WindowEvent) {
    if window.label() != "main" {
        return;
    }
    match event {
        tauri::WindowEvent::Moved(_) | tauri::WindowEvent::Resized(_) => {
            window_place::changed(window.app_handle());
        }
        tauri::WindowEvent::CloseRequested { api, .. } => {
            // Keep the visible window's bounds before close_to_tray hides it.
            window_place::keep(window.app_handle());
            // Without an open library there is nothing to keep in the tray.
            let Some(state) = window.try_state::<Arc<db::DbState>>() else {
                return;
            };
            let closing = on_close(
                cfg!(target_os = "macos"),
                tray_shown(),
                state.close_to_tray.load(Ordering::Relaxed),
                state.background_explained.load(Ordering::Relaxed),
            );
            match closing {
                Closing::Quit => {}
                // The window says that the app keeps running, and hides only on «Hide window».
                Closing::Explain => {
                    api.prevent_close();
                    let _ = window.emit(BACKGROUND_EVENT, ());
                }
                Closing::Hide => {
                    api.prevent_close();
                    let _ = hide(window);
                }
            }
        }
        _ => {}
    }
}

/// macOS hands files and links to the running app, at a cold start too, as `Opened`. A click on
/// the Dock icon, or a start from Finder or Launchpad, while the window is hidden in the menu bar
/// starts no second copy: it comes as `Reopen` and brings the window back, as Windows and Linux
/// do through the single-instance plugin.
pub fn on_run_event(app: &tauri::AppHandle, event: &tauri::RunEvent) {
    match event {
        tauri::RunEvent::ExitRequested { .. } | tauri::RunEvent::Exit => {
            // Cmd+Q on macOS or tray Quit can bypass CloseRequested while the window is still open.
            window_place::keep(app);
            // iCloud sync's engine closes with the app (the Mac App Store build).
            #[cfg(appstore)]
            if matches!(event, tauri::RunEvent::Exit) {
                crate::commercial::sync::icloud::stop(app);
            }
        }
        #[cfg(target_os = "macos")]
        tauri::RunEvent::Opened { urls } => {
            let root = std::path::Path::new("/");
            if let Some(request) = urls.iter().find_map(|url| open_requests::parse(url.as_str(), root)) {
                if open_requests::keep(app, request) {
                    crate::show_window(app);
                }
            }
        }
        #[cfg(target_os = "macos")]
        tauri::RunEvent::Reopen { .. } => crate::show_window(app),
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn windows_and_linux_close_as_before() {
        for explained in [false, true] {
            // «Keep in the tray» off: closing quits, with a tray or without.
            assert_eq!(on_close(false, true, false, explained), Closing::Quit);
            assert_eq!(on_close(false, false, false, explained), Closing::Quit);
            // With a tray the window just hides.
            assert_eq!(on_close(false, true, true, explained), Closing::Hide);
        }
        // Without a tray the first close explains (NP-096).
        assert_eq!(on_close(false, false, true, false), Closing::Explain);
        assert_eq!(on_close(false, false, true, true), Closing::Hide);
    }

    #[test]
    fn a_mac_without_the_menu_bar_icon_stays_in_the_dock() {
        // Whatever «keep in the menu bar» was left at: it applies only with the icon.
        for close_to_tray in [false, true] {
            assert_eq!(on_close(true, false, close_to_tray, false), Closing::Explain);
            assert_eq!(on_close(true, false, close_to_tray, true), Closing::Hide);
        }
    }

    #[test]
    fn a_mac_with_the_menu_bar_icon_follows_the_setting_and_explains_once() {
        assert_eq!(on_close(true, true, false, false), Closing::Quit);
        assert_eq!(on_close(true, true, false, true), Closing::Quit);
        assert_eq!(on_close(true, true, true, false), Closing::Explain);
        assert_eq!(on_close(true, true, true, true), Closing::Hide);
    }
}
