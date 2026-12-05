import { fileURLToPath } from "node:url";
import {
  AckIntakesResult,
  IntakeList,
  ProcessWritebacksResult,
  RequestWritebackResult,
  type WritebackState,
  type WritebackStatus,
} from "@hoppy/shared";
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
 * Empty display fields are permitted when the source has none.
 */
export const NewIntake = Schema.Struct({
  id: Schema.String,
  sourceType: Schema.String,
  title: Schema.String,
  summary: Schema.String,
});
export type NewIntake = typeof NewIntake.Type;

/** One batch per pull (ADR 0006). */
export const pullLimit = 100;

/** Longest one call to Hoppy intake may take before core closes the connection to it. */
export const callTimeout = Duration.seconds(30);

/** What core needs of one canonical intake to ask for a write-back on it. */
const IntakeOrigin = Schema.Struct({ sourceId: Schema.String, externalId: Schema.String });

/** A write-back request as Hoppy intake holds it. */
export interface RequestedWriteback {
  readonly id: string;
  readonly status: WritebackStatus;
}

export class IntakeClient extends Context.Service<
  IntakeClient,
  {
    /** Undelivered canonical intakes, oldest first, with display fields filled in. */
    readonly listNew: () => Effect.Effect<ReadonlyArray<NewIntake>, IntakeClientError>;
    readonly ack: (ids: ReadonlyArray<string>) => Effect.Effect<void, IntakeClientError>;
    /** Asks Hoppy intake to mark the origin of one canonical intake handled. Repeats are safe. */
    readonly requestMarkHandled: (
      intakeRef: string,
    ) => Effect.Effect<RequestedWriteback, IntakeClientError>;
    /** Has Hoppy intake apply the pending requests among `ids`, and reports each one's status. */
    readonly processWritebacks: (
      ids: ReadonlyArray<string>,
    ) => Effect.Effect<ReadonlyArray<WritebackState>, IntakeClientError>;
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
          schema: IntakeList,
          arguments: { limit: pullLimit },
        });
        return listed.intakes;
      }),
    );

    const ack = (ids: ReadonlyArray<string>) =>
      call((mcp) =>
        Effect.gen(function* () {
          yield* mcp.callTool({
            tool: yield* tool(mcp, "ack_intakes"),
            schema: AckIntakesResult,
            arguments: { ids: [...ids] },
          });
        }),
      );

    const requestMarkHandled = (intakeRef: string) =>
      call((mcp) =>
        Effect.gen(function* () {
          const origin = yield* mcp.callTool({
            tool: yield* tool(mcp, "get_intake"),
            schema: IntakeOrigin,
            arguments: { id: intakeRef },
          });
          const requested = yield* mcp.callTool({
            tool: yield* tool(mcp, "request_writeback"),
            schema: RequestWritebackResult,
            arguments: { ...origin, action: "mark-handled" },
          });
          return { id: requested.id, status: requested.status };
        }),
      );

    const processWritebacks = (ids: ReadonlyArray<string>) =>
      call((mcp) =>
        Effect.gen(function* () {
          const processed = yield* mcp.callTool({
            tool: yield* tool(mcp, "process_writebacks"),
            schema: ProcessWritebacksResult,
            arguments: { ids: [...ids] },
          });
          return processed.writebacks;
        }),
      );

    yield* Effect.addFinalizer(() => disconnect);

    return { listNew: () => listNew, ack, requestMarkHandled, processWritebacks };
  }),
);
