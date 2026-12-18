import type { PanelProps } from "@infinitary/contracts";
import { Empty } from "@infinitary/ui";
import type { Reason } from "../board";

const WHAT: Record<Reason, string> = {
  credentials: "Google rejected Hoppy's Gmail credentials.",
  access: "Hoppy could not get a usable answer from Gmail.",
  "rate-limit": "Gmail is limiting how often Hoppy may ask.",
  persist: "Hoppy read Gmail but could not save what it fetched.",
};

const FIX: Record<Reason, string> = {
  credentials:
    "In Settings, Integrations, open Edit command on the hoppy row. Put the enabled client secret after GMAIL_CLIENT_SECRET=. If that is not enough, run pnpm gmail:auth in the Hoppy folder and put the new token after GMAIL_REFRESH_TOKEN=.",
  access:
    "Check the connection and that the Gmail API is still enabled for Hoppy's Google client. If it keeps failing, mint a new token with pnpm gmail:auth and put it after GMAIL_REFRESH_TOKEN= in Edit command on the hoppy row.",
  "rate-limit":
    "Nothing to do. Hoppy asks again every minute and this card closes after a good fetch.",
  persist:
    "Check that the --data folder in the hoppy integration's command exists and has free space. The Settings card shows the folder Hoppy uses.",
};

export default function Gmail({ card }: PanelProps) {
  const data = (card?.data ?? {}) as { reason?: Reason; since?: string };
  const reason: Reason = data.reason && data.reason in WHAT ? data.reason : "access";
  const since = data.since ? new Date(data.since) : null;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-3)" }}>
      <div style={{ color: "var(--fg-1)", fontSize: "var(--text-md)" }}>{WHAT[reason]}</div>
      {since && !Number.isNaN(since.getTime()) ? (
        <div style={{ color: "var(--fg-2)" }}>Since {since.toLocaleString()}.</div>
      ) : null}
      <div style={{ color: "var(--fg-1)" }}>{FIX[reason]}</div>
      <Empty>This card closes after Hoppy's next good fetch.</Empty>
    </div>
  );
}
