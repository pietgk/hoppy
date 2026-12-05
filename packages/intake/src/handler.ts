import {
  type CanonicalIntake,
  IntakeReadError,
  IntakeSourceType,
  type UnknownIntake,
  type UnknownWritebackTarget,
} from "@hoppy/shared";
import { Context, Effect, Layer, Schema } from "effect";
import { SqlClient, SqlSchema } from "effect/sql";
import { CanonicalIntakeRepo } from "./canonical-intake-repo.ts";
import { IntakeSources } from "./intake-source.ts";

const SourceRow = Schema.Struct({ id: Schema.String, type: IntakeSourceType });
const CursorRow = Schema.Struct({ cursor: Schema.NullOr(Schema.String) });
const Empty = Schema.Struct({});
const SourceRequest = Schema.Struct({ sourceId: Schema.String });

type Writeback = { sourceId: string; externalId: string; action: "mark-handled" };
export class IntakeHandler extends Context.Service<
  IntakeHandler,
  {
    readonly listNewIntakes: (request?: {
      readonly limit?: number | undefined;
    }) => Effect.Effect<{ intakes: ReadonlyArray<CanonicalIntake> }, IntakeReadError>;
    readonly getIntake: (
      id: string,
    ) => Effect.Effect<CanonicalIntake, IntakeReadError | UnknownIntake>;
    readonly ackIntakes: (
      ids: ReadonlyArray<string>,
    ) => Effect.Effect<{ ids: ReadonlyArray<string> }, IntakeReadError | UnknownIntake>;
    readonly requestWriteback: (
      request: Writeback,
    ) => Effect.Effect<
      Writeback & { id: string; status: "pending" },
      IntakeReadError | UnknownWritebackTarget
    >;
  }
>()("@hoppy/intake/IntakeHandler") {}

export const IntakeHandlerLive = Layer.effect(
  IntakeHandler,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const sources = yield* IntakeSources;
    const repo = yield* CanonicalIntakeRepo;
    const enabledSources = SqlSchema.findAll({
      Request: Empty,
      Result: SourceRow,
      execute: () => sql`SELECT id, type FROM intake_source WHERE enabled = 1 ORDER BY id`,
    });
    const cursorFor = SqlSchema.findAll({
      Request: SourceRequest,
      Result: CursorRow,
      execute: (r) => sql`SELECT cursor FROM fetch_cursor WHERE source_id = ${r.sourceId}`,
    });
    const project = (row: {
      id: string;
      dedupe_key: string;
      source_id: string;
      type: typeof IntakeSourceType.Type;
      external_id: string;
      payload: string;
      first_seen_at: string;
      delivered_at: string | null;
    }) =>
      Effect.gen(function* () {
        const source = yield* sources.get(row.type).pipe(Effect.option);
        const fields =
          source._tag === "Some" ? source.value.describe(row.payload) : { title: "", summary: "" };
        return {
          id: row.id,
          dedupeKey: row.dedupe_key,
          sourceId: row.source_id,
          sourceType: row.type,
          externalId: row.external_id,
          ...fields,
          firstSeenAt: row.first_seen_at,
          deliveredAt: row.delivered_at,
        };
      });
    const mapDb = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      effect.pipe(
        Effect.catchTags({
          SqlError: () => Effect.fail(new IntakeReadError({ message: "Intake storage failed" })),
          SchemaError: () => Effect.fail(new IntakeReadError({ message: "Intake storage failed" })),
        }),
      );
    return {
      listNewIntakes: (request = {}) =>
        Effect.gen(function* () {
          for (const row of yield* enabledSources({})) {
            const cursors = yield* cursorFor({ sourceId: row.id });
            const source = yield* sources.get(row.type);
            yield* source.fetchNew(cursors[0]?.cursor ?? null);
          }
          yield* repo.canonicalizeQueue;
          return {
            intakes: yield* Effect.forEach(
              yield* repo.listUndelivered(request.limit ?? 100),
              project,
            ),
          };
        }).pipe(
          Effect.catchTags({
            IntakeSourceError: (error) =>
              Effect.fail(new IntakeReadError({ message: error.message })),
            UnknownIntakeSource: () =>
              Effect.fail(new IntakeReadError({ message: "Unknown intake source" })),
            SqlError: () => Effect.fail(new IntakeReadError({ message: "Intake storage failed" })),
            SchemaError: () =>
              Effect.fail(new IntakeReadError({ message: "Intake storage failed" })),
          }),
        ),
      getIntake: (id) => mapDb(repo.get(id).pipe(Effect.flatMap(project))),
      ackIntakes: (ids) => mapDb(repo.acknowledge(ids)),
      requestWriteback: (request) => mapDb(repo.enqueueWriteback(request)),
    };
  }),
);
