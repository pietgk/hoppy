# ADR 0008: Effect conventions

Status: accepted

Amends [ADR 0005](0005-gmail-fetch-cursor.md). Amended by [ADR 0015](0015-hoppy-settings-as-arguments.md): Hoppy's own settings are also read from arguments, ahead of the environment.

## Decision

Hoppy intake and Hoppy core use the Effect 4.2 names for the conventions in [AGENTS.md](../../AGENTS.md) and [ADR 0004](0004-stack-choices.md).

Configuration is Effect `Config`, read from the `ConfigProvider` service. `GmailConfig` uses `Config.Redacted` for `GMAIL_CLIENT_ID`, `GMAIL_CLIENT_SECRET`, and `GMAIL_REFRESH_TOKEN`, and `Config.String` for `GMAIL_LABEL_IN` with default `Hoppy/In` and for `GMAIL_LABEL_HANDLED` with default `Hoppy/Handled`. A blank label uses that default. `DbConfig` is the database path for each server, default `:memory:`. Tests pass values with `ConfigProvider.fromEnvRecord`. Effect 4.2 has no `ConfigProvider.fromMap`; `fromEnvRecord` is the provider for an environment map. Layers do not read `process.env`.

Each server has one composition root, `runtime.ts`, launched from `main.ts`. It builds one live layer and exports one test layer. A service module does not provide another service's layer. `IntakeHandlerLive`, `BoardStoreLive`, and the MCP server layers only construct their own service.

Failures are tagged errors. `GmailHistoryExpired` and `GmailMessageNotFound` are handled with `catchTag`. Rate-limit retries use `Predicate.isTagged("GmailRateLimited")`. One `Match` maps a fetch failure to the intake source error and the `fetch_cursor.last_error` sentence. `SchemaError` and `SqlError` stay tagged until that match. There is no helper that reads `_tag` or `message` off `unknown`.

`RawIntakeRepo` runs `SqlSchema` statements. The insert is `INSERT ... ON CONFLICT DO NOTHING RETURNING` inside the fetch transaction. The known-id read that [ADR 0005](0005-gmail-fetch-cursor.md) uses to skip `messages.get` is a separate query, not a scan to decide the insert.

The Gmail HTTP client uses `HttpClient.mapRequest` for the Gmail base URL and the bearer token, `HttpClient.filterStatusOk`, and `HttpClient.timeout` of 10 seconds. Status-to-error mapping is a pure function. A successful access token is cached with `Effect.cachedWithTTL` for 45 minutes. A failed exchange is not cached. Pagination uses `Stream.paginate`. Raw intake ids come from `SecureRandom.uuidV4`. Effect 4.2 `Random` does not generate UUIDs; `SecureRandom` is that service.

Tests that share a layer use `@effect/vitest` `it.layer`. Gmail tests use a scripted `HttpClient`. They do not reimplement history or retries.

## Why

The services and schemas were already Effect-shaped. Config, composition, and errors were not, so the same policy was implemented in several places and the tests did not run the live HTTP client. One root and one match keep the next intake source on the same path. Caching the access token avoids a token round trip on every fetch without writing the token to `intake.db`.
