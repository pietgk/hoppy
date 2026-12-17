# ADR 0003: v1 milestone

Status: accepted

Amended by [ADR 0009](0009-infinitary-as-hoppy-ui.md): the v1 UI step is the board in Infinitary, not an Effect UI browser page.

## Decision

v1 is the smallest end-to-end slice, and it is the initial target for this repository:

one Gmail label (for example `Hoppy/In`) → Hoppy intake (fetch cursor, dedupe by message id) → Hoppy core (intake item + board card in "New") → Effect UI three-column board (New, Needs-you, Handled) → moving a card (UI or MCP `move_card`) persists across restart → moving to Handled sets Gmail label `Hoppy/Handled` via the write-back queue → every step in `intake_event`.

MCP tools v1: intake `list_new_intakes`, `get_intake`, `request_writeback`, `process_writebacks` (added by [ADR 0010](0010-gmail-label-write-back.md)), `ack_intakes`; core `list_board`, `move_card`, `get_card`.

Hoppy core pulls undelivered canonical intakes and acknowledges them by id. See [ADR 0006](0006-intake-to-core-handoff.md).

## Out of scope for v1

- LinkedIn, job sites, and Tabby sources
- Intake dispatch to duty bots, dispatch rules, and the Ledger link
- Duty bots calling Hoppy intake
- Digest and Pipeline tabs, beyond placeholders
- The full tag and label set
- Custom columns and multiple boards
- Human-in-the-loop actions beyond moving a card
- Multi-user, auth beyond one Gmail account, hosting, and notifications
- FirstMate

## Next

Intake dispatch to applylin, plus the LinkedIn intake source.

Amended by [ADR 0014](0014-job-alerts-on-the-board.md): LinkedIn and job-site alerts arrive as mail from the user's job-alert senders, tagged `job-alert` through the Gmail source, and a crewmate started each morning by an Infinitary rule takes them on from the board. A separate LinkedIn intake source is not planned.
