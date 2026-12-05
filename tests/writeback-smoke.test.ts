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

/**
 * Issue 6 smoke test of the whole v1 slice, with a scripted Gmail instead of a mailbox:
 * a message in Hoppy/In is fetched, deduped and pulled onto the board in New, moved to
 * Handled through MCP `move_card`, queued, and labeled Hoppy/Handled. Core and intake are
 * the real servers over stdio.
 */
const workspaceRoot = fileURLToPath(new URL("..", import.meta.url));
const coreEntry = fileURLToPath(new URL("../packages/core/dist/main.js", import.meta.url));
const scriptedIntake = fileURLToPath(new URL("./scripted-intake-server.ts", import.meta.url));

const stdioClient = (entry: string, env: Record<string, string>) =>
  McpClient.layerStdio({
    name: "smoke",
    version: "0.0.0",
    protocol: McpProtocol.v2025_11_25,
    command: ChildProcess.make(process.execPath, ["--no-warnings", entry], {
      cwd: workspaceRoot,
      env,
      extendEnv: true,
    }),
  }).pipe(Layer.provide(NodeServices.layer));

const CardDetail = Schema.Struct({
  card: Schema.Struct({ id: Schema.String, columnId: Schema.String }),
  intakeItem: Schema.NullOr(
    Schema.Struct({ intakeRef: Schema.String, intakeStatus: Schema.String }),
  ),
  events: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      type: Schema.String,
      actor: Schema.String,
      payload: Schema.String,
    }),
  ),
});
const Processed = Schema.Struct({
  writebacks: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      status: Schema.String,
      attempts: Schema.Int,
      lastError: Schema.NullOr(Schema.String),
    }),
  ),
});

const call = <S extends Schema.Top>(name: string, schema: S, args: Record<string, unknown>) =>
  Effect.gen(function* () {
    const mcp = yield* McpClient.McpClient;
    const tool = (yield* mcp.listTools()).find((candidate) => candidate.name === name);
    assert.ok(tool, `MCP server is missing ${name}`);
    return yield* mcp.callTool({ tool, schema, arguments: args });
  });

const poll = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(Effect.retry({ schedule: Schedule.spaced("50 millis"), times: 200 }));

