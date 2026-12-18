import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import {
  bankProblems,
  bankWarnings,
  SELECTION_CAP,
  claimSchema,
  selectClaims,
  usableClaims,
} from "./claims";
import { parseClaimsYaml } from "./claims-file";
import { claimHash } from "./claim-hash";
import { settings } from "../../comment-tool/settings";
import type { Claim } from "./types";

const themeIds = settings.themes.map((t) => t.id);

const loadRealClaims = (): Claim[] =>
  parseClaimsYaml(
    readFileSync("src/comment-tool/claims.yaml", "utf8"),
    themeIds,
  );

/** A fixture claim; verified ones get the review_hash the apply script would stamp. */
const claim = (over: Partial<Claim> = {}): Claim => {
  const c: Claim = {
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
  };
  if (c.status === "verified" && !("review_hash" in over))
    c.review_hash = claimHash(c);
  return c;
};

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

  it("the sample fixture passes every rule appended to the real bank", () => {
    const text =
      readFileSync("src/comment-tool/claims.yaml", "utf8") +
      "\n" +
      readFileSync("scripts/samples/fixture-plan-claims.yaml", "utf8");
    const warnings: string[] = [];
    const all = parseClaimsYaml(text, themeIds, {
      onWarning: (w) => warnings.push(w),
    });
    // The fixture adds six paired plan claims on top of a real bank that
    // already carries its full quota of pairs per theme, so the per-theme
    // pairing cap is expected to trip here. Every other warning is a defect.
    const capWarning = /has \d+ plan claims with pairs_with; keep it to/;
    expect(warnings.filter((w) => !capWarning.test(w))).toEqual([]);
    const fixture = all.filter((c) => c.id.startsWith("test-"));
    expect(fixture.length).toBeGreaterThanOrEqual(6);
    for (const c of fixture) {
      expect(c.status, c.id).toBe("draft");
      expect(c.source, c.id).toMatch(/^TEST ONLY/);
      expect(c.pairs_with, c.id).toBeTruthy();
    }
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

  it("ties verified status to the review_hash", () => {
    expect(problems({ review_hash: undefined })).toEqual([
      expect.stringMatching(/verified but has no review_hash/),
    ]);
    expect(problems({ review_hash: "0".repeat(64) })).toEqual([
      expect.stringMatching(/edited after it was verified/),
    ]);
    expect(problems({ status: "draft", review_hash: undefined })).toEqual([]);
    expect(() =>
      claimSchema.parse({ ...claim(), review_hash: "short" }),
    ).toThrow();
  });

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

describe("plan and law claims (pairing rules)", () => {
  const law = (over: Partial<Claim> = {}) =>
    claim({
      id: "law",
      claim: "RCW 19.405.040 sets a standard for 123 MW at $4.56 billion.",
      legal_hook: "RCW 19.405.040",
      ...over,
    });
  const plan = (over: Partial<Claim> = {}) =>
    claim({
      id: "plan",
      isp_ref: "Draft ISP, Ch. 5, p. 112",
      pairs_with: "law",
      ...over,
    });
  const problems = (...cs: Claim[]) => bankProblems(cs, themeIds);

  it("accepts a good pair", () => {
    expect(problems(plan(), law())).toEqual([]);
  });

  it("rule 1: pairs_with names another existing claim", () => {
    expect(problems(plan({ pairs_with: "nope" }))[0]).toMatch(
      /"nope", which isn't a claim/,
    );
    expect(problems(plan({ pairs_with: "plan" }))[0]).toMatch(/itself/);
  });

  it("rule 2: only plan claims may pair", () => {
    expect(
      problems(law({ id: "other", pairs_with: "law" }), law()).join(),
    ).toMatch(/only plan claims/);
  });

  it("rule 3: the pair is a general law claim", () => {
    expect(problems(plan(), law({ legal_hook: undefined }))[0]).toMatch(
      /general law claim/,
    );
    expect(
      problems(
        plan(),
        law({ audience: "technical", isp_ref: undefined }),
      ).join(),
    ).toMatch(/general law claim/);
  });

  it("rule 4: verified plan claims pair only with verified laws", () => {
    expect(problems(plan(), law({ status: "draft" }))[0]).toMatch(
      /must be verified too/,
    );
  });

  it("rule 6: readable references", () => {
    expect(problems(plan({ isp_ref: "Ch. 5, p. 112" }), law())[0]).toMatch(
      /start with "Draft ISP"/,
    );
    expect(
      problems(plan({ isp_ref: "Draft ISP, gas chapter" }), law())[0],
    ).toMatch(/checker can read/);
    expect(problems(plan({ isp_ref: "Draft ISP, Ch. 5" }), law())[0]).toMatch(
      /must include a page/,
    );
    expect(problems(law({ legal_hook: "state clean energy law" }))[0]).toMatch(
      /no statute cite/,
    );
    // A legal_hook on a plan claim is checked too.
    expect(
      problems(plan({ legal_hook: "state clean energy law" }), law()).join(),
    ).toMatch(/no statute cite/);
  });

  it("rule 7: claims never read as a verdict", () => {
    expect(
      problems(
        plan({
          suggested_ask: "Remedy the plan's failure to comply with CETA.",
        }),
        law(),
      )[0],
    ).toMatch(/suggested_ask contains "failure to comply"/);
    expect(
      problems(
        law({
          claim:
            "PSE's plan violates RCW 19.405.040 at 123 MW and $4.56 billion.",
        }),
      )[0],
    ).toMatch(/claim contains "violates"/);
  });

  it("rule 5: the launch gate", () => {
    const covered = themeIds.flatMap((t) => [
      plan({ id: `plan-${t}`, themes: [t] }),
    ]);
    const bank = [...covered, law()];
    expect(bankProblems(bank, themeIds, { launched: true })).toEqual([]);
    const missing = bank.filter((c) => c.id !== "plan-health");
    expect(bankProblems(missing, themeIds, { launched: true })[0]).toMatch(
      /no verified plan claim.*: health\./,
    );
    expect(bankProblems(missing, themeIds)).toEqual([]);
    const draftLaw = [...covered, law({ status: "draft" })];
    expect(bankProblems(draftLaw, themeIds, { launched: true }).join()).toMatch(
      /no verified plan claim/,
    );
  });

  it("warns when a theme has more than 3 paired plan claims", () => {
    const four = [1, 2, 3, 4].map((n) => plan({ id: `p${n}` }));
    expect(bankWarnings([...four, law()], themeIds)[0]).toMatch(/"cost" has 4/);
    expect(bankWarnings([...four.slice(1), law()], themeIds)).toEqual([]);
  });

  it("the cap fits an anchor group for every chosen theme", () => {
    expect(settings.limits.maxThemes * 2).toBeLessThanOrEqual(
      SELECTION_CAP.standard,
    );
  });
});

describe("selectClaims", () => {
  const law = (id: string, themes = ["climate-ceta"]) =>
    claim({ id, themes, legal_hook: "RCW 19.405.040" });
  const plan = (id: string, themes: string[], pairs?: string, over = {}) =>
    claim({
      id,
      themes,
      isp_ref: "Draft ISP, p. 1",
      ...(pairs && { pairs_with: pairs }),
      ...over,
    });
  const general = themeIds.map((t) => claim({ id: `g-${t}`, themes: [t] }));
  const ids = (cs: Claim[]) => cs.map((c) => c.id);

  it("standard mode sends general claims on the chosen themes plus context", () => {
    const sel = selectClaims(general, ["health"], "standard").claims;
    expect(sel.every((c) => c.audience === "general")).toBe(true);
    const onTheme = sel.filter((c) => c.themes.includes("health"));
    expect(onTheme.length).toBeGreaterThan(0);
    expect(sel.length - onTheme.length).toBeLessThanOrEqual(3);
  });

  it("deep mode adds technical plan claims; standard doesn't", () => {
    const tech = plan("tech-gas", ["gas-buildout"], undefined, {
      audience: "technical",
    });
    const noRef = claim({
      id: "tech-no-ref",
      themes: ["gas-buildout"],
      audience: "technical",
    });
    const bank = [...general, tech, noRef];
    expect(ids(selectClaims(bank, ["gas-buildout"], "deep").claims)).toContain(
      "tech-gas",
    );
    expect(
      ids(selectClaims(bank, ["gas-buildout"], "deep").claims),
    ).not.toContain("tech-no-ref");
    expect(
      ids(selectClaims(bank, ["gas-buildout"], "standard").claims),
    ).not.toContain("tech-gas");
  });

  it("takes anchors round-robin, even when one theme has many earlier ids", () => {
    const bank = [
      ...Array.from({ length: 8 }, (_, i) =>
        plan(`a-cost-${i}`, ["cost"], `a-law-${i}`),
      ),
      ...Array.from({ length: 8 }, (_, i) => law(`a-law-${i}`)),
      plan("z-health", ["health"], "z-law"),
      law("z-law"),
    ];
    const s = selectClaims(bank, ["cost", "health"], "standard");
    expect(s.anchorsByTheme.health).toEqual(["z-health"]);
    expect(s.anchorsByTheme.cost!.length).toBeGreaterThan(0);
    expect(s.claims.length).toBeLessThanOrEqual(12);
  });

  it("never selects a paired plan claim whose law isn't available", () => {
    const bank = [plan("orphan", ["cost"], "missing-law"), ...general];
    const s = selectClaims(bank, ["cost"], "deep");
    expect(ids(s.claims)).not.toContain("orphan");
    expect(s.anchorsByTheme).toEqual({ cost: [] });
  });

  it("counts a shared law once and records a multi-theme anchor under both", () => {
    const bank = [
      plan("p1", ["cost", "health"], "shared"),
      plan("p2", ["cost"], "shared"),
      law("shared"),
    ];
    const s = selectClaims(bank, ["cost", "health"], "standard");
    expect(ids(s.claims).filter((id) => id === "shared")).toHaveLength(1);
    expect(s.anchorsByTheme).toEqual({ cost: ["p1", "p2"], health: ["p1"] });
  });

  it("never splits a group, never exceeds the cap, never duplicates", () => {
    const bank = [
      ...Array.from({ length: 10 }, (_, i) =>
        plan(`p-${String(i).padStart(2, "0")}`, ["cost"], `l-${i}`),
      ),
      ...Array.from({ length: 10 }, (_, i) => law(`l-${i}`)),
      ...general,
    ];
    for (const mode of ["standard", "deep"] as const) {
      const s = selectClaims(bank, ["cost", "health"], mode).claims;
      expect(s.length).toBeLessThanOrEqual(SELECTION_CAP[mode]);
      expect(new Set(ids(s)).size).toBe(s.length);
      for (const c of s.filter((x) => x.pairs_with)) {
        expect(ids(s), c.id).toContain(c.pairs_with);
      }
    }
  });

  it("a theme with no anchor proceeds without one", () => {
    const s = selectClaims(general, ["equity"], "standard");
    expect(s.anchorsByTheme).toEqual({ equity: [] });
    expect(s.claims.length).toBeGreaterThan(0);
  });
});

describe("content.config.ts", () => {
  it("references nothing under scripts/ (sample fixtures stay out of the site)", () => {
    expect(readFileSync("src/content.config.ts", "utf8")).not.toMatch(
      /scripts\//,
    );
  });
});
