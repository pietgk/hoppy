import type { PanelProps } from "@infinitary/contracts";
import { Empty, Row } from "@infinitary/ui";
import { useEffect, useRef, useState } from "react";
import {
  type Board,
  HANDLED,
  NEEDS_YOU,
  NEW,
  newItemsToRaise,
  newJobAlerts,
  readBoard,
} from "./board";

const EVERY_MS = 60_000;
const GMAIL_CARD = "gmail-warning";

export default function Panel({ store, integrations, cards, rail }: PanelProps) {
  const [board, setBoard] = useState<Board | null>(null);
  const [note, setNote] = useState("");
  const raised = useRef<Set<string>>(new Set());

  useEffect(() => {
    let alive = true;
    const apply = async () => {
      const result = await readBoard(integrations);
      if (!alive) return;
      if (!result.ok) {
        setNote(result.text);
        return;
      }
      setNote("");
      setBoard(result.board);
      await store.set("board", result.board as never);
    };
    const showStored = () =>
      void store.get("board").then((v) => {
        if (!alive || !v) return;
        // A board saved before the intake field existed has none.
        const saved = v as unknown as Board;
        setBoard({ ...saved, intake: saved.intake ?? { lastGoodFetchAt: null, failure: null } });
      });
    showStored();
    void apply();
    const timer = setInterval(() => void apply(), EVERY_MS);
    // A card another view moved writes the store: take it in at once.
    const off = store.subscribe(showStored);
    return () => {
      alive = false;
      clearInterval(timer);
      off();
    };
  }, [integrations, store]);

  useEffect(() => {
    if (!board) return;
    const failure = board.intake.failure;
    const count = (id: string) => board.cards.filter((c) => c.columnId === id).length;
    const alerts = newJobAlerts(board);
    const fresh = count(NEW) - alerts;
    const needs = count(NEEDS_YOU);
    rail?.summarize(
      failure
        ? [{ line: "Can't read Gmail", lead: "Hoppy", tone: "warn" }]
        : fresh + needs + alerts === 0
          ? null
          : [
              ...(fresh ? [{ text: `${fresh} new`, strong: true }] : []),
              ...(needs ? [{ text: `${needs} needs you` }] : []),
              ...(alerts ? [{ text: `${alerts} job ${alerts === 1 ? "alert" : "alerts"}` }] : []),
            ],
    );
    // One card names the reason and the fix, revised in place if the reason changes, and
    // closed once a fetch works again.
    if (failure) {
      void cards.emit({
        id: GMAIL_CARD,
        view: "gmail",
        title: "Hoppy cannot read Gmail",
        width: "regular",
        data: { reason: failure.reason, since: failure.since },
      });
    } else {
      void cards.close(GMAIL_CARD);
    }
    // One stack card per New item that is not a job alert, raised once; closed when it leaves New.
    const toRaise = newItemsToRaise(board);
    const current = new Set(toRaise.map((c) => c.id));
    for (const item of toRaise) {
      if (!raised.current.has(item.id)) {
        raised.current.add(item.id);
        void cards.emit({
          id: `item-${item.id}`.slice(0, 120),
          view: "item",
          title: item.title.slice(0, 80) || "Hoppy item",
          width: "regular",
          data: { id: item.id, title: item.title.slice(0, 300) },
        });
      }
    }
    for (const id of [...raised.current]) {
      if (!current.has(id)) {
        raised.current.delete(id);
        void cards.close(`item-${id}`.slice(0, 120));
      }
    }
  }, [board, cards, rail]);

  const lines = board?.columns.map((col) => ({
    col,
    n: board.cards.filter((c) => c.columnId === col.id).length,
  }));

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-1)" }}>
      {board?.intake.failure ? <Row title="Gmail" tone="warn" trailing="can't read" /> : null}
      {lines?.length ? (
        lines.map(({ col, n }) => (
          <Row
            key={col.id}
            title={col.name}
            tone={col.id === NEW && n ? "ring" : col.id === HANDLED ? "ok" : "idle"}
            trailing={String(n)}
          />
        ))
      ) : (
        <Empty>No board read yet</Empty>
      )}
      {note ? <Empty>{note}</Empty> : null}
    </div>
  );
}
