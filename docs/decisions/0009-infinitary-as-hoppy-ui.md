# ADR 0009: Infinitary is Hoppy's UI

Status: accepted

Amends [ADR 0003](0003-v1-milestone.md) (the v1 UI step).

## Decision

Hoppy's board lives inside Infinitary, not on a browser page. Hoppy core is added to Infinitary as an MCP integration. A Hoppy panel shows the board, and cards on Infinitary's main stack raise the intake items that need the user. The browser transport and three-column page planned in issue 5 are out of v1.

Hoppy core stays the only link to the board. The panel and cards call its MCP tools (`list_board`, `get_card`, `move_card`) through the integration. They do not import `@hoppy/core` or `@hoppy/intake`, and they do not open SQLite ([AGENTS.md](../../AGENTS.md)).

Infinitary runs a tool marked read-only without asking and asks first for every other tool. Hoppy core therefore marks `list_board` and `get_card` read-only and `move_card` as a change (not read-only, not destructive: a move changes only the board, is logged and can be moved back). A move to Handled also starts a Gmail label write-back, which moving the card back does not undo ([ADR 0010](0010-gmail-label-write-back.md)). The mark is the `Tool.Readonly` annotation, sent as `readOnlyHint`.

The Effect UI board in `@hoppy/ui` stays as a development surface and mockup. It gets no further v1 work.

## Why

The user already works in Infinitary's cards. A card that asks for a decision is the same idea as a board card that needs the user, so Hoppy borrows that surface instead of building a second one. Marking reads as read-only means opening the board never prompts.

## Consequences

- Issue 5 leaves the v1 milestone. A later pull request can add a local browser transport if it is wanted.
- The Hoppy panel and the rule for which intake items raise cards are separate work, after this change merges.
- Write-back of the `Hoppy/Handled` label is unchanged and stays in v1.
