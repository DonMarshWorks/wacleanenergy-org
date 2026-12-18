# Implementation Hand-off

**Last updated:** 2026-12-17, evening (WCEC Comment Assistant, branch `comment-tool`)

**Outgoing session (2026-12-17, evening): claim verification UI.**

- Rewrote 24 `suggested_ask` lines from information requests into
  demands (`35d5480`).
- Planned and built the **claim verification page** (`/verify`), plan
  [`claim-verification-ui.md`](claim-verification-ui.md), four Stage 3
  rounds to convergence. Volunteers verify one claim at a time behind
  Cloudflare Access, see an example letter paragraph written by the
  real pipeline, and record a verdict plus comments. The operator pulls
  verdicts into `claims.yaml` with `npm run reviews:apply`, which also
  stamps the new `review_hash`; the build refuses a verified claim
  whose text changed since. New modules: `access.ts`, `claim-hash.ts`,
  `sha256.ts`, `verify.ts`, `verify-server.ts`; migration `0002`;
  endpoints `api/verify/{review,sample,export}`; page
  `pages/verify/index.astro`; script `scripts/apply-reviews.ts`; `tsx`
  devDependency.
- Stage 5 done (two rounds; see the plan's Status). Quality gates at
  hand-off: 293 tests, `npm run lint` clean, `astro build` clean.
- **Not yet done for `/verify`:** deployment step 4b in
  [`deployment.md`](../comment-tool/deployment.md) (apply migration
  0002 to both D1 databases, read the Access AUD tag, set the four
  `ACCESS_*` secrets, add volunteers), then the smoke test on the
  `comment-tool` preview alias. First real use: Don reviews the ten
  triage claims, exports, runs `npm run reviews:apply -- --min 1`.

**Previous session (2026-12-15 to 2026-12-17):**

- read PSE's **Draft 2027 ISP Summary** (Dec. 14) and all nine 2026
  RPAG feedback reports; findings in
  [`docs/comment-tool/isp-draft-summary-findings.md`](../comment-tool/isp-draft-summary-findings.md),
  sections A-M (L: the storage-led reference case was never re-run;
  M: what RPAG asked for versus what the Draft contains);
- published two news posts from `main` (also committed on this
  branch): the public critique
  (`2026-12-pse-draft-isp-critique.md`, featured on the home page) and
  the Dec. 16 letter to PSE and RPAG members
  (`2026-12-rpag-input-ignored.md`);
- claim bank: now **48 claims, all `draft`, none verified**. Added
  `isp-storage-reference-case-not-rerun`,
  `isp-nuclear-dropped-with-transmission`,
  `isp-health-damage-not-priced`,
  `isp-cost-test-ignores-household-benefits`; reworded
  `isp-energy-burden-and-rate-path` to say the 140% / 300% rate paths
  are nominal (2.5% inflation; roughly 30% / 150% real);
- fixed the D1 store tests, which failed on CRLF checkouts (a `;`
  inside a migration comment became an empty statement), and added
  `.gitattributes` (`* text=auto eol=lf`). `npm run lint` and
  `npm test` are now both clean on Windows.

**Branch state.** `main` carries the news posts and the real D1 ids in
`wrangler.jsonc` (commits `ae286f7`, `d952162`, `b813ae6`, `03027e3`);
`comment-tool` has the same posts under different hashes, so the merge
will see trivial same-content conflicts on those two files.

**Incoming session: the critical path is claim verification.** See
"Verification triage" in
[`docs/comment-tool/volunteer-guide.md`](../comment-tool/volunteer-guide.md):
ten plan claims and their law partners cover every theme the launch
gate checks. Don is reviewing first and may add volunteers. After
that: re-run samples against verified claims, email test matrix,
Anthropic spend limit (deployment step 5), WAF rule, `launched: true`,
merge and deploy. Comments are due to PSE **Jan. 18, 2027**.

**Previous session (2026-12-14):**

- finished the Cloudflare setup (steps 1–4, including preview Access);
- committed the starter claims (`cece092`) and Don's simplified intro
  (`22c89f4`);
- built **plan citations in every letter** through Stages 1–5. Plan and
  review log: [`plan-citations.md`](plan-citations.md).

## Shipped this session: plan citations (2026-12-14)

Commit pending Don's approval (Stage 6).

- **Plan and law claims.** A claim with `isp_ref` is a plan claim; one
  with `legal_hook` and no `isp_ref` is a law claim. The new
  `pairs_with` names one law claim.
- **Build rules for pairs** (`claims.ts`):
  - `pairs_with` must name a real, general law claim;
  - a verified plan claim pairs only with a verified law claim;
  - every `isp_ref` and `legal_hook` must be readable by the checker;
  - no claim text may read as a compliance verdict.
- **Launch gate.** Once `launched: true`, every theme needs a verified
  pair or the build fails.
- **Selection.** `selectClaims` returns `{ claims, anchorsByTheme }`.
  Pairs are taken round-robin by theme and never split; a paired plan
  claim with no available law is never sent.
- **Prompt.**
  - Standard letters use one pair; deep letters, one per topic.
  - Each pair is two facts, one after the other: the plan fact with its
    page, then the law.
  - Letters never say whether PSE complies, and never open the law
    sentence with "Separately".
- **Checks on the letter text** (`plan-check.ts`):
  - **citation:** every plan reference must match a sent `isp_ref`;
  - **pairing:** a cited plan item needs its law cite in the letter;
  - **legal verdict:** wording that says or implies whether PSE or its
    plan follows the law.
- **Repair, then block.** For drafts that fail a check or run too long,
  the pipeline makes one repair call. If the draft still fails, the
  person sees the `standards` message and gets no letter or draft id.
  A revision that fails reports `revision_failed`. Sentences the person
  typed into the letter themselves never block.
- **Browser:**
  - flag text for each kind of check, in `flag-messages.ts`;
  - the review box now reads "Please check these";
  - the intro sentence about citations was reworded.
- **Counters and logs:**
  - new counters: `blocked` (total and per theme), `repair`,
    `revision_blocked`;
  - draft logs add `anchors=n/themes`;
  - a blocked draft logs only the kinds of check that failed.
- **Samples:**
  - the fixture `scripts/samples/fixture-plan-claims.yaml` holds TEST
    ONLY fictional plan claims;
  - `scripts/samples/people-plan-citations.json` holds 6 adversarial
    personas;
  - environment variables `SAMPLE_CLAIMS`, `SAMPLE_PEOPLE` and
    `SAMPLE_OUT`;
  - two runs (20.4¢ + 11.3¢) in `docs/comment-tool/samples/plan-citations*`:
    0 blocks, 0 repairs, no verdicts, no invented citations.
- **Docs:**
  - volunteer guide: pairs, the two-volunteer review checklist, the
    flags people may see;
  - `claims.yaml` header;
  - `deployment.md` launch gate note.

## Earlier: Comment Assistant first build (2026-12-11)

**That session:** built the **WCEC Comment Assistant** for PSE's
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

### What that session shipped

Branch `comment-tool`, commit `7e23c16`.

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
  Outcome status: pending. PSE's draft ISP is expected in December 2026.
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

- `npm run lint` is clean (Prettier, and `astro check` with 0 errors and
  0 warnings). **228 Vitest tests** pass, including D1 integration
  through `getPlatformProxy`. Re-confirmed 2026-12-17 after the
  line-ending fix; before it, a CRLF checkout failed all 12 store tests
  and Prettier flagged 45 files for line endings alone.
- **Plan citations, Stage 5 review:** six rounds, converged.
  - Security and type checker approved in round 4; code critic and
    architecture approved in round 6.
  - The fixes were Don-approved. The sentence splitter now keeps
    citations whole; the pronoun rule's undocumented exception is gone;
    locator identifiers and page lists are read whole; affirmative
    verdicts are caught; and the checker got faster (16k characters
    in about 7 ms).
  - Declined items and their reasons are in the plan's review log.
- **Comment Assistant first build, Stage 5 review:** two rounds,
  converged.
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
  - CTA), /what-we-do (normalised partner-logo grid + CTA), /contact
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
22c89f4  Comment Assistant: simplify the intro page
cece092  Comment Assistant: starter claims and Cloudflare resources
7e23c16  Comment Assistant: interview-based comment tool for PSE 2027 Draft ISP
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

