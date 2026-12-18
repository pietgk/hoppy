# Development

We build Hoppy in small pull requests. Each one should be reviewable on its own and leave the main branch green.

## Glossary first

Names come from [docs/glossary.md](docs/glossary.md). If a change needs a term that is not listed, add it to the glossary in the same pull request, then use that name in code. Do not invent a parallel word for the same idea.

## Decisions

Accepted decisions are ADRs in [docs/decisions](docs/decisions). Chat is not the record. If a pull request depends on a new decision, add the ADR in that pull request.

Effect `Config`, composition roots, tagged errors, and the Gmail client follow [ADR 0008](docs/decisions/0008-effect-conventions.md).

## Schema migrations

Hoppy core owns the migrations for `core.db`. Hoppy intake owns the migrations for `intake.db`. Each server migrates only its own database. The decision is [ADR 0007](docs/decisions/0007-schema-migrations.md).

`SqliteMigrator` from `@effect/sql-sqlite-node` runs the Effect SQL `Migrator` (`effect/sql/Migrator`) on the sqlite-node client. Applied ids are stored in `effect_sql_migrations` in that database. A later startup skips ids that are already recorded.

`0001_initial` in `packages/core/src/db.ts` and `packages/intake/src/db.ts` is the schema and seeds that previously ran on every startup: the v1 board columns in Hoppy core, and the Gmail intake source row in Hoppy intake. A fresh database still ends with that schema and those seeds. `0001_initial` uses `CREATE TABLE IF NOT EXISTS` for skeleton-era databases and stays as it is. A later schema change is the next id.

To add a migration:

1. Open the migration record in the server that owns the database (`coreMigrations` or `intakeMigrations`).
2. Add the next unused key after the latest one in that record, for example `0004_short_name` when the latest is `0003_...`. The number is the id. The text after the underscore is the name. Ids are applied in order and are not reused.
3. Set the value to an Effect that uses `SqlClient` and changes the schema (a new table, a new column, or a backfill). The migrator runs it once, in a transaction.
4. Leave the other server's record unchanged. A change to a table `0001_initial` already creates is still a new id. `0001_initial` is not edited.

## Running core and intake

Each server has its own database file. Build first, then start Hoppy core; it starts Hoppy intake itself on its first pull and talks to it over stdio.

```bash
pnpm exec tsc -b && mkdir -p local
node --no-warnings --env-file=.env packages/core/dist/main.js --data ./local
```

`--env-file=.env` reads the local `.env` as data, never as shell code, and needs Node 20.6 or later. Hoppy's own settings are arguments after the program ([ADR 0015](docs/decisions/0015-hoppy-settings-as-arguments.md)): `--data <folder>` holds `core.db` and `intake.db`, and `--tick-dir`, `--duty-bot`, `--label-in` and `--label-handled` are described below. For each, an argument wins, then the older environment word (`HOPPY_CORE_DB_PATH`, `HOPPY_INTAKE_DB_PATH`, `HOPPY_TICK_DIR`, `HOPPY_DUTY_BOT`, `GMAIL_LABEL_IN`, `GMAIL_LABEL_HANDLED`), then the default. Core passes Hoppy intake the arguments it takes; the Gmail credentials reach it through the inherited environment, and the subscriptions it searches for come from core on each pull. An unknown or mistyped argument stops startup. With Infinitary the Gmail credentials are not in `.env` (see Infinitary integration), so a run like this one fetches no mail and records a missing-credentials fetch failure, unless the three credential variables are in its environment. `HOPPY_INTAKE_ENTRY` overrides the path to Hoppy intake's built `main.js`. A database setting left unset means an in-memory database that is gone on restart. Stop and start core with the same `--data` to keep the board: a restart redelivers any intake whose acknowledgement was lost and creates no duplicate card.

## Infinitary integration

Infinitary is Hoppy's UI ([ADR 0009](docs/decisions/0009-infinitary-as-hoppy-ui.md)). Add Hoppy core in Infinitary as an MCP integration whose command is the built server, with file-backed databases so the board survives restarts. Infinitary starts the program from your home folder, so every path in the line is absolute. Build, then print the line for this checkout instead of typing the paths:

```bash
pnpm exec tsc -b
pnpm --silent infinitary:line
```

It prints one line to paste into Infinitary. It uses this checkout's paths and its `local` folder for the databases, and creates that folder. On a Mac with the checkout in `~/hoppy` the line is:

```text
node --no-warnings /Users/you/hoppy/packages/core/dist/main.js --data /Users/you/hoppy/local
```

