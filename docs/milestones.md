# Milestones

## v1 — initial target

The smallest end-to-end slice:

one Gmail label (for example `Hoppy/In`) → Hoppy intake (fetch cursor, dedupe by message id) → Hoppy core (intake item + board card in "New") → the board in Infinitary (New, Needs-you, Handled; [ADR 0009](decisions/0009-infinitary-as-hoppy-ui.md)) → moving a card (MCP `move_card`) persists across restart → moving to Handled sets Gmail label `Hoppy/Handled` via the write-back queue → every step in `intake_event`.

MCP tools for v1: intake `list_new_intakes`, `get_intake`, `request_writeback`, `process_writebacks`, `ack_intakes`; core `list_board`, `move_card`, `get_card`. Hoppy core pulls undelivered canonical intakes and acknowledges them ([ADR 0006](decisions/0006-intake-to-core-handoff.md)).

This repository's first pull request is the skeleton around that target. It does not implement the slice. The out-of-scope list and the accepted decision are in [ADR 0003](decisions/0003-v1-milestone.md).

## Next

Intake dispatch to applylin, plus the LinkedIn intake source.
