import { z } from "zod";
import { ASSISTANCE_MODES, systemClock } from "@scholar/domain";
import { MAX_POLICY_NOTE, setAssistancePolicy } from "@scholar/services";
import { apiRoute, outcomeResponse, parseId, readJson } from "@/lib/api";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";

const body = z
  .object({
    mode: z.enum(ASSISTANCE_MODES as [string, ...string[]]),
    policyNote: z.string().max(MAX_POLICY_NOTE).nullable().default(null),
  })
  .strict();

/** Set the assistance mode for this task; open proposals for it are invalidated. */
export const PUT = apiRoute<{ id: string }>(
  { mutation: true },
  async ({ req, user, requestId }, params) => {
    const taskId = parseId(params.id);
    const input = await readJson(req, body);
    const r = await setAssistancePolicy(db(), {
      userId: user.id,
      taskId,
      mode: input.mode,
      policyNote: input.policyNote,
      now: systemClock.now(),
      requestId,
    });
    return outcomeResponse(r, requestId);
  },
);
