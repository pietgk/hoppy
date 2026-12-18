import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SqliteClient, SqliteMigrator } from "@effect/sql-sqlite-node";
import { it } from "@effect/vitest";
import { BoardColumn, v1BoardColumns } from "@hoppy/shared";
import { ConfigProvider, Effect, Layer, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { CoreDbLive, coreMigrations } from "./db.ts";

/** Same client options as `CoreDbLive`: WAL for a file, off for memory. */
const clientLayer = (filename: string) =>
  SqliteClient.layer({
    filename,
    disableWAL: filename === ":memory:",
  });

const runMigrations = (filename: string, migrations: typeof coreMigrations) =>
  SqliteMigrator.run({
    loader: SqliteMigrator.fromRecord(migrations),
  }).pipe(Effect.provide(clientLayer(filename)));

const withSql = <A, E, R>(filename: string, use: Effect.Effect<A, E, R>) =>
  use.pipe(Effect.provide(clientLayer(filename)));

/** Builds `CoreDbLive` against `filename`, ignoring the process environment. */
const openLive = (filename: string) =>
  Effect.gen(function* () {
    yield* SqlClient.SqlClient;
  }).pipe(
    Effect.provide(CoreDbLive),
    Effect.provide(
      ConfigProvider.layer(ConfigProvider.fromEnvRecord({ HOPPY_CORE_DB_PATH: filename })),
    ),
  );

const NameRow = Schema.Struct({ name: Schema.String });
const IdRow = Schema.Struct({ id: Schema.String });
const MigrationRow = Schema.Struct({
  migrationId: Schema.Number,
  name: Schema.String,
});
const ProbeRow = Schema.Struct({
  id: Schema.Number,
  note: Schema.String,
});

const recordedMigrations = (migrations: Readonly<Record<string, unknown>>) =>
  Object.keys(migrations)
    .map((key) => {
      const match = /^(\d+)_(.+)$/.exec(key);
      assert.ok(match, key);
      const id = match[1];
      const name = match[2];
      assert.ok(id !== undefined && name !== undefined);
      return { migrationId: Number(id), name };
    })
    .sort((left, right) => left.migrationId - right.migrationId);

const appliedMigrations = (migrations: Readonly<Record<string, unknown>>) =>
  recordedMigrations(migrations).map((row) => [row.migrationId, row.name] as const);

/** Next id after the production record. The sample migration stays in this test. */
const sampleKeyFor = (migrations: Readonly<Record<string, unknown>>): string => {
  const latest = recordedMigrations(migrations).at(-1);
  assert.ok(latest);
  const key = `${String(latest.migrationId + 1).padStart(4, "0")}_sample`;
  assert.equal(Object.hasOwn(migrations, key), false);
  return key;
};

const tempDatabase = Effect.gen(function* () {
  const filename = join(tmpdir(), `hoppy-core-${randomUUID()}.db`);
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      for (const suffix of ["", "-wal", "-shm", "-journal"]) {
        rmSync(`${filename}${suffix}`, { force: true });
      }
    }),
  );
  return filename;
});

const tableNames = (filename: string) =>
  withSql(
    filename,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const rows = yield* Schema.decodeUnknownEffect(Schema.Array(NameRow))(
        yield* sql`
          SELECT name FROM sqlite_master
          WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
          ORDER BY name
        `,
      );
      return rows.map((row) => row.name);
    }),
  );

const migrationRows = (filename: string) =>
  withSql(
    filename,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      return yield* Schema.decodeUnknownEffect(Schema.Array(MigrationRow))(
        yield* sql`
          SELECT migration_id AS migrationId, name
          FROM effect_sql_migrations
          ORDER BY migration_id
        `,
      );
    }),
  );

const memoryDb = CoreDbLive.pipe(
  Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnvRecord({}))),
);

it.layer(memoryDb)((it) => {
  it.effect("a fresh in-memory core.db migrates to the latest schema", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const tables = yield* Schema.decodeUnknownEffect(Schema.Array(NameRow))(
        yield* sql`
        SELECT name FROM sqlite_master
        WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
        ORDER BY name
      `,
      );
      assert.deepStrictEqual(
        tables.map((row) => row.name),
        [
          "board_card",
          "board_column",
          "effect_sql_migrations",
          "intake_event",
          "intake_item",
          "item_route",
          "subscription",
          "subscription_log",
        ],
      );
      const migrations = yield* Schema.decodeUnknownEffect(Schema.Array(MigrationRow))(
        yield* sql`
        SELECT migration_id AS migrationId, name
        FROM effect_sql_migrations
        ORDER BY migration_id
      `,
      );
      assert.deepStrictEqual(migrations, recordedMigrations(coreMigrations));
      const columns = yield* Schema.decodeUnknownEffect(Schema.Array(BoardColumn))(
        yield* sql`
        SELECT id, name, sort_order AS sortOrder, maps_to_status AS mapsToStatus
        FROM board_column
        ORDER BY sort_order
      `,
      );
      assert.deepStrictEqual(columns, v1BoardColumns);
    }),
  );
});

