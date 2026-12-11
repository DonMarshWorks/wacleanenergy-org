// One model call: stream, wait for the final message, validate the
// structured output. Never returns partial text. Errors carry a kind the
// endpoints map to a status code and a plain message.

import Anthropic from "@anthropic-ai/sdk";
import type { Usage } from "./types";

export type GenerationErrorKind =
  | "refusal"
  | "max_tokens"
  | "bad_output"
  | "spend_limit"
  | "busy"
  | "upstream";

export class GenerationError extends Error {
  constructor(
    readonly kind: GenerationErrorKind,
    message: string,
  ) {
    super(message);
    this.name = "GenerationError";
  }
}

/** The part of the SDK client we use; tests pass a fake. */
export interface StreamingClient {
  messages: {
    stream(params: Anthropic.MessageStreamParams): {
      finalMessage(): Promise<Anthropic.Message>;
    };
  };
}

export function createClient(apiKey: string): StreamingClient {
  return new Anthropic({ apiKey, maxRetries: 0, timeout: 150_000 });
}

export interface ModelOutput {
  letterText: string;
  claimIdsUsed: string[];
  usage: Usage;
}

const MAX_LETTER_CHARS = 12_000;

export function classifyError(e: unknown): GenerationError {
  if (e instanceof GenerationError) return e;
  if (
    e instanceof Anthropic.BadRequestError &&
    /usage limits/i.test(e.message)
  ) {
    // The workspace or organization spend limit set in the Anthropic Console.
    return new GenerationError("spend_limit", "Anthropic spend limit reached");
  }
  if (e instanceof Anthropic.RateLimitError) {
    return new GenerationError("busy", "Anthropic rate limit");
  }
  if (
    e instanceof Anthropic.APIError &&
    (e.status === 529 || e.status === 503)
  ) {
    return new GenerationError("busy", `Anthropic overloaded (${e.status})`);
  }
  if (e instanceof Anthropic.APIError && e.status !== undefined) {
    return new GenerationError("upstream", `Anthropic error ${e.status}`);
  }
  return new GenerationError("upstream", "Anthropic request failed");
}

export async function callModel(
  client: StreamingClient,
  params: Anthropic.MessageStreamParams,
  allowedIds: readonly string[],
): Promise<ModelOutput> {
  let msg: Anthropic.Message;
  try {
    msg = await client.messages.stream(params).finalMessage();
  } catch (e) {
    throw classifyError(e);
  }
  if (msg.stop_reason === "refusal")
    throw new GenerationError("refusal", "model declined");
  if (msg.stop_reason === "max_tokens")
    throw new GenerationError("max_tokens", "output cut off");
  if (msg.stop_reason !== "end_turn") {
    throw new GenerationError(
      "bad_output",
      `unexpected stop_reason ${msg.stop_reason}`,
    );
  }
  const text = msg.content.find((b) => b.type === "text");
  if (!text || text.type !== "text")
    throw new GenerationError("bad_output", "no text block");

  let parsed: unknown;
  try {
    parsed = JSON.parse(text.text);
  } catch {
    throw new GenerationError("bad_output", "output is not JSON");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new GenerationError("bad_output", "output is not an object");
  }
  const o = parsed as { letter_text?: unknown; claim_ids_used?: unknown };
  if (typeof o.letter_text !== "string" || !o.letter_text.trim()) {
    throw new GenerationError("bad_output", "letter_text missing");
  }
  if (o.letter_text.length > MAX_LETTER_CHARS) {
    throw new GenerationError("bad_output", "letter_text too long");
  }
  if (
    !Array.isArray(o.claim_ids_used) ||
    o.claim_ids_used.length === 0 ||
    !o.claim_ids_used.every(
      (id) => typeof id === "string" && allowedIds.includes(id),
    )
  ) {
    throw new GenerationError("bad_output", "claim_ids_used invalid");
  }
  return {
    letterText: o.letter_text.replace(/\r\n?/g, "\n").trim(),
    claimIdsUsed: [...new Set(o.claim_ids_used as string[])],
    usage: {
      input_tokens: msg.usage.input_tokens,
      output_tokens: msg.usage.output_tokens,
    },
  };
}
