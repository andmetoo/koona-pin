---
name: koona-sqlite-migration
description: Author and verify SQLite schema migrations in src-tauri/src/migrations.rs, including SCHEMA_VERSION updates, backup-before-migrate guarantees, commercial koona_sync trigger hooks, and ts-rs IPC bindings. Activate whenever changing database tables, columns, triggers, or indexes.
---

# Koona Pin SQLite Migration Workflow (`koona-sqlite-migration`)

The SQLite library (`koonapin.db`, `application_id = 0x4E50494E`) is managed exclusively by Rust via `rusqlite` and `rusqlite_migration` in [`src-tauri/src/migrations.rs`](../../../src-tauri/src/migrations.rs).

## Mandatory invariants

1. **Never edit a released step.** `SCHEMA_1` through the latest shipped `SCHEMA_N` are immutable because user libraries in the wild already applied them. Every change is a new `SCHEMA_<N+1>` step appended to `steps()` and an increment of `pub const SCHEMA_VERSION: i64`.
2. **Single-transaction & pre-migration backup safety:**
   - All pending steps and `PRAGMA user_version` run inside one transaction (`migrate_with`).
   - Before migrating an existing non-empty file (`current > 0`), `backup::before_migration` creates `backups/koonapin.before-v<target>.db` via `VACUUM INTO`.
   - `migrations().validate()` runs **without** custom connection functions from `library::configure` (`np_sort_key`, `np_site_key`, `np_contains`, `np_index_now`, `np_url_key`). Any migration hook that computes data for existing rows must compute it in Rust (see `url_keys` and `position_keys`), never by calling custom SQL functions!
3. **Table rebuilds & `CHECK` constraints:**
   - `PRAGMA foreign_keys` cannot be toggled inside a transaction, and dropping a parent table with `foreign_keys = ON` cascades deletes to children. Avoid table rebuilds whenever `ALTER TABLE ... ADD COLUMN` suffices; if widening a `CHECK` constraint while keeping stored rows valid, follow `widen_check` (and execute a `SELECT` inside the hook afterwards so SQLite reloads the edited schema text before the transaction commits).
4. **Flag semantics & partial indexes:**
   - `triaged_at IS NULL` = Inbox, `deleted_at IS NOT NULL` = Trash, `reading_at IS NOT NULL` = Reading.
   - Note SQLite's index-only scan rule (see `SCHEMA_7`): a partial index `WHERE deleted_at IS NULL` covers an index-only query only when `deleted_at` is also listed in the index columns.
5. **Sync triggers (`commercial/koona-sync`):**
   - Check whether the new table or column is synced (`bookmarks`, `collections`, `tags`, `bookmark_tags`, `feeds`) or local-only (`offline_copies`, `link_checks`, `feeds.db`).
   - If synced: add the corresponding trigger update `SCHEMA_<N+1>` in `src-tauri/commercial/koona-sync` (remember commercial license notice + `NOTICE.md` if adding a file) and apply it in the migration hook. If backfilling existing rows deterministically on every device (like `nest_collections`), drop the sync update trigger before the backfill and recreate it after so sync records zero spurious changes.
   - If local-only: document clearly why it is excluded from sync, JSON export, `.kpin` lists and MCP.
6. **IPC types (`ts-rs`):**
   - Never gate `#[ts(export)]` structs behind `#[cfg(desktop)]` or `#[cfg(mobile)]`. Run `cargo test --manifest-path src-tauri/Cargo.toml` to regenerate `src/bindings/` and verify with `bun run check:bindings`.

## Verification checklist

1. Add a unit test in `src-tauri/src/migrations.rs` (`mod tests`) that creates a populated library at `SCHEMA_VERSION - 1` (`fixtures::fresh_at(&path, prev)` + `fixtures::generated`), runs `migrate`, verifies existing rows/indexes/triggers are intact, checks `PRAGMA integrity_check`, and exercises the new column/table.
2. Check `src-tauri/src/test_libraries.rs` (`newer_schema`, `sample`, etc.) to ensure test fixtures remain valid at the new `SCHEMA_VERSION`.
3. Update `SCHEMA_VERSION` mentions in [`docs/architecture.md`](../../../docs/architecture.md) if the main table list or schema number changed.
4. Run:
   ```sh
   cargo test --manifest-path src-tauri/Cargo.toml migrations
   bun run check
   bun run check:bindings
   ```
