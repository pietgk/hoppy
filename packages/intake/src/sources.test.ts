import assert from "node:assert/strict";
import { it } from "@effect/vitest";
import { IntakeSources, IntakeSourcesLive } from "@hoppy/intake/sources";
import { Effect } from "effect";

it.effect("registers the stub Gmail source and no other source", () =>
  Effect.gen(function* () {
    const sources = yield* IntakeSources;
    const gmail = yield* sources.get("gmail");
    const fetched = yield* gmail.fetchNew(null);
    assert.deepStrictEqual(fetched, []);
    assert.strictEqual(gmail.type, "gmail");

    const linkedin = yield* Effect.result(sources.get("linkedin"));
    assert.strictEqual(linkedin._tag, "Failure");
    const jobsite = yield* Effect.result(sources.get("jobsite"));
    assert.strictEqual(jobsite._tag, "Failure");
    const tabby = yield* Effect.result(sources.get("tabby"));
    assert.strictEqual(tabby._tag, "Failure");
  }).pipe(Effect.provide(IntakeSourcesLive)),
);
