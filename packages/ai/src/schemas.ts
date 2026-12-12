/**
 * Versioned output contracts (SCHOLAR_AI_PLAN.md §9).
 *
 * The JSON schema sent to the provider can only express what structured outputs support (no
 * length limits), so every response is validated again locally with the stricter Zod schema
 * plus grounding checks in `validate.ts`.
 */
import { z } from "zod";

export const ARTIFACT_SCHEMA_VERSION = "assistance-artifact.v1";

/** `explanation` is no longer requested (plan v2) but stays valid for earlier artifacts. */
export const ARTIFACT_KINDS = ["explanation", "outline", "draft", "review", "sources"] as const;

const boundedList = (maxItems: number, maxLen: number) =>
  z.array(z.string().trim().min(1).max(maxLen)).max(maxItems);

/** Source labels in prompts are short (S1, S2, …) and mapped to snapshot ids locally. */
export const SOURCE_LABEL = /^S([1-9][0-9]?)$/;

export const AssistanceArtifactSchema = z
  .object({
    kind: z.enum(ARTIFACT_KINDS),
    title: z.string().trim().min(1).max(200),
    contentMarkdown: z.string().trim().min(1).max(40_000),
    sourceRefs: z
      .array(
        z
          .object({
            source: z.string().regex(SOURCE_LABEL),
            excerpt: z.string().trim().min(1).max(500),
            location: z.string().trim().max(120),
          })
          .strict(),
      )
      .max(20),
    assumptions: boundedList(10, 500),
    limitations: boundedList(10, 500),
    studentReviewChecklist: boundedList(12, 300),
  })
  .strict();

export type AssistanceArtifactOutput = z.infer<typeof AssistanceArtifactSchema>;

const stringArray = { type: "array", items: { type: "string" } } as const;

/** Provider-facing schema (structured outputs subset: no length constraints). */
export const ASSISTANCE_ARTIFACT_JSON_SCHEMA: Record<string, unknown> = {
  type: "object",
  additionalProperties: false,
  required: [
    "kind",
    "title",
    "contentMarkdown",
    "sourceRefs",
    "assumptions",
    "limitations",
    "studentReviewChecklist",
  ],
  properties: {
    kind: { type: "string", enum: [...ARTIFACT_KINDS] },
    title: { type: "string" },
    contentMarkdown: { type: "string" },
    sourceRefs: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["source", "excerpt", "location"],
        properties: {
          source: { type: "string" },
          excerpt: { type: "string" },
          location: { type: "string" },
        },
      },
    },
    assumptions: stringArray,
    limitations: stringArray,
    studentReviewChecklist: stringArray,
  },
};

/** Deterministic brief built from owned records before any model call (never AI-generated). */
export const AssignmentBriefSchema = z
  .object({
    version: z.literal("assignment-brief.v2"),
    title: z.string(),
    requirements: z.array(z.string()),
    rubric: z.array(z.object({ description: z.string(), points: z.number().nullable() })),
    dueInfo: z.object({
      source: z.enum(["manual", "canvas", "google"]).nullable(),
      date: z.string().nullable(),
      instant: z.string().nullable(),
      conflicts: z.array(z.object({ source: z.string(), date: z.string() })),
    }),
    missingInputs: z.array(z.string()),
    allowedAssistance: z.object({
      /** The owner's course mode (plan v2 §2); "No course" applies to unlinked tasks. */
      mode: z.enum(["off", "outline_only", "drafts_on"]),
      scope: z.enum(["course", "no_course"]),
      courseName: z.string().nullable(),
      restrictedAssessment: z.boolean(),
    }),
    /** Course pages chosen as sources, and the ones left out (never truncated). */
    courseMaterial: z.object({
      included: z.array(z.string()),
      excluded: z.array(z.object({ title: z.string(), reason: z.string() })),
    }),
    sourceRefs: z.array(
      z.object({ kind: z.string(), title: z.string(), canonicalUrl: z.string().nullable() }),
    ),
    uncertainty: z.array(z.string()),
    freshness: z.object({
      canvasSyncedAt: z.string().nullable(),
      taskSyncedAt: z.string(),
    }),
  })
  .strict();

export type AssignmentBrief = z.infer<typeof AssignmentBriefSchema>;
