import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import {
  checkPlanUse,
  ispSequence,
  lawPresent,
  parseLocators,
  sequenceMatches,
  verdictPhrases,
  type PlanCheckInput,
} from "./plan-check";
import { parseClaimsYaml } from "./claims-file";
import { splitSentences } from "./revision-diff";
import { settings } from "../../comment-tool/settings";
import type { Claim } from "./types";

const base = {
  audience: "general" as const,
  source: "s",
  numbers: [],
  suggested_ask: "Please show the analysis.",
  confidence: "high" as const,
  status: "draft" as const,
  last_reviewed: "2026-12-14",
};
const law = (id: string, hook: string): Claim => ({
  ...base,
  id,
  themes: ["climate-ceta"],
  claim: `${hook} sets a standard for utilities.`,
  legal_hook: hook,
});
const plan = (
  id: string,
  isp: string,
  pairs?: string,
  themes = ["gas-buildout"],
): Claim => ({
  ...base,
  id,
  themes,
  claim: "The draft plan adds gas peakers.",
  isp_ref: isp,
  ...(pairs && { pairs_with: pairs }),
});

const LAW_A = law("law-a", "RCW 19.405.040");
const LAW_B = law("law-b", "RCW 19.405.050");
const PLAN_A = plan("plan-a", "Draft ISP, Ch. 5, Sec. 2, p. 112", "law-a");
const PLAN_B = plan("plan-b", "Draft ISP, p. 112", "law-b", ["cost"]);
const PLAN_C = plan("plan-c", "Draft ISP, App. H, p. 7", "law-a", ["cost"]);

const run = (body: string, over: Partial<PlanCheckInput> = {}) =>
  checkPlanUse({
    body,
    selected: [PLAN_A, LAW_A],
    mode: "standard",
    kind: "draft",
    ...over,
  });
const kinds = (body: string, over: Partial<PlanCheckInput> = {}) =>
  run(body, over).map((f) => `${f.kind}${f.blocking ? "!" : ""}`);

const GOOD =
  "PSE's draft plan adds gas peakers (Draft ISP, Ch. 5, Sec. 2, p. 112). RCW 19.405.040 requires utilities to be greenhouse gas neutral.";

describe("parseLocators: the shared example table", () => {
  const locs = (t: string) => parseLocators(t).map((r) => r.locs);
  it.each([
    ["Ch. 5, p. 112", [["chapter 5", "page 112"]]],
    ["Chapter 5, page 112", [["chapter 5", "page 112"]]],
    ["App. H", [["appendix H"]]],
    ["Appendix H", [["appendix H"]]],
    ["Table 3", [["table 3"]]],
    ["pp. 40-41", [["page 40-41"]]],
    ["pp. 40–41", [["page 40-41"]]],
    ["pages 40 to 41", [["page 40-41"]]],
    ["pg. 40", [["page 40"]]],
    ["Vol. II", [["volume II"]]],
    ["Sec. 5.2", [["section 5.2"]]],
    ["Ch. 5; p. 112", [["chapter 5"], ["page 112"]]],
  ])("accepts %s", (text, expected) => {
    expect(locs(text)).toEqual(expected);
  });

  it("keeps dotted parts apart: 5.2 is not 52", () => {
    expect(locs("Sec. 5.2")).not.toEqual(locs("Sec. 52"));
  });

  it.each([
    "we need to figure out the cost",
    "table the proposal",
    "this section explains",
    "part of the problem",
    "an appendix of tables",
    "page after page",
  ])("rejects %s", (text) => {
    expect(locs(text)).toEqual([]);
  });

  it("skips locators inside statute cites", () => {
    expect(locs("RCW 19.405.040(1)(a)")).toEqual([]);
  });

  it("isp_ref sequences, including an unparseable one", () => {
    expect(ispSequence("Draft ISP, Ch. 5, Sec. 2, p. 112")).toEqual([
      "chapter 5",
      "section 2",
      "page 112",
    ]);
    expect(ispSequence("Draft ISP, the gas chapter")).toEqual([]);
  });

  it("plan context: parentheses or a plan word within 80 characters", () => {
    expect(parseLocators("(p. 40)")[0]!.planContext).toBe(true);
    expect(parseLocators("the plan at page 40")[0]!.planContext).toBe(true);
    const far = `My cookbook, page 40, ${"x".repeat(100)}`;
    expect(parseLocators(far)[0]!.planContext).toBe(false);
  });
});

