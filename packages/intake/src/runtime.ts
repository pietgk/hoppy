import { NodeHttpClient, NodeServices } from "@effect/platform-node";
import { Layer } from "effect";
import { SecureRandom } from "effect/crypto";
import { CanonicalIntakeRepoLive } from "./canonical-intake-repo.ts";
import { IntakeDbLive } from "./db.ts";
import { GmailClientLive } from "./gmail-client.ts";
import { IntakeHandlerLive } from "./handler.ts";
import { IntakeSourcesLive } from "./intake-source.ts";
import { RawIntakeRepoLive } from "./raw-intake-repo.ts";
import { IntakeServer } from "./server.ts";

const sources = IntakeSourcesLive.pipe(
  Layer.provide(GmailClientLive),
  Layer.provide(RawIntakeRepoLive),
  Layer.provide(SecureRandom.layerWebCrypto),
);

const handler = IntakeHandlerLive.pipe(
  Layer.provide(sources),
  Layer.provide(CanonicalIntakeRepoLive.pipe(Layer.provide(SecureRandom.layerWebCrypto))),
);

const stack = Layer.mergeAll(handler, sources).pipe(Layer.provideMerge(IntakeDbLive));

/** Hoppy intake composition root. Stdout is the MCP stream. */
export const IntakeLive = IntakeServer.pipe(
  Layer.provide(handler),
  Layer.provide(IntakeDbLive),
  Layer.provide(NodeHttpClient.layerUndici),
  Layer.provide(NodeServices.layer),
);

/**
 * Intake handler, intake sources, and intake.db.
 * Tests supply `HttpClient` and `ConfigProvider`.
 */
export const IntakeTest = stack;
