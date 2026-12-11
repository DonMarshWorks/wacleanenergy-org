// Claim bank: schema, consistency rules, and selection. The schema is used
// by src/content.config.ts (so a bad claims.yaml fails the build) and by
// claims.test.ts against the real file. Error messages are written for
// volunteers: they name the claim and the rule in plain words.

import { z } from "astro/zod";
import { extractFigures, figuresMatch } from "./factcheck";
import type { Claim, ClaimMode, Mode } from "./types";

const HEDGE_WORDS =
  /\b(may|might|could|likely|unlikely|appears?|suggests?|estimated?|estimates|about|approximately|roughly|around|up to|as much as|as many as|potentially|projected|expected|probably)\b/i;

export const CLAIM_LIMITS = {
  claim: 700,
  suggested_ask: 300,
  source: 200,
  isp_ref: 80,
  legal_hook: 300,
};

export const claimSchema = z
  .object({
    id: z
      .string()
      .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "id must be lowercase-with-hyphens"),
    themes: z.array(z.string()).min(1, "needs at least one theme"),
    audience: z.enum(["general", "technical"]),
    claim: z.string().min(1).max(CLAIM_LIMITS.claim),
    source: z.string().min(1).max(CLAIM_LIMITS.source),
    source_url: z.string().url().optional(),
    numbers: z.array(z.coerce.string()).default([]),
    suggested_ask: z.string().min(1).max(CLAIM_LIMITS.suggested_ask),
    legal_hook: z.string().max(CLAIM_LIMITS.legal_hook).optional(),
    confidence: z.enum(["high", "medium"]),
    status: z.enum(["draft", "verified"]),
    // YAML parsers disagree on whether 2026-12-11 is a date or a string.
    last_reviewed: z
      .union([z.string(), z.date()])
      .transform((v) =>
        typeof v === "string" ? v : v.toISOString().slice(0, 10),
      ),
    isp_ref: z.string().max(CLAIM_LIMITS.isp_ref).optional(),
  })
  .strict();

/** Problems with one claim (rules 2–5 of the plan, plus theme ids). */
export function claimProblems(c: Claim, themeIds: readonly string[]): string[] {
  const p: string[] = [];
  const say = (msg: string) => p.push(`Claim "${c.id}": ${msg}`);

  for (const t of c.themes) {
    if (!themeIds.includes(t)) {
      say(
        `theme "${t}" isn't one of the themes in settings.ts (${themeIds.join(", ")}).`,
      );
    }
  }

  // numbers <-> claim
  const claimFigures = extractFigures(c.claim);
  const numberFigures = c.numbers.flatMap((n) => extractFigures(n));
  for (const n of c.numbers) {
    if (!c.claim.includes(n)) {
      say(
        `"${n}" is listed in numbers but doesn't appear in the claim text exactly as written.`,
      );
    }
    if (extractFigures(n).length === 0) {
      say(`"${n}" in numbers isn't a figure the fact checker can read.`);
    }
  }
  for (const f of claimFigures) {
    if (!numberFigures.some((n) => figuresMatch(f, n))) {
      say(
        `the claim text contains "${f.text}", which must also be listed in numbers.`,
      );
    }
  }

  const all = [
    c.claim,
    c.suggested_ask,
    c.source,
    c.legal_hook ?? "",
    c.isp_ref ?? "",
  ].join(" ");
  if (/PLACEHOLDER/.test(all) && c.status !== "draft") {
    say("contains PLACEHOLDER, so its status must be draft.");
  }
  if (c.confidence === "medium" && !HEDGE_WORDS.test(c.claim)) {
    say(
      'confidence is medium, so the claim must be worded with a hedge such as "may", "about", "estimated" or "likely".',
    );
  }
  if (c.status === "verified" && !c.source_url) {
    say("is verified, so it needs a source_url.");
  }
  if (c.status === "verified" && c.audience === "technical" && !c.isp_ref) {
    say(
      'is a verified technical claim, so it needs an isp_ref (e.g. "Draft ISP, Ch. 5, p. 112").',
    );
  }
  return p;
}

/** All problems in the bank, including duplicate ids. Empty = OK. */
export function bankProblems(
  claims: Claim[],
  themeIds: readonly string[],
): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const c of claims) {
    if (seen.has(c.id))
      problems.push(`Claim id "${c.id}" is used more than once.`);
    seen.add(c.id);
    problems.push(...claimProblems(c, themeIds));
  }
  return problems;
}

/**
 * Claims the server may use. Production never uses a claim whose text
 * contains PLACEHOLDER, whatever its status.
 */
export function usableClaims(
  claims: Claim[],
  claimMode: ClaimMode,
  production: boolean,
): Claim[] {
  return claims.filter((c) => {
    if (production && /PLACEHOLDER/.test(JSON.stringify(c))) return false;
    if (production || claimMode === "verified") return c.status === "verified";
    return true;
  });
}

export const SELECTION_CAP: Record<Mode, number> = { standard: 12, deep: 20 };
export const MAX_CLAIMS_USED: Record<Mode, number> = { standard: 2, deep: 3 };

/**
 * Claims to send: those matching the chosen themes (standard: general
 * audience; deep: general + technical claims that have an isp_ref, so
 * the model never has to invent a page number), plus up to 3 other general
 * claims for context. Ordered by id, capped.
 */
export function selectClaims(
  claims: Claim[],
  themes: string[],
  mode: Mode,
): Claim[] {
  const fits = (c: Claim) =>
    c.audience === "general" || (mode === "deep" && Boolean(c.isp_ref));
  const byId = (a: Claim, b: Claim) => a.id.localeCompare(b.id);
  const onTheme = claims
    .filter((c) => fits(c) && c.themes.some((t) => themes.includes(t)))
    .sort(byId);
  const others = claims
    .filter((c) => c.audience === "general" && !onTheme.includes(c))
    .sort(byId)
    .slice(0, 3);
  return [...onTheme, ...others].slice(0, SELECTION_CAP[mode]);
}
