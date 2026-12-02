import assert from "node:assert/strict";
import { it } from "@effect/vitest";
import { Effect, Layer, Schema } from "effect";
import type { HttpClientRequest } from "effect/http";
import { type HttpBody, HttpClient, HttpClientResponse } from "effect/http";
import { SqlClient } from "effect/sql";
import { makeIntakeDbLive } from "./db.ts";
import {
  credentialsFrom,
  GmailClientLive,
  type GmailMessage,
  GmailSettings,
  gmailAccessMessages,
  gmailClientLayer,
  labelFrom,
} from "./gmail-client.ts";
import {
  gmailCredentialsMissing,
  gmailCredentialsRejected,
  gmailSourceId,
} from "./gmail-source.ts";
import { IntakeHandler, IntakeHandlerLive } from "./handler.ts";
import { IntakeSources, IntakeSourcesLive } from "./intake-source.ts";

const application: GmailMessage = {
  id: "examplemessage1",
  threadId: "threadexample1",
  historyId: "90",
  label: "Hoppy/In",
  subject: "Application received — Example Co",
  from: "hiring@example.com",
  snippet: "Thanks for applying to Example Co",
  internalDate: "1700000000000",
};

const other: GmailMessage = {
  id: "examplemessage2",
  threadId: "threadexample2",
  historyId: "95",
  label: "Other",
  subject: "Newsletter — Example Org",
  from: "news@example.com",
  snippet: "Monthly notes from Example Org",
  internalDate: "1700000001000",
};

const interview: GmailMessage = {
  id: "examplemessage3",
  threadId: "threadexample3",
  historyId: "120",
  label: "Hoppy/In",
  subject: "Interview hold — Example Co",
  from: "hiring@example.com",
  snippet: "A hold for Example Co",
  internalDate: "1700000002000",
};

const later: GmailMessage = {
  id: "examplemessage4",
  threadId: "threadexample4",
  historyId: "80",
  label: "Hoppy/Later",
  subject: "Saved role — Example Co",
  from: "hiring@example.com",
  snippet: "Saved for later at Example Co",
  internalDate: "1700000003000",
};

const RawRow = Schema.Struct({
  id: Schema.String,
  source_id: Schema.String,
  external_id: Schema.String,
  payload: Schema.String,
  fetched_at: Schema.String,
});

const CursorRow = Schema.Struct({
  cursor: Schema.NullOr(Schema.String),
  last_error: Schema.NullOr(Schema.String),
});

const IdRow = Schema.Struct({
  id: Schema.String,
});

const presentCredentials = credentialsFrom({
  clientId: "example-client-id",
  clientSecret: "example-client-secret",
  refreshToken: "example-refresh-token",
});

const missingCredentials = credentialsFrom({
  clientId: undefined,
  clientSecret: undefined,
  refreshToken: undefined,
});

const blankCredentials = credentialsFrom({
  clientId: "   ",
  clientSecret: "example-client-secret",
  refreshToken: "example-refresh-token",
});

const settingsLayer = (labelIn: string, loadCredentials: typeof presentCredentials) =>
  Layer.succeed(GmailSettings, { labelIn, loadCredentials });

const withFake = (mailbox: { messages: Array<GmailMessage>; historyId: string }, labelIn: string) =>
  IntakeSourcesLive.pipe(
    Layer.provide(gmailClientLayer(mailbox)),
    Layer.provideMerge(makeIntakeDbLive(":memory:")),
    Layer.provide(settingsLayer(labelIn, missingCredentials)),
  );

