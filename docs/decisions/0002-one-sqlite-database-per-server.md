# ADR 0002: One SQLite database per server

Status: accepted

Amended by [ADR 0006](0006-intake-to-core-handoff.md). The v1 `intake_item` row has a unique `intake_ref` and no `duty_bot` column. `duty_bot` and `dispatch_rule` are not v1 tables. `raw_intake.canonical_id`, `canonical_intake.delivered_at`, and dropping `intake_link` land in Hoppy intake migration `0002` under [ADR 0007](0007-schema-migrations.md) ([PR #10](https://github.com/pietgk/hoppy/pull/10)), not by editing `0001_initial`.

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