describe("sequenceMatches", () => {
  const seq = ispSequence("Draft ISP, Ch. 5, Sec. 2, p. 112");
  it("matches an in-order subsequence that keeps the page", () => {
    expect(sequenceMatches(["page 112"], seq)).toBe(true);
    expect(sequenceMatches(["chapter 5", "page 112"], seq)).toBe(true);
  });
  it("refuses a different page, a dropped page, or the wrong order", () => {
    expect(sequenceMatches(["page 11"], seq)).toBe(false);
    expect(sequenceMatches(["chapter 5"], seq)).toBe(false);
    expect(sequenceMatches(["page 112", "chapter 5"], seq)).toBe(false);
  });
});

describe("lawPresent", () => {
  it("accepts the hook or a more specific form of it", () => {
    expect(lawPresent("RCW 19.405.040 requires", LAW_A)).toBe(true);
    expect(lawPresent("RCW 19.405.040(1) requires", LAW_A)).toBe(true);
    expect(lawPresent("RCW 19.405.04 requires", LAW_A)).toBe(false);
    expect(lawPresent("state law requires", LAW_A)).toBe(false);
  });
});

describe("checkPlanUse: citations", () => {
  it("a good letter has no flags", () => {
    expect(run(GOOD)).toEqual([]);
  });

  it("accepts a shorter citation that keeps the page", () => {
    expect(
      kinds(
        "The draft plan adds gas peakers (p. 112). RCW 19.405.040 says so.",
      ),
    ).toEqual([]);
  });

  it("flags a different page, and a chapter alone", () => {
    expect(kinds(GOOD.replace("p. 112", "p. 11"))).toContain("citation!");
    expect(kinds(GOOD.replace(", Sec. 2, p. 112", ""))).toContain("citation!");
  });

  it("flags invented plan references", () => {
    expect(kinds(`${GOOD} PSE's plan, Table 3, shows more.`)).toContain(
      "citation!",
    );
    expect(kinds(`${GOOD} See the plan at page 40.`)).toContain("citation!");
  });

  it("flags a parenthesized locator with no plan word", () => {
    expect(kinds(`${GOOD} My street floods (p. 9).`)).toContain("citation!");
  });

  it("leaves a far-away non-plan locator alone", () => {
    const body = `${GOOD}\n\nI cook from ${"a very long list of family recipes ".repeat(3)}on page 40 of my book.`;
    expect(kinds(body)).toEqual([]);
  });

  it("judges every match, not just the first", () => {
    const body = `${GOOD} Also (Draft ISP, p. 112) and (Draft ISP, p. 99).`;
    const f = run(body).filter((x) => x.kind === "citation");
    expect(f.map((x) => x.figure)).toEqual(["p. 99"]);
  });
});

