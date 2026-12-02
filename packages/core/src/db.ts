import { SqliteClient, SqliteMigrator } from "@effect/sql-sqlite-node";
import { v1BoardColumns } from "@hoppy/shared";
import { Context, Effect, Layer } from "effect";
import { SqlClient } from "effect/sql";

/** Marker that core.db schema and seed have been applied. Only this package opens core.db. */
export class CoreSchema extends Context.Service<CoreSchema, { readonly ready: true }>()(
  "@hoppy/core/CoreSchema",
) {}

const migration0001Initial = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE IF NOT EXISTS intake_item (
      id TEXT PRIMARY KEY,
      intake_ref TEXT NOT NULL,
      kind TEXT NOT NULL,
      title TEXT NOT NULL,
      summary TEXT NOT NULL,
      intake_status TEXT NOT NULL,
      duty_bot TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `;
  yield* sql`
    CREATE TABLE IF NOT EXISTS board_column (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      sort_order INTEGER NOT NULL,
      maps_to_status TEXT NOT NULL
    )
  `;
  yield* sql`
    CREATE TABLE IF NOT EXISTS board_card (
      id TEXT PRIMARY KEY,
      intake_item_id TEXT,
      column_id TEXT NOT NULL,
      rank TEXT NOT NULL,
      title TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `;
  yield* sql`
    CREATE TABLE IF NOT EXISTS intake_event (
      id TEXT PRIMARY KEY,
      intake_item_id TEXT,
      card_id TEXT,
      type TEXT NOT NULL,
      actor TEXT NOT NULL,
      payload TEXT NOT NULL,
      at TEXT NOT NULL
    )
  `;
  yield* sql`
    CREATE TABLE IF NOT EXISTS duty_bot (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      mcp_endpoint TEXT NOT NULL,
      enabled INTEGER NOT NULL
    )
  `;
  yield* sql`
    CREATE TABLE IF NOT EXISTS dispatch_rule (
      id TEXT PRIMARY KEY,
      match TEXT NOT NULL,
      duty_bot_id TEXT NOT NULL,
      priority INTEGER NOT NULL
    )
  `;
  for (const column of v1BoardColumns) {
    yield* sql`
      INSERT OR IGNORE INTO board_column (id, name, sort_order, maps_to_status)
      VALUES (${column.id}, ${column.name}, ${column.sortOrder}, ${column.mapsToStatus})
    `;
  }
}).pipe(Effect.asVoid);

/**
 * Ordered migrations for core.db. Keys are `<id>_<name>`.
 * `0001_initial` is the current schema and the v1 board column seed.
 */
export const coreMigrations: Record<string, Effect.Effect<void, unknown, SqlClient.SqlClient>> = {
  "0001_initial": migration0001Initial,
};

const migrate = Effect.gen(function* () {
  yield* SqliteMigrator.run({
    loader: SqliteMigrator.fromRecord(coreMigrations),
  });
  return { ready: true as const };
});

/** Opens core.db. Hoppy intake must not use this layer. */
export const CoreDbLive = Layer.unwrap(
  Effect.sync(() => {
    const filename = process.env.HOPPY_CORE_DB_PATH ?? ":memory:";
    const sqlite = SqliteClient.layer({
      filename,
      disableWAL: filename === ":memory:",
    });
    return Layer.effect(CoreSchema, migrate).pipe(Layer.provideMerge(sqlite));
  }),
);
