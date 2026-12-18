import { Schema } from "effect";

/**
 * A subscription: one consumer's standing request for mail from named senders (ADR 0016).
 * It names senders and never a Gmail query, so no subscription can read the whole mailbox.
 */

/** An address or a dotted domain. Anything else, such as a quote, a bracket, a colon or the bare word OR, would let an entry add Gmail search operators. */
const senderPattern = /^(?:[a-z0-9._%+-]+@)?[a-z0-9-]+(?:\.[a-z0-9-]+)+$/;

/**
 * Splits `raw` on commas, semicolons and spaces and lowercases it. An entry is a full address
 * (`alerts@example.com`) or a domain (`example.com` or `@example.com`), which also covers its
 * subdomains. `valid` has no leading `@` and no repeats; `rejected` holds what is not an address
 * or a domain.
 */
export const parseSenders = (
  raw: string,
): { readonly valid: ReadonlyArray<string>; readonly rejected: ReadonlyArray<string> } => {
  const valid: Array<string> = [];
  const rejected: Array<string> = [];
  for (const part of raw.split(/[\s,;]+/)) {
    const entry = part.trim().toLowerCase();
    if (entry === "") continue;
    const bare = entry.startsWith("@") ? entry.slice(1) : entry;
    if (!senderPattern.test(bare)) rejected.push(entry);
    else if (!valid.includes(bare)) valid.push(bare);
  }
  return { valid, rejected };
};

export const defaultSubscriptionDays = 3;
export const defaultSubscriptionKind = "job-alert";
export const maxSubscriptionSenders = 20;

/** One parsed sender, lowercase without a leading `@`. Whoever builds the Gmail query checks it again. */
export const SubscriptionSender = Schema.String.check(Schema.isPattern(senderPattern));

const Name = Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,31}$/));

/** The consumer's name: lowercase letters, digits and hyphens, at most 32. */
export const SubscriptionConsumer = Name;
/** The `kind` the consumer's cards get, in the same form as a consumer name. */
export const SubscriptionKind = Name;

export const SubscriptionDays = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 30 }));

/** What Hoppy intake needs of a subscription to search for it. */
export const SubscriptionQuery = Schema.Struct({
  consumer: SubscriptionConsumer,
  senders: Schema.Array(SubscriptionSender).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(maxSubscriptionSenders),
  ),
  days: SubscriptionDays,
  kind: SubscriptionKind,
});
export type SubscriptionQuery = typeof SubscriptionQuery.Type;

/** A stored subscription. */
export const Subscription = Schema.Struct({
  ...SubscriptionQuery.fields,
  updatedAt: Schema.String,
});
export type Subscription = typeof Subscription.Type;
