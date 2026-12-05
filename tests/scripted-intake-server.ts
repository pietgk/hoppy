import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { ConfigProvider, Layer } from "effect";
import { IntakeTest } from "../packages/intake/src/runtime.ts";
import { IntakeServer } from "../packages/intake/src/server.ts";
import { withStderrLogs } from "../packages/intake/src/stderr-logger.ts";
import { scriptedGmail } from "./gmail-http-script.ts";

const env = {
  HOPPY_INTAKE_DB_PATH: process.env.HOPPY_INTAKE_DB_PATH ?? ":memory:",
  GMAIL_CLIENT_ID: "example-client-id",
  GMAIL_CLIENT_SECRET: "example-client-secret",
  GMAIL_REFRESH_TOKEN: "example-refresh-token",
  GMAIL_LABEL_IN: "Hoppy/In",
};
const intake = IntakeTest.pipe(
  Layer.provide(scriptedGmail([], [], "single")),
  Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnvRecord(env))),
);
withStderrLogs(
  Layer.launch(IntakeServer.pipe(Layer.provide(intake), Layer.provide(NodeServices.layer))),
).pipe(NodeRuntime.runMain);
