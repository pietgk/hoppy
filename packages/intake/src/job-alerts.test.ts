import assert from "node:assert/strict";
import { it } from "@effect/vitest";
import { ConfigProvider, Effect, Layer, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { TestClock } from "effect/testing";
import { type GmailScript, scriptedGmail } from "../../../tests/gmail-http-script.ts";
import { gmailSourceId } from "./gmail-source.ts";
import { IntakeHandler } from "./handler.ts";
import { IntakeSources } from "./intake-source.ts";
import { IntakeTest } from "./runtime.ts";

// Intent (ADR 0014): mail from the user's job-alert senders reaches the board without the
// Hoppy/In label, as kind job-alert, fetched next to the label and deduped by message id.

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
  urls.filter((href) => new URL(href).searchParams.has("q"));

it.effect("an unlabelled mail from a listed sender arrives as a job-alert with its origin", () => {
  const urls: Array<string> = [];
  return Effect.gen(function* () {
    yield* TestClock.setTime(Date.UTC(2024, 0, 10, 12));
    const { intakes } = yield* (yield* IntakeHandler).listNewIntakes();
    assert.deepStrictEqual(
      intakes.map((item) => [item.externalId, item.kind, item.sourceType, item.title]),
      [
        ["alertmessage1", "job-alert", "gmail", "3 new roles at Example Co"],
        // On the label and from a listed sender: one item, not two.
        ["alertmessage3", "job-alert", "gmail", "Roles you saved at Example Co"],
        // On the label with the listed address only inside a quoted name: an ordinary item.
        ["alertmessage4", "gmail", "gmail", "Labelled mail with a spoofed name"],
        ["examplemessage1", "gmail", "gmail", "Application received — Example Co"],
      ],
    );
    // alertmessage2 and 5 match Gmail's `from:` search but their sender is not the listed address.
    assert.deepStrictEqual(yield* storedIds, [
      "alertmessage1",
      "alertmessage3",
      "alertmessage4",
      "examplemessage1",
    ]);
    const asked = searches(urls);
    assert.equal(asked.length, 1);
    assert.equal(
      new URL(asked[0] ?? "").searchParams.get("q"),
      "from:(alerts@example.com) after:2024/01/07",
    );
  }).pipe(
    Effect.provide(withIntake("alerts", { HOPPY_JOB_ALERT_FROM: "alerts@example.com" }, urls)),
  );
});

it.effect("a later fetch does not store an alert again", () => {
  const urls: Array<string> = [];
  return Effect.gen(function* () {
    const gmail = yield* (yield* IntakeSources).get("gmail");
    assert.equal((yield* gmail.fetchNew(null)).length, 4);
    const before = yield* cursor;
    assert.deepStrictEqual(yield* gmail.fetchNew(before), []);
    assert.equal((yield* storedIds).length, 4);
    assert.equal(searches(urls).length, 2);
  }).pipe(
    Effect.provide(withIntake("alerts", { HOPPY_JOB_ALERT_FROM: "alerts@example.com" }, urls)),
  );
});

it.effect("without the sender setting no search runs and no alert is fetched", () => {
  const urls: Array<string> = [];
  return Effect.gen(function* () {
    const { intakes } = yield* (yield* IntakeHandler).listNewIntakes();
    assert.deepStrictEqual(
      intakes.map((item) => [item.externalId, item.kind]),
      [
        ["alertmessage3", "gmail"],
        ["alertmessage4", "gmail"],
        ["examplemessage1", "gmail"],
      ],
    );
    assert.deepStrictEqual(searches(urls), []);
  }).pipe(Effect.provide(withIntake("alerts", {}, urls)));
});

it.effect("a refused search fails the whole fetch and keeps the cursor and the rows", () => {
  const urls: Array<string> = [];
  return Effect.gen(function* () {
    const gmail = yield* (yield* IntakeSources).get("gmail");
    const result = yield* Effect.result(gmail.fetchNew(null));
    assert.equal(result._tag, "Failure");
    assert.equal(yield* cursor, null);
    assert.deepStrictEqual(yield* storedIds, []);
  }).pipe(
    Effect.provide(
      withIntake("alerts-search-refused", { HOPPY_JOB_ALERT_FROM: "alerts@example.com" }, urls),
    ),
  );
});
