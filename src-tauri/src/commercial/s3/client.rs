//! Koona Pin Commercial License (LICENSE-COMMERCIAL.md, see NOTICE.md in this folder).
//!
//! The S3 client of the archives (NP-155): every request is a presigned URL from `rusty-s3`, sent
//! through the caller's `reqwest::Client`. A file over one part (16 MiB) goes up by multipart
//! upload and resumes from a small state file after a cut; nothing is visible under the key until
//! `CompleteMultipartUpload`.

use super::{local_ip, localhost_name, Bucket, Object, S3Error};
use rusty_s3::actions::{
    AbortMultipartUpload, CompleteMultipartUpload, CreateMultipartUpload, DeleteObject, GetObject, ListObjectsV2, ListParts, PutObject, UploadPart,
};
use rusty_s3::{Credentials, S3Action, UrlStyle};
use serde::{Deserialize, Serialize};
use std::fmt;
use std::path::{Path, PathBuf};
use std::time::{Duration, UNIX_EPOCH};
use tokio::io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt};
use url::{Host, Url};

/// The size of every part but the last, and the largest file sent by a single PUT.
pub const PART_SIZE: u64 = 16 * 1024 * 1024;
/// S3 accepts at most 10,000 parts: 160 GiB at 16 MiB.
const MAX_PARTS: u64 = 10_000;
/// How long a presigned URL is valid; each request is signed just before it is sent.
const SIGNED_FOR: Duration = Duration::from_secs(60 * 60);
/// Per-request timeouts. They override the client's own total timeout, so the caller's client
/// only needs a connect timeout (and, for a stalled download, a read timeout).
const SHORT: Duration = Duration::from_secs(60);
const PART: Duration = Duration::from_secs(30 * 60);
const DOWNLOAD: Duration = Duration::from_secs(24 * 60 * 60);
/// The state file's format.
const STATE_VERSION: u32 = 1;

/// A client of one bucket.
pub struct Client {
    bucket: Bucket,
    s3: rusty_s3::Bucket,
    credentials: Credentials,
    http: reqwest::Client,
    plain_http_warned: bool,
    part_size: u64,
}

impl fmt::Debug for Client {
    // The secret stays out, whatever prints a client.
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Client")
            .field("bucket", &self.bucket)
            .field("plain_http_warned", &self.plain_http_warned)
            .finish_non_exhaustive()
    }
}

/// A failed request: the kind the caller sees, and the S3 error code we act on ourselves
/// (`NoSuchUpload` drops a resume state).
#[derive(Debug)]
struct Failure {
    error: S3Error,
    code: Option<String>,
}

impl From<Failure> for S3Error {
    fn from(failure: Failure) -> Self {
        failure.error
    }
}

impl From<S3Error> for Failure {
    fn from(error: S3Error) -> Self {
        Failure { error, code: None }
    }
}

impl From<std::io::Error> for Failure {
    fn from(error: std::io::Error) -> Self {
        S3Error::from(error).into()
    }
}

/// What the resume file holds: the file and the upload it belongs to, and the parts finished.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
struct UploadState {
    version: u32,
    endpoint: String,
    bucket: String,
    /// The full key, prefix included.
    key: String,
    size: u64,
    modified_ns: u64,
    part_size: u64,
    upload_id: String,
    parts: Vec<DonePart>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
struct DonePart {
    number: u16,
    etag: String,
}

impl UploadState {
    fn same_bucket(&self, client: &Client) -> bool {
        self.endpoint == client.bucket.endpoint.as_str() && self.bucket == client.bucket.name
    }
}

impl Client {
    /// A client of `bucket`, signing with `secret` and sending through `http`. Fails with
    /// [`S3Error::BadEndpoint`] when the endpoint cannot carry the bucket; the plain-http rule is
    /// checked on each call (a host name is resolved then).
    pub fn new(bucket: Bucket, secret: impl Into<String>, http: reqwest::Client) -> Result<Self, S3Error> {
        if !matches!(bucket.endpoint.scheme(), "http" | "https") || bucket.name.is_empty() {
            return Err(S3Error::BadEndpoint);
        }
        let style = if bucket.path_style { UrlStyle::Path } else { UrlStyle::VirtualHost };
        let s3 = rusty_s3::Bucket::new(bucket.endpoint.clone(), style, bucket.name.clone(), bucket.region.clone()).map_err(|_| S3Error::BadEndpoint)?;
        let credentials = Credentials::new(bucket.key_id.clone(), secret);
        Ok(Client { bucket, s3, credentials, http, plain_http_warned: false, part_size: PART_SIZE })
    }

    /// Plain `http://` to this computer or the local network is allowed once the person has seen
    /// the warning that the archive and the keys' signatures cross the network unencrypted.
    pub fn plain_http_warned(mut self, warned: bool) -> Self {
        self.plain_http_warned = warned;
        self
    }

    pub fn bucket(&self) -> &Bucket {
        &self.bucket
    }

    /// Puts and deletes a small object under the prefix: the keys, the bucket and the right to
    /// write and delete there, all in one go.
    pub async fn test(&self) -> Result<(), S3Error> {
        self.guard().await?;
        let key = format!(".koonapin-test-{}", uuid::Uuid::new_v4().simple());
        self.put(&self.full_key(&key), b"Koona Pin connection test\n".to_vec()).await?;
        self.delete(&key).await
    }

    /// Uploads `file` to `key`: a single PUT up to 16 MiB, a multipart upload above that. The
    /// multipart upload keeps its id and finished parts in `resume`, written after each part; a
    /// later call with the same `resume` asks the server which parts it has and sends only the
    /// rest. On success the state file is removed; on a failure it stays for the next call.
    pub async fn upload(&self, key: &str, file: &Path, resume: &Path) -> Result<(), S3Error> {
        self.guard().await?;
        let meta = tokio::fs::metadata(file).await?;
        let size = meta.len();
        if size <= self.part_size {
            // An upload left at this resume path by an earlier, larger file is of no use now.
            if read_state(resume).is_some() {
                let _ = self.abort_upload(resume).await;
            }
            let bytes = tokio::fs::read(file).await?;
            return self.put(&self.full_key(key), bytes).await;
        }
        let modified_ns = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_nanos() as u64)
            .unwrap_or(0);
        self.multipart(&self.full_key(key), file, size, modified_ns, resume).await.map_err(S3Error::from)
    }

