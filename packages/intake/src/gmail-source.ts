import { randomUUID } from "node:crypto";
import { DateTime, Effect, Schema } from "effect";
import type { SqlClient } from "effect/sql";
import type { RawIntake } from "./dedupe.ts";
import {
  GmailAccessError,
  type GmailClientShape,
  GmailMessage,
  type GmailSettingsShape,
  gmailAccessMessages,
} from "./gmail-client.ts";

/** Seeded intake source id. Matches the `intake_source` row in intake.db. */
export const gmailSourceId = "src_gmail";

export const gmailCredentialsMissing = "Gmail credentials are missing";
export const gmailCredentialsRejected = "Gmail credentials were rejected";
export const gmailPersistFailed = "Failed to store the Gmail fetch";

const cursorKey = (cursor: string | null): string => (cursor === null ? "none" : cursor);

/** Surrogate primary key. Uniqueness is (source_id, external_id), not this id. */
export const newRawIntakeId = (): string => `raw_${randomUUID()}`;

const recordLastError = (sql: SqlClient.SqlClient, message: string) =>
  Effect.gen(function* () {
    const fetchedAt = DateTime.formatIso(yield* DateTime.now);
    yield* sql`
      INSERT INTO fetch_cursor (source_id, cursor, last_fetched_at, last_error)
      VALUES (${gmailSourceId}, ${null}, ${fetchedAt}, ${message})
      ON CONFLICT(source_id) DO UPDATE SET
        last_fetched_at = excluded.last_fetched_at,
        last_error = excluded.last_error
    `;
  });

const failureNote = (error: {
  readonly _tag: string;
  readonly message?: string;
  readonly reason?: string;
}): string | undefined => {
  if (error._tag === "GmailAccessError" && typeof error.message === "string") return error.message;
  if (error._tag === "GmailCredentialsError") {
    return error.reason === "missing" ? gmailCredentialsMissing : gmailCredentialsRejected;
  }
  if (error._tag === "GmailRateLimited") return gmailAccessMessages.rateLimited;
  if (error._tag === "GmailHistoryExpired") return gmailAccessMessages.historyRelisted;
  return undefined;
};

const rememberFailure = (sql: SqlClient.SqlClient, error: { readonly _tag: string }) => {
  const note = failureNote(error);
  return note === undefined
    ? Effect.void
    : recordLastError(sql, note).pipe(Effect.catch(() => Effect.void));
};

/**
 * Fetches the in-label, writes one `raw_intake` row per message, and stores the
 * Gmail history id in `fetch_cursor`. Does not write `canonical_intake`.
 */
export const fetchGmailNew = (
  gmail: GmailClientShape,
  sql: SqlClient.SqlClient,
  settings: GmailSettingsShape,
  cursor: string | null,
) =>
  Effect.gen(function* () {
    const normalized = cursor === null || cursor.trim() === "" ? null : cursor.trim();
    const label = settings.labelIn;
    const KnownId = Schema.Struct({ external_id: Schema.String });
    const knownIds =
      normalized === null
        ? []
        : (yield* Schema.decodeUnknownEffect(Schema.Array(KnownId))(
            yield* sql`SELECT external_id FROM raw_intake WHERE source_id = ${gmailSourceId}`,
          )).map((row) => row.external_id);
    const page = yield* gmail.fetchLabeled({ label, cursor: normalized, knownIds });
    if (page.cursor.trim() === "") {
      return yield* Effect.fail(new GmailAccessError({ message: gmailAccessMessages.unreadable }));
    }
    const fetchedAt = DateTime.formatIso(yield* DateTime.now);
    const fetchedCursor = cursorKey(normalized);
    const encodedRows: Array<{ readonly externalId: string; readonly payload: string }> = [];
    for (const message of page.messages) {
      const encoded = yield* Schema.encodeEffect(GmailMessage)(message).pipe(
        Effect.mapError(() => new GmailAccessError({ message: gmailAccessMessages.unreadable })),
      );
      encodedRows.push({
        externalId: message.id,
        payload: JSON.stringify(encoded),
      });
    }
    const Inserted = Schema.Struct({ external_id: Schema.String });
    const inserted: Array<string> = [];
    yield* sql.withTransaction(
      Effect.gen(function* () {
        for (const row of encodedRows) {
          const returned = yield* Schema.decodeUnknownEffect(Schema.Array(Inserted))(
            yield* sql`
              INSERT INTO raw_intake (
                id, source_id, external_id, payload, fetched_at, fetched_cursor
              )
              VALUES (
                ${newRawIntakeId()},
                ${gmailSourceId},
                ${row.externalId},
                ${row.payload},
                ${fetchedAt},
                ${fetchedCursor}
              )
              ON CONFLICT (source_id, external_id) DO NOTHING
              RETURNING external_id
            `,
          );
          for (const item of returned) inserted.push(item.external_id);
        }
        yield* sql`
          INSERT INTO fetch_cursor (source_id, cursor, last_fetched_at, last_error)
          VALUES (${gmailSourceId}, ${page.cursor}, ${fetchedAt}, ${page.notice})
          ON CONFLICT(source_id) DO UPDATE SET
            cursor = excluded.cursor,
            last_fetched_at = excluded.last_fetched_at,
            last_error = excluded.last_error
        `;
      }),
    );
    return inserted.map(
      (externalId): RawIntake => ({
        sourceType: "gmail",
        externalId,
      }),
    );
  }).pipe(Effect.tapError((error) => rememberFailure(sql, error)));
