import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { settings, VERIFY_TRIAGE } from "../../comment-tool/settings";
import person from "../../comment-tool/verify-person.json";
import {
  claimHash,
  HASHED_FIELDS,
  sampleFingerprint,
  UNHASHED_FIELDS,
} from "./claim-hash";
import { parseClaimsYaml } from "./claims-file";
import { claimSchema, isLawClaim, isPlanClaim } from "./claims";
import { pipelineSettingsFrom } from "./config";
import { validateInterview } from "./interview";
import type { Claim, ClaimReview, Interview } from "./types";
import {
  effective,
  nextFor,
  partnerOf,
  reviewOrder,
  sampleInput,
  summarize,
} from "./verify";

const themeIds = settings.themes.map((t) => t.id);
const bank = parseClaimsYaml(
  readFileSync("src/comment-tool/claims.yaml", "utf8"),
  themeIds,
  { onWarning: () => undefined },
);
const prompts = { system: "sys", revise: "rev" };

const mk = (over: Partial<Claim>): Claim => ({
  id: "x",
  themes: ["cost"],
  audience: "general",
  claim: "Text.",
  source: "Src",
  numbers: [],
  suggested_ask: "Ask.",
  confidence: "high",
  status: "draft",
  last_reviewed: "2026-12-17",
  ...over,
});

const review = (over: Partial<ClaimReview>): ClaimReview => ({
  id: 1,
  claim_id: "x",
  claim_hash: "h",
  reviewer: "a@x.org",
  verdict: "verified",
  notes: "",
  created_at: 1000,
  ...over,
});

describe("claimHash", () => {
  it("is byte-stable (pins Node and the Worker to one answer)", () => {
    // Literal value, so a change to the encoding is a visible test failure.
    expect(claimHash(mk({}))).toBe(
      "4d480cd5d61f82a4390a39c62dd50ee1b6eff08bfbc030d1ff8888b040aa00d6",
    );
    expect(claimHash(mk({}))).toBe(claimHash(mk({ status: "verified" })));
    expect(claimHash(mk({}))).toBe(
      claimHash(
        mk({ review_hash: "f".repeat(64), last_reviewed: "2030-01-01" }),
      ),
    );
  });

  it("hashes every schema field except the three bookkeeping ones", () => {
    const schemaKeys = Object.keys(claimSchema.shape).sort();
    expect([...HASHED_FIELDS, ...UNHASHED_FIELDS].sort()).toEqual(schemaKeys);
  });

  it.each([
    ["id", { id: "y" }],
    ["themes", { themes: ["cost", "health"] }],
    ["audience", { audience: "technical" as const }],
    ["claim", { claim: "Text!" }],
    ["source", { source: "Other" }],
    ["source_url absent→present", { source_url: "https://x.org" }],
    ["numbers", { numbers: ["1"] }],
    ["suggested_ask", { suggested_ask: "Other ask." }],
    ["legal_hook absent→present", { legal_hook: "RCW 1.2.3" }],
    ["isp_ref absent→present", { isp_ref: "Draft ISP, p. 1" }],
    ["pairs_with absent→present", { pairs_with: "law" }],
    ["confidence", { confidence: "medium" as const }],
  ])("changes when %s changes", (_label, over) => {
    expect(claimHash(mk(over as Partial<Claim>))).not.toBe(claimHash(mk({})));
  });

  it("changes when a present optional field changes value, and tells array shapes apart", () => {
    const base = claimHash(mk({}));
    expect(claimHash(mk({ legal_hook: "RCW 1" }))).not.toBe(
      claimHash(mk({ legal_hook: "RCW 2" })),
    );
    expect(claimHash(mk({ themes: ["cost", "health"] }))).not.toBe(base);
    expect(claimHash(mk({ numbers: ["1", "2"] }))).not.toBe(
      claimHash(mk({ numbers: ["1,2"] })),
    );
    expect(claimHash(mk({ source: "A|B" }))).not.toBe(
      claimHash(mk({ source: "A", source_url: "https://b" })),
    );
  });

  it("fingerprints include the partner and the recipe", () => {
    const a = mk({});
    const b = mk({ id: "y" });
    expect(sampleFingerprint(a, undefined)).not.toBe(sampleFingerprint(a, b));
    expect(sampleFingerprint(a, b, "r1")).not.toBe(
      sampleFingerprint(a, b, "r2"),
    );
    expect(sampleFingerprint(a, b)).not.toBe(
      sampleFingerprint(a, mk({ id: "y", claim: "Edited." })),
    );
    expect(sampleFingerprint(a, b)).not.toBe(
      sampleFingerprint(mk({ claim: "Edited." }), b),
    );
  });
});

