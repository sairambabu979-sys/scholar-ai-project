import { describe, expect, it } from "vitest";
import {
  ASSISTANCE_ACTIONS,
  actionFromDb,
  actionToDb,
  canTransition,
  evaluateAssistance,
  isAssistanceAction,
  isRestrictedAssessment,
  isTerminalStatus,
  type ProposalStatusValue,
} from "@scholar/domain";

describe("proposal state machine", () => {
  it("follows the plan's transitions and nothing else", () => {
    const ok: Array<[ProposalStatusValue, ProposalStatusValue]> = [
      ["draft", "pending"],
      ["pending", "approved"],
      ["pending", "rejected"],
      ["pending", "expired"],
      ["pending", "cancelled"],
      ["pending", "invalidated"],
      ["approved", "executing"],
      ["approved", "expired"],
      ["approved", "cancelled"],
      ["approved", "invalidated"],
      ["executing", "succeeded"],
      ["executing", "failed"],
      ["executing", "unknown_outcome"],
      ["executing", "cancelled"],
    ];
    for (const [from, to] of ok) expect(canTransition(from, to)).toBe(true);
    const bad: Array<[ProposalStatusValue, ProposalStatusValue]> = [
      ["pending", "executing"],
      ["rejected", "approved"],
      ["expired", "approved"],
      ["succeeded", "executing"],
      ["approved", "pending"],
      ["executing", "approved"],
      ["unknown_outcome", "succeeded"],
    ];
    for (const [from, to] of bad) expect(canTransition(from, to)).toBe(false);
    for (const t of ["succeeded", "failed", "rejected", "expired", "cancelled"] as const)
      expect(isTerminalStatus(t)).toBe(true);
  });

  it("allowlists exactly the M3 actions", () => {
    expect(ASSISTANCE_ACTIONS).toEqual([
      "assignment.explain",
      "assignment.outline",
      "assignment.draft",
      "assignment.review",
    ]);
    for (const a of ["task.complete", "study.generate", "canvas.submit", "", null, 3])
      expect(isAssistanceAction(a)).toBe(false);
    for (const a of ASSISTANCE_ACTIONS) expect(actionFromDb(actionToDb(a))).toBe(a);
  });
});

describe("assistance policy", () => {
  const evalFor = (mode: "unknown" | "permitted" | "limited" | "prohibited", restricted = false) =>
    Object.fromEntries(
      ASSISTANCE_ACTIONS.map((action) => {
        const d = evaluateAssistance({ action, mode, restrictedAssessment: restricted });
        return [action, d.allowed ? d.constraint : `blocked:${d.reason}`];
      }),
    );

  it("maps every mode to explicit allowances", () => {
    expect(evalFor("permitted")).toEqual({
      "assignment.explain": "full",
      "assignment.outline": "full",
      "assignment.draft": "full",
      "assignment.review": "full",
    });
    expect(evalFor("limited")).toEqual({
      "assignment.explain": "full",
      "assignment.outline": "full",
      "assignment.draft": "blocked:policy_limited",
      "assignment.review": "no_final_answers",
    });
    expect(evalFor("unknown")).toEqual({
      "assignment.explain": "no_final_answers",
      "assignment.outline": "no_final_answers",
      "assignment.draft": "blocked:policy_unknown",
      "assignment.review": "no_final_answers",
    });
    expect(evalFor("prohibited")).toEqual({
      "assignment.explain": "analogous_only",
      "assignment.outline": "blocked:policy_prohibited",
      "assignment.draft": "blocked:policy_prohibited",
      "assignment.review": "blocked:policy_prohibited",
    });
  });

  it("a restricted assessment overrides even 'permitted'", () => {
    expect(evalFor("permitted", true)).toEqual({
      "assignment.explain": "analogous_only",
      "assignment.outline": "blocked:restricted_assessment",
      "assignment.draft": "blocked:restricted_assessment",
      "assignment.review": "blocked:restricted_assessment",
    });
  });

  it("treats open and upcoming quizzes as restricted, closed ones as past", () => {
    const now = new Date("2026-11-04T15:00:00Z");
    const quiz = { isQuiz: true, submissionTypes: [], dueAt: null, lockAt: null };
    expect(isRestrictedAssessment(quiz, now)).toBe(true);
    expect(isRestrictedAssessment({ ...quiz, dueAt: new Date("2026-11-07T00:00:00Z") }, now)).toBe(
      true,
    );
    expect(isRestrictedAssessment({ ...quiz, lockAt: new Date("2026-11-01T00:00:00Z") }, now)).toBe(
      false,
    );
    expect(
      isRestrictedAssessment(
        { isQuiz: false, submissionTypes: ["online_quiz"], dueAt: null, lockAt: null },
        now,
      ),
    ).toBe(true);
    expect(
      isRestrictedAssessment(
        { isQuiz: false, submissionTypes: ["online_upload"], dueAt: null, lockAt: null },
        now,
      ),
    ).toBe(false);
  });
});
