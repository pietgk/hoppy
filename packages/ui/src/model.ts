import type { Board } from "@hoppy/shared";
import { emptyV1Board } from "@hoppy/shared";

export const HoppyTab = ["board", "digest", "pipeline"] as const;
export type HoppyTab = (typeof HoppyTab)[number];

export interface HoppyModel {
  readonly tab: HoppyTab;
  readonly board: Board;
}

export type HoppyMessage =
  | { readonly _tag: "ShowedBoard" }
  | { readonly _tag: "ShowedDigest" }
  | { readonly _tag: "ShowedPipeline" }
  | { readonly _tag: "BoardLoaded"; readonly board: Board };

export const initialHoppyModel = (board: Board = emptyV1Board): HoppyModel => ({
  tab: "board",
  board,
});

/** Elm-style update. The Effect UI component applies this and nothing else. */
export const updateHoppy = (model: HoppyModel, message: HoppyMessage): HoppyModel => {
  switch (message._tag) {
    case "ShowedBoard":
      return { ...model, tab: "board" };
    case "ShowedDigest":
      return { ...model, tab: "digest" };
    case "ShowedPipeline":
      return { ...model, tab: "pipeline" };
    case "BoardLoaded":
      return { ...model, board: message.board };
  }
};
