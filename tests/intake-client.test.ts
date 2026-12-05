import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { NodeServices } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { ConfigProvider, Effect, Layer } from "effect";
import { IntakeClient, IntakeClientLive } from "../packages/core/src/intake-client.ts";

const fakeIntake = fileURLToPath(new URL("./fake-intake-server.ts", import.meta.url));

/**
 * Issue 6 review: pull and write-back share one `IntakeClient`, so two calls that arrive before
 * the first connection exists must share one Hoppy intake process, not start one each.
 */
it.live("calls that arrive together start one Hoppy intake process", () =>
  Effect.gen(function* () {
    const spawnLog = join(tmpdir(), `hoppy-intake-spawns-${randomUUID()}.log`);
    yield* Effect.addFinalizer(() => Effect.sync(() => rmSync(spawnLog, { force: true })));
    // The child inherits the process environment; the ConfigProvider only feeds core's own config.
    process.env.FAKE_INTAKE_SPAWN_LOG = spawnLog;
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        delete process.env.FAKE_INTAKE_SPAWN_LOG;
      }),
    );
    const config = ConfigProvider.layer(
      ConfigProvider.fromEnvRecord({ HOPPY_INTAKE_ENTRY: fakeIntake }),
    );
    const client = yield* IntakeClient.pipe(
      Effect.provide(
        IntakeClientLive.pipe(Layer.provide(NodeServices.layer), Layer.provide(config)),
      ),
    );
    const listed = yield* Effect.all([client.listNew(), client.listNew(), client.listNew()], {
      concurrency: "unbounded",
    });
    assert.deepStrictEqual(
      listed.map((intakes) => intakes.length),
      [1, 1, 1],
    );
    assert.equal(readFileSync(spawnLog, "utf8").split("\n").filter(Boolean).length, 1);
  }).pipe(Effect.scoped),
);
