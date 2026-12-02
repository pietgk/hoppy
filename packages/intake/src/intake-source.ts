import type { IntakeSourceType } from "@hoppy/shared";
import { Context, Effect, Layer, Schema } from "effect";
import { SqlClient } from "effect/sql";
import type { RawIntake } from "./dedupe.ts";
import { GmailClient, GmailSettings, gmailAccessMessages } from "./gmail-client.ts";
import {
  fetchGmailNew,
  gmailCredentialsMissing,
  gmailCredentialsRejected,
  gmailPersistFailed,
  gmailSourceId,
} from "./gmail-source.ts";

export class IntakeSourceError extends Schema.TaggedError<IntakeSourceError>()(
  "IntakeSourceError",
  {
    reason: Schema.Literals(["credentials", "access", "persist", "rate-limit"]),
    message: Schema.String,
  },
) {}

export class UnknownIntakeSource extends Schema.TaggedError<UnknownIntakeSource>()(
  "UnknownIntakeSource",
  {
    type: Schema.String,
  },
) {}

/**
 * Pluggable origin of intake items.
 * Register an implementation only in `IntakeSourcesLive` below.
 * Hoppy core does not construct sources.
 */
export interface IntakeSource {
  readonly id: string;
  readonly type: IntakeSourceType;
  readonly enabled: boolean;
  readonly fetchNew: (
    cursor: string | null,
  ) => Effect.Effect<ReadonlyArray<RawIntake>, IntakeSourceError>;
}

const isRecord = (error: unknown): error is Record<string, unknown> =>
  typeof error === "object" && error !== null;

const toIntakeSourceError = (error: unknown): IntakeSourceError => {
  if (!isRecord(error)) {
    return new IntakeSourceError({ reason: "persist", message: gmailPersistFailed });
  }
  if (error._tag === "GmailCredentialsError") {
    return new IntakeSourceError({
      reason: "credentials",
      message: error.reason === "missing" ? gmailCredentialsMissing : gmailCredentialsRejected,
    });
  }
  if (error._tag === "GmailAccessError" && typeof error.message === "string") {
    return new IntakeSourceError({ reason: "access", message: error.message });
  }
  if (error._tag === "GmailRateLimited") {
    return new IntakeSourceError({
      reason: "rate-limit",
      message: gmailAccessMessages.rateLimited,
    });
  }
  if (error._tag === "GmailHistoryExpired") {
    return new IntakeSourceError({
      reason: "access",
      message: gmailAccessMessages.historyRelisted,
    });
  }
  return new IntakeSourceError({ reason: "persist", message: gmailPersistFailed });
};

export class IntakeSources extends Context.Service<
  IntakeSources,
  {
    readonly get: (type: IntakeSourceType) => Effect.Effect<IntakeSource, UnknownIntakeSource>;
  }
>()("@hoppy/intake/IntakeSources") {}

/** Gmail intake source. `GmailClient` and intake.db are supplied by the layer. */
export const IntakeSourcesLive = Layer.effect(
  IntakeSources,
  Effect.gen(function* () {
    const gmailClient = yield* GmailClient;
    const sql = yield* SqlClient.SqlClient;
    const settings = yield* GmailSettings;
    const gmail: IntakeSource = {
      id: gmailSourceId,
      type: "gmail",
      enabled: true,
      fetchNew: (cursor) =>
        fetchGmailNew(gmailClient, sql, settings, cursor).pipe(
          Effect.mapError(toIntakeSourceError),
        ),
    };
    const registered: ReadonlyArray<IntakeSource> = [gmail];
    return {
      get: (type: IntakeSourceType) => {
        const source = registered.find((candidate) => candidate.type === type);
        return source === undefined
          ? Effect.fail(new UnknownIntakeSource({ type }))
          : Effect.succeed(source);
      },
    };
  }),
);
