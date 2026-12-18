import { type Board, type BoardCard, v1BoardColumns } from "@hoppy/shared";

const card = (id: string, columnId: string, title: string, updatedAt: string): BoardCard => ({
  id,
  intakeItemId: null,
  kind: "card",
  routedTo: [],
  columnId,
  rank: "a",
  title,
  updatedAt,
});

/** Placeholder board cards for Cases and tests. Not a mailbox. */
export const sampleBoard: Board = {
  columns: v1BoardColumns,
  cards: [
    card(
      "card_example_new",
      "col_new",
      "Application received — Example Co",
      "2026-01-15T12:00:00.000Z",
    ),
    card(
      "card_example_needs",
      "col_needs_you",
      "Question from Example Co",
      "2026-01-16T12:00:00.000Z",
    ),
    card(
      "card_example_handled",
      "col_handled",
      "Handled note — Example Co",
      "2026-01-17T12:00:00.000Z",
    ),
  ],
};

export const sampleFetchFailure = "The Hoppy board could not be loaded";
