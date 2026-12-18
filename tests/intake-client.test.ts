import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { NodeServices } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { ConfigProvider, Effect, Layer } from "effect";
import { McpClientError } from "effect/ai";
import {
  IntakeClient,
  IntakeClientError,
  IntakeClientLive,
  transportFailed,
} from "../packages/core/src/intake-client.ts";

const fakeIntake = fileURLToPath(new URL("./fake-intake-server.ts", import.meta.url));
const rpcErrorIntake = fileURLToPath(new URL("./rpc-error-intake-server.ts", import.meta.url));

/**
 * Issue 6 review: pull and write-back share one `IntakeClient`. The layer stays open across
 * every call and assertion, so the child it starts is still the one the calls use.
 */
const withClient = <A, E>(
  use: (client: IntakeClient["Service"], spawns: () => number) => Effect.Effect<A, E>,
  entry: string = fakeIntake,
) =>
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
      ConfigProvider.fromEnvRecord({ HOPPY_INTAKE_ENTRY: entry }),
    );
    const layer = IntakeClientLive.pipe(Layer.provide(NodeServices.layer), Layer.provide(config));
    const spawns = () => {
      try {
        return readFileSync(spawnLog, "utf8").split("\n").filter(Boolean).length;
      } catch {
        return 0;
      }
    };
    return yield* Effect.gen(function* () {
      return yield* use(yield* IntakeClient, spawns);
    }).pipe(Effect.provide(layer));
  }).pipe(Effect.scoped);

it.live("calls that arrive together start one Hoppy intake process", () =>
  withClient((client, spawns) =>
    Effect.gen(function* () {
      const listed = yield* Effect.all(
        [client.listNew([]), client.listNew([]), client.listNew([])],
        {
          concurrency: "unbounded",
        },
      );
      assert.deepStrictEqual(
        listed.map((intakes) => intakes.length),
        [1, 1, 1],
      );
      assert.equal(spawns(), 1);
    }),
  ),
);

it.live("a tool's own rejection leaves the connection to the other worker's call open", () =>
  withClient((client, spawns) =>
    Effect.gen(function* () {
      const [rejected, listed] = yield* Effect.all(
        [Effect.result(client.requestMarkHandled("gmail_examplemessage1")), client.listNew([])],
        { concurrency: "unbounded" },
      );
      assert.equal(rejected._tag, "Failure");
      assert.equal(listed.length, 1);
      assert.equal((yield* client.listNew([])).length, 1);
      assert.equal(spawns(), 1);
    }),
  ),
);

it.live("a missing tool leaves the connection to the other worker's call open", () =>
  withClient((client, spawns) =>
    Effect.gen(function* () {
      // The stand-in registers no process_writebacks tool.
      const [missing, listed] = yield* Effect.all(
        [Effect.result(client.processWritebacks(["wb_example"])), client.listNew([])],
        { concurrency: "unbounded" },
      );
      assert.equal(missing._tag, "Failure");
      assert.equal(listed.length, 1);
      assert.equal((yield* client.listNew([])).length, 1);
      assert.equal(spawns(), 1);
    }),
  ),
);

it.live(
  "a JSON-RPC error answering one call leaves the connection to the other worker's call open",
  () =>
    withClient(
      (client, spawns) =>
        Effect.gen(function* () {
          const [failed, listed] = yield* Effect.all(
            [Effect.result(client.requestMarkHandled("gmail_examplemessage1")), client.listNew([])],
            { concurrency: "unbounded" },
          );
          assert.equal(failed._tag, "Failure");
          assert.equal(listed.length, 1);
          assert.equal((yield* client.listNew([])).length, 1);
          assert.equal(spawns(), 1);
        }),
      rpcErrorIntake,
    ),
);

it.live(
  "a reply over the frame limit closes the connection and the next call starts a new one",
  () =>
    withClient((client, spawns) =>
      Effect.gen(function* () {
        assert.equal(
          (yield* Effect.result(client.requestMarkHandled("oversized")))._tag,
          "Failure",
        );
        assert.equal((yield* client.listNew([])).length, 1);
        assert.equal(spawns(), 2);
      }),
    ),
);

/**
 * Issue 6 review: the client closes its connection only for failures after which the stream or
 * a call still running on it cannot be trusted. The cases are the reasons the client can raise.
 */
const reason = (made: McpClientError.McpClientError["reason"]) =>
  new McpClientError.McpClientError({ reason: made });

it("only a broken transport closes the connection", () => {
  const closes = [
    reason(new McpClientError.TransportError({ description: "stdout closed" })),
    reason(new McpClientError.ClosedError({ description: "closed" })),
    reason(new McpClientError.TimeoutError({ operation: "tools/call" })),
    reason(new McpClientError.LimitError({ description: "MCP message exceeds maxMessageBytes" })),
    // No code: not a reply to a request, so the stream's framing failed.
    reason(new McpClientError.ProtocolError({ description: "Invalid MCP JSON" })),
  ];
  const stays = [
    // A JSON-RPC error carries a code and answers one request.
    reason(new McpClientError.ProtocolError({ code: -32602, description: "Invalid params" })),
    reason(new McpClientError.ToolError({ result: { content: [], isError: true } })),
    new IntakeClientError({ message: "Hoppy intake is missing process_writebacks" }),
  ];
  assert.deepStrictEqual(closes.map(transportFailed), [true, true, true, true, true]);
  assert.deepStrictEqual(stays.map(transportFailed), [false, false, false]);
});
