import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "@effect/vitest";
import { ConfigProvider, Effect, Layer, Schema } from "effect";
import { SecureRandom } from "effect/crypto";
import { SqlClient } from "effect/sql";
import { CanonicalIntakeRepo, CanonicalIntakeRepoLive } from "./canonical-intake-repo.ts";
import { IntakeDbLive } from "./db.ts";

const Sample = Schema.Struct({
  source: Schema.Literals(["src_gmail", "src_gmail_2", "src_tabby"]),
  external: Schema.Literals(["message_1", "message_2", "message_3"]),
});

it.effect.prop(
  "issue 3: persisted batches retain one canonical row per source type and external id",
  { items: Schema.Array(Sample).check(Schema.isMaxLength(15)) },
  ({ items }) =>
    Effect.gen(function* () {
      const path = join(tmpdir(), `hoppy-dedupe-${randomUUID()}.db`);
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          for (const suffix of ["", "-wal", "-shm", "-journal"])
            rmSync(`${path}${suffix}`, { force: true });
        }),
      );
      const db = IntakeDbLive.pipe(
        Layer.provide(
          ConfigProvider.layer(ConfigProvider.fromEnvRecord({ HOPPY_INTAKE_DB_PATH: path })),
        ),
      );
      const repo = CanonicalIntakeRepoLive.pipe(
        Layer.provide(SecureRandom.layerWebCrypto),
        Layer.provideMerge(db),
      );
      for (let batch = 0; batch < 3; batch++) {
        yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const store = yield* CanonicalIntakeRepo;
          yield* sql`INSERT OR IGNORE INTO intake_source (id, type, config, enabled) VALUES ('src_gmail_2', 'gmail', '{}', 0), ('src_tabby', 'tabby', '{}', 0)`;
          for (const [index, item] of items.entries()) {
            if (index % 3 !== batch) continue;
            const at = `2024-01-0${batch + 1}T00:00:00.000Z`;
            yield* sql`INSERT OR IGNORE INTO raw_intake (id, source_id, external_id, payload, fetched_at, fetched_cursor) VALUES (${`raw_${index}`}, ${item.source}, ${item.external}, '{}', ${at}, 'none')`;
          }
          yield* store.canonicalizeQueue;
        }).pipe(Effect.provide(repo));
      }
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const store = yield* CanonicalIntakeRepo;
        const raw =
          yield* sql`SELECT s.type, r.external_id, r.fetched_at, r.canonical_id FROM raw_intake r JOIN intake_source s ON s.id = r.source_id ORDER BY r.rowid`;
        const canonical = yield* sql`SELECT id, first_seen_at FROM canonical_intake ORDER BY rowid`;
        const groups = new Map<string, { id: unknown; at: unknown }>();
        for (const row of raw) {
          const key = JSON.stringify([row.type, row.external_id]);
          const first = groups.get(key);
          if (first === undefined) groups.set(key, { id: row.canonical_id, at: row.fetched_at });
          else assert.equal(row.canonical_id, first.id);
          assert.ok(row.canonical_id);
        }
        assert.equal(canonical.length, groups.size);
        assert.equal(new Set([...groups.values()].map((item) => item.id)).size, groups.size);
        for (const item of groups.values())
          assert.ok(canonical.some((row) => row.id === item.id && row.first_seen_at === item.at));
        yield* store.canonicalizeQueue;
        assert.deepStrictEqual(
          yield* sql`SELECT id, first_seen_at FROM canonical_intake ORDER BY rowid`,
          canonical,
        );
      }).pipe(Effect.provide(repo));
    }),
  { timeout: 30000 },
);
