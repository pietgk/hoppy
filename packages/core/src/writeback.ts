import {
  Context,
  DateTime,
  Duration,
  Effect,
  Layer,
  Schedule,
  Schema,
  Scope,
  Semaphore,
} from "effect";
import { SecureRandom } from "effect/crypto";
import { SqlClient, SqlSchema } from "effect/sql";
import { receivedActor } from "./board-store.ts";
import { IntakeClient } from "./intake-client.ts";

/** Fixed interval between timer runs. It retries failed write-backs and finds missed requests. */
export const writebackInterval = Duration.seconds(60);

/** Actor of the events for what Hoppy intake did at the origin. */
export const intakeActor = "hoppy-intake";

const Empty = Schema.Struct({});
const IdRequest = Schema.Struct({ id: Schema.String });
const HandledRow = Schema.Struct({
  itemId: Schema.String,
  cardId: Schema.NullOr(Schema.String),
  intakeRef: Schema.String,
});
const OpenRow = Schema.Struct({
  writebackId: Schema.String,
  itemId: Schema.String,
  cardId: Schema.NullOr(Schema.String),
});
const CountRow = Schema.Struct({ count: Schema.Int });
const FailureKey = Schema.Struct({ writebackId: Schema.String, attempts: Schema.Int });

export class WritebackRunner extends Context.Service<
  WritebackRunner,
  {
    /** Starts a run in the background unless one is running. Returns at once. */
    readonly request: () => Effect.Effect<void>;
    /** Runs one pass to its end. Failures are logged, never raised. */
    readonly runNow: () => Effect.Effect<void>;
  }
>()("@hoppy/core/WritebackRunner") {}

/**
 * Carries the Handled column back to the origin. The routing log in `intake_event` is the
 * only record of how far each item got, so a restart, a lost reply or an intake that was down
 * leaves work the next run finds again; nothing else holds a queue in core (ADR 0001).
 *
 * A pass first asks for a write-back for every handled item that has none, then has Hoppy
 * intake apply every request that is not finished and logs what came back.
 * Moving an item out of Handled does not undo the label, and moving it back asks nothing new.
 */
