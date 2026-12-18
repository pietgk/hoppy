import { Context, Duration, Effect, Layer, Schedule, Scope, Semaphore } from "effect";
import { BoardStore } from "./board-store.ts";
import { IntakeHealth } from "./health.ts";
import { IntakeClient, type NewIntake } from "./intake-client.ts";
import { SubscriptionStore } from "./subscription-store.ts";

/** Fixed interval between timer pulls (ADR 0006). */
export const pullInterval = Duration.seconds(60);

const neutralTitle = "(No subject)";

const accepted = (intake: NewIntake) => ({
  id: intake.id,
  dedupeKey: intake.dedupeKey,
  firstSeenAt: intake.firstSeenAt,
  kind: intake.kind.trim() === "" ? intake.sourceType : intake.kind,
  routedTo: intake.routedTo,
  origin: { sourceType: intake.sourceType, externalId: intake.externalId },
  title: (intake.title ?? "").trim() === "" ? neutralTitle : (intake.title ?? ""),
  summary: intake.summary ?? "",
});

export class IntakePull extends Context.Service<
  IntakePull,
  {
    /** Starts a pull in the background unless one is running. Returns at once. */
    readonly request: () => Effect.Effect<void>;
    /** Runs one pull to its end. Failures are logged, never raised. */
    readonly pullNow: () => Effect.Effect<void>;
  }
>()("@hoppy/core/IntakePull") {}

/**
 * Pulls undelivered intakes into the board and acknowledges each id only after its
 * transaction committed. The permit is taken without waiting, so a second trigger leaves
 * the running pull alone, and it is released on every exit.
 */
export const IntakePullLive = Layer.effect(
  IntakePull,
  Effect.gen(function* () {
    const store = yield* BoardStore;
    const client = yield* IntakeClient;
    const health = yield* IntakeHealth;
    const subscriptions = yield* SubscriptionStore;
    const scope = yield* Scope.Scope;
    const gate = yield* Semaphore.make(1);

    const pullOnce = Effect.gen(function* () {
      const subscribed = (yield* subscriptions.list()).map(({ consumer, senders, days, kind }) => ({
        consumer,
        senders,
        days,
        kind,
      }));
      const intakes = yield* client
        .listNew(subscribed)
        .pipe(Effect.tapError((error) => health.recordFailure(error.reason ?? "access")));
      yield* health.recordGood();
      const committed: Array<string> = [];
      for (const intake of intakes) {
        const outcome = yield* store.acceptIntake(accepted(intake)).pipe(
          Effect.as(true),
          Effect.catchTag("BoardWriteError", (error) =>
            Effect.logError(`Could not save intake ${intake.id}: ${error.message}`).pipe(
              Effect.as(false),
            ),
          ),
        );
        if (outcome) committed.push(intake.id);
      }
      if (committed.length > 0) yield* client.ack(committed);
    }).pipe(
      Effect.catchTags({
        IntakeClientError: (error) => Effect.logError(`Intake pull failed: ${error.message}`),
        SubscriptionStoreError: (error) =>
          Effect.logError(`Intake pull skipped, subscriptions unreadable: ${error.message}`),
      }),
      Effect.catchCause((cause) =>
        Effect.logError(`Intake pull failed unexpectedly: ${String(cause)}`),
      ),
    );

    const pullNow = () => gate.withPermitsIfAvailable(1)(pullOnce).pipe(Effect.asVoid);
    const request = () => Effect.forkIn(pullNow(), scope).pipe(Effect.asVoid);

    return { request, pullNow };
  }),
);

/** The fixed timer. It uses the `IntakePull` it is given, and so its gate, so it never overlaps a `list_board` pull. */
export const IntakePullTimer = Layer.effectDiscard(
  Effect.gen(function* () {
    const pull = yield* IntakePull;
    const scope = yield* Scope.Scope;
    yield* Effect.forkIn(pull.pullNow().pipe(Effect.repeat(Schedule.spaced(pullInterval))), scope);
  }),
);
