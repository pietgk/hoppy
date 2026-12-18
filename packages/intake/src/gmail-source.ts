import type { SubscriptionQuery } from "@hoppy/shared";
import { DateTime, Effect, Match, Schema } from "effect";
import type { SqlError } from "effect/sql/SqlError";
import type { RawIntake } from "./dedupe.ts";
import {
  GmailAccessError,
  type GmailClientShape,
  type GmailCredentialsError,
  GmailMessage,
  type GmailRateLimited,
  gmailAccessMessages,
} from "./gmail-client.ts";
import { jobAlertFloor } from "./job-alert.ts";
import type { RawIntakeRepoShape } from "./raw-intake-repo.ts";

export { gmailSourceId } from "./raw-intake-repo.ts";

export const gmailCredentialsMissing = "Gmail credentials are missing";
export const gmailCredentialsRejected = "Gmail credentials were rejected";
export const gmailPersistFailed = "Failed to store the Gmail fetch";

export type FetchFailure =
  | GmailCredentialsError
  | GmailAccessError
  | GmailRateLimited
  | SqlError
  | Schema.SchemaError;

export const describeFetchFailure = Match.type<FetchFailure>().pipe(
  Match.tag("GmailCredentialsError", (error) => ({
    reason: "credentials" as const,
    message: error.reason === "missing" ? gmailCredentialsMissing : gmailCredentialsRejected,
  })),
  Match.tag("GmailAccessError", (error) => ({
    reason: "access" as const,
    message: error.message,
  })),
  Match.tag("GmailRateLimited", () => ({
    reason: "rate-limit" as const,
    message: gmailAccessMessages.rateLimited,
  })),
  Match.tag("SqlError", () => ({
    reason: "persist" as const,
    message: gmailPersistFailed,
  })),
  Match.tag("SchemaError", () => ({
    reason: "persist" as const,
    message: gmailPersistFailed,
  })),
  Match.exhaustive,
);

const cursorKey = (cursor: string | null): string => (cursor === null ? "none" : cursor);

/**
 * Fetches the in-label and, for each subscription, its senders' recent mail, writes one `raw_intake` row per new message, and stores
 * the Gmail history id in `fetch_cursor`. Does not write `canonical_intake`.
 */
export const fetchGmailNew = (
  gmail: GmailClientShape,
  repo: RawIntakeRepoShape,
  label: string,
  cursor: string | null,
  subscriptions: ReadonlyArray<SubscriptionQuery> = [],
) =>
  Effect.gen(function* () {
    const normalized = cursor === null || cursor.trim() === "" ? null : cursor.trim();
    const searching = subscriptions.length > 0;
    const knownIds = normalized === null && !searching ? [] : yield* repo.knownExternalIds;
    const now = yield* DateTime.now;
    const page = yield* gmail.fetchLabeled({
      label,
      cursor: normalized,
      knownIds,
      subscriptions: subscriptions.map((subscription) => ({
        consumer: subscription.consumer,
        kind: subscription.kind,
        senders: subscription.senders,
        after: jobAlertFloor(DateTime.toDate(now), subscription.days),
      })),
    });
    if (page.cursor.trim() === "") {
      return yield* Effect.fail(new GmailAccessError({ message: gmailAccessMessages.unreadable }));
    }
    const fetchedAt = DateTime.formatIso(yield* DateTime.now);
    const encodedRows: Array<{ readonly externalId: string; readonly payload: string }> = [];
    for (const message of page.messages) {
      const encoded = yield* Schema.encodeEffect(GmailMessage)(message).pipe(
        Effect.catchTag("SchemaError", () =>
          Effect.fail(new GmailAccessError({ message: gmailAccessMessages.unreadable })),
        ),
      );
      encodedRows.push({
        externalId: message.id,
        payload: JSON.stringify(encoded),
      });
    }
    const inserted = yield* repo.commitFetch({
      rows: encodedRows,
      fetchedAt,
      fetchedCursor: cursorKey(normalized),
      cursor: page.cursor,
      notice: page.notice,
    });
    return inserted.map(
      (externalId): RawIntake => ({
        sourceType: "gmail",
        externalId,
      }),
    );
  }).pipe(
    Effect.tapError((error) =>
      repo
        .recordLastError(describeFetchFailure(error).message)
        .pipe(Effect.catch(() => Effect.void)),
    ),
  );
