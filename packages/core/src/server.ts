import { BoardRead, Launch, readSettings, SettingsAnswer } from "@hoppy/shared";
import { Effect, Layer } from "effect";
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai";
import {
  BoardReadError,
  BoardStore,
  CardDetail,
  GetCardFailure,
  GetCardRequest,
  MoveCardFailure,
  MoveCardRequest,
} from "./board-store.ts";
import { IntakeHealth } from "./health.ts";
import { IntakePull } from "./pull.ts";
import { tickDirectory } from "./tick.ts";
import { WritebackRunner } from "./writeback.ts";

const ListBoard = Tool.make("list_board", {
  description:
    "List Hoppy board columns and cards (each with its `kind`: `job-alert` for mail from a job-alert sender, otherwise its source type), and in `intake` when the last good fetch from the mail source was and, if the latest fetch failed, the reason (credentials, access, rate-limit or persist) and since when. Starts an intake pull in the background; new cards and a changed `intake` show on a later read.",
  success: BoardRead,
  failure: BoardReadError,
}).annotate(Tool.Readonly, true);

const GetCard = Tool.make("get_card", {
  description:
    "Read one board card with its intake item, its `origin` (source type and the source's id for it; for Gmail the message id, to read the whole mail) and event log.",
  parameters: GetCardRequest,
  success: CardDetail,
  failure: GetCardFailure,
}).annotate(Tool.Readonly, true);

const MoveCard = Tool.make("move_card", {
  description:
    "Move a board card to a column. Saves the column, intake status and one `column_changed` event together. A card moved to Handled also writes a `writeback_due` event in the same transaction and starts a write-back that labels its source message. The actor is a label, not an identity.",
  parameters: MoveCardRequest,
  success: CardDetail,
  failure: MoveCardFailure,
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false);

const GetSettings = Tool.make("get_settings", {
  description:
    "Read Hoppy's own settings: for each, its effective value and where it came from (`argument` on the integration's line, `line word` for an older NAME=value word, or `default`). Also names the three Gmail keys and whether each is set; it never returns a key's value.",
  success: SettingsAnswer,
}).annotate(Tool.Readonly, true);

const CoreTools = Toolkit.make(ListBoard, GetCard, MoveCard, GetSettings);

const handlers = Layer.unwrap(
  Effect.gen(function* () {
    const store = yield* BoardStore;
    const pull = yield* IntakePull;
    const health = yield* IntakeHealth;
    const writeback = yield* WritebackRunner;
    const launch = yield* Launch;
    return CoreTools.toLayer({
      list_board: () =>
        pull.request().pipe(
          Effect.andThen(store.listBoard()),
          Effect.flatMap((board) =>
            Effect.map(health.current(), (intake) => ({ ...board, intake })),
          ),
        ),
      get_card: ({ cardId }) => store.getCard(cardId),
      get_settings: () => Effect.provideService(readSettings, Launch, launch),
      move_card: (request) => store.moveCard(request).pipe(Effect.tap(() => writeback.request())),
    });
  }),
);

/** Hoppy core MCP server. Dependencies are provided by the composition root. */
export const CoreServer = McpServer.layerStdio({
  name: "hoppy-core",
  version: "0.0.0",
  protocols: [McpProtocol.v2025_11_25],
  registrations: Layer.merge(
    McpServer.toolkit(CoreTools).pipe(Layer.provide(handlers)),
    McpServer.resource({
      name: "Hoppy scheduling mode",
      uri: "hoppy://tick/mode",
      mimeType: "text/plain",
      content: Effect.map(tickDirectory, (dir) => (dir ? "launchd" : "timers")),
    }),
  ),
});
