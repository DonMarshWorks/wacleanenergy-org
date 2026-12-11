// Worst-case cost of a model call, in cents, computed from the actual
// request. A byte-level tokenizer never emits more tokens than there are
// bytes, so UTF-8 bytes + a framing allowance is a true input ceiling;
// output is capped by max_tokens. See docs/plans/comment-tool.md § Spend.

import type Anthropic from "@anthropic-ai/sdk";

export interface Pricing {
  inputPerMTok: number;
  outputPerMTok: number;
}

export const FRAMING_TOKENS = 2000;

export function worstCaseCents(
  params: Anthropic.MessageStreamParams,
  pricing: Pricing,
): number {
  const serialized = JSON.stringify({
    system: params.system,
    messages: params.messages,
    output_config: params.output_config,
  });
  const inputTokensMax =
    new TextEncoder().encode(serialized).length + FRAMING_TOKENS;
  const outputTokensMax = params.max_tokens;
  const dollars =
    (inputTokensMax * pricing.inputPerMTok +
      outputTokensMax * pricing.outputPerMTok) /
    1_000_000;
  return Math.ceil(dollars * 100);
}

/** Actual cost of a finished call in cents (for the sample report). */
export function actualCents(
  usage: { input_tokens: number; output_tokens: number },
  pricing: Pricing,
): number {
  return (
    ((usage.input_tokens * pricing.inputPerMTok +
      usage.output_tokens * pricing.outputPerMTok) /
      1_000_000) *
    100
  );
}
