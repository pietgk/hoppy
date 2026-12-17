import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { NodeServices } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { BoardRead } from "@hoppy/shared";
import { ConfigProvider, Effect, Layer, Schedule } from "effect";
import { McpClient, McpProtocol } from "effect/ai";
import { ChildProcess } from "effect/process";
import { IntakeHealth } from "../packages/core/src/health.ts";
import { IntakeClientLive } from "../packages/core/src/intake-client.ts";
import { IntakePull } from "../packages/core/src/pull.ts";
import { CorePull } from "../packages/core/src/runtime.ts";

const scriptedIntake = fileURLToPath(new URL("./scripted-intake-server.ts", import.meta.url));
const coreEntry = fileURLToPath(new URL("../packages/core/dist/main.js", import.meta.url));

/**
 * Plan "Hoppy v2", part 1: Hoppy tells the user when it cannot read Gmail. The scripted
 * Gmail answers the first request with 401 and every later one with 200.
 */
it.live(
  "a Gmail 401 shows as a credentials failure in core's health and clears on a good fetch",
  () =>
    Effect.gen(function* () {
      process.env.SCRIPTED_GMAIL_SCRIPT = "unauthorized-once";
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          delete process.env.SCRIPTED_GMAIL_SCRIPT;
        }),
      );
      const layer = CorePull.pipe(
        Layer.provideMerge(IntakeClientLive),
        Layer.provide(NodeServices.layer),
        Layer.provide(
          ConfigProvider.layer(
            ConfigProvider.fromEnvRecord({ HOPPY_INTAKE_ENTRY: scriptedIntake }),
          ),
        ),
      );
      yield* Effect.gen(function* () {
        const pull = yield* IntakePull;
        const health = yield* IntakeHealth;
        assert.deepStrictEqual(yield* health.current(), { lastGoodFetchAt: null, failure: null });

        yield* pull.pullNow();
        const failed = yield* health.current();
        assert.equal(failed.lastGoodFetchAt, null);
        assert.equal(failed.failure?.reason, "credentials");

        yield* pull.pullNow();
        const recovered = yield* health.current();
        assert.equal(recovered.failure, null);
        assert.notEqual(recovered.lastGoodFetchAt, null);
      }).pipe(Effect.provide(layer));
    }).pipe(Effect.scoped),
);

it.live("list_board answers the intake reason after a 401 and drops it after a good fetch", () =>
  Effect.gen(function* () {
    const mcp = yield* McpClient.McpClient;
    const tool = (yield* mcp.listTools()).find((candidate) => candidate.name === "list_board");
    assert.ok(tool, "list_board is missing");
    assert.equal(tool.annotations?.readOnlyHint, true);
    const read = mcp.callTool({ tool, schema: BoardRead, arguments: {} });
    const poll = <A>(until: (board: BoardRead) => A | undefined) =>
      read.pipe(
        Effect.flatMap((board) => {
          const found = until(board);
          return found === undefined ? Effect.fail("not yet") : Effect.succeed(found);
        }),
        Effect.retry({ schedule: Schedule.spaced("100 millis"), times: 100 }),
      );
    const failure = yield* poll((board) => board.intake.failure ?? undefined);
    assert.equal(failure.reason, "credentials");
    const good = yield* poll((board) => board.intake.lastGoodFetchAt ?? undefined);
    assert.ok(good);
    assert.equal((yield* read).intake.failure, null);
  }).pipe(
    Effect.provide(
      McpClient.layerStdio({
        name: "health-test",
        version: "0.0.0",
        protocol: McpProtocol.v2025_11_25,
        command: ChildProcess.make(process.execPath, ["--no-warnings", coreEntry], {
          env: {
            HOPPY_INTAKE_ENTRY: scriptedIntake,
            SCRIPTED_GMAIL_SCRIPT: "unauthorized-once",
          },
          extendEnv: true,
        }),
      }).pipe(Layer.provide(NodeServices.layer)),
    ),
    Effect.scoped,
  ),
);
