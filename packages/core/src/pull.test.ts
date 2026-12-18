import assert from "node:assert/strict";
import { it } from "@effect/vitest";
import type { SubscriptionQuery } from "@hoppy/shared";
import { ConfigProvider, Deferred, Effect, Fiber, Layer, Queue } from "effect";
import { SqlClient } from "effect/sql";
import { TestClock } from "effect/testing";
import { BoardStore } from "./board-store.ts";
import { IntakeClient, IntakeClientError, type NewIntake } from "./intake-client.ts";
import { IntakePull, IntakePullTimer, pullInterval } from "./pull.ts";
import { CorePull } from "./runtime.ts";
import { SubscriptionStore } from "./subscription-store.ts";

const applicationReceived: NewIntake = {
  id: "gmail_examplemessage1",
  dedupeKey: "gmail\u001fexamplemessage1",
  firstSeenAt: "2024-01-01T00:00:00.000Z",
  sourceType: "gmail",
  externalId: "examplemessage1",
  kind: "gmail",
  routedTo: [],
  title: "Application received — Example Co",
  summary: "Thanks for applying to Example Co",
};

type Reply = Deferred.Deferred<ReadonlyArray<NewIntake>, IntakeClientError>;

/**
 * A stand-in for Hoppy intake that answers only when the test says so.
 * Each `listNew` hands the test one `Reply` to complete; each `ack` is recorded.
 */
const makeIntake = Effect.gen(function* () {
  const calls = yield* Queue.unbounded<Reply>();
  const acks = yield* Queue.unbounded<ReadonlyArray<string>>();
  const ackFailures: Array<IntakeClientError> = [];
  /** The subscriptions each `listNew` was given, in call order. */
  const asked: Array<ReadonlyArray<SubscriptionQuery>> = [];
  const client = IntakeClient.of({
    listNew: (subscriptions) =>
      Effect.gen(function* () {
        asked.push(subscriptions);
        const reply: Reply = yield* Deferred.make<ReadonlyArray<NewIntake>, IntakeClientError>();
        yield* Queue.offer(calls, reply);
        return yield* Deferred.await(reply);
      }),
    ack: (ids) =>
      Effect.gen(function* () {
        const failure = ackFailures.shift();
        if (failure !== undefined) return yield* failure;
        yield* Queue.offer(acks, ids);
      }),
    requestMarkHandled: () =>
      Effect.fail(new IntakeClientError({ message: "write-back is not under test here" })),
    processWritebacks: () =>
      Effect.fail(new IntakeClientError({ message: "write-back is not under test here" })),
  });
  return { client, calls, acks, ackFailures, asked };
});

const config = Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnvRecord({})));

const withPull = <A, E>(
  use: (
    intake: Effect.Success<typeof makeIntake>,
  ) => Effect.Effect<A, E, IntakePull | BoardStore | SubscriptionStore | SqlClient.SqlClient>,
  options?: { readonly timer?: boolean },
) =>
  Effect.gen(function* () {
    const intake = yield* makeIntake;
    const pull = CorePull.pipe(Layer.provideMerge(Layer.succeed(IntakeClient, intake.client)));
    const stack = options?.timer === true ? IntakePullTimer.pipe(Layer.provideMerge(pull)) : pull;
    return yield* use(intake).pipe(Effect.provide(stack.pipe(config)));
  });

it.effect("list_board's pull request returns the stored board while the intake call is open", () =>
  withPull((intake) =>
    Effect.gen(function* () {
      const pull = yield* IntakePull;
      const store = yield* BoardStore;

      yield* pull.request();
      const reply = yield* Queue.take(intake.calls);
      const during = yield* store.listBoard();
      assert.equal(during.cards.length, 0);

      yield* Deferred.succeed(reply, [applicationReceived]);
      assert.deepStrictEqual(yield* Queue.take(intake.acks), [applicationReceived.id]);
      const after = yield* store.listBoard();
      assert.deepStrictEqual(
        after.cards.map((card) => [card.title, card.columnId]),
        [["Application received — Example Co", "col_new"]],
      );
    }),
  ),
);

it.effect("a second trigger during a pull leaves it running and starts no other", () =>
  withPull((intake) =>
    Effect.gen(function* () {
      const pull = yield* IntakePull;
      yield* pull.request();
      const first = yield* Queue.take(intake.calls);
      yield* pull.request();
      yield* pull.request();
      yield* pull.pullNow();
      assert.equal(yield* Queue.size(intake.calls), 0);

      yield* Deferred.succeed(first, []);
      // The gate is free again: the next trigger starts a fresh pull.
      yield* pull.request();
      const second = yield* Queue.take(intake.calls);
      yield* Deferred.succeed(second, []);
    }),
  ),
);

it.effect("the 60-second timer does not overlap a running pull and survives a failure", () =>
  withPull(
    (intake) =>
      Effect.gen(function* () {
        const pull = yield* IntakePull;
        // Startup pull, held open across a timer tick.
        const startup = yield* Queue.take(intake.calls);
        yield* TestClock.adjust(pullInterval);
        yield* pull.request();
        assert.equal(yield* Queue.size(intake.calls), 0);

        yield* Deferred.fail(startup, new IntakeClientError({ message: "Gmail is unreachable" }));
        yield* TestClock.adjust(pullInterval);
        const afterFailure = yield* Queue.take(intake.calls);
        yield* Deferred.succeed(afterFailure, [applicationReceived]);
        assert.deepStrictEqual(yield* Queue.take(intake.acks), [applicationReceived.id]);
      }),
    { timer: true },
  ),
);

