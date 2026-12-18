import assert from "node:assert/strict";
import { it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { parseSenders, SubscriptionQuery } from "./subscription.ts";

// Intent (ADR 0016, PR #30's parsing): a subscription names addresses and domains, lowercased,
// and an entry that could add a Gmail search operator is rejected, never kept.

it.effect("senders are addresses and domains, lowercased, without repeats", () =>
  Effect.sync(() => {
    assert.deepStrictEqual(
      parseSenders("Alerts@Example.com, @example.org  example.net;alerts@example.com"),
      { valid: ["alerts@example.com", "example.org", "example.net"], rejected: [] },
    );
  }),
);

it.effect("an entry with a quote, bracket or colon, or a bare word, is rejected", () =>
  Effect.sync(() => {
    assert.deepStrictEqual(parseSenders('a@example.com) OR "x" label:inbox'), {
      valid: [],
      rejected: ["a@example.com)", "or", '"x"', "label:inbox"],
    });
    assert.deepStrictEqual(parseSenders("   "), { valid: [], rejected: [] });
  }),
);

it.effect("Hoppy intake's subscription input refuses a query-like or empty sender list", () =>
  Effect.sync(() => {
    const decode = (senders: ReadonlyArray<string>) =>
      Schema.decodeUnknownExit(SubscriptionQuery)({
        consumer: "applylin",
        senders,
        days: 3,
        kind: "job-alert",
      })._tag;
    assert.equal(decode(["alerts@example.com", "example.org"]), "Success");
    assert.equal(decode(["from:(a@example.com) OR label:inbox"]), "Failure");
    assert.equal(decode(["Alerts@Example.com"]), "Failure");
    assert.equal(decode([]), "Failure");
    assert.equal(decode(Array.from({ length: 21 }, (_, i) => `s${i}.example.com`)), "Failure");
  }),
);