describe("checkPlanUse: pairing", () => {
  it("flags an anchor cited without its law", () => {
    expect(
      kinds("The draft plan adds gas peakers (Draft ISP, p. 112)."),
    ).toContain("pairing!");
  });

  it("two claims on one page: either law satisfies it", () => {
    const selected = [PLAN_A, LAW_A, PLAN_B, LAW_B];
    for (const mode of ["standard", "deep"] as const) {
      const body =
        "The draft plan adds gas peakers (Draft ISP, p. 112). RCW 19.405.050 sets a later standard.";
      expect(kinds(body, { selected, mode })).toEqual([]);
    }
  });

  it("standard: flags a letter that cites no anchor", () => {
    expect(
      kinds("RCW 19.405.040 requires utilities to be neutral.", {
        anchorsByTheme: { "gas-buildout": ["plan-a"] },
      }),
    ).toEqual(["pairing!"]);
    expect(
      kinds(GOOD, { anchorsByTheme: { "gas-buildout": ["plan-a"] } }),
    ).toEqual([]);
  });

  it("deep: flags each theme whose anchor is unused", () => {
    const selected = [PLAN_A, LAW_A, PLAN_C];
    const f = run(GOOD, {
      selected,
      mode: "deep",
      anchorsByTheme: { "gas-buildout": ["plan-a"], cost: ["plan-c"] },
    });
    expect(f.map((x) => x.figure)).toEqual(["no plan item cited for cost"]);
    expect(f[0]!.blocking).toBe(true);
  });

  it("reported ids don't count: only the text does", () => {
    // The checker never sees claim_ids_used; an uncited anchor is flagged.
    expect(
      kinds("I worry about gas.", {
        anchorsByTheme: { "gas-buildout": ["plan-a"] },
      }),
    ).toEqual(["pairing!"]);
  });

  it("revisions: pairing is a warning, never blocking", () => {
    expect(
      kinds("The draft plan adds gas peakers (Draft ISP, p. 112).", {
        kind: "revision",
      }),
    ).toEqual(["pairing"]);
  });
});

describe("checkPlanUse: legal wording", () => {
  it.each([
    "The plan violates RCW 19.405.040.",
    "PSE does not comply with CETA.",
    "PSE doesn’t comply with CETA.",
    "The ISP isn't following CETA.",
    "PSE can't legally build this.",
    "The plan is inconsistent with CETA.",
    "PSE released its plan. It violates the law.",
    "PSE released its plan. Therefore, it violates the law.",
    "The plan complies with RCW 19.405.040.",
    "PSE's plan is lawful.",
    "Puget Sound Energy is out of compliance.",
  ])("blocks a verdict: %s", (sentence) => {
    expect(kinds(`${GOOD} ${sentence}`)).toContain("legal!");
  });

  it.each([
    "The law says a utility may not violate the standard.",
    "RCW 19.405.030 prohibits coal-fired resources.",
    "I am not alleging a violation.",
  ])("does not block: %s", (sentence) => {
    expect(kinds(`${GOOD} ${sentence}`)).not.toContain("legal!");
  });

  it("revisions: the person's own sentence is shown but never blocks", () => {
    const own = "I believe this plan breaks the law.";
    const body = `${GOOD} I believe this plan breaks the law!`;
    expect(kinds(body, { kind: "revision" })).toContain("legal!");
    expect(
      kinds(body, { kind: "revision", ownSentences: [own.toUpperCase()] }),
    ).toEqual(["legal"]);
  });

  it("verdictPhrases finds verdicts for build rule 7", () => {
    expect(verdictPhrases("PSE's plan violates CETA.")).toEqual(["violates"]);
    expect(verdictPhrases("RCW 19.405.040 requires neutrality.")).toEqual([]);
  });

  it("the real claims.yaml trips no verdict", () => {
    const claims = parseClaimsYaml(
      readFileSync("src/comment-tool/claims.yaml", "utf8"),
      settings.themes.map((t) => t.id),
    );
    for (const c of claims) {
      expect(verdictPhrases(c.claim), c.id).toEqual([]);
      expect(verdictPhrases(c.suggested_ask), c.id).toEqual([]);
    }
  });
});

