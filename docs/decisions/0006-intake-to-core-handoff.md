# ADR 0006: Intake-to-core handoff

Status: accepted

## Decision

Hoppy core pulls from Hoppy intake. v1 uses both triggers, and they share one in-flight pull. The 60-second timer and `list_board` both request that pull. A request that finds a pull already running leaves that pull running. The interval is a fixed constant.

`list_board` reads `core.db` and returns that board. It starts the shared pull in the background and does not await it, so a Gmail fetch and its retries cannot block the read. A pull failure stays on that pull. Intake items from a finished pull show up on the next `list_board`.

Delivery is at least once. `canonical_intake.delivered_at` is null until Hoppy core acknowledges that id. The Gmail intake source commits each raw intake and the fetch cursor in its own transaction ([ADR 0005](0005-gmail-fetch-cursor.md)). Canonicalization does not read what `fetchNew` returns. `raw_intake.canonical_id IS NULL` is the work queue: Hoppy intake reads those rows, writes the canonical intake, and sets `canonical_id`. A crash after the raw row is stored and before that update leaves the row in the queue, and the next pull canonicalizes it. `UNIQUE (source_id, external_id)` means that next fetch inserts nothing for the same message.

`list_new_intakes` runs that canonicalization, then returns undelivered canonical intakes up to a `limit` (default 100), oldest `first_seen_at` first. There is no client cursor. A lost response, or a crash before the acknowledgement, leaves those rows undelivered.

Hoppy core acknowledges with `ack_intakes` only after the intake item and the board card have committed. An id that is already delivered succeeds and changes nothing. An unknown id is a typed error.

Hoppy core upserts by `intake_ref`, the canonical intake id, unique on `intake_item`. The first delivery inserts the intake item at intake status `new`, a board card in the New board column, and one `intake_event` of type `received` with actor `hoppy-core`. A redelivery leaves the intake item, the board card, the intake status, and the log as they are, including when the board card has already left New.

`intake_link` is not in v1. `raw_intake.canonical_id` points a raw intake at its canonical intake. `duty_bot`, `dispatch_rule`, and `intake_item.duty_bot` are not in the v1 schema. Intake dispatch stays out of scope ([ADR 0003](0003-v1-milestone.md)).

`raw_intake.canonical_id`, `canonical_intake.delivered_at`, and dropping `intake_link` land in Hoppy intake migration `0002`, under [ADR 0007](0007-schema-migrations.md) ([PR #10](https://github.com/pietgk/hoppy/pull/10)). They are not edits to `0001_initial`. This decision does not change code.

This supersedes the `intake_link` sentence in [ADR 0005](0005-gmail-fetch-cursor.md) ("persisted dedupe into `canonical_intake` and `intake_link` is a later change"). Persisted dedupe still follows the Gmail fetch, into `canonical_intake` with `raw_intake.canonical_id`. PR #8 rewords ADR 0005.

This adds actor `hoppy-core` for the received event ([ADR 0001](0001-routing-log-in-hoppy-core.md)) and `ack_intakes` to the v1 tools ([ADR 0003](0003-v1-milestone.md)). The target table lists stay in [ADR 0002](0002-one-sqlite-database-per-server.md).

## Why

The fetch cursor moves when the raw row is stored, in a transaction that does not write the canonical intake. A later step that trusted `fetchNew`'s return value would miss a raw row left behind by a crash, because the next fetch inserts nothing for that message. The null `canonical_id` queue still has the row. At-least-once delivery plus an insert-if-absent on `intake_ref` makes a repeat pull harmless. One shared pull keeps the timer and `list_board` from fetching Gmail twice at once. `list_board` returns the board already stored, because a Gmail retry must not sit on that read. A limit of 100 keeps one response bounded. v1 is one Gmail label, and intake dispatch is a later milestone, so `intake_link`, `duty_bot`, and `dispatch_rule` stay out of the v1 schema.
