import { describe, it, expect } from "vitest";
import Anthropic from "@anthropic-ai/sdk";
import {
  callModel,
  classifyError,
  GenerationError,
  type StreamingClient,
} from "./generate";

const params = {} as Anthropic.MessageStreamParams;
const ids = ["a", "b"];

function message(over: Partial<Anthropic.Message>): Anthropic.Message {
  return {
    id: "msg",
    type: "message",
    role: "assistant",
    model: "claude-sonnet-5-5",
    stop_reason: "end_turn",
    stop_details: null,
    content: [],
    usage: { input_tokens: 10, output_tokens: 20 },
    ...over,
  } as Anthropic.Message;
}

const text = (t: string) =>
  ({ type: "text", text: t, citations: null }) as Anthropic.TextBlock;
const client = (m: Anthropic.Message | Error): StreamingClient => ({
  messages: {
    stream: () => ({
      finalMessage: () =>
        m instanceof Error ? Promise.reject(m) : Promise.resolve(m),
    }),
  },
});
const kind = async (m: Anthropic.Message | Error) =>
  callModel(client(m), params, ids).then(
    () => "ok",
    (e: GenerationError) => e.kind,
  );

describe("callModel", () => {
  it("reads the text block after thinking blocks", async () => {
    const out = await callModel(
      client(
        message({
          content: [
            {
              type: "thinking",
              thinking: "",
              signature: "s",
            } as Anthropic.ThinkingBlock,
            text(
              JSON.stringify({
                letter_text: " Hi \r\n there ",
                claim_ids_used: ["a", "a"],
              }),
            ),
          ],
        }),
      ),
      params,
      ids,
    );
    expect(out).toEqual({
      letterText: "Hi \n there",
      claimIdsUsed: ["a"],
      usage: { input_tokens: 10, output_tokens: 20 },
    });
  });

  it("never returns partial text on refusal or max_tokens", async () => {
    expect(
      await kind(message({ stop_reason: "refusal", content: [text("{}")] })),
    ).toBe("refusal");
    expect(
      await kind(
        message({
          stop_reason: "max_tokens",
          content: [text('{"letter_text":"Hi')],
        }),
      ),
    ).toBe("max_tokens");
  });

  it("rejects malformed output and ids outside the enum", async () => {
    expect(await kind(message({ content: [text("not json")] }))).toBe(
      "bad_output",
    );
    expect(
      await kind(
        message({
          content: [text('{"letter_text":"x","claim_ids_used":["z"]}')],
        }),
      ),
    ).toBe("bad_output");
    expect(
      await kind(
        message({ content: [text('{"letter_text":"x","claim_ids_used":[]}')] }),
      ),
    ).toBe("bad_output");
    expect(await kind(message({ content: [] }))).toBe("bad_output");
    for (const v of ["null", "true", "42", '"x"', "[]"]) {
      expect(await kind(message({ content: [text(v)] }))).toBe("bad_output");
    }
  });
});

describe("classifyError", () => {
  const apiError = (status: number, msg: string) =>
    Anthropic.APIError.generate(
      status,
      { type: "error", error: { type: "x", message: msg } },
      msg,
      new Headers(),
    );

  it("maps the Console spend limit to spend_limit", () => {
    expect(
      classifyError(
        apiError(
          400,
          "You have reached your specified workspace API usage limits.",
        ),
      ).kind,
    ).toBe("spend_limit");
  });

  it("maps rate limits and overload to busy, other errors to upstream", () => {
    expect(classifyError(apiError(429, "rate")).kind).toBe("busy");
    expect(classifyError(apiError(529, "overloaded")).kind).toBe("busy");
    expect(classifyError(apiError(400, "bad schema")).kind).toBe("upstream");
    expect(classifyError(new Error("network")).kind).toBe("upstream");
  });
});