describe("reviewOrder", () => {
  it("puts triage pairs first, once each, then the rest by id", () => {
    const order = reviewOrder(bank, VERIFY_TRIAGE);
    expect(order).toHaveLength(bank.length);
    expect(new Set(order.map((c) => c.id)).size).toBe(bank.length);
    expect(order[0]!.id).toBe(VERIFY_TRIAGE[0]);
    expect(order[1]!.id).toBe(order[0]!.pairs_with);
    const triageSet = new Set(
      VERIFY_TRIAGE.flatMap((id) => {
        const c = bank.find((x) => x.id === id)!;
        return [id, c.pairs_with!];
      }),
    );
    const tail = order.slice(triageSet.size).map((c) => c.id);
    expect(tail).toEqual([...tail].sort((a, b) => a.localeCompare(b)));
  });

  it("every triage id exists and is a paired plan claim", () => {
    for (const id of VERIFY_TRIAGE) {
      const c = bank.find((x) => x.id === id);
      expect(c, id).toBeDefined();
      expect(isPlanClaim(c!) && c!.pairs_with, id).toBeTruthy();
    }
  });
});

describe("effective verdicts", () => {
  it("keeps the latest row per reviewer, claim and hash, with an id tie-break", () => {
    const rows = [
      review({ id: 1, verdict: "verified", created_at: 1 }),
      review({ id: 2, verdict: "needs_change", created_at: 2 }),
      review({ id: 3, verdict: "verified", created_at: 3 }),
      review({ id: 5, verdict: "cannot_verify", created_at: 3 }),
      review({
        id: 4,
        verdict: "verified",
        created_at: 3,
        reviewer: "b@x.org",
      }),
      review({ id: 6, verdict: "verified", created_at: 1, claim_hash: "old" }),
    ];
    const eff = effective(rows);
    expect(eff.map((r) => r.id).sort()).toEqual([4, 5, 6]);
    // Order of the input never matters.
    const shuffled = [...rows].reverse();
    expect(
      effective(shuffled)
        .map((r) => r.id)
        .sort(),
    ).toEqual([4, 5, 6]);
    expect(
      effective([rows[2]!, rows[0]!, rows[1]!]).map((r) => r.verdict),
    ).toEqual(["verified"]);
  });

  it("a needs_change from one reviewer vetoes even with enough verifications; a stale one does not", () => {
    const c = mk({});
    const h = claimHash(c);
    const base = [
      review({ id: 1, claim_hash: h, reviewer: "a@x.org" }),
      review({ id: 2, claim_hash: h, reviewer: "b@x.org" }),
    ];
    const veto = review({
      id: 3,
      claim_hash: h,
      reviewer: "c@x.org",
      verdict: "needs_change",
    });
    const stale = { ...veto, id: 4, claim_hash: "stale" };
    expect(
      summarize([c], effective([...base, veto]), 2).get("x")!.qualifies,
    ).toBe(false);
    expect(
      summarize([c], effective([...base, stale]), 2).get("x")!.qualifies,
    ).toBe(true);
  });

  it("summarize counts distinct reviewers at the current hash only", () => {
    const c = mk({});
    const h = claimHash(c);
    const eff = effective([
      review({ id: 1, claim_hash: h, reviewer: "a@x.org" }),
      review({ id: 2, claim_hash: h, reviewer: "a@x.org", created_at: 2000 }),
      review({ id: 3, claim_hash: h, reviewer: "b@x.org" }),
      review({ id: 4, claim_hash: "stale", reviewer: "c@x.org" }),
    ]);
    const s = summarize([c], eff, 2).get("x")!;
    expect(s.verifiedBy.sort()).toEqual(["a@x.org", "b@x.org"]);
    expect(s.qualifies).toBe(true);
    expect(summarize([c], eff, 3).get("x")!.qualifies).toBe(false);

    const withObjection = effective([
      ...eff,
      review({
        id: 9,
        claim_hash: h,
        reviewer: "b@x.org",
        verdict: "needs_change",
        notes: "wrong slide",
        created_at: 5000,
      }),
    ]);
    const s2 = summarize([c], withObjection, 2).get("x")!;
    expect(s2.verifiedBy).toEqual(["a@x.org"]);
    expect(s2.needsChange).toEqual([
      { reviewer: "b@x.org", notes: "wrong slide" },
    ]);
    expect(s2.qualifies).toBe(false);
    expect(
      summarize([mk({ id: "none" })], eff, 1).get("none")!.hasVerdicts,
    ).toBe(false);
  });

  it("nextFor skips claims this reviewer already judged at the current hash", () => {
    const a = mk({ id: "a" });
    const b = mk({ id: "b" });
    const c = mk({ id: "c" });
    const eff = effective([
      review({ id: 1, claim_id: "a", claim_hash: claimHash(a) }),
      review({ id: 2, claim_id: "b", claim_hash: "stale" }),
      review({
        id: 3,
        claim_id: "c",
        claim_hash: claimHash(c),
        reviewer: "z@x",
      }),
    ]);
    expect(nextFor([a, b, c], eff, "a@x.org")?.id).toBe("b");
    expect(nextFor([a, b, c], eff, "a@x.org", "b")?.id).toBe("c");
    expect(nextFor([a, b, c], eff, "a@x.org", "c")?.id).toBe("b"); // wraps
    expect(
      nextFor(
        [a],
        effective([review({ claim_id: "a", claim_hash: claimHash(a) })]),
        "a@x.org",
      ),
    ).toBeUndefined();
  });
});

