import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { NodeServices } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { McpClient, McpProtocol } from "effect/ai";
import { ChildProcess } from "effect/process";

// Infinitary starts Hoppy core from one pasted line, with the home folder as working folder.
// A hand-typed path in that line stopped core with MODULE_NOT_FOUND, and a startup failure
// written to stdout left Infinitary nothing to show.

const lineScript = fileURLToPath(new URL("../scripts/infinitary-line.ts", import.meta.url));
const coreEntry = fileURLToPath(new URL("../packages/core/dist/main.js", import.meta.url));
const intakeEntry = fileURLToPath(new URL("../packages/intake/dist/main.js", import.meta.url));

/** These tests never reach Gmail, so its keys stay out of the children. */
const env: Record<string, string> = {};
for (const [key, value] of Object.entries(process.env)) {
  if (value !== undefined && !key.startsWith("GMAIL_")) env[key] = value;
}

const scratchFolder = (prefix: string) =>
  Effect.acquireRelease(
    Effect.sync(() => mkdtempSync(join(tmpdir(), prefix))),
    (folder) => Effect.sync(() => rmSync(folder, { recursive: true, force: true })),
  );

it.live("the printed line starts Hoppy core from a folder outside the checkout", () =>
  Effect.gen(function* () {
    // A space in the path, as in a macOS "Application Support" folder, needs quoting in the line.
    const databases = yield* scratchFolder("hoppy line databases ");
    const elsewhere = yield* scratchFolder("hoppy-line-cwd-");
    const printed = spawnSync(process.execPath, [lineScript, databases], { encoding: "utf8", env });
    assert.equal(printed.status, 0, printed.stderr);
    const line = printed.stdout.trim();
    // Hoppy's own settings are visible arguments after the program, not hidden NAME=value words.
    assert.doesNotMatch(line, /HOPPY_/);
    assert.match(line, / --data /);

    // A POSIX shell splits the words as Infinitary does, and env runs the NAME=value words and
    // program the way Infinitary starts them; exec leaves no shell between the client and core.
    const tools = yield* Effect.gen(function* () {
      const mcp = yield* McpClient.McpClient;
      return yield* mcp.listTools();
    }).pipe(
      Effect.provide(
        McpClient.layerStdio({
          name: "infinitary-line",
          version: "0.0.0",
          protocol: McpProtocol.v2025_11_25,
          command: ChildProcess.make("/bin/sh", ["-c", `exec env ${line}`], {
            cwd: elsewhere,
            env,
          }),
        }).pipe(Layer.provide(NodeServices.layer)),
      ),
    );

    assert.deepStrictEqual(tools.map((tool) => tool.name).sort(), [
      "get_card",
      "get_settings",
      "list_board",
      "list_subscriptions",
      "move_card",
      "subscribe",
      "unsubscribe",
    ]);
    assert.ok(existsSync(join(databases, "core.db")), "core.db is in the printed folder");
  }),
);

it("prints no line for a checkout that was never built", () => {
  const checkout = mkdtempSync(join(tmpdir(), "hoppy-unbuilt-"));
  try {
    mkdirSync(join(checkout, "scripts"));
    const script = join(checkout, "scripts", "infinitary-line.ts");
    copyFileSync(lineScript, script);
    const printed = spawnSync(process.execPath, ["--no-warnings", script], {
      encoding: "utf8",
      env,
      cwd: checkout,
    });
    assert.equal(printed.status, 1);
    assert.equal(printed.stdout, "");
    assert.match(printed.stderr, /Run pnpm exec tsc -b in .* first/);
    assert.equal(existsSync(join(checkout, "local")), false);
  } finally {
    rmSync(checkout, { recursive: true, force: true });
  }
});

for (const [server, entry, variable, file] of [
  ["Hoppy core", coreEntry, "HOPPY_CORE_DB_PATH", "core.db"],
  ["Hoppy intake", intakeEntry, "HOPPY_INTAKE_DB_PATH", "intake.db"],
] as const) {
  it(`${server} says on stderr why it stopped and leaves stdout to the protocol`, () => {
    const parent = mkdtempSync(join(tmpdir(), "hoppy-startup-"));
    try {
      // SQLite creates no folders, so a database in a missing folder fails at startup.
      const run = spawnSync(process.execPath, ["--no-warnings", entry], {
        encoding: "utf8",
        env: { ...env, [variable]: join(parent, "missing", file) },
        input: "",
        timeout: 30_000,
      });
      assert.equal(run.status, 1);
      assert.equal(run.stdout, "");
      assert.equal(
        run.stderr.trimEnd().split("\n").at(-1),
        `${server} stopped: Failed to open database: unable to open database file`,
      );
    } finally {
      rmSync(parent, { recursive: true, force: true });
    }
  });
}
