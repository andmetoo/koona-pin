//! What every request of the app is built on: one TLS setup, so no client chooses its own.
//!
//! reqwest 0.13 trusts the system's certificate store unless told otherwise. The app trusts what it
//! always has, Mozilla's roots built in (`webpki-roots`): the same sites open on every system, Android
//! needs no verifier set up in Kotlin, and a root somebody added to the computer reads none of the
//! app's traffic. The other side of it: a network whose proxy or antivirus re-signs HTTPS with a
//! certificate of its own is refused.

use std::sync::{Arc, OnceLock};

/// Where every `reqwest::Client` starts. A client made without it panics when it is built: reqwest
/// comes without a crypto provider (`rustls-no-provider`), so aws-lc's C stays out of the builds.
pub fn builder() -> reqwest::ClientBuilder {
    static TLS: OnceLock<rustls::ClientConfig> = OnceLock::new();
    reqwest::Client::builder().tls_backend_preconfigured(TLS.get_or_init(tls).clone())
}

/// rustls with ring, as reqwest 0.12 set it up: TLS 1.2 and 1.3, HTTP/1.1. The ring provider is
/// deprecated since rustls 0.23.48 for having no post-quantum key exchange; it stays while Tauri's
/// updater and the sync relay's client are on it too.
#[allow(deprecated)]
fn tls() -> rustls::ClientConfig {
    let mut roots = rustls::RootCertStore::empty();
    roots.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
    let mut config = rustls::ClientConfig::builder_with_provider(Arc::new(rustls::crypto::ring::default_provider()))
        .with_safe_default_protocol_versions()
        .expect("ring supports the default TLS versions")
        .with_root_certificates(roots)
        .with_no_client_auth();
    // A ready-made config is taken as it is: reqwest names the protocol only in its own.
    config.alpn_protocols = vec![b"http/1.1".to_vec()];
    config
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    #[test]
    fn a_client_is_built_with_the_apps_own_tls() {
        super::builder().build().unwrap();
        assert_eq!(super::tls().alpn_protocols, [b"http/1.1".to_vec()]);
    }

    /// `Client::new`, `Client::builder` and `reqwest::get` compile and then panic where they run.
    #[test]
    fn every_client_starts_from_the_builder_here() {
        fn check(folder: &Path, found: &mut Vec<String>) {
            for entry in std::fs::read_dir(folder).unwrap() {
                let path = entry.unwrap().path();
                if path.is_dir() {
                    check(&path, found);
                } else if path.extension().is_some_and(|e| e == "rs") && !path.ends_with("src/http.rs") {
                    let text = std::fs::read_to_string(&path).unwrap();
                    let own = ["reqwest::Client::new(", "reqwest::Client::builder(", "reqwest::ClientBuilder::new(", "reqwest::get("];
                    found.extend(text.lines().filter(|line| own.iter().any(|call| line.contains(call))).map(|line| format!("{}: {}", path.display(), line.trim())));
                }
            }
        }
        let root = Path::new(env!("CARGO_MANIFEST_DIR"));
        let mut found = Vec::new();
        for folder in ["src", "tests", "examples"] {
            check(&root.join(folder), &mut found);
        }
        assert!(found.is_empty(), "use crate::http::builder(): {found:#?}");
    }
}
