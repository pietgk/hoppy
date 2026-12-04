import assert from "node:assert/strict";
import { it } from "@effect/vitest";
import { Effect } from "effect";
import { Story } from "effect/ui/testing";
import { HoppyBoard, HoppyMessage, LoadBoard } from "./hoppy-board.ts";
import { sampleBoard, sampleFetchFailure } from "./sample-board.ts";

it.effect("updateHoppy loads a board and keeps it when the tab changes", () =>
  Effect.gen(function* () {
    const s = yield* Story.make(HoppyBoard, {});
    assert.equal(s.model.load, "pending");
    assert.equal(s.model.tab, "board");
    assert.equal(s.model.board.cards.length, 0);

    s.expectExact(LoadBoard).resolve(LoadBoard, HoppyMessage.BoardLoaded({ board: sampleBoard }));
    assert.equal(s.model.load, "ready");
    assert.equal(s.model.error, null);
    assert.deepStrictEqual(
      s.model.board.cards.map((card) => card.title),
      [
        "Application received — Example Co",
        "Question from Example Co",
        "Handled note — Example Co",
      ],
    );

    const loaded = s.model.board;
    s.send(HoppyMessage.ShowedDigest());
    assert.equal(s.model.tab, "digest");
    assert.equal(s.model.board, loaded);
    s.send(HoppyMessage.ShowedPipeline());
    assert.equal(s.model.tab, "pipeline");
    assert.equal(s.model.board, loaded);
    s.send(HoppyMessage.ShowedBoard());
    assert.equal(s.model.tab, "board");
    assert.equal(s.model.load, "ready");
    assert.equal(s.model.board, loaded);
  }),
);

it.effect("updateHoppy records a fetch failure and leaves the board in place", () =>
  Effect.gen(function* () {
    const s = yield* Story.make(HoppyBoard, {});
    s.expectExact(LoadBoard).resolve(
      LoadBoard,
      HoppyMessage.BoardLoadFailed({ message: sampleFetchFailure }),
    );
    assert.equal(s.model.load, "failed");
    assert.equal(s.model.error, sampleFetchFailure);
    assert.equal(s.model.tab, "board");
    assert.equal(s.model.board.cards.length, 0);
  }),
);