    /// Aborts the multipart upload recorded in `resume`, if any, and removes the state file. The
    /// parts already sent are freed on the server. Nothing was visible under the key anyway.
    pub async fn abort_upload(&self, resume: &Path) -> Result<(), S3Error> {
        let Some(state) = read_state(resume) else {
            remove_state(resume);
            return Ok(());
        };
        if state.same_bucket(self) {
            self.guard().await?;
            match self.abort(&state.key, &state.upload_id).await {
                Ok(()) => {}
                Err(failure) if failure.code.as_deref() == Some("NoSuchUpload") => {}
                Err(failure) => return Err(failure.into()),
            }
        }
        remove_state(resume);
        Ok(())
    }

    /// Downloads `key` into `file`: written under `<file>.part` and renamed at the end, so `file`
    /// is either the whole object or not there.
    pub async fn download(&self, key: &str, file: &Path) -> Result<(), S3Error> {
        self.guard().await?;
        let full = self.full_key(key);
        let url = GetObject::new(&self.s3, Some(&self.credentials), &full).sign(SIGNED_FOR);
        let mut response = self.send(reqwest::Method::GET, url, None, DOWNLOAD).await?;
        let expected = response.content_length();
        let part = part_path(file);
        let written: Result<(), S3Error> = async {
            let mut out = tokio::fs::File::create(&part).await?;
            let mut length = 0u64;
            while let Some(chunk) = response.chunk().await.map_err(transport)? {
                out.write_all(&chunk).await?;
                length += chunk.len() as u64;
            }
            if expected.is_some_and(|expected| expected != length) {
                return Err(S3Error::Offline);
            }
            out.flush().await?;
            out.sync_all().await?;
            drop(out);
            tokio::fs::rename(&part, file).await?;
            Ok(())
        }
        .await;
        if written.is_err() {
            let _ = tokio::fs::remove_file(&part).await;
        }
        written
    }

    /// Every object whose key starts with the bucket's prefix and then `prefix`, following the
    /// continuation tokens through all pages. Keys come back relative to the bucket's prefix.
    pub async fn list(&self, prefix: &str) -> Result<Vec<Object>, S3Error> {
        self.guard().await?;
        let full = self.full_key(prefix);
        let mut objects = Vec::new();
        let mut token: Option<String> = None;
        loop {
            let mut action = ListObjectsV2::new(&self.s3, Some(&self.credentials));
            action.with_prefix(full.as_str());
            if let Some(token) = &token {
                action.with_continuation_token(token.as_str());
            }
            let url = action.sign(SIGNED_FOR);
            let body = self.send(reqwest::Method::GET, url, None, SHORT).await?.text().await.map_err(transport)?;
            let page = ListObjectsV2::parse_response(&body).map_err(|_| S3Error::BadResponse)?;
            for content in page.contents {
                let Some(key) = content.key.strip_prefix(self.bucket.prefix.as_str()) else { continue };
                objects.push(Object {
                    key: key.to_string(),
                    size: content.size.unwrap_or(0),
                    last_modified: content.last_modified.as_deref().and_then(|t| chrono::DateTime::parse_from_rfc3339(t).ok()).map(|t| t.to_utc()),
                    etag: content.etag,
                });
            }
            match page.next_continuation_token {
                Some(next) if token.as_deref() != Some(next.as_str()) => token = Some(next),
                _ => break,
            }
        }
        Ok(objects)
    }

    /// Deletes `key`; a key that is not there counts as deleted.
    pub async fn delete(&self, key: &str) -> Result<(), S3Error> {
        self.guard().await?;
        let full = self.full_key(key);
        let url = DeleteObject::new(&self.s3, Some(&self.credentials), &full).sign(SIGNED_FOR);
        match self.send(reqwest::Method::DELETE, url, None, SHORT).await {
            Ok(_) => Ok(()),
            Err(failure) if failure.code.as_deref() == Some("NoSuchKey") => Ok(()),
            Err(failure) => Err(failure.into()),
        }
    }

    // ── Multipart ────────────────────────────────────────────────────────────

    async fn multipart(&self, full: &str, file: &Path, size: u64, modified_ns: u64, resume: &Path) -> Result<(), Failure> {
        let count = size.div_ceil(self.part_size);
        if count > MAX_PARTS {
            return Err(S3Error::Local("the file is too large for one upload".into()).into());
        }
        let length_of = |number: u16| -> u64 { (size - (u64::from(number) - 1) * self.part_size).min(self.part_size) };

        let fresh = |upload_id: String| UploadState {
            version: STATE_VERSION,
            endpoint: self.bucket.endpoint.to_string(),
            bucket: self.bucket.name.clone(),
            key: full.to_string(),
            size,
            modified_ns,
            part_size: self.part_size,
            upload_id,
            parts: Vec::new(),
        };

        // An earlier run for this very file resumes; one for another file or key is aborted.
        let mut state = match read_state(resume) {
            Some(old) if old == UploadState { upload_id: old.upload_id.clone(), parts: old.parts.clone(), ..fresh(String::new()) } => Some(old),
            Some(old) => {
                if old.same_bucket(self) {
                    let _ = self.abort(&old.key, &old.upload_id).await;
                }
                remove_state(resume);
                None
            }
            None => None,
        };

        // The server is the authority on which parts it holds; the state file's list is only the
        // fallback when its answer cannot be read.
        if let Some(old) = &mut state {
            match self.list_parts(full, &old.upload_id).await {
                Ok(parts) => {
                    old.parts = parts
                        .into_iter()
                        .filter(|(number, _, part_size)| u64::from(*number) >= 1 && u64::from(*number) <= count && *part_size == length_of(*number))
                        .map(|(number, etag, _)| DonePart { number, etag })
                        .collect();
                }
                Err(failure) if failure.code.as_deref() == Some("NoSuchUpload") => {
                    remove_state(resume);
                    state = None;
                }
                Err(Failure { error: S3Error::BadResponse, .. }) => {}
                Err(failure) => return Err(failure),
            }
        }

        let mut state = match state {
            Some(state) => state,
            None => fresh(self.create(full).await?),
        };
        state.parts.sort_by_key(|p| p.number);
        state.parts.dedup_by_key(|p| p.number);
        write_state(resume, &state)?;

        let mut input = tokio::fs::File::open(file).await?;
        for number in 1..=count as u16 {
            if state.parts.iter().any(|p| p.number == number) {
                continue;
            }
            let length = length_of(number);
            let mut bytes = vec![0u8; length as usize];
            input.seek(std::io::SeekFrom::Start((u64::from(number) - 1) * self.part_size)).await?;
            input.read_exact(&mut bytes).await?;
            let etag = self.upload_part(full, &state.upload_id, number, bytes).await.inspect_err(|f| drop_if_gone(f, resume))?;
            state.parts.push(DonePart { number, etag });
            state.parts.sort_by_key(|p| p.number);
            write_state(resume, &state)?;
        }

        self.complete(full, &state.upload_id, &state.parts).await.inspect_err(|f| drop_if_gone(f, resume))?;
        remove_state(resume);
        Ok(())
    }

