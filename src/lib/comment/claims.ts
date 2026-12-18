// Claim bank: schema, consistency rules, and selection. The schema is used
// by src/content.config.ts (so a bad claims.yaml fails the build) and by
// claims.test.ts against the real file. Error messages are written for
// volunteers: they name the claim and the rule in plain words.

import { z } from "astro/zod";
import { claimHash, HASH_RE } from "./claim-hash";
import { extractFigures, figuresMatch } from "./factcheck";
import { hookCites, ispSequence, verdictPhrases } from "./plan-check";
import type { Claim, ClaimMode, Mode } from "./types";

const HEDGE_WORDS =
  /\b(may|might|could|likely|unlikely|appears?|suggests?|estimated?|estimates|about|approximately|roughly|around|up to|as much as|as many as|potentially|projected|expected|probably)\b/i;

export const CLAIM_LIMITS = {
  id: 60,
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
      .max(CLAIM_LIMITS.id)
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
    pairs_with: z.string().max(CLAIM_LIMITS.id).optional(),
    review_hash: z
      .string()
      .regex(HASH_RE, "review_hash must be 64 hex characters")
      .optional(),
  })
  .strict();

/** A plan claim states what the draft plan says; it has an isp_ref. */
export const isPlanClaim = (c: Claim): c is Claim & { isp_ref: string } =>
  Boolean(c.isp_ref);
/** A law claim states what a statute or rule says. */
export const isLawClaim = (c: Claim): c is Claim & { legal_hook: string } =>
  Boolean(c.legal_hook) && !c.isp_ref;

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
  if (c.status === "verified" && !c.review_hash) {
    say(
      "is verified but has no review_hash. Verified status is set by `npm run reviews:apply`, which stamps the hash.",
    );
  } else if (c.status === "verified" && c.review_hash !== claimHash(c)) {
    say(
      "was edited after it was verified (review_hash no longer matches). Set it back to draft and re-verify it, or run `npm run reviews:apply -- --rehash " +
        c.id +
        "` if the edit was trivial.",
    );
  }
  return p;
}

/** Rules 1–4, 6 and 7 of docs/plans/plan-citations.md §1, across the bank. */
function pairingProblems(claims: Claim[]): string[] {
  const p: string[] = [];
  const byId = new Map(claims.map((c) => [c.id, c]));
  for (const c of claims) {
    const say = (msg: string) => p.push(`Claim "${c.id}": ${msg}`);

    if (c.isp_ref !== undefined) {
      if (!/^Draft ISP\b/.test(c.isp_ref)) {
        say(
          'isp_ref must start with "Draft ISP", e.g. "Draft ISP, Ch. 5, p. 112".',
        );
      } else if (ispSequence(c.isp_ref).length === 0) {
        say(
          `isp_ref "${c.isp_ref}" has no page, chapter, section, table, figure or appendix the checker can read.`,
        );
      }
    }
    // Any legal_hook, on a law claim or a plan claim, must be readable.
    if (c.legal_hook !== undefined && hookCites(c.legal_hook).length === 0) {
      say(
        `legal_hook "${c.legal_hook}" has no statute cite the checker can read (e.g. "RCW 19.405.040").`,
      );
    }
    for (const [field, text] of [
      ["claim", c.claim],
      ["suggested_ask", c.suggested_ask],
    ] as const) {
      const phrases = verdictPhrases(text);
      if (phrases.length) {
        say(
          `${field} contains "${phrases[0]}", which reads as a verdict on whether PSE or its plan follows the law. Reword it neutrally: say what the plan says, or what the law says, separately.`,
        );
      }
    }

    if (c.pairs_with === undefined) continue;
    const law = byId.get(c.pairs_with);
    if (c.pairs_with === c.id) {
      say("pairs_with names the claim itself; it must name a law claim.");
      continue;
    }
    if (!law) {
      say(
        `pairs_with names "${c.pairs_with}", which isn't a claim in this file.`,
      );
      continue;
    }
    if (!isPlanClaim(c)) {
      say(
        "has pairs_with but no isp_ref; only plan claims (with an isp_ref) may pair with a law.",
      );
    } else if (!ispSequence(c.isp_ref).some((l) => l.startsWith("page "))) {
      say(
        "pairs with a law, so its isp_ref must include a page (e.g. p. 112).",
      );
    }
    if (!isLawClaim(law) || law.audience !== "general") {
      say(
        `pairs_with names "${law.id}", which must be a general law claim (a legal_hook and no isp_ref).`,
      );
    }
    if (c.status === "verified" && law.status !== "verified") {
      say(
        `is verified, so the law claim it pairs with ("${law.id}") must be verified too.`,
      );
    }
  }
  return p;
}

/**
 * Rule 5, the launch gate: once launched, every theme needs a verified,
 * general plan claim paired with a verified law claim, using the same
 * production filter as the site.
 */
