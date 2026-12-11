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
};

type Runtime = import("@astrojs/cloudflare").Runtime<CloudflareEnv>;

declare global {
  namespace App {
    interface Locals extends Runtime {}
  }
}

export {};
