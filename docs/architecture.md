# Architecture

```mermaid
flowchart LR
    UI["Effect UI (MVU)\nHoppy board MAIN · Digest · Pipeline flow\nHuman-in-the-loop"]
    CORE["Hoppy core (MCP server)\nlogic · state · cards · columns · intake status\ncore.db (SQLite)"]
    INTAKE["Hoppy intake (MCP server)\nIntakeSource interface\nGmail labels · LinkedIn · job sites · Tabby · new source\nintake.db (SQLite)"]
    BOTS["Duty bots (MCP clients)\napplylin · Research bot · Calendar bot · Future duty bot"]
    CL["Other MCP clients (LLMs, tools)"]
    FM["FirstMate (separate lane)"]
    UI <-- "only link" --> CORE
    CORE <-- "pull intake items · request label write-back" --> INTAKE
    BOTS <-- "cards · status" --> CORE
    BOTS <-- "fetch · search sources" --> INTAKE
    CL <--> CORE
```

Rules: the UI talks only to Hoppy core. Only Hoppy core touches core.db; only Hoppy intake touches intake.db; no cross-database foreign keys, they reference each other by ID via MCP. Intake sources are registered only through Hoppy intake's IntakeSource interface / the handler. FirstMate has no connection to either server.

## Databases

```mermaid
flowchart TB
    subgraph coreDb ["core.db · Hoppy core"]
      intake_item["intake_item"]
      board_column["board_column"]
      board_card["board_card"]
      intake_event["intake_event"]
      duty_bot["duty_bot"]
      dispatch_rule["dispatch_rule"]
    end
    subgraph intakeDb ["intake.db · Hoppy intake"]
      intake_source["intake_source"]
      fetch_cursor["fetch_cursor"]
      raw_intake["raw_intake"]
      canonical_intake["canonical_intake"]
      intake_link["intake_link"]
      writeback_queue["writeback_queue"]
    end
    coreDb -.->|"ids over MCP, no foreign keys"| intakeDb
```

`core.db` holds intake items, board columns, board cards, the append-only intake event log, duty bots, and dispatch rules. `intake.db` holds intake sources, fetch cursors, raw intakes, canonical intakes, links from raw to canonical, and the write-back queue. See [ADR 0002](decisions/0002-one-sqlite-database-per-server.md).

Gmail labels are a view generated from Hoppy core, not the source of truth. See [ADR 0001](decisions/0001-routing-log-in-hoppy-core.md).

## Packages

| Package         | Role                                                                                         |
| --------------- | -------------------------------------------------------------------------------------------- |
| `@hoppy/shared` | Glossary types and the pure intake-status / board-column transition table                    |
| `@hoppy/core`   | Hoppy core MCP server. The only package that opens `core.db`                                 |
| `@hoppy/intake` | Hoppy intake MCP server, `IntakeSource`, and dedupe. The only package that opens `intake.db` |
| `@hoppy/ui`     | Effect UI board. Its data layer calls Hoppy core and does not import the other servers       |

`@hoppy/shared` exports `IntakeSource` as the stored record (`id`, `type`, `enabled`). `@hoppy/intake` exports `IntakeSource` as the pluggable interface (`fetchNew`). New sources are added by implementing that interface and registering them next to the Gmail stub.
