import type { PanelProps } from "@infinitary/contracts";
import { Empty, Row } from "@infinitary/ui";
import { useEffect, useState } from "react";
import { readSettings } from "../board";
import { type Settings, SOURCE_WORDS } from "../model";

export default function SettingsCard({ integrations }: PanelProps) {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [note, setNote] = useState("");

  useEffect(() => {
    let alive = true;
    void readSettings(integrations).then((result) => {
      if (!alive) return;
      if (result.ok) setSettings(result.settings);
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
      {settings ? (
        <Empty>
          Change a setting with Edit command on the hoppy row. Only the key names show here, never
          their values.
        </Empty>
      ) : null}
      {note ? <Empty>{note}</Empty> : null}
      {!settings && !note ? <Empty>Reading settings</Empty> : null}
    </div>
  );
}
