import { UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Board } from "@hoppy/shared";
import { Schema } from "effect";
import { initialHoppyModel, updateHoppy } from "./model.ts";

export const HoppyMessage = UiSchema.TaggedEnum({
  ShowedBoard: {},
  ShowedDigest: {},
  ShowedPipeline: {},
});

const HoppyModelSchema = Schema.Struct({
  tab: Schema.Literals(["board", "digest", "pipeline"]),
  board: Board,
});

const kangarooPath =
  "M38 9 L37 3 L40 8 L42 3 L42 10 Q47 13 48 17 Q46 19 42 18 Q40 21 40 24 Q44 26 45 29 L43 30 Q41 28 39 28 Q42 34 40 41 Q37 46 38 50 L46 55 L46 57 L34 57 Q31 53 30 49 Q22 52 8 58 Q18 50 25 44 Q27 34 31 27 Q34 20 36 15 Q35 11 38 9 Z";

const kangaroo = (h: Html.H<typeof HoppyMessage.Type>, gradientId: string) =>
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

const columnClass = (name: string): string => {
  if (name === "Needs-you") return "column needs";
  if (name === "Handled") return "column handled";
  return "column new";
};

export const HoppyBoard = Html.component({
  name: "HoppyBoard",
  model: HoppyModelSchema,
  message: HoppyMessage,
}).make({
  init: () => initialHoppyModel(),
  update: ($, message) => {
    switch (message._tag) {
      case "ShowedBoard":
        return updateHoppy($.model, { _tag: "ShowedBoard" });
      case "ShowedDigest":
        return updateHoppy($.model, { _tag: "ShowedDigest" });
      case "ShowedPipeline":
        return updateHoppy($.model, { _tag: "ShowedPipeline" });
    }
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
      h.nav.class("tabs").children(
        h.button
          .class(model.tab === "board" ? "on main" : "")
          .on("click", HoppyMessage.ShowedBoard())
          .children("Hoppy board"),
        h.button
          .class(model.tab === "digest" ? "on" : "")
          .on("click", HoppyMessage.ShowedDigest())
          .children("Digest"),
        h.button
          .class(model.tab === "pipeline" ? "on" : "")
          .on("click", HoppyMessage.ShowedPipeline())
          .children("Pipeline flow"),
      ),
      model.tab === "board"
        ? h.section.children(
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
            h.div.class("board").children(
              ...model.board.columns.map((column) => {
                const cards = model.board.cards.filter((card) => card.columnId === column.id);
                return h.div
                  .class(columnClass(column.name))
                  .children(
                    h.h2.children(column.name, h.span.children(String(cards.length))),
                    cards.length === 0
                      ? h.p.class("muted").children("Nothing here")
                      : h.div.children(
                          ...cards.map((card) =>
                            h.article.class("card").children(h.strong.children(card.title)),
                          ),
                        ),
                  );
              }),
            ),
          )
        : model.tab === "digest"
          ? h.section
              .class("placeholder")
              .children(
                h.h2.children("Digest"),
                h.p
                  .class("muted")
                  .children("Placeholder. The Digest tab is out of scope for the v1 milestone."),
              )
          : h.section
              .class("placeholder")
              .children(
                h.h2.children("Pipeline flow"),
                h.p
                  .class("muted")
                  .children(
                    "Placeholder. The Pipeline flow tab is out of scope for the v1 milestone.",
                  ),
              ),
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
