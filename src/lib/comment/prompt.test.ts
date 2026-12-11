import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import {
  buildRequest,
  claimForModel,
  outputSchema,
  renderSystemPrompt,
} from "./prompt";
import { worstCaseCents } from "./budget";
import { CLAIM_LIMITS } from "./claims";
import { INTERVIEW_LIMITS } from "./interview";
import type { Claim } from "./types";

const systemTemplate = readFileSync(
  "src/comment-tool/system-prompt.md",
  "utf8",
);
const reviseTemplate = readFileSync(
  "src/comment-tool/revise-prompt.md",
  "utf8",
);
const vars = {
  docket: "U-240841",
  salutation: "To PSE:",
  maxWords: 400,
  mode: "standard" as const,
};
const pricing = { inputPerMTok: 2, outputPerMTok: 10 };

describe("renderSystemPrompt", () => {
  it("fills every placeholder", () => {
    const p = renderSystemPrompt(systemTemplate, vars, reviseTemplate);
    expect(p).not.toMatch(/\{\{/);
    expect(p).toContain("U-240841");
    expect(p).toContain("at most 400 words");
    expect(p).toContain("This is a revision");
  });

  it("refuses an unknown placeholder", () => {
    expect(() => renderSystemPrompt("Hi {{nope}}", vars)).toThrow(/nope/);
  });

  it("keeps prompts small enough for the worst-case budget", () => {
    expect(systemTemplate.length + reviseTemplate.length).toBeLessThan(8000);
  });
});

describe("claimForModel", () => {
  const c: Claim = {
    id: "a",
    themes: ["cost"],
    audience: "technical",
    claim: "c",
    source: "s",
    numbers: [],
    suggested_ask: "ask",
    confidence: "high",
    status: "draft",
    last_reviewed: "2026-12-11",
    isp_ref: "Ch. 5, p. 1",
  };
  it("sends isp_ref only in deep mode and never status or source", () => {
    expect(claimForModel(c, "standard")).not.toHaveProperty("isp_ref");
    expect(claimForModel(c, "deep")).toHaveProperty("isp_ref", "Ch. 5, p. 1");
    expect(claimForModel(c, "deep")).not.toHaveProperty("status");
  });
});

describe("request shape", () => {
  it("uses the production model configuration", () => {
    const r = buildRequest("sys", "user", ["a", "b"], "deep");
    expect(r).toMatchObject({
      model: "claude-sonnet-5-5",
      max_tokens: 8000,
      output_config: { effort: "low", format: { type: "json_schema" } },
    });
    expect(r).not.toHaveProperty("temperature");
    expect(r).not.toHaveProperty("thinking");
  });

  it("constrains claim ids to the ids sent, without maxItems", () => {
    const s = outputSchema(["a", "b"]) as {
      properties: {
        claim_ids_used: { items: { enum: string[] }; maxItems?: number };
      };
    };
    expect(s.properties.claim_ids_used.items.enum).toEqual(["a", "b"]);
    expect(s.properties.claim_ids_used.maxItems).toBeUndefined();
  });
});

describe("worst-case cents", () => {
  it("prices a maximal deep request within a known ceiling", () => {
    const claim = "x".repeat(
      CLAIM_LIMITS.claim +
        CLAIM_LIMITS.suggested_ask +
        CLAIM_LIMITS.legal_hook +
        CLAIM_LIMITS.isp_ref,
    );
    const claims = Array.from({ length: 20 }, () => claim).join("");
    const interview = "y".repeat(
      INTERVIEW_LIMITS.city +
        INTERVIEW_LIMITS.work +
        INTERVIEW_LIMITS.experienceDetails +
        INTERVIEW_LIMITS.concerns,
    );
    // Revision: current body + the person's sentences (each ≤ 16,000 chars,
    // revise.ts MAX_TEXT) + a 200-char instruction.
    const user = claims + interview + "z".repeat(2 * 16_000 + 200);
    const r = buildRequest(
      systemTemplate + reviseTemplate,
      user,
      ["a"],
      "deep",
    );
    const cents = worstCaseCents(r, pricing);
    // ~67k bytes + 2k framing at $2/MTok + 8k output at $10/MTok ≈ 22¢
    expect(cents).toBeGreaterThan(10);
    expect(cents).toBeLessThanOrEqual(25);
  });

  it("counts multibyte characters as bytes", () => {
    const ascii = worstCaseCents(
      buildRequest("s", "a".repeat(100_000), ["a"], "standard"),
      pricing,
    );
    const emoji = worstCaseCents(
      buildRequest("s", "😀".repeat(100_000), ["a"], "standard"),
      pricing,
    );
    expect(emoji).toBeGreaterThan(ascii);
  });
});
