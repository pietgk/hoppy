# ADR 0006: Intake-to-core handoff

Status: accepted

## Decision

Hoppy core pulls from Hoppy intake. v1 uses both triggers. `list_board` pulls before it reads `core.db`. A running Hoppy core also pulls every 60 seconds. The interval is a fixed constant. A failed pull does not fail `list_board`; the board still returns the rows already stored.

Delivery is at least once, through an outbox on Hoppy intake. Each canonical intake has one delivery state: `canonical_intake.delivered_at` is null until Hoppy core acknowledges that id. `list_new_intakes` fetches from each enabled intake source, stores new canonical intakes with `delivered_at` null, and advances that intake source's fetch cursor in the same commit. It then returns every canonical intake that is still undelivered. The pull has no client cursor. A lost response, or a crash before the acknowledgement, leaves the rows undelivered, so the next pull returns them again. A fetch error does not advance the fetch cursor. The Gmail cursor value stays [ADR 0005](0005-gmail-fetch-cursor.md).

Hoppy core acknowledges with `ack_intakes`, passing canonical intake ids. That sets `delivered_at`. An id that is already delivered succeeds and changes nothing. An unknown id is a typed error. Hoppy core calls `ack_intakes` only after the intake item and the board card have committed.

Hoppy core upserts by `intake_ref`, the canonical intake id, unique on `intake_item`. The first delivery inserts the intake item at intake status `new`, a board card in the New board column, and one `intake_event` of type `received` with actor `hoppy-core`. A redelivery does not change the intake item, the board card, the intake status, or the log, including when the board card has already left New. It acknowledges again.

`intake_link` is not in v1. Many raw intakes point at one canonical intake through `raw_intake.canonical_id`. `duty_bot`, `dispatch_rule`, and `intake_item.duty_bot` are not in the v1 schema. Intake dispatch stays out of scope ([ADR 0003](0003-v1-milestone.md)). The skeleton still creates the dropped tables; the Hoppy intake and Hoppy core issues remove them. This decision does not change code.

This amends the table lists in [ADR 0002](0002-one-sqlite-database-per-server.md), adds actor `hoppy-core` for the received event ([ADR 0001](0001-routing-log-in-hoppy-core.md)), and adds `ack_intakes` to the v1 tools ([ADR 0003](0003-v1-milestone.md)).

## Why

`list_new_intakes` fetches, advances the fetch cursor, and returns that batch. If the MCP response is lost, or Hoppy core crashes before it writes, those intake items are never new again. A delivery timestamp on the canonical intake is independent of the fetch cursor. At-least-once delivery plus an insert-if-absent on `intake_ref` makes a repeat harmless. With one consumer, the pull is the undelivered set. A client-held `after` cursor would be a second piece of state that can move ahead of the committed intake item. v1 is one Gmail label, and intake dispatch is a later milestone, so `intake_link`, `duty_bot`, and `dispatch_rule` stay out of the v1 schema.
