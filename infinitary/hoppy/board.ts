// Shared by the panel and its cards: the two calls made on Hoppy core.
import type { PanelIntegrations } from "@infinitary/contracts";
import {
  type Board,
  CONNECTION,
  parseBoard,
  parseSettings,
  parseSubscriptions,
  type Settings,
  type Subscription,
} from "./model";

export * from "./model";

export type Result = { ok: true; board: Board } | { ok: false; text: string };

export async function readBoard(integrations: PanelIntegrations): Promise<Result> {
  const answer = await integrations.call(CONNECTION, "list_board", {});
  if (answer.refused) return { ok: false, text: answer.text };
  const board = parseBoard(answer.text);
  return board
    ? { ok: true, board }
    : { ok: false, text: "Hoppy answered something that is not a board." };
}

/** Moves one card, then reads the board again. */
export async function moveCard(
  integrations: PanelIntegrations,
  cardId: string,
  columnId: string,
): Promise<Result> {
  const moved = await integrations.call(CONNECTION, "move_card", {
    cardId,
    columnId,
    actor: "hoppy-panel",
  });
  if (moved.refused) return { ok: false, text: moved.text };
  return readBoard(integrations);
}

export type SettingsResult = { ok: true; settings: Settings } | { ok: false; text: string };

export async function readSettings(integrations: PanelIntegrations): Promise<SettingsResult> {
  const answer = await integrations.call(CONNECTION, "get_settings", {});
  if (answer.refused) return { ok: false, text: answer.text };
  const settings = parseSettings(answer.text);
  return settings
    ? { ok: true, settings }
    : { ok: false, text: "Hoppy answered something that is not its settings." };
}

export type SubscriptionsResult =
  | { ok: true; subscriptions: Subscription[] }
  | { ok: false; text: string };

export async function readSubscriptions(
  integrations: PanelIntegrations,
): Promise<SubscriptionsResult> {
  const answer = await integrations.call(CONNECTION, "list_subscriptions", {});
  if (answer.refused) return { ok: false, text: answer.text };
  const subscriptions = parseSubscriptions(answer.text);
  return subscriptions
    ? { ok: true, subscriptions }
    : { ok: false, text: "Hoppy answered something that is not its subscriptions." };
}
