//! Lists opened from outside the window (NP-139, NP-142): a `.kpin` file given
//! to the app by a double-click or Open With, and a `koonapin://import?url=…`
//! link from a page. They arrive as arguments of the first start, as arguments
//! of a second start (the single-instance callback) or, on macOS, as
//! `RunEvent::Opened`; every one goes through [`parse`] into one buffer.
//!
//! Nothing is read or downloaded here: the interface takes the request with
//! `take_pending_opens` and asks the person first. A page can fire the link at
//! any time, so only one request waits; later ones are dropped until the
//! interface has taken it.

use serde::Serialize;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager};
use ts_rs::TS;
use url::Url;

/// The event that tells the interface a request is waiting; it then calls
/// `take_pending_opens`. The payload is empty: the buffer is the one source.
pub const OPEN_REQUEST_EVENT: &str = "open-request";

/// The link's scheme, registered for macOS and Windows by the deep-link plugin
/// and on Linux by `koonapin.desktop`.
pub const SCHEME: &str = "koonapin";

/// Longer arguments are not a link anyone would publish.
const MAX_LINK: usize = 4096;
/// Maximum uncompressed size of an inline `koonapin://import?pack=1....` payload.
const MAX_PACK_BYTES: usize = 256 * 1024;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(tag = "kind", rename_all = "kebab-case")]
#[ts(export)]
pub enum OpenRequest {
    /// An existing `.kpin` file, by its absolute path.
    KpinPath { path: String },
    /// The `https` address of a list from `koonapin://import?url=…`.
    KpinUrl { url: String },
    /// Decompressed `.kpin` JSON payload from `koonapin://import?pack=1.…`.
    KpinPack { text: String },
}

/// The one request waiting for the interface, and whether the interface has
/// a list dialog open (or a list waiting for it), as it says with `set_list_open`.
#[derive(Default)]
pub struct PendingOpens(Mutex<Option<OpenRequest>>, AtomicBool);

impl PendingOpens {
    /// Keeps the request unless one already waits; `true` when kept.
    pub fn offer(&self, request: OpenRequest) -> bool {
        let mut pending = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if pending.is_some() {
            return false;
        }
        *pending = Some(request);
        true
    }

    pub fn take(&self) -> Option<OpenRequest> {
        self.0.lock().unwrap_or_else(|e| e.into_inner()).take()
    }

    /// The interface has a list of its own: a new one is refused there.
    pub fn list_open(&self) -> bool {
        self.1.load(Ordering::Relaxed)
    }

    /// Offers the request for the interface; `true` only when it gets a dialog of its own, so
    /// the window comes forward for it. One the interface refuses is still handed over, for the
    /// interface to say so.
    pub fn hand_over(&self, request: OpenRequest) -> bool {
        let open = self.list_open();
        self.offer(request) && !open
    }
}

/// One link or opened URL parsed as a shareable list request (`koonapin://` or `addme.dev`),
/// without reading the local filesystem.
pub fn parse_link(arg: &str) -> Option<OpenRequest> {
    let arg = arg.trim();
    if arg.is_empty() || arg.starts_with('-') || arg.len() > MAX_LINK {
        return None;
    }
    if starts_with_ignore_case(arg, &format!("{SCHEME}:")) {
        return import_link(arg);
    }
    let url = Url::parse(arg).ok()?;
    if url.scheme() != "https" || !url.username().is_empty() || url.password().is_some() || url.port().is_some() {
        return None;
    }
    let host = url.host_str()?.to_ascii_lowercase();
    if !matches!(host.as_str(), "addme.dev" | "www.addme.dev") {
        return None;
    }
    if matches!(url.path(), "/pin/open" | "/pin/open/") {
        let mut urls = Vec::new();
        let mut packs = Vec::new();
        for (key, value) in url.query_pairs() {
            if key == "url" {
                urls.push(value.into_owned());
            } else if key == "pack" {
                packs.push(value.into_owned());
            }
        }
        if let Some(frag) = url.fragment() {
            let frag_packs: Vec<String> = url::form_urlencoded::parse(frag.as_bytes())
                .filter_map(|(k, v)| (k == "pack").then(|| v.into_owned()))
                .collect();
            if urls.is_empty() && packs.is_empty() && frag_packs.len() == 1 {
                return decode_pack(&frag_packs[0]).map(|text| OpenRequest::KpinPack { text });
            }
            return None;
        }
        return match (urls.as_slice(), packs.as_slice()) {
            ([value], []) => {
                let target = Url::parse(value.trim()).ok()?;
                normalize_list_url(&target).map(|url| OpenRequest::KpinUrl { url })
            }
            ([], [packed]) => decode_pack(packed).map(|text| OpenRequest::KpinPack { text }),
            _ => None,
        };
    }
    if url.fragment().is_some() {
        return None;
    }
    if let Some(slug) = url.path().strip_prefix("/p/") {
        if !slug.is_empty() && !slug.contains('/') {
            return normalize_list_url(&url).map(|url| OpenRequest::KpinUrl { url });
        }
    }
    None
}

