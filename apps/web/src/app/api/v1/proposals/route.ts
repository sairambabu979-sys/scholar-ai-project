import { z } from "zod";
import { systemClock } from "@scholar/domain";
import { createAssistanceProposal, MAX_STUDENT_TEXT } from "@scholar/services";
import { apiRoute, outcomeResponse, readJson } from "@/lib/api";
import { db } from "@/lib/db";
import { aiAvailability, userTimeZone } from "@/lib/services";

export const dynamic = "force-dynamic";

const body = z
  .object({
    /** Validated against the server allowlist; unknown and deferred actions are refused. */
    action: z.string().min(1).max(64),
    taskId: z.uuid(),
    parameters: z
      .object({
        length: z.enum(["brief", "standard"]).optional(),
        focus: z.string().max(500).nullable().optional(),
        studentText: z.string().max(MAX_STUDENT_TEXT).optional(),
      })
      .strict()
      .default({}),
    /** Optional cap from the student; the server computes the real ceiling. */
    maxCostUsd: z
      .string()
      .regex(/^\d{1,3}(\.\d{1,4})?$/)
      .optional(),
  })
  .strict();

/**
 * Create an immutable proposal for an allowlisted action. No AI call and no provider write
 * happen here; the server builds and hashes the payload from owned records.
 */
export const POST = apiRoute(
  { mutation: true, rateLimit: { bucket: "proposal", limit: 20, windowMs: 60_000 } },
  async ({ req, user, requestId }) => {
    const input = await readJson(req, body);
    const r = await createAssistanceProposal(
      { db: db(), now: systemClock.now(), ai: aiAvailability() },
      {
        userId: user.id,
        taskId: input.taskId,
        action: input.action,
        parameters: input.parameters,
        maxCostUsd: input.maxCostUsd,
        timeZone: await userTimeZone(user.id),
        requestId,
      },
    );
    return outcomeResponse(r, requestId);
  },
);
