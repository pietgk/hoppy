import assert from "node:assert/strict";
import { it } from "@effect/vitest";
import { ConfigProvider, Effect, Fiber, Layer, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { TestClock } from "effect/testing";
import { type GmailScript, scriptedGmail } from "../../../tests/gmail-http-script.ts";
import {
  GmailAccessError,
  GmailHistoryExpired,
  GmailMessageNotFound,
  gmailAccessMessages,
  gmailRequestFailed,
  gmailStatusError,
} from "./gmail-client.ts";
import { gmailLabel } from "./gmail-config.ts";
import {
  gmailCredentialsMissing,
  gmailCredentialsRejected,
  gmailSourceId,
} from "./gmail-source.ts";
import { IntakeHandler } from "./handler.ts";
import { IntakeSources } from "./intake-source.ts";
import { IntakeTest } from "./runtime.ts";

const presentEnv = {
  GMAIL_CLIENT_ID: "example-client-id",
  GMAIL_CLIENT_SECRET: "example-client-secret",
  GMAIL_REFRESH_TOKEN: "example-refresh-token",
  GMAIL_LABEL_IN: "Hoppy/In",
};

const withIntake = (
  script: GmailScript,
  env: Record<string, string | undefined>,
  urls: Array<string> = [],
  tokenBodies: Array<string> = [],
) =>
  IntakeTest.pipe(
    Layer.provide(scriptedGmail(urls, tokenBodies, script)),
    Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnvRecord(env))),
  );

const RawRow = Schema.Struct({
  id: Schema.String,
  source_id: Schema.String,
  external_id: Schema.String,
  payload: Schema.String,
  fetched_at: Schema.String,
  fetched_cursor: Schema.String,
});

const CursorRow = Schema.Struct({
  cursor: Schema.NullOr(Schema.String),
  last_error: Schema.NullOr(Schema.String),
});

const IdRow = Schema.Struct({
  id: Schema.String,
});

const rawRows = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  return yield* Schema.decodeUnknownEffect(Schema.Array(RawRow))(
    yield* sql`
      SELECT id, source_id, external_id, payload, fetched_at, fetched_cursor
      FROM raw_intake
      ORDER BY external_id
    `,
  );
});

const cursorRow = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* Schema.decodeUnknownEffect(Schema.Array(CursorRow))(
    yield* sql`SELECT cursor, last_error FROM fetch_cursor WHERE source_id = ${gmailSourceId}`,
  );
  return rows[0];
});

const canonicalIds = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  return yield* Schema.decodeUnknownEffect(Schema.Array(IdRow))(
    yield* sql`SELECT id FROM canonical_intake`,
  );
});

const settle = <A, E>(effect: Effect.Effect<A, E>) =>
  Effect.gen(function* () {
    const fiber = yield* Effect.forkChild(Effect.result(effect));
    yield* TestClock.adjust("30 seconds");
    return yield* Fiber.join(fiber);
  });

const noSecrets = (value: string) => {
  assert.equal(value.includes("example-client-secret"), false);
  assert.equal(value.includes("example-refresh-token"), false);
  assert.equal(value.includes("example-access-token"), false);
  assert.equal(value.includes("private-inbox@example.com"), false);
  assert.equal(value.includes("profile-address@example.com"), false);
};

const label = (env: Record<string, string | undefined>) =>
  gmailLabel.pipe(Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnvRecord(env))));

it.effect("a blank label falls back to Hoppy/In", () =>
  Effect.gen(function* () {
    assert.equal(yield* label({}), "Hoppy/In");
    assert.equal(yield* label({ GMAIL_LABEL_IN: "   " }), "Hoppy/In");
    assert.equal(yield* label({ GMAIL_LABEL_IN: "Hoppy/Later" }), "Hoppy/Later");
  }),
);

