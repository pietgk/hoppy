import assert from "node:assert/strict";
import { it } from "@effect/vitest";
import { ConfigProvider, Effect, Layer } from "effect";
import { BoardStore } from "./board-store.ts";
import { CoreTest } from "./runtime.ts";

const layer = CoreTest.pipe(Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnvRecord({}))));

it.layer(layer)((it) => {
  it.effect("lists the seeded board columns and no cards", () =>
    Effect.gen(function* () {
      const store = yield* BoardStore;
      const board = yield* store.listBoard();
      assert.deepStrictEqual(
        board.columns.map((column) => [column.name, column.mapsToStatus, column.sortOrder]),
        [
          ["New", "new", 0],
          ["Needs-you", "needs-you", 1],
          ["Handled", "handled", 2],
        ],
      );
      assert.equal(board.cards.length, 0);
    }),
  );
});