    async fn create(&self, full: &str) -> Result<String, Failure> {
        let url = CreateMultipartUpload::new(&self.s3, Some(&self.credentials), full).sign(SIGNED_FOR);
        let body = self.send(reqwest::Method::POST, url, Some(Vec::new()), SHORT).await?.text().await.map_err(transport)?;
        let created = CreateMultipartUpload::parse_response(&body).map_err(|_| S3Error::BadResponse)?;
        Ok(created.upload_id().to_string())
    }

    /// `(number, etag, size)` of every part the server holds, through all pages.
    async fn list_parts(&self, full: &str, upload_id: &str) -> Result<Vec<(u16, String, u64)>, Failure> {
        let mut parts = Vec::new();
        let mut marker: Option<u16> = None;
        loop {
            let mut action = ListParts::new(&self.s3, Some(&self.credentials), full, upload_id);
            if let Some(marker) = marker {
                action.set_part_number_marker(marker);
            }
            let url = action.sign(SIGNED_FOR);
            let body = self.send(reqwest::Method::GET, url, None, SHORT).await?.text().await.map_err(transport)?;
            let page = ListParts::parse_response(&body).map_err(|_| S3Error::BadResponse)?;
            parts.extend(page.parts.into_iter().map(|p| (p.number, p.etag, p.size)));
            match page.next_part_number_marker {
                Some(next) if marker != Some(next) => marker = Some(next),
                _ => break,
            }
        }
        Ok(parts)
    }

    async fn upload_part(&self, full: &str, upload_id: &str, number: u16, bytes: Vec<u8>) -> Result<String, Failure> {
        let md5 = content_md5(&bytes);
        let mut action = UploadPart::new(&self.s3, Some(&self.credentials), full, number, upload_id);
        action.headers_mut().insert("content-md5", md5.clone());
        let url = action.sign(SIGNED_FOR);
        let response = self.send_request(self.http.put(url).timeout(PART).header("content-md5", md5), Some(bytes)).await?;
        let etag = response.headers().get(reqwest::header::ETAG).and_then(|v| v.to_str().ok()).map(str::to_string);
        etag.filter(|e| !e.is_empty()).ok_or_else(|| S3Error::BadResponse.into())
    }

    async fn complete(&self, full: &str, upload_id: &str, parts: &[DonePart]) -> Result<(), Failure> {
        let action = CompleteMultipartUpload::new(&self.s3, Some(&self.credentials), full, upload_id, parts.iter().map(|p| p.etag.as_str()));
        let url = action.sign(SIGNED_FOR);
        let body = action.body();
        let answer = self.send(reqwest::Method::POST, url, Some(body.into_bytes()), PART).await?.text().await.map_err(transport)?;
        // S3 may answer 200 and still fail the completion, with an <Error> in the body.
        if let Some(code) = error_code(&answer) {
            return Err(Failure { error: error_of(500, Some(&code)), code: Some(code) });
        }
        Ok(())
    }

    async fn abort(&self, full: &str, upload_id: &str) -> Result<(), Failure> {
        let url = AbortMultipartUpload::new(&self.s3, Some(&self.credentials), full, upload_id).sign(SIGNED_FOR);
        self.send(reqwest::Method::DELETE, url, None, SHORT).await.map(drop)
    }

    // ── Requests ─────────────────────────────────────────────────────────────

    async fn put(&self, full: &str, bytes: Vec<u8>) -> Result<(), S3Error> {
        let md5 = content_md5(&bytes);
        let mut action = PutObject::new(&self.s3, Some(&self.credentials), full);
        action.headers_mut().insert("content-md5", md5.clone());
        let url = action.sign(SIGNED_FOR);
        self.send_request(self.http.put(url).timeout(PART).header("content-md5", md5), Some(bytes)).await?;
        Ok(())
    }

    fn full_key(&self, key: &str) -> String {
        format!("{}{key}", self.bucket.prefix)
    }

    /// The plain-http rule: HTTPS always; `http://` only to this computer or the local network,
    /// and only after the warning. A host name is resolved here and every address must be local.
    async fn guard(&self) -> Result<(), S3Error> {
        let url = self.s3.base_url();
        match url.scheme() {
            "https" => return Ok(()),
            "http" if self.plain_http_warned => {}
            "http" => return Err(S3Error::PlainHttp),
            _ => return Err(S3Error::BadEndpoint),
        }
        let local = match url.host() {
            Some(Host::Ipv4(ip)) => local_ip(ip.into()),
            Some(Host::Ipv6(ip)) => local_ip(ip.into()),
            Some(Host::Domain(name)) if localhost_name(name) => true,
            Some(Host::Domain(name)) => {
                let port = url.port_or_known_default().unwrap_or(80);
                let addresses: Vec<_> = tokio::net::lookup_host((name, port)).await.map_err(|_| S3Error::Offline)?.collect();
                !addresses.is_empty() && addresses.iter().all(|a| local_ip(a.ip()))
            }
            None => return Err(S3Error::BadEndpoint),
        };
        if local {
            Ok(())
        } else {
            Err(S3Error::PlainHttp)
        }
    }