describe("sampleInput", () => {
  const iv = validateInterview(
    { ...person, themes: ["cost"] },
    themeIds,
    settings.limits.maxThemes,
  );
  if (!iv.ok) throw new Error(JSON.stringify(iv.errors));
  const who: Interview = iv.value;
  const ps = pipelineSettingsFrom(settings);

  it("builds an input for every claim in the real bank", () => {
    for (const c of bank) {
      const r = sampleInput(c, bank, who, ps, prompts);
      expect(r.ok, c.id).toBe(true);
      if (!r.ok) continue;
      expect(r.input.claims.map((x) => x.id)).toContain(c.id);
      expect(r.input.interview.themes).toHaveLength(1);
      expect(r.input.preview).toBe(true);
    }
  });

  it("puts a paired plan claim first with its anchor, and a law claim in its real position", () => {
    const plan = bank.find((c) => c.id === VERIFY_TRIAGE[0])!;
    const r = sampleInput(plan, bank, who, ps, prompts);
    expect(r.ok && r.input.claims.map((c) => c.id)).toEqual([
      plan.id,
      plan.pairs_with,
    ]);
    expect(r.ok && r.input.anchorsByTheme).toEqual({
      [plan.themes[0]!]: [plan.id],
    });

    const law = bank.find((c) => c.id === plan.pairs_with)!;
    const partner = partnerOf(law, bank)!;
    expect(isPlanClaim(partner) && partner.pairs_with).toBe(law.id);
    const r2 = sampleInput(law, bank, who, ps, prompts);
    expect(r2.ok && r2.input.claims.map((c) => c.id)).toEqual([
      partner.id,
      law.id,
    ]);
  });

  it("uses an empty anchor map for a law claim nobody pairs with", () => {
    const law = mk({ id: "lonely-law", legal_hook: "RCW 1.2.3" });
    expect(isLawClaim(law)).toBe(true);
    const r = sampleInput(law, [law], who, ps, prompts);
    expect(r.ok && r.input.claims.map((c) => c.id)).toEqual(["lonely-law"]);
    // selectClaims lists the theme with no anchors; plan-check treats that as none.
    expect(r.ok && r.input.anchorsByTheme).toEqual({ cost: [] });
    expect(r.ok && r.mode).toBe("standard");
  });

  it("uses deep mode for a technical plan claim", () => {
    const tech = bank.find((c) => isPlanClaim(c) && c.audience === "technical");
    if (!tech) return;
    const r = sampleInput(tech, bank, who, ps, prompts);
    expect(r.ok && r.mode).toBe("deep");
  });
});
