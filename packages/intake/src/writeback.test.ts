import assert from "node:assert/strict";
import { it } from "@effect/vitest";
import { writebackBatchSize } from "@hoppy/shared";
import { ConfigProvider, Effect, Fiber, Layer } from "effect";
import { SqlClient } from "effect/sql";
import { TestClock } from "effect/testing";
import {
  newMailbox,
  type ScriptedMailbox,
  scriptedGmail,
} from "../../../tests/gmail-http-script.ts";
import { IntakeHandler, writebackAttemptLimit, writebackAttemptTimeout } from "./handler.ts";
import { IntakeTest } from "./runtime.ts";

/** Issue 6: Gmail label write-back, through the handler and a scripted Gmail. */
const env = {
  GMAIL_CLIENT_ID: "example-client-id",
  GMAIL_CLIENT_SECRET: "example-client-secret",
  GMAIL_REFRESH_TOKEN: "example-refresh-token",
  GMAIL_LABEL_IN: "Hoppy/In",
};
const layer = (mailbox: ScriptedMailbox, extra: Record<string, string> = {}) =>
  IntakeTest.pipe(
    Layer.provide(scriptedGmail([], [], "single", mailbox)),
    Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnvRecord({ ...env, ...extra }))),
  );

/** Fetches the example message so that it can be a write-back target. */
const requested = Effect.gen(function* () {
  const handler = yield* IntakeHandler;
  const intake = (yield* handler.listNewIntakes()).intakes[0];
  assert.ok(intake);
  return yield* handler.requestWriteback({
    sourceId: intake.sourceId,
    externalId: intake.externalId,
    action: "mark-handled",
  });
});

const queueRows = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql`
    SELECT status, attempts, last_error AS lastError, updated_at AS updatedAt
    FROM writeback_queue
  `;
});

it.effect("a repeated request returns the queued row and adds none", () =>
  Effect.gen(function* () {
    const first = yield* requested;
    const again = yield* requested;
    assert.equal(first.status, "pending");
    assert.equal(again.id, first.id);
    assert.equal((yield* queueRows).length, 1);
  }).pipe(Effect.provide(layer(newMailbox()))),
);

it.effect(
  "processing creates Hoppy/Handled, labels the message once, and marks the row done",
  () => {
    const mailbox = newMailbox();
    return Effect.gen(function* () {
      const handler = yield* IntakeHandler;
      const { id } = yield* requested;
      const first = yield* handler.processWritebacks([id]);
      assert.deepStrictEqual(
        first.writebacks.map(({ status, attempts, lastError }) => [status, attempts, lastError]),
        [["done", 1, null]],
      );
      assert.deepStrictEqual(
        first.writebacks[0]?.outcomes.map(({ attempt, error }) => [attempt, error]),
        [[1, null]],
      );
      assert.deepStrictEqual(mailbox.createdLabels, ["Hoppy/Handled"]);
      assert.deepStrictEqual(mailbox.labeled, [
        {
          messageId: "examplemessage1",
          labelIds: ["Label_H"],
          authorization: "Bearer example-access-token",
        },
      ]);
      yield* handler.processWritebacks([id]);
      assert.equal(mailbox.labeled.length, 1);
      assert.equal((yield* queueRows)[0]?.attempts, 1);
    }).pipe(Effect.provide(layer(mailbox)));
  },
);

it.effect("an existing handled label is reused and GMAIL_LABEL_HANDLED renames it", () => {
  const mailbox = { ...newMailbox(), createdLabels: ["Example/Done"] };
  return Effect.gen(function* () {
    const { id } = yield* requested;
    yield* (yield* IntakeHandler).processWritebacks([id]);
    assert.deepStrictEqual(mailbox.createdLabels, ["Example/Done"]);
    assert.equal(mailbox.labeled[0]?.messageId, "examplemessage1");
  }).pipe(Effect.provide(layer(mailbox, { GMAIL_LABEL_HANDLED: "  Example/Done " })));
});

it.effect(
  "a refused attempt records attempts, last_error and updated_at, then a retry succeeds",
  () => {
    const mailbox = newMailbox(1);
    return Effect.gen(function* () {
      const handler = yield* IntakeHandler;
      const { id } = yield* requested;
      const queuedAt = (yield* queueRows)[0]?.updatedAt;
      yield* TestClock.adjust("1 minute");
      const failed = yield* handler.processWritebacks([id]);
      assert.deepStrictEqual(
        failed.writebacks.map(({ status, attempts, lastError }) => [status, attempts, lastError]),
        [["pending", 1, "Gmail credentials were rejected"]],
      );
      const row = (yield* queueRows)[0];
      assert.notEqual(row?.updatedAt, queuedAt);
      assert.deepStrictEqual(mailbox.labeled, []);
      const retried = yield* handler.processWritebacks([id]);
      assert.deepStrictEqual(
        retried.writebacks.map(({ status, attempts, lastError }) => [status, attempts, lastError]),
        [["done", 2, null]],
      );
      assert.deepStrictEqual(
        retried.writebacks[0]?.outcomes.map(({ attempt, error }) => [attempt, error]),
        [
          [1, "Gmail credentials were rejected"],
          [2, null],
        ],
      );
      assert.equal(mailbox.labeled.length, 1);
      assert.equal((yield* handler.listNewIntakes()).intakes.length, 1);
    }).pipe(Effect.provide(layer(mailbox)));
  },
);

