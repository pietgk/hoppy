import { fileURLToPath } from "node:url";
import { Config, Context, Duration, Effect, Exit, Layer, Option, Ref, Schema, Scope } from "effect";
import { McpClient, McpProtocol } from "effect/ai";
import { ChildProcess } from "effect/process";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";

export class IntakeClientError extends Schema.TaggedError<IntakeClientError>()(
  "IntakeClientError",
  { message: Schema.String },
) {}

/**
 * One undelivered canonical intake as Hoppy intake lists it. The shape follows the
 * `list_new_intakes`, `get_intake` and `ack_intakes` contract of the intake handoff (ADR 0006).
 * Subject and snippet are absent when the source had none.
 */
export const NewIntake = Schema.Struct({
  id: Schema.String,
  sourceType: Schema.String,
  subject: Schema.optional(Schema.NullOr(Schema.String)),
  snippet: Schema.optional(Schema.NullOr(Schema.String)),
});
export type NewIntake = typeof NewIntake.Type;

const NewIntakeList = Schema.Struct({ intakes: Schema.Array(NewIntake) });
const Acknowledged = Schema.Struct({});

/** One batch per pull (ADR 0006). */
export const pullLimit = 100;

/** Longest one call to Hoppy intake may take before core closes the connection to it. */
export const callTimeout = Duration.seconds(30);

export class IntakeClient extends Context.Service<
  IntakeClient,
  {
    /** Undelivered canonical intakes, oldest first, with display fields filled in. */
    readonly listNew: () => Effect.Effect<ReadonlyArray<NewIntake>, IntakeClientError>;
    readonly ack: (ids: ReadonlyArray<string>) => Effect.Effect<void, IntakeClientError>;
  }
>()("@hoppy/core/IntakeClient") {}

/** Path to Hoppy intake's entry point. Defaults to the sibling package's build. */
export const IntakeEntryConfig = Config.String("HOPPY_INTAKE_ENTRY").pipe(
  Config.withDefault(fileURLToPath(new URL("../../intake/dist/main.js", import.meta.url))),
);

const describe = (error: unknown): string => {
  if (
    typeof error === "object" &&
    error !== null &&
    "message" in error &&
    typeof error.message === "string" &&
    error.message.trim() !== ""
  ) {
    return error.message;
  }
  return "Hoppy intake did not answer";
};

interface Connection {
  readonly scope: Scope.Closeable;
  readonly mcp: McpClient.McpClient;
}

/**
 * Starts Hoppy intake as a child process on the first call, and again after a failure.
 * Any failure or timeout closes the transport so a call still running on the child cannot
 * answer a later pull.
 */
export const IntakeClientLive = Layer.effect(
  IntakeClient,
  Effect.gen(function* () {
    const entry = yield* IntakeEntryConfig;
    const spawner = yield* ChildProcessSpawner;
    const connection = yield* Ref.make(Option.none<Connection>());

    const transport = McpClient.layerStdio({
      name: "hoppy-core",
      version: "0.0.0",
      protocol: McpProtocol.v2025_11_25,
      timeout: callTimeout,
      command: ChildProcess.make(process.execPath, ["--no-warnings", entry]),
    }).pipe(Layer.provide(Layer.succeed(ChildProcessSpawner, spawner)));

    const connect = Effect.gen(function* () {
      const existing = yield* Ref.get(connection);
      if (Option.isSome(existing)) return existing.value;
      const scope = yield* Scope.make();
      const built = yield* Layer.buildWithScope(transport, scope).pipe(
        Effect.tapError(() => Scope.close(scope, Exit.void)),
      );
      const opened = { scope, mcp: Context.get(built, McpClient.McpClient) };
      yield* Ref.set(connection, Option.some(opened));
      return opened;
    });

    const disconnect = Effect.gen(function* () {
      const existing = yield* Ref.getAndSet(connection, Option.none());
      if (Option.isSome(existing)) {
        yield* Scope.close(existing.value.scope, Exit.void);
      }
    });

    const call = <A, E, R>(use: (mcp: McpClient.McpClient) => Effect.Effect<A, E, R>) =>
      Effect.gen(function* () {
        const { mcp } = yield* connect;
        return yield* use(mcp).pipe(Effect.timeout(callTimeout));
      }).pipe(
        Effect.tapError(() => disconnect),
        Effect.mapError((error) => new IntakeClientError({ message: describe(error) })),
      );

    const tool = (mcp: McpClient.McpClient, name: string) =>
      Effect.gen(function* () {
        const tools = yield* mcp.listTools();
        const found = tools.find((candidate) => candidate.name === name);
        if (found === undefined) {
          return yield* new IntakeClientError({ message: `Hoppy intake is missing ${name}` });
        }
        return found;
      });

    const listNew = call((mcp) =>
      Effect.gen(function* () {
        const listed = yield* mcp.callTool({
          tool: yield* tool(mcp, "list_new_intakes"),
          schema: NewIntakeList,
          arguments: { limit: pullLimit },
        });
        const complete: Array<NewIntake> = [];
        for (const intake of listed.intakes) {
          if (intake.subject !== undefined || intake.snippet !== undefined) {
            complete.push(intake);
            continue;
          }
          complete.push(
            yield* mcp.callTool({
              tool: yield* tool(mcp, "get_intake"),
              schema: NewIntake,
              arguments: { id: intake.id },
            }),
          );
        }
        return complete;
      }),
    );

    const ack = (ids: ReadonlyArray<string>) =>
      call((mcp) =>
        Effect.gen(function* () {
          yield* mcp.callTool({
            tool: yield* tool(mcp, "ack_intakes"),
            schema: Acknowledged,
            arguments: { ids: [...ids] },
          });
        }),
      );

    yield* Effect.addFinalizer(() => disconnect);

    return { listNew: () => listNew, ack };
  }),
);
