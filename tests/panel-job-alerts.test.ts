import assert from "node:assert/strict";
import { describe, it } from "vitest";
import { newItemsToRaise, newJobAlerts, parseBoard } from "../infinitary/hoppy/model.ts";

// Intent (plan question 4, ADR 0014): by default a job alert raises no stack card and shows as
// a count on the rail; every other New item keeps its card.

const column = (id: string, name: string) => ({ id, name });
const card = (id: string, columnId: string, title: string, kind?: string) => ({
  id,
  columnId,
  title,
  ...(kind === undefined ? {} : { kind }),
});
const answer = (cards: ReadonlyArray<object>) =>
  JSON.stringify({
    columns: [column("col_new", "New"), column("col_needs_you", "Needs-you")],
    cards,
  });

describe("job alerts in the Hoppy panel", () => {
  it("raises a stack card for an ordinary New item and none for a job alert", () => {
    const board = parseBoard(
      answer([
        card("card_a", "col_new", "Application received — Example Co", "gmail"),
        card("card_b", "col_new", "3 new roles at Example Co", "job-alert"),
        card("card_c", "col_needs_you", "Roles you saved at Example Co", "job-alert"),
      ]),
    );
    assert.ok(board);
    assert.deepStrictEqual(
      newItemsToRaise(board).map((item) => item.id),
      ["card_a"],
    );
    // Only New alerts are counted: one already moved to Needs-you is not waiting on the rail.
    assert.equal(newJobAlerts(board), 1);
  });

  it("still raises every New item when the board has no kind, as from an older core", () => {
    const board = parseBoard(
      answer([
        card("card_a", "col_new", "Application received — Example Co"),
        card("card_b", "col_new", "Second note — Example Co"),
      ]),
    );
    assert.ok(board);
    assert.equal(newItemsToRaise(board).length, 2);
    assert.equal(newJobAlerts(board), 0);
  });
});
