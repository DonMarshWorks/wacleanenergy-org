import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import {
  bankProblems,
  claimSchema,
  selectClaims,
  usableClaims,
} from "./claims";
import { parseClaimsYaml } from "./claims-file";
import { settings } from "../../comment-tool/settings";
import type { Claim } from "./types";

const themeIds = settings.themes.map((t) => t.id);

const loadRealClaims = (): Claim[] =>
  parseClaimsYaml(
    readFileSync("src/comment-tool/claims.yaml", "utf8"),
    themeIds,
  );

const claim = (over: Partial<Claim> = {}): Claim => ({
  id: "a-claim",
  themes: ["cost"],
  audience: "general",
  claim: "PSE adds 123 MW at $4.56 billion.",
  source: "Draft ISP",
  source_url: "https://example.org/x",
  numbers: ["123 MW", "$4.56 billion"],
  suggested_ask: "Remove it.",
  confidence: "high",
  status: "verified",
  last_reviewed: "2026-12-11",
  ...over,
});

describe("the real claims.yaml", () => {
  it("parses and passes every consistency rule", () => {
    expect(() => loadRealClaims()).not.toThrow();
  });

  it("parser reports duplicate ids and bad entries in plain words", () => {
    const yaml = `
- id: dup
  themes: [cost]
  audience: general
  claim: "PSE adds 123 MW."
  source: "x"
  numbers: ["123 MW"]
  suggested_ask: "y"
  confidence: high
  status: draft
  last_reviewed: 2026-12-11
- id: dup
  themes: [cost]
  audience: general
  claim: "PSE adds 123 MW."
  source: "x"
  numbers: ["123 MW"]
  suggested_ask: "y"
  confidence: high
  status: draft
  last_reviewed: 2026-12-11
- id: Bad Id
`;
    expect(() => parseClaimsYaml(yaml, themeIds)).toThrow(
      /Bad Id[\s\S]*more than once/,
    );
  });

  it("has at least one general claim for every theme", () => {
    const claims = loadRealClaims();
    for (const t of themeIds) {
      expect(
        claims.some((c) => c.audience === "general" && c.themes.includes(t)),
        t,
      ).toBe(true);
    }
  });
});

describe("claimSchema", () => {
  it("rejects unknown fields and over-long text", () => {
    expect(() => claimSchema.parse({ ...claim(), extra: 1 })).toThrow();
    expect(() =>
      claimSchema.parse({ ...claim(), claim: "x".repeat(701) }),
    ).toThrow();
    expect(() => claimSchema.parse({ ...claim(), id: "Not Kebab" })).toThrow();
  });

  it("accepts a YAML date for last_reviewed", () => {
    const c = claimSchema.parse({
      ...claim(),
      last_reviewed: new Date("2026-12-11"),
    });
    expect(c.last_reviewed).toBe("2026-12-11");
  });
});

describe("bankProblems", () => {
  const problems = (c: Partial<Claim>) => bankProblems([claim(c)], themeIds);

  it("accepts a good claim", () => {
    expect(problems({})).toEqual([]);
  });

  it("requires every figure in the claim to be listed, and vice versa", () => {
    expect(problems({ numbers: ["123 MW"] })[0]).toMatch(
      /\$4\.56 billion.*numbers/,
    );
    expect(
      problems({ numbers: ["123 MW", "$4.56 billion", "2099"] })[0],
    ).toMatch(/"2099"/);
  });

  it("refuses unknown themes, duplicate ids, live placeholders", () => {
    expect(problems({ themes: ["nope"] })[0]).toMatch(/theme "nope"/);
    expect(bankProblems([claim(), claim()], themeIds)[0]).toMatch(
      /more than once/,
    );
    expect(
      problems({ claim: "PLACEHOLDER: PSE adds 123 MW at $4.56 billion." })[0],
    ).toMatch(/must be draft/);
  });

  it("requires hedges, source urls and isp_ref where needed", () => {
    expect(problems({ confidence: "medium" })[0]).toMatch(/hedge/);
    expect(
      problems({
        confidence: "medium",
        claim: "PSE may add 123 MW at $4.56 billion.",
      }),
    ).toEqual([]);
    expect(problems({ source_url: undefined })[0]).toMatch(/source_url/);
    expect(problems({ audience: "technical" })[0]).toMatch(/isp_ref/);
  });
});

describe("usableClaims", () => {
  const verified = claim({ id: "v" });
  const draft = claim({ id: "d", status: "draft" });
  const sneaky = claim({ id: "s", suggested_ask: "PLACEHOLDER ask" });

  it("production uses verified, non-placeholder claims only", () => {
    expect(
      usableClaims([verified, draft, sneaky], "preview", true).map((c) => c.id),
    ).toEqual(["v"]);
  });

  it("preview mode adds drafts outside production", () => {
    expect(usableClaims([verified, draft], "preview", false)).toHaveLength(2);
    expect(usableClaims([verified, draft], "verified", false)).toHaveLength(1);
  });
});

describe("selectClaims", () => {
  // A fixed fixture, so the tests don't depend on what's in claims.yaml.
  const claims: Claim[] = [
    ...themeIds.map((t) => claim({ id: `g-${t}`, themes: [t] })),
    ...themeIds.map((t) => claim({ id: `h-${t}`, themes: [t, "cost"] })),
    claim({
      id: "tech-gas",
      themes: ["gas-buildout"],
      audience: "technical",
      isp_ref: "Draft ISP, Ch. 5, p. 112",
    }),
    claim({
      id: "tech-no-ref",
      themes: ["gas-buildout"],
      audience: "technical",
    }),
  ];

  it("standard mode sends general claims on the chosen themes plus context", () => {
    const sel = selectClaims(claims, ["health"], "standard");
    expect(sel.every((c) => c.audience === "general")).toBe(true);
    const onTheme = sel.filter((c) => c.themes.includes("health"));
    expect(onTheme.length).toBeGreaterThan(0);
    expect(sel.length - onTheme.length).toBeLessThanOrEqual(3);
  });

  it("deep mode adds technical claims with an isp_ref", () => {
    const sel = selectClaims(claims, ["gas-buildout"], "deep");
    expect(sel.some((c) => c.audience === "technical")).toBe(true);
    expect(
      sel.filter((c) => c.audience === "technical").every((c) => c.isp_ref),
    ).toBe(true);
  });

  it("caps the selection", () => {
    expect(
      selectClaims(claims, themeIds, "standard").length,
    ).toBeLessThanOrEqual(12);
    expect(selectClaims(claims, themeIds, "deep").length).toBeLessThanOrEqual(
      20,
    );
  });
});
