import { IntakeSourceType, UnknownIntake, UnknownWritebackTarget } from "@hoppy/shared";
import { Context, DateTime, Effect, Layer, Schema } from "effect";
import { SecureRandom } from "effect/crypto";
import { SqlClient, SqlSchema } from "effect/sql";
import type { SqlError } from "effect/sql/SqlError";
import { dedupeIntakes } from "./dedupe.ts";

const Empty = Schema.Struct({});
const QueueRow = Schema.Struct({
  id: Schema.String,
  external_id: Schema.String,
  fetched_at: Schema.String,
  type: IntakeSourceType,
});
const Row = Schema.Struct({
  id: Schema.String,
  dedupe_key: Schema.String,
  first_seen_at: Schema.String,
  delivered_at: Schema.NullOr(Schema.String),
  source_id: Schema.String,
  type: IntakeSourceType,
  external_id: Schema.String,
  payload: Schema.String,
});
type Row = typeof Row.Type;
const Id = Schema.Struct({ id: Schema.String });
const Insert = Schema.Struct({ id: Schema.String, key: Schema.String, at: Schema.String });
const Link = Schema.Struct({ id: Schema.String, key: Schema.String });
const Limit = Schema.Struct({ limit: Schema.Number });
const Ids = Schema.Struct({ ids: Schema.Array(Schema.String) });
const Ack = Schema.Struct({ ids: Schema.Array(Schema.String), at: Schema.String });
const Target = Schema.Struct({ sourceId: Schema.String, externalId: Schema.String });
const Writeback = Schema.Struct({
  id: Schema.String,
  sourceId: Schema.String,
  externalId: Schema.String,
  action: Schema.Literal("mark-handled"),
});
type DbError = SqlError | Schema.SchemaError;

export class CanonicalIntakeRepo extends Context.Service<
  CanonicalIntakeRepo,
  {
    readonly canonicalizeQueue: Effect.Effect<void, DbError>;
    readonly listUndelivered: (limit: number) => Effect.Effect<ReadonlyArray<Row>, DbError>;
    readonly get: (id: string) => Effect.Effect<Row, DbError | UnknownIntake>;
    readonly acknowledge: (
      ids: ReadonlyArray<string>,
    ) => Effect.Effect<{ ids: ReadonlyArray<string> }, DbError | UnknownIntake>;
    readonly enqueueWriteback: (target: {
      sourceId: string;
      externalId: string;
      action: "mark-handled";
    }) => Effect.Effect<
      {
        id: string;
        sourceId: string;
        externalId: string;
        action: "mark-handled";
        status: "pending";
      },
      DbError | UnknownWritebackTarget
    >;
  }
>()("@hoppy/intake/CanonicalIntakeRepo") {}

