# ADR 0016: Subscriptions

Status: accepted

Supersedes the Senders section of [ADR 0014](0014-job-alerts-on-the-board.md) and changes its Fetch, Kind and Panel sections as described below. Amends the "What stays on the line as words" paragraph of [ADR 0015](0015-hoppy-settings-as-arguments.md).

## Context

ADR 0014 set the job-alert senders and the days back with two `NAME=value` words on the Hoppy integration's line. Infinitary keeps those words hidden, cannot remove one, and asks the user to retype the line to change them. The senders are the one Hoppy setting that changes often, and the consumer of the mail, not the user, knows which mail it wants.

## Decision

**Subscription.** A consumer of Hoppy's mail, such as the job-application project, declares which mail it wants as a subscription. Hoppy core stores one subscription per consumer in `core.db`:

| Field      | Holds                                                                                                 |
| ---------- | ----------------------------------------------------------------------------------------------------- |
| `consumer` | The consumer's name: lowercase letters, digits and hyphens, at most 32                                |
| `senders`  | 1 to 20 full addresses (`alerts@example.com`) or domains (`example.com`, which covers its subdomains) |
| `days`     | Days back each search looks: 1 to 30, default 3                                                       |
| `kind`     | The `kind` its cards get, in the form of a consumer name. Default `job-alert`                         |

A subscription names senders and never a Gmail query. Entries are parsed as ADR 0014 parsed them (split on commas, semicolons and spaces, lowercased, a leading `@` dropped), but an entry that is not an address or a domain is refused with its name, not dropped, so a mistyped sender never shrinks a subscription unseen. No subscription can read the whole mailbox.

**Tools.** Hoppy core has `list_subscriptions` (read-only), `subscribe` (creates or replaces one consumer's subscription) and `unsubscribe`. The last two are changes, so Infinitary asks before running them. Each takes an `actor` label, as `move_card` does. Every change adds a row to `subscription_log` in `core.db` with the consumer, the action (`subscribed`, `replaced` or `unsubscribed`), the actor, the stored values and the time.

**Fetch.** On each pull core passes the stored subscriptions to Hoppy intake in `list_new_intakes`. Hoppy intake reads the label as ADR 0005 describes, and runs ADR 0014's search once per subscription: `from:(senders) after:<date>`, where the date floor is that subscription's days back. With no subscription there is no search. A hit counts for a subscription only when the address in its From header is one of its senders (the re-check ADR 0014 made). Messages are deduped by Gmail message id across the label and every search, so one message is read once. Hoppy intake tags every raw intake, labelled or found by a search, with each subscription whose senders match its From address, and a canonical intake answers those consumers as `routedTo`. Hoppy intake checks each sender against the same pattern before it builds a query. A search that fails fails the whole fetch, as before.

A message already stored is not read again, so a new subscription routes only mail that arrives after it, and a subscription's `days` reaches back only over mail not yet stored.

**Kind.** A routed item's kind is the kind of the first matching subscription by consumer name. An unrouted item keeps its source type as its kind. Items stored under ADR 0014 keep `job-alert`; a later change to a subscription does not relabel stored items.

**Routing.** Core saves each route with the item (`item_route`). `list_board` cards carry `routedTo`, the consumers in name order, and `list_board` takes an optional `routedTo` filter that keeps only that consumer's cards. `get_card` keeps `origin`. Removing a subscription leaves the routes of cards already stored.

**Panel.** A routed card raises no stack card. This keeps the choice ADR 0014 made for job alerts. The rail counts New routed cards per consumer (`3 for applylin`), a card routed to two consumers counting for both. The Settings card lists each subscription with its senders, days back and kind.

**Settings.** `HOPPY_JOB_ALERT_FROM` and `HOPPY_JOB_ALERT_DAYS` are no longer read.

## Why

A consumer that declares its own mail needs no edit to Hoppy's line and no restart. Storing subscriptions in `core.db` puts the one often-changing setting where `subscribe` can change it and the log can show who did. Refusing queries and unparsable entries keeps a subscription to named senders.

## Consequences

- A change to a subscription takes effect on the next pull. The line carries only wiring and the Gmail keys.
- Anything that can call `subscribe` can widen what Hoppy fetches, within named senders. Infinitary asks before each call, and the log records the actor, which is a label and not an identity.
- Two consumers may subscribe to one sender. The mail is read once and routed to both.
