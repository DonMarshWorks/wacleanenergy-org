import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import {
  buildRequest,
  claimForModel,
  outputSchema,
  renderSystemPrompt,
  repairInstruction,
} from "./prompt";
import { settings } from "../../comment-tool/settings";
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
    isp_ref: "Draft ISP, Ch. 5, p. 1",
    pairs_with: "law",
  };
  const labels = new Map([["cost", "Cost and affordability"]]);
  it("sends isp_ref, pairs_with and theme labels; never status or source", () => {
    const m = claimForModel(c, labels);
    expect(m).toMatchObject({
      isp_ref: "Draft ISP, Ch. 5, p. 1",
      pairs_with: "law",
      themes: ["Cost and affordability"],
    });
    expect(m).not.toHaveProperty("status");
    expect(m).not.toHaveProperty("source");
  });
  it("sends no themes for a claim without an isp_ref", () => {
    const law = { ...c, isp_ref: undefined, pairs_with: undefined };
    expect(claimForModel({ ...law, legal_hook: "RCW 1" }, labels)).toEqual({
      id: "a",
      claim: "c",
      suggested_ask: "ask",
      confidence: "high",
      legal_hook: "RCW 1",
    });
  });
});

describe("mode rules", () => {
  const render = (mode: "standard" | "deep") =>
    renderSystemPrompt(systemTemplate, { ...vars, mode });
  it("standard uses exactly one pair, in plain language", () => {
    const p = render("standard");
    expect(p).toContain("use exactly one such claim");
    expect(p).toContain("explain any technical term");
    expect(p).toContain("two or three claims");
  });
  it("deep uses one pair per topic", () => {
    const p = render("deep");
    expect(p).toContain("For each of the person's topics");
    expect(p).toContain("two to six claims");
  });
  it("both modes carry the citation and neutral-pair rules", () => {
    for (const mode of ["standard", "deep"] as const) {
      const p = render(mode);
      expect(p).toContain("cite it in parentheses right after that fact");
      expect(p).toContain("Do not state or imply whether the plan or PSE");
      expect(p).toContain("do not repeat that");
      expect(p).toContain('not with a transition word such as "Separately"');
    }
  });
});

describe("repairInstruction", () => {
  const none = {
    citations: [],
    pairing: { missing: false, topics: [] },
    legal: [],
  };
  it("lists only the problems found", () => {
    expect(repairInstruction({ ...none, maxWords: 400 })).toMatch(
      /^Shorten the letter to at most 400 words\. Keep/,
    );
    const all = repairInstruction({
      maxWords: 400,
      citations: ["p. 40"],
      pairing: { missing: true, topics: ["Cost and affordability"] },
      legal: ["violates"],
    });
    expect(all).toContain('"p. 40"');
    expect(all).toContain("for each of these topics: Cost and affordability");
    expect(all).toContain('such as "violates"');
    expect(all).toContain("at most 400 words");
    expect(repairInstruction({ ...none, legal: ["x"] })).not.toContain(
      "Shorten",
    );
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
    // Every field the model sees, at its maximum: id, pairs_with, and a
    // plan claim listing every theme label.
    const claim = "x".repeat(
      CLAIM_LIMITS.id * 2 +
        CLAIM_LIMITS.claim +
        CLAIM_LIMITS.suggested_ask +
        CLAIM_LIMITS.legal_hook +
        CLAIM_LIMITS.isp_ref +
        settings.themes.map((t) => t.label).join('", "').length,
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
