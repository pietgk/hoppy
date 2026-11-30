import { it } from "@effect/vitest";
import { emptyV1Board } from "@hoppy/shared";
import { type HoppyMessage, type HoppyTab, initialHoppyModel, updateHoppy } from "@hoppy/ui/model";
import { Schema } from "effect";

const Tab = Schema.Literals(["board", "digest", "pipeline"]);

const messageFor = (tab: HoppyTab): HoppyMessage => {
  switch (tab) {
    case "board":
      return { _tag: "ShowedBoard" };
    case "digest":
      return { _tag: "ShowedDigest" };
    case "pipeline":
      return { _tag: "ShowedPipeline" };
  }
};

it.prop("showing a tab selects that tab and leaves the board in place", { tab: Tab }, ({ tab }) => {
  const started = initialHoppyModel();
  const next = updateHoppy(started, messageFor(tab));
  return next.tab === tab && next.board === started.board;
});

it.prop("loading a board keeps the current tab", { tab: Tab }, ({ tab }) => {
  const started = updateHoppy(initialHoppyModel(), messageFor(tab));
  const loaded = updateHoppy(started, {
    _tag: "BoardLoaded",
    board: { columns: emptyV1Board.columns, cards: [] },
  });
  return loaded.tab === tab && loaded.board.columns.length === 3;
});
