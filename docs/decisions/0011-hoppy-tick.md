# ADR 0011: Trigger a Hoppy tick from launchd

Status: proposed

Amends [ADR 0003](0003-v1-milestone.md) for a single opt-in dispatch target and extends [ADR 0010](0010-gmail-label-write-back.md) with an alternative schedule.

The names `HOPPY_TICK_DIR` and `HOPPY_DUTY_BOT` below are the older environment form; [ADR 0015](0015-hoppy-settings-as-arguments.md) makes `--tick-dir` and `--duty-bot` the arguments that win over them.

## Decision

Infinitary Secrets remains the only credential store for scheduled work. Only the Hoppy core integration that Infinitary starts receives the Gmail settings. Hoppy intake inherits them and uses its existing Effect configuration. A separate LaunchAgent cannot read those secrets. A full quit therefore pauses processing; closing the board or leaving the app running in the background does not.

A listening Automation rule subscribes to the integration's scheduling-mode resource. Infinitary checks the subscription every minute, keeping the server alive beyond its five-minute idle limit. The resource reports `launchd` or `timers`, not board or mailbox contents. The rule need not invoke a model for each tick.

In scheduled mode `hoppy tick` sends one byte to a private per-user Unix socket. It cannot supply arguments, select a bot, read cards, open databases or request credentials. Core runs the normal pull and write-back workers, then optional intake dispatch. Only the fixed result returns. Overlapping ticks return `busy`; normal board triggers still share the workers' semaphores. The LaunchAgent replaces the two server timers in this mode. With no `HOPPY_TICK_DIR`, the timers remain and there is no listener.

Infinitary checks an edited command over MCP before stopping the old core. A successful connection to the existing socket therefore delays only tick ownership, not MCP startup. The new core warns once on stderr and retries every half second for its lifetime or until it binds. It starts no fallback timers. Discarding the edit stops the retries without disturbing the live listener. A refused socket can be left by a crash; only that socket may be removed. Invalid directories and other startup errors still fail the command.

## Dispatch contract

There was no duty bot or routing table in v1. The user can explicitly route all New intakes to one trusted executable. Without that choice, Hoppy sends nothing. Core passes a stable card ID, never message text, and does not forward Gmail credentials. An exit code of zero acknowledges delivery. Core then appends `dispatched` without moving the card: accepting work is not handling it. A failure leaves it eligible while New. A crash between acceptance and logging can repeat delivery, so the bot must deduplicate by card ID. Multiple rules, a specific bot implementation and automatic board moves remain outside this decision.
