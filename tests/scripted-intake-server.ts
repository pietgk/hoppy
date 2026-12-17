import { appendFileSync } from "node:fs";
import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { ConfigProvider, Effect, Layer } from "effect";
import { IntakeHandler } from "../packages/intake/src/handler.ts";
import { IntakeTest } from "../packages/intake/src/runtime.ts";
import { IntakeServer } from "../packages/intake/src/server.ts";
import { withStderrLogs } from "../packages/intake/src/stderr-logger.ts";
import { type GmailScript, newMailbox, scriptedGmail } from "./gmail-http-script.ts";

const env = {
  HOPPY_INTAKE_DB_PATH: process.env.HOPPY_INTAKE_DB_PATH ?? ":memory:",
  GMAIL_CLIENT_ID: "example-client-id",
  GMAIL_CLIENT_SECRET: "example-client-secret",
  GMAIL_REFRESH_TOKEN: "example-refresh-token",
  GMAIL_LABEL_IN: "Hoppy/In",
  // A test-only name, so a HOPPY_JOB_ALERT_FROM in the developer's shell never reaches the script.
  ...(process.env.SCRIPTED_JOB_ALERT_FROM
    ? { HOPPY_JOB_ALERT_FROM: process.env.SCRIPTED_JOB_ALERT_FROM }
    : {}),
};
/** The parent reads these lines to see what Hoppy intake asked the scripted mailbox to change. */
const writeLog = process.env.SCRIPTED_GMAIL_WRITE_LOG;
const readLog = process.env.SCRIPTED_GMAIL_READ_LOG;
const mailbox = {
  ...newMailbox(),
  onHistory: () => {
    if (readLog !== undefined) appendFileSync(readLog, "history\n");
  },
  onWrite: (entry: {
    path: string;
    body: unknown;
    authorization: string | undefined;
    outcome: string;
  }) => {
    if (writeLog !== undefined) appendFileSync(writeLog, `${JSON.stringify(entry)}\n`);
  },
};
const intake = IntakeTest.pipe(
  Layer.provide(
    scriptedGmail([], [], (process.env.SCRIPTED_GMAIL_SCRIPT ?? "replay") as GmailScript, mailbox),
  ),
  Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnvRecord(env))),
);
/** The parent reads these lines to see which write-back requests Hoppy intake received. */
const callLog = process.env.SCRIPTED_INTAKE_CALL_LOG;
const logged = Layer.effect(
  IntakeHandler,
  Effect.gen(function* () {
    const handler = yield* IntakeHandler;
    return IntakeHandler.of({
      ...handler,
      requestWriteback: (request) =>
        Effect.sync(() => {
          if (callLog !== undefined) appendFileSync(callLog, "request_writeback\n");
        }).pipe(Effect.andThen(handler.requestWriteback(request))),
    });
  }),
).pipe(Layer.provide(intake));
withStderrLogs(
  Layer.launch(
    IntakeServer.pipe(
      Layer.provide(Layer.mergeAll(intake, logged)),
      Layer.provide(NodeServices.layer),
    ),
  ),
).pipe(NodeRuntime.runMain);
