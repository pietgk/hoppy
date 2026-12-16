import type { PanelProps } from "@infinitary/contracts";
import { Empty, Row } from "@infinitary/ui";
import { useEffect, useRef, useState } from "react";
import { type Board, HANDLED, NEEDS_YOU, NEW, readBoard } from "./board";

const EVERY_MS = 60_000;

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
      void store.get("board").then((v) => alive && v && setBoard(v as unknown as Board));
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
    const count = (id: string) => board.cards.filter((c) => c.columnId === id).length;
    const fresh = count(NEW);
    const needs = count(NEEDS_YOU);
    rail?.summarize(
      fresh + needs === 0
        ? null
        : [
            ...(fresh ? [{ text: `${fresh} new`, strong: true }] : []),
            ...(needs ? [{ text: `${needs} needs you` }] : []),
          ],
    );
    // One stack card per New item, raised once; closed when it leaves New.
    const current = new Set(board.cards.filter((c) => c.columnId === NEW).map((c) => c.id));
    for (const item of board.cards) {
      if (item.columnId === NEW && !raised.current.has(item.id)) {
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
