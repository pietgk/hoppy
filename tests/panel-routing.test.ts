import assert from "node:assert/strict";
import { describe, it } from "vitest";
import {
  newItemsToRaise,
  newRouted,
  parseBoard,
  parseSettings,
  parseSubscriptions,
  railSummary,
} from "../infinitary/hoppy/model.ts";

// Intent (ADR 0016, HOPP-29 choice): a card routed to a consumer raises no stack card and shows
// on the rail as a count for that consumer; every other New item keeps its card.

const column = (id: string, name: string) => ({ id, name });
const card = (id: string, columnId: string, title: string, routedTo?: ReadonlyArray<string>) => ({
  id,
  columnId,
  title,
  kind: "gmail",
  ...(routedTo === undefined ? {} : { routedTo }),
});
const answer = (cards: ReadonlyArray<object>) =>
  JSON.stringify({
    columns: [column("col_new", "New"), column("col_needs_you", "Needs-you")],
    cards,
  });

describe("routed cards in the Hoppy panel", () => {
  it("raises a stack card for an unrouted New item and none for a routed one", () => {
    const board = parseBoard(
      answer([
        card("card_a", "col_new", "Application received — Example Co", []),
        card("card_b", "col_new", "3 new roles at Example Co", ["applylin"]),
        card("card_c", "col_needs_you", "Roles you saved at Example Co", ["applylin"]),
      ]),
    );
    assert.ok(board);
    assert.deepStrictEqual(
      newItemsToRaise(board).map((item) => item.id),
      ["card_a"],
    );
    // Only New cards are counted: one already moved to Needs-you is not waiting on the rail.
    assert.deepStrictEqual(newRouted(board), [{ consumer: "applylin", count: 1 }]);
    assert.deepStrictEqual(railSummary(board), [
      { text: "1 new", strong: true },
      { text: "1 needs you" },
      { text: "1 for applylin" },
    ]);
  });

  it("counts routed cards per consumer, by name, a card routed to two counting for both", () => {
    const board = parseBoard(
      answer([
        card("card_a", "col_new", "3 new roles at Example Co", ["zeta", "applylin"]),
        card("card_b", "col_new", "2 new roles at Example Co", ["applylin"]),
      ]),
    );
    assert.ok(board);
    assert.deepStrictEqual(railSummary(board), [
      { text: "2 for applylin" },
      { text: "1 for zeta" },
    ]);
    assert.equal(railSummary({ ...board, cards: [] }), null);
    const failing = {
      ...board,
      intake: { lastGoodFetchAt: null, failure: { reason: "credentials" as const, since: "t" } },
    };
    assert.deepStrictEqual(railSummary(failing), [
      { line: "Can't read Gmail", lead: "Hoppy", tone: "warn" },
    ]);
  });

  it("still raises every New item when the board has no routes, as from an older core", () => {
    const board = parseBoard(
      answer([
        card("card_a", "col_new", "Application received — Example Co"),
        card("card_b", "col_new", "Second note — Example Co"),
      ]),
    );
    assert.ok(board);
    assert.equal(newItemsToRaise(board).length, 2);
    assert.deepStrictEqual(newRouted(board), []);
  });
});

// Intent (ADR 0016): the Settings card lists each subscription.
describe("subscriptions in the Hoppy panel", () => {
  it("reads list_subscriptions' answer", () => {
    assert.deepStrictEqual(
      parseSubscriptions(
        JSON.stringify({
          subscriptions: [
            {
              consumer: "applylin",
              senders: ["alerts@example.com", "example.org"],
              days: 3,
              kind: "job-alert",
              updatedAt: "2024-01-01T00:00:00.000Z",
            },
          ],
        }),
      ),
      [
        {
          consumer: "applylin",
          senders: ["alerts@example.com", "example.org"],
          days: 3,
          kind: "job-alert",
        },
      ],
    );
    assert.equal(parseSubscriptions("{}"), null);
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
