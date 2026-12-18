import assert from "node:assert/strict";
import { it } from "@effect/vitest";
import { type WritebackState, writebackBatchSize } from "@hoppy/shared";
import { ConfigProvider, Effect, Layer } from "effect";
import { SqlClient } from "effect/sql";
import { BoardStore } from "./board-store.ts";
import { CoreDbLive } from "./db.ts";
import { IntakeClient, IntakeClientError } from "./intake-client.ts";
import { CoreWriteback } from "./runtime.ts";
import { dueQuery, loggedAttemptQuery, openQuery, WritebackRunner } from "./writeback.ts";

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
    /** Number of processor calls that fail before answering, as a lost reply does. */
    processFailures: 0,
    respond: (_ids: ReadonlyArray<string>): ReadonlyArray<WritebackState> => [],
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
        return `wb_${intakeRef}`;
      }),
    processWritebacks: (ids) =>
      Effect.gen(function* () {
        processed.push(ids);
        if (script.processFailures > 0) {
          script.processFailures -= 1;
          return yield* new IntakeClientError({ message: "Hoppy intake did not answer" });
        }
        return script.respond(ids);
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

const intakeNamed = (name: string) => ({
  id: `gmail_${name}`,
  dedupeKey: `gmail\u001f${name}`,
  firstSeenAt: "2024-01-01T00:00:00.000Z",
  kind: "gmail",
  routedTo: [],
  origin: { sourceType: "gmail", externalId: name },
  title: "Application received — Example Co",
  summary: "Thanks for applying to Example Co",
});
const example = intakeNamed("examplemessage1");
const writebackOf = (intakeId: string) => `wb_${intakeId}`;

const accept = (intake: typeof example) =>
  Effect.gen(function* () {
    const store = yield* BoardStore;
    yield* store.acceptIntake(intake);
    const board = yield* store.listBoard();
    const detail = yield* Effect.forEach(board.cards, (card) => store.getCard(card.id));
    const found = detail.find((candidate) => candidate.intakeItem?.intakeRef === intake.id);
    assert.ok(found);
    return found.card.id;
  });

const moveTo = (cardId: string, columnId: string) =>
  Effect.gen(function* () {
    yield* (yield* BoardStore).moveCard({ cardId, columnId, actor: "the user" });
  });

const log = (cardId: string) =>
  Effect.gen(function* () {
    const detail = yield* (yield* BoardStore).getCard(cardId);
    return detail.events.map((event) => [event.type, event.actor] as const);
  });

const types = (cardId: string) => Effect.map(log(cardId), (events) => events.map(([type]) => type));

const failure = (attempt: number, error: string) => ({
  attempt,
  error,
  at: `2024-01-01T00:0${attempt}:00.000Z`,
});
const success = (attempt: number) => ({
  attempt,
  error: null,
  at: `2024-01-01T00:0${attempt}:00.000Z`,
});

it.effect("a card moved to Handled has every step in the log and one labeled event", () => {
  const intake = makeIntake();
  return withRunner(
    intake,
    Effect.gen(function* () {
      const runner = yield* WritebackRunner;
      const cardId = yield* accept(example);
      yield* moveTo(cardId, "col_handled");
      intake.script.respond = (ids) =>
        ids.map((id) => ({
          id,
          status: "done",
          attempts: 1,
          lastError: null,
          outcomes: [success(1)],
        }));
      yield* runner.runNow();
      assert.deepStrictEqual(yield* log(cardId), [
        ["fetched", "hoppy-intake"],
        ["deduped", "hoppy-intake"],
        ["received", "hoppy-core"],
        ["column_changed", "the user"],
        ["writeback_due", "hoppy-core"],
        ["writeback_requested", "hoppy-core"],
        ["writeback_labeled", "hoppy-intake"],
      ]);
      const detail = yield* (yield* BoardStore).getCard(cardId);
      assert.deepStrictEqual(JSON.parse(detail.events[0]?.payload ?? "{}"), {
        sourceType: "gmail",
        firstSeenAt: example.firstSeenAt,
      });
      assert.deepStrictEqual(JSON.parse(detail.events[1]?.payload ?? "{}"), {
        dedupeKey: example.dedupeKey,
      });
      yield* runner.runNow();
      assert.deepStrictEqual(intake.requests, [example.id]);
      assert.deepStrictEqual(intake.processed, [[writebackOf(example.id)]]);
    }),
  );
});

it.effect("a card that is not moved to Handled asks intake for nothing", () => {
  const intake = makeIntake();
  return withRunner(
    intake,
    Effect.gen(function* () {
      const cardId = yield* accept(example);
      yield* moveTo(cardId, "col_needs_you");
      yield* (yield* WritebackRunner).runNow();
      assert.deepStrictEqual(intake.requests, []);
      assert.deepStrictEqual(intake.processed, []);
      assert.deepStrictEqual(yield* types(cardId), [
        "fetched",
        "deduped",
        "received",
        "column_changed",
      ]);
    }),
  );
});

it.effect("a card reopened before its request is made still gets the label asked for", () => {
  const intake = makeIntake();
  return withRunner(
    intake,
    Effect.gen(function* () {
      const cardId = yield* accept(example);
      yield* moveTo(cardId, "col_handled");
      yield* moveTo(cardId, "col_needs_you");
      yield* (yield* WritebackRunner).runNow();
      assert.deepStrictEqual(intake.requests, [example.id]);
      assert.equal((yield* types(cardId)).includes("writeback_requested"), true);
    }),
  );
});

it.effect("a card that was handled before write-back existed is left alone", () => {
  const intake = makeIntake();
  return withRunner(
    intake,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const cardId = yield* accept(example);
      yield* sql`UPDATE intake_item SET intake_status = 'handled'`;
      yield* sql`UPDATE board_card SET column_id = 'col_handled'`;
      yield* (yield* WritebackRunner).runNow();
      assert.deepStrictEqual(intake.requests, []);
      assert.equal((yield* types(cardId)).includes("writeback_requested"), false);
    }),
  );
});

