# Hoppy

![Hoppy the kangaroo](docs/mascot.svg)

Hoppy is one intake inbox. Intake items arrive from pluggable intake sources. The intake handler dedupes them, tracks intake status, and can dispatch them to a configured duty bot. The Hoppy board is the main view: the user handles only what needs them.

FirstMate is the user's assistant in Infinitary and is not part of Hoppy.

This repository is the public skeleton: two MCP servers, shared glossary types, an Effect UI board, and the checks around them. The [v1 milestone](docs/milestones.md) is the initial target. The Gmail intake source fetches the label `Hoppy/In` into `intake.db`, and Hoppy core pulls those intakes onto the board in New. `move_card` moves a card and logs it. Moving a card to Handled queues a write-back that sets the Gmail label `Hoppy/Handled` ([ADR 0010](docs/decisions/0010-gmail-label-write-back.md)). The board's home is Infinitary, as cards and a panel over Hoppy core's MCP tools ([ADR 0009](docs/decisions/0009-infinitary-as-hoppy-ui.md)).

## Layout

| Package         | What it owns                                                           |
| --------------- | ---------------------------------------------------------------------- |
| `@hoppy/shared` | Glossary types                                                         |
| `@hoppy/core`   | Hoppy core MCP server and `core.db`                                    |
| `@hoppy/intake` | Hoppy intake MCP server, `IntakeSource`, and `intake.db`               |
| `@hoppy/ui`     | Effect UI board for development (Digest and Pipeline are placeholders) |

The UI, whether Infinitary or `@hoppy/ui`, talks only to Hoppy core. See [docs/architecture.md](docs/architecture.md) and [docs/glossary.md](docs/glossary.md).

## Develop

Requires Node.js 22.19 or newer.

```bash
pnpm install
pnpm check
```

`pnpm check` runs the formatter check, the typecheck, property tests, and a smoke test that boots both MCP servers. Copy `.env.example` to `.env` if you want file-backed databases; the default is `:memory:`.

```bash
node packages/core/dist/main.js
node packages/intake/dist/main.js
pnpm --filter @hoppy/ui dev
```

The dev page shows the board. Live board data is read by `CoreBoardClient` over MCP, which the smoke test exercises from Node. The page does not call a server. Infinitary reaches Hoppy core over stdio; see [DEVELOPMENT.md](DEVELOPMENT.md#infinitary-integration).

The board mockup, with its placeholder cards, is [docs/mockups/hoppy-kanban-mockup.html](docs/mockups/hoppy-kanban-mockup.html).

On macOS, [Hoppy tick](DEVELOPMENT.md#hoppy-tick) runs one pass with the board closed while Infinitary stays running. `bin/hoppy --help` lists the command and LaunchAgent options.

## License

Apache-2.0. See [LICENSE](LICENSE).
