import type { PanelProps } from "@infinitary/contracts";
import { Empty, MicroLabel, Row } from "@infinitary/ui";
import { useEffect, useState } from "react";
import { type Board, readBoard } from "../board";

export default function BoardCard({ store, integrations }: PanelProps) {
  const [board, setBoard] = useState<Board | null>(null);
  const [note, setNote] = useState("");

  useEffect(() => {
    let alive = true;
    const show = () =>
      void store.get("board").then((v) => alive && v && setBoard(v as unknown as Board));
    show();
    void readBoard(integrations).then((r) => {
      if (!alive) return;
      if (r.ok) setBoard(r.board);
      else setNote(r.text);
    });
    const off = store.subscribe(show);
    return () => {
      alive = false;
      off();
    };
  }, [store, integrations]);

  if (!board) return <Empty>{note || "No board read yet"}</Empty>;
  return (
    <div
      style={{
        display: "grid",
        gridTemplateColumns: "repeat(3, minmax(0, 1fr))",
        gap: "var(--space-4)",
      }}
    >
      {board.columns.map((col) => {
        const items = board.cards.filter((c) => c.columnId === col.id);
        return (
          <div
            key={col.id}
            style={{ display: "flex", flexDirection: "column", gap: "var(--space-1)", minWidth: 0 }}
          >
            <MicroLabel count={items.length}>{col.name}</MicroLabel>
            {items.length === 0 ? (
              <Empty>Nothing here</Empty>
            ) : (
              items.map((c) => <Row key={c.id} title={c.title || "Untitled item"} tone="idle" />)
            )}
          </div>
        );
      })}
    </div>
  );
}