/// One argument or opened URL as a request, or `None` for anything else.
/// `cwd` resolves a relative path given on a command line.
pub fn parse(arg: &str, cwd: &Path) -> Option<OpenRequest> {
    let arg = arg.trim();
    // An option of the app (`--autostart`, `--activation-token=…`) or of WebView2 is never a file
    // or a link, whatever follows.
    if arg.is_empty() || arg.starts_with('-') || arg.len() > MAX_LINK {
        return None;
    }
    if let Some(request) = parse_link(arg) {
        return Some(request);
    }
    // Linux file managers pass `%U` as `file://` addresses, macOS opens files that way.
    let path = if starts_with_ignore_case(arg, "file:") {
        let url = Url::parse(arg).ok()?;
        // An encoded slash or NUL would be decoded into the path and name another file than the
        // address shows. `to_file_path` refuses a host other than `localhost` on Unix.
        let path = url.path().to_ascii_lowercase();
        if path.contains("%2f") || path.contains("%5c") || path.contains("%00") {
            return None;
        }
        url.to_file_path().ok()?
    } else if arg.contains("://") {
        return None;
    } else {
        cwd.join(arg)
    };
    kpin_file(&path).map(|path| OpenRequest::KpinPath { path })
}

/// The first acceptable request among command-line arguments; the program itself is skipped.
pub fn from_args<I, S>(args: I, cwd: &Path) -> Option<OpenRequest>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    args.into_iter().skip(1).find_map(|arg| parse(arg.as_ref(), cwd))
}

fn starts_with_ignore_case(text: &str, prefix: &str) -> bool {
    text.len() >= prefix.len() && text.as_bytes()[..prefix.len()].eq_ignore_ascii_case(prefix.as_bytes())
}

/// Validates an external `.kpin` list URL and normalizes known `addme.dev` links:
/// - `https://[www.]addme.dev/pin/open?url=<https-url>` unwraps the inner target once;
/// - `https://[www.]addme.dev/p/<slug>` rewrites to `https://addme.dev/p/<slug>.kpin`.
pub(crate) fn normalize_list_url(target: &Url) -> Option<String> {
    let direct_valid = |u: &Url| {
        u.scheme() == "https"
            && u.host_str().is_some_and(|host| !host.is_empty())
            && u.username().is_empty()
            && u.password().is_none()
            && u.fragment().is_none()
    };
    if !direct_valid(target) {
        return None;
    }
    let host = target.host_str()?.to_ascii_lowercase();
    let mut resolved = target.clone();
    if matches!(host.as_str(), "addme.dev" | "www.addme.dev")
        && matches!(target.path(), "/pin/open" | "/pin/open/")
    {
        if target.port().is_some() {
            return None;
        }
        let mut urls = Vec::new();
        let mut packs = Vec::new();
        for (k, v) in target.query_pairs() {
            if k == "url" {
                urls.push(v.into_owned());
            } else if k == "pack" {
                packs.push(v.into_owned());
            }
        }
        if urls.len() != 1 || !packs.is_empty() {
            return None;
        }
        let parsed = Url::parse(urls[0].trim()).ok()?;
        if !direct_valid(&parsed) {
            return None;
        }
        resolved = parsed;
    }
    let resolved_host = resolved.host_str()?.to_ascii_lowercase();
    if matches!(resolved_host.as_str(), "addme.dev" | "www.addme.dev") {
        if resolved.port().is_some() {
            return None;
        }
        let slug = resolved.path().strip_prefix("/p/")?;
        if slug.is_empty() || slug.contains('/') {
            return None;
        }
        let normalized_slug = if slug.to_ascii_lowercase().ends_with(".kpin") {
            slug.to_owned()
        } else {
            format!("{slug}.kpin")
        };
        let mut rewritten = Url::parse(&format!("https://addme.dev/p/{normalized_slug}")).ok()?;
        rewritten.set_query(resolved.query());
        return Some(rewritten.to_string());
    }
    Some(resolved.to_string())
}

