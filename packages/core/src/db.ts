import { SqliteClient, SqliteMigrator } from "@effect/sql-sqlite-node";
import { v1BoardColumns } from "@hoppy/shared";
import { Config, Effect, Layer } from "effect";
import { SqlClient } from "effect/sql";
import type { SqlError } from "effect/sql/SqlError";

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
 * One intake item per canonical intake id, and no dispatch schema in v1 (ADR 0006).
 * The unique index fails the migration, and so rolls it back, if two rows already share a
 * reference: neither can be chosen to keep without losing a card's history.
 */
const migration0002IntakeRef = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE UNIQUE INDEX intake_item_intake_ref ON intake_item (intake_ref)`;
  yield* sql`ALTER TABLE intake_item DROP COLUMN duty_bot`;
  yield* sql`DROP TABLE IF EXISTS dispatch_rule`;
  yield* sql`DROP TABLE IF EXISTS duty_bot`;
}).pipe(Effect.asVoid);

/**
 * Keyed lookups for the write-back runner. Each pass asks, per event, whether a request or an
 * attempt names it; without a key every pass rescans the whole append-only log. SQLite does not
 * use an index on a json_extract expression when the other side is a correlated column, so the
 * two payload keys are virtual generated columns, which it does index.
 */
const migration0003WritebackKeys = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    ALTER TABLE intake_event
    ADD COLUMN due_event_id TEXT GENERATED ALWAYS AS (json_extract(payload, '$.dueEventId')) VIRTUAL
  `;
  yield* sql`
    ALTER TABLE intake_event
    ADD COLUMN writeback_id TEXT GENERATED ALWAYS AS (json_extract(payload, '$.writebackId')) VIRTUAL
  `;
  yield* sql`CREATE INDEX intake_event_due_request ON intake_event (type, due_event_id)`;
  yield* sql`CREATE INDEX intake_event_writeback ON intake_event (writeback_id, type)`;
}).pipe(Effect.asVoid);

/**
 * Where an intake item came from, so `get_card` can say which message to read. Items accepted
 * before this migration keep NULL in these columns and are not backfilled. Their `deduped`
 * event does hold the source type and external id inside its dedupe key.
 */
const migration0004ItemOrigin = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE intake_item ADD COLUMN origin_type TEXT`;
  yield* sql`ALTER TABLE intake_item ADD COLUMN origin_id TEXT`;
}).pipe(Effect.asVoid);

/**
 * Subscriptions (ADR 0016): one row per consumer, a log of every change with its actor and
 * time, and the consumers each intake item was routed to. Senders are a JSON array of
 * addresses and domains.
 */
const migration0005Subscriptions = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE subscription (
      consumer TEXT PRIMARY KEY,
      senders TEXT NOT NULL,
      days INTEGER NOT NULL,
      kind TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `;
  yield* sql`
    CREATE TABLE subscription_log (
      id TEXT PRIMARY KEY,
      consumer TEXT NOT NULL,
      action TEXT NOT NULL,
      actor TEXT NOT NULL,
      payload TEXT NOT NULL,
      at TEXT NOT NULL
    )
  `;
  yield* sql`
    CREATE TABLE item_route (
      intake_item_id TEXT NOT NULL,
      consumer TEXT NOT NULL,
      PRIMARY KEY (intake_item_id, consumer)
    )
  `;
}).pipe(Effect.asVoid);

/**
 * Ordered migrations for core.db. Keys are `<id>_<name>`.
 * `0001_initial` is frozen: the first schema and the v1 board column seed.
 */
export const coreMigrations: Record<string, Effect.Effect<void, SqlError, SqlClient.SqlClient>> = {
  "0001_initial": migration0001Initial,
  "0002_intake_ref_unique": migration0002IntakeRef,
  "0003_writeback_keys": migration0003WritebackKeys,
  "0004_item_origin": migration0004ItemOrigin,
  "0005_subscriptions": migration0005Subscriptions,
};

/** Path to core.db. Missing values use an in-memory database. */
export const DbConfig = Config.String("HOPPY_CORE_DB_PATH").pipe(Config.withDefault(":memory:"));

/**
 * Opens core.db and applies its migrations before the client is used.
 * Hoppy intake must not use this layer.
 */
export const CoreDbLive = Layer.unwrap(
  Effect.gen(function* () {
    const filename = yield* DbConfig;
    const sqlite = SqliteClient.layer({
      filename,
      disableWAL: filename === ":memory:",
    });
    const migrator = SqliteMigrator.layer({
      loader: SqliteMigrator.fromRecord(coreMigrations),
    });
    return migrator.pipe(Layer.provideMerge(sqlite));
  }),
);
