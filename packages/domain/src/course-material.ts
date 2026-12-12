/**
 * Choosing course material to send with an assistance request (plan v2 §4.4, §9).
 *
 * Deterministic and explainable: course pages are ranked by how many of the assignment's
 * keywords they share (title matches count more, except words every page title shares), then
 * taken whole, in rank order, while they
 * fit the request's budget. A page is never cut: one that does not fit is reported as left out.
 * Pages that share no keyword are not relevant and are not mentioned.
 */

export interface MaterialCandidate {
  id: string;
  title: string;
  /** Exactly what would be sent (its size counts against the budget). */
  text: string;
  /** What relevance is judged on, when it differs from `text` (e.g. without shared headers). */
  rankText?: string;
}

export interface MaterialBudget {
  maxItems: number;
  /** Bytes of the page text as it will appear in the prompt (JSON-escaped UTF-8). */
  maxBytes: number;
}

export type MaterialExclusionReason = "size_limit" | "item_limit";

export interface MaterialSelection<C extends MaterialCandidate> {
  included: C[];
  excluded: Array<{ item: C; reason: MaterialExclusionReason }>;
}

/** Budgets per request kind: a source list may carry more material than other help. */
export const MATERIAL_BUDGET = {
  standard: { maxItems: 3, maxBytes: 16_000 },
  sources: { maxItems: 8, maxBytes: 32_000 },
} as const satisfies Record<string, MaterialBudget>;

/** At most this many left-out pages are listed by name. */
export const MAX_REPORTED_EXCLUSIONS = 10;

const STOPWORDS = new Set([
  "about",
  "after",
  "also",
  "been",
  "before",
  "being",
  "both",
  "can't",
  "does",
  "each",
  "from",
  "have",
  "into",
  "just",
  "more",
  "most",
  "must",
  "only",
  "other",
  "over",
  "should",
  "some",
  "such",
  "than",
  "that",
  "their",
  "them",
  "then",
  "there",
  "these",
  "they",
  "this",
  "those",
  "through",
  "under",
  "until",
  "very",
  "were",
  "what",
  "when",
  "where",
  "which",
  "while",
  "will",
  "with",
  "would",
  "your",
  "you'll",
  "assignment",
  "submit",
  "submission",
  "due",
  "points",
  "page",
  "none",
  "listed",
  "provided",
]);

/** Fold simple English plurals so "enzymes" matches "enzyme" (both sides get the same rule). */
function singular(w: string): string {
  if (w.length > 4 && w.endsWith("ies")) return `${w.slice(0, -3)}y`;
  if (w.length > 4 && w.endsWith("s") && !/(ss|is|us)$/.test(w)) return w.slice(0, -1);
  return w;
}

/** Lower-case words of four or more letters/digits, minus common words, plurals folded. */
export function keywordsOf(text: string): Set<string> {
  const out = new Set<string>();
  for (const raw of text.toLowerCase().split(/[^\p{L}\p{N}']+/u)) {
    const w = raw.replace(/^'+|'+$/g, "");
    if (w.length >= 4 && !STOPWORDS.has(w)) out.add(singular(w));
  }
  return out;
}

const encoder = new TextEncoder();
export const promptBytesOf = (text: string) => encoder.encode(JSON.stringify(text)).length;

function overlap(a: Set<string>, b: Set<string>): number {
  let n = 0;
  for (const w of a) if (b.has(w)) n++;
  return n;
}

export function selectCourseMaterial<C extends MaterialCandidate>(
  candidates: readonly C[],
  query: string,
  budget: MaterialBudget,
): MaterialSelection<C> {
  const docs = candidates.map((c) => ({
    c,
    title: keywordsOf(c.title),
    body: keywordsOf(c.rankText ?? c.text),
  }));
  const q = keywordsOf(query);
  // A word in every page title is a label ("Unit", "Week", "(synthetic)"), not a topic: it
  // does not count in titles (it still counts in page bodies).
  const titleQ = new Set(
    [...q].filter((w) => docs.length < 2 || !docs.every((d) => d.title.has(w))),
  );
  const ranked = docs
    .map((d) => ({ c: d.c, score: 3 * overlap(d.title, titleQ) + overlap(d.body, q) }))
    .filter((r) => r.score > 0)
    .sort(
      (a, b) =>
        b.score - a.score ||
        a.c.title.localeCompare(b.c.title, "en") ||
        (a.c.id < b.c.id ? -1 : a.c.id > b.c.id ? 1 : 0),
    );
  const included: C[] = [];
  const excluded: MaterialSelection<C>["excluded"] = [];
  let bytes = 0;
  for (const { c } of ranked) {
    if (included.length >= budget.maxItems) {
      excluded.push({ item: c, reason: "item_limit" });
      continue;
    }
    const size = promptBytesOf(c.text);
    if (bytes + size > budget.maxBytes) {
      excluded.push({ item: c, reason: "size_limit" });
      continue;
    }
    included.push(c);
    bytes += size;
  }
  return { included, excluded };
}

export const EXCLUSION_LABEL: Record<MaterialExclusionReason, string> = {
  size_limit: "left out whole to stay within the request size (pages are never cut)",
  item_limit: "left out: more relevant pages were already included",
};