/// Decodes a `1.<base64url>` raw-deflate payload with a hard 256 KiB decompression cap.
fn decode_pack(raw: &str) -> Option<String> {
    use base64::Engine;
    use std::io::Read;
    let body = raw.trim().strip_prefix("1.")?;
    if body.is_empty() || body.contains('=') {
        return None;
    }
    let compressed = base64::engine::general_purpose::URL_SAFE_NO_PAD.decode(body).ok()?;
    let mut decoder = flate2::read::DeflateDecoder::new(compressed.as_slice()).take(MAX_PACK_BYTES as u64 + 1);
    let mut out = Vec::new();
    decoder.read_to_end(&mut out).ok()?;
    if out.len() > MAX_PACK_BYTES || out.is_empty() {
        return None;
    }
    String::from_utf8(out).ok()
}

/// `koonapin://import?url=https://…` or `koonapin://import?pack=1.…`: a trailing slash after `import`
/// is forgiven (some launchers add one); duplicate keys, mixing `url` and `pack`, credentials,
/// ports, fragments, or oversized payloads are refused.
fn import_link(arg: &str) -> Option<OpenRequest> {
    let link = Url::parse(arg).ok()?;
    if link.scheme() != SCHEME || !link.host_str()?.eq_ignore_ascii_case("import") {
        return None;
    }
    // `import` alone: no user name, password or port on the link itself.
    if !link.username().is_empty() || link.password().is_some() || link.port().is_some() {
        return None;
    }
    if !matches!(link.path(), "" | "/") || link.fragment().is_some() {
        return None;
    }
    let mut urls = Vec::new();
    let mut packs = Vec::new();
    for (key, value) in link.query_pairs() {
        if key == "url" {
            urls.push(value.into_owned());
        } else if key == "pack" {
            packs.push(value.into_owned());
        }
    }
    match (urls.as_slice(), packs.as_slice()) {
        ([value], []) => {
            let target = Url::parse(value.trim()).ok()?;
            normalize_list_url(&target).map(|url| OpenRequest::KpinUrl { url })
        }
        ([], [packed]) => decode_pack(packed).map(|text| OpenRequest::KpinPack { text }),
        _ => None,
    }
}

fn is_kpin(path: &Path) -> bool {
    path.extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| ext.eq_ignore_ascii_case("kpin"))
}

/// An existing regular file whose name ends in `.kpin`, as an absolute path. A link is followed
/// and its target checked the same way: a `.kpin` link to another file is refused.
pub(crate) fn kpin_file(path: &Path) -> Option<String> {
    if !is_kpin(path) {
        return None;
    }
    let path: PathBuf = std::fs::canonicalize(path).ok()?;
    if !is_kpin(&path) || !std::fs::metadata(&path).ok()?.is_file() {
        return None;
    }
    path.to_str().map(str::to_owned)
}

