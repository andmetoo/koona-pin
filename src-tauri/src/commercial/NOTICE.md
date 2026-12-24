# Commercial code

The files in this folder are Commercial Software under the [Koona Pin Commercial License](../../../LICENSE-COMMERCIAL.md), not the GPL. See [LICENSING.md](../../../LICENSING.md).

You may read them and prepare contributions under the development permission in that license. Running them in production needs an active Supporter subscription.

- `archive/seal.rs` — Supporter's sealed archives: an archive encrypted to the owner's key pair, and the private key wrapped by a passphrase.
- `backup_folder.rs` — Supporter's automatic backups to folders of one's choice, and S3 buckets as destinations beside them.
- `backup_folder/access.rs` — Supporter's automatic backups in the sandboxed Mac App Store build: the security-scoped bookmark that keeps access to a chosen folder after a restart.
- `backup_folder/bucket.rs` — Supporter's archives to S3 buckets (NP-155): a bucket's settings and secret, its key, the commands that test and add one, list its archives and restore one.
- `backup_folder/archives.rs` — Supporter's archives to S3 buckets (NP-155): an archive made, sealed, uploaded with resume and pruned among this computer's own; one downloaded, opened, unpacked and put back. Its test against MinIO is `src-tauri/tests/archive_minio.rs`, under the same license.
- `archive/pack.rs` — Supporter's archives for S3 buckets (NP-155): the zip of the library's snapshots, offline copies and settings with its manifest, and its checked unpacking.
- `s3/` — Supporter's archives in an S3-compatible bucket (NP-155): the client that signs requests with `rusty-s3` and sends them through the app's `reqwest`, with resumable multipart uploads (`client.rs`); the bucket, object and error types and the plain-http rule (`mod.rs`). Its test against MinIO is `src-tauri/tests/s3_minio.rs`, under the same license.
- `sync/` — Supporter's sync between computers (NP-059, NP-060, NP-063, Р-68): this device's identity (`identity.rs`), the diagnostic log (`log.rs`), the relay client over the library (`worker.rs`), what the interface shows (`status.rs`) and the commands (`mod.rs`). The engine itself is the `koona-sync` crate in `src-tauri/commercial/koona-sync`. In the App Store builds, iCloud sync's app side beside it: the library the driver syncs, the worker, the one-mode rule and the commands (`icloud.rs`, compiled only with `cfg(appstore)`), what the interface is told (`icloud_status.rs`, in every build), and its tests over the transport's in-process stand-in for CloudKit (`icloud/tests.rs`). The transport and its driver are the `tauri-plugin-koona-icloud` crate in `src-tauri/commercial/koona-icloud`.
