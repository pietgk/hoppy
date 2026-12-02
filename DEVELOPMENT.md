# Development

We build Hoppy in small pull requests. Each one should be reviewable on its own and leave the main branch green.

## Glossary first

Names come from [docs/glossary.md](docs/glossary.md). If a change needs a term that is not listed, add it to the glossary in the same pull request, then use that name in code. Do not invent a parallel word for the same idea.

## Decisions

Accepted decisions are ADRs in [docs/decisions](docs/decisions). Chat is not the record. If a pull request depends on a new decision, add the ADR in that pull request.

## Schema migrations

Hoppy core owns the migrations for `core.db`. Hoppy intake owns the migrations for `intake.db`. Each server migrates only its own database. The decision is [ADR 0007](docs/decisions/0007-schema-migrations.md).

`SqliteMigrator` from `@effect/sql-sqlite-node` runs the Effect SQL `Migrator` (`effect/sql/Migrator`) on the sqlite-node client. Applied ids are stored in `effect_sql_migrations` in that database. A later startup skips ids that are already recorded.

`0001_initial` in `packages/core/src/db.ts` and `packages/intake/src/db.ts` is the schema and seeds that previously ran on every startup: the v1 board columns in Hoppy core, and the Gmail intake source row in Hoppy intake. A fresh database still ends with that schema and those seeds. `0001_initial` uses `CREATE TABLE IF NOT EXISTS` for skeleton-era databases and stays as it is. A later schema change is the next id.

To add a migration:

1. Open the migration record in the server that owns the database (`coreMigrations` or `intakeMigrations`).
2. Add the next key, `"0002_short_name"`. The number is the id. The text after the underscore is the name. Ids are applied in order and are not reused.
3. Set the value to an Effect that uses `SqlClient` and changes the schema (a new table, a new column, or a backfill). The migrator runs it once, in a transaction.
4. Leave the other server's record unchanged. The next schema change is a new id, `0002_...`, including a change to a table `0001_initial` already creates. `0001_initial` is not edited.

## Backlog and review

Issues are the backlog. The user reviews and merges. Do not merge your own pull request as part of opening it.

## Initial target

The [v1 milestone](docs/milestones.md) is the initial target. Work toward that slice. Leave the v1 out-of-scope list out of scope unless an ADR changes it.

## Checks

```bash
pnpm install
pnpm check
```

`pnpm check` formats nothing; it runs Biome, the TypeScript build, the test typecheck, and Vitest (property tests and the MCP smoke test). `pnpm format` writes Biome fixes.

`pnpm install` sets a pre-commit hook that runs gitleaks. Install gitleaks first or the hook will refuse the commit. CI runs the same secret scan.
