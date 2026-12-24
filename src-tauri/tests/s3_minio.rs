//! Koona Pin Commercial License (LICENSE-COMMERCIAL.md, see src/commercial/NOTICE.md).
//!
//! The S3 client of the archives (NP-155) against a real MinIO: connection test, wrong keys and a
//! missing bucket, a small and a large (multipart) upload, list, download with a byte compare, a
//! multipart upload cut after two parts and resumed, and delete.
//!
//! Skipped (it passes without doing anything) unless `KOONAPIN_MINIO_URL`, `KOONAPIN_MINIO_KEY`
//! and `KOONAPIN_MINIO_SECRET` are set; `.github/workflows/linux.yml` sets them for its MinIO
//! service. `KOONAPIN_MINIO_BUCKET` (default `koonapin-test`) is created when missing. Locally:
//!
//! ```sh
//! docker run -d --name minio -p 9000:9000 -e MINIO_ROOT_USER=koonapin -e MINIO_ROOT_PASSWORD=koonapin-secret \
//!   bitnamilegacy/minio:2025.7.23-debian-12-r5
//! KOONAPIN_MINIO_URL=http://127.0.0.1:9000 KOONAPIN_MINIO_KEY=koonapin KOONAPIN_MINIO_SECRET=koonapin-secret \
//!   cargo test --test s3_minio -- --nocapture
//! ```

use koonapin_lib::commercial::s3::{Bucket, Client, S3Error};
use rusty_s3::S3Action;
use std::path::Path;
use std::time::Duration;

const MIB: usize = 1024 * 1024;

struct Setup {
    url: url::Url,
    key: String,
    secret: String,
    bucket: String,
    region: String,
}

fn setup() -> Option<Setup> {
    let var = |name: &str| std::env::var(name).ok().filter(|v| !v.is_empty());
    Some(Setup {
        url: var("KOONAPIN_MINIO_URL")?.parse().expect("KOONAPIN_MINIO_URL is a URL"),
        key: var("KOONAPIN_MINIO_KEY")?,
        secret: var("KOONAPIN_MINIO_SECRET")?,
        bucket: var("KOONAPIN_MINIO_BUCKET").unwrap_or_else(|| "koonapin-test".into()),
        region: var("KOONAPIN_MINIO_REGION").unwrap_or_else(|| "us-east-1".into()),
    })
}

fn http() -> reqwest::Client {
    koonapin_lib::http::builder().no_proxy().connect_timeout(Duration::from_secs(5)).gzip(false).build().unwrap()
}

fn client(setup: &Setup, name: &str, prefix: &str, secret: &str) -> Client {
    let bucket = Bucket {
        endpoint: setup.url.clone(),
        region: setup.region.clone(),
        name: name.into(),
        prefix: prefix.into(),
        path_style: true,
        key_id: setup.key.clone(),
    };
    Client::new(bucket, secret, http()).unwrap().plain_http_warned(setup.url.scheme() == "http")
}

/// The bucket is made when it is not there (MinIO answers 409 when it is). A bucket that already
/// answers a listing is used as it is: a real provider's key often may not create buckets.
async fn ensure_bucket(setup: &Setup) {
    let bucket = rusty_s3::Bucket::new(setup.url.clone(), rusty_s3::UrlStyle::Path, setup.bucket.clone(), setup.region.clone()).unwrap();
    let credentials = rusty_s3::Credentials::new(setup.key.clone(), setup.secret.clone());
    let listing = rusty_s3::actions::ListObjectsV2::new(&bucket, Some(&credentials)).sign(Duration::from_secs(600));
    if koonapin_lib::http::builder().no_proxy().build().unwrap().get(listing).send().await.is_ok_and(|r| r.status().is_success()) {
        return;
    }
    let url = rusty_s3::actions::CreateBucket::new(&bucket, &credentials).sign(Duration::from_secs(600));
    let status = http().put(url).send().await.expect("MinIO answers").status();
    assert!(status.is_success() || status.as_u16() == 409, "create bucket: HTTP {status}");
}

/// Bytes that do not compress or repeat, from a seed.
fn content(size: usize, seed: u64) -> Vec<u8> {
    let mut x = seed | 1;
    (0..size)
        .map(|_| {
            x ^= x << 13;
            x ^= x >> 7;
            x ^= x << 17;
            x as u8
        })
        .collect()
}

fn parts_done(resume: &Path) -> usize {
    std::fs::read(resume)
        .ok()
        .and_then(|b| serde_json::from_slice::<serde_json::Value>(&b).ok())
        .and_then(|v| v["parts"].as_array().map(Vec::len))
        .unwrap_or(0)
}

