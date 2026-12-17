import { type IntakeSourceType, jobAlertKind, type WritebackAction } from "@hoppy/shared";
import { Context, Effect, Layer, Schema } from "effect";
import type { RawIntake } from "./dedupe.ts";
import { GmailClient, GmailMessage } from "./gmail-client.ts";
import { gmailJobAlerts, gmailLabel, gmailLabelHandled } from "./gmail-config.ts";
import { describeFetchFailure, fetchGmailNew, gmailSourceId } from "./gmail-source.ts";
import { RawIntakeRepo } from "./raw-intake-repo.ts";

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
  readonly describe: (payload: string) => {
    readonly kind: string;
    readonly title: string;
    readonly summary: string;
  };
  readonly fetchNew: (
    cursor: string | null,
  ) => Effect.Effect<ReadonlyArray<RawIntake>, IntakeSourceError>;
  /**
   * Makes the origin show the outcome of an action on one item. The origin is a view of
   * Hoppy core's state, never its source (ADR 0001). Applying an action twice is harmless.
   */
  readonly applyWriteback: (
    externalId: string,
    action: typeof WritebackAction.Type,
  ) => Effect.Effect<void, IntakeSourceError>;
}

export class IntakeSources extends Context.Service<
  IntakeSources,
  {
    readonly get: (type: IntakeSourceType) => Effect.Effect<IntakeSource, UnknownIntakeSource>;
  }
>()("@hoppy/intake/IntakeSources") {}

/** Gmail intake source. `GmailClient`, `RawIntakeRepo`, and intake.db are supplied by the layer. */
export const IntakeSourcesLive = Layer.effect(
  IntakeSources,
  Effect.gen(function* () {
    const gmailClient = yield* GmailClient;
    const repo = yield* RawIntakeRepo;
    const labelIn = yield* gmailLabel;
    const labelHandled = yield* gmailLabelHandled;
    const jobAlerts = yield* gmailJobAlerts;
    const gmail: IntakeSource = {
      id: gmailSourceId,
      type: "gmail",
      enabled: true,
      describe: (payload) => {
        const decoded = Schema.decodeUnknownOption(Schema.fromJsonString(GmailMessage))(payload);
        return decoded._tag === "Some"
          ? {
              kind: decoded.value.jobAlert === true ? jobAlertKind : "gmail",
              title: decoded.value.subject.trim(),
              summary: decoded.value.snippet,
            }
          : { kind: "gmail", title: "", summary: "" };
      },
      fetchNew: (cursor) =>
        fetchGmailNew(gmailClient, repo, labelIn, cursor, jobAlerts).pipe(
          Effect.mapError((error) => {
            const described = describeFetchFailure(error);
            return new IntakeSourceError({ reason: described.reason, message: described.message });
          }),
        ),
      applyWriteback: (externalId, _action) =>
        gmailClient.addLabel({ messageId: externalId, label: labelHandled }).pipe(
          Effect.mapError((error) => {
            const described = describeFetchFailure(error);
            return new IntakeSourceError({ reason: described.reason, message: described.message });
          }),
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
