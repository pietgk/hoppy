import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { it } from "@effect/vitest";
import { BoardRead, Subscription } from "@hoppy/shared";
import { Effect, Schedule, Schema } from "effect";
import { call, coreClient } from "./mcp-client.ts";

// Intent (ADR 0016): a consumer subscribes to a sender over the real MCP servers; a placeholder
// alert from that sender is then a New card routed to the consumer, with the subscription's kind
// and its Gmail origin, and a restart that fetches the same mail again adds no second card.

const CardDetail = Schema.Struct({
  card: Schema.Struct({
    id: Schema.String,
    columnId: Schema.String,
    kind: Schema.String,
    routedTo: Schema.Array(Schema.String),
  }),
  origin: Schema.NullOr(Schema.Struct({ sourceType: Schema.String, externalId: Schema.String })),
});
const Subscriptions = Schema.Struct({ subscriptions: Schema.Array(Subscription) });

const scriptedIntake = fileURLToPath(new URL("./scripted-intake-server.ts", import.meta.url));

/** list_board starts the pull in the background, so cards show on a later read. */
const boardWith = (cards: number, routedTo?: string) =>
  Effect.gen(function* () {
    const board = yield* call("list_board", BoardRead, routedTo === undefined ? {} : { routedTo });
    if (board.cards.length < cards || board.intake.lastGoodFetchAt === null) {
      return yield* Effect.fail("cards not on the board yet");
    }
    return board;
  }).pipe(Effect.retry({ schedule: Schedule.spaced("50 millis"), times: 200 }));

const describeCards = (board: typeof BoardRead.Type) =>
  Effect.forEach(board.cards, (card) => call("get_card", CardDetail, { cardId: card.id }));

/**
 * Core starts pulling before a client can call it, so the subscription is made in a first run
 * whose mailbox holds one unrelated mail, and the alerts arrive in the runs after it.
 */
const withJourney = (
  use: (run: (script: string) => Record<string, string>) => Effect.Effect<void, unknown, never>,
) =>
  Effect.gen(function* () {
    const base = join(tmpdir(), `hoppy-subscriptions-journey-${randomUUID()}`);
    const dbs = [`${base}-core.db`, `${base}-intake.db`];
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        for (const db of dbs)
          for (const suffix of ["", "-wal", "-shm"]) rmSync(`${db}${suffix}`, { force: true });
      }),
    );
    yield* use((script) => ({
      HOPPY_CORE_DB_PATH: dbs[0] ?? "",
      HOPPY_INTAKE_DB_PATH: dbs[1] ?? "",
      HOPPY_INTAKE_ENTRY: scriptedIntake,
      SCRIPTED_GMAIL_SCRIPT: script,
    }));
  }).pipe(Effect.scoped);

const subscribeApplylin = call("subscribe", Subscription, {
  consumer: "applylin",
  senders: ["alerts@example.com"],
  actor: "journey",
});

const withSubscription = (
  use: (run: (script: string) => Record<string, string>) => Effect.Effect<void, unknown, never>,
) =>
  withJourney((run) =>
    Effect.gen(function* () {
      yield* subscribeApplylin.pipe(
        Effect.andThen(boardWith(1)),
        Effect.provide(coreClient(run("single"))),
        Effect.scoped,
      );
      yield* use(run);
    }),
  );

/**
 * What the scripted mailbox holds for the subscribed sender alerts@example.com, as cards. The
 * labelled mail with a spoofed name was not new on the label, and the search finds it but its
 * sender is another address, so it is not fetched.
 */
const expected = [
  ["3 new roles at Example Co", "job-alert", "alertmessage1", ["applylin"]],
  ["Application received — Example Co", "gmail", "examplemessage1", []],
  ["Roles you saved at Example Co", "job-alert", "alertmessage3", ["applylin"]],
];

