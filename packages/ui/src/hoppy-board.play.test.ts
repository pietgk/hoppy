import { it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { TestClock } from "effect/testing";
import { Component } from "effect/ui";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { CoreBoardClient, CoreBoardError } from "./board-client.ts";
import { HoppyBoardNoDeps, LoadBoard } from "./hoppy-board.ts";
import { sampleBoard, sampleFetchFailure } from "./sample-board.ts";

const HoppyBoardTest = HoppyBoardNoDeps.pipe(Component.provide(LoadBoard.layer));

const withClient = (loadBoard: () => Effect.Effect<typeof sampleBoard, CoreBoardError>) =>
  Layer.succeed(CoreBoardClient, { loadBoard }).pipe(Layer.provideMerge(TestHost.layer()));

const readyClient = withClient(() => Effect.sleep("1 second").pipe(Effect.as(sampleBoard)));

const failedClient = withClient(() =>
  Effect.sleep("1 second").pipe(
    Effect.andThen(Effect.fail(new CoreBoardError({ message: sampleFetchFailure }))),
  ),
);

const card = Locator.text("Application received — Example Co");

it.layer(readyClient, { buildPerTest: true })((it) => {
  it.effect("shows board cards once the board client answers", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(HoppyBoardTest, {});
      yield* play.expect(HtmlLocator.role("status")).toHaveText("Loading the Hoppy board…");
      yield* TestClock.adjust("1 second");
      yield* play.expect(card).toExist();
      yield* play.expect(Locator.text("Question from Example Co")).toExist();
      yield* play.expect(Locator.text("Handled note — Example Co")).toExist();

      yield* play.click(HtmlLocator.role("button", { name: "Digest" }));
      yield* play.expect(HtmlLocator.role("heading", { name: "Digest" })).toHaveText("Digest");
      yield* play.expect(card).toBeAbsent();

      yield* play.click(HtmlLocator.role("button", { name: "Hoppy board" }));
      yield* play.expect(card).toExist();
    }),
  );
});

it.layer(failedClient, { buildPerTest: true })((it) => {
  it.effect("shows a fetch failure once the board client fails", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(HoppyBoardTest, {});
      yield* play.expect(HtmlLocator.role("status")).toHaveText("Loading the Hoppy board…");
      yield* TestClock.adjust("1 second");
      yield* play.expect(HtmlLocator.role("alert")).toHaveText(sampleFetchFailure);
      yield* play.expect(card).toBeAbsent();
    }),
  );
});
