fn main() {
    // The icons are embedded at build time (EXE resource here, window and taskbar icon by
    // generate_context!); without this, replaced icons stay old until `cargo clean`.
    println!("cargo:rerun-if-changed=icons");
    feedback_url_from_dotenv();
    // Supporter (NP-066, billing.rs): the accounts project and Paddle's environment, under the
    // names Supabase's and Paddle's dashboards give them in `.env`.
    forward_from_dotenv("KOONAPIN_ACCOUNT_URL", "SUPABASE_URL");
    forward_from_dotenv("KOONAPIN_ACCOUNT_KEY", "SUPABASE_PUBLISHABLE_KEY");
    forward_from_dotenv("KOONAPIN_PADDLE_ENV", "PADDLE_ENVIRONMENT");
    // Sync (Р-68, commercial/sync): the relay, `wss://…/v1/sync`.
    forward_from_dotenv("KOONAPIN_SYNC_URL", "KOONAPIN_SYNC_URL");
    collation_version();
    play();
    appstore();
    macstore();
    tauri_build::build()
}

/// `cfg(appstore)`: an App Store build, the feature `store-appstore` on iOS or macOS (the Mac App
/// Store build, which is also `cfg(macstore)`). StoreKit's plugin and the commands of
/// billing/appstore.rs exist only there; the feature means nothing elsewhere.
fn appstore() {
    println!("cargo:rustc-check-cfg=cfg(appstore)");
    let apple = std::env::var("CARGO_CFG_TARGET_OS").is_ok_and(|os| os == "ios" || os == "macos");
    if apple && std::env::var_os("CARGO_FEATURE_STORE_APPSTORE").is_some() {
        println!("cargo:rustc-cfg=appstore");
    }
}

/// `cfg(macstore)`: the Mac App Store build, the feature `store-appstore` on macOS. It runs in the App
/// Sandbox and the store updates it, so it has no updater, registers no native messaging host for
/// Chrome, Edge or Firefox, offers no MCP server, and talks to its Safari extension through the App
/// Group's container (docs/macos-test.md, «Mac App Store»).
fn macstore() {
    println!("cargo:rustc-check-cfg=cfg(macstore)");
    let macos = std::env::var("CARGO_CFG_TARGET_OS").is_ok_and(|os| os == "macos");
    if macos && std::env::var_os("CARGO_FEATURE_STORE_APPSTORE").is_some() {
        println!("cargo:rustc-cfg=macstore");
        // StoreKit's bridge is Swift (commercial/koona-appstore): where the linker names the Swift
        // runtime by `@rpath` (a deployment target below macOS 12), the system's copy is found here.
        // A plugin's build script cannot add it to the app's own link.
        println!("cargo:rustc-link-arg=-Wl,-rpath,/usr/lib/swift");
    } else if macos && std::env::var("PROFILE").is_ok_and(|profile| profile != "release") {
        // A Mac's tests link iCloud sync's transport with its in-process stand-in for CloudKit, which
        // is Swift (the dev-dependency on commercial/koona-icloud): the same path for the same
        // reason. Debug builds only, so no shipped binary outside the App Store changes.
        println!("cargo:rustc-link-arg=-Wl,-rpath,/usr/lib/swift");
    }
}

/// `cfg(play)`: the Google Play build (NP-154), the feature `store-play` on Android. Play Billing's
/// plugin and the commands that use it exist only there; the feature means nothing elsewhere.
fn play() {
    println!("cargo:rustc-check-cfg=cfg(play)");
    let android = std::env::var("CARGO_CFG_TARGET_OS").is_ok_and(|os| os == "android");
    if android && std::env::var_os("CARGO_FEATURE_STORE_PLAY").is_some() {
        println!("cargo:rustc-cfg=play");
    }
}

/// `name` for `option_env!`, from the environment or `.env` under `name` or `source`.
fn forward_from_dotenv(name: &str, source: &str) {
    println!("cargo:rerun-if-env-changed={name}");
    println!("cargo:rerun-if-env-changed={source}");
    println!("cargo:rerun-if-changed=../.env");
    let text = std::fs::read_to_string("../.env").unwrap_or_default();
    let value = std::env::var(name)
        .ok()
        .or_else(|| std::env::var(source).ok())
        .or_else(|| dotenv_value(&text, name))
        .or_else(|| dotenv_value(&text, source));
    if let Some(value) = value.filter(|v| !v.is_empty()) {
        println!("cargo:rustc-env={name}={value}");
    }
}

/// The version of the collation data the sort keys are made with (NP-114, `sorting.rs`): new
/// CLDR data may order some strings otherwise, and keys of two versions must not mix. Read from
/// Cargo.lock, so an update of the crate rewrites the keys without anyone remembering to.
fn collation_version() {
    println!("cargo:rerun-if-changed=Cargo.lock");
    let lock = std::fs::read_to_string("Cargo.lock").unwrap_or_default();
    let mut package = "";
    let mut version = "unknown";
    for line in lock.lines().map(str::trim) {
        if let Some(name) = line.strip_prefix("name = ") {
            package = name;
        } else if let (r#""icu_collator_data""#, Some(found)) = (package, line.strip_prefix("version = ")) {
            version = found.trim_matches('"');
            break;
        }
    }
    println!("cargo:rustc-env=KOONAPIN_COLLATION_DATA={version}");
}

/// The feedback address (`option_env!` in feedback.rs, NP-088) from `.env` in the repository
/// root when the environment does not set it, so `bun run tauri build`, `tauri dev` and
/// `cargo build` get it just like `bun run build:installer`. The environment wins.
fn feedback_url_from_dotenv() {
    const NAME: &str = "KOONAPIN_FEEDBACK_URL";
    println!("cargo:rerun-if-env-changed={NAME}");
    // Watched even while missing, so a new .env is noticed by the next build.
    println!("cargo:rerun-if-changed=../.env");
    if std::env::var_os(NAME).is_some() {
        return;
    }
    let Ok(text) = std::fs::read_to_string("../.env") else {
        return;
    };
    if let Some(value) = dotenv_value(&text, NAME) {
        println!("cargo:rustc-env={NAME}={value}");
    }
}

/// `KEY=VALUE` as process.loadEnvFile of the scripts reads it (checked on Node 26 and
/// Bun 1.4): comments, an optional `export `, quotes around the value, an unquoted value
/// ends at its first `#`, the last line of a name wins.
fn dotenv_value(text: &str, name: &str) -> Option<String> {
    text.lines().rev().find_map(|line| {
        let line = line.trim();
        let line = line.strip_prefix("export ").unwrap_or(line);
        let (key, value) = line.split_once('=')?;
        if key.trim() != name {
            return None;
        }
        let value = value.trim();
        let quoted = value.len() >= 2
            && (value.starts_with('"') && value.ends_with('"')
                || value.starts_with('\'') && value.ends_with('\''));
        let value = if quoted {
            &value[1..value.len() - 1]
        } else {
            value.split('#').next().unwrap_or("").trim()
        };
        (!value.is_empty()).then(|| value.to_string())
    })
}
