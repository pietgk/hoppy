import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { it } from "@effect/vitest";
import { SettingsAnswer } from "@hoppy/shared";
import { Effect, Schema } from "effect";
import { McpClient } from "effect/ai";
import { call, coreClient } from "./mcp-client.ts";

// Intent (HOPP-39 part 1): Hoppy core takes its settings as arguments after the program, reports
// them with get_settings, never returns a Gmail key's value, and passes the intake ones on.

const fakeIntake = fileURLToPath(new URL("./fake-intake-server.ts", import.meta.url));

const scratch = Effect.acquireRelease(
  Effect.sync(() => {
    const dir = join(tmpdir(), `hoppy-settings-${randomUUID()}`);
    mkdirSync(dir);
    return dir;
  }),
  (dir) => Effect.sync(() => rmSync(dir, { recursive: true, force: true })),
);

it.live("get_settings reports arguments over line words, and no key value", () =>
  Effect.gen(function* () {
    const dir = yield* scratch;
    const argvLog = join(dir, "argv.log");
    // The socket path must stay under 103 bytes, so the tick directory is a short folder of its own.
    const tick = mkdtempSync(join(tmpdir(), "ht-"));
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => rmSync(tick, { recursive: true, force: true })),
    );
    const env = {
      HOPPY_INTAKE_ENTRY: fakeIntake,
      FAKE_INTAKE_ARGV_LOG: argvLog,
      // A line word the argument below must beat.
      HOPPY_TICK_DIR: join(dir, "old-tick"),
      GMAIL_LABEL_HANDLED: "Old/Done",
      GMAIL_CLIENT_ID: "sentinel-client-id",
      GMAIL_CLIENT_SECRET: "sentinel-client-secret",
      GMAIL_REFRESH_TOKEN: "sentinel-refresh-token",
    };
    const args = ["--data", dir, "--label-in", "Jobs/In", "--tick-dir", tick];
    const raw = yield* Effect.gen(function* () {
      const mcp = yield* McpClient.McpClient;
      const tool = (yield* mcp.listTools()).find((candidate) => candidate.name === "get_settings");
      assert.ok(tool);
      assert.equal(tool.annotations?.readOnlyHint, true);
      const answer = yield* mcp.callTool({
        tool,
        schema: Schema.Unknown,
        arguments: {},
      });
      // list_board starts a pull, which starts the intake child.
      yield* call("list_board", Schema.Unknown, {});
      return JSON.stringify(answer);
    }).pipe(Effect.provide(coreClient(env, args)), Effect.scoped);

    assert.doesNotMatch(raw, /sentinel/);
    const answer = Schema.decodeUnknownSync(SettingsAnswer)(JSON.parse(raw));
    const byName = Object.fromEntries(answer.settings.map((s) => [s.name, [s.value, s.source]]));
    assert.deepStrictEqual(byName, {
      "core database": [join(dir, "core.db"), "argument"],
      "intake database": [join(dir, "intake.db"), "argument"],
      "tick directory": [tick, "argument"],
      "duty bot": ["", "default"],
      "label in": ["Jobs/In", "argument"],
      "label handled": ["Old/Done", "line word"],
    });
    assert.deepStrictEqual(
      answer.gmailKeys.map((key) => key.name),
      ["GMAIL_CLIENT_ID", "GMAIL_CLIENT_SECRET", "GMAIL_REFRESH_TOKEN"],
    );
    assert.ok(existsSync(join(dir, "core.db")), "core opened core.db inside --data");
    // Core hands the intake child the arguments intake takes, and no others.
    assert.deepStrictEqual(JSON.parse(readFileSync(argvLog, "utf8").trim()), [
      "--data",
      dir,
      "--label-in",
      "Jobs/In",
    ]);
  }),
);
