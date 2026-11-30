#!/usr/bin/env node
import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Layer } from "effect";
import { IntakeServer } from "./server.ts";
import { withStderrLogs } from "./stderr-logger.ts";

withStderrLogs(Layer.launch(IntakeServer.pipe(Layer.provide(NodeServices.layer)))).pipe(
  NodeRuntime.runMain,
);
