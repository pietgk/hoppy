import { BrowserHost } from "@effect/ui/html";
import { Effect, Layer, Schema } from "effect";
import { HoppyBoard } from "./hoppy-board.ts";

export class MissingAppRoot extends Schema.TaggedError<MissingAppRoot>()("MissingAppRoot", {
  message: Schema.String,
}) {}

const mount = Effect.gen(function* () {
  const root = document.querySelector("#app");
  if (!(root instanceof HTMLElement)) {
    return yield* new MissingAppRoot({ message: "Hoppy could not find #app" });
  }
  yield* Layer.launch(BrowserHost.mount(HoppyBoard, {}, root));
});

Effect.runFork(mount);
