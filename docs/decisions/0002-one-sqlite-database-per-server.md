# ADR 0002: One SQLite database per server

Status: accepted

Amended by [ADR 0006](0006-intake-to-core-handoff.md). The v1 `intake_item` row has a unique `intake_ref` and no `duty_bot` column. `duty_bot` and `dispatch_rule` are not v1 tables. Hoppy intake migration `0002_raw_intake_identity` ([ADR 0005](0005-gmail-fetch-cursor.md), [ADR 0007](0007-schema-migrations.md)) adds `raw_intake.fetched_cursor`, `UNIQUE (source_id, external_id)`, `raw_intake.canonical_id`, and `canonical_intake.delivered_at`, and drops `intake_link`. `0001_initial` is not edited.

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
- `raw_intake`: id (surrogate), source_id, external_id, payload (JSON), fetched_at, fetched_cursor, canonical_id (null until canonicalized). `UNIQUE (source_id, external_id)`
- `canonical_intake`: id, dedupe_key, first_seen_at, delivered_at (null until acknowledged)
- `writeback_queue`: id, source_id, external_id, action, status, attempts, last_error, updated_at (unique on source, message and action), plus `writeback_attempt` for each attempt's outcome. Amended by [ADR 0010](0010-gmail-label-write-back.md).

## Why

Each MCP server owns its state. A shared database would let one server reach into the other's tables. Ids over MCP keep that boundary explicit.
