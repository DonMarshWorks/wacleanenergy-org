// Builds the exact Anthropic request for drafts, revisions and the
// automatic shorten pass. Everything the model sees is assembled here.

import type Anthropic from "@anthropic-ai/sdk";
import type { Claim, Mode } from "./types";
import type { ModelInterview } from "./model-input";

export const MODEL_SETTINGS = {
  model: "claude-sonnet-5-5",
  effort: "low",
  maxTokens: { standard: 4000, deep: 8000 } as Record<Mode, number>,
} as const;

export interface PromptVars {
  docket: string;
  salutation: string;
  maxWords: number;
  mode: Mode;
}

const MODE_RULE: Record<Mode, string> = {
  standard:
    "This is a standard comment for a general reader. Use plain language and keep it within the word limit.",
  deep: "This is a deep (technical) comment: the person wants a detailed letter and you may use technical claims. Each time the letter uses a claim that has an isp_ref, cite it in parentheses right after that fact, exactly as written, for example (Draft ISP, Ch. 5, p. 112). Never cite a page, chapter, or table that is not given in an isp_ref.",
};

const CLAIM_RANGE: Record<Mode, string> = {
  standard: "one or two claims",
  deep: "one to three claims",
};

export function renderSystemPrompt(
  template: string,
  vars: PromptVars,
  revisePrompt?: string,
): string {
  const filled = template
    .replaceAll("{{docket}}", vars.docket)
    .replaceAll("{{salutation}}", vars.salutation)
    .replaceAll("{{maxWords}}", String(vars.maxWords))
    .replaceAll("{{claimRange}}", CLAIM_RANGE[vars.mode])
    .replaceAll("{{modeRule}}", MODE_RULE[vars.mode]);
  if (/\{\{\w+\}\}/.test(filled)) {
    throw new Error(
      `system prompt has an unknown placeholder: ${filled.match(/\{\{\w+\}\}/)![0]}`,
    );
  }
  return revisePrompt ? `${filled.trim()}\n\n${revisePrompt.trim()}\n` : filled;
}

export function claimForModel(c: Claim, mode: Mode): Record<string, string> {
  return {
    id: c.id,
    claim: c.claim,
    suggested_ask: c.suggested_ask,
    confidence: c.confidence,
    ...(c.legal_hook && { legal_hook: c.legal_hook }),
    ...(mode === "deep" && c.isp_ref && { isp_ref: c.isp_ref }),
  };
}

const block = (tag: string, value: unknown) =>
  `<${tag}>\n${typeof value === "string" ? value : JSON.stringify(value, null, 1)}\n</${tag}>`;

export function draftUserMessage(
  claims: Claim[],
  mode: Mode,
  interview: ModelInterview,
): string {
  return [
    block(
      "claims",
      claims.map((c) => claimForModel(c, mode)),
    ),
    block("interview", interview),
  ].join("\n\n");
}

export function revisionUserMessage(
  claims: Claim[],
  mode: Mode,
  interview: ModelInterview,
  letterBody: string,
  theirSentences: string[],
  instruction: string,
): string {
  return [
    block(
      "claims",
      claims.map((c) => claimForModel(c, mode)),
    ),
    block("interview", interview),
    block("letter", letterBody),
    block("their_sentences", theirSentences),
    block("instruction", instruction),
  ].join("\n\n");
}

export function shortenInstruction(maxWords: number): string {
  return `Shorten this letter to at most ${maxWords} words. Keep the opening, the person's own details, the facts used, and the request. Change nothing else.`;
}

export function outputSchema(claimIds: string[]): Record<string, unknown> {
  // Structured output rejects maxItems (found in the Stage-4 spike). The
  // prompt asks for 1-2 claims (1-3 deep); if the model uses more we keep
  // the draft rather than fail it — every used claim is still fact-checked,
  // listed under Sources and shown in "Facts used in your letter".
  return {
    type: "object",
    additionalProperties: false,
    required: ["letter_text", "claim_ids_used"],
    properties: {
      letter_text: { type: "string" },
      claim_ids_used: {
        type: "array",
        items: { type: "string", enum: claimIds },
        minItems: 1,
      },
    },
  };
}

export function buildRequest(
  system: string,
  user: string,
  claimIds: string[],
  mode: Mode,
): Anthropic.MessageStreamParams {
  return {
    model: MODEL_SETTINGS.model,
    max_tokens: MODEL_SETTINGS.maxTokens[mode],
    output_config: {
      effort: MODEL_SETTINGS.effort,
      format: { type: "json_schema", schema: outputSchema(claimIds) },
    },
    system,
    messages: [{ role: "user", content: user }],
  };
}
