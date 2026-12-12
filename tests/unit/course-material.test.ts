import { describe, expect, it } from "vitest";
import { MATERIAL_BUDGET, keywordsOf, promptBytesOf, selectCourseMaterial } from "@scholar/domain";

const page = (id: string, title: string, text: string) => ({ id, title, text });

describe("course material selection", () => {
  it("extracts lower-case keywords, drops short and common words, folds plurals", () => {
    expect([...keywordsOf("The Enzymes kinetics LAB: what you'll measure, and why")]).toEqual([
      "enzyme",
      "kinetic",
      "measure",
    ]);
    expect([...keywordsOf("studies analysis class")]).toEqual(["study", "analysis", "class"]);
  });

  it("ranks by shared keywords (title counts more) and ignores unrelated pages", () => {
    const pages = [
      page("p1", "Lab safety notes", "Wear goggles at all times."),
      page(
        "p2",
        "Unit 3: Enzymes",
        "Enzymes lower activation energy; kinetics depend on substrate.",
      ),
      page("p3", "Unit 4: Cellular respiration", "Glycolysis and the Krebs cycle. Enzymes help."),
    ];
    const r = selectCourseMaterial(pages, "Enzyme kinetics lab report: enzymes and substrate", {
      maxItems: 3,
      maxBytes: 10_000,
    });
    expect(r.included.map((p) => p.id)).toEqual(["p2", "p3"]);
    expect(r.excluded).toEqual([]);
  });

  it("is deterministic for ties (title, then id)", () => {
    const pages = [page("b", "Topic", "enzymes"), page("a", "Topic", "enzymes")];
    const r1 = selectCourseMaterial(pages, "enzymes", MATERIAL_BUDGET.standard);
    const r2 = selectCourseMaterial([...pages].reverse(), "enzymes", MATERIAL_BUDGET.standard);
    expect(r1.included.map((p) => p.id)).toEqual(["a", "b"]);
    expect(r2.included.map((p) => p.id)).toEqual(["a", "b"]);
  });

  it("takes pages whole, never cut, and reports what it left out", () => {
    const big = page("big", "Enzymes in depth", `enzymes ${"x".repeat(9_000)}`);
    const small = page("small", "Enzymes summary", "enzymes are catalysts");
    const r = selectCourseMaterial([big, small], "enzymes", { maxItems: 3, maxBytes: 5_000 });
    expect(r.included).toEqual([small]);
    expect(r.included[0]!.text).toBe(small.text);
    expect(r.excluded).toEqual([{ item: big, reason: "size_limit" }]);
  });

  it("can rank on different text than it sends, while sizing what it sends", () => {
    const header = "Course: BIO 110 Introductory Biology\n";
    const pages = [
      { id: "a", title: "Glycolysis", text: `${header}pyruvate`, rankText: "pyruvate" },
      { id: "b", title: "Enzymes", text: `${header}catalysts`, rankText: "catalysts" },
    ];
    const r = selectCourseMaterial(pages, "Introductory Biology catalysts", {
      maxItems: 3,
      maxBytes: 10_000,
    });
    expect(r.included.map((p) => p.id)).toEqual(["b"]);
  });

  it("does not count a word every title shares in titles, but still counts it in bodies", () => {
    const pages = [
      page("a", "Unit 3 (synthetic)", "enzymes"),
      page("b", "Unit 4 (synthetic)", "glycolysis"),
    ];
    const r = selectCourseMaterial(pages, "Synthetic assignment about enzymes", {
      maxItems: 3,
      maxBytes: 10_000,
    });
    expect(r.included.map((p) => p.id)).toEqual(["a"]);
    const allAboutEnzymes = [page("a", "Part 1", "enzymes"), page("b", "Part 2", "enzymes")];
    expect(
      selectCourseMaterial(allAboutEnzymes, "enzymes", MATERIAL_BUDGET.standard).included,
    ).toHaveLength(2);
  });

  it("respects the item limit", () => {
    const pages = Array.from({ length: 5 }, (_, i) => page(`p${i}`, `Enzymes ${i}`, "enzymes"));
    const r = selectCourseMaterial(pages, "enzymes", { maxItems: 2, maxBytes: 100_000 });
    expect(r.included).toHaveLength(2);
    expect(r.excluded.map((e) => e.reason)).toEqual(["item_limit", "item_limit", "item_limit"]);
  });

  it("measures bytes as they appear in the JSON prompt", () => {
    expect(promptBytesOf('a"b\n')).toBe(JSON.stringify('a"b\n').length);
    expect(promptBytesOf("é")).toBe(4); // quotes + two UTF-8 bytes
  });

  it("a source list may carry more material than other help", () => {
    expect(MATERIAL_BUDGET.sources.maxItems).toBeGreaterThan(MATERIAL_BUDGET.standard.maxItems);
    expect(MATERIAL_BUDGET.sources.maxBytes).toBeGreaterThan(MATERIAL_BUDGET.standard.maxBytes);
  });
});
