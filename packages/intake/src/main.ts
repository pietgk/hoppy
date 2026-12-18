#!/usr/bin/env node
import { intakeFlags, launchLayer } from "@hoppy/shared";
import { Layer } from "effect";
import { IntakeLive } from "./runtime.ts";
import { runStdioMain } from "./stderr-logger.ts";

// Hoppy core passes the arguments it was given that concern intake.
const launch = launchLayer(process.argv.slice(2), intakeFlags);

runStdioMain("Hoppy intake", Layer.launch(IntakeLive.pipe(Layer.provide(launch))));
