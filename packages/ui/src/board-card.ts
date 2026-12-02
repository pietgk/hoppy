import { BoardCard as BoardCardSchema } from "@hoppy/shared";
import { Schema } from "effect";
import { Html } from "effect/ui/html";

/** One board card on the Hoppy board. */
export const BoardCard = Html.component({
  name: "BoardCard",
  props: Schema.Struct({ card: BoardCardSchema }),
  model: Schema.Struct({}),
  message: Schema.Never,
}).make({
  init: () => ({}),
  update: ($) => $.model,
  view: (h) => h.article.class("card").children(h.strong.children(h.props.card.title)),
});
