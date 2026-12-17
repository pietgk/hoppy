import assert from "node:assert/strict";
import { it } from "@effect/vitest";
import { ConfigProvider, Effect, Layer } from "effect";
import { BoardStore } from "../packages/core/src/board-store.ts";
import { IntakeClient } from "../packages/core/src/intake-client.ts";
import { IntakePull } from "../packages/core/src/pull.ts";
import { CorePull } from "../packages/core/src/runtime.ts";
import { IntakeHandler } from "../packages/intake/src/handler.ts";
import { IntakeTest } from "../packages/intake/src/runtime.ts";
import { scriptedGmail } from "./gmail-http-script.ts";

// Intent (ADR 0014): a placeholder alert from a listed sender arrives on the board as kind
// job-alert, and get_card answers its origin so a reader can open the whole mail.

const env = (extra: Record<string, string>) =>
  ConfigProvider.layer(
    ConfigProvider.fromEnvRecord({
      GMAIL_CLIENT_ID: "example-client-id",
      GMAIL_CLIENT_SECRET: "example-client-secret",
      GMAIL_REFRESH_TOKEN: "example-refresh-token",
      GMAIL_LABEL_IN: "Hoppy/In",
      ...extra,
    }),
  );

/** Hoppy core's intake client, wired straight to a real Hoppy intake over scripted Gmail. */
const intakeOverScriptedGmail = (extra: Record<string, string>) =>
  Layer.effect(
    IntakeClient,
    Effect.gen(function* () {
      const handler = yield* IntakeHandler;
      const unsupported = Effect.die("write-back is not under test here");
      return IntakeClient.of({
        listNew: () =>
          handler.listNewIntakes().pipe(
            Effect.map(({ intakes }) => intakes),
            Effect.orDie,
          ),
        ack: (ids) => handler.ackIntakes(ids).pipe(Effect.asVoid, Effect.orDie),
        requestMarkHandled: () => unsupported,
        processWritebacks: () => unsupported,
      });
    }),
  ).pipe(
    Layer.provide(IntakeTest),
    Layer.provide(scriptedGmail([], [], "alerts")),
    Layer.provide(env(extra)),
  );

/** Runs one pull, then `read` on the board it filled. The database closes when this returns. */
const afterPull = <A, E>(
  extra: Record<string, string>,
  read: (store: BoardStore["Service"]) => Effect.Effect<A, E>,
) =>
  Effect.gen(function* () {
    yield* (yield* IntakePull).pullNow();
    return yield* read(yield* BoardStore);
  }).pipe(
    Effect.provide(
      CorePull.pipe(
        Layer.provideMerge(intakeOverScriptedGmail(extra)),
        Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnvRecord({}))),
      ),
    ),
  );

it.effect("a job alert is on the board with kind job-alert and its Gmail message id", () =>
  Effect.gen(function* () {
    yield* afterPull({ HOPPY_JOB_ALERT_FROM: "alerts@example.com" }, (store) =>
      Effect.gen(function* () {
        const board = yield* store.listBoard();
        const kinds = new Map(board.cards.map((card) => [card.title, card.kind]));
        assert.deepStrictEqual(Object.fromEntries(kinds), {
          "3 new roles at Example Co": "job-alert",
          "Roles you saved at Example Co": "job-alert",
          "Application received — Example Co": "gmail",
        });
        const alert = board.cards.find((card) => card.title === "3 new roles at Example Co");
        assert.ok(alert);
        const detail = yield* store.getCard(alert.id);
        assert.deepStrictEqual(detail.origin, { sourceType: "gmail", externalId: "alertmessage1" });
        assert.equal(detail.card.kind, "job-alert");
        assert.equal(detail.intakeItem?.kind, "job-alert");
      }),
    );
  }),
);

it.effect("with no sender setting the alert mail stays off the board", () =>
  Effect.gen(function* () {
    const board = yield* afterPull({}, (store) => store.listBoard());
    assert.deepStrictEqual(board.cards.map((card) => card.title).sort(), [
      "Application received — Example Co",
      "Roles you saved at Example Co",
    ]);
    assert.equal(
      board.cards.some((card) => card.kind === "job-alert"),
      false,
    );
  }),
);
