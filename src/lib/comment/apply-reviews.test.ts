import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { settings } from "../../comment-tool/settings";
import {
  applyUpdates,
  layoutProblem,
  mergeExports,
  parseExport,
  planApply,
  proveUpdates,
  updatesFor,
} from "./apply-reviews";
import { claimHash } from "./claim-hash";
import { parseClaimsYaml } from "./claims-file";
import type { ClaimReview } from "./types";

const themeIds = settings.themes.map((t) => t.id);
const text = readFileSync("src/comment-tool/claims.yaml", "utf8").replace(
  /\r\n?/g,
  "\n",
);
const bank = parseClaimsYaml(text, themeIds, { onWarning: () => undefined });
const byId = (id: string) => bank.find((c) => c.id === id)!;

let n = 0;
const row = (
  claimId: string,
  reviewer: string,
  verdict: ClaimReview["verdict"],
  over: Partial<ClaimReview> = {},
): ClaimReview => ({
  id: ++n,
  claim_id: claimId,
  claim_hash: claimHash(byId(claimId)),
  reviewer,
  verdict,
  notes: "",
  created_at: 1_700_000_000_000 + n * 1000,
  ...over,
});

// Three claims far apart in the file, plus the law partner of the first.
const A = "isp-peakers-largest-addition";
const A_LAW = byId(A).pairs_with!;
const B = "isp-large-loads-not-quantified";
const B_LAW = byId(B).pairs_with!;
const C = "ceta-coal-free-2025";

describe("parseExport and mergeExports", () => {
  it("accepts a good export and rejects a bad row", () => {
    const good = {
      environment: "preview",
      reviews: [row(C, "a@x.org", "verified")],
    };
    expect(parseExport(good, "f").reviews).toHaveLength(1);
    expect(() => parseExport({ reviews: [{ id: "1" }] }, "f")).toThrow(
      /reviews\[0\]/,
    );
    expect(() =>
      parseExport(
        { reviews: [{ ...row(C, "a@x.org", "verified"), verdict: "yes" }] },
        "f",
      ),
    ).toThrow(/verdict/);
    expect(() => parseExport([], "f")).toThrow(/object/);
  });

  it("dedupes repeated exports by environment and id, keeps other environments", () => {
    const r1 = row(C, "a@x.org", "verified");
    const preview = { environment: "preview", reviews: [r1] };
    const prod = { environment: "production", reviews: [{ ...r1 }] };
    expect(
      mergeExports([
        { label: "p1", data: preview },
        { label: "p2", data: preview },
      ]),
    ).toHaveLength(1);
    expect(
      mergeExports([
        { label: "p", data: preview },
        { label: "q", data: prod },
      ]),
    ).toHaveLength(2);
  });
});

