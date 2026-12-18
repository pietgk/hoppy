# Hoppy panel for Infinitary

The Hoppy panel and its cards, as [ADR 0009](../../docs/decisions/0009-infinitary-as-hoppy-ui.md) describes. Infinitary runs them with the integration named in `manifest.json`.

| File                 | What it does                                                                                                                                                                       |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `manifest.json`      | Panel title, the `hoppy` integration, and the four actions it calls                                                                                                                |
| `model.ts`           | Parses the board answer; decides which New items raise a card; builds the rail summary                                                                                             |
| `board.ts`           | Reads the board with `list_board` and moves a card with `move_card`                                                                                                                |
| `cards/settings.tsx` | The Settings card, opened from the header button: each setting from `get_settings` with where it came from (argument, line word or default), and the three Gmail keys by name only |
| `panel.tsx`          | Lists the board columns, raises one card per item in New except job alerts, which the rail counts, and warns when Gmail cannot be read                                             |
| `cards/gmail.tsx`    | The card raised while Hoppy cannot read Gmail: reason, since when, and the fix                                                                                                     |
| `cards/item.tsx`     | The card for one New item, with Needs-you and Handled buttons                                                                                                                      |
| `cards/board.tsx`    | The full board view, one column per board column                                                                                                                                   |

The code imports `@infinitary/contracts` and `@infinitary/ui`, which Infinitary provides and this repository does not install. It is not a pnpm workspace package and `tsc -b` does not read it. `pnpm check` lints it with Biome, and `model.ts`, which imports nothing from Infinitary, is also type-checked and tested by `tests/panel-job-alerts.test.ts`. `panel.tsx`, `board.ts` and the cards are checked only by Biome. It never opens SQLite or imports `@hoppy/core` or `@hoppy/intake`; Hoppy core is the only link.