it.live(
  "issue 6: a message in Hoppy/In ends labeled Hoppy/Handled after its card moves to Handled",
  () =>
    Effect.gen(function* () {
      const base = join(tmpdir(), `hoppy-writeback-smoke-${randomUUID()}`);
      const coreDb = `${base}-core.db`;
      const intakeDb = `${base}-intake.db`;
      const writeLog = `${base}-gmail-writes.log`;
      const readLog = `${base}-gmail-reads.log`;
      const callLog = `${base}-intake-calls.log`;
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          for (const db of [coreDb, intakeDb])
            for (const suffix of ["", "-wal", "-shm"]) rmSync(`${db}${suffix}`, { force: true });
          rmSync(writeLog, { force: true });
          rmSync(readLog, { force: true });
          rmSync(callLog, { force: true });
        }),
      );
      const env = {
        HOPPY_CORE_DB_PATH: coreDb,
        HOPPY_INTAKE_DB_PATH: intakeDb,
        HOPPY_INTAKE_ENTRY: scriptedIntake,
        SCRIPTED_GMAIL_WRITE_LOG: writeLog,
        SCRIPTED_GMAIL_READ_LOG: readLog,
        SCRIPTED_INTAKE_CALL_LOG: callLog,
      };
      /** Fetches after the first; each one has Gmail report the same message as added again. */
      const deliveries = () => {
        try {
          return readFileSync(readLog, "utf8").split("\n").filter(Boolean).length;
        } catch {
          return 0;
        }
      };
      /**
       * Waits until `count` more pulls have started after the call. Core runs one pull at a time,
       * so the last of them started only after the pull before it had ended, accept and ack included.
       */
      const afterPulls = (count: number) =>
        Effect.gen(function* () {
          const target = deliveries() + count;
          yield* poll(
            call("list_board", Board, {}).pipe(
              Effect.filterOrFail(
                () => deliveries() >= target,
                () => "pull not finished yet",
              ),
            ),
          );
        });
      const gmailWrites = () => {
        try {
          return readFileSync(writeLog, "utf8")
            .split("\n")
            .filter(Boolean)
            .map(
              (line) =>
                JSON.parse(line) as {
                  path: string;
                  body: unknown;
                  authorization: string | undefined;
                  outcome: string;
                },
            );
        } catch {
          return [];
        }
      };

      const writebackId = yield* Effect.gen(function* () {
        const board = yield* poll(
          call("list_board", Board, {}).pipe(
            Effect.filterOrFail(
              (candidate) => candidate.cards.length > 0,
              () => "card not on the board yet",
            ),
          ),
        );
        const card = board.cards[0];
        assert.ok(card);
        assert.equal(card.columnId, "col_new");
        assert.deepStrictEqual(gmailWrites(), []);

        // The scripted Gmail reports the same message as added on every later fetch. Wait for
        // two replays to be fetched, and for the pull after them to end, before looking.
        yield* afterPulls(3);
        assert.ok(deliveries() >= 3, "the message was reported again by later fetches");
        const replayed = yield* call("list_board", Board, {});
        assert.deepStrictEqual(
          replayed.cards.map((candidate) => candidate.id),
          [card.id],
        );
        assert.deepStrictEqual(gmailWrites(), []);

        const reopened = yield* call("move_card", CardDetail, {
          cardId: card.id,
          columnId: "col_needs_you",
          actor: "the user",
        });
        assert.equal(reopened.intakeItem?.intakeStatus, "needs-you");
        // The move is committed when move_card answers, so this trail is not racing a worker:
        // Needs-you owes nothing. The write-back worker is not awaited; the checks after the
        // Handled move show that nothing was owed or sent for this move.
        const waiting = yield* call("get_card", CardDetail, { cardId: card.id });
        assert.deepStrictEqual(
          waiting.events.map((event) => event.type),
          ["fetched", "deduped", "received", "column_changed"],
        );

        yield* call("move_card", CardDetail, {
          cardId: card.id,
          columnId: "col_handled",
          actor: "the user",
        });

        const detail = yield* poll(
          call("get_card", CardDetail, { cardId: card.id }).pipe(
            Effect.filterOrFail(
              (candidate) => candidate.events.some((event) => event.type === "writeback_labeled"),
              () => "not labeled yet",
            ),
          ),
        );
        assert.deepStrictEqual(
          detail.events.map((event) => [event.type, event.actor]),
          [
            ["fetched", "hoppy-intake"],
            ["deduped", "hoppy-intake"],
            ["received", "hoppy-core"],
            ["column_changed", "the user"],
            ["column_changed", "the user"],
            ["writeback_due", "hoppy-core"],
            ["writeback_requested", "hoppy-core"],
            ["writeback_labeled", "hoppy-intake"],
          ],
        );
        // Exactly one move owes a label: the move to Handled, not the one to Needs-you.
        const moves = detail.events.filter((event) => event.type === "column_changed");
        const owed = detail.events.filter((event) => event.type === "writeback_due");
        assert.equal(owed.length, 1);
        assert.deepStrictEqual(JSON.parse(owed[0]?.payload ?? "{}"), { moveEventId: moves[1]?.id });
        // Hoppy intake received one request, and Gmail one label create and one modify.
        const intakeCalls = readFileSync(callLog, "utf8").split("\n").filter(Boolean);
        assert.deepStrictEqual(intakeCalls, ["request_writeback"]);
        assert.equal(detail.intakeItem?.intakeStatus, "handled");
        const finalBoard = yield* call("list_board", Board, {});
        assert.deepStrictEqual(
          finalBoard.cards.map((candidate) => candidate.id),
          [card.id],
        );
        const requested = detail.events.find((event) => event.type === "writeback_requested");
        return (JSON.parse(requested?.payload ?? "{}") as { writebackId: string }).writebackId;
      }).pipe(Effect.provide(stdioClient(coreEntry, env)), Effect.scoped);

      const writes = gmailWrites();
      assert.deepStrictEqual(
        writes.map((write) => write.outcome),
        ["applied", "applied"],
      );
      assert.deepStrictEqual(
        writes.map((write) => write.authorization),
        ["Bearer example-access-token", "Bearer example-access-token"],
      );
      assert.deepStrictEqual(
        writes.map((write) => [write.path.split("/").slice(-2).join("/"), write.body]),
        [
          [
            "me/labels",
            {
              name: "Hoppy/Handled",
              labelListVisibility: "labelShow",
              messageListVisibility: "show",
            },
          ],
          ["examplemessage1/modify", { addLabelIds: ["Label_H"] }],
        ],
      );

      const queue = yield* call("process_writebacks", Processed, { ids: [writebackId] }).pipe(
        Effect.provide(stdioClient(scriptedIntake, env)),
        Effect.scoped,
      );
      assert.deepStrictEqual(queue.writebacks, [
        { id: writebackId, status: "done", attempts: 1, lastError: null },
      ]);
      assert.equal(gmailWrites().length, 2);
    }),
);
