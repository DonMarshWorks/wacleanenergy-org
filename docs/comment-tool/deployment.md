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

**Status (2026-12-14):** steps 1–3 are done. Both databases exist with
their tables, and their ids are in `wrangler.jsonc`. The preview caps
are set. The Turnstile widget is created and its site key is in
`settings.ts`. All four secrets are set for production and preview.
The stats tokens are kept as comment lines in the local, gitignored
`.dev.vars`. Steps 4 and 5 remain, and step 4 must be done before
these ids are pushed.

## 1. Create the databases (required before any deploy of this branch)

These commands are kept for reference, or for rebuilding the
databases.

```bash
npx wrangler d1 create wcec-comment-tool
npx wrangler d1 create wcec-comment-tool-preview
```

Copy each printed `database_id` into `wrangler.jsonc` (top-level
`d1_databases` = production, `env.preview.d1_databases` = preview), then
create the tables:

```bash
npx wrangler d1 migrations apply wcec-comment-tool --remote
npx wrangler d1 migrations apply wcec-comment-tool-preview --remote --env preview
```

(Commands that name the preview database need `--env preview`. That
database is declared only under `env.preview`.)

Give the preview database lower caps ($1/day, $5 total):

```bash
npx wrangler d1 execute wcec-comment-tool-preview --remote --env preview --command "INSERT OR REPLACE INTO control VALUES ('daily_cap_cents','100'),('campaign_cap_cents','500')"
```

Because the project now has `wrangler.jsonc`, bindings and plain
variables are managed in that file, not in the dashboard (the dashboard
shows them read-only).

## 2. Turnstile (bot check)

1. Create the widget, either in the dashboard (**Turnstile** → **Add
   widget**) or from the command line:
   `npx wrangler turnstile widget create "WCEC comment assistant" --domain wacleanenergy.org --domain www.wacleanenergy.org --domain wacleanenergy-org.pages.dev --mode managed --json`
2. Use the name `WCEC comment assistant` and the three hostnames above,
   with widget mode **Managed**. Subdomains are covered, so preview URLs
   work too.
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

Preview: run the same four commands with `--env preview` added. To set
all four at once from a JSON file, use `npx wrangler pages secret bulk
<file> --project-name wacleanenergy-org [--env preview]`, then delete
the file. To check which secrets are set, without showing their values,
run `npx wrangler pages secret list --project-name wacleanenergy-org
[--env preview]`.

- `RATE_LIMIT_SECRET`, `STATS_TOKEN`: any long random strings, e.g.
  from `openssl rand -hex 32`. Use different values for preview and
  production.
- `TURNSTILE_SECRET_KEY`: the real secret from step 2. The server
  **refuses Cloudflare's test secrets everywhere except local
  development.**
- `ANTHROPIC_API_KEY`: see step 5. Optionally use a separate key for
  preview.

To use `/stats`, copy the token from the commented
`PRODUCTION_STATS_TOKEN` or `PREVIEW_STATS_TOKEN` line in your local
`.dev.vars`.

`ENVIRONMENT` and `CLAIM_MODE` are plain variables already set in
`wrangler.jsonc`. If `ENVIRONMENT` were ever missing, the server treats
it as production (fail safe).

## 4. Lock down preview deployments (required)

Preview deployments use draft claims and a real API key, so they must
not be public: Workers & Pages → `wacleanenergy-org` → **Settings →
General → Preview access → Restrict previews** (older dashboards
called it "Access policy → Enable") (Cloudflare
Access is free for small teams). Add the volunteers who test claims.
Check by opening a preview URL in a private window: you should get a
Cloudflare Access login.

The project deploys by direct upload, so a branch preview exists only
after you upload one. From the branch:

```bash
npm run build && npx wrangler pages deploy dist/ --project-name wacleanenergy-org --branch comment-tool
```

The output prints the alias, `https://comment-tool.wacleanenergy-org.pages.dev`.
Chrome may block that hostname with a "Did you mean wacleanenergy.org?"
page because it embeds the real domain; click the small **Ignore** link
(the big button goes to the real site), or use Edge or Firefox.

## 4b. Claim verification page (`/verify`)

The verification page and its `/api/verify/*` endpoints
([`docs/plans/claim-verification-ui.md`](../plans/claim-verification-ui.md))
answer 404 unless the request carries a Cloudflare Access JWT for an
email on the reviewer list. Setup, once per environment:

1. **Apply the migration** that adds the `claim_review` and
   `claim_sample` tables (same commands as step 1):

   ```bash
   npx wrangler d1 migrations apply wcec-comment-tool-preview --remote --env preview
   npx wrangler d1 migrations apply wcec-comment-tool --remote
   ```

2. **Find the Access application's AUD tag.** Zero Trust → Access
   controls → Applications → the application that covers the hostname
   serving `/verify` → Edit → **Additional settings** → Application
   Audience (AUD) Tag. For previews that is the application the Pages
   "restrict previews" toggle created (step 4). For production, after
   the merge, create a self-hosted application with destinations
   `wacleanenergy.org/verify*` and `wacleanenergy.org/api/verify*` and a
   policy allowing the volunteers' emails.
