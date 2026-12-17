import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { it } from "@effect/vitest";
import { BoardRead } from "@hoppy/shared";
import { Effect, Schedule, Schema } from "effect";
import { call, coreClient } from "./mcp-client.ts";

// Intent (ADR 0014): a placeholder alert from a listed sender reaches the board over the real
// MCP servers as a New card of kind job-alert, get_card answers its origin, and a restart that
// fetches the same mail again adds no second card.

const CardDetail = Schema.Struct({
  card: Schema.Struct({ id: Schema.String, columnId: Schema.String, kind: Schema.String }),
  origin: Schema.NullOr(Schema.Struct({ sourceType: Schema.String, externalId: Schema.String })),
  events: Schema.Array(Schema.Struct({ type: Schema.String, payload: Schema.String })),
});

const scriptedIntake = fileURLToPath(new URL("./scripted-intake-server.ts", import.meta.url));

/** list_board starts the pull in the background, so cards show on a later read. */
const boardWith = (cards: number) =>
  Effect.gen(function* () {
    const board = yield* call("list_board", BoardRead, {});
    if (board.cards.length < cards || board.intake.lastGoodFetchAt === null) {
      return yield* Effect.fail("cards not on the board yet");
    }
    return board;
  }).pipe(Effect.retry({ schedule: Schedule.spaced("50 millis"), times: 200 }));

const describeCards = (board: typeof BoardRead.Type) =>
  Effect.forEach(board.cards, (card) =>
    call("get_card", CardDetail, { cardId: card.id }).pipe(
      Effect.map((detail) => ({ card, detail })),
    ),
  );

const withJourney = (
  sender: string,
  use: (env: Record<string, string>) => Effect.Effect<void, unknown, never>,
) =>
  Effect.gen(function* () {
    const base = join(tmpdir(), `hoppy-alerts-journey-${randomUUID()}`);
    const dbs = [`${base}-core.db`, `${base}-intake.db`];
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        for (const db of dbs)
          for (const suffix of ["", "-wal", "-shm"]) rmSync(`${db}${suffix}`, { force: true });
      }),
    );
    yield* use({
      HOPPY_CORE_DB_PATH: dbs[0] ?? "",
      HOPPY_INTAKE_DB_PATH: dbs[1] ?? "",
      HOPPY_INTAKE_ENTRY: scriptedIntake,
      SCRIPTED_GMAIL_SCRIPT: "alerts",
      ...(sender === "" ? {} : { HOPPY_JOB_ALERT_FROM: sender }),
    });
  }).pipe(Effect.scoped);

/** What the scripted mailbox holds for a listed sender alerts@example.com, as cards. */
const withAlerts = [
  ["3 new roles at Example Co", "job-alert", "alertmessage1"],
  ["Application received — Example Co", "gmail", "examplemessage1"],
  ["Labelled mail with a spoofed name", "gmail", "alertmessage4"],
  ["Roles you saved at Example Co", "job-alert", "alertmessage3"],
];

it.live("an alert from a listed sender is a New job-alert card with its Gmail origin", () =>
  withJourney("alerts@example.com", (env) =>
    Effect.gen(function* () {
      const board = yield* boardWith(4);
      const cards = yield* describeCards(board);
      assert.deepStrictEqual(
        cards.map(({ card, detail }) => [card.title, card.kind, detail.origin?.externalId]).sort(),
        withAlerts.map((row) => [...row]).sort(),
      );
      for (const { card, detail } of cards) {
        assert.equal(card.columnId, "col_new");
        assert.equal(detail.origin?.sourceType, "gmail");
        // The log names the source that fetched it, never the kind.
        const fetched = detail.events.find((event) => event.type === "fetched");
        assert.equal(JSON.parse(fetched?.payload ?? "{}").sourceType, "gmail");
      }
    }).pipe(Effect.provide(coreClient(env)), Effect.scoped),
  ),
);

it.live("fetching the same mail again after a restart adds no second card", () =>
  withJourney("alerts@example.com", (env) =>
    Effect.gen(function* () {
      const first = yield* Effect.gen(function* () {
        return yield* boardWith(4);
      }).pipe(Effect.provide(coreClient(env)), Effect.scoped);
      // A new core and a new intake process over the same databases: the search finds the
      // same four messages again, and lastGoodFetchAt is set only once that fetch is done.
      const second = yield* boardWith(4).pipe(Effect.provide(coreClient(env)), Effect.scoped);
      assert.deepStrictEqual(
        second.cards.map((card) => card.id).sort(),
        first.cards.map((card) => card.id).sort(),
      );
      assert.equal(second.cards.length, 4);
    }),
  ),
);

it.live("with no sender setting the unlabelled alerts never reach the board", () =>
  withJourney("", (env) =>
    Effect.gen(function* () {
      const board = yield* boardWith(3);
      assert.deepStrictEqual(board.cards.map((card) => card.kind).sort(), [
        "gmail",
        "gmail",
        "gmail",
      ]);
      assert.equal(
        board.cards.some((card) => card.title === "3 new roles at Example Co"),
        false,
      );
    }).pipe(Effect.provide(coreClient(env)), Effect.scoped),
  ),
);
