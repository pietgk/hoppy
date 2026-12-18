import assert from "node:assert/strict";
import { it } from "@effect/vitest";
import type { SubscriptionQuery } from "@hoppy/shared";
import { ConfigProvider, Effect, Layer, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { TestClock } from "effect/testing";
import { type GmailScript, scriptedGmail } from "../../../tests/gmail-http-script.ts";
import { gmailSourceId } from "./gmail-source.ts";
import { IntakeHandler } from "./handler.ts";
import { IntakeSources } from "./intake-source.ts";
import { IntakeTest } from "./runtime.ts";

// Intent (ADR 0016): mail from a subscription's senders reaches the board without the Hoppy/In
// label, routed to its consumer with the subscription's kind; one search runs for each
// subscription, and mail from a sender no subscription names is never fetched.

const env = {
  GMAIL_CLIENT_ID: "example-client-id",
  GMAIL_CLIENT_SECRET: "example-client-secret",
  GMAIL_REFRESH_TOKEN: "example-refresh-token",
  GMAIL_LABEL_IN: "Hoppy/In",
};

const withIntake = (script: GmailScript, extra: Record<string, string>, urls: Array<string>) =>
  IntakeTest.pipe(
    Layer.provide(scriptedGmail(urls, [], script)),
    Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnvRecord({ ...env, ...extra }))),
  );

const applylin: SubscriptionQuery = {
  consumer: "applylin",
  senders: ["alerts@example.com"],
  days: 3,
  kind: "job-alert",
};

const IdRow = Schema.Struct({ external_id: Schema.String });
const storedIds = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* Schema.decodeUnknownEffect(Schema.Array(IdRow))(
    yield* sql`SELECT external_id FROM raw_intake ORDER BY external_id`,
  );
  return rows.map((row) => row.external_id);
});
const CursorRow = Schema.Struct({ cursor: Schema.NullOr(Schema.String) });
const cursor = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* Schema.decodeUnknownEffect(Schema.Array(CursorRow))(
    yield* sql`SELECT cursor FROM fetch_cursor WHERE source_id = ${gmailSourceId}`,
  );
  return rows[0]?.cursor ?? null;
});

const searches = (urls: ReadonlyArray<string>) =>
  urls
    .map((href) => new URL(href).searchParams.get("q"))
    .filter((query): query is string => query !== null);

/** The message ids Hoppy intake asked Gmail to read in full. */
const messagesRead = (urls: ReadonlyArray<string>) =>
  urls.flatMap((href) => {
    const id = /\/messages\/([^/?]+)$/.exec(new URL(href).pathname)?.[1];
    return id === undefined ? [] : [id];
  });

it.effect(
  "an unlabelled mail from a subscribed sender arrives routed, with its kind and origin",
  () => {
    const urls: Array<string> = [];
    return Effect.gen(function* () {
      yield* TestClock.setTime(Date.UTC(2024, 0, 10, 12));
      const { intakes } = yield* (yield* IntakeHandler).listNewIntakes({
        subscriptions: [applylin],
      });
      assert.deepStrictEqual(
        intakes.map((item) => [item.externalId, item.kind, item.routedTo, item.title]),
        [
          ["alertmessage1", "job-alert", ["applylin"], "3 new roles at Example Co"],
          // On the label and from a subscribed sender: one item, not two.
          ["alertmessage3", "job-alert", ["applylin"], "Roles you saved at Example Co"],
          // On the label with the subscribed address only inside a quoted name: an ordinary item.
          ["alertmessage4", "gmail", [], "Labelled mail with a spoofed name"],
          // On the label and older than the search window, but from the subscribed address.
          ["alertmessage6", "job-alert", ["applylin"], "Older roles at Example Co"],
          ["examplemessage1", "gmail", [], "Application received — Example Co"],
        ],
      );
      // alertmessage2 and 5 match Gmail's `from:` search but their sender is not the subscribed address.
      assert.deepStrictEqual(yield* storedIds, [
        "alertmessage1",
        "alertmessage3",
        "alertmessage4",
        "alertmessage6",
        "examplemessage1",
      ]);
      assert.deepStrictEqual(searches(urls), ["from:(alerts@example.com) after:2024/01/07"]);
    }).pipe(Effect.provide(withIntake("alerts", {}, urls)));
  },
);

