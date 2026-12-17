/**
 * Job-alert senders (ADR 0014). `HOPPY_JOB_ALERT_FROM` lists them, separated by commas or
 * spaces. An entry is a full address (`alerts@example.com`) or a domain (`example.com` or
 * `@example.com`), which also covers its subdomains.
 */

/**
 * An address or a dotted domain. Anything else, such as a quote, a bracket, a colon or the bare
 * word OR, would let an entry add Gmail search operators.
 */
const entryPattern = /^(?:[a-z0-9._%+-]+@)?[a-z0-9-]+(?:\.[a-z0-9-]+)+$/;

/** Lowercased entries without a leading `@`; entries with other characters are dropped. */
export const parseJobAlertSenders = (raw: string): ReadonlyArray<string> => {
  const entries: Array<string> = [];
  for (const part of raw.split(/[\s,;]+/)) {
    const entry = part.trim().toLowerCase();
    const bare = entry.startsWith("@") ? entry.slice(1) : entry;
    if (!entryPattern.test(bare) || entries.includes(bare)) continue;
    entries.push(bare);
  }
  return entries;
};

/** The address in a From header: `Name <alerts@example.com>` and `alerts@example.com` both give it. */
export const fromAddress = (from: string): string => {
  const angled = /<([^<>]+)>/.exec(from);
  return (angled?.[1] ?? from).trim().toLowerCase();
};

/** True when the From header names one of the senders. */
export const matchesJobAlertSender = (from: string, senders: ReadonlyArray<string>): boolean => {
  const address = fromAddress(from);
  const at = address.lastIndexOf("@");
  if (at < 1) return false;
  const domain = address.slice(at + 1);
  return senders.some((sender) =>
    sender.includes("@") ? sender === address : domain === sender || domain.endsWith(`.${sender}`),
  );
};

/** Gmail search text for mail from the senders on or after a date (`YYYY/MM/DD`). */
export const jobAlertQuery = (senders: ReadonlyArray<string>, after: string): string =>
  `from:(${senders.join(" OR ")}) after:${after}`;

/** The date floor `days` days before `now`, in the form Gmail's `after:` takes. */
export const jobAlertFloor = (now: Date, days: number): string => {
  const floor = new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${floor.getUTCFullYear()}/${pad(floor.getUTCMonth() + 1)}/${pad(floor.getUTCDate())}`;
};
