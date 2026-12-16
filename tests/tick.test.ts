import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { NodeServices } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { ConfigProvider, Effect, Layer } from "effect";
import { McpClient, McpProtocol } from "effect/ai";
import { ChildProcess } from "effect/process";
import { BoardStore } from "../packages/core/src/board-store.ts";
import { CoreTest } from "../packages/core/src/runtime.ts";

const cli = fileURLToPath(new URL("../bin/hoppy", import.meta.url));
const core = fileURLToPath(new URL("../packages/core/dist/main.js", import.meta.url));
const intake = fileURLToPath(new URL("./scripted-intake-server.ts", import.meta.url));

// App-only credentials: launchd can trigger work but cannot start a second, uncredentialed core.
it.live("ticks fetch, retry dispatch, and label a handled card across process exits", () =>
  Effect.gen(function* () {
    const dir = mkdtempSync(join(tmpdir(), "tick & "));
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => rmSync(dir, { recursive: true, force: true })),
    );
    const bot = join(dir, "duty bot");
    const writes = join(dir, "writes");
    const tick = () =>
      spawnSync(process.execPath, [cli, "tick", "--dir", dir], {
        encoding: "utf8",
        cwd: dir,
        timeout: 30000,
        env: {},
      });
    const withIntegration = (run: () => void) =>
      Effect.gen(function* () {
        const client = yield* McpClient.McpClient;
        const resources = yield* client.listResources();
        assert.ok(resources.some((resource) => resource.uri === "hoppy://tick/mode"));
        run();
      }).pipe(
        Effect.provide(
          McpClient.layerStdio({
            name: "tick-test",
            version: "0.0.0",
            protocol: McpProtocol.v2025_11_25,
            command: ChildProcess.make(process.execPath, ["--no-warnings", core], {
              env: {
                HOPPY_INTAKE_ENTRY: intake,
                HOPPY_CORE_DB_PATH: join(dir, "core.db"),
                HOPPY_INTAKE_DB_PATH: join(dir, "intake.db"),
                HOPPY_TICK_DIR: dir,
                HOPPY_DUTY_BOT: bot,
                SCRIPTED_GMAIL_WRITE_LOG: writes,
                GMAIL_REFRESH_TOKEN: "example-refresh-token",
              },
            }),
          }).pipe(Layer.provide(NodeServices.layer)),
        ),
        Effect.scoped,
      );
    const success = () => {
      const result = tick();
      assert.equal(result.status, 0, result.stderr + result.stdout);
    };
    const board = <A, E>(use: Effect.Effect<A, E, BoardStore>) =>
      use.pipe(
        Effect.provide(CoreTest),
        Effect.provide(
          ConfigProvider.layer(
            ConfigProvider.fromEnvRecord({ HOPPY_CORE_DB_PATH: join(dir, "core.db") }),
          ),
        ),
      );
    // The executable is missing on the first attempt. Its failure must not undo the pull.
    yield* withIntegration(() => {
      const result = tick();
      assert.equal(result.status, 1);
      assert.match(result.stderr, /Hoppy tick failed/);
    });
    const cards = yield* board(
      Effect.gen(function* () {
        return (yield* (yield* BoardStore).listBoard()).cards;
      }),
    );
    assert.equal(cards.length, 1);
    const card = cards[0];
    assert.ok(card);
    writeFileSync(
      bot,
      `#!/bin/sh
[ "$#" = 1 ] && [ -z "$GMAIL_REFRESH_TOKEN" ] || exit 1
echo "$1" >> "$0.log"
`,
      { mode: 0o700 },
    );
    yield* withIntegration(() => {
      success();
      success();
    });
    assert.equal(readFileSync(`${bot}.log`, "utf8"), `${card.id}\n`);
    yield* board(
      Effect.gen(function* () {
        const store = yield* BoardStore;
        yield* store.moveCard({ cardId: card.id, columnId: "col_handled", actor: "the user" });
      }),
    );
    assert.match(tick().stderr, /No reply/);
    yield* withIntegration(success);
    const detail = yield* board(
      Effect.gen(function* () {
        return yield* (yield* BoardStore).getCard(card.id);
      }),
    );
    assert.deepEqual(
      detail.events.map((event) => event.type),
      [
        "fetched",
        "deduped",
        "received",
        "dispatched",
        "column_changed",
        "writeback_due",
        "writeback_requested",
        "writeback_labeled",
      ],
    );
    assert.match(readFileSync(writes, "utf8"), /examplemessage1\/modify/);
  }),
);