function launchProblems(
  claims: Claim[],
  themeIds: readonly string[],
): string[] {
  const live = usableClaims(claims, "verified", true);
  const liveIds = new Set(live.map((c) => c.id));
  const uncovered = themeIds.filter(
    (t) =>
      !live.some(
        (c) =>
          isPlanClaim(c) &&
          c.audience === "general" &&
          c.themes.includes(t) &&
          c.pairs_with !== undefined &&
          liveIds.has(c.pairs_with),
      ),
  );
  return uncovered.length
    ? [
        `The site is launched, but these themes have no verified plan claim paired with a verified law claim: ${uncovered.join(", ")}.`,
      ]
    : [];
}

export interface BankOptions {
  /** settings.launched: turns on the launch gate (rule 5). */
  launched?: boolean;
}

/** All problems in the bank, including duplicate ids. Empty = OK. */
export function bankProblems(
  claims: Claim[],
  themeIds: readonly string[],
  opts: BankOptions = {},
): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const c of claims) {
    if (seen.has(c.id))
      problems.push(`Claim id "${c.id}" is used more than once.`);
    seen.add(c.id);
    problems.push(...claimProblems(c, themeIds));
  }
  problems.push(...pairingProblems(claims));
  if (opts.launched) problems.push(...launchProblems(claims, themeIds));
  return problems;
}

export const MAX_PAIRED_PER_THEME = 3;

/** Advice that doesn't fail the build. */
export function bankWarnings(
  claims: Claim[],
  themeIds: readonly string[],
): string[] {
  return themeIds.flatMap((t) => {
    const n = claims.filter(
      (c) => isPlanClaim(c) && c.pairs_with && c.themes.includes(t),
    ).length;
    return n > MAX_PAIRED_PER_THEME
      ? [
          `Theme "${t}" has ${n} plan claims with pairs_with; keep it to ${MAX_PAIRED_PER_THEME} so the ones that matter most are always sent.`,
        ]
      : [];
  });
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
/** Documentation only: structured output can't enforce maxItems. */
export const MAX_CLAIMS_USED: Record<Mode, number> = { standard: 3, deep: 6 };

export interface Selection {
  claims: Claim[];
  /** Per chosen theme, the selected paired plan claims on it. */
  anchorsByTheme: Record<string, string[]>;
}

/**
 * Claims to send (plan §2). Passes, each counting only new slots against
 * the cap and never splitting a group:
 * 1. anchors: complete groups (a paired plan claim plus its law claim),
 *    round-robin by chosen theme, in id order within a theme;
 * 2. depth: unpaired plan claims on a chosen theme, then other on-theme
 *    claims, that fit the mode;
 * 3. context: up to 3 other general non-plan claims.
 * A paired plan claim whose law isn't in `claims` is never selected.
 * Standard mode sends general claims; deep adds technical claims that
 * have an isp_ref, so the model never has to invent a page number.
 */
export function selectClaims(
  claims: Claim[],
  themes: string[],
  mode: Mode,
): Selection {
  const cap = SELECTION_CAP[mode];
  const sorted = [...claims].sort((a, b) => a.id.localeCompare(b.id));
  const byId = new Map(sorted.map((c) => [c.id, c]));
  const fits = (c: Claim) =>
    c.audience === "general" || (mode === "deep" && isPlanClaim(c));
  const onTheme = (c: Claim) => c.themes.some((t) => themes.includes(t));
  const lawOf = (c: Claim) => {
    const law = c.pairs_with ? byId.get(c.pairs_with) : undefined;
    return law && isLawClaim(law) && law.audience === "general"
      ? law
      : undefined;
  };

  const picked: Claim[] = [];
  const pickedIds = new Set<string>();
  const take = (group: Claim[]): boolean => {
    const fresh = group.filter((c) => !pickedIds.has(c.id));
    if (picked.length + fresh.length > cap) return false;
    for (const c of fresh) {
      picked.push(c);
      pickedIds.add(c.id);
    }
    return true;
  };

  // 1. Anchors, round-robin: each theme takes its next group in turn.
  const queues = themes.map((t) =>
    sorted.filter(
      (c) =>
        isPlanClaim(c) &&
        c.pairs_with &&
        lawOf(c) &&
        fits(c) &&
        c.themes.includes(t),
    ),
  );
  let more = true;
  while (more) {
    more = false;
    for (const q of queues) {
      while (q.length) {
        const c = q.shift()!;
        if (!pickedIds.has(c.id) && take([c, lawOf(c)!])) break;
      }
      if (q.length) more = true;
    }
  }

  // 2. Depth. Paired plan claims never enter here (fail closed).
  for (const c of sorted) {
    if (isPlanClaim(c) && !c.pairs_with && fits(c) && onTheme(c)) take([c]);
  }
  for (const c of sorted) {
    if (!isPlanClaim(c) && fits(c) && onTheme(c)) take([c]);
  }

  // 3. Context.
  let context = 0;
  for (const c of sorted) {
    if (context >= 3) break;
    if (isPlanClaim(c) || c.audience !== "general" || pickedIds.has(c.id))
      continue;
    if (take([c])) context++;
  }

  const anchorsByTheme = Object.fromEntries(
    themes.map((t) => [
      t,
      picked
        .filter((c) => isPlanClaim(c) && c.pairs_with && c.themes.includes(t))
        .map((c) => c.id),
    ]),
  );
  return { claims: picked, anchorsByTheme };
}
