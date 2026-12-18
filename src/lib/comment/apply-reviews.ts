// Pure logic behind scripts/apply-reviews.ts (docs/plans/claim-verification-ui.md,
// "Operator script"): read exports, decide what changes, edit claim blocks
// by line, and prove the result before anything is written.

import { claimHash, HASH_RE } from "./claim-hash";
import { parseClaimsYaml } from "./claims-file";
import type { Claim, ClaimReview } from "./types";
import { REVIEW_VERDICTS } from "./types";
import { effective, summarize, type ClaimSummary } from "./verify";

// ---------------------------------------------------------------- exports

export interface ReviewExport {
  environment?: string;
  reviews: ClaimReview[];
}

/** Validates one export file's shape; throws with a plain message. */
export function parseExport(v: unknown, label: string): ReviewExport {
  if (typeof v !== "object" || v === null || Array.isArray(v))
    throw new Error(`${label}: not a JSON object`);
  const o = v as Record<string, unknown>;
  if (!Array.isArray(o.reviews)) throw new Error(`${label}: no reviews array`);
  const reviews = o.reviews.map((r, i) => {
    const row = r as Record<string, unknown>;
    const bad = (why: string) => new Error(`${label}: reviews[${i}] ${why}`);
    if (typeof row !== "object" || row === null) throw bad("is not an object");
    if (typeof row.id !== "number") throw bad("has no numeric id");
    if (typeof row.claim_id !== "string") throw bad("has no claim_id");
    if (typeof row.claim_hash !== "string" || !HASH_RE.test(row.claim_hash))
      throw bad("has a bad claim_hash");
    if (typeof row.reviewer !== "string" || !row.reviewer)
      throw bad("has no reviewer");
    if (
      typeof row.verdict !== "string" ||
      !(REVIEW_VERDICTS as readonly string[]).includes(row.verdict)
    )
      throw bad("has an unknown verdict");
    if (typeof row.created_at !== "number") throw bad("has no created_at");
    return {
      id: row.id,
      claim_id: row.claim_id,
      claim_hash: row.claim_hash,
      reviewer: row.reviewer,
      verdict: row.verdict as ClaimReview["verdict"],
      notes: typeof row.notes === "string" ? row.notes : "",
      created_at: row.created_at,
    };
  });
  return {
    environment: typeof o.environment === "string" ? o.environment : undefined,
    reviews,
  };
}

/** Rows from several exports, deduplicated by (environment, id). */
export function mergeExports(
  exports: { label: string; data: ReviewExport }[],
): ClaimReview[] {
  const rows = new Map<string, ClaimReview>();
  for (const { label, data } of exports) {
    for (const r of data.reviews)
      rows.set(`${data.environment ?? label}\u0000${r.id}`, r);
  }
  return [...rows.values()];
}

// ---------------------------------------------------------------- decisions

export interface ApplyPlan {
  summary: Map<string, ClaimSummary>;
  promote: Claim[];
  demote: Claim[];
  /** Verified in YAML, review_hash no longer matches: build failure, fix by hand. */
  edited: Claim[];
  /** Verified in YAML, no verdicts at the current hash in these exports. */
  noVerdicts: Claim[];
  /** Has verdicts but does not qualify yet. */
  notYet: Claim[];
  /** Qualifies, but its law partner will not be verified after this pass (claims.ts rule 4). */
  blockedByLaw: Claim[];
}

export function planApply(
  bank: readonly Claim[],
  reviews: readonly ClaimReview[],
  minVerified: number,
): ApplyPlan {
  const eff = effective(reviews);
  const summary = summarize(bank, eff, minVerified);
  const plan: ApplyPlan = {
    summary,
    promote: [],
    demote: [],
    edited: [],
    noVerdicts: [],
    notYet: [],
    blockedByLaw: [],
  };
  for (const c of bank) {
    const s = summary.get(c.id)!;
    if (c.status === "verified") {
      if (c.review_hash !== claimHash(c)) plan.edited.push(c);
      else if (!s.hasVerdicts) plan.noVerdicts.push(c);
      else if (!s.qualifies) plan.demote.push(c);
    } else if (s.qualifies) {
      plan.promote.push(c);
    } else if (s.hasVerdicts) {
      plan.notYet.push(c);
    }
  }

  // Rule 4 in claims.ts: a verified plan claim pairs only with a verified
  // law claim. Iterate to a fixpoint: a promotion whose law will not be
  // verified is held back; a verified plan claim whose law is demoted is
  // demoted with it.
  const demoted = new Set(plan.demote.map((c) => c.id));
  const promoted = new Set(plan.promote.map((c) => c.id));
  const verifiedAfter = (id: string): boolean => {
    const c = bank.find((x) => x.id === id);
    if (!c) return false;
    if (promoted.has(id)) return true;
    return c.status === "verified" && !demoted.has(id);
  };
  for (let changed = true; changed; ) {
    changed = false;
    for (const c of bank) {
      if (!c.pairs_with) continue;
      if (promoted.has(c.id) && !verifiedAfter(c.pairs_with)) {
        promoted.delete(c.id);
        plan.promote = plan.promote.filter((x) => x.id !== c.id);
        plan.blockedByLaw.push(c);
        changed = true;
      } else if (
        c.status === "verified" &&
        !demoted.has(c.id) &&
        !plan.edited.includes(c) &&
        !verifiedAfter(c.pairs_with)
      ) {
        demoted.add(c.id);
        plan.demote.push(c);
        plan.noVerdicts = plan.noVerdicts.filter((x) => x.id !== c.id);
        changed = true;
      }
    }
  }
  return plan;
}

