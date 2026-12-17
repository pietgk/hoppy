# 0013: Intake health in Hoppy core

Status: accepted

## Context

Hoppy intake records a failed Gmail fetch in `intake.db`, and Hoppy core logs it. Nothing reached the user: with a disabled client secret the board stayed empty and the panel showed nothing. Hoppy core may not open `intake.db` ([AGENTS.md](../../AGENTS.md)).

## Decision

Hoppy core keeps the outcome of its last intake pull in memory as **intake health**: `lastGoodFetchAt`, and `failure` with a `reason` (`credentials`, `access`, `rate-limit` or `persist`) and `since`, the time of the first failure of the current run. It holds no mail words. A restart forgets it and the first pull sets it again.

`list_board`, which is read-only, answers it as the `intake` field beside `columns` and `cards`. No new tool is added.

The reason crosses from Hoppy intake as a fixed prefix of the failed tool's text (`credentials: Gmail credentials were rejected`), because an MCP tool failure reaches the client as text only. A failure of the connection to Hoppy intake itself carries no prefix and counts as `access`.

The Hoppy panel shows a Gmail warning on its rail line and raises one stack card naming the reason, since when and the fix. The card closes after a good fetch.

## Consequences

- A fetch that works but finds no mail is good. Only a failed `list_new_intakes` is a failure.
- A failed acknowledgement or write-back does not change intake health.
