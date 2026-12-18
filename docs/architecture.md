# Architecture

```mermaid
flowchart LR
    UI["Infinitary panel and cards (ADR 0009)\nEffect UI board for development\nHuman-in-the-loop"]
    CORE["Hoppy core (MCP server)\nlogic · state · cards · columns · intake status\ncore.db (SQLite)"]
    INTAKE["Hoppy intake (MCP server)\nIntakeSource interface\nGmail labels · LinkedIn · job sites · Tabby · new source\nintake.db (SQLite)"]
    BOTS["Duty bots (MCP clients)\napplylin · Research bot · Calendar bot · Future duty bot"]
    CL["Other MCP clients (LLMs, tools)"]
    FM["FirstMate (outside Hoppy)"]
    AGENT["launchd"] -->|hoppy tick| CORE
    CORE -->|optional card ID dispatch| BOT["Local duty bot"]
    UI <-- "only link" --> CORE
    CORE <-- "pull undelivered · ack · write-back" --> INTAKE
    BOTS <-- "cards · status" --> CORE
    BOTS <-- "fetch · search sources" --> INTAKE
    CL <--> CORE
```

Rules: the UI talks only to Hoppy core. Only Hoppy core touches core.db; only Hoppy intake touches intake.db; no cross-database foreign keys, they reference each other by ID via MCP. Intake sources are registered only through Hoppy intake's IntakeSource interface / the handler. FirstMate has no connection to either server.

Hoppy core runs one in-flight pull, every 60 seconds and in the background when `list_board` runs. `list_board` reads `core.db` and does not wait for that pull. The pull canonicalizes each raw intake whose `canonical_id` is null, returns undelivered canonical intakes (`list_new_intakes`, limit 100), and Hoppy core upserts an intake item by `intake_ref`: one transaction saves the item, its card in New and the `fetched`, `deduped` and `received` events ([ADR 0010](decisions/0010-gmail-label-write-back.md)). It acknowledges with `ack_intakes` only after that commit. See [ADR 0006](decisions/0006-intake-to-core-handoff.md).

Hoppy intake applies a queued write-back through `IntakeSource.applyWriteback`; the Gmail source adds a label with `messages.modify`. Hoppy core's MCP tools are `list_board`, `get_card`, `move_card`, `get_settings` and, for subscriptions, `list_subscriptions`, `subscribe` and `unsubscribe` ([ADR 0016](decisions/0016-subscriptions.md)). `list_board` also answers `intake`, core's in-memory record of its last pull (time of the last good fetch and the typed failure reason; [ADR 0013](decisions/0013-intake-health-in-core.md)). `move_card` takes a card id, a column id and an actor label. It saves the new column, the intake status and one `column_changed` event together, or changes nothing. A move to Handled also writes a `writeback_due` event in that transaction.

An optional [Hoppy tick](decisions/0011-hoppy-tick.md) signals the running Hoppy core integration through a private socket. A listening rule keeps it active while Infinitary runs. A full quit pauses work because only the app can supply the Gmail server keys. Only the tick dispatches to a configured local duty bot.

## Databases

```mermaid
flowchart TB
    subgraph coreDb ["core.db · Hoppy core"]
      intake_item["intake_item"]
      board_column["board_column"]
      board_card["board_card"]
      intake_event["intake_event"]
    end
    subgraph intakeDb ["intake.db · Hoppy intake"]
      intake_source["intake_source"]
      fetch_cursor["fetch_cursor"]
      raw_intake["raw_intake"]
      canonical_intake["canonical_intake"]
      writeback_queue["writeback_queue"]
      writeback_attempt["writeback_attempt"]
    end
    coreDb -.->|"ids over MCP, no foreign keys"| intakeDb
```

`core.db` holds intake items, board columns, board cards, and the append-only intake event log. `intake.db` holds intake sources, fetch cursors, raw intakes, canonical intakes, the write-back queue and each write-back attempt's outcome. `canonical_intake.delivered_at` stays null until Hoppy core acknowledges the id. A raw intake with `canonical_id` null is waiting to become a canonical intake. Hoppy intake migration `0002_raw_intake_identity` adds `raw_intake.fetched_cursor`, `UNIQUE (source_id, external_id)`, `raw_intake.canonical_id`, and `canonical_intake.delivered_at`, and drops `intake_link`. Hoppy intake migration `0003_writeback_progress` adds `attempts`, `last_error` and `updated_at` to `writeback_queue`, a `writeback_attempt` table for each attempt's outcome, and a unique index on source, message and action. `0001_initial` is frozen ([ADR 0007](decisions/0007-schema-migrations.md)). Hoppy core migration `0002_intake_ref_unique` makes `intake_item.intake_ref` unique and drops `duty_bot`, `dispatch_rule` and `intake_item.duty_bot`; `duty_bot` and `dispatch_rule` are not in the v1 schema. Hoppy core migration `0003_writeback_keys` adds the generated columns `due_event_id` and `writeback_id` to `intake_event`, indexed for the write-back runner. See [ADR 0002](decisions/0002-one-sqlite-database-per-server.md) and [ADR 0006](decisions/0006-intake-to-core-handoff.md).

Gmail labels are a view generated from Hoppy core, not the source of truth. See [ADR 0001](decisions/0001-routing-log-in-hoppy-core.md).

## Packages

| Package         | Role                                                                                         |
| --------------- | -------------------------------------------------------------------------------------------- |
| `@hoppy/shared` | Glossary types and the pure intake-status / board-column transition table                    |
| `@hoppy/core`   | Hoppy core MCP server. The only package that opens `core.db`                                 |
| `@hoppy/intake` | Hoppy intake MCP server, `IntakeSource`, and dedupe. The only package that opens `intake.db` |
| `@hoppy/ui`     | Effect UI board. Its data layer calls Hoppy core and does not import the other servers       |

`@hoppy/shared` exports `IntakeSource` as the stored record (`id`, `type`, `enabled`). `@hoppy/intake` exports `IntakeSource` as the pluggable interface (`fetchNew`). New sources are added by implementing that interface and registering them in Hoppy intake, next to the Gmail intake source.

The Gmail intake source fetches the label `Hoppy/In` (or `GMAIL_LABEL_IN`) through a `GmailClient` service and writes `raw_intake` plus `fetch_cursor`. The cursor is the Gmail history id. See [ADR 0005](decisions/0005-gmail-fetch-cursor.md). Persisted dedupe into `canonical_intake`, linked by `raw_intake.canonical_id`, follows that fetch ([ADR 0006](decisions/0006-intake-to-core-handoff.md)). For each subscription core passes it, the same fetch also searches for the subscription's senders' recent mail and tags it with the consumer and kind ([ADR 0014](decisions/0014-job-alerts-on-the-board.md), [ADR 0016](decisions/0016-subscriptions.md)).
