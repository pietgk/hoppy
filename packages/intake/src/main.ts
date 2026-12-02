#!/usr/bin/env node
import { NodeRuntime } from "@effect/platform-node";
import { Layer } from "effect";
import { IntakeLive } from "./runtime.ts";
import { withStderrLogs } from "./stderr-logger.ts";

withStderrLogs(Layer.launch(IntakeLive)).pipe(NodeRuntime.runMain);