it.effect("a lost acknowledgement is retried on the next delivery without changing the card", () =>
  withPull((intake) =>
    Effect.gen(function* () {
      const pull = yield* IntakePull;
      const store = yield* BoardStore;
      intake.ackFailures.push(new IntakeClientError({ message: "connection closed" }));

      const deliver = (reply: ReadonlyArray<NewIntake>) =>
        Effect.gen(function* () {
          const running = yield* Effect.forkChild(pull.pullNow());
          yield* Deferred.succeed(yield* Queue.take(intake.calls), reply);
          yield* Fiber.join(running);
        });

      // The first ack fails after the commit: the card exists and nothing was acknowledged.
      yield* deliver([applicationReceived]);
      assert.equal(yield* Queue.size(intake.acks), 0);
      const card = (yield* store.listBoard()).cards[0];
      assert.ok(card);
      yield* store.moveCard({ cardId: card.id, columnId: "col_handled", actor: "the user" });
      const before = yield* store.getCard(card.id);

      yield* deliver([applicationReceived]);
      assert.deepStrictEqual(yield* Queue.take(intake.acks), [applicationReceived.id]);
      assert.deepStrictEqual(yield* store.getCard(card.id), before);
      assert.equal((yield* store.listBoard()).cards.length, 1);
    }),
  ),
);

it.effect("an intake whose write rolled back is not acknowledged", () =>
  withPull((intake) =>
    Effect.gen(function* () {
      const pull = yield* IntakePull;
      const store = yield* BoardStore;
      const sql = yield* SqlClient.SqlClient;
      yield* sql`
        CREATE TRIGGER fail_one BEFORE INSERT ON intake_item
        WHEN NEW.intake_ref = 'gmail_bad'
        BEGIN SELECT RAISE(ABORT, 'disk full'); END
      `;
      yield* pull.request();
      yield* Deferred.succeed(yield* Queue.take(intake.calls), [
        { ...applicationReceived, id: "gmail_bad" },
        applicationReceived,
      ]);
      assert.deepStrictEqual(yield* Queue.take(intake.acks), [applicationReceived.id]);
      assert.equal((yield* store.listBoard()).cards.length, 1);
    }),
  ),
);

it.effect("a missing subject gets a neutral title", () =>
  withPull((intake) =>
    Effect.gen(function* () {
      const pull = yield* IntakePull;
      const store = yield* BoardStore;
      yield* pull.request();
      yield* Deferred.succeed(yield* Queue.take(intake.calls), [
        { ...applicationReceived, id: "gmail_nosubject", title: "  ", summary: "Hello" },
      ]);
      yield* Queue.take(intake.acks);
      assert.deepStrictEqual(
        (yield* store.listBoard()).cards.map((card) => card.title),
        ["(No subject)"],
      );
    }),
  ),
);

// Intent (ADR 0016): each pull hands the stored subscriptions to Hoppy intake, and a card for
// mail it routed arrives routed to those consumers.
it.effect("a pull passes the subscriptions on and saves each card's routes", () =>
  withPull((intake) =>
    Effect.gen(function* () {
      const pull = yield* IntakePull;
      const store = yield* BoardStore;
      yield* (yield* SubscriptionStore).subscribe({
        consumer: "applylin",
        senders: ["alerts@example.com"],
        days: 5,
        actor: "test",
      });
      yield* pull.request();
      const reply = yield* Queue.take(intake.calls);
      assert.deepStrictEqual(intake.asked, [
        [{ consumer: "applylin", senders: ["alerts@example.com"], days: 5, kind: "job-alert" }],
      ]);
      yield* Deferred.succeed(reply, [
        { ...applicationReceived, kind: "job-alert", routedTo: ["applylin"] },
      ]);
      yield* Queue.take(intake.acks);
      assert.deepStrictEqual(
        (yield* store.listBoard()).cards.map((card) => [card.kind, card.routedTo]),
        [["job-alert", ["applylin"]]],
      );
    }),
  ),
);

// Intent (ADR 0016): a subscription changed on a running core is what the next pull searches
// for, with no restart and no edit of the integration's line.
it.effect("a changed subscription is the next pull's search without a restart", () =>
  withPull((intake) =>
    Effect.gen(function* () {
      const pull = yield* IntakePull;
      const subscriptions = yield* SubscriptionStore;
      const pullOnce = Effect.gen(function* () {
        const running = yield* Effect.forkChild(pull.pullNow());
        yield* Deferred.succeed(yield* Queue.take(intake.calls), []);
        yield* Fiber.join(running);
      });
      yield* subscriptions.subscribe({
        consumer: "applylin",
        senders: ["alerts@example.com"],
        actor: "test",
      });
      yield* pullOnce;
      yield* subscriptions.subscribe({
        consumer: "applylin",
        senders: ["jobs@example.org"],
        days: 7,
        actor: "test",
      });
      yield* pullOnce;
      yield* subscriptions.unsubscribe({ consumer: "applylin", actor: "test" });
      yield* pullOnce;
      assert.deepStrictEqual(
        intake.asked.map((asked) => asked.map(({ senders, days }) => [senders, days])),
        [[[["alerts@example.com"], 3]], [[["jobs@example.org"], 7]], []],
      );
    }),
  ),
);
