import { Board } from "@hoppy/shared";
import { Effect, Layer, Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { CoreBoardClient, CoreBoardClientEmpty } from "./board-client.ts";
import { BoardColumn } from "./board-column.ts";
import { type HoppyLoad, initialHoppyModel, updateHoppy } from "./model.ts";

export const HoppyMessage = UiSchema.TaggedEnum({
  ShowedBoard: {},
  ShowedDigest: {},
  ShowedPipeline: {},
  BoardLoaded: { board: Board },
  BoardLoadFailed: { message: Schema.String },
});

const HoppyModelSchema = Schema.Struct({
  tab: Schema.Literals(["board", "digest", "pipeline"]),
  board: Board,
  load: Schema.Literals(["pending", "ready", "failed"]),
  error: Schema.NullOr(Schema.String),
});

const kangarooPath =
  "M38 9 L37 3 L40 8 L42 3 L42 10 Q47 13 48 17 Q46 19 42 18 Q40 21 40 24 Q44 26 45 29 L43 30 Q41 28 39 28 Q42 34 40 41 Q37 46 38 50 L46 55 L46 57 L34 57 Q31 53 30 49 Q22 52 8 58 Q18 50 25 44 Q27 34 31 27 Q34 20 36 15 Q35 11 38 9 Z";

const kangaroo = <Message>(h: Html.H<Message>, gradientId: string) =>
  h.svg
    .attr("viewBox", "0 0 64 64")
    .attr("role", "img")
    .attr("aria-label", "Hoppy the kangaroo")
    .class("roo")
    .children(
      h.defs.children(
        h.linearGradient
          .attr("id", gradientId)
          .attr("x1", "0")
          .attr("y1", "0")
          .attr("x2", "0")
          .attr("y2", "1")
          .children(
            h.stop.attr("offset", "0").attr("stop-color", "#f6b26b"),
            h.stop.attr("offset", "1").attr("stop-color", "#c8742a"),
          ),
      ),
      h.circle
        .attr("cx", "32")
        .attr("cy", "32")
        .attr("r", "31")
        .attr("fill", "#2a2350")
        .attr("stroke", "#f6b26b")
        .attr("stroke-opacity", ".45")
        .attr("stroke-width", "1.5"),
      h.path
        .attr("d", kangarooPath)
        .attr("fill", `url(#${gradientId})`)
        .attr("stroke", "#fde7cf")
        .attr("stroke-width", "1")
        .attr("stroke-linejoin", "round"),
      h.circle.attr("cx", "42.5").attr("cy", "13.5").attr("r", "1.1").attr("fill", "#1a1530"),
      h.line
        .attr("x1", "10")
        .attr("y1", "57.5")
        .attr("x2", "50")
        .attr("y2", "57.5")
        .attr("stroke", "#f6b26b")
        .attr("stroke-opacity", ".5")
        .attr("stroke-width", "1.2")
        .attr("stroke-linecap", "round"),
    );

export const HoppyTabsMessage = UiSchema.TaggedEnum({
  ShowedBoard: {},
  ShowedDigest: {},
  ShowedPipeline: {},
});

/** The tab bar. A click emits the tab the parent should show. */
export const HoppyTabs = Html.component({
  name: "HoppyTabs",
  props: Schema.Struct({
    tab: Schema.Literals(["board", "digest", "pipeline"]),
  }),
  model: Schema.Struct({}),
  message: HoppyTabsMessage,
  events: HoppyTabsMessage,
}).make({
  init: () => ({}),
  update: {
    ShowedBoard: ($) => $.emit(HoppyTabsMessage.ShowedBoard()),
    ShowedDigest: ($) => $.emit(HoppyTabsMessage.ShowedDigest()),
    ShowedPipeline: ($) => $.emit(HoppyTabsMessage.ShowedPipeline()),
  },
  view: (h) =>
    h.nav.class("tabs").children(
      h.button
        .class(h.props.tab === "board" ? "on main" : "")
        .on("click", HoppyTabsMessage.ShowedBoard())
        .children("Hoppy board"),
      h.button
        .class(h.props.tab === "digest" ? "on" : "")
        .on("click", HoppyTabsMessage.ShowedDigest())
        .children("Digest"),
      h.button
        .class(h.props.tab === "pipeline" ? "on" : "")
        .on("click", HoppyTabsMessage.ShowedPipeline())
        .children("Pipeline flow"),
    ),
});

const placeholder = (title: string, body: string) =>
  Html.component({
    name: title,
    model: Schema.Struct({}),
    message: Schema.Never,
  }).make({
    init: () => ({}),
    update: ($) => $.model,
    view: (h) =>
      h.section
        .class("placeholder")
        .children(h.h2.children(title), h.p.class("muted").children(body)),
  });

/** Digest stays a placeholder tab. */
export const Digest = placeholder(
  "Digest",
  "Placeholder. The Digest tab is out of scope for the v1 milestone.",
);

/** Pipeline flow stays a placeholder tab. */
export const PipelineFlow = placeholder(
  "Pipeline flow",
  "Placeholder. The Pipeline flow tab is out of scope for the v1 milestone.",
);

const boardViewProps = Schema.Struct({
  board: Board,
  load: Schema.Literals(["pending", "ready", "failed"]),
  error: Schema.NullOr(Schema.String),
});

/** The Hoppy board pane: loading, a fetch failure, or the board columns. */
export const HoppyBoardView = Html.component({
  name: "HoppyBoardView",
  props: boardViewProps,
  model: Schema.Struct({}),
  message: Schema.Never,
}).make({
  init: () => ({}),
  update: ($) => $.model,
  view: (h) =>
    h.section.children(
      h.div
        .class("hero")
        .children(
          kangaroo(h, "hoppy-roo-mini"),
          h.div.children(
            h.strong.children("Hoppy board"),
            h.p
              .class("muted")
              .children("Every intake by status. Clear Needs-you and the day is done."),
          ),
        ),
      h.props.load === "pending"
        ? h.p.attr("role", "status").children("Loading the Hoppy board…")
        : h.props.load === "failed"
          ? h.p
              .attr("role", "alert")
              .children(h.props.error ?? "The Hoppy board could not be loaded")
          : h.div.class("board").children(
              ...h.props.board.columns.map((column) =>
                BoardColumn(h, {
                  key: column.id,
                  props: {
                    column,
                    cards: h.props.board.cards.filter((card) => card.columnId === column.id),
                  },
                }),
              ),
            ),
    ),
});

/**
 * Asks the board client for the Hoppy board. The body returns a message, so
 * `update` stays a pure model change.
 */
class LoadBoard extends Command.Service<LoadBoard>()("@hoppy/ui/LoadBoard", {
  success: HoppyMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* CoreBoardClient;
      return () =>
        client.loadBoard().pipe(
          Effect.match({
            onSuccess: (board) => HoppyMessage.BoardLoaded({ board }),
            onFailure: (error) => HoppyMessage.BoardLoadFailed({ message: error.message }),
          }),
        );
    }),
  );
}