Hoppy's settings are arguments after the program, which Infinitary shows as written and Edit command changes like any text; it keeps each `NAME=value` word as a hidden secret and cannot remove one. A line that still has `HOPPY_CORE_DB_PATH=` and `HOPPY_INTAKE_DB_PATH=` words keeps working, and an argument wins over such a word, so the line moves to arguments the next time you edit it. The Settings card in the Hoppy panel (header button) and the read-only `get_settings` tool list each setting with where it came from: `argument`, `line word` or `default`. They name the three Gmail keys and whether each is set, never a value.

`pnpm --silent infinitary:line <folder>` prints the `--data` folder you name. To keep the databases in another folder, name it: `pnpm --silent infinitary:line ~/hoppy-data`. The script prints nothing until the build exists, and it quotes a path that has a space. If you type the line yourself, check each path with `ls`: macOS home folders are under `/Users`, and a line that names `/User/you/...` stops with `MODULE_NOT_FOUND` because Node cannot find `main.js`.

The Gmail credentials live in Infinitary's Secrets, not in `.env` ([ADR 0012](docs/decisions/0012-gmail-credentials-in-infinitary-secrets.md)). Put them on the same line, before `node`: `GMAIL_CLIENT_ID=<client id> GMAIL_CLIENT_SECRET=<client secret> GMAIL_REFRESH_TOKEN=<refresh token>`. Infinitary keeps each `NAME=value` word as a hidden secret for this integration, saves the line with a reference in place of the value, and hands the values to Hoppy core's environment each time it starts the program. Settings → Secrets lists them as kept for the integration. To change one, open Edit command from the integration's row in Settings → Integrations and write the new word; the other keys stay as they are. Core starts Hoppy intake itself and passes it that environment; set `HOPPY_INTAKE_ENTRY` only to override the intake `main.js`. Hoppy reads the values only through `GmailConfig` in Hoppy intake, which reads that environment.

