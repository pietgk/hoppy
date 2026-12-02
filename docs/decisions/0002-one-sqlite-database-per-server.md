# ADR 0002: One SQLite database per server

Status: accepted

Amended by [ADR 0006](0006-intake-to-core-handoff.md). v1 drops `duty_bot`, `dispatch_rule`, `intake_item.duty_bot`, and `intake_link`. `canonical_intake` gains `delivered_at`. `raw_intake` gains `canonical_id`. The skeleton still creates the dropped tables and the `duty_bot` column until the Hoppy core and Hoppy intake issues remove them.

## Decision

Hoppy core owns `core.db`. Hoppy intake owns `intake.db`. There are no cross-database foreign keys. The servers refer to each other's rows by id over MCP.

`core.db`:

- `intake_item`: id, intake_ref (canonical id from Hoppy intake, unique), kind, title, summary, intake_status, created_at, updated_at
- `board_column`: id, name, sort_order, maps_to_status
- `board_card`: id, intake_item_id (nullable), column_id, rank (sortable position), title, updated_at
- `intake_event`: id, intake_item_id, card_id, type, actor, payload, at

`intake.db`:

- `intake_source`: id, type (gmail|linkedin|jobsite|tabby), config, enabled
- `fetch_cursor`: source_id, cursor, last_fetched_at, last_error
- `raw_intake`: id, source_id, external_id, payload (JSON), fetched_at, canonical_id
- `canonical_intake`: id, dedupe_key, first_seen_at, delivered_at (null until acknowledged)
- `writeback_queue`: id, source_id, external_id, action, status

## Why

Each MCP server owns its state. A shared database would let one server reach into the other's tables. Ids over MCP keep that boundary explicit.
