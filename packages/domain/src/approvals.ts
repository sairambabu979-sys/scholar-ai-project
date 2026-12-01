/**
 * Approval engine rules (SCHOLAR_AI_PLAN.md §2 academic use rules, §4.4, §5).
 *
 * Pure functions only: the allowlisted action set, the proposal state machine, and the
 * assistance policy that decides which help may be generated. Student approval can never widen
 * what these rules allow.
 */

/** Actions a proposal may request in this build (milestone M3). */
export const ASSISTANCE_ACTIONS = [
  "assignment.explain",
  "assignment.outline",
  "assignment.draft",
  "assignment.review",
] as const;
export type AssistanceAction = (typeof ASSISTANCE_ACTIONS)[number];

/** Part of the API contract, but delivered by later milestones. */
export const DEFERRED_ACTIONS: Record<string, string> = {
  "study.generate": "M4 (study system)",
  "task.complete": "M5 (approved Google Task completion)",
};

export function isAssistanceAction(value: unknown): value is AssistanceAction {
  return typeof value === "string" && (ASSISTANCE_ACTIONS as readonly string[]).includes(value);
}

/** Database enum spelling (dots are not allowed in Prisma enum identifiers). */
export type AssistanceActionDb =
  "assignment_explain" | "assignment_outline" | "assignment_draft" | "assignment_review";

export const actionToDb = (a: AssistanceAction) => a.replace(".", "_") as AssistanceActionDb;
export const actionFromDb = (a: AssistanceActionDb) => a.replace("_", ".") as AssistanceAction;

export type ArtifactKindValue = "explanation" | "outline" | "draft" | "review";

export const ARTIFACT_KIND_FOR_ACTION: Record<AssistanceAction, ArtifactKindValue> = {
  "assignment.explain": "explanation",
  "assignment.outline": "outline",
  "assignment.draft": "draft",
  "assignment.review": "review",
};

export const ACTION_LABEL: Record<AssistanceAction, string> = {
  "assignment.explain": "Explain the concepts",
  "assignment.outline": "Outline a plan",
  "assignment.draft": "Write a draft for your review",
  "assignment.review": "Review your own work",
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
// Assistance policy
// ---------------------------------------------------------------------------------------

export type AssistanceModeValue = "unknown" | "permitted" | "limited" | "prohibited";

export const ASSISTANCE_MODES: readonly AssistanceModeValue[] = [
  "unknown",
  "permitted",
  "limited",
  "prohibited",
];

/**
 * `full`              — the requested help as asked.
 * `no_final_answers`  — explanations, structure and feedback; no submittable answers or prose.
 * `analogous_only`    — study help on analogous material only; nothing about the actual
 *                       assessed questions.
 */
export type AssistanceConstraint = "full" | "no_final_answers" | "analogous_only";

export type PolicyBlockReason =
  "restricted_assessment" | "policy_prohibited" | "policy_unknown" | "policy_limited";

export type PolicyDecision =
  | { allowed: true; constraint: AssistanceConstraint }
  | { allowed: false; reason: PolicyBlockReason; alternative: AssistanceAction };

/**
 * Decide whether an action may be generated under the student's stated policy. A live or
 * upcoming restricted quiz/test overrides every mode: only analogous study help is allowed.
 */
export function evaluateAssistance(input: {
  action: AssistanceAction;
  mode: AssistanceModeValue;
  restrictedAssessment: boolean;
}): PolicyDecision {
  const { action, mode } = input;
  const studyOnly = (reason: PolicyBlockReason): PolicyDecision =>
    action === "assignment.explain"
      ? { allowed: true, constraint: "analogous_only" }
      : { allowed: false, reason, alternative: "assignment.explain" };

  if (input.restrictedAssessment) return studyOnly("restricted_assessment");
  switch (mode) {
    case "prohibited":
      return studyOnly("policy_prohibited");
    case "unknown":
      // Start with explanation, structure and clarification; ask for the rules before
      // producing anything assessable.
      if (action === "assignment.draft")
        return { allowed: false, reason: "policy_unknown", alternative: "assignment.outline" };
      return { allowed: true, constraint: "no_final_answers" };
    case "limited":
      if (action === "assignment.draft")
        return { allowed: false, reason: "policy_limited", alternative: "assignment.outline" };
      return {
        allowed: true,
        constraint: action === "assignment.review" ? "no_final_answers" : "full",
      };
    case "permitted":
      return { allowed: true, constraint: "full" };
  }
}

export const POLICY_BLOCK_MESSAGE: Record<PolicyBlockReason, string> = {
  restricted_assessment:
    "This is a quiz or test that is still open or upcoming. Scholar AI will not generate answers for it; it can explain the underlying ideas with analogous examples instead.",
  policy_prohibited:
    "You marked AI help as prohibited for this assignment. Scholar AI can offer study help using analogous material instead.",
  policy_unknown:
    "The course's AI-use rules for this assignment are unknown. Check the rules and set the assistance mode before asking for a draft; an outline or explanation is available now.",
  policy_limited:
    "You marked AI help as limited for this assignment, which excludes full drafts. An outline, explanation, or review of your own work is available.",
};

export const CONSTRAINT_LABEL: Record<AssistanceConstraint, string> = {
  full: "Full help as requested",
  no_final_answers: "Explanations, structure and feedback only — no submittable answers",
  analogous_only: "Analogous study material only — nothing about the actual assessed questions",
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
