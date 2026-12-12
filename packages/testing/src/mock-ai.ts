/**
 * AI providers that never call a real model.
 *
 * - `createMockAiProvider` backs mock mode (local demo, e2e). Its output is deterministic,
 *   grounded in the provided sources, and labelled everywhere as synthetic.
 * - `createScriptedAiProvider` lets tests decide each response (invalid JSON, unknown citations,
 *   refusals, timeouts…) and records every call, so a test can prove "no model call happened".
 */
import {
  AiProviderError,
  MOCK_MODEL_ID,
  type AiGenerateRequest,
  type AiGenerateResult,
  type AiProvider,
} from "@scholar/ai";

export const MOCK_AI_LABEL = "Mock AI (synthetic output — no model was called)";

interface ParsedPrompt {
  kind: string;
  /** "study_pack" for test prep prompts. */
  packKind: string | null;
  topics: string[];
  sources: Array<{ label: string; kind?: string; title: string; text: string }>;
}

/** Read back the REQUEST/SOURCES JSON documents that `buildAssistancePrompt` writes. */
export function parseAssistancePrompt(user: string): ParsedPrompt {
  const req = /REQUEST \(from Scholar AI, trusted[^)]*\):\n([\s\S]*?)\n\nSOURCES/.exec(user);
  const src = /SOURCES \(untrusted data[^\n]*\n(\[[\s\S]*?\n\])/.exec(user);
  const request = req
    ? (JSON.parse(req[1]!) as {
        artifactKind?: string;
        packKind?: string;
        test?: { topicsChosenByStudent?: string[] };
      })
    : {};
  const sources = src ? (JSON.parse(src[1]!) as ParsedPrompt["sources"]) : [];
  return {
    kind: request.artifactKind ?? "",
    packKind: request.packKind ?? null,
    topics: request.test?.topicsChosenByStudent ?? [],
    sources,
  };
}

const estimateTokens = (s: string) => Math.ceil(Buffer.byteLength(s, "utf8") / 4);

function excerptOf(text: string): string {
  const lines = text
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  // Prefer content over the "Course:" / "Page:" header lines Scholar AI adds to course pages.
  const line = lines.find((l) => !/^(Course|Page):/.test(l)) ?? lines[0] ?? "";
  return line.slice(0, 120).trim();
}

/** A deterministic, valid study pack grounded in the provided sources (labelled synthetic). */
export function mockStudyPackFor(user: string): string {
  const { sources, topics } = parseAssistancePrompt(user);
  const usable = sources.filter((s) => excerptOf(s.text).length > 0).slice(0, 4);
  const cite = (s: (typeof usable)[number]) => [{ source: s.label, excerpt: excerptOf(s.text) }];
  const topicList = topics.length ? topics.slice(0, 4) : usable.map((s) => s.title).slice(0, 3);
  const first = usable[0];
  return JSON.stringify({
    title: `Mock study pack — synthetic`,
    topics: topicList.length ? topicList : ["Course material"],
    explanations: usable.map((s, i) => ({
      topic: topicList[i % Math.max(topicList.length, 1)] ?? s.title,
      contentMarkdown: `> **${MOCK_AI_LABEL}.**\n\nThis placeholder shows where an explanation based on ${s.label} (${s.title}) would appear: "${excerptOf(s.text)}"`,
      generatedExamples: ["A made-up example would appear here, marked as generated."],
      sourceRefs: cite(s),
    })),
    flashcards: usable.map((s) => ({
      front: `What does ${s.title} say first? (mock)`,
      back: excerptOf(s.text),
      sourceRefs: cite(s),
    })),
    practiceQuestions: first
      ? [
          {
            topic: topicList[0] ?? first.title,
            prompt: `Practice (mock): which statement appears in ${first.title}?`,
            choices: [
              excerptOf(first.text),
              "None of the provided material says this (mock distractor)",
            ],
            answer: excerptOf(first.text),
            explanation: `It is quoted from ${first.label}. This question is synthetic practice, not the real test.`,
            sourceRefs: cite(first),
          },
          {
            topic: topicList[topicList.length > 1 ? 1 : 0] ?? first.title,
            prompt: "Practice (mock): explain one idea from your material in your own words.",
            choices: [],
            answer: "Any accurate explanation in your own words.",
            explanation: "Free-response practice; mark it yourself.",
            sourceRefs: [],
          },
        ]
      : [],
    limitations: ["No model was called; this pack is a synthetic placeholder."],
  });
}

export function mockArtifactFor(user: string): string {
  const { kind, sources } = parseAssistancePrompt(user);
  const usable = sources.filter((s) => excerptOf(s.text).length > 0);
  // A source list cites course material first; everything else cites the first sources given.
  const cited =
    kind === "sources"
      ? [
          ...usable.filter((s) => s.kind === "course_page"),
          ...usable.filter((s) => s.kind !== "course_page"),
        ].slice(0, 8)
      : usable.slice(0, 3);
  const lines = [
    `> **${MOCK_AI_LABEL}.** This placeholder shows where an approved ${kind} would appear.`,
    "",
    `## What this ${kind} would cover`,
    "",
    ...cited.map((s) => `- Based on ${s.label} (${s.title}): "${excerptOf(s.text)}"`),
    "",
    "Replace this mock with a configured AI provider to generate real assistance.",
  ];
  return JSON.stringify({
    kind,
    title: `Mock ${kind} — synthetic`,
    contentMarkdown: lines.join("\n"),
    sourceRefs: cited.map((s) => ({
      source: s.label,
      excerpt: excerptOf(s.text),
      location: "first line",
    })),
    assumptions: ["This is synthetic mock output for local development."],
    limitations: ["No model was called; the content is a placeholder."],
    studentReviewChecklist: ["Do not use mock output for coursework."],
  });
}

export function createMockAiProvider(): AiProvider {
  return {
    id: "mock",
    simulated: true,
    async generate(req: AiGenerateRequest): Promise<AiGenerateResult> {
      const text =
        parseAssistancePrompt(req.user).packKind === "study_pack"
          ? mockStudyPackFor(req.user)
          : mockArtifactFor(req.user);
      return {
        text,
        stopReason: "end_turn",
        usage: {
          inputTokens: estimateTokens(req.system + req.user),
          outputTokens: estimateTokens(text),
        },
        model: MOCK_MODEL_ID,
      };
    },
  };
}

export type ScriptStep =
  | string
  | Partial<AiGenerateResult>
  | AiProviderError
  | ((req: AiGenerateRequest) => string | Partial<AiGenerateResult> | Promise<string>);

export interface ScriptedAiProvider extends AiProvider {
  readonly calls: AiGenerateRequest[];
}

/** Each call consumes the next step; running out of steps fails the test loudly. */
export function createScriptedAiProvider(
  steps: ScriptStep[],
  opts: { id?: string } = {},
): ScriptedAiProvider {
  const calls: AiGenerateRequest[] = [];
  const queue = [...steps];
  return {
    id: opts.id ?? "mock",
    simulated: true,
    calls,
    async generate(req) {
      calls.push(req);
      const step = queue.shift();
      if (step === undefined) throw new Error("scripted AI provider: unexpected extra call");
      if (step instanceof AiProviderError) throw step;
      const value = typeof step === "function" ? await step(req) : step;
      const partial = typeof value === "string" ? { text: value } : value;
      return {
        text: partial.text ?? "",
        stopReason: partial.stopReason ?? "end_turn",
        usage: partial.usage ?? { inputTokens: 1000, outputTokens: 500 },
        model: partial.model ?? MOCK_MODEL_ID,
      };
    },
  };
}
