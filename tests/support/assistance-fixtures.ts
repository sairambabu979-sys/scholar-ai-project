import { confirmTaskLink, type Db } from "@scholar/db";
import type { AiProvider } from "@scholar/ai";
import { aiAvailabilityFromEnv, setAiConsent, type AiAvailability } from "@scholar/services";
import {
  buildMockGoogleTasksDataset,
  FixedClock,
  MOCK_LIST_COURSEWORK,
  MockGoogleTasksClient,
} from "@scholar/testing";
import { runGoogleTasksSync } from "../../apps/worker/src/handlers/google-tasks-sync.ts";
import { runCanvasSync } from "../../apps/worker/src/handlers/canvas-sync.ts";
import { runOnce } from "../../apps/worker/src/runner.ts";
import { createMockIntegration, createUser, silentLogger } from "./db-helpers.ts";
import { mockCanvas } from "./canvas-fixtures.ts";

export const T0 = "2026-11-04T15:00:00.000Z";
export const TZ = "America/New_York";

export function mockAi(dailyLimitUsd = 2): AiAvailability {
  return aiAvailabilityFromEnv({
    integrationsMode: "mock",
    ai: {
      provider: "anthropic",
      apiKeyConfigured: false,
      model: "claude-opus-5-5",
      effort: "medium",
      timeoutMs: 60_000,
      dailyLimitUsd,
    },
  });
}

/** A student with synced mock Tasks + Canvas, optional AI consent and linked assignments. */
export async function assistanceStudent(
  db: Db,
  email: string,
  opts: { consent?: boolean; clock?: FixedClock } = {},
) {
  const clock = opts.clock ?? new FixedClock(T0);
  const user = await createUser(db, email, TZ);
  const tasks = await createMockIntegration(db, user.id);
  const client = new MockGoogleTasksClient(buildMockGoogleTasksDataset("2026-11-04"), { clock });
  const deps = { db, clock, logger: silentLogger, clientFor: async () => client };
  const input = { userId: user.id, integrationId: tasks.id, trigger: "manual" as const };
  await runGoogleTasksSync(deps, input);
  await db.taskList.updateMany({
    where: { integrationId: tasks.id, externalId: MOCK_LIST_COURSEWORK },
    data: { selected: true },
  });
  await runGoogleTasksSync(deps, input);
  const canvas = await mockCanvas(db, user.id);
  await runCanvasSync(canvas.deps, canvas.input);
  if (opts.consent !== false)
    await setAiConsent(db, { userId: user.id, consent: true, now: clock.now() });

  const taskByTitle = (title: string) =>
    db.task.findFirstOrThrow({ where: { userId: user.id, title } });
  const link = async (taskId: string, assignmentExternalId: string) => {
    const [task, assignment] = await Promise.all([
      db.task.findUniqueOrThrow({ where: { id: taskId } }),
      db.assignment.findFirstOrThrow({
        where: { userId: user.id, externalId: assignmentExternalId },
      }),
    ]);
    const r = await confirmTaskLink(db, user.id, {
      taskId,
      assignmentId: assignment.id,
      method: "url",
      confidence: 1,
      reasons: ["test"],
      expectedTaskVersion: task.versionHash,
    });
    if (!r.ok) throw new Error(`link failed: ${r.reason}`);
    return assignment;
  };

  const lab = await taskByTitle("BIO 110 — Lab report: enzyme kinetics");
  const labAssignment = await link(lab.id, "50011");
  return { user, clock, taskByTitle, link, lab, labAssignment };
}

let workerSeq = 0;

/** Run one worker iteration with the given AI provider (no sync clients are used). */
export function worker(db: Db, clock: FixedClock, provider: AiProvider, ai: AiAvailability) {
  const workerId = `test-worker-${++workerSeq}`;
  return () =>
    runOnce({
      db,
      clock,
      logger: silentLogger,
      workerId,
      clientFor: async () => {
        throw new Error("sync client not expected in assistance tests");
      },
      assistance: { provider, ai },
    });
}
