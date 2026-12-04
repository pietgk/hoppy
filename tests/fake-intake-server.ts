/**
 * Stand-in for Hoppy intake in the core journey test: the three tools of the intake handoff
 * (ADR 0006) over stdio, with one placeholder message. It keeps its state in memory, so a new
 * process delivers the message again, as a lost acknowledgement would.
 * Hoppy intake itself is exercised against Gmail fixtures in its own package.
 */
import { appendFileSync } from "node:fs";
import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Effect, Layer, Schema } from "effect";
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai";

const Intake = Schema.Struct({
  id: Schema.String,
  sourceType: Schema.String,
  subject: Schema.String,
  snippet: Schema.String,
});

const example = {
  id: "gmail_examplemessage1",
  sourceType: "gmail",
  subject: "Application received — Example Co",
  snippet: "Thanks for applying to Example Co",
};
const intakes = [example];
const acknowledged = new Set<string>();

const ListNewIntakes = Tool.make("list_new_intakes", {
  parameters: Schema.Struct({ limit: Schema.optional(Schema.Number) }),
  success: Schema.Struct({ intakes: Schema.Array(Intake) }),
});
const GetIntake = Tool.make("get_intake", {
  parameters: Schema.Struct({ id: Schema.String }),
  success: Intake,
});
const AckIntakes = Tool.make("ack_intakes", {
  parameters: Schema.Struct({ ids: Schema.Array(Schema.String) }),
  success: Schema.Struct({ acknowledged: Schema.Number }),
});

const tools = Toolkit.make(ListNewIntakes, GetIntake, AckIntakes);

const handlers = tools.toLayer({
  list_new_intakes: () =>
    Effect.succeed({ intakes: intakes.filter((intake) => !acknowledged.has(intake.id)) }),
  get_intake: ({ id }) =>
    Effect.succeed(intakes.find((intake) => intake.id === id) ?? { ...example, id }),
  ack_intakes: ({ ids }) =>
    Effect.sync(() => {
      for (const id of ids) acknowledged.add(id);
      const log = process.env.FAKE_INTAKE_ACK_LOG;
      if (log !== undefined) appendFileSync(log, `${ids.join(",")}\n`);
      return { acknowledged: ids.length };
    }),
});

const server = McpServer.layerStdio({
  name: "fake-intake",
  version: "0.0.0",
  protocols: [McpProtocol.v2025_11_25],
  registrations: McpServer.toolkit(tools).pipe(Layer.provide(handlers)),
});

Layer.launch(server.pipe(Layer.provide(NodeServices.layer))).pipe(NodeRuntime.runMain);
