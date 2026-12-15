// Builds the exact Anthropic request for drafts, revisions and the
// automatic repair pass. Everything the model sees is assembled here.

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
    "This is a standard comment for a general reader. Use plain language, explain any technical term in a few words, and keep it within the word limit. If any claim lists pairs_with, use exactly one such claim: the one that best fits what this person said. Use it together with the claim it lists.",
  deep: "This is a deep (technical) comment: the person wants a detailed letter and you may use technical claims. For each of the person's topics that has a claim listing pairs_with (see the claim's themes), use one such claim on that topic, together with the claim it lists.",
};

const CLAIM_RANGE: Record<Mode, string> = {
  standard: "two or three claims",
  deep: "two to six claims",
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

/**
 * One claim as the model sees it. Never `status` or `source`. Plan
 * claims carry their themes (as the same labels the interview's topics
 * use) so the model can match a pair to a topic.
 */
export function claimForModel(
  c: Claim,
  themeLabels: ReadonlyMap<string, string>,
): Record<string, string | string[]> {
  return {
    id: c.id,
    claim: c.claim,
    suggested_ask: c.suggested_ask,
    confidence: c.confidence,
    ...(c.legal_hook && { legal_hook: c.legal_hook }),
    ...(c.isp_ref && { isp_ref: c.isp_ref }),
    ...(c.pairs_with && { pairs_with: c.pairs_with }),
    ...(c.isp_ref && {
      themes: c.themes.map((t) => themeLabels.get(t) ?? t),
    }),
  };
}

const block = (tag: string, value: unknown) =>
  `<${tag}>\n${typeof value === "string" ? value : JSON.stringify(value, null, 1)}\n</${tag}>`;

export function draftUserMessage(
  claims: Claim[],
  themeLabels: ReadonlyMap<string, string>,
  interview: ModelInterview,
): string {
  return [
    block(
      "claims",
      claims.map((c) => claimForModel(c, themeLabels)),
    ),
    block("interview", interview),
  ].join("\n\n");
}

export function revisionUserMessage(
  claims: Claim[],
  themeLabels: ReadonlyMap<string, string>,
  interview: ModelInterview,
  letterBody: string,
  theirSentences: string[],
  instruction: string,
): string {
  return [
    block(
      "claims",
      claims.map((c) => claimForModel(c, themeLabels)),
    ),
    block("interview", interview),
    block("letter", letterBody),
    block("their_sentences", theirSentences),
    block("instruction", instruction),
  ].join("\n\n");
}

/** What the repair pass must fix; only the problems actually found. */
export interface RepairProblems {
  /** Set when the body is over length. */
  maxWords?: number;
  /** Plan references that match no claim's isp_ref. */
  citations: string[];
  /** A plan item, or its law, is missing. Topic labels in deep mode. */
  pairing: { missing: boolean; topics: string[] };
  /** Wording that reads as a compliance verdict. */
  legal: string[];
}

export function repairInstruction(p: RepairProblems): string {
  const quote = (xs: string[]) => xs.map((x) => `"${x}"`).join(", ");
  const steps: string[] = [];
  if (p.citations.length) {
    steps.push(
      `Remove these references to the plan, which are not the isp_ref of any claim: ${quote(p.citations)}. Cite the plan only with a claim's isp_ref, exactly as written.`,
    );
  }
  if (p.pairing.missing) {
    const where = p.pairing.topics.length
      ? ` for each of these topics: ${p.pairing.topics.join("; ")}`
      : "";
    steps.push(
      `Use a claim that lists pairs_with${where}, with its isp_ref in parentheses, together with the claim it lists, naming that claim's legal_hook. Present them as two facts, one after the other.`,
    );
  }
  if (p.legal.length) {
    steps.push(
      `Remove wording that states or implies whether the plan or PSE complies with the law, such as ${quote(p.legal)}. Say what the plan says and what the law says as two facts, one after the other.`,
    );
  }
  if (p.maxWords !== undefined) {
    steps.push(`Shorten the letter to at most ${p.maxWords} words.`);
  }
  return `${steps.join(" ")} Keep the opening, the person's own details, the other facts used, and the request. Change nothing else.`;
}

export function outputSchema(claimIds: string[]): Record<string, unknown> {
  // Structured output rejects maxItems (found in the Stage-4 spike). The
  // prompt asks for 2-3 claims (2-6 deep); if the model uses more we keep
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