describe("planApply", () => {
  it("promotes at --min, vetoes on needs_change, leaves unverdicted verified claims alone", () => {
    const reviews = [
      row(A, "a@x.org", "verified"),
      row(A, "b@x.org", "verified"),
      row(A_LAW, "a@x.org", "verified"),
      row(A_LAW, "b@x.org", "verified"),
      row(B, "a@x.org", "verified"),
      row(B, "b@x.org", "needs_change", { notes: "wrong slide" }),
      row(C, "a@x.org", "verified"),
    ];
    const plan = planApply(bank, reviews, 2);
    expect(plan.promote.map((c) => c.id).sort()).toEqual([A, A_LAW].sort());
    expect(plan.notYet.map((c) => c.id).sort()).toEqual([B, C].sort());
    expect(plan.demote).toEqual([]);
    expect(planApply(bank, reviews, 1).promote.map((c) => c.id)).toContain(C);
  });

  it("holds a plan claim back until its law is verified, and demotes it when the law falls", () => {
    // B qualifies but B_LAW has no verdicts: held back.
    const plan = planApply(
      bank,
      [row(B, "a@x.org", "verified"), row(B, "b@x.org", "verified")],
      2,
    );
    expect(plan.promote).toEqual([]);
    expect(plan.blockedByLaw.map((c) => c.id)).toEqual([B]);

    // Both verified in YAML; the law gets a needs_change: both demoted.
    const both = [B, B_LAW].map((id) => ({
      id,
      status: "verified" as const,
      review_hash: claimHash(byId(id)),
    }));
    const seededBank = parseClaimsYaml(applyUpdates(text, both), themeIds, {
      onWarning: () => undefined,
    });
    const plan2 = planApply(
      seededBank,
      [
        row(B_LAW, "a@x.org", "verified"),
        row(B_LAW, "b@x.org", "needs_change", { notes: "misread" }),
      ],
      2,
    );
    expect(plan2.demote.map((c) => c.id).sort()).toEqual([B, B_LAW].sort());
    expect(plan2.noVerdicts).toEqual([]);
    const out = applyUpdates(
      applyUpdates(text, both),
      updatesFor(plan2, "2026-12-18"),
    );
    expect(() =>
      proveUpdates(seededBank, out, updatesFor(plan2, "2026-12-18"), themeIds),
    ).not.toThrow();
  });

  it("two preview verifications plus one production review keep a claim verified", () => {
    const preview = {
      environment: "preview",
      reviews: [row(C, "a@x.org", "verified"), row(C, "b@x.org", "verified")],
    };
    const promoted = parseClaimsYaml(
      applyUpdates(
        text,
        updatesFor(planApply(bank, preview.reviews, 2), "2026-12-18"),
      ),
      themeIds,
      { onWarning: () => undefined },
    );
    const prodOnly = {
      environment: "production",
      reviews: [row(C, "c@x.org", "verified")],
    };
    // Production export alone: one verdict at the current hash, does not qualify → demote.
    expect(
      planApply(promoted, prodOnly.reviews, 2).demote.map((c) => c.id),
    ).toEqual([C]);
    // Merged with the preview export: three verifications → stays.
    const merged = mergeExports([
      { label: "p", data: preview },
      { label: "q", data: prodOnly },
    ]);
    const plan = planApply(promoted, merged, 2);
    expect(plan.demote).toEqual([]);
    expect(plan.promote).toEqual([]);
  });

  it("demotes a verified claim whose reviewer withdrew to cannot_verify, and flags an edited one", () => {
    const first = [
      row(C, "a@x.org", "verified"),
      row(C, "b@x.org", "verified"),
    ];
    const promotedText = applyUpdates(
      text,
      updatesFor(planApply(bank, first, 2), "2026-12-18"),
    );
    const promoted = parseClaimsYaml(promotedText, themeIds, {
      onWarning: () => undefined,
    });
    const withdrawn = [...first, row(C, "b@x.org", "cannot_verify")];
    expect(planApply(promoted, withdrawn, 2).demote.map((c) => c.id)).toEqual([
      C,
    ]);
    expect(planApply(promoted, [], 2).noVerdicts.map((c) => c.id)).toEqual([C]);

    const edited = promoted.map((c) =>
      c.id === C ? { ...c, claim: c.claim + " Edited." } : c,
    );
    expect(planApply(edited, first, 2).edited.map((c) => c.id)).toEqual([C]);
  });
});

