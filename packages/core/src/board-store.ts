import {
  type Board,
  BoardCard,
  BoardColumn,
  IntakeEvent,
  IntakeItem,
  IntakeOrigin,
  InvalidStatusTransition,
  transitionStatus,
} from "@hoppy/shared";
import { Context, DateTime, Effect, Layer, Schema } from "effect";
import { SecureRandom } from "effect/crypto";
import { SqlClient, SqlSchema } from "effect/sql";

export class BoardReadError extends Schema.TaggedError<BoardReadError>()("BoardReadError", {
  message: Schema.String,
}) {}

/** A write that could not be saved. Nothing of it is kept. */
export class BoardWriteError extends Schema.TaggedError<BoardWriteError>()("BoardWriteError", {
  message: Schema.String,
}) {}

export class CardNotFound extends Schema.TaggedError<CardNotFound>()("CardNotFound", {
  cardId: Schema.String,
}) {}

export class ColumnNotFound extends Schema.TaggedError<ColumnNotFound>()("ColumnNotFound", {
  columnId: Schema.String,
}) {}

/** The card has no intake item to take a status from. Standalone cards do not move in v1. */
export class IntakeItemMissing extends Schema.TaggedError<IntakeItemMissing>()(
  "IntakeItemMissing",
  { cardId: Schema.String },
) {}

/** The caller's label for who moved the card. It is recorded, not authenticated. */
const Actor = Schema.String.check(Schema.isPattern(/\S/));

export const MoveCardRequest = Schema.Struct({
  cardId: Schema.String,
  columnId: Schema.String,
  actor: Actor,
});
export type MoveCardRequest = typeof MoveCardRequest.Type;

export const GetCardRequest = Schema.Struct({ cardId: Schema.String });

/**
 * A card with the intake item it stands for, where that item came from, and its log, oldest
 * first. `origin` is null for a standalone card and for an item accepted before core kept it.
 */
export const CardDetail = Schema.Struct({
  card: BoardCard,
  intakeItem: Schema.NullOr(IntakeItem),
  origin: Schema.NullOr(IntakeOrigin),
  events: Schema.Array(IntakeEvent),
});
export type CardDetail = typeof CardDetail.Type;

export const GetCardFailure = Schema.Union([BoardReadError, CardNotFound]);
export const MoveCardFailure = Schema.Union([
  BoardWriteError,
  CardNotFound,
  ColumnNotFound,
  IntakeItemMissing,
  InvalidStatusTransition,
]);

/** What a pull takes from a canonical intake. */
export interface AcceptedIntake {
  readonly id: string;
  /**
   * The dedupe key and first-seen time from Hoppy intake, logged as the fetch and dedupe steps.
   * Events carry the time core logged them so the log keeps its order; first-seen is in the payload.
   */
  readonly dedupeKey: string;
  readonly firstSeenAt: string;
  readonly kind: string;
  /** The consumers whose subscriptions matched the intake. Each gets a route on the item. */
  readonly routedTo: ReadonlyArray<string>;
  readonly origin: IntakeOrigin;
  readonly title: string;
  readonly summary: string;
}

export const receivedActor = "hoppy-core";

/** Actor of the fetch and dedupe events, which Hoppy intake did before core saw the intake. */
export const fetchedActor = "hoppy-intake";

const Empty = Schema.Struct({});
/** A card row; `routedTo` comes out of SQLite as a JSON array of consumer names. */
const CardRow = Schema.Struct({
  ...BoardCard.fields,
  routedTo: Schema.fromJsonString(Schema.Array(Schema.String)),
});
const CardIdRow = Schema.Struct({ cardId: Schema.String });
const ItemStatusRow = Schema.Struct({ intakeStatus: IntakeItem.fields.intakeStatus });
const OriginRow = Schema.Struct({
  sourceType: Schema.NullOr(Schema.String),
  externalId: Schema.NullOr(Schema.String),
});
const RankRow = Schema.Struct({ next: Schema.Number });
const IdRequest = Schema.Struct({ id: Schema.String });

const fallbackMessage = (message: string, fallback: string): string => {
  const trimmed = message.trim();
  return trimmed === "" ? fallback : trimmed;
};

