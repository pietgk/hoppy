import { Schema } from "effect";

/** Pluggable origin kind. LinkedIn, job sites, and Tabby are named here and out of scope for v1. */
export const IntakeSourceType = Schema.Literals(["gmail", "linkedin", "jobsite", "tabby"]);
export type IntakeSourceType = typeof IntakeSourceType.Type;

/** Where an intake item stands in being handled. */
export const IntakeStatus = Schema.Literals(["new", "routed", "handled", "needs-you"]);
export type IntakeStatus = typeof IntakeStatus.Type;

/** v1 Hoppy board columns. */
export const BoardColumnName = Schema.Literals(["New", "Needs-you", "Handled"]);
export type BoardColumnName = typeof BoardColumnName.Type;

/** Stored record for an intake source. The pluggable contract lives in Hoppy intake. */
export const IntakeSource = Schema.Struct({
  id: Schema.String,
  type: IntakeSourceType,
  enabled: Schema.Boolean,
});
export type IntakeSource = typeof IntakeSource.Type;

/** A raw item arriving from an outside source, once Hoppy core has accepted it. */
export const IntakeItem = Schema.Struct({
  id: Schema.String,
  intakeRef: Schema.String,
  kind: Schema.String,
  title: Schema.String,
  summary: Schema.String,
  intakeStatus: IntakeStatus,
  createdAt: Schema.String,
  updatedAt: Schema.String,
});
export type IntakeItem = typeof IntakeItem.Type;

/**
 * Where an intake item came from: the source type and the id the source gives it, which for
 * Gmail is the message id. A reader with access to the source can open the whole item with it.
 */
export const IntakeOrigin = Schema.Struct({
  sourceType: Schema.String,
  externalId: Schema.String,
});
export type IntakeOrigin = typeof IntakeOrigin.Type;

/** The column a board card sits in. */
export const BoardColumn = Schema.Struct({
  id: Schema.String,
  name: BoardColumnName,
  sortOrder: Schema.Number,
  mapsToStatus: IntakeStatus,
});
export type BoardColumn = typeof BoardColumn.Type;

/**
 * The `kind` of mail from a job-alert sender (ADR 0014). A subscription (ADR 0016) names the
 * kind its cards get, and `job-alert` is its default; items stored before subscriptions keep it.
 * Every other item's kind is its source type.
 */
export const jobAlertKind = "job-alert";

/**
 * An item on the Hoppy board. `kind` is the kind of its intake item, or `card` for a standalone
 * card. `routedTo` names the consumers whose subscriptions matched it, in name order, and is
 * empty for an unrouted card.
 */
export const BoardCard = Schema.Struct({
  id: Schema.String,
  intakeItemId: Schema.NullOr(Schema.String),
  kind: Schema.String,
  routedTo: Schema.Array(Schema.String),
  columnId: Schema.String,
  rank: Schema.String,
  title: Schema.String,
  updatedAt: Schema.String,
});
export type BoardCard = typeof BoardCard.Type;

/** The Hoppy board: columns plus the cards on them. */
export const Board = Schema.Struct({
  columns: Schema.Array(BoardColumn),
  cards: Schema.Array(BoardCard),
});
export type Board = typeof Board.Type;

/** Why one fetch from the source failed. Names the cause only, never message content. */
export const IntakeFailureReason = Schema.Literals([
  "credentials",
  "access",
  "rate-limit",
  "persist",
]);
export type IntakeFailureReason = typeof IntakeFailureReason.Type;

/**
 * What Hoppy core knows of its last intake pull: when a fetch last worked and, if the latest
 * one failed, why and since when. It holds no mail words. `failure` is null while the latest
 * fetch is good or none has run yet.
 */
export const IntakeHealth = Schema.Struct({
  lastGoodFetchAt: Schema.NullOr(Schema.String),
  failure: Schema.NullOr(
    Schema.Struct({
      reason: IntakeFailureReason,
      since: Schema.String,
    }),
  ),
});
export type IntakeHealth = typeof IntakeHealth.Type;

/** What `list_board` answers: the board plus how the last intake pull went. */
export const BoardRead = Schema.Struct({ ...Board.fields, intake: IntakeHealth });
export type BoardRead = typeof BoardRead.Type;

/** An agent that does the work for a dispatched intake item. */
export const DutyBot = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  mcpEndpoint: Schema.String,
  enabled: Schema.Boolean,
});
export type DutyBot = typeof DutyBot.Type;

/** One row of the append-only routing log kept by Hoppy core. */
export const IntakeEvent = Schema.Struct({
  id: Schema.String,
  intakeItemId: Schema.NullOr(Schema.String),
  cardId: Schema.NullOr(Schema.String),
  type: Schema.String,
  actor: Schema.String,
  payload: Schema.String,
  at: Schema.String,
});
export type IntakeEvent = typeof IntakeEvent.Type;

/** A rule that routes an intake item to a duty bot. Dispatch itself is out of scope for v1. */
export const DispatchRule = Schema.Struct({
  id: Schema.String,
  match: Schema.String,
  dutyBotId: Schema.String,
  priority: Schema.Number,
});
export type DispatchRule = typeof DispatchRule.Type;

/** The three columns the v1 board ships with. */
export const v1BoardColumns: ReadonlyArray<BoardColumn> = [
  { id: "col_new", name: "New", sortOrder: 0, mapsToStatus: "new" },
  { id: "col_needs_you", name: "Needs-you", sortOrder: 1, mapsToStatus: "needs-you" },
  { id: "col_handled", name: "Handled", sortOrder: 2, mapsToStatus: "handled" },
];

export const emptyV1Board: Board = {
  columns: v1BoardColumns,
  cards: [],
};
