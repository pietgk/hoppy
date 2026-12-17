import { isAbsolute } from "node:path";
import { Config, Context, DateTime, Effect, Layer, Schema } from "effect";
import { SecureRandom } from "effect/crypto";
import { ChildProcess } from "effect/process";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";
import { SqlClient, SqlSchema } from "effect/sql";
import { receivedActor } from "./board-store.ts";

export class Dispatch extends Context.Service<Dispatch, { readonly run: Effect.Effect<void> }>()(
  "@hoppy/core/Dispatch",
) {}

export const DispatchLive = Layer.effect(
  Dispatch,
  Effect.gen(function* () {
    const bot = yield* Config.String("HOPPY_DUTY_BOT").pipe(Config.withDefault(""));
    if (!bot) return { run: Effect.logInfo("dispatch disabled") };
    if (!isAbsolute(bot)) return { run: Effect.logError("Expected an absolute duty bot path") };
    const spawner = yield* ChildProcessSpawner;
    const random = yield* SecureRandom.SecureRandom;
    const sql = yield* SqlClient.SqlClient;
    const next = SqlSchema.findAll({
      Request: Schema.Struct({}),
      Result: Schema.Struct({ cardId: Schema.String, itemId: Schema.String }),
      execute: () => sql`
      SELECT c.id AS cardId, c.intake_item_id AS itemId
      FROM board_card c JOIN intake_item i ON i.id = c.intake_item_id
      WHERE i.intake_status = 'new' AND NOT EXISTS (
        SELECT 1 FROM intake_event e WHERE e.card_id = c.id AND e.type = 'dispatched'
      ) ORDER BY c.rowid LIMIT 100`,
    });
    const pass = Effect.gen(function* () {
      for (const { cardId, itemId } of yield* next({})) {
        // A card may have moved while a previous delivery was waiting for its receipt.
        const current =
          yield* sql`SELECT 1 FROM intake_item WHERE id = ${itemId} AND intake_status = 'new'`;
        if (!current.length) continue;
        const command = ChildProcess.make(bot, [cardId], {
          env: { PATH: "/usr/bin:/bin" },
          extendEnv: false,
          stdin: "ignore",
          stdout: "ignore",
          stderr: "ignore",
          forceKillAfter: "1 second",
        });
        const accepted = yield* spawner
          .exitCode(command)
          .pipe(
            Effect.timeout("10 seconds"),
            Effect.match({ onFailure: () => false, onSuccess: (code) => code === 0 }),
          );
        if (!accepted) {
          yield* Effect.logError("Duty bot did not accept a card");
          continue;
        }
        const at = DateTime.formatIso(yield* DateTime.now);
        yield* sql`INSERT INTO intake_event (id, intake_item_id, card_id, type, actor, payload, at)
        VALUES (${`evt_${yield* random.uuidV4()}`}, ${itemId}, ${cardId}, 'dispatched', ${receivedActor}, '{}', ${at})`;
      }
    }).pipe(Effect.catch(() => Effect.logError("Cannot read or record dispatch")));
    return { run: pass };
  }),
);