it.effect("an intake that is down leaves the request for the next run, once", () => {
  const intake = makeIntake();
  return withRunner(
    intake,
    Effect.gen(function* () {
      const runner = yield* WritebackRunner;
      const cardId = yield* accept(example);
      yield* moveTo(cardId, "col_handled");
      intake.script.requestFailures = 1;
      yield* runner.runNow();
      assert.equal((yield* types(cardId)).includes("writeback_requested"), false);
      yield* runner.runNow();
      yield* runner.runNow();
      assert.equal(
        (yield* types(cardId)).filter((type) => type === "writeback_requested").length,
        1,
      );
      assert.deepStrictEqual(intake.requests, [example.id, example.id]);
    }),
  );
});

it.effect(
  "a lost reply loses no attempt: later runs log every outcome and keep earlier rows",
  () => {
    const intake = makeIntake();
    return withRunner(
      intake,
      Effect.gen(function* () {
        const runner = yield* WritebackRunner;
        const cardId = yield* accept(example);
        yield* moveTo(cardId, "col_handled");
        const id = writebackOf(example.id);
        const first = failure(1, "Gmail credentials were rejected");
        const second = failure(2, "Gmail request failed (500)");
        const pending = (outcomes: WritebackState["outcomes"]): WritebackState => ({
          id,
          status: "pending",
          attempts: outcomes.length,
          lastError: outcomes.at(-1)?.error ?? null,
          outcomes,
        });
        const replies: Array<ReadonlyArray<WritebackState>> = [
          [pending([first, second])],
          [pending([first, second])],
          [{ ...pending([first, second, success(3)]), status: "done", lastError: null }],
        ];
        intake.script.respond = () => replies.shift() ?? [];
        // Attempt 1 happened at intake, but its reply never reached core.
        intake.script.processFailures = 1;
        yield* runner.runNow();
        const lost = yield* (yield* BoardStore).getCard(cardId);
        assert.equal(
          lost.events.some((event) => event.type === "writeback_failed"),
          false,
        );
        yield* runner.runNow();
        yield* runner.runNow();
        const afterReplay = (yield* (yield* BoardStore).getCard(cardId)).events;
        yield* runner.runNow();
        const detail = yield* (yield* BoardStore).getCard(cardId);
        assert.deepStrictEqual(detail.events.slice(0, afterReplay.length), afterReplay);
        assert.deepStrictEqual(
          detail.events
            .filter((event) => ["writeback_failed", "writeback_labeled"].includes(event.type))
            .map((event) => ({ type: event.type, ...JSON.parse(event.payload) }))
            .map((entry) => [entry.type, entry.attempts, entry.error ?? null, entry.final ?? null]),
          [
            ["writeback_failed", 1, "Gmail credentials were rejected", false],
            ["writeback_failed", 2, "Gmail request failed (500)", false],
            ["writeback_labeled", 3, null, null],
          ],
        );
      }),
    );
  },
);

