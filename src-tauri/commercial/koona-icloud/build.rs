// Koona Pin Commercial License (LICENSE-COMMERCIAL.md, see NOTICE.md in `commercial`).
//
// No command the page may call: the app's Rust side drives the engine itself.
const COMMANDS: &[&str] = &[];

fn main() {
    // On iOS Tauri's plugin build compiles the Swift package in `ios` (the engine and the plugin).
    tauri_plugin::Builder::new(COMMANDS).ios_path("ios").build();
    if std::env::var("CARGO_CFG_TARGET_OS").is_ok_and(|os| os == "macos") {
        macos_bridge();
    }
}

/// The Mac App Store build's engine: the Swift files the iPhone's package uses, compiled by `swiftc`
/// into a static library this crate links, as koona-appstore's build script compiles StoreKit's.
/// With the feature `fake` (the crate's own tests only) the fake engine is compiled in as well.
fn macos_bridge() {
    use std::path::PathBuf;
    use std::process::Command;

    // Real files in the iPhone's package, the one place they are kept: a Swift package takes no source
    // from outside its folder, and a link into `swift/` is a text file in a checkout without symlinks.
    const SOURCES: [&str; 2] = ["ios/Sources/KoonaICloudBridge.swift", "ios/Sources/KoonaICloudEngine.swift"];
    const FAKE: &str = "swift/KoonaICloudFake.swift";
    for source in SOURCES.iter().chain([&FAKE]) {
        println!("cargo:rerun-if-changed={source}");
    }
    println!("cargo:rerun-if-env-changed=MACOSX_DEPLOYMENT_TARGET");
    // Another Xcode or SDK is another compiler and other link paths.
    println!("cargo:rerun-if-env-changed=DEVELOPER_DIR");
    println!("cargo:rerun-if-env-changed=SDKROOT");
    let fake = std::env::var_os("CARGO_FEATURE_FAKE").is_some();
    let out = PathBuf::from(std::env::var_os("OUT_DIR").expect("OUT_DIR"));
    let arch = match std::env::var("CARGO_CFG_TARGET_ARCH").expect("CARGO_CFG_TARGET_ARCH").as_str() {
        "aarch64" => "arm64",
        "x86_64" => "x86_64",
        other => panic!("no iCloud bridge for {other}"),
    };
    // macOS 15 is iCloud sync's minimum and the app's (tauri.macos-release.conf.json); CKSyncEngine
    // itself is macOS 14's. A lower target in the environment (Rust's default is 11.0) is raised.
    let minimum = std::env::var("MACOSX_DEPLOYMENT_TARGET")
        .ok()
        .filter(|v| v.split('.').next().and_then(|major| major.parse::<u32>().ok()).is_some_and(|major| major >= 15))
        .unwrap_or_else(|| "15.0".into());
    let sdk = output("xcrun", &["--sdk", "macosx", "--show-sdk-path"]);
    let mut swiftc = Command::new("xcrun");
    swiftc
        .args(["swiftc", "-swift-version", "5", "-parse-as-library", "-emit-library", "-static", "-O"])
        .args(["-module-name", "KoonaICloud", "-target", &format!("{arch}-apple-macos{minimum}"), "-sdk", &sdk])
        .arg("-o")
        .arg(out.join("libkoona_icloud.a"))
        .args(SOURCES);
    if fake {
        swiftc.args(["-D", "KOONA_ICLOUD_FAKE", FAKE]);
    }
    let status = swiftc.status().expect("xcrun swiftc runs (Xcode or its command line tools)");
    assert!(status.success(), "swiftc could not compile the iCloud bridge");
    println!("cargo:rustc-link-search=native={}", out.display());
    println!("cargo:rustc-link-lib=static=koona_icloud");
    println!("cargo:rustc-link-lib=framework=CloudKit");
    println!("cargo:rustc-link-lib=framework=Foundation");
    // The Swift runtime is the system's: its import libraries are in the SDK, the toolchain's folder
    // has the static compatibility pieces swiftc may ask for.
    println!("cargo:rustc-link-search=native={sdk}/usr/lib/swift");
    let swiftc = PathBuf::from(output("xcrun", &["--find", "swiftc"]));
    if let Some(toolchain) = swiftc.parent().and_then(|bin| bin.parent()) {
        println!("cargo:rustc-link-search=native={}", toolchain.join("lib/swift/macosx").display());
    }
    // For this crate's own tests; the app adds the same to its link (its build.rs, `macstore`).
    println!("cargo:rustc-link-arg=-Wl,-rpath,/usr/lib/swift");
}

fn output(program: &str, args: &[&str]) -> String {
    let output = std::process::Command::new(program).args(args).output().unwrap_or_else(|error| panic!("{program} runs: {error}"));
    assert!(output.status.success(), "{program} {args:?} failed");
    String::from_utf8_lossy(&output.stdout).trim().to_string()
}
