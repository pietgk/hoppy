import { BoardCard as BoardCardSchema, BoardColumn as BoardColumnSchema } from "@hoppy/shared";
import { Schema } from "effect";
import { Html } from "effect/ui/html";
import { BoardCard } from "./board-card.ts";

const columnClass = (name: string): string => {
  if (name === "Needs-you") return "column needs";
  if (name === "Handled") return "column handled";
  return "column new";
};

/** One board column, and the board cards sitting in it. */
export const BoardColumn = Html.component({
  name: "BoardColumn",
  props: Schema.Struct({
    column: BoardColumnSchema,
    cards: Schema.Array(BoardCardSchema),
  }),
  model: Schema.Struct({}),
  message: Schema.Never,
}).make({
  init: () => ({}),
  update: ($) => $.model,
  view: (h) =>
    h.div
      .class(columnClass(h.props.column.name))
      .children(
        h.h2.children(h.props.column.name, h.span.children(String(h.props.cards.length))),
        h.props.cards.length === 0
          ? h.p.class("muted").children("Nothing here")
          : h.div.children(
              ...h.props.cards.map((card) => BoardCard(h, { key: card.id, props: { card } })),
            ),
      ),
});
