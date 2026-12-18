import assert from "node:assert/strict";
import { describe, it } from "vitest";
import {
  newItemsToRaise,
  newJobAlerts,
  parseBoard,
  parseSettings,
  railSummary,
} from "../infinitary/hoppy/model.ts";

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
    // The rail counts the alert apart from the New item that raised a card.
    assert.deepStrictEqual(railSummary(board), [
      { text: "1 new", strong: true },
      { text: "1 needs you" },
      { text: "1 job alert" },
    ]);
  });

  it("summarizes only job alerts as a count, and a Gmail failure as the warning", () => {
    const alertsOnly = parseBoard(
      answer([
        card("card_a", "col_new", "3 new roles at Example Co", "job-alert"),
        card("card_b", "col_new", "2 new roles at Example Co", "job-alert"),
      ]),
    );
    assert.ok(alertsOnly);
    assert.deepStrictEqual(railSummary(alertsOnly), [{ text: "2 job alerts" }]);
    assert.equal(railSummary({ ...alertsOnly, cards: [] }), null);
    const failing = {
      ...alertsOnly,
      intake: { lastGoodFetchAt: null, failure: { reason: "credentials" as const, since: "t" } },
    };
    assert.deepStrictEqual(railSummary(failing), [
      { line: "Can't read Gmail", lead: "Hoppy", tone: "warn" },
    ]);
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

// Intent (HOPP-39 part 1): the Settings card lists each setting with where it came from, and a
// Gmail key by name only.
describe("settings in the Hoppy panel", () => {
  it("reads get_settings' answer and keeps no key value", () => {
    const settings = parseSettings(
      JSON.stringify({
        settings: [
          { name: "label in", flag: "--label-in", value: "Jobs/In", source: "argument" },
          { name: "duty bot", flag: "--duty-bot", value: "", source: "default" },
        ],
        gmailKeys: [{ name: "GMAIL_CLIENT_ID", present: true }],
      }),
    );
    assert.deepStrictEqual(settings?.settings[0], {
      name: "label in",
      flag: "--label-in",
      value: "Jobs/In",
      source: "argument",
    });
    assert.deepStrictEqual(settings?.gmailKeys, [{ name: "GMAIL_CLIENT_ID", present: true }]);
  });

  it("is not a settings answer when the fields are missing", () => {
    assert.equal(parseSettings("{}"), null);
    assert.equal(parseSettings("not json"), null);
  });
});