it.effect("a failure that intake gives up on is final and is not processed again", () => {
  const intake = makeIntake();
  return withRunner(
    intake,
    Effect.gen(function* () {
      const runner = yield* WritebackRunner;
      const cardId = yield* accept(example);
      yield* moveTo(cardId, "col_handled");
      const id = writebackOf(example.id);
      intake.script.respond = () => [
        {
          id,
          status: "failed",
          attempts: 5,
          lastError: "Gmail request failed (500)",
          outcomes: [failure(5, "Gmail request failed (500)")],
        },
      ];
      yield* runner.runNow();
      yield* runner.runNow();
      assert.equal(intake.processed.length, 1);
      const last = (yield* (yield* BoardStore).getCard(cardId)).events.at(-1);
      assert.equal(last?.type, "writeback_failed");
      assert.equal(JSON.parse(last?.payload ?? "{}").final, true);
    }),
  );
});

it.effect("a large backlog is processed in calls of at most one batch", () => {
  const intake = makeIntake();
  const names = Array.from({ length: writebackBatchSize * 2 + 1 }, (_, index) => `backlog${index}`);
  return withRunner(
    intake,
    Effect.gen(function* () {
      for (const name of names) {
        yield* moveTo(yield* accept(intakeNamed(name)), "col_handled");
      }
      intake.script.respond = (ids) =>
        ids.map((id) => ({
          id,
          status: "done",
          attempts: 1,
          lastError: null,
          outcomes: [success(1)],
        }));
      yield* (yield* WritebackRunner).runNow();
      assert.deepStrictEqual(
        intake.processed.map((ids) => ids.length),
        [writebackBatchSize, writebackBatchSize, 1],
      );
      assert.equal(intake.processed.flat().length, names.length);
    }),
  );
});

/**
 * Issue 6 review: each pass looks up, per event, whether a request or attempt names it. These
 * lookups must go through the 0003 indexes, so a growing log does not make every pass scan it.
 */
it.effect("the runner's lookups use the write-back indexes, not a scan of the log", () =>
  Effect.gen(function* () {
    const plan = (query: string, params: ReadonlyArray<unknown> = []) =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const rows = yield* sql.unsafe<{ detail: string }>(`EXPLAIN QUERY PLAN ${query}`, params);
        return rows.map((row) => row.detail);
      });
    // The wording of a plan line can differ between SQLite versions; what must hold is that the
    // searched alias goes through the named index on the named column.
    const keyed = (lines: ReadonlyArray<string>, alias: string, index: string, column: string) =>
      lines.some(
        (line) =>
          new RegExp(`SEARCH\\s+${alias}\\b`).test(line) &&
          line.includes(index) &&
          new RegExp(`${column}\\s*=\\s*\\?`).test(line),
      );
    const lookups = [
      ["due", yield* plan(dueQuery), "requested", "intake_event_due_request", "due_event_id"],
      ["open", yield* plan(openQuery), "ended", "intake_event_writeback", "writeback_id"],
      [
        "attempt",
        yield* plan(loggedAttemptQuery, ["wb_example", 1]),
        "intake_event",
        "intake_event_writeback",
        "writeback_id",
      ],
    ] as const;
    for (const [name, lines, alias, index, column] of lookups) {
      assert.ok(keyed(lines, alias, index, column), `${name} lookup plan: ${lines.join(" | ")}`);
    }
  }).pipe(
    Effect.provide(
      CoreDbLive.pipe(Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnvRecord({})))),
    ),
  ),
);
