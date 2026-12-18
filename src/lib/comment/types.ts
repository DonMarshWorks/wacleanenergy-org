// Shared types for the comment assistant. See docs/plans/comment-tool.md.

export type Mode = "standard" | "deep";
export type Audience = "general" | "technical";
export type ClaimMode = "verified" | "preview";
export type EnvKind = "production" | "preview" | "development";

export interface Claim {
  id: string;
  themes: string[];
  audience: Audience;
  claim: string;
  source: string;
  source_url?: string;
  numbers: string[];
  suggested_ask: string;
  legal_hook?: string;
  confidence: "high" | "medium";
  status: "draft" | "verified";
  last_reviewed: string;
  isp_ref?: string;
  /** Plan claims only: the one law claim this plan item is paired with. */
  pairs_with?: string;
  /**
   * claimHash() of the claim as it stood when it was verified. Written by
   * scripts/apply-reviews.ts; required on every verified claim, and the
   * build fails if the claim was edited since (see claims.ts).
   */
  review_hash?: string;
}

// ---------------------------------------------------------------- verification

export const REVIEW_VERDICTS = [
  "verified",
  "needs_change",
  "cannot_verify",
] as const;
export type ReviewVerdict = (typeof REVIEW_VERDICTS)[number];

/** One row of claim_review: a volunteer's verdict on one version of a claim. */
export interface ClaimReview {
  id: number;
  claim_id: string;
  claim_hash: string;
  reviewer: string;
  verdict: ReviewVerdict;
  notes: string;
  created_at: number;
}

/** One row of claim_sample: the example paragraph for one version of a claim. */
export interface ClaimSample {
  claim_id: string;
  fingerprint: string;
  body: string;
  flags: Flag[];
  cents: number;
  created_at: number;
}

export const CUSTOMER_TYPES = [
  "electric",
  "gas",
  "both",
  "not a PSE customer",
  "not sure",
] as const;
export const HOME_TYPES = ["rent", "own", "other"] as const;
export const HEATING_TYPES = [
  "gas",
  "heat pump",
  "electric resistance",
  "other",
  "not sure",
] as const;
export const EXPERIENCES = [
  "outages",
  "bill shock",
  "efficiency or heat-pump upgrade",
  "health concerns",
  "other",
] as const;

export interface Interview {
  name: string;
  city: string;
  customer?: (typeof CUSTOMER_TYPES)[number];
  home?: (typeof HOME_TYPES)[number];
  heating?: (typeof HEATING_TYPES)[number];
  work?: string;
  experiences: (typeof EXPERIENCES)[number][];
  experienceDetails?: string;
  concerns: string;
  themes: string[];
  deep: boolean;
}

export type FlagKind = "figure" | "citation" | "pairing" | "legal";

/**
 * Something in a letter for the person to check. `figure` flags are numbers
 * we couldn't match; the others come from plan-check.ts. `blocking` is set
 * only by the checker that made the flag; nothing downstream reclassifies it.
 */
export interface Flag {
  kind: FlagKind;
  blocking: boolean;
  /** The matched text (a number, a citation, a phrase, or a short label). */
  figure: string;
  context: string;
  /** Deep drafts' per-theme pairing flag: the theme id with no plan item. */
  theme?: string;
}

/** What the browser shows in "Facts used in your letter". */
export interface ClaimUsed {
  id: string;
  claim: string;
  source: string;
  source_url?: string;
}

export interface Usage {
  input_tokens: number;
  output_tokens: number;
}

/** Browser-reported events (closed list); bit = index. */
export const BROWSER_EVENTS = [
  "send_email_app",
  "send_gmail",
  "send_outlook",
  "send_copy",
  "copy_failed",
  "finished",
] as const;
export type BrowserEvent = (typeof BROWSER_EVENTS)[number];

/** Result line of /draft and /revise. */
export interface DraftResult {
  draftId: string;
  letterText: string;
  claimsUsed: ClaimUsed[];
  flags: Flag[];
  words: number;
  maxWords: number;
  overLimit: boolean;
  mode: Mode;
  preview: boolean;
}
