//! Koona Pin Commercial License (LICENSE-COMMERCIAL.md, see src/commercial/NOTICE.md).
//!
//! The whole archive cycle of a backup bucket (NP-155) against a real MinIO: the key set up with a
//! passphrase and found again, a library packed, sealed, uploaded, pruned among this computer's own
//! archives, listed, downloaded, opened, unpacked and restored into a fresh library with its offline
//! copies and feed cache.
//!
//! Skipped (it passes without doing anything) unless `KOONAPIN_MINIO_URL`, `KOONAPIN_MINIO_KEY` and
//! `KOONAPIN_MINIO_SECRET` are set, as for `tests/s3_minio.rs`, whose comment says how to run MinIO
//! locally. The key's Argon2id runs at its production cost here, a few seconds a time in debug.

use koonapin_lib::commercial::archive::pack::{self, Computer};
use koonapin_lib::commercial::archive::seal::SealError;
use koonapin_lib::commercial::backup_folder::archives::{self, Failure};
use koonapin_lib::commercial::backup_folder::bucket::{self, BucketSettings};
use koonapin_lib::commercial::s3::Client;
use koonapin_lib::library::{self, Paths};
use rusty_s3::S3Action;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::Duration;

struct Setup {
    url: String,
    key: String,
    secret: String,
    bucket: String,
    region: String,
}

fn setup() -> Option<Setup> {
    let var = |name: &str| std::env::var(name).ok().filter(|v| !v.is_empty());
    Some(Setup {
        url: var("KOONAPIN_MINIO_URL")?,
        key: var("KOONAPIN_MINIO_KEY")?,
        secret: var("KOONAPIN_MINIO_SECRET")?,
        bucket: var("KOONAPIN_MINIO_BUCKET").unwrap_or_else(|| "koonapin-test".into()),
        region: var("KOONAPIN_MINIO_REGION").unwrap_or_else(|| "us-east-1".into()),
    })
}

/// The bucket is made when it is not there (MinIO answers 409 when it is). A bucket that already
/// answers a listing is used as it is: a real provider's key often may not create buckets.
async fn ensure_bucket(setup: &Setup) {
    let bucket = rusty_s3::Bucket::new(setup.url.parse().unwrap(), rusty_s3::UrlStyle::Path, setup.bucket.clone(), setup.region.clone()).unwrap();
    let credentials = rusty_s3::Credentials::new(setup.key.clone(), setup.secret.clone());
    let listing = rusty_s3::actions::ListObjectsV2::new(&bucket, Some(&credentials)).sign(Duration::from_secs(600));
    if reqwest::Client::builder().no_proxy().build().unwrap().get(listing).send().await.is_ok_and(|r| r.status().is_success()) {
        return;
    }
    let url = rusty_s3::actions::CreateBucket::new(&bucket, &credentials).sign(Duration::from_secs(600));
    let http = reqwest::Client::builder().no_proxy().build().unwrap();
    let status = http.put(url).send().await.expect("MinIO answers").status();
    assert!(status.is_success() || status.as_u16() == 409, "create bucket: HTTP {status}");
}

/// A library folder under `.test-data`, with bookmarks, an offline copy, a feed cache, the backup
/// settings with a bucket in them and the bucket's secret beside them.
fn library(name: &str, bookmarks: usize) -> Paths {
    let folder = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../.test-data").join(format!("archive-minio-{name}-{}", uuid::Uuid::new_v4()));
    fs::create_dir_all(&folder).unwrap();
    let paths = Paths::new(folder.join("koonapin.db"));
    let conn = library::open(&paths).map_err(|e| e.detail.clone()).unwrap().conn;
    for n in 0..bookmarks {
        conn.execute(
            "INSERT INTO bookmarks (uid, url, title, domain, created_at, updated_at) VALUES (?1, ?2, 'A page', 'example.com', '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z')",
            [format!("uid-{n}"), format!("https://example.com/{n}")],
        )
        .unwrap();
    }
    drop(conn);
    paths
}

fn write(folder: &Path, path: &str, bytes: &[u8]) {
    let target = folder.join(path);
    fs::create_dir_all(target.parent().unwrap()).unwrap();
    fs::write(target, bytes).unwrap();
}

