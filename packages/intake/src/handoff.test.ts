import assert from "node:assert/strict";
import { it } from "@effect/vitest";
import { ConfigProvider, Effect, Layer } from "effect";
import { McpProtocol, McpTest } from "effect/ai";
import { SqlClient } from "effect/sql";
import { TestClock } from "effect/testing";
import { scriptedGmail } from "../../../tests/gmail-http-script.ts";
import { IntakeHandler } from "./handler.ts";
import { IntakeSources } from "./intake-source.ts";
import { IntakeTest } from "./runtime.ts";
import { IntakeRegistrations } from "./server.ts";

const env = {
  GMAIL_CLIENT_ID: "example-client-id",
  GMAIL_CLIENT_SECRET: "example-client-secret",
  GMAIL_REFRESH_TOKEN: "example-refresh-token",
  GMAIL_LABEL_IN: "Hoppy/In",
};
const layer = (script: "single" | "invalid") =>
  IntakeTest.pipe(
    Layer.provide(scriptedGmail([], [], script)),
    Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnvRecord(env))),
  );

it.effect(
  "issue 3: persisted delivery survives a repeated fetch and acknowledgement is atomic",
  () =>
    Effect.gen(function* () {
      const handler = yield* IntakeHandler;
      const sql = yield* SqlClient.SqlClient;
      const first = yield* handler.listNewIntakes();
      assert.equal(first.intakes.length, 1);
      const intake = first.intakes[0];
      assert.ok(intake);
      assert.equal(intake.title, "Application received — Example Co");
      assert.equal(intake.summary, "Thanks for applying to Example Co");
      assert.equal((yield* handler.listNewIntakes()).intakes[0]?.id, intake.id);
      assert.equal((yield* sql`SELECT id FROM raw_intake`).length, 1);
      assert.equal((yield* sql`SELECT id FROM canonical_intake`).length, 1);
      const failed = yield* Effect.result(handler.ackIntakes([intake.id, "can_missing"]));
      assert.equal(failed._tag, "Failure");
      if (failed._tag === "Failure") {
        assert.equal(failed.failure._tag, "UnknownIntake");
        if (failed.failure._tag === "UnknownIntake")
          assert.deepStrictEqual(failed.failure.ids, ["can_missing"]);
      }
      assert.equal((yield* handler.listNewIntakes()).intakes.length, 1);
      yield* handler.ackIntakes([intake.id, intake.id]);
      const delivered = yield* handler.getIntake(intake.id);
      assert.ok(delivered.deliveredAt);
      yield* TestClock.adjust("1 second");
      yield* handler.ackIntakes([intake.id]);
      assert.equal((yield* handler.getIntake(intake.id)).deliveredAt, delivered.deliveredAt);
      assert.equal((yield* handler.listNewIntakes()).intakes.length, 0);
      const wb = yield* handler.requestWriteback({
        sourceId: intake.sourceId,
        externalId: intake.externalId,
        action: "mark-handled",
      });
      assert.equal(wb.status, "pending");
      const absent = yield* Effect.result(
        handler.requestWriteback({
          sourceId: intake.sourceId,
          externalId: "missing",
          action: "mark-handled",
        }),
      );
      assert.equal(absent._tag, "Failure");
      assert.equal((yield* sql`SELECT id FROM writeback_queue`).length, 1);
    }).pipe(Effect.provide(layer("single"))),
);

it.effect("saved plan: Gmail failure leaves queued raw rows uncanonicalized", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`INSERT INTO raw_intake (id, source_id, external_id, payload, fetched_at, fetched_cursor) VALUES ('raw_waiting', 'src_gmail', 'examplemessage1', '{}', '2024-01-01T00:00:00.000Z', 'none')`;
    const result = yield* Effect.result((yield* IntakeHandler).listNewIntakes());
    assert.equal(result._tag, "Failure");
    if (result._tag === "Failure") assert.equal(result.failure._tag, "IntakeReadError");
    assert.equal((yield* sql`SELECT id FROM canonical_intake`).length, 0);
    const cursor = yield* sql`SELECT cursor FROM fetch_cursor WHERE source_id = 'src_gmail'`;
    assert.equal(cursor[0]?.cursor, null);
  }).pipe(Effect.provide(layer("invalid"))),
);