it.effect("status codes map to tagged Gmail errors", () =>
  Effect.sync(() => {
    const missing = new GmailMessageNotFound();
    const expired = new GmailHistoryExpired();
    assert.equal(
      gmailStatusError({
        kind: "gmail",
        status: 200,
        quota: false,
        retryAfter: null,
        notFound: missing,
      }),
      null,
    );
    const unauthorized = gmailStatusError({
      kind: "gmail",
      status: 401,
      quota: false,
      retryAfter: null,
      notFound: missing,
    });
    assert.equal(unauthorized?._tag, "GmailCredentialsError");
    if (unauthorized?._tag === "GmailCredentialsError")
      assert.equal(unauthorized.reason, "invalid");
    const quota = gmailStatusError({
      kind: "gmail",
      status: 403,
      quota: true,
      retryAfter: 2,
      notFound: missing,
    });
    assert.equal(quota?._tag, "GmailRateLimited");
    if (quota?._tag === "GmailRateLimited") assert.equal(quota.retryAfter, 2);
    const forbidden = gmailStatusError({
      kind: "gmail",
      status: 403,
      quota: false,
      retryAfter: null,
      notFound: missing,
    });
    assert.equal(forbidden?._tag, "GmailCredentialsError");
    assert.equal(
      gmailStatusError({
        kind: "gmail",
        status: 404,
        quota: false,
        retryAfter: null,
        notFound: expired,
      }),
      expired,
    );
    const server = gmailStatusError({
      kind: "gmail",
      status: 503,
      quota: false,
      retryAfter: null,
      notFound: missing,
    });
    assert.equal(server?._tag, "GmailRateLimited");
    const other = gmailStatusError({
      kind: "gmail",
      status: 418,
      quota: false,
      retryAfter: null,
      notFound: missing,
    });
    assert.ok(other instanceof GmailAccessError);
    assert.equal(other.message, gmailRequestFailed(418));
    const rejected = gmailStatusError({
      kind: "token",
      status: 400,
      quota: false,
      retryAfter: null,
      notFound: new GmailAccessError({ message: gmailAccessMessages.tokenRequestFailed }),
    });
    assert.equal(rejected?._tag, "GmailCredentialsError");
    const tokenDown = gmailStatusError({
      kind: "token",
      status: 500,
      quota: false,
      retryAfter: null,
      notFound: new GmailAccessError({ message: gmailAccessMessages.tokenRequestFailed }),
    });
    assert.equal(tokenDown?._tag, "GmailRateLimited");
  }),
);

it.effect("missing credentials fail before any request and write nothing", () => {
  const urls: Array<string> = [];
  return Effect.gen(function* () {
    const gmail = yield* (yield* IntakeSources).get("gmail");
    const missing = yield* Effect.result(gmail.fetchNew(null));
    assert.equal(missing._tag, "Failure");
    if (missing._tag === "Failure") {
      assert.equal(missing.failure._tag, "IntakeSourceError");
      assert.equal(missing.failure.reason, "credentials");
      assert.equal(missing.failure.message, gmailCredentialsMissing);
      noSecrets(JSON.stringify(missing.failure));
    }
    assert.deepStrictEqual(urls, []);
    assert.equal((yield* rawRows).length, 0);
    assert.equal((yield* cursorRow)?.cursor, null);
    assert.equal((yield* cursorRow)?.last_error, gmailCredentialsMissing);
  }).pipe(Effect.provide(withIntake("live", { GMAIL_LABEL_IN: "Hoppy/In" }, urls)));
});

it.effect("blank credentials are treated as missing and write nothing", () => {
  const urls: Array<string> = [];
  return Effect.gen(function* () {
    const gmail = yield* (yield* IntakeSources).get("gmail");
    const missing = yield* Effect.result(gmail.fetchNew(null));
    assert.equal(missing._tag, "Failure");
    if (missing._tag === "Failure") {
      assert.equal(missing.failure.message, gmailCredentialsMissing);
      noSecrets(`${missing.failure.message} ${JSON.stringify(missing.failure)}`);
    }
    assert.deepStrictEqual(urls, []);
    assert.equal((yield* rawRows).length, 0);
  }).pipe(
    Effect.provide(
      withIntake(
        "live",
        {
          GMAIL_CLIENT_ID: "   ",
          GMAIL_CLIENT_SECRET: "example-client-secret",
          GMAIL_REFRESH_TOKEN: "example-refresh-token",
          GMAIL_LABEL_IN: "Hoppy/In",
        },
        urls,
      ),
    ),
  );
});

