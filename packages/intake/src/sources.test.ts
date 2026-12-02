import assert from "node:assert/strict";
import { it } from "@effect/vitest";
import { IntakeSources } from "@hoppy/intake/sources";
import { ConfigProvider, Effect, Layer } from "effect";
import { scriptedGmail } from "../../../tests/gmail-http-script.ts";
import { IntakeTest } from "./runtime.ts";

const layer = IntakeTest.pipe(
  Layer.provide(scriptedGmail([], [], "single")),
  Layer.provide(
    ConfigProvider.layer(
      ConfigProvider.fromEnvRecord({
        GMAIL_CLIENT_ID: "example-client-id",
        GMAIL_CLIENT_SECRET: "example-client-secret",
        GMAIL_REFRESH_TOKEN: "example-refresh-token",
        GMAIL_LABEL_IN: "Hoppy/In",
      }),
    ),
  ),
);

it.layer(layer)((it) => {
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
    }),
  );
});
