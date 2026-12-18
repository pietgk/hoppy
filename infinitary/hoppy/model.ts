// What Hoppy core's board answer holds and what the panel makes of it. No Infinitary import, so
// the repository's tests can load this file.

export const CONNECTION = "hoppy";
export const NEW = "col_new";
export const NEEDS_YOU = "col_needs_you";
export const HANDLED = "col_handled";

export type Column = { id: string; name: string };
/** `kind` of an item from a job-alert sender (ADR 0014). A board from an older core has no kind. */
export const JOB_ALERT = "job-alert";

export type Item = { id: string; title: string; columnId: string; kind: string };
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
    const raw = JSON.parse(text) as {
      columns?: unknown;
      cards?: unknown;
      intake?: unknown;
    };
    if (!Array.isArray(raw.columns) || !Array.isArray(raw.cards)) return null;
    const columns = raw.columns.map((c: Record<string, unknown>) => ({
      id: str(c.id),
      name: str(c.name),
    }));
    const cards = raw.cards.map((c: Record<string, unknown>) => ({
      id: str(c.id),
      title: str(c.title),
      columnId: str(c.columnId),
      kind: str(c.kind),
    }));
    return { columns, cards, intake: parseIntake(raw.intake) };
  } catch {
    return null;
  }
}

/**
 * What the panel raises for a board. A job alert in New raises no stack card; the rail counts
 * it instead, so a morning's alerts do not bury the items that need the user.
 */
export function newItemsToRaise(board: Board): Item[] {
  return board.cards.filter((c) => c.columnId === NEW && c.kind !== JOB_ALERT);
}

/** How many job alerts sit in New. */
export function newJobAlerts(board: Board): number {
  return board.cards.filter((c) => c.columnId === NEW && c.kind === JOB_ALERT).length;
}

export type RailLine =
  | { line: string; lead: string; tone: "warn" }
  | { text: string; strong?: boolean };

/**
 * The rail's summary: the Gmail warning while a fetch fails, otherwise the counts of New items
 * (job alerts apart), Needs-you items and job alerts, or null when all are zero.
 */
export function railSummary(board: Board): RailLine[] | null {
  if (board.intake.failure) return [{ line: "Can't read Gmail", lead: "Hoppy", tone: "warn" }];
  const count = (id: string) => board.cards.filter((c) => c.columnId === id).length;
  const alerts = newJobAlerts(board);
  const fresh = count(NEW) - alerts;
  const needs = count(NEEDS_YOU);
  if (fresh + needs + alerts === 0) return null;
  return [
    ...(fresh ? [{ text: `${fresh} new`, strong: true }] : []),
    ...(needs ? [{ text: `${needs} needs you` }] : []),
    ...(alerts ? [{ text: `${alerts} job ${alerts === 1 ? "alert" : "alerts"}` }] : []),
  ];
}

export type SettingSource = "argument" | "line word" | "default";
export type Setting = { name: string; flag: string; value: string; source: SettingSource };
export type Settings = { settings: Setting[]; gmailKeys: { name: string; present: boolean }[] };
const SOURCES: readonly string[] = ["argument", "line word", "default"];

/** Parses get_settings' text defensively; null when it is not a settings answer. */
export function parseSettings(text: string): Settings | null {
  try {
    const raw = JSON.parse(text) as { settings?: unknown; gmailKeys?: unknown };
    if (!Array.isArray(raw.settings) || !Array.isArray(raw.gmailKeys)) return null;
    return {
      settings: raw.settings.map((s: Record<string, unknown>) => ({
        name: str(s.name),
        flag: str(s.flag),
        value: str(s.value),
        source: (SOURCES.includes(str(s.source)) ? s.source : "default") as SettingSource,
      })),
      gmailKeys: raw.gmailKeys.map((k: Record<string, unknown>) => ({
        name: str(k.name),
        present: k.present === true,
      })),
    };
  } catch {
    return null;
  }
}

/** How the card words where a setting came from. */
export const SOURCE_WORDS: Record<SettingSource, string> = {
  argument: "argument on the line",
  "line word": "NAME=value word on the line",
  default: "default",
};
