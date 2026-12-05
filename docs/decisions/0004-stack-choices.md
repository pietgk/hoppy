# ADR 0004: Stack choices

Status: accepted

Versions below are the ones pinned for this skeleton. Bump them in a later pull request when a dependency needs it.

## Decision

| Choice          | What we use                                                                                | Why                                                                                                                                                                                              |
| --------------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Package manager | pnpm 12 workspaces                                                                         | Current, strict `node_modules`, `workspace:` and catalog pins                                                                                                                                    |
| Language        | TypeScript 5.9, strict, project references, `tsc -b`                                       | Stable compiler line. `strict`, `exactOptionalPropertyTypes`, and `noUncheckedIndexedAccess` are on                                                                                              |
| Runtime         | Node.js 22.19 or newer                                                                     | `@effect/platform-node` requires 22.19. `@effect/sql-sqlite-node` uses `node:sqlite`                                                                                                             |
| Effect          | `effect` 4.2                                                                               | Services, layers, Schema, and typed errors in one library. Effect UI ships in this package                                                                                                       |
| SQLite          | `@effect/sql-sqlite-node` on `node:sqlite`                                                 | Official Effect driver. No native addon to compile                                                                                                                                               |
| MCP             | `McpServer` and `McpClient` from `effect/ai`, stdio, protocol `2025-11-25`                 | Same Schema types as the rest of the code. The client speaks one protocol revision and does not negotiate                                                                                        |
| UI              | `effect/ui` and `effect/ui/html`, Vite 8 dev page, `@effect/ui-devtools` 4.2 in `vite dev` | Elm-style components: model, message, update, view. Included in `effect` 4.2. No separate `@effect/ui` package. The devtools overlay and `/__workbench` Cases page are not in a production build |
| Tests           | Vitest 5 and `@effect/vitest` `it.prop`                                                    | Effect's `Arbitrary` module. Effect 4 no longer bridges fast-check; `it.prop` is the maintained property-test API                                                                                |
| Format and lint | Biome 2                                                                                    | One tool for both, current, and fast enough for CI                                                                                                                                               |
| Secret scan     | gitleaks, pre-commit hook and `gitleaks/gitleaks-action@v3`                                | Same scanner locally and in CI                                                                                                                                                                   |

Packages are `@hoppy/shared`, `@hoppy/core`, `@hoppy/intake`, and `@hoppy/ui`. They are `private` until a publish decision exists. The repository itself is public.

The public-preview pin of `@effect/ui` at commit `dec1ca9` is retired. Effect 4.2 ships those APIs in the `effect` package as `effect/ui` and `effect/ui/html`. There is no separate `@effect/ui` npm package. That closes the open stack item tracked in issue #7.

## Left open

- The browser page mounts the Hoppy board and loads it through an empty board client. `CoreBoardClient` reads Hoppy core over stdio from Node (covered by the smoke test). A browser transport is not wired yet.
- Hoppy core registers `list_board`, `get_card`, and `move_card`. Hoppy intake registers `list_new_intakes`, `get_intake`, `request_writeback`, `process_writebacks` ([ADR 0010](0010-gmail-label-write-back.md)) and `ack_intakes`. `ack_intakes` is the acknowledgement in [ADR 0006](0006-intake-to-core-handoff.md). Hoppy core calls `list_new_intakes` and `ack_intakes` over a stdio MCP client and starts Hoppy intake on its first pull.
- `move_card` applies the intake-status transition table in `@hoppy/shared`. The caller names the actor; it is a label, not an authenticated identity.
- Digest and Pipeline are placeholder tabs. The v1 board is three columns (New, Needs-you, Handled). The mockup's extra columns are exploratory.
