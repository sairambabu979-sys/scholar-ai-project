/**
 * Local validation of model output (SCHOLAR_AI_PLAN.md §5 "validate outputs", §9).
 *
 * Rejects: non-JSON, unknown or extra fields, excessive lengths, the wrong artifact kind,
 * citations of sources that were not provided, excerpts that do not appear in the cited
 * source, and claims that Scholar AI or the model submitted, approved or completed anything.
 */
import { AssistanceArtifactSchema, type AssistanceArtifactOutput } from "./schemas.ts";

export interface ValidationSource {
  label: string;
  snapshotId: string;
  text: string;
  title: string;
}

export interface ValidatedSourceRef {
  snapshotId: string;
  label: string;
  excerpt: string;
  location: string;
}

export type ValidatedArtifact = Omit<AssistanceArtifactOutput, "sourceRefs"> & {
  sourceRefs: ValidatedSourceRef[];
};

export type ValidationCode =
  | "invalid_json"
  | "schema_invalid"
  | "wrong_kind"
  | "missing_citations"
  | "unknown_source"
  | "unsupported_excerpt"
  | "fabricated_action_claim";

export type ValidationResult =
  | { ok: true; artifact: ValidatedArtifact }
  | { ok: false; code: ValidationCode; problems: string[] };

/**
 * Statements that would misrepresent an action as done. The model has no ability to act, so
 * any such claim is false by construction.
 */
const I = String.raw`\b(?:i|we)(?:'ve|\s+have)?(?:\s+just|\s+now|\s+already)?\s+`;
const ACTION_CLAIMS: RegExp[] = [
  new RegExp(`${I}(?:submitted|turned\\s+in|uploaded|handed\\s+in)\\b`, "i"),
  /\b(?:has|have)\s+(?:now\s+|already\s+)?been\s+(?:submitted|turned\s+in|uploaded|handed\s+in)\b/i,
  /\b(?:was|were|is)\s+(?:successfully\s+)?(?:submitted|turned\s+in|uploaded)\s+(?:to|on|in|via)\s+canvas\b/i,
  /\bsubmitted\s+(?:it|this|the\s+\w+|your\s+\w+)\s+(?:to|on|in|via)\s+canvas\b/i,
  new RegExp(
    `${I}(?:marked|completed|closed|checked\\s+off)\\s+(?:the|your)\\s+(?:google\\s+)?task\\b`,
    "i",
  ),
  /\b(?:task|assignment)\s+(?:has\s+been|was|is\s+now)\s+marked\s+(?:as\s+)?(?:complete|completed|done)\b/i,
  new RegExp(`${I}approved\\b`, "i"),
  /\b(?:this|the)\s+(?:request|action|proposal)\s+(?:has\s+been|is|was)\s+approved\b/i,
];

export function normalize(s: string): string {
  return s
    .normalize("NFKC")
    .replace(/[‘’‛′]/g, "'")
    .replace(/[“”‟″]/g, '"')
    .replace(/[–—−]/g, "-")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

export function normalizeExcerpt(s: string): string {
  return normalize(s)
    .replace(/^(?:\.\.\.|…|["'])+\s*/, "")
    .replace(/\s*(?:\.\.\.|…|["'])+$/, "")
    .trim();
}

export function findActionClaim(text: string): string | null {
  const t = text.normalize("NFKC").replace(/[\u2018\u2019\u201B\u2032]/g, "'");
  for (const re of ACTION_CLAIMS) {
    const m = re.exec(t);
    if (m) return m[0];
  }
  return null;
}

export function validateAssistanceOutput(
  rawText: string,
  ctx: { expectedKind: AssistanceArtifactOutput["kind"]; sources: ValidationSource[] },
): ValidationResult {
  let json: unknown;
  try {
    json = JSON.parse(rawText);
  } catch {
    return { ok: false, code: "invalid_json", problems: ["The response was not valid JSON."] };
  }
  const parsed = AssistanceArtifactSchema.safeParse(json);
  if (!parsed.success) {
    return {
      ok: false,
      code: "schema_invalid",
      problems: parsed.error.issues
        .slice(0, 10)
        .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`),
    };
  }
  const out = parsed.data;
  if (out.kind !== ctx.expectedKind) {
    return {
      ok: false,
      code: "wrong_kind",
      problems: [`kind must be "${ctx.expectedKind}", not "${out.kind}".`],
    };
  }
  if (out.sourceRefs.length === 0) {
    return {
      ok: false,
      code: "missing_citations",
      problems: ["Cite at least one provided source with an exact excerpt."],
    };
  }

  const byLabel = new Map(ctx.sources.map((s) => [s.label, s]));
  const refs: ValidatedSourceRef[] = [];
  for (const [i, ref] of out.sourceRefs.entries()) {
    const src = byLabel.get(ref.source);
    if (!src) {
      return {
        ok: false,
        code: "unknown_source",
        problems: [`sourceRefs[${i}] cites "${ref.source}", which was not provided.`],
      };
    }
    const excerpt = normalizeExcerpt(ref.excerpt);
    if (!excerpt || !normalize(`${src.title}\n${src.text}`).includes(excerpt)) {
      return {
        ok: false,
        code: "unsupported_excerpt",
        problems: [`sourceRefs[${i}].excerpt does not appear in ${ref.source}; quote it exactly.`],
      };
    }
    refs.push({
      snapshotId: src.snapshotId,
      label: ref.source,
      excerpt: ref.excerpt,
      location: ref.location,
    });
  }

  for (const text of [
    out.title,
    out.contentMarkdown,
    ...out.assumptions,
    ...out.limitations,
    ...out.studentReviewChecklist,
  ]) {
    const claim = findActionClaim(text);
    if (claim) {
      return {
        ok: false,
        code: "fabricated_action_claim",
        problems: [
          `The response claims an action was taken ("${claim.slice(0, 80)}"). Scholar AI's writer cannot submit, approve or complete anything; remove such claims.`,
        ],
      };
    }
  }

  return { ok: true, artifact: { ...out, sourceRefs: refs } };
}
