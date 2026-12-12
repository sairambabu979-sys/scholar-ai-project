import { describe, expect, it } from "vitest";
import {
  ASSISTANCE_ACTIONS,
  COURSE_MODES,
  DEFAULT_COURSE_MODE,
  actionFromDb,
  actionToDb,
  canTransition,
  evaluateAssistance,
  isAssistanceAction,
  isRestrictedAssessment,
  isTerminalStatus,
  type CourseModeValue,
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

  it("allowlists exactly the plan v2 assignment-help actions", () => {
    expect(ASSISTANCE_ACTIONS).toEqual([
      "assignment.outline",
      "assignment.sources",
      "assignment.review",
      "assignment.draft",
    ]);
    for (const a of [
      "assignment.explain",
      "task.complete",
      "study.generate",
      "canvas.submit",
      "",
      null,
      3,
    ])
      expect(isAssistanceAction(a)).toBe(false);
    for (const a of ASSISTANCE_ACTIONS) expect(actionFromDb(actionToDb(a))).toBe(a);
    // Earlier records stay readable.
    expect(actionFromDb("assignment_explain")).toBe("assignment.explain");
  });
});

describe("course modes", () => {
  const evalFor = (mode: CourseModeValue, restricted = false) =>
    Object.fromEntries(
      ASSISTANCE_ACTIONS.map((action) => {
        const d = evaluateAssistance({ action, mode, restrictedAssessment: restricted });
        return [action, d.allowed ? d.constraint : `blocked:${d.reason}`];
      }),
    );

  it("defaults to outline only", () => {
    expect(DEFAULT_COURSE_MODE).toBe("outline_only");
  });

  it("maps every mode to explicit allowances", () => {
    expect(evalFor("outline_only")).toEqual({
      "assignment.outline": "no_final_answers",
      "assignment.sources": "no_final_answers",
      "assignment.review": "no_final_answers",
      "assignment.draft": "blocked:course_mode_outline_only",
    });
    expect(evalFor("drafts_on")).toEqual({
      "assignment.outline": "full",
      "assignment.sources": "full",
      "assignment.review": "full",
      "assignment.draft": "full",
    });
    expect(evalFor("off")).toEqual({
      "assignment.outline": "blocked:course_mode_off",
      "assignment.sources": "blocked:course_mode_off",
      "assignment.review": "blocked:course_mode_off",
      "assignment.draft": "blocked:course_mode_off",
    });
  });

  it("offers an allowed alternative when a draft is blocked", () => {
    const d = evaluateAssistance({
      action: "assignment.draft",
      mode: "outline_only",
      restrictedAssessment: false,
    });
    expect(d).toMatchObject({ allowed: false, alternative: "assignment.outline" });
  });

  it("an open quiz overrides every mode, even drafts on: a source list only (S17)", () => {
    for (const mode of COURSE_MODES)
      expect(evalFor(mode, true)).toEqual({
        "assignment.outline": "blocked:restricted_assessment",
        "assignment.sources": "no_final_answers",
        "assignment.review": "blocked:restricted_assessment",
        "assignment.draft": "blocked:restricted_assessment",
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
