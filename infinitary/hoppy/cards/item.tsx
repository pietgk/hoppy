import type { PanelProps } from "@infinitary/contracts";
import { Button, Empty } from "@infinitary/ui";
import { useState } from "react";
import { type Board, HANDLED, moveCard, NEEDS_YOU } from "../board";

export default function Item({ card, integrations, store, cards }: PanelProps) {
  const data = (card?.data ?? {}) as { id?: string; title?: string };
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);

  const move = async (columnId: string) => {
    if (!data.id) return;
    setBusy(true);
    const result = await moveCard(integrations, data.id, columnId);
    setBusy(false);
    if (!result.ok) {
      setNote(result.text);
      return;
    }
    await store.set("board", result.board as unknown as Board as never);
    if (card) await cards.close(card.id);
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-3)" }}>
      <div style={{ color: "var(--fg-1)", fontSize: "var(--text-md)" }}>
        {data.title || "Untitled item"}
      </div>
      <div style={{ display: "flex", gap: "var(--space-2)" }}>
        <Button variant="secondary" pending={busy} onClick={() => void move(NEEDS_YOU)}>
          Needs-you
        </Button>
        <Button variant="ghost" pending={busy} onClick={() => void move(HANDLED)}>
          Handled
        </Button>
      </div>
      {note ? <Empty>{note}</Empty> : null}
    </div>
  );
}
