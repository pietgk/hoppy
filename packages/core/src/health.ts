import type { IntakeFailureReason, IntakeHealth as IntakeHealthState } from "@hoppy/shared";
import { Context, DateTime, Effect, Layer, Ref } from "effect";

/**
 * The outcome of Hoppy core's last intake pull, kept in memory. Hoppy core records only when
 * a fetch worked and why the latest one failed, never any mail words. A restart forgets it
 * and the first pull sets it again.
 */
export class IntakeHealth extends Context.Service<
  IntakeHealth,
  {
    readonly current: () => Effect.Effect<IntakeHealthState>;
    readonly recordGood: () => Effect.Effect<void>;
    /** `since` keeps the time of the first failure of a run until a fetch works again. */
    readonly recordFailure: (reason: IntakeFailureReason) => Effect.Effect<void>;
  }
>()("@hoppy/core/IntakeHealth") {}

export const IntakeHealthLive = Layer.effect(
  IntakeHealth,
  Effect.gen(function* () {
    const state = yield* Ref.make<IntakeHealthState>({ lastGoodFetchAt: null, failure: null });
    const now = Effect.map(DateTime.now, DateTime.formatIso);
    return {
      current: () => Ref.get(state),
      recordGood: () =>
        Effect.flatMap(now, (at) => Ref.set(state, { lastGoodFetchAt: at, failure: null })),
      recordFailure: (reason) =>
        Effect.flatMap(now, (at) =>
          Ref.update(state, (before) => ({
            lastGoodFetchAt: before.lastGoodFetchAt,
            failure: { reason, since: before.failure?.since ?? at },
          })),
        ),
    };
  }),
);
