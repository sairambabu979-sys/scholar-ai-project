/**
 * Provider-neutral AI adapter interface (SCHOLAR_AI_PLAN.md §3 AI provider, §6).
 *
 * The adapter only turns a bounded prompt into text plus usage. It has no tools, no network
 * access beyond its own provider, no database and no credentials other than its API key, and
 * nothing it returns can authorize an action.
 */

export type AiEffort = "low" | "medium" | "high";

export interface AiGenerateRequest {
  model: string;
  system: string;
  user: string;
  maxOutputTokens: number;
  /** JSON schema for structured output; the result is validated locally regardless. */
  jsonSchema: Record<string, unknown>;
  timeoutMs: number;
  effort: AiEffort;
}

export type AiStopReason = "end_turn" | "max_tokens" | "refusal" | "other";

export interface AiGenerateResult {
  text: string;
  stopReason: AiStopReason;
  usage: { inputTokens: number; outputTokens: number };
  /** Model that served the request, as reported by the provider. */
  model: string;
}

export interface AiProvider {
  /** Stable identifier recorded with usage and artifacts (e.g. "anthropic", "mock"). */
  readonly id: string;
  /** True when no real model is called (mock mode / tests). Shown to the student. */
  readonly simulated: boolean;
  generate(request: AiGenerateRequest): Promise<AiGenerateResult>;
}

/**
 * `retryable`       — the provider answered with an error before doing work (429/5xx): no output
 *                     was produced, so a bounded retry is safe.
 * `fatal`           — the request itself is unacceptable (auth, bad request, unknown model).
 * `unknown_outcome` — the connection failed or timed out after sending: the model may have run
 *                     and been billed. Never retried blindly.
 */
export type AiErrorKind = "retryable" | "fatal" | "unknown_outcome";

export class AiProviderError extends Error {
  constructor(
    readonly kind: AiErrorKind,
    readonly code: string,
    readonly retryAfterMs?: number,
  ) {
    super(code);
    this.name = "AiProviderError";
  }
}

export const isAiProviderError = (e: unknown): e is AiProviderError => e instanceof AiProviderError;