(The plan-citations commit lands on top, on branch `comment-tool`.)

## Incoming session options

### Comment Assistant: next steps, in order

1. **Cloudflare setup** (`docs/comment-tool/deployment.md`). Steps 1–4
   were done on 2026-12-14: D1 databases, Turnstile, secrets, and
   preview Access, which Don verified with a working preview draft.
   Still to do, by Don:
   - set an Anthropic spend limit in the Console;
   - add testers to the Access policy.
2. **Prompt-quality decisions for Don**, from the plan-citation samples:
   - the "explain technical terms" rule makes the model write its own
     definitions (e.g. what demand response is), which aren't from the
     claim bank. Option: volunteers write a plain definition into each
     plan claim instead;
   - twice the model wrote its own request instead of the person's or a
     claim's `suggested_ask` (rule 7);
   - one standard letter used two pairs instead of one. Claim counts
     aren't enforced in the output.
3. **Deploy a preview** of the `comment-tool` branch.
   - Run `docs/comment-tool/email-client-test-matrix.md` on real phones
     and desktops, including reload or app-switch survival.
   - Send the preview link to Don and volunteers.
4. **Claim bank.** The 20 PLACEHOLDERs have been replaced by 14 draft
   starter claims from Washington statutes (CETA, RCW 70A.45.020,
   RCW 80.86.020). These are all law claims.
   - Check each against its cited RCW page, then set
     `status: verified`.
   - Once the draft ISP is published, add **plan claims** (with an
     `isp_ref` that includes a page, and `pairs_with` naming a law
     claim). Keep at most 3 paired plan claims per theme, and have two
     volunteers sign off on each pair (volunteer guide checklist).
   - The launch gate needs a verified pair for **every** theme.
   - Re-run `npm run samples` against them, without `SAMPLE_CLAIMS`.
5. **Launch:**
   - set `settings.launched = true` (the Turnstile site key is already
     set);
   - add a WAF rate rule;
   - merge to `main`.
   - The comment deadline is set to 2027-01-18, so confirm it against
     PSE's notice.
6. Deferred review items are in `comment-tool.md` → Review log →
   Stage 5, and `plan-citations.md` → Review log → Stage 5.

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
  and the sitemap was accepted. Worth opening GSC's _Performance_
  and _Indexing > Pages_ views after a week or two; same with Bing's
  _Search Performance_ and _Site Explorer_. If anything important is
  excluded, GSC's _URL Inspection_ tool will say why.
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
