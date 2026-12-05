import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SqliteClient, SqliteMigrator } from "@effect/sql-sqlite-node";
import { it } from "@effect/vitest";
import { ConfigProvider, Effect, Layer, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { IntakeDbLive, intakeMigrations } from "./db.ts";

/** Same client options as `IntakeDbLive`: WAL for a file, off for memory. */
const clientLayer = (filename: string) =>
  SqliteClient.layer({
    filename,
    disableWAL: filename === ":memory:",
  });

const runMigrations = (filename: string, migrations: typeof intakeMigrations) =>
  SqliteMigrator.run({
    loader: SqliteMigrator.fromRecord(migrations),
  }).pipe(Effect.provide(clientLayer(filename)));

const withSql = <A, E, R>(filename: string, use: Effect.Effect<A, E, R>) =>
  use.pipe(Effect.provide(clientLayer(filename)));

/** Builds `IntakeDbLive` against `filename`, ignoring the process environment. */
const openLive = (filename: string) =>
  Effect.gen(function* () {
    yield* SqlClient.SqlClient;
  }).pipe(
    Effect.provide(IntakeDbLive),
    Effect.provide(
      ConfigProvider.layer(ConfigProvider.fromEnvRecord({ HOPPY_INTAKE_DB_PATH: filename })),
    ),
  );

const NameRow = Schema.Struct({ name: Schema.String });
const MigrationRow = Schema.Struct({
  migrationId: Schema.Number,
  name: Schema.String,
});
const SourceRow = Schema.Struct({
  id: Schema.String,
  type: Schema.String,
  config: Schema.String,
  enabled: Schema.Number,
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
  const filename = join(tmpdir(), `hoppy-intake-${randomUUID()}.db`);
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

const sourceRows = (filename: string) =>
  withSql(
    filename,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      return yield* Schema.decodeUnknownEffect(Schema.Array(SourceRow))(
        yield* sql`SELECT id, type, config, enabled FROM intake_source ORDER BY id`,
      );
    }),
  );

const memoryDb = IntakeDbLive.pipe(
  Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnvRecord({}))),
);

it.layer(memoryDb)((it) => {
  it.effect("a fresh in-memory intake.db migrates to the latest schema", () =>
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
          "canonical_intake",
          "effect_sql_migrations",
          "fetch_cursor",
          "intake_source",
          "raw_intake",
          "writeback_attempt",
          "writeback_queue",
        ],
      );
      const migrations = yield* Schema.decodeUnknownEffect(Schema.Array(MigrationRow))(
        yield* sql`
        SELECT migration_id AS migrationId, name
        FROM effect_sql_migrations
        ORDER BY migration_id
      `,
      );
      assert.deepStrictEqual(migrations, recordedMigrations(intakeMigrations));
      const sources = yield* Schema.decodeUnknownEffect(Schema.Array(SourceRow))(
        yield* sql`SELECT id, type, config, enabled FROM intake_source ORDER BY id`,
      );
      assert.deepStrictEqual(sources, [
        { id: "src_gmail", type: "gmail", config: "{}", enabled: 1 },
      ]);
    }),
  );
});

it.effect("a file-backed intake.db migrated twice is a no-op", () =>
  Effect.gen(function* () {
    const filename = yield* tempDatabase;
    yield* openLive(filename);
    assert.deepStrictEqual(yield* migrationRows(filename), recordedMigrations(intakeMigrations));

    yield* withSql(
      filename,
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`DELETE FROM intake_source WHERE id = 'src_gmail'`;
        yield* sql`
          INSERT INTO intake_source (id, type, config, enabled)
          VALUES ('src_kept', 'tabby', '{}', 0)
        `;
      }),
    );

    yield* openLive(filename);
    const again = yield* runMigrations(filename, intakeMigrations);
    assert.deepStrictEqual([...again], []);
    assert.deepStrictEqual(yield* sourceRows(filename), [
      { id: "src_kept", type: "tabby", config: "{}", enabled: 0 },
    ]);
    assert.deepStrictEqual(yield* migrationRows(filename), recordedMigrations(intakeMigrations));
  }),
);

