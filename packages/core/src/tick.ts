import { once } from "node:events";
import { lstat, mkdir, unlink } from "node:fs/promises";
import { createConnection, createServer, type Server } from "node:net";
import { isAbsolute, join } from "node:path";
import { Config, Console, Effect, Layer, Logger, Schema, Scope } from "effect";
import { Dispatch } from "./dispatch.ts";
import { IntakePull } from "./pull.ts";
import { WritebackRunner } from "./writeback.ts";

export const tickDirectory = Config.String("HOPPY_TICK_DIR").pipe(Config.withDefault(""));
export class TickListenerError extends Schema.TaggedError<TickListenerError>()(
  "TickListenerError",
  {
    message: Schema.String,
  },
) {}

const hasCode = (error: unknown, code: string) =>
  error instanceof Error && "code" in error && error.code === code;

const listen = async (server: Server, dir: string): Promise<"ready" | "waiting" | "invalid"> => {
  const path = join(dir, "tick.sock");
  // Unix socket paths may silently truncate on macOS. Never bind outside a private directory.
  if (!isAbsolute(dir) || Buffer.byteLength(path) > 103) return "invalid";
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const parent = await lstat(dir);
  if (!parent.isDirectory() || parent.uid !== process.getuid?.() || (parent.mode & 0o077) !== 0)
    return "invalid";
  for (;;) {
    try {
      await once(server.listen(path), "listening");
      return "ready";
    } catch (error) {
      if (!hasCode(error, "EADDRINUSE")) return "invalid";
    }
    // The owner can exit between bind, stat and connect. A vanished path is free to try again.
    try {
      const existing = await lstat(path);
      if (!existing.isSocket()) return "invalid";
      const probe = createConnection(path);
      try {
        await once(probe, "connect");
        return "waiting";
      } catch (error) {
        if (hasCode(error, "ENOENT")) continue;
        if (!hasCode(error, "ECONNREFUSED")) return "invalid";
      } finally {
        probe.destroy();
      }
      // SIGKILL can leave a refused socket. Don't remove a replacement found after the probe.
      const current = await lstat(path);
      if (current.dev === existing.dev && current.ino === existing.ino && current.isSocket())
        await unlink(path);
    } catch (error) {
      if (!hasCode(error, "ENOENT")) return "invalid";
    }
  }
};

export const TickListener = Layer.effectDiscard(
  Effect.gen(function* () {
    const dir = yield* tickDirectory;
    const pull = yield* IntakePull;
    const writeback = yield* WritebackRunner;
    const dispatch = yield* Dispatch;
    const scope = yield* Scope.Scope;
    const fork = Effect.runForkWith(yield* Effect.context<never>());
    let busy = false;
    const server = createServer((socket) => {
      socket.on("error", () => socket.destroy());
      socket.setTimeout(5000, () => socket.destroy());
      socket.once("data", (data) => {
        if (data.toString() !== "T") return socket.destroy();
        if (busy) return socket.end("busy");
        socket.setTimeout(0);
        busy = true;
        // Workers log errors and continue so a broken fetch cannot block a pending write-back.
        // Only a fixed result crosses the socket, never a credential, card or error detail.
        let failed = false;
        const status = Logger.make(({ logLevel }) => {
          if (logLevel === "Error" || logLevel === "Fatal") failed = true;
        });
        const work = Effect.all([pull.pullNow(), writeback.runNow(), dispatch.run], {
          discard: true,
        }).pipe(
          Effect.provide(Logger.layer([status], { mergeWithExisting: true })),
          Effect.onExit((exit) =>
            Effect.sync(() => {
              busy = false;
              socket.end(failed || exit._tag === "Failure" ? "failed" : "ok");
            }),
          ),
        );
        fork(Effect.forkIn(work, scope));
      });
    });
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        server.close();
      }),
    );
    const failure = new TickListenerError({
      message:
        "Cannot start Hoppy tick. Check the tick directory's permissions, length and running instances.",
    });
    // Finish each bind before scope shutdown closes the server, even if a waiting core is discarded.
    const attempt = Effect.tryPromise({
      try: () => listen(server, dir),
      catch: () => failure,
    }).pipe(
      Effect.flatMap((result) =>
        result === "invalid" ? Effect.fail(failure) : Effect.succeed(result),
      ),
      Effect.uninterruptible,
    );
    if ((yield* attempt) === "ready") return;

    // Edit command needs MCP before it retires the previous listener.
    yield* Console.warn(
      "Hoppy tick: another listener is active. Waiting for it to stop while MCP runs.",
    );
    yield* Effect.gen(function* () {
      do {
        yield* Effect.sleep("500 millis");
      } while ((yield* attempt) === "waiting");
    }).pipe(
      Effect.catch((error) => Console.error(error.message)),
      Effect.forkScoped,
    );
  }),
);
