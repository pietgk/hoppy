import {
  type CanonicalIntake,
  fetchFailureMessage,
  IntakeReadError,
  IntakeSourceType,
  type SubscriptionQuery,
  type UnknownIntake,
  type UnknownWritebackTarget,
  type WritebackState,
  type WritebackStatus,
  writebackBatchSize,
} from "@hoppy/shared";
import { Context, DateTime, Duration, Effect, Layer, Schema, Semaphore } from "effect";
import { SqlClient, SqlSchema } from "effect/sql";
import { CanonicalIntakeRepo } from "./canonical-intake-repo.ts";
import { IntakeSources } from "./intake-source.ts";

const SourceRow = Schema.Struct({ id: Schema.String, type: IntakeSourceType });
const CursorRow = Schema.Struct({ cursor: Schema.NullOr(Schema.String) });
const Empty = Schema.Struct({});
const SourceRequest = Schema.Struct({ sourceId: Schema.String });

type Writeback = { sourceId: string; externalId: string; action: "mark-handled" };

/** Failed attempts after which a write-back stops being retried and stays `failed`. */
export const writebackAttemptLimit = 5;

/**
 * Longest one write-back attempt may take. Hoppy core closes its connection after 30 seconds,
 * and `writebackBatchSize` attempts must finish inside that. Gmail's own retries sit within it.
 */
export const writebackAttemptTimeout = Duration.seconds(8);
const timedOutMessage = "Write-back attempt timed out";
const SourceTypeRow = Schema.Struct({ type: IntakeSourceType });
const SourceIdRequest = Schema.Struct({ sourceId: Schema.String });
export class IntakeHandler extends Context.Service<
  IntakeHandler,
  {
    readonly listNewIntakes: (request?: {
      readonly limit?: number | undefined;
      readonly subscriptions?: ReadonlyArray<SubscriptionQuery> | undefined;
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
      Writeback & { id: string; status: WritebackStatus },
      IntakeReadError | UnknownWritebackTarget
    >;
    /**
     * Applies the first few pending requests among `ids` at their source, once each, and reports
     * where every known id stands; the rest wait for the next call. A source failure is recorded on the row and is not an error of this call.
     */
    readonly processWritebacks: (
      ids: ReadonlyArray<string>,
    ) => Effect.Effect<{ writebacks: ReadonlyArray<WritebackState> }, IntakeReadError>;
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
    const sourceTypeFor = SqlSchema.findAll({
      Request: SourceIdRequest,
      Result: SourceTypeRow,
      execute: (r) => sql`SELECT type FROM intake_source WHERE id = ${r.sourceId}`,
    });
    const gate = yield* Semaphore.make(1);
    const states = (ids: ReadonlyArray<string>) =>
      Effect.gen(function* () {
        const attempts = yield* repo.attempts(ids);
        return (yield* repo.writebacks(ids)).map(
          (row): WritebackState => ({
            id: row.id,
            status: row.status,
            attempts: row.attempts,
            lastError: row.lastError,
            outcomes: attempts
              .filter((attempt) => attempt.writebackId === row.id)
              .map(({ attempt, error, at }) => ({ attempt, error, at })),
          }),
        );
      });
    const processOne = (row: {
      id: string;
      sourceId: string;
      externalId: string;
      action: "mark-handled";
    }) =>
      Effect.gen(function* () {
        const type = (yield* sourceTypeFor({ sourceId: row.sourceId }))[0]?.type;
        const applied =
          type === undefined
            ? yield* Effect.succeed("Intake source is not registered" as string | null)
            : yield* sources.get(type).pipe(
                Effect.flatMap((source) => source.applyWriteback(row.externalId, row.action)),
                Effect.timeoutOption(writebackAttemptTimeout),
                Effect.map((done) =>
                  done._tag === "Some" ? null : (timedOutMessage as string | null),
                ),
                Effect.catchTags({
                  IntakeSourceError: (error) => Effect.succeed(error.message as string | null),
                  UnknownIntakeSource: () =>
                    Effect.succeed("Unknown intake source" as string | null),
                }),
              );
        const at = DateTime.formatIso(yield* DateTime.now);
        if (applied === null) yield* repo.markWritebackDone(row.id, at);
        else yield* repo.markWritebackFailed(row.id, applied, at, writebackAttemptLimit);
      });
    const processWritebacks = (ids: ReadonlyArray<string>) =>
      gate.withPermits(1)(
        Effect.gen(function* () {
          const unique = [...new Set(ids)];
          const pending = (yield* repo.writebacks(unique))
            .filter((row) => row.status === "pending")
            .slice(0, writebackBatchSize);
          for (const row of pending) yield* processOne(row);
          return { writebacks: yield* states(unique) };
        }),
      );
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
          source._tag === "Some"
            ? source.value.describe(row.payload)
            : { kind: row.type, title: "", summary: "", routedTo: [] };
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
            yield* source.fetchNew(cursors[0]?.cursor ?? null, request.subscriptions ?? []);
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
              Effect.fail(
                new IntakeReadError({
                  message: fetchFailureMessage(error.reason, error.message),
                }),
              ),
            UnknownIntakeSource: () =>
              Effect.fail(new IntakeReadError({ message: "Unknown intake source" })),
            SqlError: () =>
              Effect.fail(
                new IntakeReadError({
                  message: fetchFailureMessage("persist", "Intake storage failed"),
                }),
              ),
            SchemaError: () =>
              Effect.fail(
                new IntakeReadError({
                  message: fetchFailureMessage("persist", "Intake storage failed"),
                }),
              ),
          }),
        ),
      getIntake: (id) => mapDb(repo.get(id).pipe(Effect.flatMap(project))),
      ackIntakes: (ids) => mapDb(repo.acknowledge(ids)),
      requestWriteback: (request) => mapDb(repo.enqueueWriteback(request)),
      processWritebacks: (ids) => mapDb(processWritebacks(ids)),
    };
  }),
);