export const WritebackRunnerLive = Layer.effect(
  WritebackRunner,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const random = yield* SecureRandom.SecureRandom;
    const client = yield* IntakeClient;
    const scope = yield* Scope.Scope;
    const gate = yield* Semaphore.make(1);

    const unrequested = SqlSchema.findAll({
      Request: Empty,
      Result: HandledRow,
      execute: () => sql`
        SELECT
          intake_item.id AS itemId,
          (SELECT id FROM board_card WHERE intake_item_id = intake_item.id LIMIT 1) AS cardId,
          intake_item.intake_ref AS intakeRef
        FROM intake_item
        WHERE intake_item.intake_status = 'handled'
          AND NOT EXISTS (
            SELECT 1 FROM intake_event
            WHERE intake_event.intake_item_id = intake_item.id
              AND intake_event.type = 'writeback_requested'
          )
        ORDER BY intake_item.updated_at, intake_item.rowid
      `,
    });
    /** A request is open until a `writeback_labeled` event, or a final `writeback_failed`, names it. */
    const open = SqlSchema.findAll({
      Request: Empty,
      Result: OpenRow,
      execute: () => sql`
        SELECT
          json_extract(requested.payload, '$.writebackId') AS writebackId,
          requested.intake_item_id AS itemId,
          requested.card_id AS cardId
        FROM intake_event AS requested
        WHERE requested.type = 'writeback_requested'
          AND NOT EXISTS (
            SELECT 1 FROM intake_event AS ended
            WHERE ended.intake_item_id = requested.intake_item_id
              AND json_extract(ended.payload, '$.writebackId')
                = json_extract(requested.payload, '$.writebackId')
              AND (
                ended.type = 'writeback_labeled'
                OR (ended.type = 'writeback_failed' AND json_extract(ended.payload, '$.final') = 1)
              )
          )
        ORDER BY requested.rowid
      `,
    });
    const failureLogged = SqlSchema.findAll({
      Request: FailureKey,
      Result: CountRow,
      execute: (request) => sql`
        SELECT COUNT(*) AS count FROM intake_event
        WHERE type = 'writeback_failed'
          AND json_extract(payload, '$.writebackId') = ${request.writebackId}
          AND json_extract(payload, '$.attempts') = ${request.attempts}
      `,
    });
    const itemExists = SqlSchema.findAll({
      Request: IdRequest,
      Result: IdRequest,
      execute: (request) => sql`SELECT id FROM intake_item WHERE id = ${request.id}`,
    });

    const append = (
      itemId: string,
      cardId: string | null,
      type: string,
      actor: string,
      payload: unknown,
    ) =>
      Effect.gen(function* () {
        const at = DateTime.formatIso(yield* DateTime.now);
        const id = `evt_${yield* random.uuidV4()}`;
        yield* sql`
          INSERT INTO intake_event (id, intake_item_id, card_id, type, actor, payload, at)
          VALUES (${id}, ${itemId}, ${cardId}, ${type}, ${actor}, ${JSON.stringify(payload)}, ${at})
        `;
      });

    const requestOne = (row: typeof HandledRow.Type) =>
      Effect.gen(function* () {
        const requested = yield* client.requestMarkHandled(row.intakeRef);
        yield* append(row.itemId, row.cardId, "writeback_requested", receivedActor, {
          writebackId: requested.id,
          action: "mark-handled",
        });
      });

    const pass = Effect.gen(function* () {
      for (const row of yield* unrequested({})) {
        yield* requestOne(row).pipe(
          Effect.catchTag("IntakeClientError", (error) =>
            Effect.logError(`Write-back request for ${row.itemId} failed: ${error.message}`),
          ),
        );
      }
      const pending = yield* open({});
      if (pending.length === 0) return;
      const states = yield* client.processWritebacks(pending.map((row) => row.writebackId));
      for (const state of states) {
        const row = pending.find((candidate) => candidate.writebackId === state.id);
        if (row === undefined || (yield* itemExists({ id: row.itemId })).length === 0) continue;
        if (state.status === "done") {
          yield* append(row.itemId, row.cardId, "writeback_labeled", intakeActor, {
            writebackId: state.id,
            action: "mark-handled",
            attempts: state.attempts,
          });
        } else if (
          state.lastError !== null &&
          state.attempts > 0 &&
          (yield* failureLogged({ writebackId: state.id, attempts: state.attempts }))[0]?.count ===
            0
        ) {
          yield* append(row.itemId, row.cardId, "writeback_failed", intakeActor, {
            writebackId: state.id,
            action: "mark-handled",
            attempts: state.attempts,
            error: state.lastError,
            final: state.status === "failed",
          });
        }
      }
    }).pipe(
      Effect.catchTags({
        IntakeClientError: (error) => Effect.logError(`Write-back failed: ${error.message}`),
        SqlError: (error) => Effect.logError(`Write-back could not read the log: ${error.message}`),
        SchemaError: (error) =>
          Effect.logError(`Write-back could not read the log: ${error.message}`),
      }),
      Effect.catchCause((cause) =>
        Effect.logError(`Write-back failed unexpectedly: ${String(cause)}`),
      ),
    );

    const runNow = () => gate.withPermitsIfAvailable(1)(pass).pipe(Effect.asVoid);
    const request = () => Effect.forkIn(runNow(), scope).pipe(Effect.asVoid);
    return { request, runNow };
  }),
);

/** The fixed timer. */
export const WritebackTimer = Layer.effectDiscard(
  Effect.gen(function* () {
    const runner = yield* WritebackRunner;
    const scope = yield* Scope.Scope;
    yield* Effect.forkIn(
      runner.runNow().pipe(Effect.repeat(Schedule.spaced(writebackInterval))),
      scope,
    );
  }),
);
