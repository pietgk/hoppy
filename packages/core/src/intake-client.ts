import { fileURLToPath } from "node:url";
import {
  AckIntakesResult,
  fetchFailureReason,
  IntakeFailureReason,
  IntakeList,
  intakeArguments,
  Launch,
  ProcessWritebacksResult,
  RequestWritebackResult,
  type SubscriptionQuery,
  type WritebackState,
} from "@hoppy/shared";
import {
  Cause,
  Config,
  Context,
  Duration,
  Effect,
  Exit,
  Layer,
  Option,
  Ref,
  Schema,
  Scope,
  Semaphore,
} from "effect";
import { McpClient, McpClientError, McpProtocol } from "effect/ai";
import { ChildProcess } from "effect/process";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";

export class IntakeClientError extends Schema.TaggedError<IntakeClientError>()(
  "IntakeClientError",
  {
    message: Schema.String,
    /** Why Hoppy intake's fetch failed, when it said. Absent for a failure of the connection itself. */
    reason: Schema.optional(IntakeFailureReason),
  },
) {}

/**
 * One undelivered canonical intake as Hoppy intake lists it. The shape follows the
 * `list_new_intakes`, `get_intake` and `ack_intakes` contract of the intake handoff (ADR 0006).
 * Empty display fields are permitted when the source has none.
 */
export const NewIntake = Schema.Struct({
  id: Schema.String,
  dedupeKey: Schema.String,
  sourceType: Schema.String,
  /** The id the source gives the item; for Gmail, the message id. */
  externalId: Schema.String,
  /** The kind of the first matching subscription (by consumer name), otherwise the source type. */
  kind: Schema.String,
  /** The consumers whose subscriptions matched the mail, in name order. */
  routedTo: Schema.Array(Schema.String),
  firstSeenAt: Schema.String,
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

export class IntakeClient extends Context.Service<
  IntakeClient,
  {
    /**
     * Undelivered canonical intakes, oldest first, with display fields filled in. Hoppy intake
     * searches once for each subscription given, besides the label.
     */
    readonly listNew: (
      subscriptions: ReadonlyArray<SubscriptionQuery>,
    ) => Effect.Effect<ReadonlyArray<NewIntake>, IntakeClientError>;
    readonly ack: (ids: ReadonlyArray<string>) => Effect.Effect<void, IntakeClientError>;
    /** Asks Hoppy intake to mark the origin of one canonical intake handled. Repeats are safe. */
    readonly requestMarkHandled: (intakeRef: string) => Effect.Effect<string, IntakeClientError>;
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

/** The reason Hoppy intake put on a failed fetch, read from the failure's text. */
export const failureReason = (error: unknown): IntakeFailureReason | undefined => {
  if (!McpClientError.isMcpClientError(error) || error.reason._tag !== "ToolError") return;
  for (const block of error.reason.result.content) {
    if (block.type !== "text") continue;
    const reason = fetchFailureReason(block.text);
    if (reason !== undefined) return reason;
  }
};

interface Connection {
  readonly scope: Scope.Closeable;
  readonly mcp: McpClient.McpClient;
}

/**
 * The reasons after which the transport cannot be used again, or a call still running on it
 * cannot be trusted. A reply over the frame limit is one: the client latches it, so every later
 * call would fail until the child is replaced.
 */
const brokenTransport = new Set([
  "TransportError",
  "ClosedError",
  "TimeoutError",
  "HttpError",
  "LimitError",
]);

/**
 * Only a broken or silent transport closes the connection. A tool's own error, a JSON-RPC error
 * answering one call, a missing tool or a reply that fails its schema leave a healthy child, so
 * they must not abort the other worker.
 */
export const transportFailed = (error: unknown): boolean => {
  if (Cause.isTimeoutError(error)) return true;
  if (!McpClientError.isMcpClientError(error)) return false;
  const reason = error.reason;
  // A JSON-RPC error carries a code and answers one request. One without a code is a framing
  // failure, such as a line that is not JSON, after which the stream cannot be trusted.
  if (reason._tag === "ProtocolError") return reason.code === undefined;
  return brokenTransport.has(reason._tag);
};

/**
 * Starts Hoppy intake as a child process on the first call, and again after a failure.
 * A transport failure or timeout closes the transport so a call still running on the child
 * cannot answer a later pull; a call-local error does not, so it cannot abort the other
 * worker's call. Starting and closing share one lock, so a replacement never starts before
 * the child it replaces has finished closing.
 */
export const IntakeClientLive = Layer.effect(
  IntakeClient,
  Effect.gen(function* () {
    const entry = yield* IntakeEntryConfig;
    // The intake child inherits core's environment; arguments are not inherited, so pass them on.
    const forwarded = intakeArguments((yield* Launch).args);
    const spawner = yield* ChildProcessSpawner;
    const connection = yield* Ref.make(Option.none<Connection>());
    /** Pull and write-back share this client, so two first calls must not both start a child. */
    const opening = yield* Semaphore.make(1);

    const transport = McpClient.layerStdio({
      name: "hoppy-core",
      version: "0.0.0",
      protocol: McpProtocol.v2025_11_25,
      timeout: callTimeout,
      command: ChildProcess.make(process.execPath, ["--no-warnings", entry, ...forwarded]),
    }).pipe(Layer.provide(Layer.succeed(ChildProcessSpawner, spawner)));

    const connect = opening.withPermits(1)(
      Effect.gen(function* () {
        const existing = yield* Ref.get(connection);
        if (Option.isSome(existing)) return existing.value;
        const scope = yield* Scope.make();
        const built = yield* Layer.buildWithScope(transport, scope).pipe(
          Effect.tapError(() => Scope.close(scope, Exit.void)),
        );
        const opened = { scope, mcp: Context.get(built, McpClient.McpClient) };
        yield* Ref.set(connection, Option.some(opened));
        return opened;
      }),
    );

    /** Closes `which` only while it is still the open connection, never a newer one. */
    const disconnect = (which: Connection | undefined) =>
      opening.withPermits(1)(
        Effect.gen(function* () {
          const closing = yield* Ref.modify(connection, (current) =>
            Option.isSome(current) && (which === undefined || current.value === which)
              ? ([current, Option.none<Connection>()] as const)
              : ([Option.none<Connection>(), current] as const),
          );
          if (Option.isSome(closing)) yield* Scope.close(closing.value.scope, Exit.void);
        }),
      );

    const call = <A, E, R>(use: (mcp: McpClient.McpClient) => Effect.Effect<A, E, R>) =>
      Effect.gen(function* () {
        const opened = yield* connect;
        return yield* use(opened.mcp).pipe(
          Effect.timeout(callTimeout),
          Effect.tapError((error) => (transportFailed(error) ? disconnect(opened) : Effect.void)),
        );
      }).pipe(
        Effect.mapError(
          (error) =>
            new IntakeClientError({ message: describe(error), reason: failureReason(error) }),
        ),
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

    const listNew = (subscriptions: ReadonlyArray<SubscriptionQuery>) =>
      call((mcp) =>
        Effect.gen(function* () {
          const listed = yield* mcp.callTool({
            tool: yield* tool(mcp, "list_new_intakes"),
            schema: IntakeList,
            arguments: { limit: pullLimit, subscriptions: [...subscriptions] },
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
          return requested.id;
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

    yield* Effect.addFinalizer(() => disconnect(undefined));

    return { listNew, ack, requestMarkHandled, processWritebacks };
  }),
);
