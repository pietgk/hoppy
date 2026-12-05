import { NodeServices } from "@effect/platform-node";
import { Layer } from "effect";
import { SecureRandom } from "effect/crypto";
import { BoardStoreLive } from "./board-store.ts";
import { CoreDbLive } from "./db.ts";
import { IntakeClientLive } from "./intake-client.ts";
import { IntakePullLive, IntakePullTimer } from "./pull.ts";
import { CoreServer } from "./server.ts";
import { WritebackRunnerLive, WritebackTimer } from "./writeback.ts";

const board = BoardStoreLive.pipe(
  Layer.provide(SecureRandom.layerWebCrypto),
  Layer.provideMerge(CoreDbLive),
);

/** Board store plus the pull that fills it. The pull needs an `IntakeClient`. */
export const CorePull = IntakePullLive.pipe(Layer.provideMerge(board));

/** Write-back runner over the board's database. It needs an `IntakeClient`. */
export const CoreWriteback = WritebackRunnerLive.pipe(
  Layer.provide(SecureRandom.layerWebCrypto),
  Layer.provideMerge(CorePull),
);

const pullStack = Layer.mergeAll(IntakePullTimer, WritebackTimer).pipe(
  Layer.provideMerge(CoreWriteback),
);

/** Hoppy core composition root. Stdout is the MCP stream. */
export const CoreLive = CoreServer.pipe(
  Layer.provide(pullStack),
  Layer.provide(IntakeClientLive),
  Layer.provide(NodeServices.layer),
);

/** In-memory or configured core.db and the board store. Config is supplied by the test. */
export const CoreTest = board;
