# ADR 0005: Gmail fetch cursor

Status: accepted

## Decision

The Gmail intake source reads messages for one label (`GMAIL_LABEL_IN`, default `Hoppy/In`) through a `GmailClient` service. The live layer exchanges `GMAIL_CLIENT_ID`, `GMAIL_CLIENT_SECRET`, and `GMAIL_REFRESH_TOKEN` for an access token and calls the Gmail API. Tests provide an in-memory layer. `pnpm check` does not open a network connection and does not need those variables.

`fetch_cursor.cursor` for this intake source is the mailbox `historyId`. The first fetch lists messages with the label and stores the profile `historyId` taken before that list. A later fetch calls `users.history.list` from that id and does not replay earlier messages. An unknown or expired history id fails with a typed error, leaves the cursor where it was, and writes `last_error`. The client does not follow redirects.

Each fetched message becomes one `raw_intake` row. `external_id` is the Gmail message id. The payload keeps only the message id, thread id, history id, label, subject, from, snippet, and internal date. The profile address, access token, and refresh token are not stored. The row id is `raw_<source id>_<message id>_<cursor>`, where a missing cursor uses `none`. A second fetch with the same cursor inserts nothing new. A later fetch with a different cursor may insert another raw row for the same message id. Persisted dedupe into `canonical_intake` and `intake_link` is a later change.

Missing or blank credentials, and a token endpoint response of 400, 401, or 403, fail with `GmailCredentialsError`. The failure text is a fixed sentence. Credential values are not logged and are not written to `fetch_cursor`.

The label is read from the environment on each fetch. `intake_source.config` stays `{}`.

## Why

Gmail's history id is the supported way to resume a mailbox without listing it again. A deterministic raw row id makes a retry of the same cursor safe without forbidding a later raw row, which the persisted-dedupe work still needs. Keeping Gmail behind a service means the intake source can be tested without a mailbox or a token.
