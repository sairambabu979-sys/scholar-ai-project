/**
 * Approval engine rules (SCHOLAR_AI_PLAN.md v2 §2 course modes, §4.4, §5).
 *
 * Pure functions only: the allowlisted action set, the proposal state machine, and the course
 * mode rules that decide which help may be generated. Approval can never widen what these
 * rules allow.
 */

/** Assignment-help actions offered in this build (plan v2 §2). */
export const ASSISTANCE_ACTIONS = [
  "assignment.outline",
  "assignment.sources",
  "assignment.review",
  "assignment.draft",
] as const;
export type AssistanceAction = (typeof ASSISTANCE_ACTIONS)[number];

/** Every action a stored proposal may carry, including ones no longer offered. */
export type StoredAssistanceAction = AssistanceAction | "assignment.explain";

/** Part of the API contract, but delivered by a later phase. */
export const DEFERRED_ACTIONS: Record<string, string> = {
  "study.generate": "Phase 8 (test prep)",
};

/** Actions this app will not perform. */
export const RETIRED_ACTIONS: Record<string, string> = {
  "assignment.explain": "Concept explanations are part of test prep in this version.",
  "task.complete": "Scholar AI never changes Google Tasks.",
};

export function isAssistanceAction(value: unknown): value is AssistanceAction {
  return typeof value === "string" && (ASSISTANCE_ACTIONS as readonly string[]).includes(value);
}

/** Database enum spelling (dots are not allowed in Prisma enum identifiers). */
export type AssistanceActionDb =
  | "assignment_explain"
  | "assignment_outline"
  | "assignment_draft"
  | "assignment_review"
  | "assignment_sources";

export const actionToDb = (a: AssistanceAction) => a.replace(".", "_") as AssistanceActionDb;
export const actionFromDb = (a: AssistanceActionDb) =>
  a.replace("_", ".") as StoredAssistanceAction;

export type ArtifactKindValue = "explanation" | "outline" | "draft" | "review" | "sources";

export const ARTIFACT_KIND_FOR_ACTION: Record<StoredAssistanceAction, ArtifactKindValue> = {
  "assignment.explain": "explanation",
  "assignment.outline": "outline",
  "assignment.sources": "sources",
  "assignment.review": "review",
  "assignment.draft": "draft",
};

export const ACTION_LABEL: Record<StoredAssistanceAction, string> = {
  "assignment.explain": "Explain the concepts (no longer offered)",
  "assignment.outline": "Outline a plan",
  "assignment.sources": "List sources from my course material",
  "assignment.review": "Feedback on my own draft",
  "assignment.draft": "Write a full draft for my review",
};

// ---------------------------------------------------------------------------------------
// State machine
// ---------------------------------------------------------------------------------------

export type ProposalStatusValue =
  | "draft"
  | "pending"
  | "approved"
  | "executing"
  | "succeeded"
  | "failed"
  | "unknown_outcome"
  | "expired"
  | "cancelled"
  | "invalidated"
  | "rejected";

const TRANSITIONS: Record<ProposalStatusValue, readonly ProposalStatusValue[]> = {
  draft: ["pending", "cancelled"],
  pending: ["approved", "rejected", "expired", "cancelled", "invalidated"],
  approved: ["executing", "expired", "cancelled", "invalidated"],
  executing: ["succeeded", "failed", "unknown_outcome", "cancelled"],
  succeeded: [],
  failed: [],
  unknown_outcome: [],
  expired: [],
  cancelled: [],
  invalidated: [],
  rejected: [],
};

export function canTransition(from: ProposalStatusValue, to: ProposalStatusValue): boolean {
  return TRANSITIONS[from].includes(to);
}

/** Statuses from which a later transition is still possible. */
export const OPEN_PROPOSAL_STATUSES: readonly ProposalStatusValue[] = [
  "draft",
  "pending",
  "approved",
];

export const isTerminalStatus = (s: ProposalStatusValue) => TRANSITIONS[s].length === 0;

