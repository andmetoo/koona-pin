//! What this build of the app can do (NP-072a), for the interface: shared code asks for a
//! capability, not for the system it runs on (docs/building.md). Not Tauri's capabilities (the
//! permissions in `src-tauri/capabilities`): these say which features exist at all.
//!
//! Built from `cfg` and the build's settings, and handed to the page before its own scripts run by
//! [`plugin`], registered on every platform: the page reads `window.__KOONA__` synchronously at
//! start (`src/platform/platform.ts`). The types are never `cfg`-gated, so `src/bindings` are the
//! same whichever target wrote them.

use serde::Serialize;
use tauri::plugin::{Builder, TauriPlugin};
use tauri::Runtime;
use ts_rs::TS;

/// The system the app runs on. Only the shell is chosen by it; everything else asks
/// [`Capabilities`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export)]
pub enum Platform {
    Desktop,
    Android,
    Ios,
}

/// Who updates the app: itself (the desktop's updater), a store, or nobody.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export)]
pub enum UpdateSource {
    #[serde(rename = "self")]
    Itself,
    Store,
    None,
}

/// How Supporter is bought: Paddle's checkout in the browser, Google Play Billing in the Play
/// build (NP-154), StoreKit in the App Store build (`appstore`), or not at all in this build.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export)]
pub enum Purchase {
    Paddle,
    Play,
    AppStore,
    None,
}

/// What this build can do.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS)]
#[ts(export)]
pub struct Capabilities {
    /// A file manager to show a file or a folder in.
    pub file_manager: bool,
    /// A tray (or menu bar) icon, and closing the window into it.
    pub tray: bool,
    /// The tray is a Mac's menu bar: the icon is the person's choice in the settings (off for a
    /// new library), closing the window without it leaves the app in the Dock, and the words say
    /// «menu bar» and «Open at login».
    pub menu_bar: bool,
    /// The start at sign-in: on by default on Windows (the installer's checkbox) and Linux, off
    /// on a Mac until the person turns «Open at login» on.
    pub autostart: bool,
    pub updates: UpdateSource,
    /// The browser extensions' host and the capture socket.
    pub browser_capture: bool,
    /// The MCP server for AI assistants.
    pub mcp: bool,
    /// Quitting from the app (the menu, `Ctrl Q`); a phone's system ends the app itself.
    pub quit: bool,
    /// The system's folder picker (a Supporter's backup folder).
    pub folder_picker: bool,
    /// Links shared into the app from other apps (NP-071).
    pub share_intake: bool,
    /// Haptic feedback.
    pub haptics: bool,
    /// Site icons from Google's icon service (`metadata::base_metadata`): every app asks it since
    /// 14 December 2026; kept for the pages built before, which read it.
    pub icon_service: bool,
    pub purchase: Purchase,
    /// The third-party notices inside the app: macOS and iOS, the builds the list of
    /// `bun run notices` is made from. The others link to the website's page.
    pub in_app_notices: bool,
    /// An App Store build, iPhone or Mac: no link from the app to a page that sells outside in-app
    /// purchase (App Review 3.1.1(a)), so no GitHub links, the App Store listing in place of the
    /// site when sharing, and Help in place of the site among the starter links. Apart from
    /// `purchase`: the Mac build is an App Store build before it can sell through StoreKit.
    pub app_store: bool,
    /// iCloud sync (commercial/sync/icloud.rs): the App Store builds only, the Mac's and the
    /// iPhone's. Its commands exist nowhere else, so the interface asks this before any of them.
    pub icloud_sync: bool,
}

/// What the page reads before its first render.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS)]
#[ts(export)]
pub struct AppInfo {
    pub platform: Platform,
    pub capabilities: Capabilities,
}

impl AppInfo {
    /// This build's.
    pub fn current() -> Self {
        let desktop = cfg!(desktop);
        let platform = if cfg!(target_os = "android") {
            Platform::Android
        } else if cfg!(target_os = "ios") {
            Platform::Ios
        } else {
            Platform::Desktop
        };
        AppInfo {
            platform,
            capabilities: Capabilities {
                file_manager: desktop,
                tray: desktop,
                menu_bar: cfg!(target_os = "macos"),
                autostart: desktop,
                updates: if desktop && !cfg!(macstore) { UpdateSource::Itself } else { UpdateSource::Store },
                browser_capture: desktop,
                // koonapin-mcp is not in the Mac App Store bundle.
                mcp: desktop && !cfg!(macstore),
                quit: desktop,
                // The Mac App Store build keeps no access to a picked folder past its own run (no
                // security-scoped bookmarks yet), so it offers no backup folders.
                folder_picker: desktop && !cfg!(macstore),
                share_intake: share_intake(platform),
                // Played by the `haptic` command of koona-mobile, a plugin registered on phones only.
                haptics: !desktop,
                icon_service: true,
                purchase: purchase(desktop),
                in_app_notices: cfg!(any(target_os = "macos", target_os = "ios")),
                app_store: cfg!(appstore) || cfg!(macstore),
                icloud_sync: cfg!(appstore),
            },
        }
    }
}

