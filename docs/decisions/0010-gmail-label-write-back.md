# ADR 0010: Gmail label write-back

Status: accepted

Amends [ADR 0006](0006-intake-to-core-handoff.md): accepting an intake now logs `fetched` and `deduped` before `received`. Also amends [ADR 0002](0002-one-sqlite-database-per-server.md) (queue schema), [ADR 0003](0003-v1-milestone.md) and [ADR 0004](0004-stack-choices.md) (tool lists).

## Decision

Moving a board card to Handled labels its Gmail message `Hoppy/Handled` (`GMAIL_LABEL_HANDLED`). The board column and intake status stay the source of truth ([ADR 0001](0001-routing-log-in-hoppy-core.md)); the label is a view generated from them.

Hoppy core owns the routing log, so every step is an `intake_event` in `core.db`. Hoppy intake has no event log. When core accepts an intake it logs `fetched` and `deduped` (actor `hoppy-intake`, with the source type, first-seen time and dedupe key from `list_new_intakes`) and then `received` ([ADR 0006](0006-intake-to-core-handoff.md)). A move to Handled writes `column_changed` and, in the same transaction, `writeback_due`. What is owed is that move, not wherever the card is later, so a card reopened before its request is made is still labeled, and a card handled before this decision has no `writeback_due` and is left alone.

After `move_card`, and on a 60-second timer, core runs one pass that:

1. For each `writeback_due` without a matching request, reads the origin with `get_intake`, calls `request_writeback`, and logs `writeback_requested` (actor `hoppy-core`) with the queue id and the due event id.
2. Calls `process_writebacks`, at most three ids per call, for every request with no `writeback_labeled` event and no final `writeback_failed` event, and logs each attempt the reply lists that the log lacks, as `writeback_labeled` or `writeback_failed` (actor `hoppy-intake`).

The log is the only record core keeps of how far each move got, so a crash, a lost reply or a stopped intake leaves work that the next pass finds. Passes share one in-flight run, as pulls do. Core migration `0003_writeback_keys` adds generated columns `due_event_id` and `writeback_id` to `intake_event`, with indexes, so a pass finds requests and attempts by key and does not scan the growing log. Pull and write-back share one connection to intake: starting it is serialized, and a transport failure or timeout closes only the connection it used, and a tool's own error, a missing tool or a reply that fails its schema leaves it open.

Hoppy intake keeps `writeback_queue` (migration `0003_writeback_progress`): `status` is `pending`, `done` or `failed`; `attempts`, `last_error` and `updated_at` describe the latest attempt, and `writeback_attempt` keeps every attempt's outcome so a lost reply cannot erase one. A unique index on source, message and action makes `request_writeback` idempotent and returns the existing row. `process_writebacks` applies up to three pending requests among the given ids through the `IntakeSource` interface (`applyWriteback`), each limited to eight seconds so a call ends inside core's 30-second limit, and reports every known id with its attempts. A failure, including a timeout, is recorded and is not an error of the call. After five failed attempts a request stays `failed`. Earlier log rows are never changed.

The Gmail source calls `GmailClient.addLabel`: it finds the label by name, creates it if the mailbox has none, then adds it to the message with `messages.modify`, which succeeds when the message already has the label. This needs the OAuth scope `gmail.modify`; one refresh token carries both `gmail.readonly` and `gmail.modify`.

Moving a card out of Handled does not remove the label. Moving it back to Handled asks again, and intake returns the request it already holds. Treating a manual label change as a correction is not part of v1.

## Why

Core cannot write `intake.db` and intake cannot write `core.db` ([ADR 0002](0002-one-sqlite-database-per-server.md)), so the two meet over MCP and each logs its own part. Deriving the pending work from the log needs no second queue in core and survives every crash point.