describe("Stage 5 round 1 regressions", () => {
  it("a citation inside a sentence doesn't split it (verdict still blocks)", () => {
    expect(
      kinds(`${GOOD} PSE's plan (Draft ISP, Ch. 5, p. 112) violates CETA.`),
    ).toContain("legal!");
    expect(
      kinds(
        "PSE proposes gas plants (Draft ISP, Ch. 5, p. 112). It violates state law.",
      ),
    ).toContain("legal!");
  });

  it("splitSentences keeps citations whole but still splits real sentences", () => {
    expect(
      splitSentences(
        "PSE adds plants (Draft ISP, Ch. 5, p. 112). It is costly. See App. H for more.",
      ),
    ).toEqual([
      "PSE adds plants (Draft ISP, Ch. 5, p. 112).",
      "It is costly.",
      "See App. H for more.",
    ]);
    expect(splitSentences("I said no. The plan is big.")).toHaveLength(2);
  });

  it("a law named before the pronoun doesn't excuse the verdict", () => {
    expect(
      kinds("PSE proposes gas plants. Under CETA, they are illegal."),
    ).toContain("legal!");
  });

  it("revisions: a model edit to the person's cited sentence is not theirs", () => {
    const mine = "I read the plan (Draft ISP, Ch. 5, p. 112) closely.";
    const changed = "I read the plan (Draft ISP, Ch. 5, p. 999) closely.";
    expect(
      kinds(`${GOOD} ${changed}`, { kind: "revision", ownSentences: [mine] }),
    ).toContain("citation!");
    expect(
      kinds(`${GOOD} ${mine.replace("p. 112", "p. 112")}`, {
        kind: "revision",
        ownSentences: [mine],
      }),
    ).toEqual([]);
  });

  it("every page in a list is checked, and a suffix is part of the page", () => {
    expect(parseLocators("pp. 112, 999")[0]!.locs).toEqual([
      "page 112",
      "page 999",
    ]);
    expect(parseLocators("pages 40 and 41")[0]!.locs).toEqual([
      "page 40",
      "page 41",
    ]);
    expect(kinds(GOOD.replace("p. 112)", "pp. 112, 999)"))).toContain(
      "citation!",
    );
    expect(kinds(GOOD.replace("p. 112)", "p. 112A)"))).toContain("citation!");
    // Outside parentheses, a number after a singular locator is not a page.
    expect(parseLocators("on page 112, 40 percent of homes")[0]!.locs).toEqual([
      "page 112",
    ]);
  });

  it("reads identifiers whole: a longer one never matches a shorter one", () => {
    expect(parseLocators("p. 112AB")[0]!.locs).toEqual(["page 112AB"]);
    expect(parseLocators("p. 112A1")[0]!.locs).toEqual(["page 112A1"]);
    expect(parseLocators("App. H2")[0]!.locs).toEqual(["appendix H2"]);
    expect(parseLocators("App. H-2")[0]!.locs).toEqual(["appendix H-2"]);
    expect(parseLocators("App. H, p. 7")[0]!.locs).toEqual([
      "appendix H",
      "page 7",
    ]);
    // A valid anchor elsewhere doesn't mask the invented one.
    for (const bad of ["p. 112AB", "p. 112A1"]) {
      expect(
        kinds(`${GOOD} More detail (Draft ISP, ${bad}).`, {
          anchorsByTheme: { "gas-buildout": ["plan-a"] },
        }),
      ).toContain("citation!");
    }
    const appH = plan("plan-h", "Draft ISP, App. H, p. 7");
    expect(
      kinds("The draft plan adds gas peakers (Draft ISP, App. H2, p. 7).", {
        selected: [appH],
      }),
    ).toContain("citation!");
  });

  it("capital-with-digit identifiers don't split the sentence either", () => {
    const h2 = plan("plan-h2", "Draft ISP, App. H2, p. 12", "law-a");
    const selected = [h2, LAW_A];
    const law = " RCW 19.405.040 requires neutrality.";
    expect(
      kinds(
        `PSE's draft plan adds capacity (Draft ISP, App. H2, p. 12) is illegal.${law}`,
        { selected, anchorsByTheme: { "gas-buildout": ["plan-h2"] } },
      ),
    ).toContain("legal!");
    expect(
      kinds(
        `PSE adds capacity (Draft ISP, App. H2, p. 12). It is illegal.${law}`,
        { selected },
      ),
    ).toContain("legal!");
    expect(
      splitSentences(
        "PSE adds capacity (Draft ISP, App. H2, p. 12). It is big.",
      ),
    ).toEqual(["PSE adds capacity (Draft ISP, App. H2, p. 12).", "It is big."]);
  });

  it("slash parts stay part of the identifier", () => {
    expect(parseLocators("App. H2/3")[0]!.locs).toEqual(["appendix H2/3"]);
    expect(parseLocators("App. H/2")[0]!.locs).toEqual(["appendix H/2"]);
    expect(parseLocators("p. 112/3")[0]!.locs).toEqual(["page 112/3"]);
    // An unpaired appendix-only claim, plus a valid anchor and its law.
    const appOnly = plan("plan-app", "Draft ISP, App. H2");
    expect(
      kinds(`${GOOD} More in the plan (Draft ISP, App. H2/3).`, {
        selected: [PLAN_A, LAW_A, appOnly],
        anchorsByTheme: { "gas-buildout": ["plan-a"] },
      }),
    ).toEqual(["citation!"]);
  });

  it.each([
    ["Sec. 3A.1", "Draft ISP, Sec. 3A", "section 3A.1"],
    ["Sec. 3/4.5", "Draft ISP, Sec. 3/4", "section 3/4.5"],
    ["App. H/A", "Draft ISP, App. H", "appendix H/A"],
  ])("reads %s whole, so it can't match %s", (cite, ispRef, normalized) => {
    expect(parseLocators(cite)[0]!.locs).toEqual([normalized]);
    const other = plan("plan-other", ispRef);
    expect(
      kinds(`${GOOD} More in the plan (Draft ISP, ${cite}).`, {
        selected: [PLAN_A, LAW_A, other],
        anchorsByTheme: { "gas-buildout": ["plan-a"] },
      }),
    ).toEqual(["citation!"]);
  });

  it("letter-identifier lists are read, and stop at a non-identifier", () => {
    expect(parseLocators("appendices A and B")[0]!.locs).toEqual([
      "appendix A",
      "appendix B",
    ]);
    expect(parseLocators("pages 40 and I think")[0]!.locs).toEqual(["page 40"]);
  });

  it("Oxford-comma lists keep every page", () => {
    expect(parseLocators("pp. 1, 2, and 3")[0]!.locs).toEqual([
      "page 1",
      "page 2",
      "page 3",
    ]);
    expect(
      kinds(GOOD.replace("p. 112)", "pp. 112, and 999)"), {
        anchorsByTheme: { "gas-buildout": ["plan-a"] },
      }),
    ).toContain("citation!");
  });

  it("the deep per-theme pairing flag carries its theme as a field", () => {
    const f = run(GOOD, {
      selected: [PLAN_A, LAW_A, PLAN_C],
      mode: "deep",
      anchorsByTheme: { "gas-buildout": ["plan-a"], cost: ["plan-c"] },
    });
    expect(f[0]).toMatchObject({ kind: "pairing", theme: "cost" });
  });

  it("revisions: a model-added page on the next line isn't exempt", () => {
    const mine = "See the plan (Draft ISP, p. 112).";
    const body = `${GOOD}\n\n${mine}\np. 999 of the plan says more.`;
    const f = run(body, { kind: "revision", ownSentences: [mine] });
    expect(
      f.filter((x) => x.kind === "citation").map((x) => [x.figure, x.blocking]),
    ).toEqual([["p. 999", true]]);
  });

  it.each([
    "PSE's plan is legal.",
    "The plan complies.",
    "The ISP is compliant.",
  ])("blocks an affirmative verdict: %s", (sentence) => {
    expect(kinds(`${GOOD} ${sentence}`)).toContain("legal!");
  });
});

describe("performance", () => {
  it("checks a 16,000-character adversarial body in under 50 ms", () => {
    const nasty = (
      "(p. 1 p. 2 p. 3, Ch. 4, " +
      "the plan does not comply with " +
      "it its they their this these " +
      "RCW 19.405.040(1)(a) "
    ).repeat(200);
    const body = nasty.slice(0, 16_000);
    run(body); // warm up
    const t0 = performance.now();
    run(body, { anchorsByTheme: { "gas-buildout": ["plan-a"] } });
    expect(performance.now() - t0).toBeLessThan(50);
    const t1 = performance.now();
    run(body, { kind: "revision", ownSentences: ["I wrote this.", "x"] });
    expect(performance.now() - t1).toBeLessThan(50);
  });
});
