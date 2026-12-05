#!/usr/bin/env node
import { Layer } from "effect";
import { CoreLive } from "./runtime.ts";
import { runStdioMain } from "./stderr-logger.ts";

runStdioMain("Hoppy core", Layer.launch(CoreLive));
