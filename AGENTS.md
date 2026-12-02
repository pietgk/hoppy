# Agent rules

Hoppy is a public repository. Never commit private data: tokens, `.env` files, database files, credentials, mail, or job content. Use synthetic placeholders only. Refer to the human as "the user".

## Effect

- Model capabilities as services and layers (`Context.Service`, `Layer`).
- Failures are typed errors (`Schema.Error` or another tagged error). Do not throw.
- Use Schema at boundaries: MCP tool inputs and outputs, SQL rows, and environment-shaped data.

## Databases

- Hoppy core is the only code that opens `core.db`.
- Hoppy intake is the only code that opens `intake.db`.
- No cross-database foreign keys. The servers reference each other by id over MCP.

## Who talks to whom

- The UI talks only to Hoppy core. It does not import `@hoppy/core` or `@hoppy/intake` and it does not open SQLite.
- Intake sources are registered only through Hoppy intake's `IntakeSource` interface and the intake handler. Do not construct a source from Hoppy core or the UI.

## Pull requests

Every pull request description includes a mermaid diagram of what changed: layer wiring, data flow, or the UI tree.

## Names

Glossary terms in [docs/glossary.md](docs/glossary.md) are the names used in code (`IntakeItem`, `IntakeSource`, `IntakeStatus`, `BoardCard`, `BoardColumn`, `DutyBot`, and the rest).

`@hoppy/shared` `IntakeSource` is the stored record. `@hoppy/intake` `IntakeSource` is the pluggable interface.

A new term updates `docs/glossary.md` in the same pull request. Decisions that are accepted go in `docs/decisions/` as an ADR, not only in chat.
