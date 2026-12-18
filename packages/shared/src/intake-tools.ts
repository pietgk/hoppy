import { Schema } from "effect";
import { IntakeFailureReason, IntakeSourceType } from "./domain.ts";
import { SubscriptionQuery } from "./subscription.ts";

export const CanonicalIntake = Schema.Struct({
  id: Schema.String,
  dedupeKey: Schema.String,
  sourceId: Schema.String,
  sourceType: IntakeSourceType,
  externalId: Schema.String,
  /** The kind of the first matching subscription by consumer name, otherwise the source type. */
  kind: Schema.String,
  /** The consumers whose subscriptions matched the mail, in name order. */
  routedTo: Schema.Array(Schema.String),
  title: Schema.String,
  summary: Schema.String,
  firstSeenAt: Schema.String,
  deliveredAt: Schema.NullOr(Schema.String),
});
export type CanonicalIntake = typeof CanonicalIntake.Type;
export const IntakeList = Schema.Struct({ intakes: Schema.Array(CanonicalIntake) });
export const ListIntakesRequest = Schema.Struct({
  limit: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 }))),
  /** The subscriptions this fetch searches for. Without any, only the label is fetched. */
  subscriptions: Schema.optional(Schema.Array(SubscriptionQuery)),
});
export const GetIntakeRequest = Schema.Struct({ id: Schema.String });
export const AckIntakesRequest = Schema.Struct({
  ids: Schema.Array(Schema.String).check(Schema.isMaxLength(100)),
});
export const AckIntakesResult = Schema.Struct({ ids: Schema.Array(Schema.String) });
export const WritebackAction = Schema.Literal("mark-handled");
/**
 * `pending` also covers a request whose last attempt failed and will be tried again;
 * `failed` is final, after the attempt limit.
 */
export const WritebackStatus = Schema.Literals(["pending", "done", "failed"]);
export type WritebackStatus = typeof WritebackStatus.Type;
export const RequestWritebackRequest = Schema.Struct({
  sourceId: Schema.String,
  externalId: Schema.String,
  action: WritebackAction,
});
export const RequestWritebackResult = Schema.Struct({
  id: Schema.String,
  sourceId: Schema.String,
  externalId: Schema.String,
  action: WritebackAction,
  status: WritebackStatus,
});
export const ProcessWritebacksRequest = Schema.Struct({
  ids: Schema.Array(Schema.String).check(Schema.isMaxLength(100)),
});
/** How many pending requests one `process_writebacks` call applies, so a call stays short. */
export const writebackBatchSize = 3;
/** The result of one attempt. `error` is null when the attempt labeled the message. */
export const WritebackOutcome = Schema.Struct({
  attempt: Schema.Int,
  error: Schema.NullOr(Schema.String),
  at: Schema.String,
});
export type WritebackOutcome = typeof WritebackOutcome.Type;
export const WritebackState = Schema.Struct({
  id: Schema.String,
  status: WritebackStatus,
  attempts: Schema.Int,
  lastError: Schema.NullOr(Schema.String),
  /** Every attempt so far, oldest first, so a reply that was lost loses no outcome. */
  outcomes: Schema.Array(WritebackOutcome),
});
export type WritebackState = typeof WritebackState.Type;
export const ProcessWritebacksResult = Schema.Struct({ writebacks: Schema.Array(WritebackState) });
export class IntakeReadError extends Schema.TaggedError<IntakeReadError>()("IntakeReadError", {
  message: Schema.String,
}) {}

/**
 * An MCP tool failure reaches Hoppy core as its message text only, so a failed fetch carries
 * its reason as a fixed prefix of that text: `credentials: Gmail credentials were rejected`.
 */
export const fetchFailureMessage = (reason: IntakeFailureReason, message: string): string =>
  `${reason}: ${message}`;

/** The reason a failure text carries, or undefined for a text that is not a failed fetch. */
export const fetchFailureReason = (text: string): IntakeFailureReason | undefined =>
  IntakeFailureReason.literals.find((reason) => text.startsWith(`${reason}: `));
export class UnknownIntake extends Schema.TaggedError<UnknownIntake>()("UnknownIntake", {
  ids: Schema.Array(Schema.String),
}) {}
export class UnknownWritebackTarget extends Schema.TaggedError<UnknownWritebackTarget>()(
  "UnknownWritebackTarget",
  { sourceId: Schema.String, externalId: Schema.String },
) {}
