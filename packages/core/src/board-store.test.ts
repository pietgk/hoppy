import assert from "node:assert/strict";
import { it } from "@effect/vitest";
import { statusForColumn, v1BoardColumns } from "@hoppy/shared";
import { ConfigProvider, Effect, Layer, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { BoardStore, MoveCardRequest } from "./board-store.ts";
import { CoreTest } from "./runtime.ts";

const layer = CoreTest.pipe(Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnvRecord({}))));

const example = {
  id: "gmail_examplemessage1",
  dedupeKey: "gmail\u001fexamplemessage1",
  firstSeenAt: "2024-01-01T00:00:00.000Z",
  kind: "gmail",
  routedTo: [],
  origin: { sourceType: "gmail", externalId: "examplemessage1" },
  title: "Application received — Example Co",
  summary: "Thanks for applying to Example Co",
};

const NEW = "col_new";
const NEEDS_YOU = "col_needs_you";
const HANDLED = "col_handled";

const columnIds = [NEW, NEEDS_YOU, HANDLED] as const;

/** The nine from → to pairs, written out. Reopening a handled card goes only to Needs-you. */
const matrix: ReadonlyArray<readonly [from: string, to: string, allowed: boolean]> = [
  [NEW, NEW, false],
  [NEW, NEEDS_YOU, true],
  [NEW, HANDLED, true],
  [NEEDS_YOU, NEW, true],
  [NEEDS_YOU, NEEDS_YOU, false],
  [NEEDS_YOU, HANDLED, true],
  [HANDLED, NEW, false],
  [HANDLED, NEEDS_YOU, true],
  [HANDLED, HANDLED, false],
];

const tableCounts = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql`
    SELECT
      (SELECT COUNT(*) FROM intake_item) AS items,
      (SELECT COUNT(*) FROM board_card) AS cards,
      (SELECT COUNT(*) FROM intake_event) AS events
  `;
  return { ...rows[0] };
});

/** Accepts the example and returns its card id. */
const accept = Effect.gen(function* () {
  const store = yield* BoardStore;
  yield* store.acceptIntake(example);
  const board = yield* store.listBoard();
  const card = board.cards[0];
  assert.ok(card);
  return card.id;
});

/** Moves a New card to `column` along a path the table allows. */
const placeIn = (cardId: string, column: string) =>
  Effect.gen(function* () {
    const store = yield* BoardStore;
    if (column !== NEW) {
      yield* store.moveCard({ cardId, columnId: column, actor: "setup" });
    }
  });

it.effect(
  "a card carries the consumers its intake was routed to, and list_board can filter on one",
  () =>
    Effect.gen(function* () {
      const store = yield* BoardStore;
      yield* store.acceptIntake({
        ...example,
        id: "gmail_alert1",
        kind: "job-alert",
        routedTo: ["zeta", "applylin"],
        title: "3 new roles at Example Co",
      });
      yield* store.acceptIntake({
        ...example,
        id: "gmail_alert2",
        routedTo: ["zeta"],
        title: "Other",
      });
      yield* store.acceptIntake({ ...example, title: "Application received — Example Co" });
      const titlesFor = (routedTo?: string) =>
        store
          .listBoard(routedTo)
          .pipe(Effect.map((board) => board.cards.map((card) => card.title)));
      assert.deepStrictEqual(
        (yield* store.listBoard()).cards.map((card) => [card.title, card.routedTo]),
        [
          ["3 new roles at Example Co", ["applylin", "zeta"]],
          ["Other", ["zeta"]],
          ["Application received — Example Co", []],
        ],
      );
      assert.deepStrictEqual(yield* titlesFor("applylin"), ["3 new roles at Example Co"]);
      assert.deepStrictEqual(yield* titlesFor("zeta"), ["3 new roles at Example Co", "Other"]);
      assert.deepStrictEqual(yield* titlesFor("nobody"), []);
      const detail = yield* store.getCard((yield* store.listBoard()).cards[0]?.id ?? "");
      assert.deepStrictEqual(detail.card.routedTo, ["applylin", "zeta"]);
      assert.deepStrictEqual(detail.origin, { sourceType: "gmail", externalId: "examplemessage1" });
    }).pipe(Effect.provide(layer)),
);