#[tokio::test]
async fn an_archive_goes_up_sealed_and_comes_back_into_a_fresh_library() {
    let Some(setup) = setup() else {
        eprintln!("KOONAPIN_MINIO_URL is not set: skipped");
        return;
    };
    ensure_bucket(&setup).await;
    let settings = BucketSettings {
        endpoint: setup.url.clone(),
        region: setup.region.clone(),
        bucket: setup.bucket.clone(),
        prefix: format!("archive-test-{}", uuid::Uuid::new_v4().simple()),
        path_style: true,
        key_id: setup.key.clone(),
        plain_http_ok: setup.url.starts_with("http://"),
    }
    .normalized();
    let http = bucket::http().unwrap();
    let client: Client = bucket::connect(&settings, &setup.secret, http.clone()).unwrap();
    client.test().await.unwrap();

    // ── The library on this computer ─────────────────────────────────────
    let home = library("home", 3);
    let folder = home.folder();
    drop(koonapin_lib::feeds::cache::open(&folder).unwrap());
    write(&folder, "offline/1/article.html", b"<p>kept offline</p>");
    write(&folder, "offline/1/article.json", b"{}");
    write(
        &folder,
        "backup-folder.json",
        br#"{"destinations":[{"id":"b","kind":"bucket","bucket":{"endpoint":"https://example.com","region":"auto","bucket":"x","prefix":"koona-pin/","path_style":false,"key_id":"k","plain_http_ok":false},"computer":"me","written":[]},{"id":"f","folder":"/Volumes/Disk","last_copy":null}],"computer":"me"}"#,
    );
    write(&folder, bucket::KEYS_FILE, br#"{"b":"the-bucket-secret"}"#);
    let staging = archives::staging(&folder);
    let computer = Computer { id: "me".into(), name: "Desk".into() };

    // ── The key: made once, found again with the passphrase ──────────────
    assert!(archives::key_files(&client).await.unwrap().is_empty());
    let scratch = staging.join("key");
    let public = archives::key_for(&client, "correct horse battery".into(), &scratch).await.unwrap();
    assert_eq!(archives::key_files(&client).await.unwrap(), [format!("keys/{}.json", public.id)]);
    let again = archives::key_for(&client, "correct horse battery".into(), &scratch).await.unwrap();
    assert_eq!(again, public, "a second computer keeps the same key");
    assert!(matches!(archives::key_for(&client, "wrong".into(), &scratch).await, Err(Failure::Seal(SealError::WrongPassphrase))));

    // ── Old archives: this computer's, and another's under the same prefix ─
    let mut ours = Vec::new();
    let tiny = staging.join("tiny");
    fs::create_dir_all(&tiny).unwrap();
    for day in 1..=12 {
        let file = tiny.join(format!("koonapin-desk-202610{day:02}T090000Z.kpa"));
        fs::write(&file, b"old").unwrap();
        ours.push(archives::send(&client, "me", &file).await.unwrap().key);
        let theirs = tiny.join(format!("koonapin-laptop-202610{day:02}T090000Z.kpa"));
        fs::write(&theirs, b"theirs").unwrap();
        archives::send(&client, "other", &theirs).await.unwrap();
    }
    assert!(!tiny.join("koonapin-desk-20261001T090000Z.kpa").exists(), "a sent archive is removed here");

    // ── Pack, seal, send, prune ──────────────────────────────────────────
    let zip = staging.join("pack.zip");
    let manifest = pack::pack(&home, &computer, &zip).unwrap();
    let names: Vec<&str> = manifest.files.iter().map(|f| f.path.as_str()).collect();
    assert!(names.contains(&"koonapin.db") && names.contains(&"feeds.db") && names.contains(&"offline/1/article.html"), "{names:?}");
    assert!(!names.contains(&bucket::KEYS_FILE), "the secret never goes in");
    let at = chrono::Utc::now();
    let dir = staging.join("b");
    fs::create_dir_all(&dir).unwrap();
    let sealed = dir.join(archives::archive_name("Desk", at, true));
    archives::prepare(&zip, Some(&public), &sealed).unwrap();
    let archived = archives::send(&client, "me", &sealed).await.unwrap();
    assert!(archived.key.starts_with("me/koonapin-desk-") && archived.key.ends_with(".kpa"));
    assert!(!sealed.exists());
    ours.push(archived.key.clone());
    let kept = archives::prune(&client, "me", ours.clone(), &archived.key).await.unwrap();
    assert!(kept.contains(&archived.key));
    assert!(kept.len() < ours.len(), "old archives of this computer went");
    let listed = archives::list(&client).await.unwrap();
    assert_eq!(listed[0].key, archived.key, "newest first");
    assert!(listed[0].sealed);
    assert_eq!(listed.iter().filter(|e| e.key.starts_with("other/")).count(), 12, "another computer's archives all stay");
    assert_eq!(listed.iter().filter(|e| e.key.starts_with("me/")).count(), kept.len());

    // ── Restore on a fresh install ───────────────────────────────────────
    let restore_dir = staging.join("restore-test");
    assert!(matches!(archives::fetch(&client, &archived.key, None, &restore_dir).await, Err(Failure::NeedPassphrase)));
    assert!(matches!(
        archives::fetch(&client, &archived.key, Some("wrong".into()), &staging.join("restore-wrong")).await,
        Err(Failure::Seal(SealError::WrongPassphrase))
    ));
    let unpacked = archives::fetch(&client, &archived.key, Some("correct horse battery".into()), &staging.join("restore-ok")).await.unwrap();
    let settings_back = fs::read_to_string(unpacked.join("backup-folder.json")).unwrap();
    assert!(!settings_back.contains("bucket") && settings_back.contains("/Volumes/Disk"), "{settings_back}");
    assert!(!unpacked.join(bucket::KEYS_FILE).exists());

    let fresh = library("fresh", 0);
    let fresh_folder = fresh.folder();
    let restored = library::restore_closed(&fresh, &unpacked.join("koonapin.db")).map_err(|_| "restore failed").unwrap();
    assert_eq!(restored.bookmarks, 3);
    archives::put_back_offline(&fresh_folder, &unpacked.join("offline")).unwrap();
    archives::put_back_feeds_file(&fresh_folder, &unpacked.join("feeds.db")).unwrap();
    assert_eq!(fs::read(fresh_folder.join("offline/1/article.html")).unwrap(), b"<p>kept offline</p>");
    assert!(koonapin_lib::feeds::cache::open(&fresh_folder).unwrap().moved_aside.is_none(), "the restored feed cache opens as it is");
    let conn = library::open(&fresh).map_err(|e| e.detail.clone()).unwrap().conn;
    let count: i64 = conn.query_row("SELECT count(*) FROM bookmarks", [], |r| r.get(0)).unwrap();
    assert_eq!(count, 3);

    // ── Tidy the bucket ──────────────────────────────────────────────────
    for object in client.list("").await.unwrap() {
        client.delete(&object.key).await.unwrap();
    }
    for dir in [folder, fresh_folder] {
        let _ = fs::remove_dir_all(dir);
    }
}