export { LoadBoard };

const showBoard = (load: HoppyLoad, error: string | null, board: typeof Board.Type) => ({
  board,
  load,
  error,
});

/** The board without its client, so a Play can provide a test one. */
export const HoppyBoardNoDeps = Html.component({
  name: "HoppyBoard",
  model: HoppyModelSchema,
  message: HoppyMessage,
}).make({
  init: ($) => $.set(initialHoppyModel()).run(LoadBoard.make()),
  update: {
    ShowedBoard: ($) => updateHoppy($.model, { _tag: "ShowedBoard" }),
    ShowedDigest: ($) => updateHoppy($.model, { _tag: "ShowedDigest" }),
    ShowedPipeline: ($) => updateHoppy($.model, { _tag: "ShowedPipeline" }),
    BoardLoaded: ($, { board }) => updateHoppy($.model, { _tag: "BoardLoaded", board }),
    BoardLoadFailed: ($, { message }) => updateHoppy($.model, { _tag: "BoardLoadFailed", message }),
  },
  view: (h, model) =>
    h.div.class("app").children(
      h.header
        .class("brand")
        .children(
          kangaroo(h, "hoppy-roo"),
          h.div.children(
            h.h1.children("Hoppy"),
            h.p.class("muted").children("One intake inbox. The board shows what needs the user."),
          ),
        ),
      HoppyTabs(h, {
        props: { tab: model.tab },
        onEmit: {
          ShowedBoard: () => HoppyMessage.ShowedBoard(),
          ShowedDigest: () => HoppyMessage.ShowedDigest(),
          ShowedPipeline: () => HoppyMessage.ShowedPipeline(),
        },
      }),
      model.tab === "board"
        ? HoppyBoardView(h, { props: showBoard(model.load, model.error, model.board) })
        : model.tab === "digest"
          ? Digest(h, {})
          : PipelineFlow(h, {}),
      h.section
        .class("questions")
        .children(
          h.article
            .class("question")
            .children(
              h.strong.children("Open question · Home screen"),
              h.p.children(
                "Hoppy board as home, or digest first in the morning and the board the rest of the day?",
              ),
            ),
          h.article
            .class("question")
            .children(
              h.strong.children("Open question · Job selection"),
              h.p.children("One-tap Apply / Skip on cards, or a weekly review list?"),
            ),
          h.article
            .class("question")
            .children(
              h.strong.children("Open question · Where it lives"),
              h.p.children("A page you open, the daily email digest, or both?"),
            ),
        ),
    ),
});

/** Provides the empty board client. The dev page uses this until a browser transport exists. */
export const HoppyBoard = HoppyBoardNoDeps.pipe(
  Component.provide(LoadBoard.layer.pipe(Layer.provide(CoreBoardClientEmpty))),
);