it.effect("a job alert keeps its kind, and its log and origin still name Gmail as the source", () =>
  Effect.gen(function* () {
    const store = yield* BoardStore;
    yield* store.acceptIntake({ ...example, kind: "job-alert" });
    const card = (yield* store.listBoard()).cards[0];
    assert.ok(card);
    assert.equal(card.kind, "job-alert");
    const detail = yield* store.getCard(card.id);
    assert.deepStrictEqual(detail.origin, { sourceType: "gmail", externalId: "examplemessage1" });
    assert.deepStrictEqual(JSON.parse(detail.events[0]?.payload ?? ""), {
      sourceType: "gmail",
      firstSeenAt: example.firstSeenAt,
    });
  }).pipe(Effect.provide(layer)),
);

it.effect(
  "an accepted intake is one item, one card in New and its fetched, deduped and received events",
  () =>
    Effect.gen(function* () {
      const store = yield* BoardStore;
      assert.equal(yield* store.acceptIntake(example), "accepted");
      const board = yield* store.listBoard();
      assert.equal(board.cards.length, 1);
      const card = board.cards[0];
      assert.ok(card);
      assert.equal(card.columnId, NEW);
      assert.equal(card.title, example.title);

      const detail = yield* store.getCard(card.id);
      assert.equal(detail.intakeItem?.intakeRef, example.id);
      assert.equal(detail.intakeItem?.intakeStatus, "new");
      assert.equal(detail.intakeItem?.summary, example.summary);
      assert.deepStrictEqual(
        detail.events.map((event) => [event.type, event.actor]),
        [
          ["fetched", "hoppy-intake"],
          ["deduped", "hoppy-intake"],
          ["received", "hoppy-core"],
        ],
      );
      assert.deepStrictEqual(JSON.parse(detail.events[1]?.payload ?? ""), {
        dedupeKey: example.dedupeKey,
      });
      assert.deepStrictEqual(JSON.parse(detail.events[2]?.payload ?? ""), {
        intakeRef: example.id,
      });
    }).pipe(Effect.provide(layer)),
);

it.effect("a redelivery after the card moved changes no row and no timestamp", () =>
  Effect.gen(function* () {
    const store = yield* BoardStore;
    const cardId = yield* accept;
    yield* store.moveCard({ cardId, columnId: HANDLED, actor: "the user" });
    const before = { board: yield* store.listBoard(), card: yield* store.getCard(cardId) };

    assert.equal(yield* store.acceptIntake({ ...example, title: "Changed" }), "existing");

    assert.deepStrictEqual(yield* store.listBoard(), before.board);
    assert.deepStrictEqual(yield* store.getCard(cardId), before.card);
    assert.deepStrictEqual(
      before.card.events.map((event) => event.type),
      ["fetched", "deduped", "received", "column_changed", "writeback_due"],
    );
  }).pipe(Effect.provide(layer)),
);

