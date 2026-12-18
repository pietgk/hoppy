import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { NodeServices } from "@effect/platform-node";
import { Effect, Layer, type Schema } from "effect";
import { McpClient, McpProtocol } from "effect/ai";
import { ChildProcess } from "effect/process";

const workspaceRoot = fileURLToPath(new URL("..", import.meta.url));
const coreEntry = fileURLToPath(new URL("../packages/core/dist/main.js", import.meta.url));

/** An MCP client over the stdio of a child process running `entry`, with `env` added. */
export const stdioClient = (
  entry: string,
  env: Record<string, string>,
  args: ReadonlyArray<string> = [],
) =>
  McpClient.layerStdio({
    name: "journey",
    version: "0.0.0",
    protocol: McpProtocol.v2025_11_25,
    command: ChildProcess.make(process.execPath, ["--no-warnings", entry, ...args], {
      cwd: workspaceRoot,
      env,
      extendEnv: true,
    }),
  }).pipe(Layer.provide(NodeServices.layer));

/** An MCP client of the built Hoppy core. */
export const coreClient = (env: Record<string, string>, args: ReadonlyArray<string> = []) =>
  stdioClient(coreEntry, env, args);

export const call = <S extends Schema.Top>(
  name: string,
  schema: S,
  args: Record<string, unknown>,
) =>
  Effect.gen(function* () {
    const mcp = yield* McpClient.McpClient;
    const tool = (yield* mcp.listTools()).find((candidate) => candidate.name === name);
    assert.ok(tool, `MCP server is missing ${name}`);
    return yield* mcp.callTool({ tool, schema, arguments: args });
  });