/** Ranks sort as text, so they are zero-padded counters. */
const rankText = (value: number): string => String(value).padStart(12, "0");

export class BoardStore extends Context.Service<
  BoardStore,
  {
    /** With `routedTo`, only the cards routed to that consumer; the columns are always all of them. */
    readonly listBoard: (routedTo?: string) => Effect.Effect<typeof Board.Type, BoardReadError>;
    readonly getCard: (cardId: string) => Effect.Effect<CardDetail, BoardReadError | CardNotFound>;
    /**
     * Saves one intake item, its card in New and its `fetched`, `deduped` and `received` events in one transaction.
     * An intake already accepted changes nothing, even if its card has moved on.
     */
    readonly acceptIntake: (
      intake: AcceptedIntake,
    ) => Effect.Effect<"accepted" | "existing", BoardWriteError>;
    readonly moveCard: (
      request: MoveCardRequest,
    ) => Effect.Effect<CardDetail, typeof MoveCardFailure.Type>;
  }
>()("@hoppy/core/BoardStore") {}

export const BoardStoreLive = Layer.effect(
  BoardStore,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const random = yield* SecureRandom.SecureRandom;

    const columns = SqlSchema.findAll({
      Request: Empty,
      Result: BoardColumn,
      execute: () => sql`
        SELECT id, name, sort_order AS sortOrder, maps_to_status AS mapsToStatus
        FROM board_column
        ORDER BY sort_order
      `,
    });
    const columnById = SqlSchema.findAll({
      Request: IdRequest,
      Result: BoardColumn,
      execute: (request) => sql`
        SELECT id, name, sort_order AS sortOrder, maps_to_status AS mapsToStatus
        FROM board_column WHERE id = ${request.id}
      `,
    });
    const cardSelect = sql`
      SELECT
        id,
        intake_item_id AS intakeItemId,
        column_id AS columnId,
        rank,
        COALESCE(
          (SELECT kind FROM intake_item WHERE intake_item.id = board_card.intake_item_id),
          'card'
        ) AS kind,
        COALESCE(
          (
            SELECT json_group_array(consumer) FROM (
              SELECT consumer FROM item_route
              WHERE item_route.intake_item_id = board_card.intake_item_id
              ORDER BY consumer
            )
          ),
          '[]'
        ) AS routedTo,
        title,
        updated_at AS updatedAt
      FROM board_card
    `;
    const cards = SqlSchema.findAll({
      Request: Empty,
      Result: CardRow,
      execute: () => sql`${cardSelect} ORDER BY rank`,
    });
    const cardById = SqlSchema.findAll({
      Request: IdRequest,
      Result: CardRow,
      execute: (request) => sql`${cardSelect} WHERE id = ${request.id}`,
    });
    const itemById = SqlSchema.findAll({
      Request: IdRequest,
      Result: IntakeItem,
      execute: (request) => sql`
        SELECT
          id,
          intake_ref AS intakeRef,
          kind,
          title,
          summary,
          intake_status AS intakeStatus,
          created_at AS createdAt,
          updated_at AS updatedAt
        FROM intake_item WHERE id = ${request.id}
      `,
    });
    const originById = SqlSchema.findAll({
      Request: IdRequest,
      Result: OriginRow,
      execute: (request) => sql`
        SELECT origin_type AS sourceType, origin_id AS externalId
        FROM intake_item WHERE id = ${request.id}
      `,
    });
    const eventsForItem = SqlSchema.findAll({
      Request: IdRequest,
      Result: IntakeEvent,
      execute: (request) => sql`
        SELECT
          id,
          intake_item_id AS intakeItemId,
          card_id AS cardId,
          type,
          actor,
          payload,
          at
        FROM intake_event
        WHERE intake_item_id = ${request.id}
        ORDER BY at, rowid
      `,
    });
    const nextRank = SqlSchema.findAll({
      Request: Empty,
      Result: RankRow,
      execute: () =>
        sql`SELECT COALESCE(MAX(CAST(rank AS INTEGER)), 0) + 1 AS next FROM board_card`,
    });
    const statusOf = SqlSchema.findAll({
      Request: IdRequest,
      Result: ItemStatusRow,
      execute: (request) =>
        sql`SELECT intake_status AS intakeStatus FROM intake_item WHERE id = ${request.id}`,
    });
    const existingCard = SqlSchema.findAll({
      Request: IdRequest,
      Result: CardIdRow,
      execute: (request) => sql`
        SELECT board_card.id AS cardId
        FROM intake_item JOIN board_card ON board_card.intake_item_id = intake_item.id
        WHERE intake_item.intake_ref = ${request.id}
      `,
    });

    const detail = (card: typeof BoardCard.Type) =>
      Effect.gen(function* () {
        if (card.intakeItemId === null) return { card, intakeItem: null, origin: null, events: [] };
        const items = yield* itemById({ id: card.intakeItemId });
        const stored = (yield* originById({ id: card.intakeItemId }))[0];
        const origin =
          stored?.sourceType != null && stored.externalId != null
            ? { sourceType: stored.sourceType, externalId: stored.externalId }
            : null;
        const events = yield* eventsForItem({ id: card.intakeItemId });
        return { card, intakeItem: items[0] ?? null, origin, events };
      });

    const listBoard = (routedTo: string | undefined) =>
      Effect.gen(function* () {
        const all = yield* cards({});
        return {
          columns: yield* columns({}),
          cards:
            routedTo === undefined ? all : all.filter((card) => card.routedTo.includes(routedTo)),
        };
      }).pipe(
        Effect.catchTags({
          SqlError: (error) =>
            Effect.fail(
              new BoardReadError({
                message: fallbackMessage(error.message, "Failed to read the Hoppy board"),
              }),
            ),
          SchemaError: (error) =>
            Effect.fail(
              new BoardReadError({
                message: fallbackMessage(error.message, "Failed to read the Hoppy board"),
              }),
            ),
        }),
      );

    const getCard = (cardId: string) =>
      Effect.gen(function* () {
        const found = (yield* cardById({ id: cardId }))[0];
        if (found === undefined) return yield* new CardNotFound({ cardId });
        return yield* detail(found);
      }).pipe(
        Effect.catchTags({
          SqlError: (error) =>
            Effect.fail(
              new BoardReadError({
                message: fallbackMessage(error.message, "Failed to read the card"),
              }),
            ),
          SchemaError: (error) =>
            Effect.fail(
              new BoardReadError({
                message: fallbackMessage(error.message, "Failed to read the card"),
              }),
            ),
        }),
      );

    const writeFailure = (fallback: string) => ({
      SqlError: (error: { readonly message: string }) =>
        Effect.fail(new BoardWriteError({ message: fallbackMessage(error.message, fallback) })),
      SchemaError: (error: { readonly message: string }) =>
        Effect.fail(new BoardWriteError({ message: fallbackMessage(error.message, fallback) })),
    });

    const insertItem = (itemId: string, intake: AcceptedIntake, status: string, at: string) => sql`
      INSERT INTO intake_item (
        id, intake_ref, kind, title, summary, intake_status, created_at, updated_at,
        origin_type, origin_id
      )
      VALUES (
        ${itemId}, ${intake.id}, ${intake.kind}, ${intake.title}, ${intake.summary},
        ${status}, ${at}, ${at}, ${intake.origin.sourceType}, ${intake.origin.externalId}
      )
    `;

    const acceptIntake = (intake: AcceptedIntake) =>
      sql
        .withTransaction(
          Effect.gen(function* () {
            if ((yield* existingCard({ id: intake.id })).length > 0) return "existing" as const;
            const at = DateTime.formatIso(yield* DateTime.now);
            const itemId = `item_${yield* random.uuidV4()}`;
            const cardId = `card_${yield* random.uuidV4()}`;
            const eventId = `evt_${yield* random.uuidV4()}`;
            const rank = rankText((yield* nextRank({}))[0]?.next ?? 1);
            yield* insertItem(itemId, intake, "new", at);
            for (const consumer of new Set(intake.routedTo)) {
              yield* sql`INSERT INTO item_route (intake_item_id, consumer) VALUES (${itemId}, ${consumer})`;
            }
            yield* sql`
              INSERT INTO board_card (id, intake_item_id, column_id, rank, title, updated_at)
              VALUES (${cardId}, ${itemId}, 'col_new', ${rank}, ${intake.title}, ${at})
            `;
            yield* sql`
              INSERT INTO intake_event (id, intake_item_id, card_id, type, actor, payload, at)
              VALUES (
                ${`evt_${yield* random.uuidV4()}`}, ${itemId}, ${cardId}, 'fetched', ${fetchedActor},
                ${JSON.stringify({ sourceType: intake.origin.sourceType, firstSeenAt: intake.firstSeenAt })}, ${at}
              )
            `;
            yield* sql`
              INSERT INTO intake_event (id, intake_item_id, card_id, type, actor, payload, at)
              VALUES (
                ${`evt_${yield* random.uuidV4()}`}, ${itemId}, ${cardId}, 'deduped', ${fetchedActor},
                ${JSON.stringify({ dedupeKey: intake.dedupeKey })}, ${at}
              )
            `;
            yield* sql`
              INSERT INTO intake_event (id, intake_item_id, card_id, type, actor, payload, at)
              VALUES (
                ${eventId}, ${itemId}, ${cardId}, 'received', ${receivedActor},
                ${JSON.stringify({ intakeRef: intake.id })}, ${at}
              )
            `;
            return "accepted" as const;
          }),
        )
        .pipe(Effect.catchTags(writeFailure("Failed to save the intake")));

    const moveCard = (request: MoveCardRequest) =>
      sql
        .withTransaction(
          Effect.gen(function* () {
            const card = (yield* cardById({ id: request.cardId }))[0];
            if (card === undefined) return yield* new CardNotFound({ cardId: request.cardId });
            const target = (yield* columnById({ id: request.columnId }))[0];
            if (target === undefined) {
              return yield* new ColumnNotFound({ columnId: request.columnId });
            }
            if (card.intakeItemId === null) {
              return yield* new IntakeItemMissing({ cardId: card.id });
            }
            const current = (yield* statusOf({ id: card.intakeItemId }))[0];
            if (current === undefined) return yield* new IntakeItemMissing({ cardId: card.id });
            const nextStatus = yield* transitionStatus(current.intakeStatus, target.mapsToStatus);
            const at = DateTime.formatIso(yield* DateTime.now);
            const rank = rankText((yield* nextRank({}))[0]?.next ?? 1);
            const eventId = `evt_${yield* random.uuidV4()}`;
            yield* sql`
              UPDATE board_card
              SET column_id = ${target.id}, rank = ${rank}, updated_at = ${at}
              WHERE id = ${card.id}
            `;
            yield* sql`
              UPDATE intake_item
              SET intake_status = ${nextStatus}, updated_at = ${at}
              WHERE id = ${card.intakeItemId}
            `;
            yield* sql`
              INSERT INTO intake_event (id, intake_item_id, card_id, type, actor, payload, at)
              VALUES (
                ${eventId}, ${card.intakeItemId}, ${card.id}, 'column_changed', ${request.actor},
                ${JSON.stringify({
                  intakeItemId: card.intakeItemId,
                  cardId: card.id,
                  fromColumnId: card.columnId,
                  toColumnId: target.id,
                  fromStatus: current.intakeStatus,
                  toStatus: nextStatus,
                })},
                ${at}
              )
            `;
            if (nextStatus === "handled") {
              yield* sql`
                INSERT INTO intake_event (id, intake_item_id, card_id, type, actor, payload, at)
                VALUES (
                  ${`evt_${yield* random.uuidV4()}`}, ${card.intakeItemId}, ${card.id},
                  'writeback_due', ${receivedActor}, ${JSON.stringify({ moveEventId: eventId })},
                  ${at}
                )
              `;
            }
            const moved = (yield* cardById({ id: card.id }))[0];
            if (moved === undefined) return yield* new CardNotFound({ cardId: card.id });
            return yield* detail(moved);
          }),
        )
        .pipe(Effect.catchTags(writeFailure("Failed to move the card")));

    return {
      listBoard,
      getCard,
      acceptIntake,
      moveCard,
    };
  }),
);
