import { Board } from "@hoppy/shared";
import { Effect, Layer } from "effect";
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai";
import { BoardReadError, BoardStore, BoardStoreLive } from "./board-store.ts";

const ListBoard = Tool.make("list_board", {
  description: "List Hoppy board columns and cards.",
  success: Board,
  failure: BoardReadError,
});

const CoreTools = Toolkit.make(ListBoard);

const handlers = Layer.unwrap(
  Effect.gen(function* () {
    const store = yield* BoardStore;
    return CoreTools.toLayer({
      list_board: () => store.listBoard(),
    });
  }),
).pipe(Layer.provide(BoardStoreLive));

/** Hoppy core MCP server. Stdout is the protocol stream; do not log there. */
export const CoreServer = McpServer.layerStdio({
  name: "hoppy-core",
  version: "0.0.0",
  protocols: [McpProtocol.v2025_11_25],
  registrations: McpServer.toolkit(CoreTools).pipe(Layer.provide(handlers)),
});
