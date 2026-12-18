/// <reference types="astro/client" />

import type { D1Database } from "@cloudflare/workers-types";

// Cloudflare bindings, vars and secrets available to on-demand routes via
// `locals.runtime.env`. Declared in wrangler.jsonc (bindings, vars) and set
// as Pages secrets / .dev.vars (secrets). See docs/comment-tool/deployment.md.
type CloudflareEnv = {
  COMMENT_DB?: D1Database;
  ENVIRONMENT?: string;
  CLAIM_MODE?: string;
  ANTHROPIC_API_KEY?: string;
  TURNSTILE_SECRET_KEY?: string;
  RATE_LIMIT_SECRET?: string;
  STATS_TOKEN?: string;
  // Claim verification UI (docs/plans/claim-verification-ui.md).
  ACCESS_TEAM_DOMAIN?: string;
  ACCESS_AUD?: string;
  ACCESS_REVIEWER_EMAILS?: string;
  ACCESS_OPERATOR_EMAILS?: string;
  ACCESS_DEV_EMAIL?: string;
};

type Runtime = import("@astrojs/cloudflare").Runtime<CloudflareEnv>;

declare global {
  namespace App {
    interface Locals extends Runtime {}
  }
}

export {};
