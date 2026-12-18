import assert from "node:assert/strict";
import { it } from "@effect/vitest";
import { ConfigProvider, Effect, Layer, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { CoreTest } from "./runtime.ts";
import { SubscriptionStore } from "./subscription-store.ts";

// Intent (ADR 0016): one subscription per consumer in core.db, senders only and never a Gmail
// query, days 1 to 30, and every change logged with its actor and time.

const layer = CoreTest.pipe(Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnvRecord({}))));

const LogRow = Schema.Struct({
  consumer: Schema.String,
  action: Schema.String,
  actor: Schema.String,
  at: Schema.String,
});
const log = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  return yield* Schema.decodeUnknownEffect(Schema.Array(LogRow))(
    yield* sql`SELECT consumer, action, actor, at FROM subscription_log ORDER BY at, rowid`,
  );
});

it.effect("a subscription takes its defaults and is listed with senders parsed", () =>
  Effect.gen(function* () {
    const store = yield* SubscriptionStore;
    yield* store.subscribe({
      consumer: "applylin",
      senders: ["Alerts@Example.com, @example.org"],
      actor: "applylin",
    });
    const [only, ...rest] = yield* store.list();
    assert.equal(rest.length, 0);
    assert.deepStrictEqual(
      { ...only, updatedAt: undefined },
      {
        consumer: "applylin",
        senders: ["alerts@example.com", "example.org"],
        days: 3,
        kind: "job-alert",
        updatedAt: undefined,
      },
    );
  }).pipe(Effect.provide(layer)),
);

it.effect("subscribing again replaces the consumer's subscription and logs both changes", () =>
  Effect.gen(function* () {
    const store = yield* SubscriptionStore;
    yield* store.subscribe({ consumer: "applylin", senders: ["a@example.com"], actor: "first" });
    yield* store.subscribe({
      consumer: "applylin",
      senders: ["b@example.com"],
      days: 30,
      kind: "posting",
      actor: "second",
    });
    yield* store.subscribe({ consumer: "other", senders: ["example.org"], actor: "third" });
    assert.deepStrictEqual(
      (yield* store.list()).map(({ consumer, senders, days, kind }) => ({
        consumer,
        senders,
        days,
        kind,
      })),
      [
        { consumer: "applylin", senders: ["b@example.com"], days: 30, kind: "posting" },
        { consumer: "other", senders: ["example.org"], days: 3, kind: "job-alert" },
      ],
    );
    const entries = yield* log;
    assert.deepStrictEqual(
      entries.map((entry) => [entry.consumer, entry.action, entry.actor]),
      [
        ["applylin", "subscribed", "first"],
        ["applylin", "replaced", "second"],
        ["other", "subscribed", "third"],
      ],
    );
    for (const entry of entries) assert.match(entry.at, /^\d{4}-\d\d-\d\dT/);
  }).pipe(Effect.provide(layer)),
);

it.effect("an entry that is not an address or a domain is refused and nothing is stored", () =>
  Effect.gen(function* () {
    const store = yield* SubscriptionStore;
    for (const senders of [
      ["from:(a@example.com) OR label:inbox"],
      ['"a@example.com"'],
      ["a@example.com", "not a sender"],
      [],
      ["   "],
    ]) {
      const result = yield* Effect.result(
        store.subscribe({ consumer: "applylin", senders, actor: "applylin" }),
      );
      assert.equal(
        result._tag === "Failure" ? result.failure._tag : "stored",
        "InvalidSubscription",
      );
    }
    assert.deepStrictEqual(yield* store.list(), []);
    assert.deepStrictEqual(yield* log, []);
  }).pipe(Effect.provide(layer)),
);

it.effect(
  "unsubscribing removes the subscription and logs it; an unknown consumer is refused",
  () =>
    Effect.gen(function* () {
      const store = yield* SubscriptionStore;
      yield* store.subscribe({ consumer: "applylin", senders: ["a@example.com"], actor: "setup" });
      yield* store.unsubscribe({ consumer: "applylin", actor: "applylin" });
      assert.deepStrictEqual(yield* store.list(), []);
      assert.deepStrictEqual(
        (yield* log).map((entry) => [entry.action, entry.actor]),
        [
          ["subscribed", "setup"],
          ["unsubscribed", "applylin"],
        ],
      );
      const missing = yield* Effect.result(store.unsubscribe({ consumer: "applylin", actor: "x" }));
      assert.equal(
        missing._tag === "Failure" ? missing.failure._tag : "removed",
        "SubscriptionNotFound",
      );
      assert.equal((yield* log).length, 2);
    }).pipe(Effect.provide(layer)),
);
