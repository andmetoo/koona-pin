// Koona Pin Commercial License (LICENSE-COMMERCIAL.md, see NOTICE.md in `commercial`).
//
// No command the page may call: the app's Rust side (billing/appstore.rs) runs the Swift commands
// itself, so the purchase secret and the signed transactions never pass through the page.
const COMMANDS: &[&str] = &[];

fn main() {
    tauri_plugin::Builder::new(COMMANDS).ios_path("ios").build();
    let macos = std::env::var("CARGO_CFG_TARGET_OS").is_ok_and(|os| os == "macos");
    if macos && std::env::var_os("CARGO_FEATURE_MACOS").is_some() {
        macos_bridge();
    }
}

/// The Mac App Store build's StoreKit (the feature `macos`, on macOS only): the StoreKit logic the
/// iPhone's plugin uses and the C interface over it (macos/KoonaAppStoreMac.swift), compiled by
/// `swiftc` into a static library this crate links. Xcode's own compiler, as the app's build script
/// uses for the Safari extension; no Swift package and no crate in between.
fn macos_bridge() {
    use std::path::PathBuf;
    use std::process::Command;

    const SOURCES: [&str; 2] = ["ios/Sources/KoonaStore.swift", "macos/KoonaAppStoreMac.swift"];
    for source in SOURCES {
        println!("cargo:rerun-if-changed={source}");
    }
    println!("cargo:rerun-if-env-changed=MACOSX_DEPLOYMENT_TARGET");
    // Another Xcode or SDK is another compiler and other link paths.
    println!("cargo:rerun-if-env-changed=DEVELOPER_DIR");
    println!("cargo:rerun-if-env-changed=SDKROOT");
    let out = PathBuf::from(std::env::var_os("OUT_DIR").expect("OUT_DIR"));
    let arch = match std::env::var("CARGO_CFG_TARGET_ARCH").expect("CARGO_CFG_TARGET_ARCH").as_str() {
        "aarch64" => "arm64",
        "x86_64" => "x86_64",
        other => panic!("no Mac App Store bridge for {other}"),
    };
    // StoreKit 2 is macOS 12's; the app's own minimum is higher (tauri.macos-release.conf.json).
    // A lower target in the environment (Rust's own default is 11.0) would not compile StoreKit 2.
    let minimum = std::env::var("MACOSX_DEPLOYMENT_TARGET")
        .ok()
        .filter(|v| v.split('.').next().and_then(|major| major.parse::<u32>().ok()).is_some_and(|major| major >= 12))
        .unwrap_or_else(|| "12.0".into());
    let sdk = output("xcrun", &["--sdk", "macosx", "--show-sdk-path"]);
    let status = Command::new("xcrun")
        .args(["swiftc", "-swift-version", "5", "-parse-as-library", "-emit-library", "-static", "-O"])
        .args(["-module-name", "KoonaAppStoreMac", "-target", &format!("{arch}-apple-macos{minimum}"), "-sdk", &sdk])
        .arg("-o")
        .arg(out.join("libkoona_appstore_mac.a"))
        .args(SOURCES)
        .status()
        .expect("xcrun swiftc runs (Xcode or its command line tools)");
    assert!(status.success(), "swiftc could not compile the Mac App Store bridge");
    println!("cargo:rustc-link-search=native={}", out.display());
    println!("cargo:rustc-link-lib=static=koona_appstore_mac");
    println!("cargo:rustc-link-lib=framework=StoreKit");
    println!("cargo:rustc-link-lib=framework=AppKit");
    // The Swift runtime is the system's (macOS 12 has concurrency built in): its import libraries
    // are in the SDK, the toolchain's folder has the static compatibility pieces swiftc may ask for.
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
