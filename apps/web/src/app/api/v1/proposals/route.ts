import { z } from "zod";
import { systemClock } from "@scholar/domain";
import {
  createAssistanceProposal,
  createStudyProposal,
  MAX_STUDENT_TEXT,
  MAX_STUDY_SOURCES,
} from "@scholar/services";
import { ApiError, apiRoute, outcomeResponse, readJson } from "@/lib/api";
import { db } from "@/lib/db";
import { aiAvailability, userTimeZone } from "@/lib/services";

export const dynamic = "force-dynamic";

const body = z
  .object({
    /** Validated against the server allowlist; unknown and deferred actions are refused. */
    action: z.string().min(1).max(64),
    /** Assignment help is for a task; test prep (`study.generate`) is for a confirmed test. */
    taskId: z.uuid().optional(),
    testId: z.uuid().optional(),
    parameters: z
      .object({
        length: z.enum(["brief", "standard"]).optional(),
        focus: z.string().max(500).nullable().optional(),
        studentText: z.string().max(MAX_STUDENT_TEXT).optional(),
        pageIds: z.array(z.uuid()).max(MAX_STUDY_SOURCES).optional(),
        assignmentIds: z.array(z.uuid()).max(MAX_STUDY_SOURCES).optional(),
        notes: z.string().max(MAX_STUDENT_TEXT).optional(),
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
    const deps = { db: db(), now: systemClock.now(), ai: aiAvailability() };
    const { pageIds, assignmentIds, notes, ...assistParams } = input.parameters;
    if (input.action === "study.generate") {
      if (!input.testId || input.taskId)
        throw new ApiError("invalid_request", "A study pack needs a testId (and no taskId).");
      if (assistParams.focus !== undefined || assistParams.studentText !== undefined)
        throw new ApiError("invalid_request", "focus and studentText are for assignment help.");
      const r = await createStudyProposal(deps, {
        userId: user.id,
        testId: input.testId,
        parameters: { length: assistParams.length, pageIds, assignmentIds, notes },
        maxCostUsd: input.maxCostUsd,
        requestId,
      });
      return outcomeResponse(r, requestId);
    }
    if (!input.taskId || input.testId)
      throw new ApiError("invalid_request", "Assignment help needs a taskId (and no testId).");
    if (pageIds !== undefined || assignmentIds !== undefined || notes !== undefined)
      throw new ApiError("invalid_request", "pageIds, assignmentIds and notes are for test prep.");
    const r = await createAssistanceProposal(deps, {
      userId: user.id,
      taskId: input.taskId,
      action: input.action,
      parameters: assistParams,
      maxCostUsd: input.maxCostUsd,
      timeZone: await userTimeZone(user.id),
      requestId,
    });
    return outcomeResponse(r, requestId);
  },
);
