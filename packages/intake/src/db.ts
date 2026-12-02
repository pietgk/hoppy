import { SqliteClient, SqliteMigrator } from "@effect/sql-sqlite-node";
import { Context, Effect, Layer } from "effect";
import { SqlClient } from "effect/sql";

/** Marker that intake.db schema and the Gmail source row have been applied. */
export class IntakeSchema extends Context.Service<IntakeSchema, { readonly ready: true }>()(
  "@hoppy/intake/IntakeSchema",
) {}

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
export const intakeMigrations: Record<string, Effect.Effect<void, unknown, SqlClient.SqlClient>> = {
  "0001_initial": migration0001Initial,
};

const migrate = Effect.gen(function* () {
  yield* SqliteMigrator.run({
    loader: SqliteMigrator.fromRecord(intakeMigrations),
  });
  return { ready: true as const };
});

/** Opens intake.db. Hoppy core must not use this layer. */
export const IntakeDbLive = Layer.unwrap(
  Effect.sync(() => {
    const filename = process.env.HOPPY_INTAKE_DB_PATH ?? ":memory:";
    const sqlite = SqliteClient.layer({
      filename,
      disableWAL: filename === ":memory:",
    });
    return Layer.effect(IntakeSchema, migrate).pipe(Layer.provideMerge(sqlite));
  }),
);