it.effect("a file-backed core.db migrated twice is a no-op", () =>
  Effect.gen(function* () {
    const filename = yield* tempDatabase;
    yield* openLive(filename);
    assert.deepStrictEqual(yield* migrationRows(filename), recordedMigrations(coreMigrations));

    yield* withSql(
      filename,
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`DELETE FROM board_column WHERE id = 'col_handled'`;
        yield* sql`
          INSERT INTO intake_item (
            id, intake_ref, kind, title, summary, intake_status, created_at, updated_at
          )
          VALUES (
            'item_kept', 'ref_kept', 'gmail', 'Kept item', 'Kept summary', 'new',
            '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z'
          )
        `;
      }),
    );

    yield* openLive(filename);
    const again = yield* runMigrations(filename, coreMigrations);
    assert.deepStrictEqual([...again], []);

    const columns = yield* withSql(
      filename,
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        return yield* Schema.decodeUnknownEffect(Schema.Array(IdRow))(
          yield* sql`SELECT id FROM board_column ORDER BY id`,
        );
      }),
    );
    assert.deepStrictEqual(
      columns.map((row) => row.id),
      ["col_needs_you", "col_new"],
    );
    const items = yield* withSql(
      filename,
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        return yield* Schema.decodeUnknownEffect(Schema.Array(IdRow))(
          yield* sql`SELECT id FROM intake_item ORDER BY id`,
        );
      }),
    );
    assert.deepStrictEqual(
      items.map((row) => row.id),
      ["item_kept"],
    );
    assert.deepStrictEqual(yield* migrationRows(filename), recordedMigrations(coreMigrations));
  }),
);

it.effect("a core.db at version N upgrades to N+1", () =>
  Effect.gen(function* () {
    const filename = yield* tempDatabase;
    const sampleKey = sampleKeyFor(coreMigrations);
    const withSample = {
      ...coreMigrations,
      [sampleKey]: Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`
          CREATE TABLE schema_probe (
            id INTEGER PRIMARY KEY,
            note TEXT NOT NULL
          )
        `;
        yield* sql`INSERT INTO schema_probe (id, note) VALUES (1, 'n-plus-one')`;
      }).pipe(Effect.asVoid),
    };

    const atN = yield* runMigrations(filename, coreMigrations);
    assert.deepStrictEqual([...atN], appliedMigrations(coreMigrations));
    assert.equal((yield* tableNames(filename)).includes("schema_probe"), false);

    yield* withSql(
      filename,
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`DELETE FROM board_column WHERE id = 'col_new'`;
        yield* sql`
          INSERT INTO intake_item (
            id, intake_ref, kind, title, summary, intake_status, created_at, updated_at
          )
          VALUES (
            'item_kept', 'ref_kept', 'gmail', 'Kept item', 'Kept summary', 'new',
            '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z'
          )
        `;
      }),
    );

    const upgraded = yield* runMigrations(filename, withSample);
    const latest = recordedMigrations(coreMigrations).at(-1);
    assert.ok(latest);
    assert.deepStrictEqual([...upgraded], [[latest.migrationId + 1, "sample"] as const]);

    const columns = yield* withSql(
      filename,
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        return yield* Schema.decodeUnknownEffect(Schema.Array(IdRow))(
          yield* sql`SELECT id FROM board_column ORDER BY id`,
        );
      }),
    );
    assert.deepStrictEqual(
      columns.map((row) => row.id),
      ["col_handled", "col_needs_you"],
    );
    const items = yield* withSql(
      filename,
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        return yield* Schema.decodeUnknownEffect(Schema.Array(IdRow))(
          yield* sql`SELECT id FROM intake_item ORDER BY id`,
        );
      }),
    );
    assert.deepStrictEqual(
      items.map((row) => row.id),
      ["item_kept"],
    );
    const probe = yield* withSql(
      filename,
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        return yield* Schema.decodeUnknownEffect(Schema.Array(ProbeRow))(
          yield* sql`SELECT id, note FROM schema_probe ORDER BY id`,
        );
      }),
    );
    assert.deepStrictEqual(probe, [{ id: 1, note: "n-plus-one" }]);
    assert.deepStrictEqual(yield* migrationRows(filename), recordedMigrations(withSample));

    const again = yield* runMigrations(filename, withSample);
    assert.deepStrictEqual([...again], []);
    assert.equal((yield* tableNames(filename)).includes("schema_probe"), true);
  }),
);

/** The `0001_initial` schema as a core.db had it before `0002`, for upgrade tests. */
const versionOne = { "0001_initial": coreMigrations["0001_initial"] } as typeof coreMigrations;

