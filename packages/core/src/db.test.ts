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
          "dispatch_rule",
          "duty_bot",
          "effect_sql_migrations",
          "intake_event",
          "intake_item",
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
          INSERT INTO duty_bot (id, name, mcp_endpoint, enabled)
          VALUES ('bot_kept', 'Kept bot', 'stdio://kept', 1)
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
    const bots = yield* withSql(
      filename,
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        return yield* Schema.decodeUnknownEffect(Schema.Array(IdRow))(
          yield* sql`SELECT id FROM duty_bot ORDER BY id`,
        );
      }),
    );
    assert.deepStrictEqual(
      bots.map((row) => row.id),
      ["bot_kept"],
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
          INSERT INTO duty_bot (id, name, mcp_endpoint, enabled)
          VALUES ('bot_kept', 'Kept bot', 'stdio://kept', 1)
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
    const bots = yield* withSql(
      filename,
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        return yield* Schema.decodeUnknownEffect(Schema.Array(IdRow))(
          yield* sql`SELECT id FROM duty_bot ORDER BY id`,
        );
      }),
    );
    assert.deepStrictEqual(
      bots.map((row) => row.id),
      ["bot_kept"],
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
