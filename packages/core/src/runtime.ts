import { NodeServices } from "@effect/platform-node";
import { Layer } from "effect";
import { BoardStoreLive } from "./board-store.ts";
import { CoreDbLive } from "./db.ts";
import { CoreServer } from "./server.ts";

const stack = BoardStoreLive.pipe(Layer.provideMerge(CoreDbLive));

/** Hoppy core composition root. Stdout is the MCP stream. */
export const CoreLive = CoreServer.pipe(Layer.provide(stack), Layer.provide(NodeServices.layer));

/** In-memory or configured core.db plus the board store. Config is supplied by the test. */
export const CoreTest = stack;
