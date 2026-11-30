#!/usr/bin/env node
import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Layer } from "effect";
import { CoreServer } from "./server.ts";
import { withStderrLogs } from "./stderr-logger.ts";

withStderrLogs(Layer.launch(CoreServer.pipe(Layer.provide(NodeServices.layer)))).pipe(
  NodeRuntime.runMain,
);
