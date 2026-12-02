import { type Board, BoardCard, BoardColumn } from "@hoppy/shared";
import { Context, Effect, Layer, Schema } from "effect";
import { SqlClient, SqlSchema } from "effect/sql";

export class BoardReadError extends Schema.TaggedError<BoardReadError>()("BoardReadError", {
  message: Schema.String,
}) {}

const Empty = Schema.Struct({});

const readMessage = (message: string, fallback: string): string => {
  const trimmed = message.trim();
  return trimmed === "" ? fallback : trimmed;
};

export class BoardStore extends Context.Service<
  BoardStore,
  {
    readonly listBoard: () => Effect.Effect<typeof Board.Type, BoardReadError>;
  }
>()("@hoppy/core/BoardStore") {}

export const BoardStoreLive = Layer.effect(
  BoardStore,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const columns = SqlSchema.findAll({
      Request: Empty,
      Result: BoardColumn,
      execute: () => sql`
        SELECT id, name, sort_order AS sortOrder, maps_to_status AS mapsToStatus
        FROM board_column
        ORDER BY sort_order
      `,
    });
    const cards = SqlSchema.findAll({
      Request: Empty,
      Result: BoardCard,
      execute: () => sql`
        SELECT
          id,
          intake_item_id AS intakeItemId,
          column_id AS columnId,
          rank,
          title,
          updated_at AS updatedAt
        FROM board_card
        ORDER BY rank
      `,
    });
    const listBoard = Effect.gen(function* () {
      return {
        columns: yield* columns({}),
        cards: yield* cards({}),
      };
    }).pipe(
      Effect.catchTags({
        SqlError: (error) =>
          Effect.fail(
            new BoardReadError({
              message: readMessage(error.message, "Failed to read the Hoppy board"),
            }),
          ),
        SchemaError: (error) =>
          Effect.fail(
            new BoardReadError({
              message: readMessage(error.message, "Failed to read the Hoppy board"),
            }),
          ),
      }),
    );

    return { listBoard: () => listBoard };
  }),
);
