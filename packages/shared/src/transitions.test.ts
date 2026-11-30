import assert from "node:assert/strict";
import { it } from "@effect/vitest";
import {
  BoardColumnName,
  canTransition,
  columnForStatus,
  IntakeStatus,
  type InvalidStatusTransition,
  statusForColumn,
  transitionColumn,
  transitionStatus,
} from "@hoppy/shared";
import { Effect, type Result, Schema } from "effect";

it.prop(
  "status transitions follow the table",
  { from: IntakeStatus, to: IntakeStatus },
  ({ from, to }) => {
    const outcome = Effect.runSync(Effect.result(transitionStatus(from, to)));
    if (canTransition(from, to)) {
      return outcome._tag === "Success" && outcome.success === to;
    }
    return outcome._tag === "Failure";
  },
);

it.prop("a status does not transition to itself", { status: IntakeStatus }, ({ status }) => {
  assert.equal(canTransition(status, status), false);
  const outcome = Effect.runSync(Effect.result(transitionStatus(status, status)));
  return outcome._tag === "Failure";
});

it.prop(
  "v1 columns round-trip through intake status",
  { column: BoardColumnName },
  ({ column }) => {
    const status = statusForColumn(column);
    return columnForStatus(status) === column;
  },
);

it.prop(
  "routed has no v1 column and the other statuses do",
  { status: IntakeStatus },
  ({ status }) => {
    const column = columnForStatus(status);
    if (status === "routed") {
      return column === undefined;
    }
    return column !== undefined && statusForColumn(column) === status;
  },
);

it.prop(
  "successful column moves keep status aligned with the column",
  { moves: Schema.Array(BoardColumnName) },
  ({ moves }) => {
    let column: typeof BoardColumnName.Type = "New";
    let status: typeof IntakeStatus.Type = "new";
    for (const next of moves) {
      const outcome: Result.Result<
        {
          readonly column: typeof BoardColumnName.Type;
          readonly intakeStatus: typeof IntakeStatus.Type;
        },
        InvalidStatusTransition
      > = Effect.runSync(Effect.result(transitionColumn(column, next)));
      if (outcome._tag === "Success") {
        column = outcome.success.column;
        status = outcome.success.intakeStatus;
      }
      if (statusForColumn(column) !== status) {
        return false;
      }
      if (columnForStatus(status) !== column) {
        return false;
      }
    }
    return true;
  },
);
