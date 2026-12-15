//! Koona Pin Commercial License (LICENSE-COMMERCIAL.md, see NOTICE.md in `commercial`).
//!
//! iCloud sync's transport, in the App Store builds only: the app's feature `store-appstore`
//! brings this crate in on iOS and macOS, so no other build links CloudKit. A binary without the
//! iCloud entitlement that touches `CKContainer` is killed, so the Developer ID and development
//! builds must never link it or reach it.
//!
//! The Swift side (`ios/Sources/`) is one CKSyncEngine per library zone behind a C interface; `bridge` is
//! its Rust side, typed commands and events with no business logic. A Mac compiles the Swift with
//! `build.rs`; an iPhone through Tauri's plugin build (`ios/Package.swift`). On top of it,
//! `driver` joins the transport to the sync engine (`koona-sync`). README.md writes down both
//! interfaces: the bridge's for the driver, and the driver's for the app.

pub mod bridge;
// The driver on top of the bridge: what a record holds (`codec`), the library's zone (`zone`),
// and the layer between the sync engine and the transport (`driver`).
pub mod codec;
#[cfg(any(target_os = "macos", target_os = "ios"))]
pub mod driver;
pub mod zone;
// CloudKit's silent pushes, taken from the app delegate on an iPhone and handed to the app.
pub mod push;

pub use bridge::*;

use tauri::plugin::{Builder, TauriPlugin};
use tauri::Runtime;

#[cfg(target_os = "ios")]
tauri::ios_plugin_binding!(init_plugin_koona_icloud);

/// The plugin. It has no command: on an iPhone it brings the Swift engine into the app and takes
/// the app delegate's CloudKit pushes ([`push`]); the app's Rust side drives the engine through
/// [`bridge`].
pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("koona-icloud")
        .setup(|_app, _api| {
            #[cfg(target_os = "ios")]
            {
                // Here, before `UIApplicationMain` makes the app delegate: Tauri sets plugins up
                // while it builds the app, after tao declared the delegate's class.
                push::install();
                _api.register_ios_plugin(init_plugin_koona_icloud)?;
            }
            Ok(())
        })
        .build()
}
