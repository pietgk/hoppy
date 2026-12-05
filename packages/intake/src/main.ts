#!/usr/bin/env node
import { Layer } from "effect";
import { IntakeLive } from "./runtime.ts";
import { runStdioMain } from "./stderr-logger.ts";

runStdioMain("Hoppy intake", Layer.launch(IntakeLive));
