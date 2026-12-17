// Shared by the panel and its cards: what Hoppy core answers, and the two calls made on it.
import type { PanelIntegrations } from "@infinitary/contracts";

export const CONNECTION = "hoppy";
export const NEW = "col_new";
export const NEEDS_YOU = "col_needs_you";
export const HANDLED = "col_handled";

export type Column = { id: string; name: string };
export type Item = { id: string; title: string; columnId: string };
export type Reason = "credentials" | "access" | "rate-limit" | "persist";
const REASONS: readonly string[] = ["credentials", "access", "rate-limit", "persist"];
/** How Hoppy core's last Gmail pull went. `failure` is null while the latest fetch is good. */
export type Intake = {
  lastGoodFetchAt: string | null;
  failure: { reason: Reason; since: string } | null;
};
export type Board = { columns: Column[]; cards: Item[]; intake: Intake };

const str = (v: unknown): string => (typeof v === "string" ? v : "");

/** An answer without the field, from an older core, reads as no known failure. */
function parseIntake(raw: unknown): Intake {
  const value = (raw ?? {}) as {
    lastGoodFetchAt?: unknown;
    failure?: { reason?: unknown; since?: unknown } | null;
  };
  const reason = value.failure?.reason;
  return {
    lastGoodFetchAt: typeof value.lastGoodFetchAt === "string" ? value.lastGoodFetchAt : null,
    failure:
      typeof reason === "string" && REASONS.includes(reason)
        ? { reason: reason as Reason, since: str(value.failure?.since) }
        : null,
  };
}

/** Parses list_board's text defensively; null when it is not a board. */
export function parseBoard(text: string): Board | null {
  try {
    const raw = JSON.parse(text) as { columns?: unknown; cards?: unknown };
    if (!Array.isArray(raw.columns) || !Array.isArray(raw.cards)) return null;
    const columns = raw.columns.map((c: Record<string, unknown>) => ({
      id: str(c.id),
      name: str(c.name),
    }));
    const cards = raw.cards.map((c: Record<string, unknown>) => ({
      id: str(c.id),
      title: str(c.title),
      columnId: str(c.columnId),
    }));
    return { columns, cards, intake: parseIntake(raw.intake) };
  } catch {
    return null;
  }
}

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