export const CanonicalIntakeRepoLive = Layer.effect(
  CanonicalIntakeRepo,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const random = yield* SecureRandom.SecureRandom;
    const queued = SqlSchema.findAll({
      Request: Empty,
      Result: QueueRow,
      execute: () =>
        sql`SELECT r.id, r.external_id, r.fetched_at, s.type FROM raw_intake r JOIN intake_source s ON s.id = r.source_id WHERE r.canonical_id IS NULL ORDER BY r.rowid`,
    });
    const insert = SqlSchema.void({
      Request: Insert,
      execute: (r) =>
        sql`INSERT INTO canonical_intake (id, dedupe_key, first_seen_at) VALUES (${r.id}, ${r.key}, ${r.at}) ON CONFLICT (dedupe_key) DO NOTHING`,
    });
    const link = SqlSchema.void({
      Request: Link,
      execute: (r) =>
        sql`UPDATE raw_intake SET canonical_id = (SELECT id FROM canonical_intake WHERE dedupe_key = ${r.key}) WHERE id = ${r.id}`,
    });
    const list = SqlSchema.findAll({
      Request: Limit,
      Result: Row,
      execute: (r) =>
        sql`SELECT c.id, c.dedupe_key, c.first_seen_at, c.delivered_at, r.source_id, s.type, r.external_id, r.payload FROM canonical_intake c JOIN raw_intake r ON r.rowid = (SELECT MIN(rowid) FROM raw_intake WHERE canonical_id = c.id) JOIN intake_source s ON s.id = r.source_id WHERE c.delivered_at IS NULL ORDER BY c.first_seen_at, c.rowid LIMIT ${r.limit}`,
    });
    const get = SqlSchema.findAll({
      Request: Id,
      Result: Row,
      execute: (r) =>
        sql`SELECT c.id, c.dedupe_key, c.first_seen_at, c.delivered_at, r.source_id, s.type, r.external_id, r.payload FROM canonical_intake c JOIN raw_intake r ON r.rowid = (SELECT MIN(rowid) FROM raw_intake WHERE canonical_id = c.id) JOIN intake_source s ON s.id = r.source_id WHERE c.id = ${r.id}`,
    });
    const known = SqlSchema.findAll({
      Request: Ids,
      Result: Id,
      execute: (r) => sql`SELECT id FROM canonical_intake WHERE id IN ${sql.in(r.ids)}`,
    });
    const ack = SqlSchema.void({
      Request: Ack,
      execute: (r) =>
        sql`UPDATE canonical_intake SET delivered_at = ${r.at} WHERE id IN ${sql.in(r.ids)} AND delivered_at IS NULL`,
    });
    const target = SqlSchema.findAll({
      Request: Target,
      Result: Id,
      execute: (r) =>
        sql`SELECT id FROM raw_intake WHERE source_id = ${r.sourceId} AND external_id = ${r.externalId} LIMIT 1`,
    });
    const enqueue = SqlSchema.void({
      Request: Writeback,
      execute: (r) =>
        sql`INSERT INTO writeback_queue (id, source_id, external_id, action, status) VALUES (${r.id}, ${r.sourceId}, ${r.externalId}, ${r.action}, 'pending')`,
    });
    const canonicalizeQueue = sql.withTransaction(
      Effect.gen(function* () {
        const rows = yield* queued({});
        const batch = dedupeIntakes(
          rows.map((r) => ({ sourceType: r.type, externalId: r.external_id })),
        );
        for (const item of batch.canonical) {
          const index = batch.links.findIndex((l) => l.dedupeKey === item.dedupeKey);
          const first = rows[index];
          if (first === undefined) continue;
          yield* insert({
            id: `can_${yield* random.uuidV4()}`,
            key: item.dedupeKey,
            at: first.fetched_at,
          });
        }
        for (const [index, item] of batch.links.entries()) {
          const raw = rows[index];
          if (raw !== undefined) yield* link({ id: raw.id, key: item.dedupeKey });
        }
      }),
    );
    return {
      canonicalizeQueue,
      listUndelivered: (limit) => list({ limit }),
      get: (id) =>
        get({ id }).pipe(
          Effect.flatMap((rows) =>
            rows[0] === undefined
              ? Effect.fail(new UnknownIntake({ ids: [id] }))
              : Effect.succeed(rows[0]),
          ),
        ),
      acknowledge: (input) =>
        sql.withTransaction(
          Effect.gen(function* () {
            const ids = [...new Set(input)];
            if (ids.length === 0) return { ids };
            const found = yield* known({ ids });
            const missing = ids.filter((id) => !found.some((row) => row.id === id));
            if (missing.length) return yield* new UnknownIntake({ ids: missing });
            yield* ack({ ids, at: DateTime.formatIso(yield* DateTime.now) });
            return { ids };
          }),
        ),
      enqueueWriteback: (input) =>
        sql.withTransaction(
          Effect.gen(function* () {
            if ((yield* target(input)).length === 0)
              return yield* new UnknownWritebackTarget(input);
            const id = `wb_${yield* random.uuidV4()}`;
            yield* enqueue({ id, ...input });
            return { id, ...input, status: "pending" as const };
          }),
        ),
    };
  }),
);