/// Keeps the request unless one waits, and tells the interface either way: taking from an empty
/// buffer is harmless, and a request kept while no one listened is not stranded. An interface that
/// is not loaded yet takes it with `take_pending_opens` when it starts. `true` when kept for a
/// dialog of its own: one that the interface will refuse, because its list dialog is open, is
/// handed over (the interface says it is refused) but is `false`, so the window is not brought
/// forward for it.
pub fn keep(app: &AppHandle, request: OpenRequest) -> bool {
    let Some(pending) = app.try_state::<PendingOpens>() else {
        return false;
    };
    let kept = pending.hand_over(request);
    let _ = app.emit(OPEN_REQUEST_EVENT, ());
    kept
}

/// The arguments of a second start: `Some(kept)` when they named a file or a link.
pub fn keep_args(app: &AppHandle, args: &[String], cwd: &Path) -> Option<bool> {
    from_args(args, cwd).map(|request| keep(app, request))
}

/// The interface tells whether its list dialog is open or a list waits for it (NP-138).
#[tauri::command]
pub fn set_list_open(pending: tauri::State<'_, PendingOpens>, open: bool) {
    pending.1.store(open, Ordering::Relaxed);
}

/// The request waiting since the start or the last event, if any; taking it frees the buffer.
#[tauri::command]
pub fn take_pending_opens(pending: tauri::State<'_, PendingOpens>) -> Option<OpenRequest> {
    pending.take()
}

