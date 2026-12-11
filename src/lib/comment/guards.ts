// Production safety enforced by the server, not by remembering settings.
// A missing or unknown ENVIRONMENT counts as production (fail safe).

import type { ClaimMode, EnvKind } from "./types";

export interface GuardEnv {
  ENVIRONMENT?: string;
  CLAIM_MODE?: string;
  ANTHROPIC_API_KEY?: string;
  TURNSTILE_SECRET_KEY?: string;
  RATE_LIMIT_SECRET?: string;
}

/** Cloudflare's published Turnstile test secrets (always pass / always fail / token spent). */
export const TURNSTILE_TEST_SECRETS = new Set([
  "1x0000000000000000000000000000000AA",
  "2x0000000000000000000000000000000AA",
  "3x0000000000000000000000000000000AA",
]);

export function environmentOf(env: GuardEnv): EnvKind {
  if (env.ENVIRONMENT === "development") return "development";
  if (env.ENVIRONMENT === "preview") return "preview";
  return "production";
}

export type GuardResult =
  | {
      ok: true;
      kind: EnvKind;
      claimMode: ClaimMode;
      secrets: { anthropic: string; turnstile: string; rateLimit: string };
    }
  | { ok: false; status: 503; code: "not_open" | "misconfigured"; log: string };

/** Checks that need no database. Run first in every paid endpoint. */
export function checkEnvironment(
  env: GuardEnv,
  launched: boolean,
): GuardResult {
  const kind = environmentOf(env);
  const anthropic = env.ANTHROPIC_API_KEY;
  const turnstile = env.TURNSTILE_SECRET_KEY;
  const rateLimit = env.RATE_LIMIT_SECRET;
  if (!anthropic || !turnstile || !rateLimit) {
    return {
      ok: false,
      status: 503,
      code: "misconfigured",
      log: "missing secret",
    };
  }
  if (TURNSTILE_TEST_SECRETS.has(turnstile) && kind !== "development") {
    return {
      ok: false,
      status: 503,
      code: "misconfigured",
      log: "test turnstile secret outside development",
    };
  }
  if (kind === "production") {
    if (!launched)
      return { ok: false, status: 503, code: "not_open", log: "not launched" };
    if (
      env.CLAIM_MODE !== undefined &&
      env.CLAIM_MODE !== "" &&
      env.CLAIM_MODE !== "verified"
    ) {
      return {
        ok: false,
        status: 503,
        code: "misconfigured",
        log: "preview claims in production",
      };
    }
  }
  const claimMode: ClaimMode =
    kind !== "production" && env.CLAIM_MODE === "preview"
      ? "preview"
      : "verified";
  return {
    ok: true,
    kind,
    claimMode,
    secrets: { anthropic, turnstile, rateLimit },
  };
}