/// How this build sells Supporter, with the billing service. An App Store build (`cfg(appstore)`,
/// the feature `store-appstore` on iOS or macOS): only StoreKit, never a Paddle link (App Review
/// 3.1.1), on a Mac too. Any other computer: Paddle's checkout. The Play build (`cfg(play)`, the
/// feature `store-play` on Android): only Play Billing, never a link to the Paddle checkout (Google
/// Play's payments policy; NP-154). Any other phone, the Simulator's build among them: nothing; the
/// site's APK gets `Paddle` through its own flavour (NP-074, NP-078). Signing in with the email code
/// stays everywhere, so someone who pays on a computer is a Supporter on the phone too.
fn purchase(desktop: bool) -> Purchase {
    if crate::billing::service().is_none() {
        Purchase::None
    } else if cfg!(appstore) {
        Purchase::AppStore
    } else if desktop {
        Purchase::Paddle
    } else if cfg!(play) {
        Purchase::Play
    } else {
        Purchase::None
    }
}

/// Whether this build sells through Paddle: the Paddle commands (checkout, prices, portal) refuse
/// otherwise, so a store build never opens Paddle even if its interface were bypassed.
pub(crate) fn sells_with_paddle() -> bool {
    purchase(cfg!(desktop)) == Purchase::Paddle
}

/// Links shared from other apps: Android's share sheet and iOS's share extension (koona-share,
/// NP-071), which feed the same queue.
fn share_intake(platform: Platform) -> bool {
    matches!(platform, Platform::Android | Platform::Ios)
}

/// The script that hands [`AppInfo`] to the page, before the page's own scripts.
fn script(info: &AppInfo) -> String {
    let json = serde_json::to_string(info).expect("AppInfo serializes");
    format!("Object.defineProperty(window, '__KOONA__', {{ value: Object.freeze({json}), configurable: false }});")
}

/// A plugin of the app's own, on every platform: only its init script.
pub fn plugin<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("koona-app").js_init_script(script(&AppInfo::current())).build()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(not(appstore))]
    #[test]
    fn a_phone_sells_nothing_outside_the_store_builds() {
        assert_eq!(purchase(false), Purchase::None);
    }

    #[test]
    fn the_stores_are_named_as_the_interface_reads_them() {
        assert_eq!(serde_json::to_string(&Purchase::Play).unwrap(), r#""play""#);
        assert_eq!(serde_json::to_string(&Purchase::AppStore).unwrap(), r#""appstore""#);
    }

    /// The Mac App Store build (`cargo test --features store-appstore` on a Mac, as CI's macOS job
    /// runs it): the store updates it, it sells Supporter through StoreKit alone and never through
    /// Paddle, links nowhere that sells, and offers neither the MCP server nor backup folders.
    #[cfg(macstore)]
    #[test]
    fn the_mac_app_store_build_updates_through_the_store_and_sells_only_with_storekit() {
        let capabilities = AppInfo::current().capabilities;
        assert_eq!(capabilities.updates, UpdateSource::Store);
        assert!(capabilities.app_store);
        assert!(capabilities.icloud_sync, "iCloud sync is the App Store builds'");
        assert!(capabilities.browser_capture);
        assert!(!capabilities.mcp);
        assert!(!capabilities.folder_picker);
        // StoreKit where the build has the account service, nothing where it has none; Paddle never.
        let expected = if crate::billing::service().is_some() { Purchase::AppStore } else { Purchase::None };
        assert_eq!(capabilities.purchase, expected);
        assert_eq!(purchase(true), expected);
        assert!(!sells_with_paddle());
    }

    #[cfg(not(any(appstore, macstore)))]
    #[test]
    fn a_build_outside_the_app_store_says_so() {
        assert!(!AppInfo::current().capabilities.app_store);
    }

    /// The direct-download Mac build, Windows, Linux and Android: no iCloud sync, so the interface
    /// never asks for its commands, which those builds do not have.
    #[cfg(not(appstore))]
    #[test]
    fn only_an_app_store_build_has_icloud_sync() {
        assert!(!AppInfo::current().capabilities.icloud_sync);
        assert!(!script(&AppInfo::current()).contains(r#""icloud_sync":true"#));
    }

    #[test]
    fn the_script_defines_the_object_once() {
        let script = script(&AppInfo::current());
        assert!(script.starts_with("Object.defineProperty(window, '__KOONA__'"), "{script}");
        assert!(script.contains(r#""platform":"desktop""#), "{script}");
        let updates = if cfg!(macstore) { r#""updates":"store""# } else { r#""updates":"self""# };
        assert!(script.contains(updates), "{script}");
        assert!(script.contains(r#""file_manager":true"#), "{script}");
    }
}