Infinitary hands the values only to a program it starts, and only while it runs. Hoppy started any other way, such as from a terminal, gets no Gmail credentials from Infinitary. A [Hoppy tick](#hoppy-tick) starts no Hoppy of its own: it signals the integration Infinitary started, which already has them.

When Hoppy core or Hoppy intake stops while starting, its last stderr line names the server and the reason, which Infinitary shows after "The program stopped before it answered". A database path in a folder that does not exist ends with `Hoppy core stopped: Failed to open database: unable to open database file`. Stdout carries only MCP messages.

Infinitary runs a tool marked read-only without asking and asks before any other. `list_board`, `get_card`, `get_settings` and `list_subscriptions` are read-only; `move_card`, `subscribe` and `unsubscribe` are changes and ask. `list_board` also answers `intake`: `lastGoodFetchAt` and, while the latest fetch fails, `failure` with a `reason` (`credentials`, `access`, `rate-limit` or `persist`) and `since` ([ADR 0013](docs/decisions/0013-intake-health-in-core.md)). It holds no mail words and is forgotten on restart. The Hoppy panel shows it as a warning: the rail line reads "Hoppy: Can't read Gmail" in warn tone, the panel gets a Gmail row, and one stack card (`gmail-warning`) names the reason, since when and the fix, such as Edit command on the `hoppy` integration for the client secret or a new token from `pnpm gmail:auth`. A good fetch clears the line and closes the card.

Infinitary stops the program after 5 idle minutes, and the next call starts it again on the same database files.

## Hoppy tick

The optional macOS job works with the board closed **while Infinitary is running**. Quitting the app stops its integration. The job cannot read Infinitary Secrets and never falls back to a file. Missed work resumes from the saved cursor and write-back log after the app and integration restart.

1. In a stable checkout, run `pnpm exec tsc -b` and add `bin` to your PATH (`export PATH="$PWD/bin:$PATH"`). Keep this checkout and Node executable in place. Regenerate the job if either moves.
2. Keep the existing file-backed database paths and Gmail server keys in the Hoppy integration. Add `--tick-dir /Users/you/.hoppy` after `main.js` in its command, replacing the example with the absolute path under your home folder. (An older `HOPPY_TICK_DIR=` word before `node` still works.) Core creates this directory with mode 0700. Use a short path: the full socket path must fit in 103 bytes. This setting replaces both internal timers with the local listener; board-triggered pulls and write-back still work.
3. Refresh the integration and enable an Automation rule listening for Hoppy's **A resource changed** event. Its subscription to `hoppy://tick/mode` keeps the server running past five idle minutes. The resource describes the schedule, not each tick. No periodic model call is needed.
4. Run `hoppy tick`. Expect `Hoppy tick: ok` or `busy` if a tick is already running. A worker error or missing listener exits nonzero. Individual Gmail attempt outcomes stay in the card log. For a different private directory, pass the matching `--dir` to both commands.
5. Generate and load the per-user job:

```bash
mkdir -p "$HOME/Library/LaunchAgents"
job="$HOME/Library/LaunchAgents/org.hoppy.tick.plist"
hoppy launchd > "$job" && plutil -lint "$job" && launchctl bootstrap "gui/$(id -u)" "$job"
launchctl print "gui/$(id -u)/org.hoppy.tick"
```

With tick mode on, you can save an edited integration command without pausing Hoppy. The new core answers MCP while the old core still handles ticks. After Save, reconnect the listening rule in Settings → Automation so the new integration stays running. A tick during the brief switch can get no reply; the next scheduled tick tries again. If you start a second core by hand with the same directory, it warns once on stderr and waits for the first listener to stop. Use separate private directories for independent schedules.

The job runs at load and every 60 seconds during a logged-in session, not while asleep or logged out. While the app is quit it reports no reply. Never add credentials to the plist. To remove the job, run `launchctl bootout "gui/$(id -u)/org.hoppy.tick"`, remove `~/Library/LaunchAgents/org.hoppy.tick.plist`, remove `--tick-dir` (and any `HOPPY_TICK_DIR` word) from the integration command to restore its timers and disable the listening rule.

For optional intake dispatch, add `--duty-bot <path>` to **the integration** with a trusted executable's absolute path (the older `HOPPY_DUTY_BOT` word also works). This sends **every** as-yet-undispatched New card, including the backlog, oldest first (up to 100 per pass). The program gets the card ID as its only argument, a minimal system PATH, no shell and no Gmail credentials. It must deduplicate by card ID and acknowledge within ten seconds with exit code zero; do long work separately. A failure retries on a later tick. Hoppy records `dispatched` on success and leaves the board column alone. Omit the setting for no dispatch. See [ADR 0011](docs/decisions/0011-hoppy-tick.md).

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

## Effect UI devtools

The Hoppy board dev page runs the Effect UI DevTools overlay and a workbench of Cases. Both exist only while `vite dev` is running. A production build does not include them.

```bash
pnpm --filter @hoppy/ui dev
```

Open the URL Vite prints. The overlay starts as a button in the bottom-right corner of the page. Open it to see the component instance tree, the message timeline, Pick, and time travel. On the Hoppy board tab the tree is the Hoppy board, then each board column, then each board card.

The workbench is a page on that same dev server. `/__workbench` lists the Cases. A case is one named state of the Hoppy board, using placeholder board cards only:

| Case                                       | Page                                   |
| ------------------------------------------ | -------------------------------------- |
| Empty Hoppy board                          | `/__workbench/HoppyBoard/empty`        |
| Board cards in New, Needs-you, and Handled | `/__workbench/HoppyBoard/withCards`    |
| Digest tab                                 | `/__workbench/HoppyBoard/digest`       |
| Fetch failure                              | `/__workbench/HoppyBoard/fetchFailure` |

## Intake delivery

Hoppy intake canonicalizes stored raw intakes and returns undelivered rows oldest first. `list_new_intakes` accepts a limit from 1 to 100 and defaults to 100. Delivery is at least once: core acknowledges committed rows with `ack_intakes`, and an unacknowledged row appears again. A Gmail fetch failure fails the list call and leaves the backlog waiting.

## Label write-back

Moving a board card to Handled, from the UI or an MCP client through `move_card`, labels its Gmail message `Hoppy/Handled`. Core then asks Hoppy intake to queue the request (`request_writeback`) and has intake apply it (`process_writebacks`). Intake creates the label if the mailbox has none, adds it to the message, and removes nothing. Gmail is a view of the board and never the source of truth ([ADR 0001](docs/decisions/0001-routing-log-in-hoppy-core.md)).

Every step is a row in core's append-only `intake_event` log: `fetched` and `deduped` (actor `hoppy-intake`) and `received` when the item arrives, then `column_changed` and `writeback_due` when the card is moved to Handled, `writeback_requested`, and `writeback_labeled` or `writeback_failed` for each attempt. `writeback_queue` in `intake.db` holds `status`, `attempts`, `last_error` and `updated_at`, `writeback_attempt` keeps each attempt's outcome, and the queue allows one request per source, message and action. A failed attempt keeps the request pending and is tried again on core's 60-second timer, up to five attempts, after which it stays `failed`. A call to `process_writebacks` applies at most three requests, and one attempt that takes longer than eight seconds counts as failed. A card handled before this feature has no `writeback_due` event and is not labeled. See [ADR 0010](docs/decisions/0010-gmail-label-write-back.md).

## Subscriptions

A consumer of Hoppy's mail declares what it wants with `subscribe`, which creates or replaces its one subscription in `core.db` ([ADR 0016](docs/decisions/0016-subscriptions.md)):

```text
subscribe  consumer=applylin  senders=["alerts@example.com", "example.org"]  days=3  kind=job-alert  actor=applylin
```

`senders` are full addresses or domains and never a Gmail query; an entry that is neither is refused. `days` is 1 to 30 (default 3). `kind` defaults to `job-alert`. `list_subscriptions` reads them, `unsubscribe` removes one, and every change is logged in `subscription_log` with its actor and time. From the next pull on, mail from the senders arrives as New cards with `routedTo` naming the consumer; `list_board` with `routedTo` set lists only that consumer's cards. A message Hoppy already stored is not routed afterwards.

## Gmail intake source

Hoppy intake fetches one Gmail label into `intake.db`. With Infinitary, the client id, client secret and refresh token go on the integration's line and Infinitary keeps them in its Secrets (see Infinitary integration). `pnpm gmail:auth` mints the refresh token. Do not commit tokens or mailbox contents.

| Variable              | Role                                                                               |
| --------------------- | ---------------------------------------------------------------------------------- |
| `GMAIL_CLIENT_ID`     | OAuth client id                                                                    |
| `GMAIL_CLIENT_SECRET` | OAuth client secret                                                                |
| `GMAIL_REFRESH_TOKEN` | Refresh token for the one Gmail account                                            |
| `GMAIL_LABEL_IN`      | Older form of `--label-in`. Label to fetch. Default `Hoppy/In`                     |
| `GMAIL_LABEL_HANDLED` | Older form of `--label-handled`. Label write-back applies. Default `Hoppy/Handled` |

For each subscription (see Subscriptions below), each fetch also searches for mail from its senders since the date floor and stores it routed to its consumer, with or without the label ([ADR 0014](docs/decisions/0014-job-alerts-on-the-board.md), [ADR 0016](docs/decisions/0016-subscriptions.md)). `HOPPY_JOB_ALERT_FROM` and `HOPPY_JOB_ALERT_DAYS` are no longer read. Create the label in Gmail before the first fetch. Create a Desktop OAuth client in Google Cloud, enable the Gmail API, and add the test account under the OAuth audience. Keep the client id and client secret at hand for the sign-in and for the integration's line.

Run `pnpm gmail:auth` in a terminal. It takes `GMAIL_CLIENT_ID` and `GMAIL_CLIENT_SECRET` from its environment, then from `.env`, and otherwise asks for them; the client secret is not shown as you type or paste it. It opens Google sign-in in the browser and asks for both `https://www.googleapis.com/auth/gmail.readonly` (fetch) and `https://www.googleapis.com/auth/gmail.modify` (label write-back). On a Mac it then copies `GMAIL_REFRESH_TOKEN=<token>` to the clipboard. Paste that word into the integration's line with Edit command, in place of the old `GMAIL_REFRESH_TOKEN` word. The script waits 90 seconds, then clears the clipboard if it still holds the token. It writes the token to no file and never prints the token or the client secret. Google issues a refresh token only when the consent screen is shown, so the script asks for consent every time. A token without the modify scope fetches, and its write-backs fail and show as `writeback_failed` events. An OAuth app in Google's Testing publishing status gets refresh tokens that stop working after seven days; run `pnpm gmail:auth` again when fetches fail with `invalid_grant`.

Revoking a token at Google, or removing the app's access at https://myaccount.google.com/permissions, revokes the access the account gave the app. Every refresh token from that grant stops working, including the one on the integration's line, so Hoppy needs a new sign-in afterwards.

For runs outside Infinitary, `pnpm gmail:auth --write-env` writes `GMAIL_REFRESH_TOKEN` into `.env` instead; copy `.env.example` to `.env` first. It writes the new `.env` to a temporary file beside it that only your account can read (mode 0600), then renames that file over `.env`, so the token is never in a file other users on the machine can read. If the temporary file cannot be made private, the script writes nothing and `.env` stays as it was. A drive that ignores ownership, such as a FAT or exFAT disk, lets every local user read every file, so keep `.env` on a disk with Unix permissions. The launch command under Running core and intake loads that `.env`.

The live client reads Gmail configuration through Effect `Config`, caches the access token in memory, lists messages for that label, and stores the mailbox history id in `fetch_cursor`. The next fetch resumes from that cursor. An expired history id lists the label again and records that on `fetch_cursor`. Quota and server errors are retried; a rejected token is not. See [ADR 0005](docs/decisions/0005-gmail-fetch-cursor.md) and [ADR 0008](docs/decisions/0008-effect-conventions.md).

Tests use a scripted `HttpClient` and `ConfigProvider.fromEnvRecord`. `pnpm check` does not call Gmail and does not need these variables. CI is the same. Without the three credential variables, `list_new_intakes` fails with a typed error, records the fetch failure, and does not advance the cursor or canonicalize the queue.
