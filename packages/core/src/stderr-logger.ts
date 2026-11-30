import { Effect, Logger, References } from "effect";

/** MCP stdio reserves stdout for protocol frames. Keep logs on stderr, and quiet. */
export const withStderrLogs = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.provideService(Logger.LogToStderr, true),
    Effect.provideService(References.MinimumLogLevel, "Error"),
  );
