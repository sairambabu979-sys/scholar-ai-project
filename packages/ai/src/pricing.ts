/**
 * Cost ceilings for approved generations (SCHOLAR_AI_PLAN.md §5 budget reservations).
 *
 * Prices are Anthropic first-party list prices in USD per million tokens, copied from the
 * Claude API reference cached 2026-11-03 and checked against the live pricing page
 * (platform.claude.com/docs/en/about-claude/pricing) on 2026-12-29. They change: recheck
 * before relying on them, and add a model here before configuring it (an unpriced model is
 * refused, never guessed).
 *
 * The ceiling is a deliberate over-estimate so a reservation can never be exceeded:
 *  - input tokens are bounded by UTF-8 bytes (a token is at least one byte) plus overhead;
 *  - output tokens are bounded by `max_tokens`, which also caps any thinking tokens;
 *  - one schema-repair call is included, whose input also carries the first output (allowed
 *    twice its token bound for JSON escaping). The executor also checks the exact repair prompt
 *    against what is left of the reservation before making that call.
 * Actual usage reported by the provider is settled afterwards and is normally far lower.
 */

export interface ModelPrice {
  inputUsdPerMTok: number;
  outputUsdPerMTok: number;
}

export const MOCK_MODEL_ID = "mock-assistant-v1";

export const MODEL_PRICES: Record<string, ModelPrice> = {
  "claude-opus-5-6": { inputUsdPerMTok: 4, outputUsdPerMTok: 20 },
  "claude-sonnet-5-6": { inputUsdPerMTok: 2, outputUsdPerMTok: 10 },
  "claude-fable-5-2": { inputUsdPerMTok: 8, outputUsdPerMTok: 40 },
  "claude-opus-5-5": { inputUsdPerMTok: 4, outputUsdPerMTok: 20 },
  "claude-opus-5": { inputUsdPerMTok: 5, outputUsdPerMTok: 25 },
  "claude-opus-4-8": { inputUsdPerMTok: 5, outputUsdPerMTok: 25 },
  "claude-sonnet-5-5": { inputUsdPerMTok: 2, outputUsdPerMTok: 10 },
  "claude-sonnet-5": { inputUsdPerMTok: 2, outputUsdPerMTok: 10 },
  // Haiku 5.5's listed price applies to prompts up to 100K tokens; prompts here are bounded far
  // below that (MAX_PROMPT_BYTES).
  "claude-haiku-5-5": { inputUsdPerMTok: 0.1, outputUsdPerMTok: 0.5 },
  // Simulated price for the labelled mock provider, so budget rules are exercised in mock mode.
  [MOCK_MODEL_ID]: { inputUsdPerMTok: 1, outputUsdPerMTok: 5 },
};

/** Upper bound on the whole prompt (system + user) sent in one call. */
export const MAX_PROMPT_BYTES = 60_000;
/** Allowance for message framing and the structured-output format instructions. */
const OVERHEAD_TOKENS = 512;
export const MAX_MODEL_CALLS = 2;

export function priceFor(model: string): ModelPrice | undefined {
  return Object.hasOwn(MODEL_PRICES, model) ? MODEL_PRICES[model] : undefined;
}

const utf8Bytes = (s: string) => Buffer.byteLength(s, "utf8");

/** Round up to 4 decimal places (the precision stored in the database). */
export const ceilUsd = (usd: number) => Math.ceil(usd * 10_000 - 1e-9) / 10_000;

export function costCeilingUsd(input: {
  price: ModelPrice;
  promptBytes: number;
  schemaBytes: number;
  repairInstructionBytes: number;
  maxOutputTokens: number;
}): number {
  const first = input.promptBytes + input.schemaBytes + OVERHEAD_TOKENS;
  const repair = first + 2 * input.maxOutputTokens + input.repairInstructionBytes;
  const inputTokens = first + repair;
  const outputTokens = MAX_MODEL_CALLS * input.maxOutputTokens;
  return ceilUsd(
    (inputTokens * input.price.inputUsdPerMTok + outputTokens * input.price.outputUsdPerMTok) /
      1_000_000,
  );
}

/** Upper bound for one call with a known prompt. */
export function callCeilingUsd(input: {
  price: ModelPrice;
  promptBytes: number;
  schemaBytes: number;
  maxOutputTokens: number;
}): number {
  const inputTokens = input.promptBytes + input.schemaBytes + OVERHEAD_TOKENS;
  return ceilUsd(
    (inputTokens * input.price.inputUsdPerMTok +
      input.maxOutputTokens * input.price.outputUsdPerMTok) /
      1_000_000,
  );
}

export function actualCostUsd(
  price: ModelPrice,
  usage: { inputTokens: number; outputTokens: number },
): number {
  return ceilUsd(
    (usage.inputTokens * price.inputUsdPerMTok + usage.outputTokens * price.outputUsdPerMTok) /
      1_000_000,
  );
}

export { utf8Bytes };
