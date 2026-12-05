import { Schema } from "effect";
import { IntakeSourceType } from "./domain.ts";

export const CanonicalIntake = Schema.Struct({
  id: Schema.String,
  dedupeKey: Schema.String,
  sourceId: Schema.String,
  sourceType: IntakeSourceType,
  externalId: Schema.String,
  title: Schema.String,
  summary: Schema.String,
  firstSeenAt: Schema.String,
  deliveredAt: Schema.NullOr(Schema.String),
});
export type CanonicalIntake = typeof CanonicalIntake.Type;
export const IntakeList = Schema.Struct({ intakes: Schema.Array(CanonicalIntake) });
export const ListIntakesRequest = Schema.Struct({
  limit: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 }))),
});
export const GetIntakeRequest = Schema.Struct({ id: Schema.String });
export const AckIntakesRequest = Schema.Struct({
  ids: Schema.Array(Schema.String).check(Schema.isMaxLength(100)),
});
export const AckIntakesResult = Schema.Struct({ ids: Schema.Array(Schema.String) });
export const WritebackAction = Schema.Literal("mark-handled");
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
  status: Schema.Literal("pending"),
});
export class IntakeReadError extends Schema.TaggedError<IntakeReadError>()("IntakeReadError", {
  message: Schema.String,
}) {}
export class UnknownIntake extends Schema.TaggedError<UnknownIntake>()("UnknownIntake", {
  ids: Schema.Array(Schema.String),
}) {}
export class UnknownWritebackTarget extends Schema.TaggedError<UnknownWritebackTarget>()(
  "UnknownWritebackTarget",
  { sourceId: Schema.String, externalId: Schema.String },
) {}
