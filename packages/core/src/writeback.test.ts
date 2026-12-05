import assert from "node:assert/strict";
import { it } from "@effect/vitest";
import type { WritebackState } from "@hoppy/shared";
import { ConfigProvider, Effect, Layer } from "effect";
import { SqlClient } from "effect/sql";
import { BoardStore } from "./board-store.ts";
import { IntakeClient, IntakeClientError, type RequestedWriteback } from "./intake-client.ts";
import { CoreWriteback } from "./runtime.ts";
import { WritebackRunner } from "./writeback.ts";

/**
 * Issue 6: moving a card to Handled queues a write-back, and every step of it is in the log.
 * The intake client is a stand-in whose answers each test scripts; the real Gmail path is
 * covered by the intake tests and the end-to-end smoke test.
 */
const makeIntake = () => {
  const requests: Array<string> = [];
  const processed: Array<ReadonlyArray<string>> = [];
  const script = {
    requestFailures: 0,
    states: [] as Array<ReadonlyArray<WritebackState>>,
  };
  const client = IntakeClient.of({
    listNew: () => Effect.succeed([]),
    ack: () => Effect.void,
    requestMarkHandled: (intakeRef) =>
      Effect.gen(function* () {
        requests.push(intakeRef);
        if (script.requestFailures > 0) {
          script.requestFailures -= 1;
          return yield* new IntakeClientError({ message: "Hoppy intake did not answer" });
        }
        return { id: `wb_${intakeRef}`, status: "pending" } satisfies RequestedWriteback;
      }),
    processWritebacks: (ids) =>
      Effect.sync(() => {
        processed.push(ids);
        return script.states.shift() ?? [];
      }),
  });
  return { client, requests, processed, script };
};

const withRunner = <A, E>(
  intake: ReturnType<typeof makeIntake>,
  use: Effect.Effect<A, E, WritebackRunner | BoardStore | SqlClient.SqlClient>,
) =>
  use.pipe(
    Effect.provide(
      CoreWriteback.pipe(
        Layer.provideMerge(Layer.succeed(IntakeClient, intake.client)),
        Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnvRecord({}))),
      ),
    ),
  );

const example = {
  id: "gmail_examplemessage1",
  kind: "gmail",
  title: "Application received — Example Co",
  summary: "Thanks for applying to Example Co",
};

const acceptAndMove = (columnId: string) =>
  Effect.gen(function* () {
    const store = yield* BoardStore;
    yield* store.acceptIntake(example);
    const card = (yield* store.listBoard()).cards[0];
    assert.ok(card);
    yield* store.moveCard({ cardId: card.id, columnId, actor: "the user" });
    return card.id;
  });

const log = (cardId: string) =>
  Effect.gen(function* () {
    const detail = yield* (yield* BoardStore).getCard(cardId);
    return detail.events.map((event) => [event.type, event.actor] as const);
  });

it.effect("a card in Handled gets one write-back request and a labeled event", () => {
  const intake = makeIntake();
  return withRunner(
    intake,
    Effect.gen(function* () {
      const runner = yield* WritebackRunner;
      const cardId = yield* acceptAndMove("col_handled");
      intake.script.states.push([
        { id: `wb_${example.id}`, status: "done", attempts: 1, lastError: null },
      ]);
      yield* runner.runNow();
      assert.deepStrictEqual(yield* log(cardId), [
        ["received", "hoppy-core"],
        ["column_changed", "the user"],
        ["writeback_requested", "hoppy-core"],
        ["writeback_labeled", "hoppy-intake"],
      ]);
      yield* runner.runNow();
      assert.deepStrictEqual(intake.requests, [example.id]);
      assert.deepStrictEqual(intake.processed, [[`wb_${example.id}`]]);
    }),
  );
});

it.effect("a card that is not in Handled asks intake for nothing", () => {
  const intake = makeIntake();
  return withRunner(
    intake,
    Effect.gen(function* () {
      const cardId = yield* acceptAndMove("col_needs_you");
      yield* (yield* WritebackRunner).runNow();
      assert.deepStrictEqual(intake.requests, []);
      assert.deepStrictEqual(intake.processed, []);
      assert.deepStrictEqual(
        (yield* log(cardId)).map(([type]) => type),
        ["received", "column_changed"],
      );
    }),
  );
});

it.effect("an intake that is down leaves the request for the next run, once", () => {
  const intake = makeIntake();
  return withRunner(
    intake,
    Effect.gen(function* () {
      const runner = yield* WritebackRunner;
      const cardId = yield* acceptAndMove("col_handled");
      intake.script.requestFailures = 1;
      yield* runner.runNow();
      assert.deepStrictEqual(
        (yield* log(cardId)).map(([type]) => type),
        ["received", "column_changed"],
      );
      yield* runner.runNow();
      assert.deepStrictEqual(
        (yield* log(cardId)).map(([type]) => type),
        ["received", "column_changed", "writeback_requested"],
      );
      assert.deepStrictEqual(intake.requests, [example.id, example.id]);
    }),
  );
});

it.effect("a failed attempt is logged once, kept open, and ends in a labeled event", () => {
  const intake = makeIntake();
  return withRunner(
    intake,
    Effect.gen(function* () {
      const runner = yield* WritebackRunner;
      const sql = yield* SqlClient.SqlClient;
      const cardId = yield* acceptAndMove("col_handled");
      const id = `wb_${example.id}`;
      const failed: WritebackState = {
        id,
        status: "pending",
        attempts: 1,
        lastError: "Gmail credentials were rejected",
      };
      intake.script.states.push(
        [failed],
        [failed],
        [{ ...failed, status: "done", lastError: null, attempts: 2 }],
      );
      yield* runner.runNow();
      yield* runner.runNow();
      const before = yield* sql`SELECT id FROM intake_event ORDER BY rowid`;
      yield* runner.runNow();
      assert.deepStrictEqual(
        (yield* log(cardId)).map(([type]) => type),
        [
          "received",
          "column_changed",
          "writeback_requested",
          "writeback_failed",
          "writeback_labeled",
        ],
      );
      const detail = yield* (yield* BoardStore).getCard(cardId);
      const failure = detail.events.find((event) => event.type === "writeback_failed");
      assert.deepStrictEqual(JSON.parse(failure?.payload ?? "{}"), {
        writebackId: id,
        action: "mark-handled",
        attempts: 1,
        error: "Gmail credentials were rejected",
        final: false,
      });
      assert.deepStrictEqual(
        before.map((row) => row.id),
        detail.events.slice(0, 4).map((event) => event.id),
      );
    }),
  );
});

it.effect("a failure that intake gives up on is final and is not processed again", () => {
  const intake = makeIntake();
  return withRunner(
    intake,
    Effect.gen(function* () {
      const runner = yield* WritebackRunner;
      const cardId = yield* acceptAndMove("col_handled");
      intake.script.states.push([
        {
          id: `wb_${example.id}`,
          status: "failed",
          attempts: 5,
          lastError: "Gmail request failed",
        },
      ]);
      yield* runner.runNow();
      yield* runner.runNow();
      assert.equal(intake.processed.length, 1);
      const detail = yield* (yield* BoardStore).getCard(cardId);
      const failure = detail.events.at(-1);
      assert.equal(failure?.type, "writeback_failed");
      assert.equal(JSON.parse(failure?.payload ?? "{}").final, true);
      assert.equal(
        (yield* (yield* BoardStore).getCard(cardId)).intakeItem?.intakeStatus,
        "handled",
      );
    }),
  );
});