it.effect(
  "each subscription runs its own search, and a mail matching two carries both routes",
  () => {
    const urls: Array<string> = [];
    return Effect.gen(function* () {
      yield* TestClock.setTime(Date.UTC(2024, 0, 10, 12));
      const { intakes } = yield* (yield* IntakeHandler).listNewIntakes({
        subscriptions: [
          // Listed out of name order: the kind of the first consumer by name wins.
          { consumer: "zeta", senders: ["example.com"], days: 1, kind: "digest" },
          { ...applylin, days: 7 },
          { consumer: "jobs", senders: ["example.org"], days: 3, kind: "posting" },
        ],
      });
      assert.deepStrictEqual(
        intakes.map((item) => [item.externalId, item.kind, item.routedTo]),
        [
          ["alertmessage1", "job-alert", ["applylin", "zeta"]],
          ["alertmessage3", "job-alert", ["applylin", "zeta"]],
          ["alertmessage4", "gmail", []],
          ["alertmessage6", "job-alert", ["applylin", "zeta"]],
          // The domain subscription matches every example.com sender, labelled or not.
          ["examplemessage1", "digest", ["zeta"]],
          ["jobsmessage1", "posting", ["jobs"]],
        ],
      );
      assert.deepStrictEqual(searches(urls), [
        "from:(example.com) after:2024/01/09",
        "from:(alerts@example.com) after:2024/01/03",
        "from:(example.org) after:2024/01/07",
      ]);
      assert.equal(new Set(messagesRead(urls)).size, messagesRead(urls).length);
    }).pipe(Effect.provide(withIntake("alerts", {}, urls)));
  },
);

it.effect("mail from a sender no subscription names is never read or stored", () => {
  const urls: Array<string> = [];
  return Effect.gen(function* () {
    const { intakes } = yield* (yield* IntakeHandler).listNewIntakes({
      subscriptions: [{ ...applylin, consumer: "jobs", senders: ["jobs@example.org"] }],
    });
    assert.deepStrictEqual(
      intakes.map((item) => [item.externalId, item.routedTo]),
      [
        ["alertmessage3", []],
        ["alertmessage4", []],
        ["alertmessage6", []],
        ["examplemessage1", []],
        ["jobsmessage1", ["jobs"]],
      ],
    );
    const read = messagesRead(urls);
    assert.equal(read.includes("strangermessage1"), false);
    // The other subscription's sender is not searched for, so its mail is not read either.
    assert.equal(read.includes("alertmessage1"), false);
    assert.deepStrictEqual(yield* storedIds, [
      "alertmessage3",
      "alertmessage4",
      "alertmessage6",
      "examplemessage1",
      "jobsmessage1",
    ]);
  }).pipe(Effect.provide(withIntake("alerts", {}, urls)));
});

it.effect(
  "with no subscription no search runs, even with the old sender word in the environment",
  () => {
    const urls: Array<string> = [];
    return Effect.gen(function* () {
      const { intakes } = yield* (yield* IntakeHandler).listNewIntakes();
      assert.deepStrictEqual(
        intakes.map((item) => [item.externalId, item.kind, item.routedTo]),
        [
          ["alertmessage3", "gmail", []],
          ["alertmessage4", "gmail", []],
          ["alertmessage6", "gmail", []],
          ["examplemessage1", "gmail", []],
        ],
      );
      assert.deepStrictEqual(searches(urls), []);
    }).pipe(
      Effect.provide(
        withIntake(
          "alerts",
          { HOPPY_JOB_ALERT_FROM: "alerts@example.com", HOPPY_JOB_ALERT_DAYS: "5" },
          urls,
        ),
      ),
    );
  },
);

it.effect("a later fetch does not store an alert again", () => {
  const urls: Array<string> = [];
  return Effect.gen(function* () {
    const gmail = yield* (yield* IntakeSources).get("gmail");
    assert.equal((yield* gmail.fetchNew(null, [applylin])).length, 5);
    const before = yield* cursor;
    assert.deepStrictEqual(yield* gmail.fetchNew(before, [applylin]), []);
    assert.equal((yield* storedIds).length, 5);
    assert.equal(searches(urls).length, 2);
  }).pipe(Effect.provide(withIntake("alerts", {}, urls)));
});

it.effect("a refused search fails the whole fetch and keeps the cursor and the rows", () => {
  const urls: Array<string> = [];
  return Effect.gen(function* () {
    const gmail = yield* (yield* IntakeSources).get("gmail");
    const result = yield* Effect.result(gmail.fetchNew(null, [applylin]));
    assert.equal(result._tag, "Failure");
    assert.equal(yield* cursor, null);
    assert.deepStrictEqual(yield* storedIds, []);
  }).pipe(Effect.provide(withIntake("alerts-search-refused", {}, urls)));
});
