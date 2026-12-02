import { Board, emptyV1Board } from "@hoppy/shared";
import { Context, Effect, Layer, Schema } from "effect";
import { McpClient } from "effect/ai";

export class CoreBoardError extends Schema.TaggedError<CoreBoardError>()("CoreBoardError", {
  message: Schema.String,
}) {}

const describeError = (error: unknown): string => {
  if (
    typeof error === "object" &&
    error !== null &&
    "message" in error &&
    typeof error.message === "string"
  ) {
    return error.message;
  }
  return "Failed to read the Hoppy board from Hoppy core";
};

/**
 * UI data layer. The only server it talks to is Hoppy core.
 * Hoppy intake is not a dependency of this package.
 */
export class CoreBoardClient extends Context.Service<
  CoreBoardClient,
  {
    readonly loadBoard: () => Effect.Effect<typeof Board.Type, CoreBoardError>;
  }
>()("@hoppy/ui/CoreBoardClient") {}

/**
 * The browser page has no transport to Hoppy core yet, so the mounted board
 * loads the empty v1 board. Cases and Plays pass their own client.
 */
export const CoreBoardClientEmpty = Layer.succeed(CoreBoardClient, {
  loadBoard: () => Effect.succeed(emptyV1Board),
});

export const CoreBoardClientLive = Layer.effect(
  CoreBoardClient,
  Effect.gen(function* () {
    const mcp = yield* McpClient.McpClient;
    const loadBoard = Effect.gen(function* () {
      const tools = yield* mcp.listTools();
      const listBoard = tools.find((tool) => tool.name === "list_board");
      if (listBoard === undefined) {
        return yield* new CoreBoardError({ message: "Hoppy core is missing list_board" });
      }
      return yield* mcp.callTool({
        tool: listBoard,
        schema: Board,
        arguments: {},
      });
    }).pipe(
      Effect.mapError(
        (error) =>
          new CoreBoardError({
            message: describeError(error),
          }),
      ),
    );
    return { loadBoard: () => loadBoard };
  }),
);