describe("applyUpdates and proveUpdates", () => {
  it("the real file has the single-line layout the editor relies on", () => {
    expect(layoutProblem(text)).toBeNull();
    expect(
      layoutProblem("- id: x\n  status: draft\n  status: draft\n"),
    ).toMatch(/more than once/);
    expect(layoutProblem("- id: x\n  status: |\n    draft\n")).toMatch(
      /single-line/,
    );
  });

  it("promotes several separated claims and demotes another in one pass, touching only those lines", () => {
    // Start from a file where C is already verified.
    const seeded = applyUpdates(text, [
      {
        id: C,
        status: "verified",
        last_reviewed: "2026-12-01",
        review_hash: claimHash(byId(C)),
      },
    ]);
    const seededBank = parseClaimsYaml(seeded, themeIds, {
      onWarning: () => undefined,
    });
    const updates = updatesFor(
      planApply(
        seededBank,
        [
          row(A, "a@x.org", "verified"),
          row(A, "b@x.org", "verified"),
          row(A_LAW, "a@x.org", "verified"),
          row(A_LAW, "b@x.org", "verified"),
          row(B, "a@x.org", "verified"),
          row(B, "b@x.org", "verified"),
          row(B_LAW, "a@x.org", "verified"),
          row(B_LAW, "b@x.org", "verified"),
          row(C, "a@x.org", "needs_change", { notes: "x" }),
        ],
        2,
      ),
      "2026-12-18",
    );
    expect(updates.map((u) => u.id).sort()).toEqual(
      [A, A_LAW, B, B_LAW, C].sort(),
    );
    const out = applyUpdates(seeded, updates);
    const after = proveUpdates(seededBank, out, updates, themeIds);
    for (const id of [A, A_LAW, B, B_LAW]) {
      const c = after.find((x) => x.id === id)!;
      expect(c.status).toBe("verified");
      expect(c.review_hash).toBe(claimHash(c));
      expect(c.last_reviewed).toBe("2026-12-18");
    }
    const c = after.find((x) => x.id === C)!;
    expect(c.status).toBe("draft");
    expect(c.review_hash).toBeUndefined();

    // With the three bookkeeping lines removed from both texts, the files
    // are identical line for line, in order and multiplicity: comments,
    // blank lines and every other field are untouched.
    const strip = (t: string) =>
      t
        .split("\n")
        .filter((l) => !/^  (status|last_reviewed|review_hash): /.test(l));
    expect(strip(out)).toEqual(strip(seeded));
    // And the bookkeeping lines of the touched blocks are exactly as intended.
    const block = (t: string, id: string) => {
      const lines = t.split("\n");
      const s = lines.indexOf(`- id: ${id}`);
      const e = lines.findIndex((l, i) => i > s && l.startsWith("- id: "));
      return lines.slice(s, e < 0 ? undefined : e);
    };
    for (const id of [A, A_LAW, B, B_LAW]) {
      const c = after.find((x) => x.id === id)!;
      expect(block(out, id)).toContain("  status: verified");
      expect(block(out, id)).toContain("  last_reviewed: 2026-12-18");
      expect(block(out, id)).toContain(`  review_hash: ${claimHash(c)}`);
    }
    expect(block(out, C)).toContain("  status: draft");
    expect(block(out, C).some((l) => l.startsWith("  review_hash:"))).toBe(
      false,
    );
  });

  it("inserts review_hash in a block that has no last_reviewed line, before the blank separator", () => {
    const mini =
      '- id: a\n  themes: [cost]\n  audience: general\n  claim: "PSE adds 1 MW."\n  source: s\n  source_url: https://x.org\n  numbers: ["1 MW"]\n  suggested_ask: ask\n  confidence: high\n  status: draft\n  last_reviewed: 2026-12-11\n\n- id: b\n  themes: [cost]\n  audience: general\n  claim: "Text."\n  source: s\n  numbers: []\n  suggested_ask: ask\n  confidence: high\n  status: draft\n  last_reviewed: 2026-12-11\n';
    const out = applyUpdates(mini, [
      { id: "a", status: "verified", review_hash: "f".repeat(64) },
    ]);
    expect(out).toContain(
      "  last_reviewed: 2026-12-11\n  review_hash: " +
        "f".repeat(64) +
        "\n\n- id: b",
    );
    expect(() => applyUpdates(mini, [{ id: "zzz", status: "draft" }])).toThrow(
      /No claim block/,
    );
  });

  it("proveUpdates refuses an unintended change and a missed intended one", () => {
    const u = [
      { id: C, status: "verified" as const, review_hash: claimHash(byId(C)) },
    ];
    const ok = applyUpdates(text, u);
    expect(() => proveUpdates(bank, ok, u, themeIds)).not.toThrow();
    const tampered = ok.replace(byId(B).claim, byId(B).claim + " Oops.");
    expect(() => proveUpdates(bank, tampered, u, themeIds)).toThrow(
      /not meant to/,
    );
    expect(() => proveUpdates(bank, text, u, themeIds)).toThrow(
      /did not end up as intended/,
    );
  });
});
