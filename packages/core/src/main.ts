#!/usr/bin/env node
import { coreFlags, launchLayer } from "@hoppy/shared";
import { Layer } from "effect";
import { CoreLive } from "./runtime.ts";
import { runStdioMain } from "./stderr-logger.ts";

// Arguments after the program come first, then the NAME=value words of the integration's line.
const launch = launchLayer(process.argv.slice(2), coreFlags);

runStdioMain("Hoppy core", Layer.launch(CoreLive.pipe(Layer.provide(launch))));
