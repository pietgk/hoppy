import { type WritebackState, writebackBatchSize } from "@hoppy/shared";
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
import { fetchedActor, receivedActor } from "./board-store.ts";
import { IntakeClient } from "./intake-client.ts";

/** Fixed interval between timer runs. It retries failed write-backs and finds missed requests. */
export const writebackInterval = Duration.seconds(60);

const Empty = Schema.Struct({});
const DueRow = Schema.Struct({
  dueEventId: Schema.String,
  itemId: Schema.String,
  cardId: Schema.NullOr(Schema.String),
  intakeRef: Schema.String,
});
const OpenRow = Schema.Struct({
  writebackId: Schema.String,
  itemId: Schema.String,
  cardId: Schema.NullOr(Schema.String),
});

/*
 * The three lookups below ask, per event, whether another event names it. They use the
 * generated columns `0003_writeback_keys` indexes, so each answers by key instead of scanning
 * the whole append-only log on every pass.
 */

/** Each move to Handled whose request is not yet logged. */
export const dueQuery = `
  SELECT
    due.id AS dueEventId,
    due.intake_item_id AS itemId,
    due.card_id AS cardId,
    intake_item.intake_ref AS intakeRef
  FROM intake_event AS due
  JOIN intake_item ON intake_item.id = due.intake_item_id
  WHERE due.type = 'writeback_due'
    AND NOT EXISTS (
      SELECT 1 FROM intake_event AS requested
      WHERE requested.type = 'writeback_requested'
        AND requested.due_event_id = due.id
    )
  ORDER BY due.rowid
`;

/** A request is open until a `writeback_labeled` event, or a final `writeback_failed`, names it. */
export const openQuery = `
  SELECT
    requested.writeback_id AS writebackId,
    requested.intake_item_id AS itemId,
    requested.card_id AS cardId
  FROM intake_event AS requested
  WHERE requested.type = 'writeback_requested'
    AND NOT EXISTS (
      SELECT 1 FROM intake_event AS ended
      WHERE ended.writeback_id = requested.writeback_id
        AND (
          ended.type = 'writeback_labeled'
          OR (ended.type = 'writeback_failed' AND json_extract(ended.payload, '$.final') = 1)
        )
    )
  GROUP BY requested.writeback_id
  ORDER BY MIN(requested.rowid)
`;

/** Parameters: write-back id, attempt number. */
export const loggedAttemptQuery = `
  SELECT 1 AS found FROM intake_event
  WHERE writeback_id = ?
    AND type IN ('writeback_failed', 'writeback_labeled')
    AND json_extract(payload, '$.attempts') = ?
`;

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
 * Carries each move to Handled back to the origin. A move writes a `writeback_due` event in
 * the same transaction as the move, so what is owed is the move that happened, not wherever
 * the card is when this runs: a card reopened before its request still gets labeled, and a
 * card that was handled before write-back existed has no such event and is left alone.
 * The log is the only record core keeps of how far each move got, so a restart, a lost reply
 * or an intake that was down leaves work the next run finds again (ADR 0001).
 *
 * A pass requests a write-back for each due move without one, then has Hoppy intake apply the
 * requests that are not finished, a few per call, and logs every attempt that came back.
 * Moving a card out of Handled does not undo the label.
 */
export const WritebackRunnerLive = Layer.effect(
  WritebackRunner,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const random = yield* SecureRandom.SecureRandom;
    const client = yield* IntakeClient;
    const scope = yield* Scope.Scope;
    const gate = yield* Semaphore.make(1);

    const due = SqlSchema.findAll({
      Request: Empty,
      Result: DueRow,
      execute: () => sql.unsafe(dueQuery),
    });
    const open = SqlSchema.findAll({
      Request: Empty,
      Result: OpenRow,
      execute: () => sql.unsafe(openQuery),
    });
    const loggedAttempt = (writebackId: string, attempt: number) =>
      sql
        .unsafe(loggedAttemptQuery, [writebackId, attempt])
        .pipe(Effect.map((rows) => rows.length > 0));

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

    const requestOne = (row: typeof DueRow.Type) =>
      Effect.gen(function* () {
        const writebackId = yield* client.requestMarkHandled(row.intakeRef);
        yield* append(row.itemId, row.cardId, "writeback_requested", receivedActor, {
          writebackId,
          dueEventId: row.dueEventId,
          action: "mark-handled",
        });
      });

    /** Logs each attempt intake reports that the log lacks, so a lost reply loses none. */
    const logAttempts = (row: typeof OpenRow.Type, state: WritebackState) =>
      Effect.gen(function* () {
        for (const outcome of state.outcomes) {
          if (yield* loggedAttempt(state.id, outcome.attempt)) continue;
          const common = {
            writebackId: state.id,
            action: "mark-handled",
            attempts: outcome.attempt,
            at: outcome.at,
          };
          if (outcome.error === null) {
            yield* append(row.itemId, row.cardId, "writeback_labeled", fetchedActor, common);
          } else {
            yield* append(row.itemId, row.cardId, "writeback_failed", fetchedActor, {
              ...common,
              error: outcome.error,
              final: state.status === "failed" && outcome.attempt === state.attempts,
            });
          }
        }
      });

    const pass = Effect.gen(function* () {
      for (const row of yield* due({})) {
        yield* requestOne(row).pipe(
          Effect.catchTag("IntakeClientError", (error) =>
            Effect.logError(`Write-back request for ${row.itemId} failed: ${error.message}`),
          ),
        );
      }
      const pending = yield* open({});
      for (let from = 0; from < pending.length; from += writebackBatchSize) {
        const batch = pending.slice(from, from + writebackBatchSize);
        const states = yield* client.processWritebacks(batch.map((row) => row.writebackId));
        for (const row of batch) {
          const state = states.find((candidate) => candidate.id === row.writebackId);
          if (state !== undefined) yield* logAttempts(row, state);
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
