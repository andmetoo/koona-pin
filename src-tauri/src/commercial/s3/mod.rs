//! Koona Pin Commercial License (LICENSE-COMMERCIAL.md, see NOTICE.md in this folder).
//!
//! Supporter's archives in an S3-compatible bucket (NP-155): the client that talks to the bucket
//! the person typed in (AWS, Cloudflare R2, Backblaze B2, MinIO at home). Requests are built and
//! signed by `rusty-s3` (SigV4, presigned URLs) and sent through the `reqwest::Client` the caller
//! passes in, so the app decides about proxies, TLS and timeouts.
//!
//! Keys given to [`Client`] and returned in [`Object`] are relative to [`Bucket::prefix`]: the client
//! puts the prefix in front of every key it sends and takes it off every key it lists, so nothing
//! outside the prefix is ever read, written or deleted.
//!
//! The endpoint is the one the person typed, so a private address (a NAS, MinIO at home) is
//! allowed on purpose, unlike `net_guard::public_ip` for saved links. HTTPS always works. Plain
//! `http://` works only for `localhost`, loopback and private addresses, and only once the person
//! has seen the warning ([`Client::plain_http_warned`]); otherwise every call is
//! [`S3Error::PlainHttp`].

mod client;

pub use client::Client;

use chrono::{DateTime, Utc};
use std::fmt;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};
use url::Url;

/// A bucket as the person typed it. The secret is not here: it is kept apart, in the secrets file.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Bucket {
    /// `https://s3.eu-central-1.amazonaws.com`, `https://<account>.r2.cloudflarestorage.com`,
    /// `http://192.168.1.10:9000`. A path is kept in front of the bucket's paths.
    pub endpoint: Url,
    /// `auto` for R2, `us-east-1` for MinIO, the bucket's region for AWS and B2.
    pub region: String,
    pub name: String,
    /// Put in front of every key as it is, `koona-pin/` by default.
    pub prefix: String,
    /// `https://endpoint/bucket/key` when true, `https://bucket.endpoint/key` when false. An IP
    /// address as the endpoint's host needs path-style.
    pub path_style: bool,
    /// The access key id; not a secret, it is sent with every request.
    pub key_id: String,
}

/// An object under the bucket's prefix.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Object {
    /// Relative to [`Bucket::prefix`].
    pub key: String,
    pub size: u64,
    /// `None` when the server did not say or said it in a form we do not read.
    pub last_modified: Option<DateTime<Utc>>,
    pub etag: Option<String>,
}

/// Why a call failed. The first five are the kinds the interface tells apart; the text of an
/// error never holds the secret, a signed URL or the server's own message.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum S3Error {
    /// `InvalidAccessKeyId` or `SignatureDoesNotMatch`: the key id or the secret is wrong.
    WrongKeys,
    /// `NoSuchBucket`.
    NoBucket,
    /// No connection: DNS, connect, a timeout or a connection cut in the middle.
    Offline,
    /// Any other answer the server refused with, by HTTP status.
    Refused(u16),
    /// Plain `http://` to a public address, or before the person saw the warning.
    PlainHttp,
    /// The endpoint cannot be used: not http(s), no host, or a host that cannot carry the bucket's
    /// name (virtual-host style with an IP address or a bucket name with uppercase letters).
    BadEndpoint,
    /// A 2xx answer we could not read (not the XML S3 sends).
    BadResponse,
    /// The local file could not be read or written; the I/O error's text, without the path.
    Local(String),
}

impl fmt::Display for S3Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            S3Error::WrongKeys => f.write_str("the bucket refused the keys"),
            S3Error::NoBucket => f.write_str("no such bucket"),
            S3Error::Offline => f.write_str("the bucket cannot be reached"),
            S3Error::Refused(status) => write!(f, "the bucket refused the request (HTTP {status})"),
            S3Error::PlainHttp => f.write_str("plain http is allowed only to this computer or the local network, after the warning"),
            S3Error::BadEndpoint => f.write_str("the endpoint is not a usable address"),
            S3Error::BadResponse => f.write_str("the bucket sent an answer that could not be read"),
            S3Error::Local(error) => write!(f, "local file: {error}"),
        }
    }
}

impl std::error::Error for S3Error {}

impl From<std::io::Error> for S3Error {
    fn from(error: std::io::Error) -> Self {
        // `io::Error`'s text carries no path; the caller knows which file it was.
        S3Error::Local(error.to_string())
    }
}

/// Where plain `http://` may go: this computer or the local network. Tailscale's CGNAT range
/// (100.64.0.0/10) counts as local, as a home MinIO is often reached through it.
pub(crate) fn local_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => local_v4(v4),
        IpAddr::V6(v6) => match v6.to_ipv4_mapped() {
            Some(v4) => local_v4(v4),
            None => local_v6(v6),
        },
    }
}

fn local_v4(ip: Ipv4Addr) -> bool {
    let [a, b, ..] = ip.octets();
    ip.is_loopback() || ip.is_private() || ip.is_link_local() || (a == 100 && (64..128).contains(&b))
}

fn local_v6(ip: Ipv6Addr) -> bool {
    ip.is_loopback() || ip.is_unique_local() || ip.is_unicast_link_local()
}

/// `localhost` and `*.localhost` (RFC 6761) are this computer whatever DNS says.
pub(crate) fn localhost_name(host: &str) -> bool {
    let host = host.trim_end_matches('.').to_ascii_lowercase();
    host == "localhost" || host.ends_with(".localhost")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn local_addresses_are_the_computer_and_the_local_network() {
        for local in ["127.0.0.1", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.10", "169.254.1.1", "100.100.1.1", "::1", "fd12::1", "fe80::1", "::ffff:192.168.1.10"] {
            assert!(local_ip(local.parse().unwrap()), "{local}");
        }
        for public in ["8.8.8.8", "172.32.0.1", "100.128.0.1", "1.1.1.1", "2606:4700::1111", "::ffff:8.8.8.8"] {
            assert!(!local_ip(public.parse().unwrap()), "{public}");
        }
        assert!(localhost_name("localhost") && localhost_name("LOCALHOST.") && localhost_name("minio.localhost"));
        assert!(!localhost_name("localhost.example.com") && !localhost_name("mylocalhost"));
    }

    #[test]
    fn error_text_names_the_kind_only() {
        assert_eq!(S3Error::Refused(500).to_string(), "the bucket refused the request (HTTP 500)");
        let io = std::io::Error::new(std::io::ErrorKind::NotFound, "gone");
        assert_eq!(S3Error::from(io), S3Error::Local("gone".into()));
    }
}
