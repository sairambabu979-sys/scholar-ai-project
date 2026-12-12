import { connectMockCanvas, type Db } from "@scholar/db";
import { createLiveCanvasClient, type CanvasTokenDeps } from "@scholar/services";
import {
  buildMockCanvasDataset,
  FakeCanvas,
  FixedClock,
  MOCK_CANVAS_ORIGIN,
  MockCanvasClient,
} from "@scholar/testing";
import { createCanvasClientFactory } from "../../apps/worker/src/client-factory.ts";
import { silentLogger } from "./db-helpers.ts";

/** Synthetic personal access token for the fake Canvas (not a real credential). */
export const SYNTHETIC_CANVAS_TOKEN = "4242~SyntheticCanvasTokenForTests0123456789";

export const ANCHOR = "2026-11-04";

/** Mock-mode Canvas harness: synthetic data served by an inspectable MockCanvasClient. */
export async function mockCanvas(db: Db, userId: string) {
  const clock = new FixedClock("2026-11-04T15:00:00.000Z");
  const client = new MockCanvasClient(buildMockCanvasDataset(ANCHOR));
  const integration = await connectMockCanvas(db, userId, ANCHOR, MOCK_CANVAS_ORIGIN);
  const deps = { db, clock, logger: silentLogger, clientFor: async () => client };
  return {
    clock,
    client,
    integration,
    deps,
    input: { userId, integrationId: integration.id, trigger: "manual" as const },
  };
}

/** Live-mode Canvas harness: the owner's personal token against the fake HTTP Canvas. */
export function liveCanvas(db: Db) {
  const clock = new FixedClock("2026-11-04T15:00:00.000Z");
  const config = { origin: MOCK_CANVAS_ORIGIN, token: SYNTHETIC_CANVAS_TOKEN };
  const fake = new FakeCanvas({
    origin: MOCK_CANVAS_ORIGIN,
    token: SYNTHETIC_CANVAS_TOKEN,
    data: buildMockCanvasDataset(ANCHOR),
  });
  const deps: CanvasTokenDeps = {
    db,
    clock,
    client: createLiveCanvasClient(config, fake.fetch),
    origin: MOCK_CANVAS_ORIGIN,
    logger: silentLogger,
  };
  const clientFor = createCanvasClientFactory({
    integrationsMode: "live",
    clock,
    live: { config, fetch: fake.fetch },
  });
  return { clock, config, fake, deps, clientFor };
}