// ---------------------------------------------------------------- line edits

export interface ClaimUpdate {
  id: string;
  status?: Claim["status"];
  last_reviewed?: string;
  /** undefined = leave alone; null = remove the line. */
  review_hash?: string | null;
}

interface Block {
  id: string;
  start: number;
  end: number; // exclusive
}

const SIMPLE_KEYS = ["status", "last_reviewed", "review_hash"] as const;
type SimpleKey = (typeof SIMPLE_KEYS)[number];

function blocksOf(lines: readonly string[]): Block[] {
  const out: Block[] = [];
  lines.forEach((l, i) => {
    const m = /^- id:\s*(\S+)\s*$/.exec(l);
    if (m) out.push({ id: m[1]!, start: i, end: lines.length });
  });
  out.forEach((b, i) => {
    if (out[i + 1]) b.end = out[i + 1]!.start;
  });
  return out;
}

/**
 * Every block must carry the three keys, when present, as single-line
 * scalars at two-space indent. Returns the first problem, or null.
 */
export function layoutProblem(text: string): string | null {
  const lines = text.split("\n");
  for (const b of blocksOf(lines)) {
    for (const key of SIMPLE_KEYS) {
      const hits = lines
        .slice(b.start, b.end)
        .filter((l) => l.startsWith(`  ${key}:`));
      if (hits.length > 1) return `Claim ${b.id} has ${key} more than once.`;
      // A plain scalar on one line; `|` and `>` start multi-line blocks.
      if (hits.length && !/^  \w+: [^|>\s][^\n]*$/.test(hits[0]!))
        return `Claim ${b.id}: ${key} is not a single-line value; edit it by hand.`;
    }
  }
  return null;
}

/** Set, insert or remove one `  key: value` line inside a block (in place). */
function setKey(
  lines: string[],
  b: Block,
  key: SimpleKey,
  value: string | null,
): void {
  const re = new RegExp(`^  ${key}:`);
  const at = lines.slice(b.start, b.end).findIndex((l) => re.test(l));
  if (at >= 0) {
    if (value === null) {
      lines.splice(b.start + at, 1);
      b.end -= 1;
    } else {
      lines[b.start + at] = `  ${key}: ${value}`;
    }
    return;
  }
  if (value === null) return;
  // Insert after last_reviewed, else after status, else at the block's end
  // (before any blank line that separates it from the next block).
  const body = lines.slice(b.start, b.end);
  let anchor = body.findIndex((l) => /^  last_reviewed:/.test(l));
  if (anchor < 0) anchor = body.findIndex((l) => /^  status:/.test(l));
  let pos: number;
  if (anchor >= 0) {
    pos = b.start + anchor + 1;
  } else {
    pos = b.end;
    while (pos > b.start + 1 && lines[pos - 1]!.trim() === "") pos--;
  }
  lines.splice(pos, 0, `  ${key}: ${value}`);
  b.end += 1;
}

/**
 * Applies the updates to the YAML text. Blocks are located afresh for each
 * update, so earlier insertions never leave later offsets stale. Unknown
 * ids throw.
 */
export function applyUpdates(
  text: string,
  updates: readonly ClaimUpdate[],
): string {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  for (const u of updates) {
    const b = blocksOf(lines).find((x) => x.id === u.id);
    if (!b) throw new Error(`No claim block for ${u.id}`);
    if (u.status !== undefined) setKey(lines, b, "status", u.status);
    if (u.last_reviewed !== undefined)
      setKey(lines, b, "last_reviewed", u.last_reviewed);
    if (u.review_hash !== undefined)
      setKey(lines, b, "review_hash", u.review_hash);
  }
  return lines.join("\n");
}

/**
 * Parses the edited text and checks that every claim equals the original
 * except for exactly the intended changes on exactly the intended claims.
 * Throws with a plain message; returns the parsed bank on success.
 */
export function proveUpdates(
  before: readonly Claim[],
  afterText: string,
  updates: readonly ClaimUpdate[],
  themeIds: readonly string[],
): Claim[] {
  const after = parseClaimsYaml(afterText, themeIds, {
    onWarning: () => undefined,
  });
  if (after.length !== before.length)
    throw new Error("Claim count changed; aborting.");
  const byId = new Map(updates.map((u) => [u.id, u]));
  for (let i = 0; i < before.length; i++) {
    const a = before[i]!;
    const b = after[i]!;
    if (a.id !== b.id)
      throw new Error(`Claim order changed at ${a.id}; aborting.`);
    const u = byId.get(a.id);
    const expected: Claim = { ...a };
    if (u) {
      if (u.status !== undefined) expected.status = u.status;
      if (u.last_reviewed !== undefined)
        expected.last_reviewed = u.last_reviewed;
      if (u.review_hash === null) delete expected.review_hash;
      else if (u.review_hash !== undefined)
        expected.review_hash = u.review_hash;
    }
    if (JSON.stringify(expected) !== JSON.stringify(b)) {
      throw new Error(
        u
          ? `Claim ${a.id} did not end up as intended; aborting.`
          : `Claim ${a.id} changed but was not meant to; aborting.`,
      );
    }
  }
  return after;
}

/** The updates a plan implies, dated `today`. */
export function updatesFor(plan: ApplyPlan, today: string): ClaimUpdate[] {
  return [
    ...plan.promote.map((c) => ({
      id: c.id,
      status: "verified" as const,
      last_reviewed: today,
      review_hash: claimHash(c),
    })),
    ...plan.demote.map((c) => ({
      id: c.id,
      status: "draft" as const,
      last_reviewed: today,
      review_hash: null,
    })),
  ];
}
