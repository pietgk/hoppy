import { IntakeSourceType as IntakeSourceTypeSchema } from "@hoppy/shared";
import { Context, Effect, Layer, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { IntakeDbLive, IntakeSchema } from "./db.ts";
import { type CanonicalIntake, dedupeIntakes, type RawIntake } from "./dedupe.ts";
import { IntakeSources, IntakeSourcesLive } from "./intake-source.ts";

export class IntakeReadError extends Schema.TaggedError<IntakeReadError>()("IntakeReadError", {
  message: Schema.String,
}) {}

const readError = (error: unknown): IntakeReadError =>
  new IntakeReadError({
    message:
      typeof error === "object" &&
      error !== null &&
      "message" in error &&
      typeof error.message === "string"
        ? error.message
        : "Failed to list new intakes",
  });

const SourceRow = Schema.Struct({
  id: Schema.String,
  type: IntakeSourceTypeSchema,
});

const CursorRow = Schema.Struct({
  cursor: Schema.NullOr(Schema.String),
});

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
    yield* IntakeSchema;
    const sql = yield* SqlClient.SqlClient;
    const sources = yield* IntakeSources;
    const listNewIntakes = Effect.gen(function* () {
      const sourceRows = yield* Schema.decodeUnknownEffect(Schema.Array(SourceRow))(
        yield* sql`SELECT id, type FROM intake_source WHERE enabled = 1 ORDER BY id`,
      );
      const fetched: Array<RawIntake> = [];
      for (const row of sourceRows) {
        const cursorRows = yield* Schema.decodeUnknownEffect(Schema.Array(CursorRow))(
          yield* sql`SELECT cursor FROM fetch_cursor WHERE source_id = ${row.id}`,
        );
        const cursor = cursorRows[0]?.cursor ?? null;
        const source = yield* sources.get(row.type);
        const batch = yield* source.fetchNew(cursor);
        fetched.push(...batch);
      }
      return { intakes: dedupeIntakes(fetched).canonical };
    }).pipe(Effect.mapError(readError));

    return { listNewIntakes: () => listNewIntakes };
  }),
).pipe(Layer.provide(IntakeSourcesLive), Layer.provide(IntakeDbLive));
