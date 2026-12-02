import { IntakeSourceType as IntakeSourceTypeSchema } from "@hoppy/shared";
import { Context, Effect, Layer, Schema } from "effect";
import { SqlClient, SqlSchema } from "effect/sql";
import { type CanonicalIntake, dedupeIntakes, type RawIntake } from "./dedupe.ts";
import { IntakeSources } from "./intake-source.ts";

export class IntakeReadError extends Schema.TaggedError<IntakeReadError>()("IntakeReadError", {
  message: Schema.String,
}) {}

const SourceRow = Schema.Struct({
  id: Schema.String,
  type: IntakeSourceTypeSchema,
});

const CursorRow = Schema.Struct({
  cursor: Schema.NullOr(Schema.String),
});

const Empty = Schema.Struct({});

const SourceRequest = Schema.Struct({
  sourceId: Schema.String,
});

const readMessage = (message: string, fallback: string): string => {
  const trimmed = message.trim();
  return trimmed === "" ? fallback : trimmed;
};

export class IntakeHandler extends Context.Service<
  IntakeHandler,
  {
    readonly listNewIntakes: () => Effect.Effect<
      { readonly intakes: ReadonlyArray<CanonicalIntake> },
      IntakeReadError
    >;
  }
>()("@hoppy/intake/IntakeHandler") {}

export const IntakeHandlerLive = Layer.effect(
  IntakeHandler,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const sources = yield* IntakeSources;
    const enabledSources = SqlSchema.findAll({
      Request: Empty,
      Result: SourceRow,
      execute: () => sql`SELECT id, type FROM intake_source WHERE enabled = 1 ORDER BY id`,
    });
    const cursorFor = SqlSchema.findAll({
      Request: SourceRequest,
      Result: CursorRow,
      execute: (request) =>
        sql`SELECT cursor FROM fetch_cursor WHERE source_id = ${request.sourceId}`,
    });
    const listNewIntakes = Effect.gen(function* () {
      const sourceRows = yield* enabledSources({});
      const fetched: Array<RawIntake> = [];
      for (const row of sourceRows) {
        const cursorRows = yield* cursorFor({ sourceId: row.id });
        const cursor = cursorRows[0]?.cursor ?? null;
        const source = yield* sources.get(row.type);
        const batch = yield* source.fetchNew(cursor);
        fetched.push(...batch);
      }
      return { intakes: dedupeIntakes(fetched).canonical };
    }).pipe(
      Effect.catchTags({
        IntakeSourceError: (error) => Effect.fail(new IntakeReadError({ message: error.message })),
        UnknownIntakeSource: (error) =>
          Effect.fail(new IntakeReadError({ message: `Unknown intake source: ${error.type}` })),
        SqlError: (error) =>
          Effect.fail(
            new IntakeReadError({
              message: readMessage(error.message, "Failed to list new intakes"),
            }),
          ),
        SchemaError: (error) =>
          Effect.fail(
            new IntakeReadError({
              message: readMessage(error.message, "Failed to list new intakes"),
            }),
          ),
      }),
    );

    return { listNewIntakes: () => listNewIntakes };
  }),
);
