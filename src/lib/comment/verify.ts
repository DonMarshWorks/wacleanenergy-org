// Pure logic for the claim verification page and the apply script
// (docs/plans/claim-verification-ui.md, "verify.ts"): review order,
// effective verdicts, what to show next, the example-paragraph input,
// and the per-claim summary the operator acts on.

import { claimHash } from "./claim-hash";
import { isLawClaim, isPlanClaim, selectClaims } from "./claims";
import type { PipelineSettings, Prompts, DraftInput } from "./pipeline";
import type {
  Claim,
  ClaimReview,
  Interview,
  Mode,
  ReviewVerdict,
} from "./types";

// ---------------------------------------------------------------- order

/**
 * Triage plan claims first, each followed by its law partner (once), then
 * every other claim by id. Ids not in the bank are skipped.
 */
export function reviewOrder(
  claims: readonly Claim[],
  triageIds: readonly string[],
): Claim[] {
  const byId = new Map(claims.map((c) => [c.id, c]));
  const out: Claim[] = [];
  const seen = new Set<string>();
  const push = (c: Claim | undefined) => {
    if (c && !seen.has(c.id)) {
      seen.add(c.id);
      out.push(c);
    }
  };
  for (const id of triageIds) {
    const c = byId.get(id);
    push(c);
    if (c?.pairs_with) push(byId.get(c.pairs_with));
  }
  for (const c of [...claims].sort((a, b) => a.id.localeCompare(b.id))) push(c);
  return out;
}

// ---------------------------------------------------------------- verdicts

/** Latest row per (reviewer, claim_id, claim_hash), by (created_at, id). */
export function effective(reviews: readonly ClaimReview[]): ClaimReview[] {
  const best = new Map<string, ClaimReview>();
  for (const r of reviews) {
    const k = `${r.reviewer}\u0000${r.claim_id}\u0000${r.claim_hash}`;
    const cur = best.get(k);
    if (
      !cur ||
      r.created_at > cur.created_at ||
      (r.created_at === cur.created_at && r.id > cur.id)
    ) {
      best.set(k, r);
    }
  }
  return [...best.values()].sort(
    (a, b) => a.created_at - b.created_at || a.id - b.id,
  );
}

/** First claim in `order` with no effective verdict from `reviewer` at its current hash. */
export function nextFor(
  order: readonly Claim[],
  eff: readonly ClaimReview[],
  reviewer: string,
  from?: string,
): Claim | undefined {
  const done = new Set(
    eff
      .filter((r) => r.reviewer === reviewer)
      .map((r) => `${r.claim_id}\u0000${r.claim_hash}`),
  );
  const start = from ? order.findIndex((c) => c.id === from) + 1 : 0;
  const rotated = [...order.slice(start), ...order.slice(0, start)];
  return rotated.find((c) => !done.has(`${c.id}\u0000${claimHash(c)}`));
}

export interface ClaimSummary {
  id: string;
  hash: string;
  verifiedBy: string[];
  needsChange: { reviewer: string; notes: string }[];
  cannotVerify: string[];
  /** At least minVerified distinct "verified" and no "needs_change", at the current hash. */
  qualifies: boolean;
  /** Any effective verdict at the current hash. */
  hasVerdicts: boolean;
}

export function summarize(
  claims: readonly Claim[],
  eff: readonly ClaimReview[],
  minVerified: number,
): Map<string, ClaimSummary> {
  const out = new Map<string, ClaimSummary>();
  for (const c of claims) {
    const hash = claimHash(c);
    const rows = eff.filter(
      (r) => r.claim_id === c.id && r.claim_hash === hash,
    );
    const by = (v: ReviewVerdict) => rows.filter((r) => r.verdict === v);
    const verifiedBy = [...new Set(by("verified").map((r) => r.reviewer))];
    const needsChange = by("needs_change").map((r) => ({
      reviewer: r.reviewer,
      notes: r.notes,
    }));
    out.set(c.id, {
      id: c.id,
      hash,
      verifiedBy,
      needsChange,
      cannotVerify: [...new Set(by("cannot_verify").map((r) => r.reviewer))],
      qualifies: verifiedBy.length >= minVerified && needsChange.length === 0,
      hasVerdicts: rows.length > 0,
    });
  }
  return out;
}

// ---------------------------------------------------------------- sample

export type SampleInput =
  | { ok: true; input: DraftInput; partner?: Claim; mode: Mode }
  | { ok: false; unsupported: string };

/** The plan claim a law claim is shown with: alphabetically first pairer sharing a theme. */
export function planFor(law: Claim, bank: readonly Claim[]): Claim | undefined {
  return [...bank]
    .filter(
      (c) =>
        isPlanClaim(c) &&
        c.pairs_with === law.id &&
        c.themes.some((t) => law.themes.includes(t)),
    )
    .sort((a, b) => a.id.localeCompare(b.id))[0];
}

/** The other claim an example paragraph for `claim` is built with, if any. */
export function partnerOf(
  claim: Claim,
  bank: readonly Claim[],
): Claim | undefined {
  if (isPlanClaim(claim)) {
    return claim.pairs_with
      ? bank.find((c) => c.id === claim.pairs_with)
      : undefined;
  }
  if (isLawClaim(claim)) return planFor(claim, bank);
  return undefined;
}

/**
 * Builds the pipeline input for one claim's example paragraph by handing
 * a two-claim (or one-claim) subset to the production selectClaims, so
 * pairing and anchors follow the real rules.
 */
export function sampleInput(
  claim: Claim,
  bank: readonly Claim[],
  person: Interview,
  settings: PipelineSettings,
  prompts: Prompts,
): SampleInput {
  const partner = partnerOf(claim, bank);
  const anchorPlan = isPlanClaim(claim) ? claim : partner;
  const subset = partner ? [claim, partner] : [claim];
  const theme = (anchorPlan ?? claim).themes[0]!;
  const mode: Mode =
    anchorPlan?.audience === "technical" ||
    (!anchorPlan && claim.audience === "technical")
      ? "deep"
      : "standard";
  const sel = selectClaims(subset, [theme], mode);
  if (!sel.claims.some((c) => c.id === claim.id)) {
    return {
      ok: false,
      unsupported: `selectClaims did not include ${claim.id} for theme ${theme} in ${mode} mode`,
    };
  }
  const interview: Interview = {
    ...person,
    themes: [theme],
    deep: mode === "deep",
  };
  return {
    ok: true,
    partner,
    mode,
    input: {
      interview,
      claims: sel.claims,
      anchorsByTheme: sel.anchorsByTheme,
      preview: true,
      settings,
      prompts,
    },
  };
}
