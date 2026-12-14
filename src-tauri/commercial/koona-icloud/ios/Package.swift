// swift-tools-version:5.9
// Koona Pin Commercial License (LICENSE-COMMERCIAL.md, see NOTICE.md in `commercial`).

import PackageDescription

// The iPhone's side of iCloud sync: the engine and its C interface the Mac build compiles too
// (`Sources/KoonaICloudBridge.swift` and `Sources/KoonaICloudEngine.swift`, which the Mac's `build.rs`
// compiles from here, so both platforms build one source), and the Tauri plugin that brings them into
// the app. The fake engine is not here: it exists only in the crate's tests on a Mac.
let package = Package(
  name: "tauri-plugin-koona-icloud",
  platforms: [
    // iCloud sync's minimum (CKSyncEngine itself is iOS 17's); the app's own is the same.
    .iOS("18.0")
  ],
  products: [
    .library(
      name: "tauri-plugin-koona-icloud",
      type: .static,
      targets: ["tauri-plugin-koona-icloud"])
  ],
  dependencies: [
    .package(name: "Tauri", path: "../.tauri/tauri-api")
  ],
  targets: [
    .target(
      name: "tauri-plugin-koona-icloud",
      dependencies: [
        .byName(name: "Tauri")
      ],
      path: "Sources",
      linkerSettings: [.linkedFramework("CloudKit")])
  ]
)
