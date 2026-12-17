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

/** The From header without its quoted display names and comments, or null when one is left open. */
const withoutQuotedAndComments = (header: string): string | null => {
  let out = "";
  let quoted = false;
  let depth = 0;
  for (let i = 0; i < header.length; i++) {
    const char = header.charAt(i);
    if (quoted || depth > 0) {
      if (char === "\\") i++;
      else if (quoted && char === '"') quoted = false;
      else if (!quoted && char === "(") depth++;
      else if (!quoted && char === ")") depth--;
    } else if (char === '"') quoted = true;
    else if (char === "(") depth = 1;
    else out += char;
  }
  return quoted || depth > 0 ? null : out;
};

/**
 * The one mailbox address in a From header, lowercased: `Name <alerts@example.com>` and
 * `alerts@example.com` give it. An address inside a quoted display name or a comment is not the
 * sender, and a header with a list of mailboxes or a stray bracket is ambiguous, so both give "".
 */
export const fromAddress = (from: string): string => {
  const outside = withoutQuotedAndComments(from);
  if (outside === null || /[,;]/.test(outside)) return "";
  const text = outside.trim();
  // Either a bare address, or a display name without brackets and then one address in brackets
  // that ends the header. Anything else could hide a second address from the match.
  const candidate = (/^[^<>]*<([^<>]*)>$/.exec(text)?.[1] ?? text).trim().toLowerCase();
  return /^[^\s<>@]+@[^\s<>@]+$/.test(candidate) ? candidate : "";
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
