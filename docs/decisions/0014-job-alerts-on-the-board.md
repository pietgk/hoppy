# ADR 0014: Job alerts on the board

Status: accepted

Amends [ADR 0005](0005-gmail-fetch-cursor.md) (what the Gmail source fetches) and the Next line of [ADR 0003](0003-v1-milestone.md). Keeps the local hook of [ADR 0011](0011-hoppy-tick.md). The Senders section is superseded by [ADR 0016](0016-subscriptions.md): senders and days back are a subscription per consumer, and `HOPPY_JOB_ALERT_FROM` and `HOPPY_JOB_ALERT_DAYS` are no longer read. The Fetch, Kind and Panel sections now apply once per subscription, as that ADR describes.

## Context

The user gets job-alert mail from a few senders. Moving each mail into `Hoppy/In` by hand puts it on the board, so the alerts either wait on a chore or never arrive. The people or agents who turn alerts into candidates also need to read the whole mail, and the board holds only a subject and a snippet.

## Decision

**Senders (superseded by ADR 0016).** `HOPPY_JOB_ALERT_FROM` lists the job-alert senders, separated by commas or spaces. An entry is a full address (`alerts@example.com`) or a domain (`example.com`, which also covers its subdomains). It is a setting on the hoppy integration's line, next to the Gmail settings. With no senders there is no search and Hoppy fetches the label as before. `HOPPY_JOB_ALERT_DAYS` (default 3, from 1 to 30) sets how far back the search looks.

**Fetch.** Each fetch reads the label exactly as ADR 0005 describes, then runs one Gmail search, `from:(senders) after:<date>`, where the date is the floor `HOPPY_JOB_ALERT_DAYS` days back. The date floor keeps a first run, or an empty database, from reading the whole mailbox. Gmail's `from:` also matches display names and longer addresses, so Hoppy keeps a hit only when the address in its From header is a listed address or in a listed domain. Messages are deduped by Gmail message id: the unique key on `raw_intake`, the ids already stored, and the ids the label fetch just returned. A message that is both labelled and from a listed sender is one item. A search that fails fails the whole fetch, so the history cursor does not move past mail the fetch did not store. Write-back is unchanged: a card moved to Handled labels its message `Hoppy/Handled`, alert or not.

**Kind.** A message from a listed sender is stored with a `jobAlert` flag, and its canonical intake and board item get the kind `job-alert`. Every other item keeps its source type as its kind. The flag is decided when the message is fetched; a later change to the sender list does not relabel stored items.

**Reading the card.** `list_board` cards carry `kind` (a standalone card has `card`). `get_card` answers `origin`: the source type and the source's id for the item, which for Gmail is the message id. A reader with access to the mailbox opens the whole mail with it. Core stores the origin on the intake item (`origin_type`, `origin_id`). An item accepted before this change has no origin columns and answers `null`; its `deduped` event still holds the source type and external id inside its dedupe key, and no backfill is made.

**Panel.** By default a job alert raises no stack card. The rail line counts them (`3 job alerts`) beside the New and Needs-you counts, and the board still lists them. Every other New item raises its card as in ADR 0009. This narrows "every New item raises a stack card" for job alerts only.

**Hand-off.** Hoppy does not read or rank the alerts. Each morning an Infinitary rule starts a crewmate in the job-search project. That crewmate lists the board, takes the job-alert cards in New, reads each mail through its `origin`, records the candidates in the job-search project, and moves the cards to Handled. The user picks among the candidates on that crewmate's card. Infinitary holds the rule; no Hoppy code starts it. The optional local dispatch hook of ADR 0011, an executable that core calls with a stable card id, stays as it is and is not used for this.

## Why

A sender list and a date floor fetch alerts without a manual label step and without a mailbox-wide read. Matching the address twice, in Gmail's query and in Hoppy, keeps look-alike senders off the board. Keeping the whole mail out of Hoppy keeps the intake database small and puts mail reading in the one place that has the mailbox permission already; the origin is only a pointer.

## Consequences

- Mail from a listed sender that the user already read or archived is still fetched, because the search does not filter by state.
- Marking an alert handled labels it `Hoppy/Handled` in Gmail, as for any other item.
- The Gmail credentials need the same two scopes as before; the search needs no new one.