/** A student has this long to decide on a pending proposal. */
export const PROPOSAL_DECISION_TTL_MS = 24 * 60 * 60 * 1000;
/** An approval authorizes starting execution only within this window (plan §5 default). */
export const APPROVAL_EXECUTION_TTL_MS = 15 * 60 * 1000;

// ---------------------------------------------------------------------------------------
// Course modes (plan v2 §2)
// ---------------------------------------------------------------------------------------

export type CourseModeValue = "off" | "outline_only" | "drafts_on";

export const COURSE_MODES: readonly CourseModeValue[] = ["outline_only", "drafts_on", "off"];
export const DEFAULT_COURSE_MODE: CourseModeValue = "outline_only";

export const COURSE_MODE_LABEL: Record<CourseModeValue, string> = {
  outline_only: "Outline only",
  drafts_on: "Drafts on",
  off: "Off",
};

export const COURSE_MODE_DESCRIPTION: Record<CourseModeValue, string> = {
  outline_only: "Outlines, source lists from your course material, and feedback on your own draft.",
  drafts_on: "Everything in outline only, plus full drafts shown to you (never submitted).",
  off: "No AI assignment help for this course.",
};

/**
 * `full`              — the requested help as asked (drafts on).
 * `no_final_answers`  — structure, sources and feedback; no submittable answers or prose.
 * `analogous_only`    — analogous examples and general concepts only.
 */
export type AssistanceConstraint = "full" | "no_final_answers" | "analogous_only";

export type PolicyBlockReason =
  "restricted_assessment" | "course_mode_off" | "course_mode_outline_only";

export type PolicyDecision =
  | { allowed: true; constraint: AssistanceConstraint }
  | { allowed: false; reason: PolicyBlockReason; alternative: AssistanceAction | "test_prep" };

/**
 * Decide whether an action may be generated under the course's mode. An open or upcoming quiz or
 * test overrides every mode: only a source list (study material, no answers) is allowed.
 */
export function evaluateAssistance(input: {
  action: AssistanceAction;
  mode: CourseModeValue;
  restrictedAssessment: boolean;
}): PolicyDecision {
  const { action, mode } = input;
  if (input.restrictedAssessment) {
    return action === "assignment.sources"
      ? { allowed: true, constraint: "no_final_answers" }
      : { allowed: false, reason: "restricted_assessment", alternative: "test_prep" };
  }
  switch (mode) {
    case "off":
      return { allowed: false, reason: "course_mode_off", alternative: "test_prep" };
    case "outline_only":
      if (action === "assignment.draft")
        return {
          allowed: false,
          reason: "course_mode_outline_only",
          alternative: "assignment.outline",
        };
      return { allowed: true, constraint: "no_final_answers" };
    case "drafts_on":
      return { allowed: true, constraint: "full" };
  }
}

export const POLICY_BLOCK_MESSAGE: Record<PolicyBlockReason, string> = {
  restricted_assessment:
    "This is a quiz or test that is still open or upcoming. Scholar AI will not help answer it; use test prep to study, or list sources from your course material.",
  course_mode_off:
    "AI assignment help is off for this course. Change the course mode in Settings, or use test prep to study.",
  course_mode_outline_only:
    "This course is set to outline only, which excludes full drafts. An outline, source list or feedback on your own draft is available.",
};

export const CONSTRAINT_LABEL: Record<AssistanceConstraint, string> = {
  full: "Drafts on — full help as requested",
  no_final_answers: "Outline only — structure, sources and feedback; no submittable answers",
  analogous_only: "Analogous study material only",
};

/**
 * A quiz/test is treated as restricted while it is open or upcoming. Once its lock (or, with no
 * lock date, its due date) has passed it is a past assessment.
 */
export function isRestrictedAssessment(
  a: {
    isQuiz: boolean;
    submissionTypes: readonly string[];
    dueAt: Date | null;
    lockAt: Date | null;
  },
  now: Date,
): boolean {
  const quizLike = a.isQuiz || a.submissionTypes.includes("online_quiz");
  if (!quizLike) return false;
  const closesAt = a.lockAt ?? a.dueAt;
  return !(closesAt && now.getTime() >= closesAt.getTime());
}
