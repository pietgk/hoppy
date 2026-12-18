# ADR 0015: Hoppy's own settings are arguments on the integration's line

Status: accepted

Amends [ADR 0008](0008-effect-conventions.md) (where configuration is read from) and [ADR 0012](0012-gmail-credentials-in-infinitary-secrets.md) (what stays a `NAME=value` word on the line).

## Context

Infinitary keeps every `NAME=value` word on an integration's line except `PATH` as a hidden secret. Its Edit command shows those words as references, always puts the saved ones back in front of the typed line, and cannot remove one. Hoppy's database paths, tick directory and duty bot are not secrets, yet they lived there. Nobody could read them or change them without removing and re-adding the integration.

## Decision

**Arguments.** Hoppy core takes its own settings as arguments after the program. Infinitary shows them as written and Edit command changes them like any other text.

| Argument                  | Sets                                                  |
| ------------------------- | ----------------------------------------------------- |
| `--data <folder>`         | The folder holding `core.db` and `intake.db`          |
| `--tick-dir <dir>`        | The private directory of the tick listener (ADR 0011) |
| `--duty-bot <path>`       | The duty bot executable (ADR 0011)                    |
| `--label-in <label>`      | The Gmail label to fetch. Default `Hoppy/In`          |
| `--label-handled <label>` | The label write-back applies. Default `Hoppy/Handled` |

**Order.** For each setting an argument wins, then the old environment word (`HOPPY_CORE_DB_PATH`, `HOPPY_INTAKE_DB_PATH`, `HOPPY_TICK_DIR`, `HOPPY_DUTY_BOT`, `GMAIL_LABEL_IN`, `GMAIL_LABEL_HANDLED`), then the default. A line that still carries those words keeps working unchanged. It switches to arguments the next time the user edits the line; nothing forces it. A line with `--data` and a stale `HOPPY_CORE_DB_PATH` runs on `--data`, which is what lets a user move a setting without removing the word Infinitary will not let go of.

**How.** Each server turns its arguments into a `ConfigProvider` that is consulted before the environment, so every `Config` read keeps its own default and nothing else reads `process.argv`. An unknown, repeated or valueless argument stops startup with a stderr line that names the word, so a typo never falls back to a default. Hoppy core passes Hoppy intake the arguments it takes (`--data`, `--label-in`, `--label-handled`) when it starts it. `HOPPY_INTAKE_ENTRY` stays an environment override for development, and `hoppy tick` and `hoppy launchd` keep `--dir`, which belongs to those commands, not to the integration.

**What stays on the line as words.** The three Gmail keys remain `NAME=value` words, where Infinitary keeps them as secrets (ADR 0012). `HOPPY_JOB_ALERT_FROM` and `HOPPY_JOB_ALERT_DAYS` were unchanged by this decision and are no longer read: [ADR 0016](0016-subscriptions.md) replaces them with subscriptions.

**Seeing them.** The read-only tool `get_settings` answers each effective setting with its value and where it came from (`argument`, `line word` or `default`). It names the three Gmail keys and whether each is set, and never returns a value. The Hoppy panel's Settings card, opened from a header button, lists the same answer.

## Why

Arguments are visible text on the line, a setting a person can read and edit where they already look. The environment fallback means the change needs no migration and no coordinated edit. Reading arguments through the config provider keeps the one place each default lives.

## Consequences

- `pnpm infinitary:line` prints `node --no-warnings <core main.js> --data <folder>`.
- Presence of a Gmail key is visible to anything that can call `get_settings`; its value is not.
- The environment names stay supported indefinitely, so the docs name arguments first and the words as the older form.