it.effect("rejected credentials fail with a typed error and write nothing", () => {
  const urls: Array<string> = [];
  const tokenBodies: Array<string> = [];
  return Effect.gen(function* () {
    const gmail = yield* (yield* IntakeSources).get("gmail");
    const result = yield* Effect.result(gmail.fetchNew(null));
    assert.equal(result._tag, "Failure");
    if (result._tag === "Failure") {
      assert.equal(result.failure._tag, "IntakeSourceError");
      assert.equal(result.failure.reason, "credentials");
      assert.equal(result.failure.message, gmailCredentialsRejected);
      noSecrets(`${result.failure.message} ${JSON.stringify(result.failure)}`);
    }
    assert.equal(urls.length, 1);
    assert.equal(urls[0]?.includes("oauth2.googleapis.com"), true);
    assert.equal(
      urls.some((href) => href.includes("gmail.googleapis.com")),
      false,
    );
    for (const href of urls) noSecrets(href);
    assert.equal(tokenBodies[0]?.includes("grant_type=refresh_token"), true);
    assert.equal(tokenBodies[0]?.includes("example-refresh-token"), true);
    assert.equal((yield* rawRows).length, 0);
    assert.equal((yield* cursorRow)?.cursor, null);
    assert.equal((yield* cursorRow)?.last_error, gmailCredentialsRejected);
    noSecrets((yield* cursorRow)?.last_error ?? "");
  }).pipe(Effect.provide(withIntake("invalid", presentEnv, urls, tokenBodies)));
});

it.effect("a missing label records last_error and writes no raw intake", () => {
  const urls: Array<string> = [];
  return Effect.gen(function* () {
    const gmail = yield* (yield* IntakeSources).get("gmail");
    const result = yield* Effect.result(gmail.fetchNew(null));
    assert.equal(result._tag, "Failure");
    if (result._tag === "Failure") {
      assert.equal(result.failure.reason, "access");
      assert.equal(result.failure.message, gmailAccessMessages.labelMissing);
    }
    assert.equal(
      urls.some((href) => href.includes("/messages")),
      false,
    );
    assert.equal((yield* rawRows).length, 0);
    assert.equal((yield* cursorRow)?.last_error, gmailAccessMessages.labelMissing);
    assert.equal((yield* cursorRow)?.cursor, null);
  }).pipe(Effect.provide(withIntake("missing-label", presentEnv, urls)));
});

it.effect("an expired history id falls back to a full label listing", () => {
  const urls: Array<string> = [];
  return Effect.gen(function* () {
    const gmail = yield* (yield* IntakeSources).get("gmail");
    const fetched = yield* gmail.fetchNew("50");
    assert.deepStrictEqual(
      fetched.map((item) => item.externalId),
      ["examplemessage1", "examplemessage2"],
    );
    assert.equal(
      urls.some((href) => href.includes("/history")),
      true,
    );
    assert.equal(
      urls.some((href) => href.includes("/profile")),
      true,
    );
    assert.equal((yield* cursorRow)?.cursor, "100");
    assert.equal((yield* cursorRow)?.last_error, gmailAccessMessages.historyRelisted);
    const beforeAgain = urls.length;
    const again = yield* gmail.fetchNew("50");
    assert.deepStrictEqual(again, []);
    assert.equal((yield* rawRows).length, 2);
    assert.equal(
      urls.slice(beforeAgain).some((href) => href.includes("/messages/examplemessage")),
      false,
    );
  }).pipe(Effect.provide(withIntake("expired", presentEnv, urls)));
});

