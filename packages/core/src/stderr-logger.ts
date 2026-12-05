import { NodeRuntime } from "@effect/platform-node";
import { Cause, Console, Effect, Logger, References } from "effect";

/** MCP stdio reserves stdout for protocol frames. Keep logs on stderr, and quiet. */
export const withStderrLogs = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.provideService(Logger.LogToStderr, true),
    Effect.provideService(References.MinimumLogLevel, "Error"),
  );

/** Each message down the error's `cause` chain once, outermost first. */
const reasonOf = (cause: Cause.Cause<unknown>): string => {
  const messages: Array<string> = [];
  let error = Cause.squash(cause);
  while (error instanceof Error) {
    if (error.message !== "" && !messages.includes(error.message)) messages.push(error.message);
    error = error.cause;
  }
  return messages.length > 0 ? messages.join(": ") : String(Cause.squash(cause));
};

/**
 * Runs a stdio MCP server as the process's main fiber. A startup failure is logged on stderr and
 * ends with one line naming the server and the reason, because a client such as Infinitary shows
 * only the last few stderr lines. `runMain`'s own report stays off: it logs outside
 * `withStderrLogs`, so it would write to stdout, where the client expects protocol frames.
 */
export const runStdioMain = <E>(server: string, effect: Effect.Effect<never, E>): void =>
  NodeRuntime.runMain(
    withStderrLogs(
      effect.pipe(
        Effect.tapCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.void
            : Effect.logError(cause).pipe(
                Effect.andThen(Console.error(`${server} stopped: ${reasonOf(cause)}`)),
              ),
        ),
      ),
    ),
    { disableErrorReporting: true },
  );
