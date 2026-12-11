# Comment assistant — deployment notes

For Don (or whoever operates the site). These are the one-time setup
steps, the settings that control cost and abuse, and the commands for
pausing or inspecting the tool. Each step is done once, in this order.

Project slug: `wacleanenergy-org`. Run commands from the repository root
after `npx wrangler login`.

## What runs where

- `/comment` is a static page like the rest of the site.
- `/api/comment/draft`, `/revise`, `/event`, `/stats` run as a Cloudflare
  Pages Function (the only on-demand part of the site). Everything else
  stays static and doesn't use the Workers request allowance.
- Data lives in a Cloudflare **D1** database: spending ledger, rate-limit
  counters, one-use revision ids, anonymous counts. **No interview answers
  or letters are stored anywhere.**
- Letters are written by Anthropic's API (`claude-sonnet-5-5`).

## 1. Create the databases (required before any deploy of this branch)

`wrangler.jsonc` currently holds placeholder database ids. Deploys will
fail until these are replaced.

```bash
npx wrangler d1 create wcec-comment-tool
npx wrangler d1 create wcec-comment-tool-preview
```

Copy each printed `database_id` into `wrangler.jsonc` (top-level
`d1_databases` = production, `env.preview.d1_databases` = preview), then
create the tables:

```bash
npx wrangler d1 migrations apply wcec-comment-tool --remote
npx wrangler d1 migrations apply wcec-comment-tool-preview --remote
```

Give the preview database lower caps ($1/day, $5 total):

```bash
npx wrangler d1 execute wcec-comment-tool-preview --remote --command "INSERT OR REPLACE INTO control VALUES ('daily_cap_cents','100'),('campaign_cap_cents','500')"
```

Because the project now has `wrangler.jsonc`, bindings and plain
variables are managed in that file, not in the dashboard (the dashboard
shows them read-only).

## 2. Turnstile (bot check)

1. Cloudflare dashboard → **Turnstile** → **Add widget**.
2. Name `WCEC comment assistant`; hostnames `wacleanenergy.org`,
   `www.wacleanenergy.org`, `wacleanenergy-org.pages.dev`; widget mode
   **Managed**.
3. Put the **site key** in `src/comment-tool/settings.ts` →
   `turnstile.siteKey` (public; committed).
4. The **secret key** goes in as a secret (next step).

## 3. Secrets

Production (run each, paste the value when asked):

```bash
npx wrangler pages secret put ANTHROPIC_API_KEY --project-name wacleanenergy-org
npx wrangler pages secret put TURNSTILE_SECRET_KEY --project-name wacleanenergy-org
npx wrangler pages secret put RATE_LIMIT_SECRET --project-name wacleanenergy-org
npx wrangler pages secret put STATS_TOKEN --project-name wacleanenergy-org
```

Preview: set the same four in the dashboard → Workers & Pages →
`wacleanenergy-org` → **Settings → Variables and Secrets**, choosing the
**Preview** environment. (Wrangler's docs don't say how to target
preview secrets from the command line.)

- `RATE_LIMIT_SECRET`, `STATS_TOKEN`: any long random strings, e.g.
  from `openssl rand -hex 32`. Use different values for preview and
  production.
- `TURNSTILE_SECRET_KEY`: the real secret from step 2. The server
  **refuses Cloudflare's test secrets everywhere except local
  development.**
- `ANTHROPIC_API_KEY`: see step 5. Optionally use a separate key for
  preview.

`ENVIRONMENT` and `CLAIM_MODE` are plain variables already set in
`wrangler.jsonc`. If `ENVIRONMENT` were ever missing, the server treats
it as production (fail safe).

## 4. Lock down preview deployments (required)

Preview deployments use draft claims and a real API key, so they must
not be public: Workers & Pages → `wacleanenergy-org` → **Settings →
General → Access policy → Enable** for preview deployments (Cloudflare
Access is free for small teams). Add the volunteers who test claims.
Check by opening a preview URL in a private window: you should get a
Cloudflare Access login.

## 5. Anthropic spending limits (second, independent ceiling)

Already done: a dedicated **WCEC** workspace in the Anthropic Console
with its own API key.

To do:

