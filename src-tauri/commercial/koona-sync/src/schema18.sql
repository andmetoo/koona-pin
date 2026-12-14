-- Koona Pin Commercial License (LICENSE-COMMERCIAL.md, see NOTICE.md in `commercial`).
--
-- Schema 18: what a store of whole records (iCloud sync) keeps beside the library. Local to
-- the device: none of it is synced, exported, listed or given to MCP, and no trigger watches it.

-- One row per record of the library's zone that this device has sent, fetched or still has to
-- send. `name` is the record's name there (its uid, or `library` for the zone's own record).
CREATE TABLE icloud_records (
    name TEXT PRIMARY KEY NOT NULL,
    -- The record's kind (`k`) as last seen or as it will be sent.
    kind TEXT NOT NULL,
    -- The model version (`n`) of the copy in `held`.
    version INTEGER NOT NULL DEFAULT 0,
    -- The record's system fields in the zone, with its change tag; NULL while the zone has never
    -- given this device one.
    system BLOB,
    -- The copy of the record's state (`s`) last fetched, kept only while it holds something the
    -- library does not: a record that waits for what it refers to, fields and sections of a
    -- newer build, a record of a kind or model this build may not read.
    held BLOB,
    -- Bits: 1 to send, 2 waits for a record it refers to, 4 kept whole and never applied,
    -- 8 too large to send.
    flags INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX icloud_records_flags ON icloud_records(flags) WHERE flags != 0;

-- The store's own state by key: the zone, the transport's saved state, its counters, why it
-- paused.
CREATE TABLE icloud_meta (
    key TEXT PRIMARY KEY NOT NULL,
    value
) WITHOUT ROWID;
