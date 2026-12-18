import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { it } from "@effect/vitest";
import { Board } from "@hoppy/shared";
import { Effect, Schedule, Schema } from "effect";
import { McpClient } from "effect/ai";
import { call, coreClient, stdioClient } from "./mcp-client.ts";

const fakeIntake = fileURLToPath(new URL("./fake-intake-server.ts", import.meta.url));

const Event = Schema.Struct({ type: Schema.String, actor: Schema.String });
const CardDetail = Schema.Struct({
  card: Schema.Struct({ id: Schema.String, columnId: Schema.String, title: Schema.String }),
  intakeItem: Schema.NullOr(
    Schema.Struct({
      intakeRef: Schema.String,
      intakeStatus: Schema.String,
      summary: Schema.String,
    }),
  ),
  origin: Schema.NullOr(Schema.Struct({ sourceType: Schema.String, externalId: Schema.String })),
  events: Schema.Array(Event),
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
        const listed = yield* mcp.listTools();
        assert.deepStrictEqual(listed.map((tool) => tool.name).sort(), [
          "get_card",
          "get_settings",
          "list_board",
          "list_subscriptions",
          "move_card",
          "subscribe",
          "unsubscribe",
        ]);
        // Infinitary runs read-only tools without asking and asks before the rest (ADR 0009), so a
        // subscription change is asked for.
        assert.deepStrictEqual(
          listed.map((tool) => [tool.name, tool.annotations?.readOnlyHint]).sort(),
          [
            ["get_card", true],
            ["get_settings", true],
            ["list_board", true],
            ["list_subscriptions", true],
            ["move_card", false],
            ["subscribe", false],
            ["unsubscribe", false],
          ],
        );

        const board = yield* boardWithCard;
        yield* untilAcknowledged(1);
        assert.equal(board.cards.length, 1);
        const card = board.cards[0];
        assert.ok(card);
        assert.equal(card.title, "Application received — Example Co");
        assert.equal(card.columnId, "col_new");
        assert.equal(card.kind, "gmail");

        const detail = yield* call("get_card", CardDetail, { cardId: card.id });
        assert.equal(detail.intakeItem?.intakeStatus, "new");
        // get_card says which message the card came from, so a reader can open the whole mail.
        assert.deepStrictEqual(detail.origin, {
          sourceType: "gmail",
          externalId: "examplemessage1",
        });
        assert.equal(detail.intakeItem?.summary, "Thanks for applying to Example Co");
        assert.deepStrictEqual(
          detail.events.map((event) => [event.type, event.actor]),
          [
            ["fetched", "hoppy-intake"],
            ["deduped", "hoppy-intake"],
            ["received", "hoppy-core"],
          ],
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
          ["fetched", "deduped", "received", "column_changed"],
        );
      }).pipe(Effect.provide(coreClient(env)), Effect.scoped);
      yield* secondRun;
    }),
);

it.live("issues 3 and 4: a scripted Gmail message reaches core through both real MCP servers", () =>
  Effect.gen(function* () {
    const base = join(tmpdir(), `hoppy-real-journey-${randomUUID()}`);
    const coreDb = `${base}-core.db`;
    const intakeDb = `${base}-intake.db`;
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        for (const db of [coreDb, intakeDb])
          for (const suffix of ["", "-wal", "-shm"]) rmSync(`${db}${suffix}`, { force: true });
      }),
    );
    const env = {
      HOPPY_CORE_DB_PATH: coreDb,
      HOPPY_INTAKE_DB_PATH: intakeDb,
      HOPPY_INTAKE_ENTRY: fileURLToPath(new URL("./scripted-intake-server.ts", import.meta.url)),
    };
    const cardId = yield* Effect.gen(function* () {
      const board = yield* boardWithCard;
      assert.equal(board.cards.length, 1);
      const card = board.cards[0];
      assert.ok(card);
      assert.equal(card.title, "Application received — Example Co");
      assert.equal(card.columnId, "col_new");
      const detail = yield* call("get_card", CardDetail, { cardId: card.id });
      assert.equal(detail.intakeItem?.summary, "Thanks for applying to Example Co");
      assert.ok(detail.intakeItem);
      const intakeRef = detail.intakeItem.intakeRef;
      const delivered = call(
        "get_intake",
        Schema.Struct({ deliveredAt: Schema.NullOr(Schema.String) }),
        { id: intakeRef },
      ).pipe(
        Effect.flatMap((intake) =>
          intake.deliveredAt === null
            ? Effect.fail("intake not acknowledged yet")
            : Effect.succeed(intake.deliveredAt),
        ),
        Effect.retry({ schedule: Schedule.spaced("50 millis"), times: 100 }),
        Effect.provide(stdioClient(env.HOPPY_INTAKE_ENTRY, env)),
        Effect.scoped,
      );
      const deliveredAt = yield* delivered;
      assert.deepStrictEqual(
        detail.events.map((event) => [event.type, event.actor]),
        [
          ["fetched", "hoppy-intake"],
          ["deduped", "hoppy-intake"],
          ["received", "hoppy-core"],
        ],
      );
      const moved = yield* call("move_card", CardDetail, {
        cardId: card.id,
        columnId: "col_needs_you",
        actor: "the user",
      });
      assert.equal(moved.card.columnId, "col_needs_you");
      if (process.env.HOPPY_JOURNEY_EVIDENCE === "1") {
        console.log(
          JSON.stringify({
            board: { title: card.title, columnId: card.columnId },
            detail,
            moved: moved.card,
            deliveredAt,
          }),
        );
      }
      return card.id;
    }).pipe(Effect.provide(coreClient(env)), Effect.scoped);
    yield* Effect.gen(function* () {
      const board = yield* call("list_board", Board, {});
      assert.deepStrictEqual(
        board.cards.map((card) => [card.id, card.columnId]),
        [[cardId, "col_needs_you"]],
      );
      const detail = yield* call("get_card", CardDetail, { cardId });
      assert.deepStrictEqual(
        detail.events.map((event) => event.type),
        ["fetched", "deduped", "received", "column_changed"],
      );
      if (process.env.HOPPY_JOURNEY_EVIDENCE === "1")
        console.log(
          JSON.stringify({ restartedBoard: board.cards, restartedEvents: detail.events }),
        );
    }).pipe(Effect.provide(coreClient(env)), Effect.scoped);
  }),
);