it.live(
  "an alert from a subscribed sender is a New card routed to its consumer with its kind",
  () =>
    withSubscription((run) =>
      Effect.gen(function* () {
        const board = yield* boardWith(3);
        const details = yield* describeCards(board);
        assert.deepStrictEqual(
          board.cards
            .map((card, index) => [
              card.title,
              card.kind,
              details[index]?.origin?.externalId,
              [...card.routedTo],
            ])
            .sort(),
          expected.map((row) => [...row]).sort(),
        );
        for (const detail of details) {
          assert.equal(detail.card.columnId, "col_new");
          assert.equal(detail.origin?.sourceType, "gmail");
        }
        // The filter keeps only the consumer's cards.
        const mine = yield* boardWith(2, "applylin");
        assert.deepStrictEqual(mine.cards.map((card) => card.title).sort(), [
          "3 new roles at Example Co",
          "Roles you saved at Example Co",
        ]);
        const none = yield* call("list_board", BoardRead, { routedTo: "nobody" });
        assert.deepStrictEqual(none.cards, []);
        const listed = yield* call("list_subscriptions", Subscriptions, {});
        assert.deepStrictEqual(
          listed.subscriptions.map(({ consumer, senders, days, kind }) => ({
            consumer,
            senders,
            days,
            kind,
          })),
          [{ consumer: "applylin", senders: ["alerts@example.com"], days: 3, kind: "job-alert" }],
        );
      }).pipe(Effect.provide(coreClient(run("alerts"))), Effect.scoped),
    ),
);

it.live("fetching the same mail again after a restart adds no second card", () =>
  withSubscription((run) =>
    Effect.gen(function* () {
      const first = yield* boardWith(3).pipe(
        Effect.provide(coreClient(run("alerts"))),
        Effect.scoped,
      );
      const second = yield* boardWith(3).pipe(
        Effect.provide(coreClient(run("alerts"))),
        Effect.scoped,
      );
      assert.deepStrictEqual(
        second.cards.map((card) => card.id).sort(),
        first.cards.map((card) => card.id).sort(),
      );
      assert.equal(second.cards.length, 3);
    }),
  ),
);

it.live("after unsubscribing, the sender's mail is no longer fetched", () =>
  withJourney((run) =>
    Effect.gen(function* () {
      yield* subscribeApplylin.pipe(
        Effect.andThen(boardWith(1)),
        Effect.andThen(
          call("unsubscribe", Schema.Struct({ consumer: Schema.String }), {
            consumer: "applylin",
            actor: "journey",
          }),
        ),
        Effect.provide(coreClient(run("single"))),
        Effect.scoped,
      );
      const board = yield* boardWith(1).pipe(
        Effect.provide(coreClient(run("alerts"))),
        Effect.scoped,
      );
      assert.equal(
        board.cards.some((card) => card.title === "3 new roles at Example Co"),
        false,
      );
      assert.deepStrictEqual(
        board.cards.map((card) => card.routedTo.length),
        board.cards.map(() => 0),
      );
    }),
  ),
);

it.live("a subscription that names a Gmail query or more than 30 days back is refused", () =>
  withJourney((run) =>
    Effect.gen(function* () {
      const refused = (args: Record<string, unknown>) =>
        call("subscribe", Subscription, { consumer: "applylin", actor: "journey", ...args }).pipe(
          Effect.result,
          Effect.map((result) => result._tag),
        );
      assert.equal(yield* refused({ senders: ["from:(a@example.com) OR label:inbox"] }), "Failure");
      assert.equal(yield* refused({ senders: ["a@example.com"], days: 31 }), "Failure");
      assert.equal(yield* refused({ senders: ["a@example.com"], days: 0 }), "Failure");
      assert.equal(yield* refused({ senders: [] }), "Failure");
      const listed = yield* call("list_subscriptions", Subscriptions, {});
      assert.deepStrictEqual(listed.subscriptions, []);
      assert.equal(yield* refused({ senders: ["a@example.com"], days: 30 }), "Success");
    }).pipe(Effect.provide(coreClient(run("single"))), Effect.scoped),
  ),
);
