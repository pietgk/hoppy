import { emptyV1Board } from "@hoppy/shared";
import { Case } from "effect/ui/testing";
import { HoppyBoard } from "./hoppy-board.ts";
import type { HoppyModel, HoppyTab } from "./model.ts";
import { sampleBoard, sampleFetchFailure } from "./sample-board.ts";

const ready = (tab: HoppyTab, board: HoppyModel["board"]): HoppyModel => ({
  tab,
  board,
  load: "ready",
  error: null,
});

/** Named states for the workbench and for Plays. Placeholder data only. */
export const HoppyBoardCases = Case.make(HoppyBoard, {
  empty: { model: ready("board", emptyV1Board) },
  withCards: { model: ready("board", sampleBoard) },
  digest: { model: ready("digest", emptyV1Board) },
  fetchFailure: {
    model: {
      tab: "board",
      board: emptyV1Board,
      load: "failed",
      error: sampleFetchFailure,
    },
  },
});