const rawRows = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  return yield* Schema.decodeUnknownEffect(Schema.Array(RawRow))(
    yield* sql`
      SELECT id, source_id, external_id, payload, fetched_at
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

const idsIn = (table: "canonical_intake" | "intake_link") =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const statement =
      table === "canonical_intake"
        ? sql`SELECT id FROM canonical_intake`
        : sql`SELECT raw_intake_id AS id FROM intake_link`;
    return yield* Schema.decodeUnknownEffect(Schema.Array(IdRow))(yield* statement);
  });

const requestText = (body: HttpBody.HttpBody): string => {
  if (body._tag === "Uint8Array") return body.text ?? new TextDecoder().decode(body.body);
  return "";
};

const jsonResponse = (
  request: HttpClientRequest.HttpClientRequest,
  status: number,
  body: unknown,
) =>
  HttpClientResponse.fromWeb(
    request,
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    }),
  );

const messageResponse = (id: string) => {
  const subjects: Record<string, string> = {
    examplemessage1: "Application received — Example Co",
    examplemessage2: "Second note — Example Co",
    examplemessage3: "Interview hold — Example Co",
  };
  return {
    id,
    threadId: `thread-${id}`,
    historyId: id === "examplemessage3" ? "150" : "90",
    labelIds: ["Label_1"],
    snippet: "Thanks for applying to Example Co",
    internalDate: "1700000000000",
    payload: {
      mimeType: "text/plain",
      headers: [
        { name: "Subject", value: subjects[id] ?? "" },
        { name: "From", value: "hiring@example.com" },
        { name: "To", value: "private-inbox@example.com" },
      ],
    },
  };
};

type Script = "live" | "invalid" | "missing-label" | "expired";

const scriptedHttp = (urls: Array<string>, tokenBodies: Array<string>, script: Script) =>
  Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((request, url) => {
      urls.push(url.href);
      if (url.origin === "https://oauth2.googleapis.com") {
        tokenBodies.push(requestText(request.body));
        if (script === "invalid") {
          return Effect.succeed(jsonResponse(request, 400, { error: "invalid_grant" }));
        }
        return Effect.succeed(
          jsonResponse(request, 200, {
            access_token: "example-access-token",
            token_type: "Bearer",
            expires_in: 3600,
          }),
        );
      }
      if (url.pathname.endsWith("/labels")) {
        const labels =
          script === "missing-label"
            ? [{ id: "Label_9", name: "Other" }]
            : [
                { id: "Label_9", name: "Other" },
                { id: "Label_1", name: "Hoppy/In" },
              ];
        return Effect.succeed(jsonResponse(request, 200, { labels }));
      }
      if (script === "expired" && url.pathname.endsWith("/history")) {
        return Effect.succeed(jsonResponse(request, 404, { error: { code: 404 } }));
      }
      if (url.pathname.endsWith("/profile")) {
        return Effect.succeed(
          jsonResponse(request, 200, {
            emailAddress: "profile-address@example.com",
            historyId: "100",
          }),
        );
      }
      if (url.pathname.endsWith("/messages")) {
        if (url.searchParams.get("pageToken") === "p2") {
          return Effect.succeed(
            jsonResponse(request, 200, {
              messages: [{ id: "examplemessage2", threadId: "threadexample2" }],
            }),
          );
        }
        return Effect.succeed(
          jsonResponse(request, 200, {
            messages: [{ id: "examplemessage1", threadId: "threadexample1" }],
            nextPageToken: "p2",
          }),
        );
      }
      if (url.pathname.endsWith("/history")) {
        return Effect.succeed(
          jsonResponse(request, 200, {
            historyId: "200",
            history: [
              {
                messagesAdded: [
                  {
                    message: {
                      id: "examplemessage3",
                      threadId: "threadexample3",
                      labelIds: ["Label_1"],
                    },
                  },
                  {
                    message: {
                      id: "examplemessageother",
                      threadId: "threadother",
                      labelIds: ["Label_9"],
                    },
                  },
                ],
              },
            ],
          }),
        );
      }
      const id = url.pathname.split("/").at(-1) ?? "";
      if (url.pathname.includes("/messages/")) {
        return Effect.succeed(jsonResponse(request, 200, messageResponse(id)));
      }
      return Effect.succeed(jsonResponse(request, 599, { unexpected: url.pathname }));
    }),
  );

const liveSources = (script: Script, urls: Array<string>, tokenBodies: Array<string>) =>
  IntakeSourcesLive.pipe(
    Layer.provide(GmailClientLive),
    Layer.provide(scriptedHttp(urls, tokenBodies, script)),
    Layer.provideMerge(makeIntakeDbLive(":memory:")),
    Layer.provide(settingsLayer("Hoppy/In", presentCredentials)),
  );

const noSecrets = (value: string) => {
  assert.equal(value.includes("example-client-secret"), false);
  assert.equal(value.includes("example-refresh-token"), false);
  assert.equal(value.includes("example-access-token"), false);
  assert.equal(value.includes("private-inbox@example.com"), false);
  assert.equal(value.includes("profile-address@example.com"), false);
};

it.effect("a fetch writes raw intakes and the same cursor does not duplicate them", () => {
  const mailbox = {
    messages: [application, other],
    historyId: "100",
  };
  return Effect.gen(function* () {
    const gmail = yield* (yield* IntakeSources).get("gmail");
    const first = yield* gmail.fetchNew(null);
    assert.deepStrictEqual(first, [{ sourceType: "gmail", externalId: "examplemessage1" }]);

    const stored = yield* rawRows;
    assert.equal(stored.length, 1);
    assert.equal(stored[0]?.source_id, gmailSourceId);
    assert.equal(stored[0]?.external_id, "examplemessage1");
    assert.equal(stored[0]?.id, "raw_src_gmail_examplemessage1_none");
    assert.equal(typeof stored[0]?.fetched_at, "string");
    const payload = JSON.parse(stored[0]?.payload ?? "{}") as {
      subject?: string;
      from?: string;
    };
    assert.equal(payload.subject, "Application received — Example Co");
    assert.equal(payload.from, "hiring@example.com");
    assert.equal((yield* cursorRow)?.cursor, "100");
    assert.equal((yield* cursorRow)?.last_error, null);
    assert.equal((yield* idsIn("canonical_intake")).length, 0);
    assert.equal((yield* idsIn("intake_link")).length, 0);

    yield* gmail.fetchNew(null);
    assert.equal((yield* rawRows).length, 1);

    mailbox.messages.push(interview);
    mailbox.historyId = "120";
    const resumed = yield* gmail.fetchNew("100");
    assert.deepStrictEqual(
      resumed.map((item) => item.externalId),
      ["examplemessage3"],
    );
    assert.equal((yield* rawRows).length, 2);
    assert.equal((yield* cursorRow)?.cursor, "120");

    yield* gmail.fetchNew("100");
    const rows = yield* rawRows;
    assert.equal(rows.length, 2);
    assert.equal(rows.filter((row) => row.external_id === "examplemessage3").length, 1);
  }).pipe(Effect.provide(withFake(mailbox, "Hoppy/In")));
});

it.effect("fetchNew uses the configured in-label and ignores other labels", () => {
  const mailbox = {
    messages: [application, later],
    historyId: "100",
  };
  return Effect.gen(function* () {
    const gmail = yield* (yield* IntakeSources).get("gmail");
    const fetched = yield* gmail.fetchNew(null);
    assert.deepStrictEqual(
      fetched.map((item) => item.externalId),
      ["examplemessage4"],
    );
  }).pipe(Effect.provide(withFake(mailbox, "Hoppy/Later")));
});

it.effect("a blank label falls back to Hoppy/In", () =>
  Effect.sync(() => {
    assert.equal(labelFrom("   "), "Hoppy/In");
    assert.equal(labelFrom(undefined), "Hoppy/In");
    assert.equal(labelFrom("Hoppy/Later"), "Hoppy/Later");
  }),
);

it.effect("an unusable cursor records last_error and writes no raw intake", () => {
  const mailbox = { messages: [application], historyId: "100" };
  return Effect.gen(function* () {
    const gmail = yield* (yield* IntakeSources).get("gmail");
    const result = yield* Effect.result(gmail.fetchNew("not-a-cursor"));
    assert.equal(result._tag, "Failure");
    if (result._tag === "Failure") {
      assert.equal(result.failure._tag, "IntakeSourceError");
      assert.equal(result.failure.reason, "access");
      assert.equal(result.failure.message, gmailAccessMessages.historyExpired);
    }
    assert.equal((yield* rawRows).length, 0);
    assert.equal((yield* cursorRow)?.cursor, null);
    assert.equal((yield* cursorRow)?.last_error, gmailAccessMessages.historyExpired);
  }).pipe(Effect.provide(withFake(mailbox, "Hoppy/In")));
});

it.effect("list_new_intakes returns the labeled message from the fake client", () => {
  const mailbox = { messages: [application, other], historyId: "100" };
  return Effect.gen(function* () {
    const listed = yield* (yield* IntakeHandler).listNewIntakes();
    assert.equal(listed.intakes.length, 1);
    assert.equal(listed.intakes[0]?.externalId, "examplemessage1");
    assert.equal(listed.intakes[0]?.sourceType, "gmail");
    assert.equal((yield* rawRows).length, 1);
  }).pipe(
    Effect.provide(
      IntakeHandlerLive.pipe(
        Layer.provide(gmailClientLayer(mailbox)),
        Layer.provideMerge(makeIntakeDbLive(":memory:")),
        Layer.provide(settingsLayer("Hoppy/In", missingCredentials)),
      ),
    ),
  );
});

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
    assert.equal(yield* cursorRow, undefined);
  }).pipe(
    Effect.provide(
      IntakeSourcesLive.pipe(
        Layer.provide(GmailClientLive),
        Layer.provide(scriptedHttp(urls, [], "live")),
        Layer.provideMerge(makeIntakeDbLive(":memory:")),
        Layer.provide(settingsLayer("Hoppy/In", missingCredentials)),
      ),
    ),
  );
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
      IntakeSourcesLive.pipe(
        Layer.provide(GmailClientLive),
        Layer.provide(scriptedHttp(urls, [], "live")),
        Layer.provideMerge(makeIntakeDbLive(":memory:")),
        Layer.provide(settingsLayer("Hoppy/In", blankCredentials)),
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
    assert.equal(yield* cursorRow, undefined);
  }).pipe(Effect.provide(liveSources("invalid", urls, tokenBodies)));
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
  }).pipe(Effect.provide(liveSources("missing-label", urls, [])));
});

it.effect("an expired history cursor does not advance and writes no raw intake", () => {
  const urls: Array<string> = [];
  return Effect.gen(function* () {
    const gmail = yield* (yield* IntakeSources).get("gmail");
    const result = yield* Effect.result(gmail.fetchNew("50"));
    assert.equal(result._tag, "Failure");
    if (result._tag === "Failure") {
      assert.equal(result.failure.message, gmailAccessMessages.historyExpired);
    }
    assert.equal((yield* rawRows).length, 0);
    assert.equal((yield* cursorRow)?.cursor, null);
    assert.equal((yield* cursorRow)?.last_error, gmailAccessMessages.historyExpired);
  }).pipe(Effect.provide(liveSources("expired", urls, [])));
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
    const firstPayloads = (yield* rawRows).map((row) => row.payload).join("\n");
    assert.equal(firstPayloads.includes("Application received — Example Co"), true);
    assert.equal(firstPayloads.includes("Second note — Example Co"), true);
    noSecrets(firstPayloads);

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

    yield* gmail.fetchNew("100");
    const rows = yield* rawRows;
    assert.equal(rows.length, 3);
    assert.equal(rows.filter((row) => row.external_id === "examplemessage3").length, 1);
    const stored = rows.map((row) => `${row.id} ${row.payload}`).join("\n");
    noSecrets(stored);
    for (const href of urls) noSecrets(href);
    assert.equal(tokenBodies[0]?.includes("grant_type=refresh_token"), true);
    assert.equal(tokenBodies[0]?.includes("example-refresh-token"), true);
  }).pipe(Effect.provide(liveSources("live", urls, tokenBodies)));
});
