# Commercial code

The files in this folder are Commercial Software under the [Koona Pin Commercial License](../../LICENSE-COMMERCIAL.md), not the GPL. See [LICENSING.md](../../LICENSING.md).

You may read them and prepare contributions under the development permission in that license. Running them in production needs an active Supporter subscription.

- `koona-play/` — Supporter through Google Play Billing in the Play build (NP-154): the Tauri plugin and its Kotlin part over Play Billing Library 9.1.0, compiled only with the app's feature `store-play` on Android.
- `koona-appstore/` — Supporter through the App Store in the App Store builds: the Tauri plugin and its Swift part over StoreKit 2, compiled only with the app's feature `store-appstore` on iOS and macOS. `ios/Sources/KoonaStore.swift` is the StoreKit logic both share; `ios/Sources/KoonaAppStorePlugin.swift` is the iPhone's plugin over it; `macos/KoonaAppStoreMac.swift` and `src/macos.rs` are the Mac App Store build's side, a C interface compiled by the crate's `build.rs`. `Supporter.storekit` beside the Xcode project is its StoreKit configuration for the Simulator's debug runs.
- `koona-icloud/` — iCloud sync's transport in the App Store builds: one CKSyncEngine per library zone in Swift behind a C interface, and its Rust bridge, compiled only with the app's feature `store-appstore` on iOS and macOS. `swift/KoonaICloudFake.swift` is CloudKit's contract in process for the crate's tests only.
- `koona-sync/` — the sync engine: changes by field, hybrid logical clocks, version vectors, end-to-end encryption and the device protocol. `koona-sync/src/schema11.sql` makes the Reading fields (Р-69) synced changes; the columns themselves are the app's schema (GPL). `koona-sync/src/schema12.sql` does the same for the site's name (`site_name`).
