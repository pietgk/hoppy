# Glossary (v6)

| Term              | Meaning                                                                                                                                            |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| Intake item       | A raw item arriving from an outside source.                                                                                                        |
| Canonical intake  | One durable, deduplicated intake delivered from Hoppy intake to Hoppy core.                                                                        |
| Write-back        | A queued request to reflect handling in an intake source, such as the Gmail label `Hoppy/Handled`.                                                 |
| Intake source     | A pluggable origin of intake items: Gmail labels, LinkedIn, remote job sites, or Tabby open tabs.                                                  |
| Intake handler    | The component that receives intake items, tracks their intake status, removes duplicates, and does the intake dispatch.                            |
| Intake dispatch   | Routing an intake item to the duty bot that owns it.                                                                                               |
| Intake status     | Where an intake item stands in being handled, e.g. new, routed, handled, needs-you.                                                                |
| Board card        | An item on the Hoppy board that stands for an intake item or a piece of work.                                                                      |
| Board column      | The column a board card sits in, showing its current state on the board.                                                                           |
| Ledger            | The apply tracker's record of job applications and their states (owned by applylin, outside Hoppy).                                                |
| Duty bot          | An agent that does the work for a dispatched intake item. Named duty bots below.                                                                   |
| applylin          | Duty bot for job applications; keeps the Ledger.                                                                                                   |
| Research bot      | Duty bot for company and role deep-dives.                                                                                                          |
| Calendar bot      | Duty bot for interview invites, reschedules and holds (a role for now).                                                                            |
| Future duty bot   | Placeholder for duty bots not named yet; each is added with one intake dispatch rule.                                                              |
| Human-in-the-loop | The step in the UI where the user selects or approves work.                                                                                        |
| Job alert         | An intake item from one of the user's job-alert senders (`HOPPY_JOB_ALERT_FROM`), fetched without a `Hoppy/In` label and tagged kind `job-alert`.  |
| Intake health     | What Hoppy core keeps of its last intake pull: when a fetch last worked and, if the latest failed, the typed reason and since when. No mail words. |
| Hoppy tick        | One pass through intake pull, write-back and optional intake dispatch in the running Hoppy core integration.                                       |
| Hoppy core        | The MCP server that owns state, logic, and SQLite persistence.                                                                                     |
| Hoppy intake      | The MCP server that owns the pluggable intake sources.                                                                                             |
| Hoppy board       | The view of board columns and board cards, shown in Infinitary as a panel and cards over Hoppy core's MCP tools.                                   |
| FirstMate         | The user's assistant in Infinitary, outside Hoppy. Not a developer-lane bot; no link to Hoppy core or intake.                                      |
| Tabby             | The bot that tracks open tabs and work in progress and feeds Tabby intake items into Hoppy intake.                                                 |

Code uses these names. A new term is added here in the same pull request that introduces it. See [DEVELOPMENT.md](../DEVELOPMENT.md).
