import { Effect, Schema } from "effect";
import type { BoardColumnName, IntakeStatus } from "./domain.ts";

/**
 * Skeleton transition table for intake status.
 * Hoppy core is the server that will apply this when `move_card` is built.
 * `routed` is a status with no v1 column. Self-transitions are rejected.
 * Reopening a handled item returns it to needs-you, not to new.
 */
const allowed: Readonly<Record<IntakeStatus, ReadonlyArray<IntakeStatus>>> = {
  new: ["routed", "needs-you", "handled"],
  routed: ["needs-you", "handled"],
  "needs-you": ["new", "handled"],
  handled: ["needs-you"],
};

export class InvalidStatusTransition extends Schema.TaggedError<InvalidStatusTransition>()(
  "InvalidStatusTransition",
  {
    from: Schema.String,
    to: Schema.String,
  },
) {}

export const canTransition = (from: IntakeStatus, to: IntakeStatus): boolean =>
  allowed[from].includes(to);

export const transitionStatus = (
  from: IntakeStatus,
  to: IntakeStatus,
): Effect.Effect<IntakeStatus, InvalidStatusTransition> =>
  canTransition(from, to)
    ? Effect.succeed(to)
    : Effect.fail(new InvalidStatusTransition({ from, to }));

export const columnForStatus = (status: IntakeStatus): BoardColumnName | undefined => {
  switch (status) {
    case "new":
      return "New";
    case "needs-you":
      return "Needs-you";
    case "handled":
      return "Handled";
    case "routed":
      return undefined;
  }
};

export const statusForColumn = (column: BoardColumnName): IntakeStatus => {
  switch (column) {
    case "New":
      return "new";
    case "Needs-you":
      return "needs-you";
    case "Handled":
      return "handled";
  }
};

export const transitionColumn = (
  from: BoardColumnName,
  to: BoardColumnName,
): Effect.Effect<
  { readonly column: BoardColumnName; readonly intakeStatus: IntakeStatus },
  InvalidStatusTransition
> =>
  Effect.map(transitionStatus(statusForColumn(from), statusForColumn(to)), (intakeStatus) => ({
    column: to,
    intakeStatus,
  }));