    /// Sends one signed request; a non-2xx answer becomes a [`Failure`] from its status and the
    /// `<Code>` of its XML body.
    async fn send(&self, method: reqwest::Method, url: Url, body: Option<Vec<u8>>, timeout: Duration) -> Result<reqwest::Response, Failure> {
        self.send_request(self.http.request(method, url).timeout(timeout), body).await
    }

    /// The same for a request already built, with headers of its own (`content-md5`).
    async fn send_request(&self, mut request: reqwest::RequestBuilder, body: Option<Vec<u8>>) -> Result<reqwest::Response, Failure> {
        if let Some(body) = body {
            request = request.body(body);
        }
        let response = request.send().await.map_err(transport)?;
        let status = response.status();
        if status.is_success() {
            return Ok(response);
        }
        let text = response.text().await.unwrap_or_default();
        let code = error_code(&text);
        Err(Failure { error: error_of(status.as_u16(), code.as_deref()), code })
    }
}

/// The `Content-MD5` of a body: the bucket checks it and refuses a body changed on the way
/// (`BadDigest`), which the next run sends again.
fn content_md5(bytes: &[u8]) -> String {
    use base64::Engine;
    use md5::{Digest, Md5};
    base64::engine::general_purpose::STANDARD.encode(Md5::digest(bytes))
}

/// The kind of a refused request, from its HTTP status and S3 error code.
fn error_of(status: u16, code: Option<&str>) -> S3Error {
    match code {
        Some("InvalidAccessKeyId" | "SignatureDoesNotMatch") => S3Error::WrongKeys,
        Some("NoSuchBucket") => S3Error::NoBucket,
        _ => S3Error::Refused(status),
    }
}

/// The `<Code>` of an S3 `<Error>` body. The message, which may quote the request, is ignored.
fn error_code(body: &str) -> Option<String> {
    let error = &body[body.find("<Error")?..];
    let start = error.find("<Code>")? + "<Code>".len();
    let end = start + error[start..].find("</Code>")?;
    let code = error[start..end].trim();
    (!code.is_empty() && code.len() <= 64 && code.chars().all(|c| c.is_ascii_alphanumeric() || c == '.')).then(|| code.to_string())
}

/// A transport failure. Its text holds the signed URL, so only the kind is kept.
fn transport(error: reqwest::Error) -> S3Error {
    if error.is_builder() {
        S3Error::BadEndpoint
    } else if error.is_redirect() || error.is_decode() {
        S3Error::BadResponse
    } else {
        S3Error::Offline
    }
}

/// An upload the server no longer knows, or whose parts it refuses, cannot be resumed: the state
/// goes, and the next call starts a new one.
fn drop_if_gone(failure: &Failure, resume: &Path) {
    if matches!(failure.code.as_deref(), Some("NoSuchUpload" | "InvalidPart" | "InvalidPartOrder")) {
        remove_state(resume);
    }
}

fn read_state(resume: &Path) -> Option<UploadState> {
    let bytes = std::fs::read(resume).ok()?;
    serde_json::from_slice::<UploadState>(&bytes).ok().filter(|s| s.version == STATE_VERSION)
}

fn write_state(resume: &Path, state: &UploadState) -> Result<(), S3Error> {
    let bytes = serde_json::to_vec_pretty(state).map_err(|e| S3Error::Local(e.to_string()))?;
    crate::export::write_atomically(resume, &bytes)?;
    Ok(())
}

fn remove_state(resume: &Path) {
    let _ = std::fs::remove_file(resume);
}

