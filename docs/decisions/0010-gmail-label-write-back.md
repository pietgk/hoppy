# ADR 0010: Gmail label write-back

Status: accepted

## Decision

Moving a board card to Handled labels its Gmail message `Hoppy/Handled` (`GMAIL_LABEL_HANDLED`). The board column and intake status stay the source of truth ([ADR 0001](0001-routing-log-in-hoppy-core.md)); the label is a view generated from them.

Hoppy core owns the routing log, so every step is an `intake_event` in `core.db`. Hoppy intake has no event log. After `move_card`, and on a 60-second timer, core runs one pass that:

1. Finds each handled intake item with no `writeback_requested` event, reads its origin with `get_intake`, calls `request_writeback`, and logs `writeback_requested` (actor `hoppy-core`) with the queue id.
2. Calls `process_writebacks` with the ids of every request that has no `writeback_labeled` event and no final `writeback_failed` event, and logs what came back as `writeback_labeled` or `writeback_failed` (actor `hoppy-intake`). A failed attempt is logged once per attempt count.

The log is the only record core keeps of how far each item got, so a crash, a lost reply or a stopped intake leaves work that the next pass finds. Passes share one in-flight run, as pulls do ([ADR 0006](0006-intake-to-core-handoff.md)).

Hoppy intake keeps `writeback_queue` (migration `0003_writeback_progress`): `status` is `pending`, `done` or `failed`; `attempts`, `last_error` and `updated_at` record each attempt; a unique index on source, message and action makes `request_writeback` idempotent and returns the existing row. `process_writebacks` applies each pending request among the given ids through the `IntakeSource` interface (`applyWriteback`) and reports every known id. A failure is recorded on the row and is not an error of the call. After five failed attempts a request stays `failed`. Earlier log rows are never changed.

The Gmail source calls `GmailClient.addLabel`: it finds the label by name, creates it if the mailbox has none, then adds it to the message with `messages.modify`, which succeeds when the message already has the label. This needs the OAuth scope `gmail.modify`; one refresh token carries both `gmail.readonly` and `gmail.modify`.

Moving a card out of Handled does not remove the label, and moving it back does not queue a second request. Treating a manual label change as a correction is not part of v1.

## Why

Core cannot write `intake.db` and intake cannot write `core.db` ([ADR 0002](0002-one-sqlite-database-per-server.md)), so the two meet over MCP and each logs its own part. Deriving the pending work from the log needs no second queue in core and survives every crash point. Fetch and dedupe steps are evidenced by the `raw_intake` and `canonical_intake` rows in `intake.db` and by the `received` event; they have no event of their own.
