import { SqliteClient, SqliteMigrator } from "@effect/sql-sqlite-node";
import { Config, Effect, Layer } from "effect";
import { SqlClient } from "effect/sql";
import type { SqlError } from "effect/sql/SqlError";

const migration0001Initial = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE IF NOT EXISTS intake_source (
      id TEXT PRIMARY KEY,
      type TEXT NOT NULL,
      config TEXT NOT NULL,
      enabled INTEGER NOT NULL
    )
  `;
  yield* sql`
    CREATE TABLE IF NOT EXISTS fetch_cursor (
      source_id TEXT PRIMARY KEY,
      cursor TEXT,
      last_fetched_at TEXT,
      last_error TEXT
    )
  `;
  yield* sql`
    CREATE TABLE IF NOT EXISTS raw_intake (
      id TEXT PRIMARY KEY,
      source_id TEXT NOT NULL,
      external_id TEXT NOT NULL,
      payload TEXT NOT NULL,
      fetched_at TEXT NOT NULL
    )
  `;
  yield* sql`
    CREATE TABLE IF NOT EXISTS canonical_intake (
      id TEXT PRIMARY KEY,
      dedupe_key TEXT NOT NULL UNIQUE,
      first_seen_at TEXT NOT NULL
    )
  `;
  yield* sql`
    CREATE TABLE IF NOT EXISTS intake_link (
      raw_intake_id TEXT NOT NULL,
      canonical_id TEXT NOT NULL
    )
  `;
  yield* sql`
    CREATE TABLE IF NOT EXISTS writeback_queue (
      id TEXT PRIMARY KEY,
      source_id TEXT NOT NULL,
      external_id TEXT NOT NULL,
      action TEXT NOT NULL,
      status TEXT NOT NULL
    )
  `;
  yield* sql`
    INSERT OR IGNORE INTO intake_source (id, type, config, enabled)
    VALUES ('src_gmail', 'gmail', '{}', 1)
  `;
}).pipe(Effect.asVoid);

/**
 * Rebuilds `raw_intake` with a surrogate id, `fetched_cursor`, and one row per
 * source and external id. Adds the handoff columns and drops `intake_link`.
 * `0001_initial` stays frozen.
 */
const migration0002RawIntakeIdentity = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE raw_intake_next (
      id TEXT PRIMARY KEY,
      source_id TEXT NOT NULL,
      external_id TEXT NOT NULL,
      payload TEXT NOT NULL,
      fetched_at TEXT NOT NULL,
      fetched_cursor TEXT NOT NULL,
      canonical_id TEXT,
      UNIQUE (source_id, external_id)
    )
  `;
  yield* sql`
    INSERT INTO raw_intake_next (
      id, source_id, external_id, payload, fetched_at, fetched_cursor, canonical_id
    )
    SELECT r.id, r.source_id, r.external_id, r.payload, r.fetched_at, 'none', NULL
    FROM raw_intake AS r
    WHERE r.rowid IN (
      SELECT MIN(rowid) FROM raw_intake GROUP BY source_id, external_id
    )
  `;
  yield* sql`DROP TABLE raw_intake`;
  yield* sql`ALTER TABLE raw_intake_next RENAME TO raw_intake`;
  yield* sql`ALTER TABLE canonical_intake ADD COLUMN delivered_at TEXT`;
  yield* sql`DROP TABLE intake_link`;
}).pipe(Effect.asVoid);

/**
 * Write-back bookkeeping: attempts, the last failure and when the row last changed, one row
 * per attempt so no outcome is overwritten, and one row per source, message and action so a
 * repeated request cannot queue twice.
 * Rows that already repeat keep the oldest and drop the rest, because the label is applied
 * once either way. `updated_at` of a row that predates the column is its migration time.
 */
const migration0003WritebackProgress = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    DELETE FROM writeback_queue
    WHERE rowid NOT IN (
      SELECT MIN(rowid) FROM writeback_queue GROUP BY source_id, external_id, action
    )
  `;
  yield* sql`ALTER TABLE writeback_queue ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0`;
  yield* sql`ALTER TABLE writeback_queue ADD COLUMN last_error TEXT`;
  yield* sql`ALTER TABLE writeback_queue ADD COLUMN updated_at TEXT NOT NULL DEFAULT ''`;
  yield* sql`
    UPDATE writeback_queue SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  `;
  yield* sql`
    CREATE UNIQUE INDEX writeback_queue_request
    ON writeback_queue (source_id, external_id, action)
  `;
  yield* sql`
    CREATE TABLE writeback_attempt (
      writeback_id TEXT NOT NULL,
      attempt INTEGER NOT NULL,
      error TEXT,
      at TEXT NOT NULL,
      PRIMARY KEY (writeback_id, attempt)
    )
  `;
}).pipe(Effect.asVoid);

/**
 * Ordered migrations for intake.db. Keys are `<id>_<name>`.
 * `0001_initial` is frozen. Later schema changes are new keys.
 */
export const intakeMigrations: Record<
  string,
  Effect.Effect<void, SqlError, SqlClient.SqlClient>
> = {
  "0001_initial": migration0001Initial,
  "0002_raw_intake_identity": migration0002RawIntakeIdentity,
  "0003_writeback_progress": migration0003WritebackProgress,
};

/** Path to intake.db. Missing values use an in-memory database. */
export const DbConfig = Config.String("HOPPY_INTAKE_DB_PATH").pipe(Config.withDefault(":memory:"));

/**
 * Opens intake.db and applies its migrations before the client is used.
 * Hoppy core must not use this layer.
 */
export const IntakeDbLive = Layer.unwrap(
  Effect.gen(function* () {
    const filename = yield* DbConfig;
    const sqlite = SqliteClient.layer({
      filename,
      disableWAL: filename === ":memory:",
    });
    const migrator = SqliteMigrator.layer({
      loader: SqliteMigrator.fromRecord(intakeMigrations),
    });
    return migrator.pipe(Layer.provideMerge(sqlite));
  }),
);
