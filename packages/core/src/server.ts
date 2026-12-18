import { BoardRead, Launch, readSettings, SettingsAnswer, Subscription } from "@hoppy/shared";
import { Effect, Layer, Schema } from "effect";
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
import {
  InvalidSubscription,
  SubscribeRequest,
  SubscriptionList,
  SubscriptionNotFound,
  SubscriptionStore,
  SubscriptionStoreError,
  UnsubscribeRequest,
} from "./subscription-store.ts";
import { tickDirectory } from "./tick.ts";
import { WritebackRunner } from "./writeback.ts";

const ListBoard = Tool.make("list_board", {
  description:
    "List Hoppy board columns and cards, and in `intake` when the last good fetch from the mail source was and, if the latest fetch failed, the reason (credentials, access, rate-limit or persist) and since when. Each card has its `kind` (the kind of the subscription that matched its mail, otherwise its source type) and `routedTo`, the consumers whose subscriptions matched it. With `routedTo`, only the cards routed to that consumer are listed. Starts an intake pull in the background; new cards and a changed `intake` show on a later read.",
  parameters: Schema.Struct({ routedTo: Schema.optional(Schema.String) }),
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

const ListSubscriptions = Tool.make("list_subscriptions", {
  description:
    "List the subscriptions: for each consumer, the senders (addresses or domains), days back, and the kind its cards get.",
  success: SubscriptionList,
  failure: SubscriptionStoreError,
}).annotate(Tool.Readonly, true);

const Subscribe = Tool.make("subscribe", {
  description:
    "Create or replace one consumer's subscription to mail. `senders` are full addresses or domains (a domain covers its subdomains), never a Gmail query; `days` is how far back each search looks (1 to 30, default 3); `kind` is the kind the consumer's cards get (default `job-alert`). From the next pull on, mail from those senders arrives as cards routed to the consumer. The change is logged with the actor, which is a label, not an identity.",
  parameters: SubscribeRequest,
  success: Subscription,
  failure: Schema.Union([SubscriptionStoreError, InvalidSubscription]),
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

const Unsubscribe = Tool.make("unsubscribe", {
  description:
    "Remove one consumer's subscription. Mail is no longer fetched for it; cards already routed to it keep their route. The change is logged with the actor.",
  parameters: UnsubscribeRequest,
  success: Schema.Struct({ consumer: Schema.String }),
  failure: Schema.Union([SubscriptionStoreError, SubscriptionNotFound]),
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true);

const CoreTools = Toolkit.make(
  ListBoard,
  GetCard,
  MoveCard,
  GetSettings,
  ListSubscriptions,
  Subscribe,
  Unsubscribe,
);

const handlers = Layer.unwrap(
  Effect.gen(function* () {
    const store = yield* BoardStore;
    const pull = yield* IntakePull;
    const health = yield* IntakeHealth;
    const writeback = yield* WritebackRunner;
    const launch = yield* Launch;
    const subscriptions = yield* SubscriptionStore;
    return CoreTools.toLayer({
      list_board: ({ routedTo }) =>
        pull.request().pipe(
          Effect.andThen(store.listBoard(routedTo)),
          Effect.flatMap((board) =>
            Effect.map(health.current(), (intake) => ({ ...board, intake })),
          ),
        ),
      get_card: ({ cardId }) => store.getCard(cardId),
      get_settings: () => Effect.provideService(readSettings, Launch, launch),
      list_subscriptions: () =>
        subscriptions.list().pipe(Effect.map((list) => ({ subscriptions: list }))),
      subscribe: (request) => subscriptions.subscribe(request),
      unsubscribe: (request) => subscriptions.unsubscribe(request),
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