it.effect("the live client fetches Hoppy/In, paginates, and resumes from history", () => {
  const urls: Array<string> = [];
  const tokenBodies: Array<string> = [];
  return Effect.gen(function* () {
    const gmail = yield* (yield* IntakeSources).get("gmail");
    const first = yield* gmail.fetchNew(null);
    assert.deepStrictEqual(
      first.map((item) => item.externalId),
      ["examplemessage1", "examplemessage2"],
    );
    const lists = urls.filter((href) => new URL(href).pathname.endsWith("/messages"));
    assert.equal(lists.length, 2);
    for (const href of lists) {
      assert.equal(new URL(href).searchParams.get("labelIds"), "Label_1");
    }
    assert.equal(
      urls.some((href) => href.includes("/history")),
      false,
    );
    assert.equal((yield* cursorRow)?.cursor, "100");
    assert.equal((yield* cursorRow)?.last_error, null);
    const stored = yield* rawRows;
    assert.equal(stored.length, 2);
    for (const row of stored) {
      assert.equal(row.source_id, gmailSourceId);
      assert.match(row.id, /^raw_[0-9a-f-]{36}$/);
      assert.equal(row.id.includes(row.external_id), false);
      assert.equal(row.fetched_cursor, "none");
    }
    const firstPayloads = stored.map((row) => row.payload).join("\n");
    assert.equal(firstPayloads.includes("Application received — Example Co"), true);
    assert.equal(firstPayloads.includes("Second note — Example Co"), true);
    assert.equal(firstPayloads.includes("hiring@example.com"), true);
    noSecrets(firstPayloads);
    assert.equal((yield* canonicalIds).length, 0);

    const replayedFirst = yield* gmail.fetchNew(null);
    assert.deepStrictEqual(replayedFirst, []);
    assert.equal((yield* rawRows).length, 2);

    const cursor = (yield* cursorRow)?.cursor ?? null;
    const beforeResume = urls.length;
    const resumed = yield* gmail.fetchNew(cursor);
    assert.deepStrictEqual(
      resumed.map((item) => item.externalId),
      ["examplemessage3"],
    );
    const resumeUrls = urls.slice(beforeResume);
    const history = resumeUrls.find((href) => href.includes("/history"));
    assert.ok(history);
    const historyUrl = new URL(history);
    assert.equal(historyUrl.searchParams.get("startHistoryId"), "100");
    assert.equal(historyUrl.searchParams.get("labelId"), "Label_1");
    assert.deepStrictEqual(historyUrl.searchParams.getAll("historyTypes").sort(), [
      "labelAdded",
      "messageAdded",
    ]);
    assert.equal(
      resumeUrls.some((href) => href.includes("examplemessageother")),
      false,
    );
    assert.equal(
      resumeUrls.some((href) => href.includes("/profile")),
      false,
    );
    assert.equal((yield* cursorRow)?.cursor, "200");
    assert.equal((yield* rawRows).length, 3);

    const replayed = yield* gmail.fetchNew("100");
    assert.deepStrictEqual(replayed, []);
    const rows = yield* rawRows;
    assert.equal(rows.length, 3);
    assert.equal(rows.filter((row) => row.external_id === "examplemessage3").length, 1);
    const dumped = rows.map((row) => `${row.id} ${row.payload}`).join("\n");
    noSecrets(dumped);
    for (const href of urls) noSecrets(href);
    assert.equal(tokenBodies.length, 1);
    assert.equal(tokenBodies[0]?.includes("grant_type=refresh_token"), true);
    assert.equal(tokenBodies[0]?.includes("example-refresh-token"), true);
    assert.equal(urls.filter((href) => href.includes("oauth2.googleapis.com")).length, 1);
  }).pipe(Effect.provide(withIntake("live", presentEnv, urls, tokenBodies)));
});

it.effect("messages.get 404 does not fail the Gmail fetch", () => {
  const urls: Array<string> = [];
  return Effect.gen(function* () {
    const gmail = yield* (yield* IntakeSources).get("gmail");
    const fetched = yield* gmail.fetchNew(null);
    assert.deepStrictEqual(
      fetched.map((item) => item.externalId),
      ["examplemessage1"],
    );
    assert.equal(
      urls.some((href) => href.includes("/messages/examplemessage2")),
      true,
    );
    assert.equal((yield* cursorRow)?.cursor, "100");
    assert.equal(
      (yield* rawRows).some((row) => row.external_id === "examplemessage2"),
      false,
    );
  }).pipe(Effect.provide(withIntake("deleted", presentEnv, urls)));
});

it.effect("fetchNew uses the configured in-label", () => {
  const urls: Array<string> = [];
  return Effect.gen(function* () {
    const gmail = yield* (yield* IntakeSources).get("gmail");
    const fetched = yield* gmail.fetchNew(null);
    assert.deepStrictEqual(
      fetched.map((item) => item.externalId),
      ["examplemessage4"],
    );
    const list = urls.find((href) => new URL(href).pathname.endsWith("/messages"));
    assert.ok(list);
    assert.equal(new URL(list).searchParams.get("labelIds"), "Label_4");
  }).pipe(
    Effect.provide(
      withIntake(
        "later",
        {
          ...presentEnv,
          GMAIL_LABEL_IN: "Hoppy/Later",
        },
        urls,
      ),
    ),
  );
});