it.effect("an intake.db at version N upgrades to N+1", () =>
  Effect.gen(function* () {
    const filename = yield* tempDatabase;
    const sampleKey = sampleKeyFor(intakeMigrations);
    const withSample = {
      ...intakeMigrations,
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

    const atN = yield* runMigrations(filename, intakeMigrations);
    assert.deepStrictEqual([...atN], appliedMigrations(intakeMigrations));
    assert.equal((yield* tableNames(filename)).includes("schema_probe"), false);

    yield* withSql(
      filename,
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`DELETE FROM intake_source WHERE id = 'src_gmail'`;
        yield* sql`
          INSERT INTO intake_source (id, type, config, enabled)
          VALUES ('src_kept', 'tabby', '{}', 0)
        `;
      }),
    );

    const upgraded = yield* runMigrations(filename, withSample);
    const latest = recordedMigrations(intakeMigrations).at(-1);
    assert.ok(latest);
    assert.deepStrictEqual([...upgraded], [[latest.migrationId + 1, "sample"] as const]);

    assert.deepStrictEqual(yield* sourceRows(filename), [
      { id: "src_kept", type: "tabby", config: "{}", enabled: 0 },
    ]);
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

const ColumnRow = Schema.Struct({ name: Schema.String });
const RawIdentityRow = Schema.Struct({
  id: Schema.String,
  external_id: Schema.String,
  payload: Schema.String,
  fetched_cursor: Schema.String,
  canonical_id: Schema.NullOr(Schema.String),
});

it.effect("0002_raw_intake_identity upgrades a database still at 0001 and a fresh database", () =>
  Effect.gen(function* () {
    const filename = yield* tempDatabase;
    const initial = intakeMigrations["0001_initial"];
    assert.ok(initial);
    yield* runMigrations(filename, { "0001_initial": initial });
    assert.equal((yield* tableNames(filename)).includes("intake_link"), true);

    yield* withSql(
      filename,
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`
          INSERT INTO raw_intake (id, source_id, external_id, payload, fetched_at)
          VALUES
            ('raw_old_1', 'src_gmail', 'examplemessage1', '{"id":"examplemessage1"}', '2020-01-01T00:00:00.000Z'),
            ('raw_old_dup', 'src_gmail', 'examplemessage1', '{"id":"dup"}', '2020-01-02T00:00:00.000Z')
        `;
        yield* sql`
          INSERT INTO canonical_intake (id, dedupe_key, first_seen_at)
          VALUES ('can_1', 'gmail-examplemessage1', '2020-01-01T00:00:00.000Z')
        `;
        yield* sql`
          INSERT INTO intake_link (raw_intake_id, canonical_id)
          VALUES ('raw_old_1', 'can_1')
        `;
      }),
    );

    yield* runMigrations(filename, intakeMigrations);
    assert.equal((yield* tableNames(filename)).includes("intake_link"), false);

    const upgraded = yield* withSql(
      filename,
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const columns = yield* Schema.decodeUnknownEffect(Schema.Array(ColumnRow))(
          yield* sql`SELECT name FROM pragma_table_info('raw_intake') ORDER BY name`,
        );
        const canonicalColumns = yield* Schema.decodeUnknownEffect(Schema.Array(ColumnRow))(
          yield* sql`SELECT name FROM pragma_table_info('canonical_intake') ORDER BY name`,
        );
        const rows = yield* Schema.decodeUnknownEffect(Schema.Array(RawIdentityRow))(
          yield* sql`
            SELECT id, external_id, payload, fetched_cursor, canonical_id
            FROM raw_intake
            ORDER BY external_id
          `,
        );
        return { columns, canonicalColumns, rows };
      }),
    );
    assert.deepStrictEqual(
      upgraded.columns.map((column) => column.name),
      ["canonical_id", "external_id", "fetched_at", "fetched_cursor", "id", "payload", "source_id"],
    );
    assert.equal(
      upgraded.canonicalColumns.some((column) => column.name === "delivered_at"),
      true,
    );
    assert.deepStrictEqual(upgraded.rows, [
      {
        id: "raw_old_1",
        external_id: "examplemessage1",
        payload: '{"id":"examplemessage1"}',
        fetched_cursor: "none",
        canonical_id: null,
      },
    ]);

    const fresh = yield* tempDatabase;
    yield* runMigrations(fresh, intakeMigrations);
    assert.equal((yield* tableNames(fresh)).includes("intake_link"), false);
    const freshColumns = yield* withSql(
      fresh,
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        return yield* Schema.decodeUnknownEffect(Schema.Array(ColumnRow))(
          yield* sql`SELECT name FROM pragma_table_info('raw_intake') ORDER BY name`,
        );
      }),
    );
    assert.equal(
      freshColumns.some((column) => column.name === "fetched_cursor"),
      true,
    );
    assert.equal(
      freshColumns.some((column) => column.name === "canonical_id"),
      true,
    );
  }),
);

it.effect(
  "0003 keeps a queued write-back, drops a repeated request, and enforces one per message",
  () =>
    Effect.gen(function* () {
      const filename = yield* tempDatabase;
      const { "0003_writeback_progress": _later, ...before } = intakeMigrations;
      yield* runMigrations(filename, before);
      yield* withSql(
        filename,
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* sql`
          INSERT INTO writeback_queue (id, source_id, external_id, action, status) VALUES
            ('wb_first', 'src_gmail', 'examplemessage1', 'mark-handled', 'pending'),
            ('wb_repeat', 'src_gmail', 'examplemessage1', 'mark-handled', 'pending'),
            ('wb_other', 'src_gmail', 'examplemessage2', 'mark-handled', 'pending')
        `;
        }),
      );
      yield* openLive(filename);
      yield* withSql(
        filename,
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const rows = yield* sql`
          SELECT id, status, attempts, last_error AS lastError, updated_at <> '' AS stamped
          FROM writeback_queue ORDER BY id
        `;
          assert.deepStrictEqual(
            rows.map((row) => ({ ...row })),
            [
              { id: "wb_first", status: "pending", attempts: 0, lastError: null, stamped: 1 },
              { id: "wb_other", status: "pending", attempts: 0, lastError: null, stamped: 1 },
            ],
          );
          const duplicate = yield* Effect.result(
            sql`
            INSERT INTO writeback_queue (id, source_id, external_id, action, status, updated_at)
            VALUES ('wb_again', 'src_gmail', 'examplemessage1', 'mark-handled', 'pending', 'x')
          `,
          );
          assert.equal(duplicate._tag, "Failure");
        }),
      );
    }),
);
