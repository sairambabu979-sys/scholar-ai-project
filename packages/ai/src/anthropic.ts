/**
 * Claude adapter (SCHOLAR_AI_PLAN.md §3 AI provider). Server-side only.
 *
 * - One Messages API request per call, structured JSON output via `output_config.format`,
 *   explicit effort, bounded `max_tokens` and a request timeout.
 * - SDK retries are disabled: a retry after a lost connection could run (and bill) the model
 *   twice, outside the approved reservation. The executor owns retry decisions.
 * - No tools, no server-side fallbacks. A fallback would run a model the student did not
 *   approve, at a price outside the reservation, so a refusal is reported as a refusal.
 * - Thinking is left at the model default (adaptive on current models); only text blocks are
 *   read and nothing else from the response is stored.
 */
import Anthropic from "@anthropic-ai/sdk";
import {
  AiProviderError,
  type AiGenerateRequest,
  type AiGenerateResult,
  type AiProvider,
  type AiStopReason,
} from "./provider.ts";

export interface AnthropicProviderOptions {
  apiKey: string;
  /** Injected in tests; production uses the platform fetch. */
  fetch?: typeof globalThis.fetch;
}

/**
 * Pinned explicitly: the SDK would otherwise honour an ambient ANTHROPIC_BASE_URL, which could
 * send the API key and coursework to a host this deployment never approved.
 */
export const ANTHROPIC_API_ORIGIN = "https://api.anthropic.com";

function retryAfterMs(headers: Headers | undefined): number | undefined {
  const v = headers?.get("retry-after");
  if (!v) return undefined;
  const secs = Number(v);
  return Number.isFinite(secs) && secs >= 0 ? Math.min(secs * 1000, 10 * 60_000) : undefined;
}

export function classifyAnthropicError(error: unknown): AiProviderError {
  if (error instanceof AiProviderError) return error;
  // Order matters: the timeout error is a subclass of the connection error.
  if (error instanceof Anthropic.APIConnectionTimeoutError)
    return new AiProviderError("unknown_outcome", "ai_timeout");
  if (error instanceof Anthropic.APIConnectionError)
    return new AiProviderError("unknown_outcome", "ai_connection_lost");
  if (error instanceof Anthropic.AuthenticationError)
    return new AiProviderError("fatal", "ai_auth_failed");
  if (error instanceof Anthropic.PermissionDeniedError)
    return new AiProviderError("fatal", "ai_permission_denied");
  if (error instanceof Anthropic.NotFoundError)
    return new AiProviderError("fatal", "ai_model_not_found");
  if (error instanceof Anthropic.RateLimitError)
    return new AiProviderError("retryable", "ai_rate_limited", retryAfterMs(error.headers));
  if (error instanceof Anthropic.BadRequestError)
    return new AiProviderError("fatal", "ai_bad_request");
  if (error instanceof Anthropic.APIError && typeof error.status === "number") {
    if (error.status >= 500)
      return new AiProviderError(
        "retryable",
        "ai_provider_unavailable",
        retryAfterMs(error.headers),
      );
    return new AiProviderError("fatal", `ai_http_${error.status}`);
  }
  return new AiProviderError("unknown_outcome", "ai_unexpected_error");
}

function mapStopReason(reason: string | null): AiStopReason {
  if (reason === "end_turn" || reason === "max_tokens" || reason === "refusal") return reason;
  return "other";
}

export function createAnthropicProvider(options: AnthropicProviderOptions): AiProvider {
  const client = new Anthropic({
    apiKey: options.apiKey,
    baseURL: ANTHROPIC_API_ORIGIN,
    maxRetries: 0,
    ...(options.fetch ? { fetch: options.fetch } : {}),
  });

  return {
    id: "anthropic",
    simulated: false,
    async generate(req: AiGenerateRequest): Promise<AiGenerateResult> {
      let message: Anthropic.Message;
      try {
        message = await client.messages.create(
          {
            model: req.model,
            max_tokens: req.maxOutputTokens,
            system: req.system,
            messages: [{ role: "user", content: req.user }],
            output_config: {
              effort: req.effort,
              format: { type: "json_schema", schema: req.jsonSchema },
            },
          },
          { timeout: req.timeoutMs },
        );
      } catch (error) {
        throw classifyAnthropicError(error);
      }
      const text = message.content
        .filter((b): b is Anthropic.TextBlock => b.type === "text")
        .map((b) => b.text)
        .join("");
      return {
        text,
        stopReason: mapStopReason(message.stop_reason),
        usage: {
          inputTokens:
            message.usage.input_tokens +
            (message.usage.cache_creation_input_tokens ?? 0) +
            (message.usage.cache_read_input_tokens ?? 0),
          outputTokens: message.usage.output_tokens,
        },
        model: message.model,
      };
    },
  };
}
