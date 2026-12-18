import {
  defaultSubscriptionDays,
  defaultSubscriptionKind,
  maxSubscriptionSenders,
  parseSenders,
  Subscription,
  SubscriptionConsumer,
  SubscriptionDays,
  SubscriptionKind,
} from "@hoppy/shared";
import { Context, DateTime, Effect, Layer, Schema } from "effect";
import { SecureRandom } from "effect/crypto";
import { SqlClient, SqlSchema } from "effect/sql";

/** The subscription could not be read or saved. Nothing of a write is kept. */
export class SubscriptionStoreError extends Schema.TaggedError<SubscriptionStoreError>()(
  "SubscriptionStoreError",
  { message: Schema.String },
) {}

/** The senders are empty, too many, or hold an entry that is not an address or a domain. */
export class InvalidSubscription extends Schema.TaggedError<InvalidSubscription>()(
  "InvalidSubscription",
  { message: Schema.String },
) {}

export class SubscriptionNotFound extends Schema.TaggedError<SubscriptionNotFound>()(
  "SubscriptionNotFound",
  { consumer: Schema.String },
) {}

/** The caller's label for who made the change. It is recorded, not authenticated. */
const Actor = Schema.String.check(Schema.isPattern(/\S/));

export const SubscribeRequest = Schema.Struct({
  consumer: SubscriptionConsumer,
  /** Full addresses or domains, never a Gmail query. */
  senders: Schema.Array(Schema.String).check(Schema.isMinLength(1)),
  days: Schema.optional(SubscriptionDays),
  kind: Schema.optional(SubscriptionKind),
  actor: Actor,
});
export type SubscribeRequest = typeof SubscribeRequest.Type;

export const UnsubscribeRequest = Schema.Struct({ consumer: SubscriptionConsumer, actor: Actor });
export type UnsubscribeRequest = typeof UnsubscribeRequest.Type;

export const SubscriptionList = Schema.Struct({ subscriptions: Schema.Array(Subscription) });

const Row = Schema.Struct({
  consumer: Schema.String,
  senders: Schema.fromJsonString(Schema.Array(Schema.String)),
  days: Schema.Int,
  kind: Schema.String,
  updatedAt: Schema.String,
});
const Empty = Schema.Struct({});

export class SubscriptionStore extends Context.Service<
  SubscriptionStore,
  {
    /** Every subscription, by consumer name. */
    readonly list: () => Effect.Effect<ReadonlyArray<Subscription>, SubscriptionStoreError>;
    /** Creates or replaces the consumer's subscription and logs the change in one transaction. */
    readonly subscribe: (
      request: SubscribeRequest,
    ) => Effect.Effect<Subscription, SubscriptionStoreError | InvalidSubscription>;
    /** Removes the consumer's subscription and logs it. Cards already routed keep their route. */
    readonly unsubscribe: (
      request: UnsubscribeRequest,
    ) => Effect.Effect<{ consumer: string }, SubscriptionStoreError | SubscriptionNotFound>;
  }
>()("@hoppy/core/SubscriptionStore") {}

export const SubscriptionStoreLive = Layer.effect(
  SubscriptionStore,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const random = yield* SecureRandom.SecureRandom;

    const all = SqlSchema.findAll({
      Request: Empty,
      Result: Row,
      execute: () => sql`
        SELECT consumer, senders, days, kind, updated_at AS updatedAt
        FROM subscription ORDER BY consumer
      `,
    });
    const exists = SqlSchema.findAll({
      Request: Schema.Struct({ consumer: Schema.String }),
      Result: Schema.Struct({ consumer: Schema.String }),
      execute: (request) =>
        sql`SELECT consumer FROM subscription WHERE consumer = ${request.consumer}`,
    });

    const failed = (fallback: string) => ({
      SqlError: () => Effect.fail(new SubscriptionStoreError({ message: fallback })),
      SchemaError: () => Effect.fail(new SubscriptionStoreError({ message: fallback })),
    });

    const log = (consumer: string, action: string, actor: string, payload: unknown, at: string) =>
      Effect.gen(function* () {
        yield* sql`
          INSERT INTO subscription_log (id, consumer, action, actor, payload, at)
          VALUES (
            ${`sublog_${yield* random.uuidV4()}`}, ${consumer}, ${action}, ${actor},
            ${JSON.stringify(payload)}, ${at}
          )
        `;
      });

    const list = () =>
      all({}).pipe(
        Effect.map((rows) => rows.map((row) => ({ ...row }))),
        Effect.catchTags(failed("Failed to read the subscriptions")),
      );

    const subscribe = (request: SubscribeRequest) =>
      Effect.gen(function* () {
        const parsed = parseSenders(request.senders.join(" "));
        if (parsed.rejected.length > 0) {
          return yield* new InvalidSubscription({
            message: `Not an address or a domain: ${parsed.rejected.join(", ")}. A subscription names senders, never a Gmail query.`,
          });
        }
        if (parsed.valid.length === 0 || parsed.valid.length > maxSubscriptionSenders) {
          return yield* new InvalidSubscription({
            message: `A subscription names 1 to ${maxSubscriptionSenders} senders`,
          });
        }
        const stored = {
          consumer: request.consumer,
          senders: parsed.valid,
          days: request.days ?? defaultSubscriptionDays,
          kind: request.kind ?? defaultSubscriptionKind,
        };
        return yield* sql
          .withTransaction(
            Effect.gen(function* () {
              const replaced = (yield* exists({ consumer: stored.consumer })).length > 0;
              const at = DateTime.formatIso(yield* DateTime.now);
              yield* sql`
                INSERT INTO subscription (consumer, senders, days, kind, updated_at)
                VALUES (
                  ${stored.consumer}, ${JSON.stringify(stored.senders)}, ${stored.days},
                  ${stored.kind}, ${at}
                )
                ON CONFLICT (consumer) DO UPDATE SET
                  senders = excluded.senders,
                  days = excluded.days,
                  kind = excluded.kind,
                  updated_at = excluded.updated_at
              `;
              yield* log(
                stored.consumer,
                replaced ? "replaced" : "subscribed",
                request.actor,
                stored,
                at,
              );
              return { ...stored, updatedAt: at };
            }),
          )
          .pipe(Effect.catchTags(failed("Failed to save the subscription")));
      });

    const unsubscribe = (request: UnsubscribeRequest) =>
      sql
        .withTransaction(
          Effect.gen(function* () {
            if ((yield* exists({ consumer: request.consumer })).length === 0) {
              return yield* new SubscriptionNotFound({ consumer: request.consumer });
            }
            const at = DateTime.formatIso(yield* DateTime.now);
            yield* sql`DELETE FROM subscription WHERE consumer = ${request.consumer}`;
            yield* log(request.consumer, "unsubscribed", request.actor, {}, at);
            return { consumer: request.consumer };
          }),
        )
        .pipe(Effect.catchTags(failed("Failed to remove the subscription")));

    return { list, subscribe, unsubscribe };
  }),
);
