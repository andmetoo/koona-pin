// Koona Pin Commercial License (LICENSE-COMMERCIAL.md, see NOTICE.md in `commercial`).

import SwiftRs
import Tauri
import UIKit
import WebKit

// iCloud sync on iOS: the plugin only brings the engine into the app. The app's Rust side calls the
// engine through the C interface (`koona_icloud_call`, KoonaICloudBridge.swift), never the page, so
// the plugin has no command.
class KoonaICloudPlugin: Plugin {}

@_cdecl("init_plugin_koona_icloud")
func initPlugin() -> Plugin {
  return KoonaICloudPlugin()
}
