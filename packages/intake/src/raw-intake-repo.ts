import { Context, DateTime, Effect, Layer, Schema } from "effect";
import { SecureRandom } from "effect/crypto";
import { SqlClient, SqlSchema } from "effect/sql";
import type { SqlError } from "effect/sql/SqlError";

/** Seeded intake source id. Matches the `intake_source` row in intake.db. */
export const gmailSourceId = "src_gmail";

const ExternalId = Schema.Struct({
  external_id: Schema.String,
});

const InsertRequest = Schema.Struct({
  id: Schema.String,
  externalId: Schema.String,
  payload: Schema.String,
  fetchedAt: Schema.String,
  fetchedCursor: Schema.String,
});

const CursorRequest = Schema.Struct({
  cursor: Schema.String,
  fetchedAt: Schema.String,
  notice: Schema.NullOr(Schema.String),
});

const LastErrorRequest = Schema.Struct({
  fetchedAt: Schema.String,
  message: Schema.String,
});

const Empty = Schema.Struct({});

export interface RawIntakeRow {
  readonly externalId: string;
  readonly payload: string;
}

export interface CommitFetch {
  readonly rows: ReadonlyArray<RawIntakeRow>;
  readonly fetchedAt: string;
  readonly fetchedCursor: string;
  readonly cursor: string;
  readonly notice: string | null;
}

export interface RawIntakeRepoShape {
  /** Ids already stored for this intake source. Used to skip `messages.get`. */
  readonly knownExternalIds: Effect.Effect<ReadonlyArray<string>, SqlError | Schema.SchemaError>;
  /**
   * Inserts raw intakes and the fetch cursor in one transaction.
   * A conflicting `(source_id, external_id)` inserts nothing and is omitted.
   */
  readonly commitFetch: (
    input: CommitFetch,
  ) => Effect.Effect<ReadonlyArray<string>, SqlError | Schema.SchemaError>;
  readonly recordLastError: (message: string) => Effect.Effect<void, SqlError | Schema.SchemaError>;
}

/** `raw_intake` and `fetch_cursor` for the Gmail intake source. */
export class RawIntakeRepo extends Context.Service<RawIntakeRepo, RawIntakeRepoShape>()(
  "@hoppy/intake/RawIntakeRepo",
) {}

export const RawIntakeRepoLive = Layer.effect(
  RawIntakeRepo,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const random = yield* SecureRandom.SecureRandom;
    const findKnown = SqlSchema.findAll({
      Request: Empty,
      Result: ExternalId,
      execute: () => sql`SELECT external_id FROM raw_intake WHERE source_id = ${gmailSourceId}`,
    });
    const insertRaw = SqlSchema.findAll({
      Request: InsertRequest,
      Result: ExternalId,
      execute: (request) => sql`
        INSERT INTO raw_intake (
          id, source_id, external_id, payload, fetched_at, fetched_cursor
        )
        VALUES (
          ${request.id},
          ${gmailSourceId},
          ${request.externalId},
          ${request.payload},
          ${request.fetchedAt},
          ${request.fetchedCursor}
        )
        ON CONFLICT (source_id, external_id) DO NOTHING
        RETURNING external_id
      `,
    });
    const upsertCursor = SqlSchema.void({
      Request: CursorRequest,
      execute: (request) => sql`
        INSERT INTO fetch_cursor (source_id, cursor, last_fetched_at, last_error)
        VALUES (${gmailSourceId}, ${request.cursor}, ${request.fetchedAt}, ${request.notice})
        ON CONFLICT(source_id) DO UPDATE SET
          cursor = excluded.cursor,
          last_fetched_at = excluded.last_fetched_at,
          last_error = excluded.last_error
      `,
    });
    const writeError = SqlSchema.void({
      Request: LastErrorRequest,
      execute: (request) => sql`
        INSERT INTO fetch_cursor (source_id, cursor, last_fetched_at, last_error)
        VALUES (${gmailSourceId}, ${null}, ${request.fetchedAt}, ${request.message})
        ON CONFLICT(source_id) DO UPDATE SET
          last_fetched_at = excluded.last_fetched_at,
          last_error = excluded.last_error
      `,
    });

    const knownExternalIds = findKnown({}).pipe(
      Effect.map((rows) => rows.map((row) => row.external_id)),
    );
    const commitFetch = (input: CommitFetch) =>
      sql.withTransaction(
        Effect.gen(function* () {
          const inserted: Array<string> = [];
          for (const row of input.rows) {
            const id = `raw_${yield* random.uuidV4()}`;
            const returned = yield* insertRaw({
              id,
              externalId: row.externalId,
              payload: row.payload,
              fetchedAt: input.fetchedAt,
              fetchedCursor: input.fetchedCursor,
            });
            for (const item of returned) inserted.push(item.external_id);
          }
          yield* upsertCursor({
            cursor: input.cursor,
            fetchedAt: input.fetchedAt,
            notice: input.notice,
          });
          return inserted;
        }),
      );
    const recordLastError = (message: string) =>
      Effect.gen(function* () {
        const fetchedAt = DateTime.formatIso(yield* DateTime.now);
        yield* writeError({ fetchedAt, message });
      });

    return { knownExternalIds, commitFetch, recordLastError };
  }),
);
