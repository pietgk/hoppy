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
 * Ordered migrations for intake.db. Keys are `<id>_<name>`.
 * `0001_initial` is the current schema and the Gmail intake source seed.
 */
export const intakeMigrations: Record<
  string,
  Effect.Effect<void, SqlError, SqlClient.SqlClient>
> = {
  "0001_initial": migration0001Initial,
};

/**
 * Opens intake.db and applies its migrations before the client is used.
 * Hoppy core must not use this layer.
 */
export const IntakeDbLive = Layer.unwrap(
  Effect.gen(function* () {
    const filename = yield* Config.String("HOPPY_INTAKE_DB_PATH").pipe(
      Config.withDefault(":memory:"),
    );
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
