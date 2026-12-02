import assert from "node:assert/strict";
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { NodeServices } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { statusForColumn } from "@hoppy/shared";
import { CoreBoardClient, CoreBoardClientLive } from "@hoppy/ui/board-client";
import { Effect, Layer, Schema } from "effect";
import { McpClient, McpProtocol } from "effect/ai";
import { ChildProcess } from "effect/process";

const workspaceRoot = fileURLToPath(new URL("..", import.meta.url));
const coreEntry = fileURLToPath(new URL("../packages/core/dist/main.js", import.meta.url));
const intakeEntry = fileURLToPath(new URL("../packages/intake/dist/main.js", import.meta.url));

const withoutGmailCredentials = (): Record<string, string> => {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined) continue;
    if (
      key === "GMAIL_CLIENT_ID" ||
      key === "GMAIL_CLIENT_SECRET" ||
      key === "GMAIL_REFRESH_TOKEN"
    ) {
      continue;
    }
    env[key] = value;
  }
  return env;
};

const stdioClient = (entry: string, env?: Record<string, string>) =>
  McpClient.layerStdio({
    name: "hoppy-ui",
    version: "0.0.0",
    protocol: McpProtocol.v2025_11_25,
    command: ChildProcess.make(
      process.execPath,
      ["--no-warnings", entry],
      env === undefined ? { cwd: workspaceRoot } : { cwd: workspaceRoot, env },
    ),
  }).pipe(Layer.provide(NodeServices.layer));

const IntakeList = Schema.Struct({
  intakes: Schema.Array(
    Schema.Struct({
      dedupeKey: Schema.String,
      sourceType: Schema.String,
      externalId: Schema.String,
    }),
  ),
});

const walkForDb = (dir: string): Array<string> => {
  const found: Array<string> = [];
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry === "dist" || entry === ".git") continue;
    const path = join(dir, entry);
    if (entry.endsWith(".db") || entry.endsWith(".sqlite") || entry.endsWith(".sqlite3")) {
      found.push(path);
    }
    if (statSync(path).isDirectory()) {
      found.push(...walkForDb(path));
    }
  }
  return found;
};

it.effect("boots both MCP servers and the UI data layer reads the board from Hoppy core", () =>
  Effect.gen(function* () {
    const board = yield* Effect.gen(function* () {
      const client = yield* CoreBoardClient;
      return yield* client.loadBoard();
    }).pipe(Effect.provide(CoreBoardClientLive), Effect.provide(stdioClient(coreEntry)));

    assert.deepEqual(
      board.columns.map((column) => [column.name, column.mapsToStatus, column.sortOrder]),
      [
        ["New", "new", 0],
        ["Needs-you", "needs-you", 1],
        ["Handled", "handled", 2],
      ],
    );
    assert.equal(board.cards.length, 0);
    for (const column of board.columns) {
      assert.equal(statusForColumn(column.name), column.mapsToStatus);
    }

    const listed = yield* Effect.result(
      Effect.gen(function* () {
        const mcp = yield* McpClient.McpClient;
        const tools = yield* mcp.listTools();
        const listNew = tools.find((tool) => tool.name === "list_new_intakes");
        assert.ok(listNew, "Hoppy intake is missing list_new_intakes");
        return yield* mcp.callTool({
          tool: listNew,
          schema: IntakeList,
          arguments: {},
        });
      }).pipe(Effect.provide(stdioClient(intakeEntry, withoutGmailCredentials()))),
    );

    assert.equal(listed._tag, "Failure");
    if (listed._tag === "Failure") {
      assert.equal(String(listed.failure).includes("Gmail credentials are missing"), true);
    }
    assert.deepEqual(walkForDb(workspaceRoot), []);
  }),
);
