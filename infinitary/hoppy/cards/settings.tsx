import type { PanelProps } from "@infinitary/contracts";
import { Empty, Row } from "@infinitary/ui";
import { useEffect, useState } from "react";
import { readSettings, readSubscriptions } from "../board";
import { type Settings, SOURCE_WORDS, type Subscription } from "../model";

export default function SettingsCard({ integrations }: PanelProps) {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [subscriptions, setSubscriptions] = useState<Subscription[] | null>(null);
  const [note, setNote] = useState("");

  useEffect(() => {
    let alive = true;
    void readSettings(integrations).then((result) => {
      if (!alive) return;
      if (result.ok) setSettings(result.settings);
      else setNote(result.text);
    });
    void readSubscriptions(integrations).then((result) => {
      if (!alive) return;
      if (result.ok) setSubscriptions(result.subscriptions);
      else setNote(result.text);
    });
    return () => {
      alive = false;
    };
  }, [integrations]);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-2)" }}>
      {settings?.settings.map((s) => (
        <div key={s.name}>
          <Row
            title={s.name}
            tone={s.source === "default" ? "idle" : "ok"}
            trailing={s.value || "not set"}
          />
          <div style={{ color: "var(--fg-2)" }}>
            {s.flag} · {SOURCE_WORDS[s.source]}
          </div>
        </div>
      ))}
      {settings?.gmailKeys.map((k) => (
        <div key={k.name}>
          <Row
            title={k.name}
            tone={k.present ? "ok" : "warn"}
            trailing={k.present ? "set" : "missing"}
          />
          <div style={{ color: "var(--fg-2)" }}>Gmail key, kept as a secret on the line</div>
        </div>
      ))}
      {subscriptions?.map((sub) => (
        <div key={sub.consumer}>
          <Row
            title={`Subscription: ${sub.consumer}`}
            tone="ok"
            trailing={`${sub.days} ${sub.days === 1 ? "day" : "days"} back`}
          />
          <div style={{ color: "var(--fg-2)" }}>
            {sub.senders.join(", ")} · cards get kind {sub.kind}
          </div>
        </div>
      ))}
      {subscriptions?.length === 0 ? (
        <Empty>No subscriptions: Hoppy fetches only the label.</Empty>
      ) : null}
      {settings ? (
        <Empty>
          Change a setting with Edit command on the hoppy row. Only the key names show here, never
          their values. A consumer changes its subscription with the subscribe tool.
        </Empty>
      ) : null}
      {note ? <Empty>{note}</Empty> : null}
      {!settings && !note ? <Empty>Reading settings</Empty> : null}
    </div>
  );
}
