import { it } from "@effect/vitest";
import { Effect } from "effect";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { HoppyTabs, HoppyTabsMessage } from "./hoppy-board.ts";

const board = HtmlLocator.role("button", { name: "Hoppy board" });
const digest = HtmlLocator.role("button", { name: "Digest" });
const pipeline = HtmlLocator.role("button", { name: "Pipeline flow" });

it.effect("clicking a tab reports that tab", () =>
  Effect.gen(function* () {
    const s = yield* HtmlScene.make(HoppyTabs, { tab: "board" });
    s.expect(board)
      .toHaveAttribute("class", "on main")
      .click(digest)
      .emitted(HoppyTabsMessage.ShowedDigest())
      .click(pipeline)
      .emitted(HoppyTabsMessage.ShowedPipeline())
      .click(board)
      .emitted(HoppyTabsMessage.ShowedBoard());
  }),
);
