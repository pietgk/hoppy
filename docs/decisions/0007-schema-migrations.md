# ADR 0007: Schema migrations per database

Status: accepted

## Decision

Hoppy core migrates `core.db`. Hoppy intake migrates `intake.db`. Each server uses `SqliteMigrator` from `@effect/sql-sqlite-node`, the Node SQLite adapter for the Effect SQL `Migrator` (`effect/sql/Migrator`), on the sqlite-node client that server already opens.

Migrations are effects in that server's record, keyed `<id>_<name>`, and applied in id order. The migrator records applied ids in `effect_sql_migrations` in the same database. A startup that finds an id already recorded skips that migration.

`0001_initial` is the schema and seeds this repository created on every startup before migrations: the v1 board columns in Hoppy core, and the Gmail intake source row in Hoppy intake. It uses `CREATE TABLE IF NOT EXISTS` and `INSERT OR IGNORE` so a skeleton-era database, created before `effect_sql_migrations` existed, records version 1 and keeps its rows. That migration is frozen. Any later schema change is a new migration, starting at `0002`, and is never an edit to `0001_initial`. A change to `raw_intake`, such as the one in PR #8, is that next migration.

How to add the next migration is in [DEVELOPMENT.md](../../DEVELOPMENT.md).

## Why

`CREATE TABLE IF NOT EXISTS` leaves an existing table unchanged. A file-backed database that holds rows needs each later schema change to run once, in order.

The runner is `SqliteMigrator` from `@effect/sql-sqlite-node`, the adapter for `effect/sql/Migrator`. It fits the pinned Effect 4.1 stack ([ADR 0004](0004-stack-choices.md)) and the sqlite-node client both servers already open, and it records applied ids in `effect_sql_migrations`. A `PRAGMA user_version` list was the fallback if that migrator had not fit this stack. Each server keeps the migrations for its own database ([ADR 0002](0002-one-sqlite-database-per-server.md)).
