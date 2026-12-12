// Two commands, the page's haptics (src/platform/haptics.ts) and native share sheet (src/platform/share.ts).
// The rest goes through the bridge script (src/bridge.js) or Rust-internal mobile plugin calls (`readContentUri`).
const COMMANDS: &[&str] = &["haptic", "share"];

fn main() {
    tauri_plugin::Builder::new(COMMANDS)
        .android_path("android")
        .ios_path("ios")
        .build();
}
