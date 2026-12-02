# ADR 0007: Schema migrations per database

Status: accepted

## Decision

Hoppy core migrates `core.db`. Hoppy intake migrates `intake.db`. Each server uses `SqliteMigrator` from `@effect/sql-sqlite-node`, the Node SQLite adapter for the Effect SQL `Migrator` (`effect/sql/Migrator`), on the sqlite-node client that server already opens.

Migrations are effects in that server's record, keyed `<id>_<name>`, and applied in id order. The migrator records applied ids in `effect_sql_migrations` in the same database. A startup that finds an id already recorded skips that migration.

`0001_initial` is the schema and seeds this repository created on every startup before migrations: the v1 board columns in Hoppy core, and the Gmail intake source row in Hoppy intake. Those statements stay `CREATE TABLE IF NOT EXISTS` and `INSERT OR IGNORE`, so a database created by the previous startup gains an `effect_sql_migrations` row and keeps its existing rows.

How to add the next migration is in [DEVELOPMENT.md](../../DEVELOPMENT.md).

## Why

`CREATE TABLE IF NOT EXISTS` leaves an existing table unchanged. A file-backed database that holds rows needs each later schema change to run once, in order.

The runner is `SqliteMigrator` from `@effect/sql-sqlite-node`, the adapter for `effect/sql/Migrator`. It fits the pinned Effect 4.1 stack ([ADR 0004](0004-stack-choices.md)) and the sqlite-node client both servers already open, and it records applied ids in `effect_sql_migrations`. A `PRAGMA user_version` list was the fallback if that migrator had not fit this stack. Each server keeps the migrations for its own database ([ADR 0002](0002-one-sqlite-database-per-server.md)).