const insertV1Item = (id: string, ref: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      INSERT INTO intake_item (
        id, intake_ref, kind, title, summary, intake_status, duty_bot, created_at, updated_at
      )
      VALUES (
        ${id}, ${ref}, 'gmail', 'Application received — Example Co', 'Thanks', 'needs-you',
        'bot_example', '2026-01-01T00:00:00Z', '2026-01-02T00:00:00Z'
      )
    `;
    yield* sql`
      INSERT INTO board_card (id, intake_item_id, column_id, rank, title, updated_at)
      VALUES (${`card_${id}`}, ${id}, 'col_needs_you', '000000000001', 'Kept card', '2026-01-02T00:00:00Z')
    `;
    yield* sql`
      INSERT INTO intake_event (id, intake_item_id, card_id, type, actor, payload, at)
      VALUES (${`evt_${id}`}, ${id}, ${`card_${id}`}, 'received', 'hoppy-core', '{}', '2026-01-01T00:00:00Z')
    `;
  });

const Counts = Schema.Struct({
  items: Schema.Number,
  cards: Schema.Number,
  events: Schema.Number,
  columns: Schema.Number,
});

const counts = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* Schema.decodeUnknownEffect(Schema.Array(Counts))(
    yield* sql`
      SELECT
        (SELECT COUNT(*) FROM intake_item) AS items,
        (SELECT COUNT(*) FROM board_card) AS cards,
        (SELECT COUNT(*) FROM intake_event) AS events,
        (SELECT COUNT(*) FROM board_column) AS columns
    `,
  );
  return rows[0];
});

it.effect("0002 upgrades a version-1 core.db, keeps its rows and drops the dispatch schema", () =>
  Effect.gen(function* () {
    const filename = yield* tempDatabase;
    yield* runMigrations(filename, versionOne);
    yield* withSql(
      filename,
      Effect.gen(function* () {
        yield* insertV1Item("item_a", "ref_a");
        yield* insertV1Item("item_b", "ref_b");
      }),
    );
    assert.equal((yield* tableNames(filename)).includes("duty_bot"), true);

    yield* openLive(filename);

    assert.deepStrictEqual(yield* migrationRows(filename), [
      { migrationId: 1, name: "initial" },
      { migrationId: 2, name: "intake_ref_unique" },
      { migrationId: 3, name: "writeback_keys" },
      { migrationId: 4, name: "item_origin" },
      { migrationId: 5, name: "subscriptions" },
    ]);
    assert.deepStrictEqual(yield* tableNames(filename), [
      "board_card",
      "board_column",
      "effect_sql_migrations",
      "intake_event",
      "intake_item",
      "item_route",
      "subscription",
      "subscription_log",
    ]);
    const after = yield* withSql(
      filename,
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const columnNames = yield* Schema.decodeUnknownEffect(Schema.Array(NameRow))(
          yield* sql`SELECT name FROM pragma_table_info('intake_item') ORDER BY cid`,
        );
        return { columnNames: columnNames.map((row) => row.name), counts: yield* counts };
      }),
    );
    assert.deepStrictEqual(after.columnNames, [
      "id",
      "intake_ref",
      "kind",
      "title",
      "summary",
      "intake_status",
      "created_at",
      "updated_at",
      "origin_type",
      "origin_id",
    ]);
    assert.deepStrictEqual(after.counts, { items: 2, cards: 2, events: 2, columns: 3 });

    // A second open (a restart) changes nothing.
    yield* openLive(filename);
    assert.deepStrictEqual(yield* withSql(filename, counts), {
      items: 2,
      cards: 2,
      events: 2,
      columns: 3,
    });
  }),
);

it.effect("a second intake item cannot reuse an intake reference", () =>
  Effect.gen(function* () {
    const filename = yield* tempDatabase;
    yield* openLive(filename);
    const insert = (id: string) =>
      withSql(
        filename,
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* sql`
            INSERT INTO intake_item (
              id, intake_ref, kind, title, summary, intake_status, created_at, updated_at
            )
            VALUES (${id}, 'ref_same', 'gmail', 'T', 'S', 'new', 'now', 'now')
          `;
        }),
      );
    yield* insert("item_1");
    const second = yield* Effect.result(insert("item_2"));
    assert.equal(second._tag, "Failure");
  }),
);

it.effect("0002 refuses a core.db that already holds duplicate intake references", () =>
  Effect.gen(function* () {
    const filename = yield* tempDatabase;
    yield* runMigrations(filename, versionOne);
    yield* withSql(
      filename,
      Effect.gen(function* () {
        yield* insertV1Item("item_a", "ref_same");
        yield* insertV1Item("item_b", "ref_same");
      }),
    );

    const upgraded = yield* Effect.result(openLive(filename));
    assert.equal(upgraded._tag, "Failure");

    // The failed migration rolled back: still version 1, nothing dropped, nothing lost.
    assert.deepStrictEqual(yield* migrationRows(filename), [{ migrationId: 1, name: "initial" }]);
    assert.equal((yield* tableNames(filename)).includes("duty_bot"), true);
    assert.deepStrictEqual(yield* withSql(filename, counts), {
      items: 2,
      cards: 2,
      events: 2,
      columns: 3,
    });
  }),
);