3. **Set the variables** as Pages secrets (they are not sensitive, but
   secrets keep them out of the repo and per environment):

   ```bash
   npx wrangler pages secret put ACCESS_TEAM_DOMAIN --project-name wacleanenergy-org --env preview   # e.g. wcec.cloudflareaccess.com
   npx wrangler pages secret put ACCESS_AUD --project-name wacleanenergy-org --env preview
   npx wrangler pages secret put ACCESS_REVIEWER_EMAILS --project-name wacleanenergy-org --env preview   # comma-separated
   npx wrangler pages secret put ACCESS_OPERATOR_EMAILS --project-name wacleanenergy-org --env preview   # who may export
   ```

   Repeat without `--env preview` for production. `ACCESS_DEV_EMAIL` in
   `.dev.vars` lets `astro dev` act as that reviewer (it must be on the
   reviewer list); it is ignored outside development.

4. **Add the volunteers** to the Access policy (step 4) **and** to
   `ACCESS_REVIEWER_EMAILS`. Both are needed: the policy lets them log
   in, the list lets them review.
5. **Smoke test**: `/verify` in a private window shows the Access login;
   signed in as a listed reviewer it shows a claim; signed in as an
   account member who is not listed it shows a 404.

No Cache Rule may cover `/verify` or `/api/verify/*`; the responses set
`Cache-Control: no-store` themselves.

## 5. Anthropic spending limits (second, independent ceiling)

Already done: a dedicated **WCEC** workspace in the Anthropic Console
with its own API key.

To do:

- Console → **Settings → Workspaces → WCEC → Limits**: set a monthly
  **spend limit**, e.g. **$20**. Also set an organization-wide limit if
  you don't have one. When the limit is hit, the tool says it's
  temporarily unavailable.
- Console → **Settings → Privacy**: confirm the Development Partner
  Program shows **Join** (you have _not_ opted in), so the page's
  privacy statement stays true: Anthropic doesn't train on this data
  and deletes it within 30 days.

## 6. Rate limits and caps

| Control                            | Value          | Where                                                     |
| ---------------------------------- | -------------- | --------------------------------------------------------- |
| Drafts + revisions per IP per hour | 5              | `settings.ts` → `limits.requestsPerIpPerHour`             |
| Revisions per draft                | 1              | built in                                                  |
| Daily cap (worst-case cents)       | 1,000 = $10    | `settings.ts` → `budget.dailyCapCents`, or live via D1    |
| Campaign cap (worst-case cents)    | 4,000 = $40    | `settings.ts` → `budget.campaignCapCents`, or live via D1 |
| Anthropic workspace limit          | e.g. $20/month | Anthropic Console                                         |
| Edge flood protection              | see below      | Cloudflare WAF                                            |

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

**Pull verification verdicts into `claims.yaml`.** Signed in as an
operator, save `https://<host>/api/verify/export` as a file (the browser
sends the Access cookie; `curl` would need a service token), then:

```bash
npm run reviews:apply -- --from preview-export.json            # report only
npm run reviews:apply -- --from preview-export.json --write    # mark qualifying claims verified, demote objected ones
npm test && git diff src/comment-tool/claims.yaml              # then commit
```

Pull a fresh export before each apply. Give `--from` twice to merge the
preview and production exports while both hold verdicts; `--min 1`
while Don is the only reviewer; `--rehash <id>` after a trivial edit to
a verified claim. When the preview period ends, copy the preview
history into production once:

```bash
npx wrangler d1 export wcec-comment-tool-preview --remote --env preview --table claim_review --output claim_review.sql
npx wrangler d1 execute wcec-comment-tool --remote --file claim_review.sql
```

**Delete a review row** (a volunteer pasted something they should not
have): find its `id` in the export, then
`npx wrangler d1 execute <db> --remote [--env preview] --command "DELETE FROM claim_review WHERE id = <id>"`.

**Purge expired rate-limit and revision rows** (also done automatically):

```bash
npx wrangler d1 execute wcec-comment-tool --remote --command "DELETE FROM rate_limit WHERE expires_at <= unixepoch()*1000; DELETE FROM draft_token WHERE expires_at <= unixepoch()*1000"
```

## 8. Logging

The Function logs one line per request: route, outcome, category (e.g.
`{"route":"draft","outcome":"ok","detail":"flags=0 words=163 anchors=2/2"}`;
a blocked draft logs `blocked:legal` or similar, the flag kinds only). It
never logs answers or letters. Don't turn on Logpush or any tracing that
captures request bodies; the privacy statement depends on it.

## 9. Launch

Follow the checklist at the end of
[`volunteer-guide.md`](volunteer-guide.md). In short: real verified
claims, settings confirmed, samples re-run and read, email test matrix
done, steps 1–6 here done, then `launched: true`.

With `launched: true`, the build also checks topic coverage: every topic
needs a verified plan claim paired with a verified law claim, or the
build fails and names the topics. A failed Pages build leaves the last
good deployment live.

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
