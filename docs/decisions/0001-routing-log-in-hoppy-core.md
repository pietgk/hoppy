# ADR 0001: Routing log in Hoppy core

Status: accepted

## Decision

Hoppy core keeps an append-only `intake_event` log (received, deduped, dispatched, column changed, approved, labeled). Each row has an actor (UI, duty bot, or MCP client).

Gmail labels are a view generated from Hoppy core. They are never the source of truth. A manual label change is read back as a correction event.

## Why

Non-Gmail sources have no labels. The log is an audit trail. The board and the labels can be rebuilt from it.
