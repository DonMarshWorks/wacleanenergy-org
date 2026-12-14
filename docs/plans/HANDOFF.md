# Implementation Hand-off

**Last updated:** 2026-12-11 (WCEC Comment Assistant, branch `comment-tool`)

**Outgoing session:** built the **WCEC Comment Assistant** for PSE's
2027 Draft ISP (Don's brief) through the 7-stage workflow, Stages 1–5.

- People answer a short interview at `/comment`. The server asks
  Claude (`claude-sonnet-5-5`) for a draft letter that uses only facts
  from a curated claim bank.
- The person reviews and edits it, then sends it from their own email
  to isp@pse.com, CC comments@utc.wa.gov.
- It is **not deployed and not launched**: D1 ids are placeholders, and
  all 20 claims are PLACEHOLDER drafts.
- The full design, review log and deviations are in
  [`comment-tool.md`](comment-tool.md).

---

## Shipped this session (WCEC Comment Assistant)

Branch `comment-tool`. Commit pending Don's approval (Stage 6).

- **Endpoints:** `/api/comment/draft`, `/revise`, `/event`, `/stats`.
  - These are the only on-demand routes; the rest of the site stays
    static.
  - `@astrojs/cloudflare` 12 adapter with D1 binding `COMMENT_DB`;
    schema in `migrations/0001_comment_tool.sql`.
- **Abuse and spend controls:**
  - Turnstile on draft;
  - 5 requests per hour per IP (HMAC-hashed, hourly key);
  - one revision per draft;
  - a worst-case cents ledger capped at $10/day and $40 per campaign,
    reserved before every call;
  - a kill switch.
- **Fail-closed environment guards:** an unknown environment counts as
  production, which requires `launched`, verified claims and all
  secrets.
- **Integrity controls:**
  - the model never sees the name;
  - facts come only from the bank;
  - a figure checker flags any number not in the bank or the person's
    own answers;
  - a disclosure line, on by default and removable;
  - the person sends the letter themselves.
- **Page and client:** `src/pages/comment.astro` +
  `src/scripts/comment-tool.ts`.
  - Five steps, with state kept in sessionStorage.
  - Copy + open email (mailto / Gmail / Outlook), with clipboard
    fallbacks.
  - noindex, and excluded from the sitemap until launch.
- **Content and config:**
  - `src/comment-tool/settings.ts`: docket, addresses, limits, budget,
    themes;
  - `claims.yaml`: 20 PLACEHOLDER claims, validated at build;
  - `system-prompt.md` and `revise-prompt.md`.
- **Docs for Don:** in `docs/comment-tool/`.
  - `volunteer-guide.md`
  - `deployment.md`: env vars, secrets, spend caps, rate limits,
    launch, rollback.
  - `email-client-test-matrix.md`
  - `samples/`: 21 persona letters, including 3 adversarial ones, plus
    `REVIEW.md`. About 1¢ per letter actual.
- **Samples harness:** `npm run samples`, using the real API with the
  key from `.dev.vars`. It costs about 25¢ a run and is not part of
  `npm test`.

### Earlier, not recorded in a handoff

Committed between June and December without a handoff refresh. See
`git log`: NewsArticle JSON-LD, and a series of revisions to the PSE
2027 ISP news post and its PDFs.

## Previous session (2026-06-03)

### In repo

- **News: PSE 2027 ISP response, featured in home-page callout**
  (`d4f3cf3`). New news post
  `src/content/news/2026-06-pse-2027-isp-response.md` summarising the
  policy briefing in seven bullets (with slide citations to PSE's
  RPAG deck) and linking to
  `public/news-assets/2026-06-pse-2027-isp-response.pdf`. New
  `<HomeFeature>` component in `src/components/HomeFeature.astro` —
  a reusable bordered card with brand-color border, uppercase
  eyebrow, brand-dark title, ink body, and a brand-color "→" link.
  The home page references the new post via the component, placed
  between the `post-body <Content />` and the three CTA buttons.
  Outcome status: pending. PSE's draft ISP is expected in December
  2026.
- **VS Code: add F5 debug config for Astro dev + Chrome**
  (`6f93ad5`). Five files under `.vscode/`: `launch.json`,
  `tasks.json`, `extensions.json`, `cleanup_servers.bat`,
  `wait_for_server.bat`. The compound launches Astro as a Node
  debug session (the "real terminator" that VS Code recognises for
  `postDebugTask`) plus Chrome with a port-poll preLaunchTask.
  `stopAll: true` makes the Stop button terminate both. The `.bat`
  helpers handle port-4321 kill and ready-detect via PowerShell
  invoked through `cmd.exe`, side-stepping Git Bash automation-shell
  quirks.

### Outside repo

- **Same VS Code debug setup added to `~/claude-cf-kit`** (the kit),
  with `CLAUDE.md` updated: mention in "Common commands", an
  optional rename step added to "Setting up a new project from this
  kit", and the `.vscode/` directory noted in the Repo layout block.
  Generic compound label `⭐ Debug site` so kit users don't have to
  rename on fork. Pushed: `660c403..6b989a7` on main.
- **Same VS Code debug setup added to `~/TwineLine.ai`** (also an
  Astro/Cloudflare-Pages project). Replaces the older Chrome-only
  compound that didn't reliably stop the dev server. Pushed:
  `56cdbbb..65ce3b7` on the `preview` branch.

## Quality gates

- `astro check` reports 0 errors, 0 warnings, 0 hints. **111 Vitest
  tests** pass, including D1 integration through `getPlatformProxy`.
- `npm run build` succeeds. `/comment` is built static and kept out of
  the sitemap.
- **Stage 5 review:** two rounds, converged.
- **Browser check still owed:** the fixed session restore and the
  email links have not been tried in a real browser yet. They are on
  the test matrix for the preview deploy.

## Cumulative state

### Stack (unchanged from previous session)

- **Domain:** `wacleanenergy.org`, registered at **Cloudflare
  Registrar**, expires 2027-12-18. Lock on, auto-renew on, WHOIS
  privacy on.
- **DNS:** Cloudflare zone, nameservers
  `benedict.ns.cloudflare.com` / `sonia.ns.cloudflare.com`. DNSSEC
  live (DS at PIR; `AD: true` on validating resolvers).
- **Web:** Cloudflare Pages project `wacleanenergy-org`,
  auto-deploys from `main`. Apex + `www` serve the Astro site over
  HTTPS with HSTS. `*.pages.dev` preview URL also remains.
- **Email:** Zoho Mail Lite, single mailbox
  `info@wacleanenergy.org`. SPF is Zoho-only
  (`v=spf1 include:zohomail.com ~all`). DKIM signed by Zoho via
  `zmail._domainkey`. DMARC `p=none` with
  `rua=mailto:info@wacleanenergy.org`.
- **Analytics:** Cloudflare Web Analytics enabled for the Pages
  project; CSP allows the beacon (see `public/_headers`).
- **Search indexing:** Submitted to Google Search Console (Domain
  property, DNS-TXT verified) and Bing Webmaster Tools (URL prefix,
  XML-file verified). Both report sitemap status "Success".
- **Cost (annual):** ~$22 = $10.13 Cloudflare Registrar + $12 Zoho
  Mail Lite.
- **All accounts** (GitHub, Cloudflare, Zoho) personal to Don Marsh
  (`don.m.marsh@gmail.com`) — single-operator stack.

### Developer tooling (new this session)

- **VS Code F5 debug.** Run & Debug → "⭐ Debug WCEC site" launches
  Astro and Chrome together; Chrome attaches with DevTools auto-open
  and source maps mapped back to `src/`. The Stop button terminates
  both via the compound's `stopAll: true`, and a postDebugTask kills
  any leftover on port 4321 as a safety net. The next F5 also
  pre-cleans the port. Chrome's user-data dir at
  `.vscode/chrome-debug-profile/` is gitignored. See
  `.vscode/launch.json` + `tasks.json`.

### Site

- Brand-themed Astro 5 static site: home (with the inline emissions
  chart, the dawn-sun header motif, and now a "what we're working
  on" HomeFeature callout above the CTAs), /who-we-are (chair photo
  + CTA), /what-we-do (normalised partner-logo grid + CTA), /contact
  (placeholder body), /news + paginated index + RSS, 404, sitemap,
  Open Graph + Twitter meta with a real social card.
- **15 real news posts** (Sep 2021 – Jun 2026), each linking to the
  source PDF in `public/news-assets/`. 13 of 15 carry an advocacy
  outcome (`win` / `setback` / `mixed` / `pending`); 7 currently
  pending (including the new 2026-06 ISP response).
- **Reusable `<HomeFeature>` component** for spotlighting current
  work on the home page without restructuring layout.
- **Comment Assistant** at `/comment`, on branch `comment-tool`, not
  launched. It brings the first on-demand Worker routes (`/api/comment/*`)
  and the first D1 database. Every other route stays static.
- Fraunces serif on H1/H2 (self-hosted via Fontsource). Brand
  favicon (teal rounded square with a warm-yellow sun) and matching
  1200×630 OG image generated by `scripts/generate-og.mjs`.
- Strict security headers via `public/_headers`. AA-passing contrast
  on muted text. `aria-label` per-post on the news index's "Read
  more" links. `prefers-reduced-motion` respected.

### Accepted regressions / known limitations

- **`/contact` body** remains a placeholder pending coalition input.
- `2022-02-pse-ceip-recommendations` `pubDate` is approximate
  (`2022-02-15`) — source PDF undated.
- Brand teal / navy / ink tokens are eyedrop estimates from the
  logo; `--color-surface` nudged to `#fcfdf7`.

### Pre-existing issues (not introduced this work)

- IDE TypeScript LSP false-positive "unused" hints for Astro
  components used in templates; `astro check` is clean.
- Astro 6.3.7 is available; we're on 5.18.1. No upgrade pressure.

## Recent commits

```
b99ac1b  News: update PSE ISP summary PDF with latest revision
c763ead  News: replace PSE ISP one-page summary with new three-page version
9f56b31  News: revise PSE 2027 ISP post with summary + detailed PDFs
c3282e0  News: tune ISP post for Puget Sound Energy / long-range queries
aaef450  News: add NewsArticle JSON-LD structured data
f9e13a3  Trigger Cloudflare Pages redeploy after Git reconnection
58865a5  Handoff: refresh for PSE 2027 ISP response + VS Code F5 debug
6f93ad5  VS Code: add F5 debug config for Astro dev + Chrome
d4f3cf3  News: PSE 2027 ISP response, featured in home-page callout
```

(The comment-assistant commit lands on top, on branch `comment-tool`.)

## Incoming session options

### Comment Assistant: next steps, in order

1. **Cloudflare setup** (`docs/comment-tool/deployment.md`). Steps 1–3
   were done on 2026-12-14: D1 databases with tables and preview caps,
   the Turnstile widget and site key, and all secrets for production
   and preview. Still to do, both by Don:
   - turn on Cloudflare Access for previews. This must happen **before**
     the commit with the real D1 ids is pushed, because Pages builds the
     branch preview automatically;
   - set an Anthropic spend limit.
2. **Deploy a preview** of the `comment-tool` branch.
   - Run `docs/comment-tool/email-client-test-matrix.md` on real phones
     and desktops, including reload or app-switch survival.
   - Send the preview link to Don and volunteers.
3. **Claim bank.** The 20 PLACEHOLDERs have been replaced by 14 draft
   starter claims from Washington statutes (CETA, RCW 70A.45.020,
   RCW 80.86.020). Check each against its cited RCW page, then set
   `status: verified`. Add ISP-specific and technical claims (with
   `isp_ref`) once the draft ISP is published. Rerun `npm run samples`
   against them.
4. **Launch:**
   - set `settings.launched = true` (the Turnstile site key is already
     set);
   - add a WAF rate rule;
   - merge to `main`.
   - The comment deadline is set to 2027-01-18, so confirm it against
     PSE's notice.
5. Deferred review items are in `comment-tool.md` → Review log →
   Stage 5.

### Watchpoints (date-bound)

- **PSE 2027 ISP comment window.** Comments close around 2027-01-18
  (`settings.commentDeadline`). After it closes, turn
  generation off. Either set the `generation_enabled` control row to
  `'0'` (`deployment.md` §7) or set `launched` back to false. Then
  update the ISP news post's outcome.
- **DMARC tightening (4.5 step 2).** Watch the `info@` mailbox for
  aggregate (`rua`) reports over a 1–2 week window; once Zoho-aligned
  sources are confirmed, step `p=none` → `p=quarantine`; observe
  another 1–2 weeks; then `p=reject`. Optional: Postmark or dmarcian
  for parsed reports.
- **Titan zombie account.** Titan warned (2026-05-24) it would
  auto-assign admin on 2026-06-15 if none is set. Check whether that
  fired, what (if anything) Titan did, and whether the housekeeping
  notices have stopped. If still active, reply to Titan asking them
  to close the orphan and set a Zoho filter on Titan correspondence.

### Content

- **`/contact` body** — replace the placeholder in
  `src/content/pages/contact.md` once the coalition decides what it
  should say.
- **Update outcomes on existing news posts** as results land. Pending
  posts can move to `win` / `setback` / `mixed` with the real outcome
  text and an optional `date`. Currently 7 pending.
- **Add new news posts** as filings happen — established pattern:
  kebab-case slug; frontmatter `title`, `pubDate`, `description`,
  optional `tags`; body of intro paragraph + 5–7 bullet main points
  with source attributions + `<a target="_blank"
  rel="noopener">Read the full document (PDF)</a>` link to a PDF in
  `public/news-assets/`; optional `outcome:` block.
- **Swap the home-page `<HomeFeature>`** when the spotlight item
  changes — one element in `src/pages/index.astro`, five props.

### Post-launch hardening / ops

- **Watch GSC / Bing reports.** No action needed soon — both set up
  and the sitemap was accepted. Worth opening GSC's *Performance*
  and *Indexing > Pages* views after a week or two; same with Bing's
  *Search Performance* and *Site Explorer*. If anything important is
  excluded, GSC's *URL Inspection* tool will say why.
- **Optional DKIM upgrade to 2048-bit.** Zoho default is 1024-bit;
  mail-tester accepts it but a stronger key is best practice.
  Regenerate in Zoho Mail Admin → Domains → DKIM and update the
  `zmail._domainkey` TXT in Cloudflare. ~10 min total.

### Longer-term

- **Transfer GitHub + Cloudflare + Zoho to coalition-controlled
  accounts.** All three currently personal — continuity risk.
- **Designated successor.** Document where the password manager and
  recovery codes live, and who could be granted access in an
  emergency.