/// Delivers a `koonapin://` or `https://addme.dev/` link opened via mobile deep linking.
/// Returns `true` when accepted into `PendingOpens`, `false` if invalid or busy.
#[tauri::command]
pub fn receive_open_link(app: AppHandle, url: String) -> bool {
    let Some(request) = parse_link(&url) else {
        return false;
    };
    keep(&app, request)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("koonapin-open-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn url(arg: &str) -> Option<String> {
        match parse(arg, Path::new("/")) {
            Some(OpenRequest::KpinUrl { url }) => Some(url),
            Some(other) => panic!("not a link: {other:?}"),
            None => None,
        }
    }

    /// `one-click.json` of the format's public conformance suite (`docs/kpin/conformance`).
    #[test]
    fn links_are_taken_as_the_conformance_suite_says() {
        use crate::lists::conformance;
        for v in conformance::vectors("one-click.json") {
            let link = conformance::padded(v["link"].as_str().unwrap(), &v["pad"]);
            match v["ok"].as_bool() {
                Some(ok) => assert_eq!(url(&link).is_some(), ok, "{v}"),
                None => assert_eq!(url(&link).as_deref(), v["url"].as_str(), "{v}"),
            }
        }
    }

    #[test]
    fn accepts_an_import_link_with_an_https_list() {
        assert_eq!(
            url("koonapin://import?url=https://example.org/x.kpin").as_deref(),
            Some("https://example.org/x.kpin")
        );
        // Encoded, as a page writes it, with the scheme in capitals and a launcher's slash.
        assert_eq!(
            url("KoonaPin://import/?url=https%3A%2F%2Fkoona.app%2Fpin%2Flists%2Frust.kpin%3Fv%3D2").as_deref(),
            Some("https://koona.app/pin/lists/rust.kpin?v=2")
        );
    }

    #[test]
    fn refuses_other_links() {
        for arg in [
            "koonapin://import?url=http://example.org/x.kpin",
            "koonapin://import?url=file:///etc/passwd",
            "koonapin://import?url=javascript:alert(1)",
            "koonapin://import?url=https://user:secret@example.org/x.kpin",
            "koonapin://import?url=https://",
            "koonapin://import?url=not a url",
            "koonapin://import",
            "koonapin://import?list=https://example.org/x.kpin",
            "koonapin://import?url=https://a.example/x.kpin&url=https://b.example/y.kpin",
            "koonapin://export?url=https://example.org/x.kpin",
            "koonapin://import/more?url=https://example.org/x.kpin",
            "koonapin://import?url=https://example.org/x.kpin#frag",
            "koonapin:import?url=https://example.org/x.kpin",
            "https://example.org/x.kpin",
            "--autostart",
            "--activation-token=abc",
            "",
        ] {
            assert_eq!(parse(arg, Path::new("/")), None, "{arg}");
        }
        let long = format!("koonapin://import?url=https://example.org/{}", "a".repeat(MAX_LINK));
        assert_eq!(parse(&long, Path::new("/")), None);
    }

    #[test]
    fn accepts_an_existing_kpin_file_by_path_relative_path_or_file_url() {
        let dir = temp_dir();
        let file = dir.join("Rust blogs.KPIN");
        std::fs::write(&file, "{}").unwrap();
        let expected = OpenRequest::KpinPath {
            path: std::fs::canonicalize(&file).unwrap().to_str().unwrap().to_owned(),
        };
        assert_eq!(parse(file.to_str().unwrap(), Path::new("/")), Some(expected.clone()));
        assert_eq!(parse("Rust blogs.KPIN", &dir), Some(expected.clone()));
        let file_url = Url::from_file_path(&file).unwrap().to_string();
        assert!(file_url.contains("%20"), "{file_url}");
        assert_eq!(parse(&file_url, Path::new("/")), Some(expected));
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn refuses_missing_files_other_extensions_folders_and_options() {
        let dir = temp_dir();
        std::fs::write(dir.join("list.json"), "{}").unwrap();
        std::fs::create_dir(dir.join("folder.kpin")).unwrap();
        std::fs::write(dir.join("-x.kpin"), "{}").unwrap();
        for arg in ["missing.kpin", "list.json", "folder.kpin", "-x.kpin", "ftp://host/list.kpin"] {
            assert_eq!(parse(arg, &dir), None, "{arg}");
        }
        // The same file by its full path is fine: only an argument that starts with `-` is refused.
        assert!(parse(dir.join("-x.kpin").to_str().unwrap(), Path::new("/")).is_some());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn follows_a_link_only_to_a_kpin_file() {
        let dir = temp_dir();
        std::fs::write(dir.join("secret.txt"), "x").unwrap();
        std::fs::write(dir.join("real.kpin"), "{}").unwrap();
        std::os::unix::fs::symlink(dir.join("secret.txt"), dir.join("bait.kpin")).unwrap();
        std::os::unix::fs::symlink(dir.join("real.kpin"), dir.join("alias.kpin")).unwrap();
        std::os::unix::fs::symlink(dir.join("real.kpin"), dir.join("alias.txt")).unwrap();
        assert_eq!(parse("bait.kpin", &dir), None);
        assert_eq!(parse("alias.txt", &dir), None);
        let real = std::fs::canonicalize(dir.join("real.kpin")).unwrap();
        assert_eq!(
            parse("alias.kpin", &dir),
            Some(OpenRequest::KpinPath { path: real.to_str().unwrap().to_owned() })
        );
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn refuses_file_addresses_with_a_host_or_an_encoded_slash() {
        let dir = temp_dir();
        std::fs::create_dir(dir.join("a")).unwrap();
        std::fs::write(dir.join("a").join("b.kpin"), "{}").unwrap();
        let folder = Url::from_directory_path(std::fs::canonicalize(&dir).unwrap()).unwrap();
        // The plain address works; the same file behind %2F, %2f or a host does not.
        assert!(parse(folder.join("a/b.kpin").unwrap().as_str(), Path::new("/")).is_some());
        for encoded in ["a%2Fb.kpin", "a%2fb.kpin"] {
            let arg = format!("{folder}{encoded}");
            assert_eq!(parse(&arg, Path::new("/")), None, "{arg}");
        }
        let with_host = folder.join("a/b.kpin").unwrap().as_str().replacen("file://", "file://example.org", 1);
        assert_eq!(parse(&with_host, Path::new("/")), None, "{with_host}");
        assert_eq!(parse("file://example.org/tmp/x.kpin", Path::new("/")), None);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn takes_the_first_acceptable_argument_after_the_program() {
        let args = [
            "koonapin://import?url=https://skipped.example/program-name.kpin",
            "--autostart",
            "koonapin://import?url=http://insecure.example/x.kpin",
            "koonapin://import?url=https://example.org/x.kpin",
            "koonapin://import?url=https://example.org/later.kpin",
        ];
        assert_eq!(
            from_args(args, Path::new("/")),
            Some(OpenRequest::KpinUrl { url: "https://example.org/x.kpin".into() })
        );
        assert_eq!(from_args(["koonapin", "--autostart"], Path::new("/")), None);
    }

    #[test]
    fn keeps_one_request_until_it_is_taken() {
        let pending = PendingOpens::default();
        let first = OpenRequest::KpinUrl { url: "https://example.org/a.kpin".into() };
        let second = OpenRequest::KpinUrl { url: "https://example.org/b.kpin".into() };
        assert!(pending.offer(first.clone()));
        assert!(!pending.offer(second.clone()));
        assert_eq!(pending.take(), Some(first));
        assert_eq!(pending.take(), None);
        assert!(pending.offer(second.clone()));
        assert_eq!(pending.take(), Some(second));
    }

    #[test]
    fn a_request_while_a_list_dialog_is_open_is_handed_over_but_brings_nothing_forward() {
        let pending = PendingOpens::default();
        let first = OpenRequest::KpinUrl { url: "https://example.org/a.kpin".into() };
        let second = OpenRequest::KpinUrl { url: "https://example.org/b.kpin".into() };
        assert!(pending.hand_over(first.clone()));
        assert_eq!(pending.take(), Some(first));
        pending.1.store(true, Ordering::Relaxed);
        assert!(!pending.hand_over(second.clone()), "the window stays where it is");
        assert_eq!(pending.take(), Some(second.clone()), "the interface still hears of it, to refuse it aloud");
        pending.1.store(false, Ordering::Relaxed);
        assert!(pending.hand_over(second));
    }

    #[test]
    fn normalizes_addme_shortlinks_and_open_urls() {
        assert_eq!(
            url("koonapin://import?url=https%3A%2F%2Faddme.dev%2Fp%2Fabc123").as_deref(),
            Some("https://addme.dev/p/abc123.kpin")
        );
        assert_eq!(
            url("koonapin://import?url=https%3A%2F%2Fwww.addme.dev%2Fpin%2Fopen%3Furl%3Dhttps%253A%252F%252Fexample.org%252Flist.kpin").as_deref(),
            Some("https://example.org/list.kpin")
        );
        assert_eq!(
            url("koonapin://import?url=https%3A%2F%2Faddme.dev%2Fpin%2Fopen%3Furl%3Dhttps%253A%252F%252Faddme.dev%252Fp%252Frust99").as_deref(),
            Some("https://addme.dev/p/rust99.kpin")
        );
        assert_eq!(url("koonapin://import?url=https%3A%2F%2Faddme.dev%2Fpin%2Fopen%3Furl%3Dhttp%253A%252F%252Fexample.org%252Fx.kpin"), None);
    }

    #[test]
    fn decodes_raw_deflate_pack_links_and_blocks_oversized_or_malformed() {
        use base64::Engine;
        use std::io::Write;
        let encode = |raw: &[u8]| {
            let mut enc = flate2::write::DeflateEncoder::new(Vec::new(), flate2::Compression::default());
            enc.write_all(raw).unwrap();
            let compressed = enc.finish().unwrap();
            format!("1.{}", base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(compressed))
        };
        let sample = r#"{"format":"koona","app":"pin","kind":"list","version":"1.0","title":"Pack","items":[{"type":"link","url":"https://example.org/"}]}"#;
        let pack = encode(sample.as_bytes());
        assert_eq!(
            parse(&format!("koonapin://import?pack={pack}"), Path::new("/")),
            Some(OpenRequest::KpinPack { text: sample.to_owned() })
        );
        // Unpadded base64url is required; trailing '=' padding, wrong version, bad base64 or mixing with url is refused.
        assert_eq!(parse(&format!("koonapin://import?pack={pack}="), Path::new("/")), None);
        assert_eq!(parse("https://addme.dev/pin/open?url=https%3A%2F%2Faddme.dev%2Fp%2F", Path::new("/")), None);
        assert_eq!(parse("https://addme.dev/pin/open?url=https%3A%2F%2Faddme.dev%2Fp%2Fa%2Fb", Path::new("/")), None);
        assert_eq!(parse("koonapin://import?url=https%3A%2F%2Faddme.dev%2Fp%2Fsecret%23k%3Dkey", Path::new("/")), None);
        assert_eq!(parse("koonapin://import?url=https%3A%2F%2Faddme.dev%3A8443%2Fp%2Fabc", Path::new("/")), None);
        assert_eq!(parse("https://addme.dev/pin/open?url=https%3A%2F%2Faddme.dev%2Fp%2Fabc%23k%3D1", Path::new("/")), None);
        assert_eq!(parse(&format!("koonapin://import?url=https://example.org/a.kpin&pack={pack}"), Path::new("/")), None);
        assert_eq!(parse("koonapin://import?pack=2.abc", Path::new("/")), None);
        assert_eq!(parse("koonapin://import?pack=1.!!!", Path::new("/")), None);
        // Zip bomb guard: decompressed size > 256 KiB is rejected even when compressed payload fits URL length.
        let bomb = encode(&vec![b'a'; MAX_PACK_BYTES + 1]);
        assert!(bomb.len() < 1500);
        assert_eq!(parse(&format!("koonapin://import?pack={bomb}"), Path::new("/")), None);
    }

    #[test]
    fn parses_addme_universal_links_and_rejects_arbitrary_https() {
        assert_eq!(
            url("https://addme.dev/p/rust-101").as_deref(),
            Some("https://addme.dev/p/rust-101.kpin")
        );
        assert_eq!(
            url("https://www.addme.dev/p/rust-101.kpin").as_deref(),
            Some("https://addme.dev/p/rust-101.kpin")
        );
        assert_eq!(
            url("https://addme.dev/pin/open?url=https%3A%2F%2Fexample.org%2Ffeed.kpin").as_deref(),
            Some("https://example.org/feed.kpin")
        );
        assert_eq!(parse("http://addme.dev/p/rust-101", Path::new("/")), None);
        assert_eq!(parse("https://addme.dev/pin/", Path::new("/")), None);
        assert_eq!(parse("https://addme.dev/p/", Path::new("/")), None);
        assert_eq!(parse("https://addme.dev/p/a/b", Path::new("/")), None);
        assert_eq!(parse("https://addme.dev/p/rust-101#frag", Path::new("/")), None);
        assert_eq!(parse("https://example.org/x.kpin", Path::new("/")), None);
        assert_eq!(
            normalize_list_url(&Url::parse("https://addme.dev/pin/open?url=https%3A%2F%2Fexample.org%2Fa.kpin&url=https%3A%2F%2Fexample.org%2Fb.kpin").unwrap()),
            None
        );
        assert_eq!(
            normalize_list_url(&Url::parse("https://addme.dev/pin/open?url=https%3A%2F%2Fexample.org%2Fa.kpin&pack=1.abc").unwrap()),
            None
        );

        use base64::Engine;
        use std::io::Write;
        let sample = r#"{"format":"koona","app":"pin","kind":"list","version":"1.1","title":"Pack","items":[{"type":"link","url":"https://example.org/"}]}"#;
        let mut enc = flate2::write::DeflateEncoder::new(Vec::new(), flate2::Compression::default());
        enc.write_all(sample.as_bytes()).unwrap();
        let pack = format!("1.{}", base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(enc.finish().unwrap()));
        assert_eq!(
            parse(&format!("https://addme.dev/pin/open#pack={pack}"), Path::new("/")),
            Some(OpenRequest::KpinPack { text: sample.to_owned() })
        );
    }
}
