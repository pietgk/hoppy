#!/usr/bin/env node
import { NodeHttpClient, NodeRuntime, NodeServices } from "@effect/platform-node";
import { Layer } from "effect";
import { IntakeServer } from "./server.ts";
import { withStderrLogs } from "./stderr-logger.ts";

withStderrLogs(
  Layer.launch(
    IntakeServer.pipe(Layer.provide(NodeHttpClient.layerUndici), Layer.provide(NodeServices.layer)),
  ),
).pipe(NodeRuntime.runMain);