#[tokio::test]
async fn s3_client_against_minio() {
    let Some(setup) = setup() else {
        eprintln!("skipped: KOONAPIN_MINIO_URL, KOONAPIN_MINIO_KEY and KOONAPIN_MINIO_SECRET are not set");
        return;
    };
    ensure_bucket(&setup).await;
    let run = uuid::Uuid::new_v4().simple().to_string();
    let prefix = format!("koona-pin-test/{run}/");
    let s3 = client(&setup, &setup.bucket, &prefix, &setup.secret);
    let dir = std::env::temp_dir().join(format!("koonapin-minio-{run}"));
    std::fs::create_dir_all(&dir).unwrap();

    // The connection test, and the kinds of failure the row shows.
    s3.test().await.unwrap();
    assert_eq!(client(&setup, &setup.bucket, &prefix, "not-the-secret").test().await, Err(S3Error::WrongKeys));
    // MinIO says the bucket is not there; a key scoped to one bucket (R2's tokens) is refused for
    // any other, so it cannot tell.
    let missing = client(&setup, &format!("koonapin-missing-{run}"), &prefix, &setup.secret).test().await;
    assert!(matches!(missing, Err(S3Error::NoBucket) | Err(S3Error::Refused(403))), "a missing bucket: {missing:?}");
    assert!(s3.list("").await.unwrap().is_empty(), "the test object is gone");

    // A small file in one PUT, a large one in parts. `KOONAPIN_S3_SMALL` keeps a run against a
    // provider with a quota small: the second file stays under one part, and the multipart, resume
    // and abort checks below are left to MinIO.
    let small_only = std::env::var_os("KOONAPIN_S3_SMALL").is_some();
    let small = content(1000, 1);
    let large = content(if small_only { 100 * 1024 } else { 40 * MIB + 123 }, 2);
    std::fs::write(dir.join("small.zip"), &small).unwrap();
    std::fs::write(dir.join("large.kpa"), &large).unwrap();
    s3.upload("pc/small.zip", &dir.join("small.zip"), &dir.join("small.upload.json")).await.unwrap();
    s3.upload("pc/large.kpa", &dir.join("large.kpa"), &dir.join("large.upload.json")).await.unwrap();
    assert!(!dir.join("large.upload.json").exists());

    let mut listed = s3.list("pc/").await.unwrap();
    listed.sort_by(|a, b| a.key.cmp(&b.key));
    assert_eq!(listed.iter().map(|o| (o.key.as_str(), o.size)).collect::<Vec<_>>(), vec![("pc/large.kpa", large.len() as u64), ("pc/small.zip", 1000)]);
    assert!(listed.iter().all(|o| o.last_modified.is_some()));

    s3.download("pc/small.zip", &dir.join("small.back")).await.unwrap();
    s3.download("pc/large.kpa", &dir.join("large.back")).await.unwrap();
    assert!(std::fs::read(dir.join("small.back")).unwrap() == small);
    assert!(std::fs::read(dir.join("large.back")).unwrap() == large);
    if small_only {
        for object in s3.list("").await.unwrap() {
            s3.delete(&object.key).await.unwrap();
        }
        assert!(s3.list("").await.unwrap().is_empty());
        let _ = std::fs::remove_dir_all(dir);
        return;
    }

    // A multipart upload cut halfway (the future dropped, as when the app quits), then resumed
    // from the state file. `KOONAPIN_S3_RESUME_MB` makes it larger, e.g. 500 for the issue's check.
    let size = std::env::var("KOONAPIN_S3_RESUME_MB").ok().and_then(|mb| mb.parse::<usize>().ok()).map_or(4 * 16 * MIB, |mb| mb * MIB) - 1000;
    let parts = size.div_ceil(16 * MIB);
    let half = (parts / 2).max(2);
    let resumed = content(size, 3);
    let file = dir.join("resumed.kpa");
    let resume = dir.join("resumed.upload.json");
    std::fs::write(&file, &resumed).unwrap();
    {
        let upload = s3.upload("pc/resumed.kpa", &file, &resume);
        tokio::pin!(upload);
        let cut = async {
            while parts_done(&resume) < half {
                tokio::time::sleep(Duration::from_millis(1)).await;
            }
        };
        tokio::select! {
            result = &mut upload => panic!("the upload ended before the cut: {result:?}"),
            () = cut => {}
        }
    }
    let done = parts_done(&resume);
    assert!((half..parts).contains(&done), "cut after {done} of {parts} parts");
    let started = std::time::Instant::now();
    assert!(!s3.list("pc/").await.unwrap().iter().any(|o| o.key == "pc/resumed.kpa"), "nothing visible before completion");
    s3.upload("pc/resumed.kpa", &file, &resume).await.unwrap();
    eprintln!("resumed {} MiB from part {} of {parts} in {:?}", size / MIB, done + 1, started.elapsed());
    assert!(!resume.exists());
    s3.download("pc/resumed.kpa", &dir.join("resumed.back")).await.unwrap();
    assert!(std::fs::read(dir.join("resumed.back")).unwrap() == resumed);

    // A stale upload is aborted on request.
    std::fs::write(&file, content(2 * 16 * MIB + 1, 4)).unwrap();
    {
        let upload = s3.upload("pc/stale.kpa", &file, &resume);
        tokio::pin!(upload);
        let cut = async {
            while parts_done(&resume) < 1 {
                tokio::time::sleep(Duration::from_millis(1)).await;
            }
        };
        tokio::select! {
            result = &mut upload => panic!("the upload ended before the cut: {result:?}"),
            () = cut => {}
        }
    }
    s3.abort_upload(&resume).await.unwrap();
    assert!(!resume.exists());

    for object in s3.list("").await.unwrap() {
        s3.delete(&object.key).await.unwrap();
    }
    assert!(s3.list("").await.unwrap().is_empty());
    s3.delete("pc/never-there.kpa").await.unwrap();
    let _ = std::fs::remove_dir_all(dir);
}
