# ADR 0004: Stack choices

Status: accepted

Versions below are the ones pinned for this skeleton. Bump them in a later pull request when a dependency needs it.

## Decision

| Choice          | What we use                                                                | Why                                                                                                               |
| --------------- | -------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Package manager | pnpm 12 workspaces                                                         | Current, strict `node_modules`, `workspace:` and catalog pins                                                     |
| Language        | TypeScript 5.9, strict, project references, `tsc -b`                       | Stable compiler line. `strict`, `exactOptionalPropertyTypes`, and `noUncheckedIndexedAccess` are on               |
| Runtime         | Node.js 22.19 or newer                                                     | `@effect/platform-node` requires 22.19. `@effect/sql-sqlite-node` uses `node:sqlite`                              |
| Effect          | `effect` 4.1                                                               | Services, layers, Schema, and typed errors in one library                                                         |
| SQLite          | `@effect/sql-sqlite-node` on `node:sqlite`                                 | Official Effect driver. No native addon to compile                                                                |
| MCP             | `McpServer` and `McpClient` from `effect/ai`, stdio, protocol `2025-11-25` | Same Schema types as the rest of the code. The client speaks one protocol revision and does not negotiate         |
| UI              | `@effect/ui` (public preview, commit `dec1ca9`), Vite 8 dev page           | Elm-style components: model, message, update, view. Not on npm yet, so the snapshot URL is pinned                 |
| Tests           | Vitest 5 and `@effect/vitest` `it.prop`                                    | Effect's `Arbitrary` module. Effect 4 no longer bridges fast-check; `it.prop` is the maintained property-test API |
| Format and lint | Biome 2                                                                    | One tool for both, current, and fast enough for CI                                                                |
| Secret scan     | gitleaks, pre-commit hook and `gitleaks/gitleaks-action@v3`                | Same scanner locally and in CI                                                                                    |

Packages are `@hoppy/shared`, `@hoppy/core`, `@hoppy/intake`, and `@hoppy/ui`. They are `private` until a publish decision exists. The repository itself is public.

## Left open

- `@effect/ui` is a public preview. Move to the npm release when one exists, and keep the commit pin until then.
- The browser page mounts the board with an empty v1 board. `CoreBoardClient` reads Hoppy core over stdio from Node (covered by the smoke test). A browser transport is not wired yet.
- `get_intake`, `request_writeback`, `ack_intakes`, `move_card`, and `get_card` are not registered yet. `list_board` and `list_new_intakes` are. `ack_intakes` is the acknowledgement in [ADR 0006](0006-intake-to-core-handoff.md).
- The intake-status transition table in `@hoppy/shared` is the skeleton rule the property tests lock. Revisit it when `move_card` is implemented. It is not a separate product decision.
- Digest and Pipeline are placeholder tabs. The v1 board is three columns (New, Needs-you, Handled). The mockup's extra columns are exploratory.
