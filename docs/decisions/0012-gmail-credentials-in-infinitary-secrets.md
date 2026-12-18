# ADR 0012: Gmail credentials live in Infinitary's Secrets

Status: accepted

Amended by [ADR 0015](0015-hoppy-settings-as-arguments.md): only the three Gmail keys stay `NAME=value` words on the line; Hoppy's other settings are arguments.

Builds on [ADR 0009](0009-infinitary-as-hoppy-ui.md) (Hoppy core as an Infinitary integration) and [ADR 0008](0008-effect-conventions.md) (configuration through Effect `Config`).

## Decision

When Infinitary runs Hoppy, the Gmail client id, client secret and refresh token (`GMAIL_CLIENT_ID`, `GMAIL_CLIENT_SECRET`, `GMAIL_REFRESH_TOKEN`) are `NAME=value` words on the hoppy integration's line. Infinitary keeps each one as a hidden secret for that integration, saves the line with a reference in its place, and puts the values in Hoppy core's environment each time it starts the program. Core passes its environment to the Hoppy intake child it starts. The values are not in `.env`.

Hoppy reads them only through `GmailConfig` in Hoppy intake, which reads the environment through Effect `Config`. Hoppy has no reader of its own for Infinitary's store, because Infinitary hands values only to the programs it starts.

`pnpm gmail:auth` copies a new token to the clipboard as the word to paste into the integration's line. It clears the clipboard after 90 seconds if the clipboard still holds the token. It takes the client id and secret from the environment, then from `.env`, and otherwise asks for them on the terminal without echoing the secret. `pnpm gmail:auth --write-env` keeps the earlier behavior of writing the token into `.env` through a private temporary file, for runs outside Infinitary.

## Why

A refresh token with `gmail.modify` can read and relabel the whole mailbox. In `.env` it is a plain file that any program running as the user can read, that backups copy, and that is easy to paste by mistake. Infinitary already keeps an integration's keys out of its saved settings and out of reach of the agents it runs. It also lists them in one place where the user can see and replace them.

## Consequences

- Only the user can write or change the values, through Edit command on the integration's row in Infinitary's settings. No agent or script sees them.
- Hoppy started any other way, such as from a terminal, gets no Gmail credentials from Infinitary. It needs the three variables from another source, or it records a missing-credentials fetch failure. A [Hoppy tick](0011-hoppy-tick.md) starts no Hoppy of its own; it signals the integration Infinitary started, so it pauses while Infinitary is quit.
- Revoking a token at Google revokes the access the account gave the app. Every refresh token from that grant stops working, including the one on the integration's line, so a new sign-in follows a revocation.
- An OAuth app in Google's Testing publishing status gets refresh tokens that expire after seven days, so a new sign-in is needed that often until the app is published.
