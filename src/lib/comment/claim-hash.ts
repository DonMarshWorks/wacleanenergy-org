// Hashes that tie a verdict, and a cached example paragraph, to the exact
// claim text they were made for (docs/plans/claim-verification-ui.md,
// "Storage"). Both hash JSON.stringify of a fixed-order ARRAY: no object
// key order to differ between the Worker and Node, arrays stay arrays,
// missing optionals become null, so the encoding is injective.
//
// node:crypto is synchronous, which the content-collection parser needs,
// and is available on the Worker through the nodejs_compat flag.

import { createHash } from "node:crypto";
import type { Claim } from "./types";

/**
 * Bump whenever the synthetic person (verify-person.json), the prompts, the
 * model, or the letter composer changes, so cached example paragraphs are
 * regenerated. Date plus a letter.
 */
export const SAMPLE_RECIPE = "2026-12-17-a";

/**
 * Every claim field a reviewer judges or the model sees, in hash order.
 * verify.test.ts checks this equals the schema's keys minus the three
 * bookkeeping fields, so a new field cannot be left out by accident.
 */
export const HASHED_FIELDS = [
  "id",
  "themes",
  "audience",
  "claim",
  "source",
  "source_url",
  "numbers",
  "suggested_ask",
  "legal_hook",
  "isp_ref",
  "pairs_with",
  "confidence",
] as const satisfies readonly (keyof Claim)[];

/** Bookkeeping fields the hash must ignore. */
export const UNHASHED_FIELDS = [
  "status",
  "last_reviewed",
  "review_hash",
] as const satisfies readonly (keyof Claim)[];

export function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

export function claimHash(c: Claim): string {
  return sha256Hex(JSON.stringify(HASHED_FIELDS.map((k) => c[k] ?? null)));
}

/** Identifies one example paragraph: the claim, its partner (if any), the recipe. */
export function sampleFingerprint(
  claim: Claim,
  partner: Claim | undefined,
  recipe: string = SAMPLE_RECIPE,
): string {
  return sha256Hex(
    JSON.stringify([
      claimHash(claim),
      partner ? claimHash(partner) : null,
      recipe,
    ]),
  );
}

export const HASH_RE = /^[0-9a-f]{64}$/;
