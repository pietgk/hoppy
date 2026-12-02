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

/** Same source, message, and cursor retry to one primary key. A new cursor is a new row. */
export const rawIntakeId = (sourceId: string, externalId: string, cursor: string | null): string =>
  `raw_${sourceId}_${externalId}_${cursorKey(cursor)}`;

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

const rememberAccessError = (
  sql: SqlClient.SqlClient,
  error: { readonly _tag: string; readonly message?: string },
) =>
  error._tag === "GmailAccessError" && typeof error.message === "string"
    ? recordLastError(sql, error.message).pipe(Effect.catch(() => Effect.void))
    : Effect.void;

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
    const page = yield* gmail.fetchLabeled({ label, cursor: normalized });
    if (page.cursor.trim() === "") {
      return yield* Effect.fail(new GmailAccessError({ message: gmailAccessMessages.unreadable }));
    }
    const fetchedAt = DateTime.formatIso(yield* DateTime.now);
    const rows: Array<{
      readonly id: string;
      readonly externalId: string;
      readonly payload: string;
    }> = [];
    for (const message of page.messages) {
      const encoded = yield* Schema.encodeEffect(GmailMessage)(message).pipe(
        Effect.mapError(() => new GmailAccessError({ message: gmailAccessMessages.unreadable })),
      );
      rows.push({
        id: rawIntakeId(gmailSourceId, message.id, normalized),
        externalId: message.id,
        payload: JSON.stringify(encoded),
      });
    }
    yield* sql.withTransaction(
      Effect.gen(function* () {
        for (const row of rows) {
          yield* sql`
            INSERT OR IGNORE INTO raw_intake (
              id, source_id, external_id, payload, fetched_at
            )
            VALUES (
              ${row.id}, ${gmailSourceId}, ${row.externalId}, ${row.payload}, ${fetchedAt}
            )
          `;
        }
        yield* sql`
          INSERT INTO fetch_cursor (source_id, cursor, last_fetched_at, last_error)
          VALUES (${gmailSourceId}, ${page.cursor}, ${fetchedAt}, ${null})
          ON CONFLICT(source_id) DO UPDATE SET
            cursor = excluded.cursor,
            last_fetched_at = excluded.last_fetched_at,
            last_error = NULL
        `;
      }),
    );
    return rows.map(
      (row): RawIntake => ({
        sourceType: "gmail",
        externalId: row.externalId,
      }),
    );
  }).pipe(Effect.tapError((error) => rememberAccessError(sql, error)));
