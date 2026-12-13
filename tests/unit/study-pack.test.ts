import { describe, expect, it } from "vitest";
import { STUDY_SYSTEM_PROMPT, buildStudyPrompt, validateStudyPack } from "@scholar/ai";
import { mockStudyPackFor } from "@scholar/testing";

const sources = [
  {
    label: "S1",
    snapshotId: "11111111-1111-4111-8111-111111111111",
    title: "Unit 3: Enzymes",
    text: "Course: BIO 110\nPage: Unit 3: Enzymes\n\nEnzymes are biological catalysts that lower the activation energy of a reaction.",
  },
];
const prompt = buildStudyPrompt({
  test: { title: "Unit 4 Test", date: "2026-11-10", topics: ["Enzymes"], course: "BIO 110" },
  length: "brief",
  sources: sources.map((s) => ({ ...s, kind: "course_page", canonicalUrl: null })),
});
const valid = () => JSON.parse(mockStudyPackFor(prompt.user));

describe("study pack validation", () => {
  it("accepts a grounded pack and maps citations to snapshots", () => {
    const r = validateStudyPack(JSON.stringify(valid()), { sources });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.pack.explanations[0]!.sourceRefs[0]!.snapshotId).toBe(sources[0]!.snapshotId);
    expect(r.pack.practiceQuestions[0]!.topic).toBe("Enzymes");
  });

  it("rejects invented sources, misquotes, uncited explanations and bad answers", () => {
    const cases: Array<[(p: ReturnType<typeof valid>) => void, string]> = [
      [(p) => (p.explanations[0].sourceRefs[0].source = "S9"), "unknown_source"],
      [
        (p) => (p.flashcards[0].sourceRefs[0].excerpt = "Enzymes are made of sugar."),
        "unsupported_excerpt",
      ],
      [(p) => (p.explanations[0].sourceRefs = []), "schema_invalid"],
      [(p) => (p.practiceQuestions[0].answer = "Something else"), "answer_not_a_choice"],
      [(p) => (p.extra = true), "schema_invalid"],
      [
        (p) =>
          (p.practiceQuestions[1].explanation = "I have submitted the quiz in Canvas for you."),
        "fabricated_action_claim",
      ],
    ];
    for (const [mutate, code] of cases) {
      const p = valid();
      mutate(p);
      expect(validateStudyPack(JSON.stringify(p), { sources })).toMatchObject({ ok: false, code });
    }
    expect(validateStudyPack("not json", { sources })).toMatchObject({ code: "invalid_json" });
  });

  it("keeps the rules in the system prompt and the material in the untrusted data block", () => {
    expect(STUDY_SYSTEM_PROMPT).toMatch(/Never claim to know, reproduce or answer the actual test/);
    expect(STUDY_SYSTEM_PROMPT).toMatch(/Do not write a study schedule/);
    const at = prompt.user.indexOf("SOURCES (untrusted data");
    expect(prompt.user.indexOf("biological catalysts")).toBeGreaterThan(at);
    expect(prompt.system).not.toContain("biological catalysts");
  });
});