- Console → **Settings → Workspaces → WCEC → Limits**: set a monthly
  **spend limit**, e.g. **$20**. Also set an organization-wide limit if
  you don't have one. When the limit is hit, the tool says it's
  temporarily unavailable.
- Console → **Settings → Privacy**: confirm the Development Partner
  Program shows **Join** (you have *not* opted in), so the page's
  privacy statement stays true: Anthropic doesn't train on this data
  and deletes it within 30 days.

## 6. Rate limits and caps

| Control | Value | Where |
|---|---|---|
| Drafts + revisions per IP per hour | 5 | `settings.ts` → `limits.requestsPerIpPerHour` |
| Revisions per draft | 1 | built in |
| Daily cap (worst-case cents) | 1,000 = $10 | `settings.ts` → `budget.dailyCapCents`, or live via D1 |
| Campaign cap (worst-case cents) | 4,000 = $40 | `settings.ts` → `budget.campaignCapCents`, or live via D1 |
| Anthropic workspace limit | e.g. $20/month | Anthropic Console |
| Edge flood protection | see below | Cloudflare WAF |

The caps count the **worst case** of every call before it is made (7¢
for a standard draft, 11¢ for a deep one); real spend is about an
eighth of that. The 21 sample letters cost about 22¢ in total (about 1¢
each). Expected real spend for ~100 letters with revisions: **$1–3**.
At the default caps the tool can make roughly 100 standard drafts a day
and about 450 over the campaign before refusing new ones; raise the
caps if the campaign goes well.

**Required at launch — edge rate limit:** dashboard → `wacleanenergy.org`
zone → **Security → WAF → Rate limiting rules → Create rule** (the free
plan includes one rule):
- If: URI Path starts with `/api/comment/`
- Rate: 20 requests per 10 seconds, counted by IP
- Action: Block, duration 10 seconds

This drops floods at the edge before they reach the Function. Watch
request counts under Workers & Pages → `wacleanenergy-org` → Metrics.

## 7. Day-to-day commands

**Pause the tool immediately (no redeploy):**

```bash
npx wrangler d1 execute wcec-comment-tool --remote --command "UPDATE control SET value='0' WHERE key='generation_enabled'"
```

Resume with `value='1'`. The page and the addresses stay up while
paused; only drafting stops.

**Change caps live:**

```bash
npx wrangler d1 execute wcec-comment-tool --remote --command "INSERT OR REPLACE INTO control VALUES ('daily_cap_cents','500')"
```

Remove the row to go back to `settings.ts`.

**See counts and spend:**

```bash
curl -H "Authorization: Bearer $STATS_TOKEN" https://wacleanenergy.org/api/comment/stats
```

This returns drafts (by topic, standard/deep), revisions, flagged
drafts, send clicks by method, finishes, and cents reserved against
the caps. Counts only, no text.

**Purge expired rate-limit and revision rows** (also done automatically):

```bash
npx wrangler d1 execute wcec-comment-tool --remote --command "DELETE FROM rate_limit WHERE expires_at <= unixepoch()*1000; DELETE FROM draft_token WHERE expires_at <= unixepoch()*1000"
```

## 8. Logging

The Function logs one line per request: route, outcome, category (e.g.
`{"route":"draft","outcome":"ok","detail":"flags=0 words=163"}`). It
never logs answers or letters. Don't turn on Logpush or any tracing that
captures request bodies; the privacy statement depends on it.

## 9. Launch

Follow the checklist at the end of
[`volunteer-guide.md`](volunteer-guide.md). In short: real verified
claims, settings confirmed, samples re-run and read, email test matrix
done, steps 1–6 here done, then `launched: true`.

Until `launched` is `true`, production is safe to deploy: the page is
unlisted (`noindex`, not in the sitemap) and the server refuses to
write drafts on the live site.

## 10. Rollback

- **Stop drafting:** the pause command above, or delete the
  `ANTHROPIC_API_KEY` secret.
- **Full rollback:** revert the merge (the site returns to fully
  static), then delete both D1 databases.

## Platform note

The site uses `@astrojs/cloudflare` v12, the last version that supports
Cloudflare Pages. It's fine for this campaign; a future Astro 6 upgrade
will mean moving the site from Pages to Workers.
