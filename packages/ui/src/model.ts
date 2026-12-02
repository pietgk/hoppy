import type { Board } from "@hoppy/shared";
import { emptyV1Board } from "@hoppy/shared";

export const HoppyTab = ["board", "digest", "pipeline"] as const;
export type HoppyTab = (typeof HoppyTab)[number];

export const HoppyLoad = ["pending", "ready", "failed"] as const;
export type HoppyLoad = (typeof HoppyLoad)[number];

export interface HoppyModel {
  readonly tab: HoppyTab;
  readonly board: Board;
  /** `pending` until the board client answers. */
  readonly load: HoppyLoad;
  /** Set when a fetch fails. */
  readonly error: string | null;
}

export type HoppyMessage =
  | { readonly _tag: "ShowedBoard" }
  | { readonly _tag: "ShowedDigest" }
  | { readonly _tag: "ShowedPipeline" }
  | { readonly _tag: "BoardLoaded"; readonly board: Board }
  | { readonly _tag: "BoardLoadFailed"; readonly message: string };

export const initialHoppyModel = (board: Board = emptyV1Board): HoppyModel => ({
  tab: "board",
  board,
  load: "pending",
  error: null,
});

/** Elm-style update. The component applies this and runs no effects here. */
export const updateHoppy = (model: HoppyModel, message: HoppyMessage): HoppyModel => {
  switch (message._tag) {
    case "ShowedBoard":
      return { ...model, tab: "board" };
    case "ShowedDigest":
      return { ...model, tab: "digest" };
    case "ShowedPipeline":
      return { ...model, tab: "pipeline" };
    case "BoardLoaded":
      return { ...model, board: message.board, load: "ready", error: null };
    case "BoardLoadFailed":
      return { ...model, load: "failed", error: message.message };
  }
};
