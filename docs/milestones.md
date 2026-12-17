# Milestones

## v1 — initial target

The smallest end-to-end slice:

one Gmail label (for example `Hoppy/In`) → Hoppy intake (fetch cursor, dedupe by message id) → Hoppy core (intake item + board card in "New") → the board in Infinitary (New, Needs-you, Handled; [ADR 0009](decisions/0009-infinitary-as-hoppy-ui.md)) → moving a card (MCP `move_card`) persists across restart → moving to Handled sets Gmail label `Hoppy/Handled` via the write-back queue → every step in `intake_event`.

MCP tools for v1: intake `list_new_intakes`, `get_intake`, `request_writeback`, `process_writebacks`, `ack_intakes`; core `list_board`, `move_card`, `get_card`. Hoppy core pulls undelivered canonical intakes and acknowledges them ([ADR 0006](decisions/0006-intake-to-core-handoff.md)).

This repository's first pull request is the skeleton around that target. It does not implement the slice. The out-of-scope list and the accepted decision are in [ADR 0003](decisions/0003-v1-milestone.md).

## Next

Intake dispatch to applylin, plus the LinkedIn intake source.

## v2 — Hoppy says when it cannot read Gmail, then takes in job alerts

v1 is complete: all of its issues are closed. v2 is two parts, each merged on its own:

1. **Gmail health warning.** Hoppy core keeps the outcome of its last intake pull and `list_board` answers it as `intake`. The Hoppy panel shows a Gmail warning and one stack card with the reason and the fix ([ADR 0013](decisions/0013-intake-health-in-core.md)).
2. **Job alerts on the board.** Job-alert mail from LinkedIn and Jobgether comes onto the board tagged `job-alert`. Job alerts raise no stack card as they arrive; other New items keep theirs.

Each morning a crewmate in the job-search project turns the night's alerts into candidates the user picks on one Infinitary card. That hand-off runs outside this repository. Digest, saved links by mail, Tabby research and a pipeline view are not part of v2.
