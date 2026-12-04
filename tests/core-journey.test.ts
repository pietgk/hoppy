import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { NodeServices } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Board } from "@hoppy/shared";
import { Effect, Layer, Schedule, Schema } from "effect";
import { McpClient, McpProtocol } from "effect/ai";
import { ChildProcess } from "effect/process";

const workspaceRoot = fileURLToPath(new URL("..", import.meta.url));
const coreEntry = fileURLToPath(new URL("../packages/core/dist/main.js", import.meta.url));
const fakeIntake = fileURLToPath(new URL("./fake-intake-server.ts", import.meta.url));

const coreClient = (env: Record<string, string>) =>
  McpClient.layerStdio({
    name: "journey",
    version: "0.0.0",
    protocol: McpProtocol.v2025_11_25,
    command: ChildProcess.make(process.execPath, ["--no-warnings", coreEntry], {
      cwd: workspaceRoot,
      env,
      extendEnv: true,
    }),
  }).pipe(Layer.provide(NodeServices.layer));

const Event = Schema.Struct({ type: Schema.String, actor: Schema.String });
const CardDetail = Schema.Struct({
  card: Schema.Struct({ id: Schema.String, columnId: Schema.String, title: Schema.String }),
  intakeItem: Schema.NullOr(Schema.Struct({ intakeStatus: Schema.String, summary: Schema.String })),
  events: Schema.Array(Event),
});

const call = <S extends Schema.Top>(name: string, schema: S, args: Record<string, unknown>) =>
  Effect.gen(function* () {
    const mcp = yield* McpClient.McpClient;
    const tool = (yield* mcp.listTools()).find((candidate) => candidate.name === name);
    assert.ok(tool, `Hoppy core is missing ${name}`);
    return yield* mcp.callTool({ tool, schema, arguments: args });
  });

/** list_board starts the pull in the background, so a card shows on a later read. */
const boardWithCard = Effect.gen(function* () {
  const board = yield* call("list_board", Board, {});
  if (board.cards.length === 0) return yield* Effect.fail("card not on the board yet");
  return board;
}).pipe(Effect.retry({ schedule: Schedule.spaced("50 millis"), times: 100 }));

it.live(
  "an intake becomes a New card, moves, and survives a restart of Hoppy core without a duplicate",
  () =>
    Effect.gen(function* () {
      const dbPath = join(tmpdir(), `hoppy-core-journey-${randomUUID()}.db`);
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          for (const suffix of ["", "-wal", "-shm"]) rmSync(`${dbPath}${suffix}`, { force: true });
        }),
      );
      const ackLog = join(tmpdir(), `hoppy-core-journey-acks-${randomUUID()}.log`);
      yield* Effect.addFinalizer(() => Effect.sync(() => rmSync(ackLog, { force: true })));
      const env = {
        HOPPY_CORE_DB_PATH: dbPath,
        HOPPY_INTAKE_ENTRY: fakeIntake,
        FAKE_INTAKE_ACK_LOG: ackLog,
      };
      /** Acknowledgements arrive only after core committed, so they mark a finished pull. */
      const acknowledgements = () => {
        try {
          return readFileSync(ackLog, "utf8").split("\n").filter(Boolean).length;
        } catch {
          return 0;
        }
      };
      const untilAcknowledged = (count: number) =>
        Effect.suspend(() =>
          acknowledgements() >= count ? Effect.void : Effect.fail("not acknowledged yet"),
        ).pipe(Effect.retry({ schedule: Schedule.spaced("50 millis"), times: 100 }));

      const firstRun = Effect.gen(function* () {
        const mcp = yield* McpClient.McpClient;
        const names = (yield* mcp.listTools()).map((tool) => tool.name).sort();
        assert.deepStrictEqual(names, ["get_card", "list_board", "move_card"]);

        const board = yield* boardWithCard;
        yield* untilAcknowledged(1);
        assert.equal(board.cards.length, 1);
        const card = board.cards[0];
        assert.ok(card);
        assert.equal(card.title, "Application received — Example Co");
        assert.equal(card.columnId, "col_new");

        const detail = yield* call("get_card", CardDetail, { cardId: card.id });
        assert.equal(detail.intakeItem?.intakeStatus, "new");
        assert.equal(detail.intakeItem?.summary, "Thanks for applying to Example Co");
        assert.deepStrictEqual(
          detail.events.map((event) => [event.type, event.actor]),
          [["received", "hoppy-core"]],
        );

        const moved = yield* call("move_card", CardDetail, {
          cardId: card.id,
          columnId: "col_needs_you",
          actor: "the user",
        });
        assert.equal(moved.card.columnId, "col_needs_you");
        assert.equal(moved.intakeItem?.intakeStatus, "needs-you");
        return card.id;
      }).pipe(Effect.provide(coreClient(env)), Effect.scoped);

      const cardId = yield* firstRun;

      // A new Hoppy core process, and a new intake process that delivers the message again.
      const secondRun = Effect.gen(function* () {
        yield* call("list_board", Board, {});
        yield* untilAcknowledged(2);
        const board = yield* call("list_board", Board, {});
        assert.deepStrictEqual(
          board.cards.map((card) => [card.id, card.columnId]),
          [[cardId, "col_needs_you"]],
        );
        const detail = yield* call("get_card", CardDetail, { cardId });
        assert.deepStrictEqual(
          detail.events.map((event) => event.type),
          ["received", "column_changed"],
        );
      }).pipe(Effect.provide(coreClient(env)), Effect.scoped);
      yield* secondRun;
    }),
);