it.effect("issue 3: MCP registers the five intake tools and rejects invalid limits", () =>
  Effect.gen(function* () {
    const client = yield* McpTest.makeClient(IntakeRegistrations, {
      protocols: [McpProtocol.v2025_11_25],
    });
    const tools = yield* client.listTools();
    assert.deepStrictEqual(tools.tools.map((tool) => tool.name).sort(), [
      "ack_intakes",
      "get_intake",
      "list_new_intakes",
      "process_writebacks",
      "request_writeback",
    ]);
    const listed = yield* client.callTool({ name: "list_new_intakes", arguments: {} });
    assert.equal(listed.isError, false);
    const payload = JSON.parse((listed.content[0] as { text: string }).text) as {
      intakes: Array<{ id: string; sourceId: string; externalId: string }>;
    };
    const item = payload.intakes[0];
    assert.ok(item);
    for (const [name, args] of [
      ["get_intake", { id: item.id }],
      [
        "request_writeback",
        { sourceId: item.sourceId, externalId: item.externalId, action: "mark-handled" },
      ],
      ["ack_intakes", { ids: [item.id] }],
    ] as const) {
      const result = yield* client.callTool({ name, arguments: args });
      assert.equal(result.isError, false);
    }
    for (const [name, args, tag] of [
      ["get_intake", { id: "can_missing" }, "UnknownIntake"],
      ["ack_intakes", { ids: ["can_missing"] }, "UnknownIntake"],
      [
        "request_writeback",
        { sourceId: "src_gmail", externalId: "missing", action: "mark-handled" },
        "UnknownWritebackTarget",
      ],
    ] as const) {
      const result = yield* client.callTool({ name, arguments: args });
      assert.equal(result.isError, true);
      assert.equal(JSON.parse((result.content[0] as { text: string }).text)._tag, tag);
    }
    for (const limit of [0, 101]) {
      const invalid = yield* client.callTool({ name: "list_new_intakes", arguments: { limit } });
      assert.equal(invalid.isError, true);
    }
  }).pipe(Effect.scoped, Effect.provide(layer("single"))),
);

it.effect(
  "ADR 0006: the null-canonical queue survives a crash and lists the oldest 100 first",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`UPDATE intake_source SET enabled = 0 WHERE id = 'src_gmail'`;
      for (let index = 0; index < 101; index++) {
        const id = String(index).padStart(3, "0");
        const at = `2024-01-01T00:00:${String(Math.floor(index / 10)).padStart(2, "0")}.${String(index % 10).padStart(3, "0")}Z`;
        yield* sql`INSERT INTO raw_intake (id, source_id, external_id, payload, fetched_at, fetched_cursor) VALUES (${`raw_${id}`}, 'src_gmail', ${`message_${id}`}, '{}', ${at}, 'none')`;
      }
      const handler = yield* IntakeHandler;
      const first = yield* handler.listNewIntakes();
      assert.equal(first.intakes.length, 100);
      assert.equal(first.intakes[0]?.externalId, "message_000");
      assert.equal(first.intakes[99]?.externalId, "message_099");
      assert.equal(first.intakes[0]?.title, "");
      const again = yield* handler.listNewIntakes();
      assert.deepStrictEqual(
        again.intakes.map((item) => item.id),
        first.intakes.map((item) => item.id),
      );
      assert.equal((yield* sql`SELECT id FROM canonical_intake`).length, 101);
    }).pipe(Effect.provide(layer("single"))),
);

it.effect(
  "ADR 0006: a previously fetched raw message is recovered when the next fetch inserts nothing",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`INSERT INTO raw_intake (id, source_id, external_id, payload, fetched_at, fetched_cursor) VALUES ('raw_waiting', 'src_gmail', 'examplemessage1', '{}', '2024-01-01T00:00:00.000Z', 'none')`;
      const listed = yield* (yield* IntakeHandler).listNewIntakes();
      assert.equal(listed.intakes.length, 1);
      assert.equal(listed.intakes[0]?.externalId, "examplemessage1");
      const raw = yield* sql`SELECT canonical_id FROM raw_intake`;
      assert.equal(raw.length, 1);
      assert.equal(raw[0]?.canonical_id, listed.intakes[0]?.id);
    }).pipe(Effect.provide(layer("single"))),
);

it.effect(
  "issue 3: fetching the same Gmail message twice stores one linked raw and canonical intake",
  () =>
    Effect.gen(function* () {
      const source = yield* (yield* IntakeSources).get("gmail");
      yield* source.fetchNew(null);
      yield* source.fetchNew(null);
      const intake = yield* (yield* IntakeHandler).listNewIntakes();
      assert.equal(intake.intakes.length, 1);
      const sql = yield* SqlClient.SqlClient;
      const raw = yield* sql`SELECT canonical_id FROM raw_intake`;
      assert.equal(raw.length, 1);
      assert.equal(raw[0]?.canonical_id, intake.intakes[0]?.id);
      assert.equal((yield* sql`SELECT id FROM canonical_intake`).length, 1);
    }).pipe(Effect.provide(layer("single"))),
);
