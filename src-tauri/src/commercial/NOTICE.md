# Commercial code

The files in this folder are Commercial Software under the [Koona Pin Commercial License](../../../LICENSE-COMMERCIAL.md), not the GPL. See [LICENSING.md](../../../LICENSING.md).

You may read them and prepare contributions under the development permission in that license. Running them in production needs an active Supporter subscription.

- `archive/seal.rs` — Supporter's sealed archives: an archive encrypted to the owner's key pair, and the private key wrapped by a passphrase.
- `backup_folder.rs` — Supporter's automatic backups to folders of one's choice.
- `archive/pack.rs` — Supporter's archives for S3 buckets (NP-155): the zip of the library's snapshots, offline copies and settings with its manifest, and its checked unpacking.
- `s3/` — Supporter's archives in an S3-compatible bucket (NP-155): the client that signs requests with `rusty-s3` and sends them through the app's `reqwest`, with resumable multipart uploads (`client.rs`); the bucket, object and error types and the plain-http rule (`mod.rs`). Its test against MinIO is `src-tauri/tests/s3_minio.rs`, under the same license.
- `sync/` — Supporter's sync between computers (NP-059, NP-060, NP-063, Р-68): this device's identity (`identity.rs`), the relay client over the library (`worker.rs`), what the interface shows (`status.rs`) and the commands (`mod.rs`). The engine itself is the `koona-sync` crate in `src-tauri/commercial/koona-sync`.