fn part_path(file: &Path) -> PathBuf {
    let mut name = file.file_name().map(|n| n.to_os_string()).unwrap_or_default();
    name.push(".part");
    file.with_file_name(name)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::{BTreeMap, HashMap};
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::sync::{Arc, Mutex};

    fn bucket(endpoint: &str, path_style: bool, prefix: &str) -> Bucket {
        Bucket {
            endpoint: endpoint.parse().unwrap(),
            region: "us-east-1".into(),
            name: "koonapin-test".into(),
            prefix: prefix.into(),
            path_style,
            key_id: "AKIDEXAMPLE".into(),
        }
    }

    fn http() -> reqwest::Client {
        reqwest::Client::builder().no_proxy().connect_timeout(Duration::from_secs(5)).gzip(false).build().unwrap()
    }

    // ── Signing ──────────────────────────────────────────────────────────────

    /// The presigned GET of the AWS documentation (Signature Version 4, query string
    /// authentication): the same bucket and key through our `Bucket` give the same URL.
    #[test]
    fn signing_matches_the_aws_presigned_url_example() {
        let bucket = Bucket {
            endpoint: "https://s3.amazonaws.com".parse().unwrap(),
            region: "us-east-1".into(),
            name: "examplebucket".into(),
            prefix: String::new(),
            path_style: false,
            key_id: "AKIAIOSFODNN7EXAMPLE".into(),
        };
        let client = Client::new(bucket, "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY", http()).unwrap();
        let full = client.full_key("test.txt");
        let url = GetObject::new(&client.s3, Some(&client.credentials), &full).sign_with_time(Duration::from_secs(86400), &"2013-05-24T00:00:00Z".parse().unwrap());
        assert_eq!(
            url.as_str(),
            "https://examplebucket.s3.amazonaws.com/test.txt?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKIAIOSFODNN7EXAMPLE%2F20130524%2Fus-east-1%2Fs3%2Faws4_request&X-Amz-Date=20130524T000000Z&X-Amz-Expires=86400&X-Amz-SignedHeaders=host&X-Amz-Signature=aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404"
        );
    }

    /// Path-style, a port, the prefix and a key that needs escaping: the URL an independent SigV4
    /// implementation (the AWS documentation's algorithm, written apart in Python) gives.
    #[test]
    fn signing_path_style_with_a_prefix_matches_an_independent_signer() {
        let client = Client::new(bucket("http://127.0.0.1:9000", true, "koona-pin/"), "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY", http()).unwrap();
        let full = client.full_key("a b+c.kpa");
        let url = PutObject::new(&client.s3, Some(&client.credentials), &full).sign_with_time(Duration::from_secs(3600), &"2026-11-30T12:00:00Z".parse().unwrap());
        assert_eq!(
            url.as_str(),
            "http://127.0.0.1:9000/koonapin-test/koona-pin/a%20b%2Bc.kpa?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKIDEXAMPLE%2F20261130%2Fus-east-1%2Fs3%2Faws4_request&X-Amz-Date=20261130T120000Z&X-Amz-Expires=3600&X-Amz-SignedHeaders=host&X-Amz-Signature=d5bd0d76e1f01fe7e74dae8ac6878c16514bfea4983d3544b782b38acae1e338"
        );
    }

    #[test]
    fn addressing_styles_and_bad_endpoints() {
        let virtual_host = Client::new(bucket("https://s3.eu-central-1.amazonaws.com", false, ""), "s", http()).unwrap();
        assert_eq!(virtual_host.s3.base_url().as_str(), "https://koonapin-test.s3.eu-central-1.amazonaws.com/");
        let path = Client::new(bucket("https://minio.example.com/s3", true, ""), "s", http()).unwrap();
        assert_eq!(path.s3.base_url().as_str(), "https://minio.example.com/s3/koonapin-test/");
        assert_eq!(Client::new(bucket("ftp://example.com", true, ""), "s", http()).unwrap_err(), S3Error::BadEndpoint);
        // An IP address cannot carry the bucket's name in its host.
        assert_eq!(Client::new(bucket("https://192.168.1.10:9000", false, ""), "s", http()).unwrap_err(), S3Error::BadEndpoint);
    }

    #[test]
    fn debug_never_shows_the_secret() {
        let client = Client::new(bucket("https://s3.example.com", true, ""), "very-secret-value", http()).unwrap();
        assert!(!format!("{client:?}").contains("very-secret-value"));
    }

    // ── Errors ───────────────────────────────────────────────────────────────

    fn s3_error(code: &str) -> String {
        format!(
            r#"<?xml version="1.0" encoding="UTF-8"?>
<Error><Code>{code}</Code><Message>The request signature we calculated does not match the signature you provided.</Message><StringToSign>AWS4-HMAC-SHA256…</StringToSign><RequestId>4442587FB7D0A2F9</RequestId></Error>"#
        )
    }

    #[test]
    fn error_codes_map_to_kinds() {
        let kind = |status, body: &str| error_of(status, error_code(body).as_deref());
        assert_eq!(kind(403, &s3_error("InvalidAccessKeyId")), S3Error::WrongKeys);
        assert_eq!(kind(403, &s3_error("SignatureDoesNotMatch")), S3Error::WrongKeys);
        assert_eq!(kind(404, &s3_error("NoSuchBucket")), S3Error::NoBucket);
        assert_eq!(kind(403, &s3_error("AccessDenied")), S3Error::Refused(403));
        assert_eq!(kind(503, &s3_error("SlowDown")), S3Error::Refused(503));
        // No XML at all (a proxy's page), or a code that is not one.
        assert_eq!(kind(502, "<html>Bad gateway</html>"), S3Error::Refused(502));
        assert_eq!(kind(403, ""), S3Error::Refused(403));
        assert_eq!(error_code("<Error><Code>a b</Code></Error>"), None);
        assert_eq!(error_code("<CompleteMultipartUploadResult><ETag>x</ETag></CompleteMultipartUploadResult>"), None);
    }

    // ── A local S3 ───────────────────────────────────────────────────────────

    #[derive(Debug, Clone)]
    struct Request {
        method: String,
        path: String,
        query: HashMap<String, String>,
        body: Vec<u8>,
    }

    enum Reply {
        Answer(u16, Vec<(&'static str, String)>, String),
        /// The connection is closed without an answer, as when the network goes.
        Cut,
    }

    /// One HTTP/1.1 request per connection on 127.0.0.1, answered by `handler`.
    fn serve(handler: impl Fn(&Request) -> Reply + Send + Sync + 'static) -> String {
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let base = format!("http://127.0.0.1:{}", listener.local_addr().unwrap().port());
        let handler = Arc::new(handler);
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(mut stream) = stream else { continue };
                let handler = handler.clone();
                std::thread::spawn(move || {
                    let Some(request) = read_request(&mut stream) else { return };
                    match handler(&request) {
                        Reply::Cut => drop(stream),
                        Reply::Answer(status, headers, body) => {
                            let mut head = format!("HTTP/1.1 {status} X\r\nContent-Length: {}\r\nConnection: close\r\n", body.len());
                            for (name, value) in headers {
                                head.push_str(&format!("{name}: {value}\r\n"));
                            }
                            head.push_str("\r\n");
                            let _ = stream.write_all(head.as_bytes());
                            let _ = stream.write_all(body.as_bytes());
                        }
                    }
                });
            }
        });
        base
    }

    fn read_request(stream: &mut std::net::TcpStream) -> Option<Request> {
        let mut received = Vec::new();
        let mut chunk = [0u8; 65536];
        let (end, length) = loop {
            let n = stream.read(&mut chunk).ok()?;
            if n == 0 {
                return None;
            }
            received.extend_from_slice(&chunk[..n]);
            if let Some(end) = received.windows(4).position(|w| w == b"\r\n\r\n") {
                let head = String::from_utf8_lossy(&received[..end]).to_string();
                let length = head
                    .lines()
                    .find_map(|l| l.to_ascii_lowercase().strip_prefix("content-length:").map(|v| v.trim().parse::<usize>().unwrap_or(0)))
                    .unwrap_or(0);
                break (end, length);
            }
        };
        while received.len() < end + 4 + length {
            let n = stream.read(&mut chunk).ok()?;
            if n == 0 {
                return None;
            }
            received.extend_from_slice(&chunk[..n]);
        }
        let head = String::from_utf8_lossy(&received[..end]).to_string();
        let mut words = head.lines().next()?.split(' ');
        let method = words.next()?.to_string();
        let target = Url::parse(&format!("http://local{}", words.next()?)).ok()?;
        let path = percent_encoding::percent_decode_str(target.path()).decode_utf8_lossy().to_string();
        let query = target.query_pairs().map(|(k, v)| (k.to_string(), v.to_string())).collect();
        Some(Request { method, path, query, body: received[end + 4..end + 4 + length].to_vec() })
    }

    const NS: &str = r#"xmlns="http://s3.amazonaws.com/doc/2006-03-01/""#;

    /// Just enough of S3 for the client, path-style, bucket `koonapin-test`: objects, multipart
    /// uploads with ListParts, and ListObjectsV2 two keys a page.
    #[derive(Default)]
    struct MockS3 {
        objects: BTreeMap<String, Vec<u8>>,
        uploads: HashMap<String, BTreeMap<u16, Vec<u8>>>,
        created: usize,
        /// Every part PUT that arrived, in order, cut or not.
        part_puts: Vec<u16>,
        /// The connection is cut when this part arrives, once.
        cut_part: Option<u16>,
        list_pages: usize,
    }

    impl MockS3 {
        fn handle(&mut self, request: &Request) -> Reply {
            let ok = |body: String| Reply::Answer(200, vec![], body);
            if request.query.contains_key("list-type") && (request.path == "/koonapin-test" || request.path == "/koonapin-test/") {
                return self.list(request);
            }
            let Some(key) = request.path.strip_prefix("/koonapin-test/").map(str::to_string) else {
                return Reply::Answer(404, vec![], s3_error("NoSuchBucket"));
            };
            let q = &request.query;
            match (request.method.as_str(), q.get("uploadId")) {
                ("POST", None) if q.contains_key("uploads") => {
                    self.created += 1;
                    let id = format!("upload-{}", self.created);
                    self.uploads.insert(id.clone(), BTreeMap::new());
                    ok(format!("<InitiateMultipartUploadResult {NS}><Bucket>koonapin-test</Bucket><Key>{key}</Key><UploadId>{id}</UploadId></InitiateMultipartUploadResult>"))
                }
                ("PUT", Some(id)) => {
                    let number: u16 = q["partNumber"].parse().unwrap();
                    self.part_puts.push(number);
                    if self.cut_part == Some(number) {
                        self.cut_part = None;
                        return Reply::Cut;
                    }
                    let Some(parts) = self.uploads.get_mut(id) else { return Reply::Answer(404, vec![], s3_error("NoSuchUpload")) };
                    parts.insert(number, request.body.clone());
                    Reply::Answer(200, vec![("ETag", format!("\"etag-{number}-{}\"", request.body.len()))], String::new())
                }
                ("GET", Some(id)) => {
                    let Some(parts) = self.uploads.get(id) else { return Reply::Answer(404, vec![], s3_error("NoSuchUpload")) };
                    let parts: String = parts
                        .iter()
                        .map(|(n, b)| format!("<Part><PartNumber>{n}</PartNumber><LastModified>2026-11-30T12:00:00.000Z</LastModified><ETag>\"etag-{n}-{}\"</ETag><Size>{}</Size></Part>", b.len(), b.len()))
                        .collect();
                    ok(format!("<ListPartsResult {NS}><Bucket>koonapin-test</Bucket><Key>{key}</Key><UploadId>{id}</UploadId><MaxParts>1000</MaxParts><IsTruncated>false</IsTruncated>{parts}</ListPartsResult>"))
                }
                ("POST", Some(id)) => {
                    let Some(parts) = self.uploads.remove(id) else { return Reply::Answer(404, vec![], s3_error("NoSuchUpload")) };
                    let body = String::from_utf8_lossy(&request.body).to_string();
                    let listed = body.matches("<PartNumber>").count();
                    if listed != parts.len() {
                        return Reply::Answer(400, vec![], s3_error("InvalidPart"));
                    }
                    self.objects.insert(key.clone(), parts.into_values().flatten().collect());
                    ok(format!("<CompleteMultipartUploadResult {NS}><Key>{key}</Key><ETag>\"whole\"</ETag></CompleteMultipartUploadResult>"))
                }
                ("DELETE", Some(id)) => {
                    self.uploads.remove(id);
                    Reply::Answer(204, vec![], String::new())
                }
                ("PUT", None) => {
                    self.objects.insert(key, request.body.clone());
                    Reply::Answer(200, vec![("ETag", "\"single\"".into())], String::new())
                }
                ("GET", None) => match self.objects.get(&key) {
                    Some(bytes) => ok(String::from_utf8_lossy(bytes).to_string()),
                    None => Reply::Answer(404, vec![], s3_error("NoSuchKey")),
                },
                ("DELETE", None) => {
                    self.objects.remove(&key);
                    Reply::Answer(204, vec![], String::new())
                }
                _ => Reply::Answer(400, vec![], s3_error("InvalidRequest")),
            }
        }

        fn list(&mut self, request: &Request) -> Reply {
            self.list_pages += 1;
            let prefix = request.query.get("prefix").cloned().unwrap_or_default();
            let start: usize = request.query.get("continuation-token").map(|t| t.parse().unwrap()).unwrap_or(0);
            let keys: Vec<_> = self.objects.iter().filter(|(k, _)| k.starts_with(&prefix)).collect();
            let page: String = keys
                .iter()
                .skip(start)
                .take(2)
                .map(|(k, v)| format!("<Contents><Key>{}</Key><LastModified>2026-11-30T12:00:00.000Z</LastModified><ETag>\"e\"</ETag><Size>{}</Size></Contents>", percent_encoding::utf8_percent_encode(k, percent_encoding::NON_ALPHANUMERIC), v.len()))
                .collect();
            let truncated = start + 2 < keys.len();
            let next = if truncated { format!("<NextContinuationToken>{}</NextContinuationToken>", start + 2) } else { String::new() };
            Reply::Answer(
                200,
                vec![],
                format!("<ListBucketResult {NS}><Name>koonapin-test</Name><Prefix>{prefix}</Prefix><KeyCount>2</KeyCount><MaxKeys>2</MaxKeys><EncodingType>url</EncodingType><IsTruncated>{truncated}</IsTruncated>{page}{next}</ListBucketResult>"),
            )
        }
    }

    fn mock() -> (Arc<Mutex<MockS3>>, String) {
        let s3 = Arc::new(Mutex::new(MockS3::default()));
        let handler = s3.clone();
        let base = serve(move |request| handler.lock().unwrap().handle(request));
        (s3, base)
    }

    fn client(base: &str) -> Client {
        Client::new(bucket(base, true, "koona-pin/"), "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY", http()).unwrap().plain_http_warned(true)
    }

    fn folder(name: &str) -> PathBuf {
        let folder = std::env::temp_dir().join(format!("koonapin-s3-{name}-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&folder).unwrap();
        folder
    }

    #[tokio::test]
    async fn a_cut_upload_resumes_from_the_next_part_and_sends_no_part_twice() {
        let (s3, base) = mock();
        s3.lock().unwrap().cut_part = Some(3);
        let mut client = client(&base);
        client.part_size = 8;
        let dir = folder("resume");
        let file = dir.join("archive.kpa");
        let content: Vec<u8> = (0..30u8).collect(); // parts of 8, 8, 8 and 6 bytes
        std::fs::write(&file, &content).unwrap();
        let resume = dir.join("archive.kpa.upload.json");

        assert_eq!(client.upload("pc/archive.kpa", &file, &resume).await, Err(S3Error::Offline));
        let state = read_state(&resume).expect("the state stays after a cut");
        assert_eq!(state.parts.iter().map(|p| p.number).collect::<Vec<_>>(), vec![1, 2]);
        assert_eq!(state.parts[0].etag, "\"etag-1-8\"");
        assert!(s3.lock().unwrap().objects.is_empty(), "nothing is visible before completion");

        client.upload("pc/archive.kpa", &file, &resume).await.unwrap();
        let s3 = s3.lock().unwrap();
        // Part 3 was cut before an answer, so it is the only one sent again.
        assert_eq!(s3.part_puts, vec![1, 2, 3, 3, 4]);
        assert_eq!(s3.created, 1, "the second run resumed the same upload");
        assert_eq!(s3.objects.get("koona-pin/pc/archive.kpa"), Some(&content));
        assert!(!resume.exists());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn a_resume_state_for_an_upload_the_server_forgot_starts_again() {
        let (s3, base) = mock();
        s3.lock().unwrap().cut_part = Some(2);
        let mut client = client(&base);
        client.part_size = 8;
        let dir = folder("forgot");
        let file = dir.join("a.kpa");
        let content: Vec<u8> = (0..20u8).collect();
        std::fs::write(&file, &content).unwrap();
        let resume = dir.join("a.upload.json");
        assert_eq!(client.upload("a.kpa", &file, &resume).await, Err(S3Error::Offline));
        // A lifecycle rule (or another abort) removes the upload on the server.
        s3.lock().unwrap().uploads.clear();
        client.upload("a.kpa", &file, &resume).await.unwrap();
        let s3 = s3.lock().unwrap();
        assert_eq!(s3.created, 2);
        assert_eq!(s3.objects.get("koona-pin/a.kpa"), Some(&content));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn a_changed_file_aborts_the_old_upload_and_abort_upload_frees_it() {
        let (s3, base) = mock();
        s3.lock().unwrap().cut_part = Some(2);
        let mut client = client(&base);
        client.part_size = 8;
        let dir = folder("changed");
        let file = dir.join("a.kpa");
        std::fs::write(&file, [1u8; 20]).unwrap();
        let resume = dir.join("a.upload.json");
        assert!(client.upload("a.kpa", &file, &resume).await.is_err());
        std::fs::write(&file, [2u8; 25]).unwrap();
        client.upload("a.kpa", &file, &resume).await.unwrap();
        {
            let s3 = s3.lock().unwrap();
            assert_eq!(s3.created, 2);
            assert!(s3.uploads.is_empty(), "the first upload was aborted");
            assert_eq!(s3.objects["koona-pin/a.kpa"], vec![2u8; 25]);
        }

        s3.lock().unwrap().cut_part = Some(2);
        assert!(client.upload("b.kpa", &file, &resume).await.is_err());
        assert_eq!(s3.lock().unwrap().uploads.len(), 1);
        client.abort_upload(&resume).await.unwrap();
        assert!(s3.lock().unwrap().uploads.is_empty());
        assert!(!resume.exists());
        client.abort_upload(&resume).await.unwrap();
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn small_files_go_in_one_put_and_come_back_whole() {
        let (s3, base) = mock();
        let client = client(&base);
        let dir = folder("small");
        let file = dir.join("small.zip");
        std::fs::write(&file, b"hello archive").unwrap();
        let resume = dir.join("small.upload.json");
        client.upload("pc/small.zip", &file, &resume).await.unwrap();
        assert_eq!(s3.lock().unwrap().created, 0);
        assert!(!resume.exists());

        let back = dir.join("back.zip");
        client.download("pc/small.zip", &back).await.unwrap();
        assert_eq!(std::fs::read(&back).unwrap(), b"hello archive");
        assert!(!part_path(&back).exists());

        assert_eq!(client.download("pc/missing.zip", &dir.join("missing.zip")).await, Err(S3Error::Refused(404)));
        assert!(!dir.join("missing.zip").exists() && !part_path(&dir.join("missing.zip")).exists());

        client.delete("pc/small.zip").await.unwrap();
        assert!(s3.lock().unwrap().objects.is_empty());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn list_follows_every_page_and_strips_the_prefix() {
        let (s3, base) = mock();
        {
            let mut s3 = s3.lock().unwrap();
            for key in ["koona-pin/pc1/a.kpa", "koona-pin/pc1/b c.kpa", "koona-pin/pc1/c.kpa", "koona-pin/pc2/d.kpa", "other/e.kpa"] {
                s3.objects.insert(key.into(), vec![0; 3]);
            }
        }
        let client = client(&base);
        let all = client.list("").await.unwrap();
        assert_eq!(all.iter().map(|o| o.key.as_str()).collect::<Vec<_>>(), vec!["pc1/a.kpa", "pc1/b c.kpa", "pc1/c.kpa", "pc2/d.kpa"]);
        assert_eq!(all[0].size, 3);
        assert_eq!(all[0].last_modified.unwrap().to_rfc3339(), "2026-11-30T12:00:00+00:00");
        assert_eq!(s3.lock().unwrap().list_pages, 2);
        assert_eq!(client.list("pc1/").await.unwrap().len(), 3);
    }

    #[tokio::test]
    async fn test_puts_and_deletes_under_the_prefix() {
        let s3 = Arc::new(Mutex::new(MockS3::default()));
        let seen = Arc::new(Mutex::new(Vec::new()));
        let (log, inner) = (seen.clone(), s3.clone());
        let base = serve(move |r| {
            log.lock().unwrap().push((r.method.clone(), r.path.clone()));
            inner.lock().unwrap().handle(r)
        });
        client(&base).test().await.unwrap();
        let seen = seen.lock().unwrap();
        assert_eq!(seen.len(), 2);
        assert_eq!(seen[0].0, "PUT");
        assert_eq!(seen[1].0, "DELETE");
        assert!(seen[0].1.starts_with("/koonapin-test/koona-pin/.koonapin-test-"));
        assert_eq!(seen[0].1, seen[1].1);
        assert!(s3.lock().unwrap().objects.is_empty());
    }

    #[tokio::test]
    async fn answers_map_to_the_kinds_the_interface_shows() {
        let answer = |status: u16, body: String| serve(move |_| Reply::Answer(status, vec![], body.clone()));
        assert_eq!(client(&answer(403, s3_error("InvalidAccessKeyId"))).test().await, Err(S3Error::WrongKeys));
        assert_eq!(client(&answer(403, s3_error("SignatureDoesNotMatch"))).test().await, Err(S3Error::WrongKeys));
        assert_eq!(client(&answer(404, s3_error("NoSuchBucket"))).list("").await, Err(S3Error::NoBucket));
        assert_eq!(client(&answer(500, s3_error("InternalError"))).test().await, Err(S3Error::Refused(500)));
        assert_eq!(client(&answer(200, "not xml".into())).list("").await, Err(S3Error::BadResponse));
        // A 200 whose body is an <Error> fails the completion.
        let dir = folder("complete");
        let file = dir.join("a.kpa");
        std::fs::write(&file, [0u8; 20]).unwrap();
        let inner = Arc::new(Mutex::new(MockS3::default()));
        let base = serve(move |r| {
            if r.method == "POST" && r.query.contains_key("uploadId") {
                return Reply::Answer(200, vec![], s3_error("InternalError"));
            }
            inner.lock().unwrap().handle(r)
        });
        let mut c = client(&base);
        c.part_size = 8;
        assert_eq!(c.upload("a.kpa", &file, &dir.join("a.upload.json")).await, Err(S3Error::Refused(500)));
        assert!(dir.join("a.upload.json").exists(), "kept for the next run");
        let _ = std::fs::remove_dir_all(dir);

        // Nothing listens on a port just freed.
        let closed = {
            let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
            format!("http://127.0.0.1:{}", listener.local_addr().unwrap().port())
        };
        assert_eq!(client(&closed).test().await, Err(S3Error::Offline));
        // A connection cut before the answer.
        assert_eq!(client(&serve(|_| Reply::Cut)).test().await, Err(S3Error::Offline));
    }

    #[tokio::test]
    async fn plain_http_needs_the_warning_and_a_local_address() {
        let (_, base) = mock();
        let unwarned = Client::new(bucket(&base, true, ""), "s", http()).unwrap();
        assert_eq!(unwarned.test().await, Err(S3Error::PlainHttp));
        assert_eq!(unwarned.list("").await, Err(S3Error::PlainHttp));
        // A public address is refused before any connection is made.
        let public = Client::new(bucket("http://8.8.8.8:9000", true, ""), "s", http()).unwrap().plain_http_warned(true);
        assert_eq!(public.test().await, Err(S3Error::PlainHttp));
        let public_v6 = Client::new(bucket("http://[2606:4700::1111]:9000", true, ""), "s", http()).unwrap().plain_http_warned(true);
        assert_eq!(public_v6.test().await, Err(S3Error::PlainHttp));
        // `localhost` needs no DNS and is allowed.
        let port = Url::parse(&base).unwrap().port().unwrap();
        let localhost = Client::new(bucket(&format!("http://localhost:{port}"), true, ""), "s", http()).unwrap().plain_http_warned(true);
        assert_eq!(localhost.guard().await, Ok(()));
        // HTTPS needs no warning.
        let https = Client::new(bucket("https://s3.example.com", true, ""), "s", http()).unwrap();
        assert_eq!(https.guard().await, Ok(()));
    }

    #[test]
    fn errors_never_carry_the_secret_or_a_signed_query() {
        for error in [S3Error::WrongKeys, S3Error::NoBucket, S3Error::Offline, S3Error::Refused(403), S3Error::PlainHttp, S3Error::BadEndpoint, S3Error::BadResponse] {
            let text = format!("{error} {error:?}");
            assert!(!text.contains("X-Amz") && !text.contains("EXAMPLEKEY") && !text.contains("://"), "{text}");
        }
    }

    #[test]
    fn content_md5_is_the_base64_of_the_bodys_md5() {
        assert_eq!(content_md5(b""), "1B2M2Y8AsgTpgAmY7PhCfg==");
        assert_eq!(content_md5(b"The quick brown fox jumps over the lazy dog"), "nhB9nTcrtoJr2B01QqQZ1g==");
    }
}
