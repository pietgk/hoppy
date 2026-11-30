import { Effect, Layer, Schema } from "effect";
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai";
import { CanonicalIntake } from "./dedupe.ts";
import { IntakeHandler, IntakeHandlerLive, IntakeReadError } from "./handler.ts";

const IntakeList = Schema.Struct({
  intakes: Schema.Array(CanonicalIntake),
});

const ListNewIntakes = Tool.make("list_new_intakes", {
  description: "List canonical intakes fetched from registered intake sources.",
  success: IntakeList,
  failure: IntakeReadError,
});

const IntakeTools = Toolkit.make(ListNewIntakes);

const handlers = Layer.unwrap(
  Effect.gen(function* () {
    const handler = yield* IntakeHandler;
    return IntakeTools.toLayer({
      list_new_intakes: () => handler.listNewIntakes(),
    });
  }),
).pipe(Layer.provide(IntakeHandlerLive));

/** Hoppy intake MCP server. Stdout is the protocol stream; do not log there. */
export const IntakeServer = McpServer.layerStdio({
  name: "hoppy-intake",
  version: "0.0.0",
  protocols: [McpProtocol.v2025_11_25],
  registrations: McpServer.toolkit(IntakeTools).pipe(Layer.provide(handlers)),
});
