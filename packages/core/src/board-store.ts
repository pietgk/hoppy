import { type Board, BoardCard, BoardColumn } from "@hoppy/shared";
import { Context, Effect, Layer, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { CoreDbLive, CoreSchema } from "./db.ts";

export class BoardReadError extends Schema.TaggedError<BoardReadError>()("BoardReadError", {
  message: Schema.String,
}) {}

const readError = (error: unknown): BoardReadError =>
  new BoardReadError({
    message:
      typeof error === "object" &&
      error !== null &&
      "message" in error &&
      typeof error.message === "string"
        ? error.message
        : "Failed to read the Hoppy board",
  });

export class BoardStore extends Context.Service<
  BoardStore,
  {
    readonly listBoard: () => Effect.Effect<typeof Board.Type, BoardReadError>;
  }
>()("@hoppy/core/BoardStore") {}

export const BoardStoreLive = Layer.effect(
  BoardStore,
  Effect.gen(function* () {
    yield* CoreSchema;
    const sql = yield* SqlClient.SqlClient;
    const listBoard = Effect.gen(function* () {
      const columnRows = yield* sql`
        SELECT id, name, sort_order AS sortOrder, maps_to_status AS mapsToStatus
        FROM board_column
        ORDER BY sort_order
      `;
      const cardRows = yield* sql`
        SELECT
          id,
          intake_item_id AS intakeItemId,
          column_id AS columnId,
          rank,
          title,
          updated_at AS updatedAt
        FROM board_card
        ORDER BY rank
      `;
      const columns = yield* Schema.decodeUnknownEffect(Schema.Array(BoardColumn))(columnRows);
      const cards = yield* Schema.decodeUnknownEffect(Schema.Array(BoardCard))(cardRows);
      return { columns, cards };
    }).pipe(Effect.mapError(readError));

    return { listBoard: () => listBoard };
  }),
).pipe(Layer.provide(CoreDbLive));
