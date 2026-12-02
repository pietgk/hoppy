import assert from "node:assert/strict";
import { it } from "@effect/vitest";
import { IntakeSources, IntakeSourcesLive } from "@hoppy/intake/sources";
import { ConfigProvider, Effect, Layer } from "effect";
import { IntakeDbLive } from "./db.ts";
import {
  credentialsFrom,
  type GmailMessage,
  GmailSettings,
  gmailClientLayer,
} from "./gmail-client.ts";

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

const layer = IntakeSourcesLive.pipe(
  Layer.provide(
    gmailClientLayer({
      messages: [application, other],
      historyId: "100",
    }),
  ),
  Layer.provide(
    IntakeDbLive.pipe(Layer.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({})))),
  ),
  Layer.provide(
    Layer.succeed(GmailSettings, {
      labelIn: "Hoppy/In",
      loadCredentials: credentialsFrom({
        clientId: undefined,
        clientSecret: undefined,
        refreshToken: undefined,
      }),
    }),
  ),
);

it.effect("registers the Gmail intake source and no other source", () =>
  Effect.gen(function* () {
    const sources = yield* IntakeSources;
    const gmail = yield* sources.get("gmail");
    const fetched = yield* gmail.fetchNew(null);
    assert.deepStrictEqual(
      fetched.map((item) => item.externalId),
      ["examplemessage1"],
    );
    assert.strictEqual(gmail.type, "gmail");
    assert.strictEqual(gmail.id, "src_gmail");

    const linkedin = yield* Effect.result(sources.get("linkedin"));
    assert.strictEqual(linkedin._tag, "Failure");
    const jobsite = yield* Effect.result(sources.get("jobsite"));
    assert.strictEqual(jobsite._tag, "Failure");
    const tabby = yield* Effect.result(sources.get("tabby"));
    assert.strictEqual(tabby._tag, "Failure");
  }).pipe(Effect.provide(layer)),
);