it.effect("a write-back that keeps failing becomes failed and Gmail is not called again", () => {
  const mailbox = newMailbox(writebackAttemptLimit + 1);
  return Effect.gen(function* () {
    const handler = yield* IntakeHandler;
    const { id } = yield* requested;
    for (let attempt = 1; attempt <= writebackAttemptLimit; attempt += 1) {
      const state = (yield* handler.processWritebacks([id])).writebacks[0];
      assert.equal(state?.attempts, attempt);
      assert.equal(state?.status, attempt === writebackAttemptLimit ? "failed" : "pending");
    }
    const refusalsLeft = mailbox.modifyRefusals;
    const after = (yield* handler.processWritebacks([id])).writebacks[0];
    assert.equal(after?.status, "failed");
    assert.equal(after?.attempts, writebackAttemptLimit);
    assert.equal(mailbox.modifyRefusals, refusalsLeft);
    assert.equal((yield* queueRows).length, 1);
  }).pipe(Effect.provide(layer(mailbox)));
});

it.effect("ids that are not in the queue are left out and other pending requests wait", () => {
  const mailbox = newMailbox();
  return Effect.gen(function* () {
    const handler = yield* IntakeHandler;
    const { id } = yield* requested;
    const answer = yield* handler.processWritebacks(["wb_missing"]);
    assert.deepStrictEqual(answer.writebacks, []);
    assert.deepStrictEqual(mailbox.modifyAttempts, []);
    assert.deepStrictEqual(
      (yield* queueRows).map(({ status, attempts }) => [status, attempts]),
      [["pending", 0]],
    );
    assert.equal((yield* handler.processWritebacks([id])).writebacks[0]?.status, "done");
  }).pipe(Effect.provide(layer(mailbox)));
});

it.effect("an attempt whose reply is lost is still reported with every later attempt", () => {
  const mailbox = newMailbox(2);
  return Effect.gen(function* () {
    const handler = yield* IntakeHandler;
    const { id } = yield* requested;
    yield* handler.processWritebacks([id]);
    const answer = (yield* handler.processWritebacks([id])).writebacks[0];
    assert.deepStrictEqual(
      answer?.outcomes.map(({ attempt, error }) => [attempt, error]),
      [
        [1, "Gmail credentials were rejected"],
        [2, "Gmail credentials were rejected"],
      ],
    );
    const stored = yield* (yield* SqlClient.SqlClient)`SELECT COUNT(*) AS n FROM writeback_attempt`;
    assert.equal(stored[0]?.n, 2);
  }).pipe(Effect.provide(layer(mailbox)));
});

it.effect("a call applies at most one batch of pending requests and leaves the rest pending", () =>
  Effect.gen(function* () {
    const handler = yield* IntakeHandler;
    const sql = yield* SqlClient.SqlClient;
    const first = yield* requested;
    const extra = writebackBatchSize + 2;
    const ids = [first.id];
    for (let index = 0; index < extra; index += 1) {
      const external = `backlogmessage${index}`;
      yield* sql`INSERT INTO raw_intake (id, source_id, external_id, payload, fetched_at, fetched_cursor) VALUES (${`raw_${index}`}, 'src_gmail', ${external}, '{}', '2024-01-01T00:00:00.000Z', 'none')`;
      ids.push(
        (yield* handler.requestWriteback({
          sourceId: "src_gmail",
          externalId: external,
          action: "mark-handled",
        })).id,
      );
    }
    const answer = (yield* handler.processWritebacks(ids)).writebacks;
    assert.equal(answer.length, ids.length);
    assert.equal(answer.filter((state) => state.status === "done").length, writebackBatchSize);
    assert.equal(
      answer.filter((state) => state.status === "pending" && state.attempts === 0).length,
      ids.length - writebackBatchSize,
    );
  }).pipe(Effect.provide(layer(newMailbox()))),
);

it.effect("a Gmail call that never answers fails the attempt after the timeout", () => {
  const mailbox = { ...newMailbox(), modifyHangs: true };
  return Effect.gen(function* () {
    const handler = yield* IntakeHandler;
    const { id } = yield* requested;
    const fiber = yield* Effect.forkChild(handler.processWritebacks([id]));
    yield* TestClock.adjust(writebackAttemptTimeout);
    const state = (yield* Fiber.join(fiber)).writebacks[0];
    assert.deepStrictEqual(
      [state?.status, state?.attempts, state?.lastError],
      ["pending", 1, "Write-back attempt timed out"],
    );
    const stamped = "1970-01-01T00:00:08.000Z";
    assert.equal((yield* queueRows)[0]?.updatedAt, stamped);
    assert.equal(state?.outcomes[0]?.at, stamped);
    assert.deepStrictEqual(mailbox.modifyAttempts, ["hung"]);
  }).pipe(Effect.provide(layer(mailbox)));
});
