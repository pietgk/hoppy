/**
 * Stand-in for Hoppy intake in the core journey test: the three tools of the intake handoff
 * (ADR 0006) over stdio, with one placeholder message. It keeps its state in memory, so a new
 * process delivers the message again, as a lost acknowledgement would.
 * Hoppy intake itself is exercised against Gmail fixtures in its own package.
 */
import { appendFileSync } from "node:fs";
import { NodeRuntime, NodeServices } from "@effect/platform-node";
import {
  AckIntakesResult,
  CanonicalIntake,
  IntakeList,
  RequestWritebackRequest,
  RequestWritebackResult,
  UnknownWritebackTarget,
} from "@hoppy/shared";
import { Effect, Layer, Schema } from "effect";
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai";

const spawnLog = process.env.FAKE_INTAKE_SPAWN_LOG;
if (spawnLog !== undefined) appendFileSync(spawnLog, "started\n");
const argvLog = process.env.FAKE_INTAKE_ARGV_LOG;
if (argvLog !== undefined) appendFileSync(argvLog, `${JSON.stringify(process.argv.slice(2))}\n`);

const example = {
  id: "gmail_examplemessage1",
  sourceType: "gmail" as const,
  dedupeKey: "gmail\u001fexamplemessage1",
  sourceId: "src_gmail",
  externalId: "examplemessage1",
  kind: "gmail",
  routedTo: [] as Array<string>,
  firstSeenAt: "2024-01-01T00:00:00.000Z",
  deliveredAt: null,
  title: "Application received — Example Co",
  summary: "Thanks for applying to Example Co",
};
const intakes = [example];
const acknowledged = new Set<string>();

const ListNewIntakes = Tool.make("list_new_intakes", {
  parameters: Schema.Struct({ limit: Schema.optional(Schema.Number) }),
  success: IntakeList,
});
const GetIntake = Tool.make("get_intake", {
  parameters: Schema.Struct({ id: Schema.String }),
  success: CanonicalIntake,
});
const AckIntakes = Tool.make("ack_intakes", {
  parameters: Schema.Struct({ ids: Schema.Array(Schema.String) }),
  success: AckIntakesResult,
});

/** Always rejects, so a test can see a tool's own error leave the connection open. */
const RequestWriteback = Tool.make("request_writeback", {
  parameters: RequestWritebackRequest,
  success: RequestWritebackResult,
  failure: UnknownWritebackTarget,
});

const tools = Toolkit.make(ListNewIntakes, GetIntake, AckIntakes, RequestWriteback);

const handlers = tools.toLayer({
  list_new_intakes: () =>
    Effect.succeed({ intakes: intakes.filter((intake) => !acknowledged.has(intake.id)) }),
  get_intake: ({ id }) => {
    // A reply over the client's 16 MiB frame limit, which the client cannot read past.
    if (id === "oversized")
      return Effect.succeed({ ...example, id, summary: "x".repeat(17 << 20) });
    return Effect.succeed(intakes.find((intake) => intake.id === id) ?? { ...example, id });
  },
  request_writeback: ({ sourceId, externalId }) =>
    Effect.fail(new UnknownWritebackTarget({ sourceId, externalId })),
  ack_intakes: ({ ids }) =>
    Effect.sync(() => {
      for (const id of ids) acknowledged.add(id);
      const log = process.env.FAKE_INTAKE_ACK_LOG;
      if (log !== undefined) appendFileSync(log, `${ids.join(",")}\n`);
      return { ids };
    }),
});

const server = McpServer.layerStdio({
  name: "fake-intake",
  version: "0.0.0",
  protocols: [McpProtocol.v2025_11_25],
  registrations: McpServer.toolkit(tools).pipe(Layer.provide(handlers)),
});

Layer.launch(server.pipe(Layer.provide(NodeServices.layer))).pipe(NodeRuntime.runMain);
