# ADR 0005: Gmail fetch cursor

Status: accepted

Amended by [ADR 0014](0014-job-alerts-on-the-board.md): the fetch also searches for mail from job-alert senders and dedupes by message id. Amended by [ADR 0008](0008-effect-conventions.md). Gmail settings are Effect `Config`. The label is read when the intake source layer is built. A successful access token is cached in memory. Tests use a scripted `HttpClient`.

## Decision

The Gmail intake source reads messages for one label through a `GmailClient` service. `GmailConfig` reads `GMAIL_CLIENT_ID`, `GMAIL_CLIENT_SECRET`, and `GMAIL_REFRESH_TOKEN` with `Config.Redacted`, and exchanges them for an access token when the cache is empty. The live layer calls the Gmail API. Tests supply config with `ConfigProvider.fromEnvRecord` and a scripted `HttpClient`. `pnpm check` does not open a network connection and does not need those variables.

`GMAIL_LABEL_IN` (default `Hoppy/In`) is read when the intake source layer is built, which is when Hoppy intake starts. A blank value uses the default. It is not read again on each fetch. Credentials are read when an access token is requested. A successful token is cached for 45 minutes and is not stored. A failed exchange is not cached. `intake_source.config` stays `{}`.

`fetch_cursor.cursor` for this intake source is the mailbox `historyId`. The first fetch lists messages with the label and stores the profile `historyId` taken before that list. A later fetch calls `users.history.list` with that id and with `labelId` set to the resolved label, and does not replay earlier messages. When Gmail returns 404 for that history id, the fetch lists the label again, stores the new profile `historyId`, and writes `last_error` with the fixed note `Gmail history cursor expired; listed the label again`. The client does not follow redirects.

Each new message becomes one `raw_intake` row. `external_id` is the Gmail message id. The payload keeps only the message id, thread id, history id, label, subject, from, snippet, and internal date. The profile address, access token, and refresh token are not stored. The row id is a surrogate (`raw_` plus a random id). `fetched_cursor` records the cursor of the fetch that first stored the row (`none` when the fetch had no cursor). `UNIQUE (source_id, external_id)` keeps one raw row per message. A later fetch that sees the same message, including a full listing after an expired history id, inserts nothing and does not return that message as new. `fetchNew` returns only the rows `INSERT ... ON CONFLICT DO NOTHING RETURNING` actually inserted. Persisted dedupe follows this fetch: Hoppy intake writes `canonical_intake` and sets `raw_intake.canonical_id` ([ADR 0006](0006-intake-to-core-handoff.md)). `intake_link` is not in v1. That dedupe sees at most one raw row per Gmail message id.

A `messages.get` response of 404 is skipped. The rest of the fetch still completes and the cursor still advances.

Missing or blank credentials, and a token or Gmail response of 400 or 401, fail with `GmailCredentialsError`. A 403 fails with `GmailCredentialsError` unless the error reason is `rateLimitExceeded` or `userRateLimitExceeded`. Those quota 403s, HTTP 429, and HTTP 5xx fail with `GmailRateLimited`. `retryAfter` is the Retry-After delay in seconds, or null when the header is absent. Each request times out after 10 seconds, and a timeout is the same error with `retryAfter` null. They are retried up to three times with exponential backoff from 1 second, with jitter, waiting at least `retryAfter` when it is set and at most 60 seconds. Auth failures are not retried. After the retries are used up, the last `GmailRateLimited` is returned. Every credential, access, and rate-limit failure writes `last_error` with a fixed sentence. Credential values are not logged and are not copied into that sentence.

## Why

Gmail's history id is the supported way to resume a mailbox without listing it again. An expired id is a normal Gmail response after enough time, so the fetch has to list the label again instead of failing on every later run. A unique key on the source and the message id keeps that relist from inserting a second raw row. Skipping a deleted message lets the cursor move past it. Quota and server errors are temporary, and they are not the same failure as a rejected token.