it.effect("a write failure keeps nothing of the intake", () =>
  Effect.gen(function* () {
    const store = yield* BoardStore;
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      CREATE TRIGGER fail_event BEFORE INSERT ON intake_event
      BEGIN SELECT RAISE(ABORT, 'disk full'); END
    `;
    const failed = yield* Effect.result(store.acceptIntake(example));
    assert.equal(failed._tag, "Failure");
    assert.deepStrictEqual(yield* tableCounts, { items: 0, cards: 0, events: 0 });

    yield* sql`DROP TRIGGER fail_event`;
    assert.equal(yield* store.acceptIntake(example), "accepted");
    assert.deepStrictEqual(yield* tableCounts, { items: 1, cards: 1, events: 3 });
  }).pipe(Effect.provide(layer)),
);

for (const [from, to, allowed] of matrix) {
  it.effect(`moving ${from} to ${to} is ${allowed ? "allowed" : "rejected"}`, () =>
    Effect.gen(function* () {
      const store = yield* BoardStore;
      const cardId = yield* accept;
      yield* placeIn(cardId, from);
      const before = yield* store.getCard(cardId);
      const countsBefore = yield* tableCounts;

      const moved = yield* Effect.result(
        store.moveCard({ cardId, columnId: to, actor: "the user" }),
      );

      if (allowed) {
        assert.equal(moved._tag, "Success");
        const detail = yield* store.getCard(cardId);
        assert.equal(detail.card.columnId, to);
        assert.equal(detail.intakeItem?.intakeStatus, statusForColumn(columnName(to)));
        const added = detail.events.slice(before.events.length);
        assert.deepStrictEqual(
          added.map((entry) => entry.type),
          to === HANDLED ? ["column_changed", "writeback_due"] : ["column_changed"],
        );
        const event = added[0];
        if (to === HANDLED) {
          // What is owed is this move, so the intent names the move event itself.
          assert.deepStrictEqual(JSON.parse(added[1]?.payload ?? ""), { moveEventId: event?.id });
        }
        assert.equal(event?.actor, "the user");
        assert.deepStrictEqual(JSON.parse(event?.payload ?? ""), {
          intakeItemId: before.card.intakeItemId,
          cardId,
          fromColumnId: from,
          toColumnId: to,
          fromStatus: statusForColumn(columnName(from)),
          toStatus: statusForColumn(columnName(to)),
        });
      } else {
        assert.equal(moved._tag, "Failure");
        assert.deepStrictEqual(yield* store.getCard(cardId), before);
        assert.deepStrictEqual(yield* tableCounts, countsBefore);
      }
    }).pipe(Effect.provide(layer)),
  );
}

const columnName = (id: string) => {
  const column = v1BoardColumns.find((candidate) => candidate.id === id);
  assert.ok(column);
  return column.name;
};

it.effect("unknown ids and standalone cards fail without a write", () =>
  Effect.gen(function* () {
    const store = yield* BoardStore;
    const sql = yield* SqlClient.SqlClient;
    const cardId = yield* accept;
    yield* sql`
      INSERT INTO board_card (id, intake_item_id, column_id, rank, title, updated_at)
      VALUES ('card_standalone', NULL, 'col_new', '999999999999', 'Standalone', 'now')
    `;
    const countsBefore = yield* tableCounts;

    const tags = [];
    for (const request of [
      { cardId: "card_missing", columnId: NEEDS_YOU, actor: "a" },
      { cardId, columnId: "col_missing", actor: "a" },
      { cardId: "card_standalone", columnId: NEEDS_YOU, actor: "a" },
    ]) {
      const outcome = yield* Effect.result(store.moveCard(request));
      assert.equal(outcome._tag, "Failure");
      if (outcome._tag === "Failure") tags.push(outcome.failure._tag);
    }
    assert.deepStrictEqual(tags, ["CardNotFound", "ColumnNotFound", "IntakeItemMissing"]);
    assert.deepStrictEqual(yield* tableCounts, countsBefore);

    const missing = yield* Effect.result(store.getCard("card_missing"));
    assert.equal(missing._tag, "Failure");
  }).pipe(Effect.provide(layer)),
);

it.effect("a blank actor is refused at the tool boundary", () =>
  Effect.gen(function* () {
    const decode = Schema.decodeUnknownEffect(MoveCardRequest);
    for (const actor of ["", "   "]) {
      const outcome = yield* Effect.result(decode({ cardId: "c", columnId: NEW, actor }));
      assert.equal(outcome._tag, "Failure");
    }
    const ok = yield* Effect.result(decode({ cardId: "c", columnId: NEW, actor: "the user" }));
    assert.equal(ok._tag, "Success");
  }),
);

it.effect.prop(
  "after any run of moves a card's column and intake status agree, one event per accepted move",
  { path: Schema.Array(Schema.Literals(columnIds)) },
  ({ path }) =>
    Effect.gen(function* () {
      const store = yield* BoardStore;
      const cardId = yield* accept;
      let accepted = 0;
      for (const columnId of path) {
        const outcome = yield* Effect.result(store.moveCard({ cardId, columnId, actor: "prop" }));
        if (outcome._tag === "Success") accepted += 1;
        const detail = yield* store.getCard(cardId);
        if (detail.card.columnId !== columnId && outcome._tag === "Success") return false;
        const expected = statusForColumn(columnName(detail.card.columnId));
        if (detail.intakeItem?.intakeStatus !== expected) return false;
        const moves = detail.events.filter((event) => event.type === "column_changed");
        const due = detail.events.filter((event) => event.type === "writeback_due");
        if (moves.length !== accepted) return false;
        if (due.length !== moves.filter((m) => JSON.parse(m.payload).toStatus === "handled").length)
          return false;
        if (outcome._tag === "Success" && columnId === detail.card.columnId) {
          // An accepted move always changes the column.
          const last = moves.at(-1);
          const payload = JSON.parse(last?.payload ?? "{}");
          if (payload.fromColumnId === payload.toColumnId) return false;
        }
      }
      return true;
    }).pipe(Effect.provide(layer)),
);
