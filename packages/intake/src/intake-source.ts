import type { IntakeSourceType } from "@hoppy/shared";
import { Context, Effect, Layer, Schema } from "effect";
import type { RawIntake } from "./dedupe.ts";

export class IntakeSourceError extends Schema.TaggedError<IntakeSourceError>()(
  "IntakeSourceError",
  {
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
 * Register an implementation only in `registeredSources` below.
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

/** Stub Gmail source. It returns no items until a real fetch is wired. */
export const gmailIntakeSource: IntakeSource = {
  id: "src_gmail",
  type: "gmail",
  enabled: true,
  fetchNew: () => Effect.succeed([]),
};

const registeredSources: ReadonlyArray<IntakeSource> = [gmailIntakeSource];

export class IntakeSources extends Context.Service<
  IntakeSources,
  {
    readonly get: (type: IntakeSourceType) => Effect.Effect<IntakeSource, UnknownIntakeSource>;
  }
>()("@hoppy/intake/IntakeSources") {}

export const IntakeSourcesLive = Layer.succeed(IntakeSources, {
  get: (type) => {
    const source = registeredSources.find((candidate) => candidate.type === type);
    return source === undefined
      ? Effect.fail(new UnknownIntakeSource({ type }))
      : Effect.succeed(source);
  },
});