it.effect("a blank configured label still fetches Hoppy/In", () =>
  Effect.gen(function* () {
    const gmail = yield* (yield* IntakeSources).get("gmail");
    const fetched = yield* gmail.fetchNew(null);
    assert.deepStrictEqual(
      fetched.map((item) => item.externalId),
      ["examplemessage1"],
    );
  }).pipe(
    Effect.provide(
      withIntake("single", {
        ...presentEnv,
        GMAIL_LABEL_IN: "   ",
      }),
    ),
  ),
);

it.layer(withIntake("single", presentEnv), { buildPerTest: true })((it) => {
  it.effect("list_new_intakes returns the labeled message from the scripted client", () =>
    Effect.gen(function* () {
      const listed = yield* (yield* IntakeHandler).listNewIntakes();
      assert.equal(listed.intakes.length, 1);
      assert.equal(listed.intakes[0]?.externalId, "examplemessage1");
      assert.equal(listed.intakes[0]?.sourceType, "gmail");
      assert.equal((yield* rawRows).length, 1);
    }),
  );
});

it.effect("a quota 403 is retried and an auth 403 is not", () => {
  const quotaUrls: Array<string> = [];
  const authUrls: Array<string> = [];
  return Effect.gen(function* () {
    const quota = yield* settle(
      Effect.gen(function* () {
        const gmail = yield* (yield* IntakeSources).get("gmail");
        return yield* gmail.fetchNew(null);
      }).pipe(Effect.provide(withIntake("quota", presentEnv, quotaUrls))),
    );
    assert.equal(quota._tag, "Success");
    const quotaLabels = quotaUrls.filter((href) => href.includes("/labels"));
    assert.equal(quotaLabels.length, 3);

    const auth = yield* Effect.result(
      Effect.gen(function* () {
        const gmail = yield* (yield* IntakeSources).get("gmail");
        return yield* gmail.fetchNew(null);
      }).pipe(Effect.provide(withIntake("auth-forbidden", presentEnv, authUrls))),
    );
    assert.equal(auth._tag, "Failure");
    if (auth._tag === "Failure" && auth.failure._tag === "IntakeSourceError") {
      assert.equal(auth.failure.reason, "credentials");
    }
    assert.equal(authUrls.filter((href) => href.includes("/labels")).length, 1);
  });
});

it.effect("429 and 503 responses retry with a bound", () => {
  const rateUrls: Array<string> = [];
  const serverUrls: Array<string> = [];
  return Effect.gen(function* () {
    const rate = yield* settle(
      Effect.gen(function* () {
        const gmail = yield* (yield* IntakeSources).get("gmail");
        return yield* gmail.fetchNew(null);
      }).pipe(Effect.provide(withIntake("rate", presentEnv, rateUrls))),
    );
    assert.equal(rate._tag, "Success");
    assert.equal(rateUrls.filter((href) => href.includes("/labels")).length, 2);

    const server = yield* settle(
      Effect.gen(function* () {
        const gmail = yield* (yield* IntakeSources).get("gmail");
        const result = yield* Effect.result(gmail.fetchNew(null));
        return {
          result,
          rows: (yield* rawRows).length,
          lastError: (yield* cursorRow)?.last_error,
        };
      }).pipe(Effect.provide(withIntake("server", presentEnv, serverUrls))),
    );
    assert.equal(server._tag, "Success");
    if (server._tag === "Success") {
      assert.equal(server.success.result._tag, "Failure");
      if (server.success.result._tag === "Failure") {
        assert.equal(server.success.result.failure.reason, "rate-limit");
        assert.equal(server.success.result.failure.message, gmailAccessMessages.rateLimited);
      }
      assert.equal(server.success.rows, 0);
      assert.equal(server.success.lastError, gmailAccessMessages.rateLimited);
    }
    assert.equal(serverUrls.filter((href) => href.includes("/labels")).length, 4);
  });
});
