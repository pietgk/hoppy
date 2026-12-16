import { lstat, mkdir, unlink } from "node:fs/promises";
import { createConnection, createServer, type Server } from "node:net";
import { isAbsolute, join } from "node:path";
import { Config, Effect, Layer, Logger, Schema, Scope } from "effect";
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

const listen = async (server: Server, dir: string) => {
  const path = join(dir, "tick.sock");
  // Unix socket paths may silently truncate on macOS. Never bind outside a private directory.
  if (!isAbsolute(dir) || Buffer.byteLength(path) > 103) return false;
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const parent = await lstat(dir);
  if (!parent.isDirectory() || parent.uid !== process.getuid?.() || (parent.mode & 0o077) !== 0)
    return false;
  const bind = () =>
    new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(path, () => {
        server.off("error", reject);
        resolve();
      });
    });
  try {
    await bind();
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "EADDRINUSE")) return false;
    // SIGKILL leaves a socket behind. Only remove a refused socket, never a live listener.
    if (!(await lstat(path)).isSocket()) return false;
    const stale = await new Promise<boolean>((resolve) => {
      const probe = createConnection(path);
      probe.once("connect", () => {
        probe.destroy();
        resolve(false);
      });
      probe.once("error", (error) => resolve("code" in error && error.code === "ECONNREFUSED"));
    });
    if (!stale) return false;
    await unlink(path);
    await bind();
  }
  return true;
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
        "Cannot start Hoppy tick. Check HOPPY_TICK_DIR permissions, length and running instances.",
    });
    const ready = yield* Effect.tryPromise({
      try: () => listen(server, dir),
      catch: () => failure,
    });
    if (!ready) return yield* failure;
  }),
);
