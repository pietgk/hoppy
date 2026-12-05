import {
  AckIntakesRequest,
  AckIntakesResult,
  CanonicalIntake,
  GetIntakeRequest,
  IntakeList,
  IntakeReadError,
  ListIntakesRequest,
  ProcessWritebacksRequest,
  ProcessWritebacksResult,
  RequestWritebackRequest,
  RequestWritebackResult,
  UnknownIntake,
  UnknownWritebackTarget,
} from "@hoppy/shared";
import { Effect, Layer, Schema } from "effect";
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai";
import { IntakeHandler } from "./handler.ts";

const ListNewIntakes = Tool.make("list_new_intakes", {
  description: "List undelivered canonical intakes.",
  parameters: ListIntakesRequest,
  success: IntakeList,
  failure: IntakeReadError,
});
const GetIntake = Tool.make("get_intake", {
  description: "Read one canonical intake.",
  parameters: GetIntakeRequest,
  success: CanonicalIntake,
  failure: Schema.Union([IntakeReadError, UnknownIntake]),
});
const AckIntakes = Tool.make("ack_intakes", {
  description: "Acknowledge canonical intakes.",
  parameters: AckIntakesRequest,
  success: AckIntakesResult,
  failure: Schema.Union([IntakeReadError, UnknownIntake]),
});
const RequestWriteback = Tool.make("request_writeback", {
  description: "Queue a write-back request.",
  parameters: RequestWritebackRequest,
  success: RequestWritebackResult,
  failure: Schema.Union([IntakeReadError, UnknownWritebackTarget]),
});
const ProcessWritebacks = Tool.make("process_writebacks", {
  description:
    "Apply the pending write-backs among the given ids at their sources, at most 3 per call (the first pending ids in order), then report each id's status and recorded attempt outcomes.",
  parameters: ProcessWritebacksRequest,
  success: ProcessWritebacksResult,
  failure: IntakeReadError,
});
const IntakeTools = Toolkit.make(
  ListNewIntakes,
  GetIntake,
  AckIntakes,
  RequestWriteback,
  ProcessWritebacks,
);
const handlers = Layer.unwrap(
  Effect.gen(function* () {
    const handler = yield* IntakeHandler;
    return IntakeTools.toLayer({
      list_new_intakes: (request) => handler.listNewIntakes(request),
      get_intake: ({ id }) => handler.getIntake(id),
      ack_intakes: ({ ids }) => handler.ackIntakes(ids),
      request_writeback: (request) => handler.requestWriteback(request),
      process_writebacks: ({ ids }) => handler.processWritebacks(ids),
    });
  }),
);
export const IntakeRegistrations = McpServer.toolkit(IntakeTools).pipe(Layer.provide(handlers));
export const IntakeServer = McpServer.layerStdio({
  name: "hoppy-intake",
  version: "0.0.0",
  protocols: [McpProtocol.v2025_11_25],
  registrations: IntakeRegistrations,
});
