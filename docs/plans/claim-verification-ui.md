# Claim verification UI

## Status

Plan written 2026-12-17. Stage 3 round 1 (devil's advocate, security,
architecture): all REQUEST_CHANGES; the A-bucket findings are folded in
below (JWKS `keys` array, coalesced key refresh, same-origin check,
latest-verdict semantics, stable hash plus `review_hash` in the YAML,
reviewer allowlist, `yaml` Document API for the apply script,
`no-store`, strict claim types, unpaired-law sample rule). Round 2:
all REQUEST_CHANGES on narrower points, folded in (demotion on
`needs_change`, key-cache retry cooldown and maximum key age,
injective hash encoding, `tsx` for the operator script, identity
normalization, text-only rendering, fingerprint check on page render,
verification headroom in the ledger, `selectClaims` reuse, `--rehash`).
Round 3: four remaining majors, folded in (atomic verification ceiling
inside every reservation; `claim_sample` keyed by claim and
fingerprint; demotion of any verified claim whose current-hash verdicts
no longer qualify; allowlist inside `identify()`; line-level YAML edits
proven by re-parse, since the `yaml` Document round-trip was measured
to rewrite 988 lines of the real file). Round 4: security APPROVE,
architecture APPROVE (both models), devil's advocate split (one
APPROVE, one major on preview-to-production review history, folded in
as the multi-export merge). **Converged.** Don's decisions are in
"Decisions" below.

**Stage 4 implemented 2026-12-17** (commit pending): `access.ts`,
`claim-hash.ts`, `sha256.ts` (synchronous, so the build rule can run in
the content-collection parser), `verify.ts`, `verify-server.ts`, store
additions, migration `0002_claim_review.sql`, the three endpoints under
`src/pages/api/verify/`, the page `src/pages/verify/index.astro` with
`src/scripts/verify.ts`, `scripts/apply-reviews.ts` (`tsx`
devDependency), `review_hash` on `Claim` with the build rule,
`VERIFY_TRIAGE` and `settings.verify`. Deviations from the plan as
written: `anchorsByTheme` for an unpaired law claim is `{ theme: [] }`
(what `selectClaims` returns) rather than `{}`; the promise map is keyed
by fingerprint; `review_hash` is inserted after `status` in the YAML.
Tests: 268 pass; `npm run lint` clean; `astro build` clean.

**Stage 5 round 1** (code critic, security, type checker, architecture
on the source; code critic on the tests): fixed the apply script's
stale line offsets by moving its logic into a pure, tested module
(`src/lib/comment/apply-reviews.ts`: blocks are located afresh per
update, and `proveUpdates` checks every claim against the exact
intended result); `ALL` fallbacks and a `guarded` wrapper so every
verify response, including unsupported methods and uncaught errors,
carries `no-store`; replaced the hand-written SHA-256 with
`node:crypto` (synchronous, available on the Worker with
`nodejs_compat`); `HASHED_FIELDS` is checked against the schema keys in
a test; export rows are validated; sample orchestration moved out of
the endpoint into `generateSample` in `verify-server.ts`; key-fetch
failures are logged; added tests for the certs fetcher, key rotation,
every hashed field, shuffled histories, the needs_change veto, the
multi-claim apply, and the preview-plus-production merge. Deferred
(D): handler-level HTTP tests and a rendered-page escaping test, which
need Astro's content collection and are covered by the deployment
smoke test instead; the "missing documentation" finding was a packet
artifact (docs were reviewed separately).

**Stage 5 round 2:** code critic APPROVE (both models), security
APPROVE; tests packet asked for an ordered byte-preservation check in
the multi-claim apply test, done. **Converged.** Also found during
round 1 fixes: `planApply` now enforces claims.ts rule 4 (a promoted
plan claim needs its law verified in the same pass; a demoted law
claim demotes its verified plan claims), reported as "held back" in the
script. Final gates: 293 tests, `npm run lint` clean, `astro build`
clean. Stage 6: commit pending Don's approval; deployment step 4b
follows.

## Goal

A protected page on the site where a volunteer verifies one claim at a
time by pointing and clicking: read the claim, open its source, read an
example paragraph the claim would produce in a real letter, pick a
verdict, add a comment. Volunteers never open `claims.yaml`. The
operator pulls the verdicts back into `claims.yaml` with one command.

## Background

- The claim bank (`src/comment-tool/claims.yaml`, 48 claims, all
  `status: draft`) is the launch blocker. The launch gate
  (`src/lib/comment/claims.ts`, `bankProblems`) needs a verified plan
  claim paired with a verified law claim for every theme.
- Today verification means editing YAML by hand
  (`docs/comment-tool/volunteer-guide.md`, "Verification triage").
  Don is the first reviewer and may add volunteers who should not need
  git or YAML.
- The product that matters is the letter paragraph, not the claim
  record. A reviewer judging the claim text alone cannot see how the
  model renders a plan fact with its page cite followed by the law fact
  (system prompt rule 12), or how the suggested ask becomes the letter's
  request (rule 7).
- Existing pieces to reuse:
  - `runDraft` in `src/lib/comment/pipeline.ts:262` runs the full
    production path (prompt, model call, figure and plan checks, repair,
    compose) for a given interview and claim list. The sample harness
    (`scripts/samples/run.samples.ts`) already drives it with synthetic
    people.
  - `extractBody` in `src/lib/comment/letter.ts:98` strips the
    signature, sources and disclosure from a composed letter.
  - D1 store helpers (`src/lib/comment/store.ts`): `reserveBudget`,
    `readControl`, the migration in `migrations/0001_comment_tool.sql`.
  - `/api/comment/stats` (`src/pages/api/comment/stats.ts`) shows the
    bearer-token guard pattern and the 404-when-unconfigured habit.
  - Preview deployments already sit behind Cloudflare Access
    (`docs/comment-tool/deployment.md` step 4), and the branch alias
    `comment-tool.wacleanenergy-org.pages.dev` is where the comment tool
    is tested today.
- Cloudflare Access facts (Stage 1 web research, sources below):
  - Access forwards the signed JWT in the `Cf-Access-Jwt-Assertion`
    request header (and as the `CF_Authorization` cookie, which is not
    guaranteed). The origin must validate the JWT so requests that
    bypass Access are rejected.
  - Keys: `https://<team>.cloudflareaccess.com/cdn-cgi/access/certs`,
    RS256, match `kid` against `public_certs`. Rotated every 6 weeks;
    old keys valid 7 more days. Never hard-code the key.
  - Check `iss` equals `https://<team>.cloudflareaccess.com`, `aud`
    contains the application's AUD tag, `exp` in the future, `nbf` not
    in the future. The user's email is the `email` claim.
  - A self-hosted Access application can protect a hostname plus path
    (destination `wacleanenergy.org/verify`, wildcards supported). The
    Pages "restrict previews" policy covers only preview deployments,
    not the custom domain.
- Constraints: no new runtime dependency (WebCrypto verifies RS256
  natively; `yaml` 2.8.4 is already a dependency and its Document API
  preserves comments); no personal text about commenters is stored (the
  store's privacy rule); every model call goes through the budget
  ledger. Inherited pins that this feature depends on: `astro`
  ^5.18.2, `@astrojs/cloudflare` ^12.6.13, `@anthropic-ai/sdk` 1.20.0,
  `yaml` 2.8.4, `compatibility_date` 2026-02-20 with `nodejs_compat`.
- Budget contract already in the pipeline: `reservedCall` in
  `pipeline.ts:122` reserves worst-case cents before **every** model
  call, the first draft and the repair call alike, through
  `deps.reserve`. A refused reservation throws `BudgetRefused`. There is
  no refund of unused reservation; the ledger is worst-case by design.
  The sample endpoint inherits this unchanged.

## Design

### Where it lives and who can reach it

- Route `/verify` (page) and `/api/verify/*` (endpoints), both
  server-rendered on the Worker (`prerender = false`).
- Protection is Cloudflare Access, configured outside the code, plus
  JWT validation and an email allowlist inside every handler. Three
  environment variables, all required, set per environment:
  - `ACCESS_TEAM_DOMAIN`, e.g. `wcec.cloudflareaccess.com`
  - `ACCESS_AUD`, the AUD tag of the Access application that covers the
    hostname serving `/verify`
  - `ACCESS_REVIEWER_EMAILS`, comma-separated. Entries are split on
    `,`, trimmed and lower-cased; the JWT email is trimmed and
    lower-cased once in `identify()` and that normalized string is the
    reviewer identity everywhere afterwards (allowlist, rate-limit key,
    `claim_review.reviewer`, effective-verdict grouping, distinct
    counts). The Access policy decides who can log in; this list
    decides who may review. On previews the Pages policy admits every Cloudflare account
    member, which is broader than the volunteer team, so the allowlist
    is not optional.
  - `ACCESS_OPERATOR_EMAILS` (optional subset) may call `/export`.
- Fail closed. If a required variable is missing, or the JWT is absent
  or invalid, or the email is not on the reviewer list, every `/verify`
  and `/api/verify/*` request returns 404 with no body, exactly like
  `/stats` when its token is unset. The page never renders for an
  unauthenticated request, even on `astro dev`.
- Every response under `/verify` and `/api/verify/*`, including 404s,
  carries `Cache-Control: no-store`. These pages hold reviewer emails
  and notes and must never be cached by the browser, Cloudflare, or a
  service worker. The deployment doc says no Cache Rule may cover these
  paths.
- Browser POSTs must carry an `Origin` header equal to the request's
  own origin (`new URL(request.url).origin`); missing, `null`, or
  foreign → 403, logged as `csrf`. Bodies are limited to 16 KiB and must
  be `application/x-www-form-urlencoded` or `application/json`. Access
  identity proves who the browser belongs to; the origin check proves
  the request came from our page. CORS stays at its default (none).
- Development: `astro dev` has no Access in front. `.dev.vars` may set
  `ACCESS_DEV_EMAIL=<address>`; when `ENVIRONMENT` is `development`
  (per `checkEnvironment` in `guards.ts`) and that variable is set, the
  handler treats the request as that reviewer without a JWT. The
  variable is ignored in preview and production.
- First deployment target: the `comment-tool` branch alias on
  `*.pages.dev`, which the Pages access policy already protects. Don
  reads that policy's AUD tag from Zero Trust → Access controls →
  Applications and sets `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD` as preview
  variables. After merge, a self-hosted Access application on
  `wacleanenergy.org/verify*` and `wacleanenergy.org/api/verify*` gets
  its own AUD tag, set as the production variable. The code is the same
  in both.
- The verification data for the preview period lives in the preview D1
  database (`wcec-comment-tool-preview`). It is pulled into
  `claims.yaml` by the export script (below), so nothing is lost when
  production later gets its own rows.

### Module: `src/lib/comment/access.ts` (pure, tested)

```ts
export interface AccessIdentity {
  email: string;
}
export interface AccessConfig {
  teamDomain: string;
  aud: string;
}
/** Verify a Cloudflare Access JWT. Returns null for any failure. */
export async function verifyAccessJwt(
  token: string,
  cfg: AccessConfig,
  fetchKeys: () => Promise<JsonWebKey[]>,
  now: number,
): Promise<AccessIdentity | null>;
/**
 * The one authorization function every /verify page and endpoint calls.
 * Reads the header, verifies the JWT with the cached key set, normalizes
 * the email, and checks ACCESS_REVIEWER_EMAILS. Null unless all of that
 * passes; the dev bypass is subject to the same allowlist.
 */
export async function identify(
  request: Request,
  env: {
    ACCESS_TEAM_DOMAIN?: string;
    ACCESS_AUD?: string;
    ACCESS_REVIEWER_EMAILS?: string;
    ACCESS_DEV_EMAIL?: string;
    ENVIRONMENT?: string;
  },
): Promise<AccessIdentity | null>;
export function isOperator(id: AccessIdentity, env: { ACCESS_OPERATOR_EMAILS?: string }): boolean;
```

Rules inside `verifyAccessJwt`:

- Token at most 8 KiB, exactly three base64url parts; header and
  payload must decode to JSON objects; header `alg` must be the string
  `RS256` and `kid` a non-empty string matching a key in the set.
  Anything else → null.
- Signature verified with `crypto.subtle.importKey("jwk", key,
  { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"])`.
- Claims, with strict types: `iss` is the string `"https://" +
  teamDomain`; `aud` is either the exact string `cfg.aud` or an array
  of strings one of which equals `cfg.aud` (never substring matching);
  `exp` is a finite JSON number with `exp * 1000 > now`; `nbf`, if
  present, is a finite number with `nbf * 1000 <= now + 60_000`; `email`
  is a non-empty string. Any failure → null.
- Key set: `GET https://<team>/cdn-cgi/access/certs`, 5-second
  timeout, must be 2xx and parse to `{ keys: [...] }`; each entry used
  must have `kty: "RSA"`, `alg: "RS256"` (or absent), string `kid`,
  `n`, `e`. The `public_certs` field (PEM certificates) is ignored. A
  malformed response leaves the previous keys in place and the request
  fails closed if the `kid` is still unknown.
- Key cache: module-level map keyed by team domain →
  `{ keys, fetchedAt, attemptedAt, inflight?: Promise }`.
  `attemptedAt` is set before any fetch starts, success or not;
  `fetchedAt` only on a validated 2xx. Concurrent requests share one
  in-flight fetch. A refresh is triggered when `fetchedAt` is older
  than one hour or the `kid` is unknown, but only if `attemptedAt` is
  more than 60 seconds ago; otherwise the cached keys are used as they
  are and an unknown `kid` → null. Cached keys are trusted for at most
  24 hours after `fetchedAt`; past that every token → null until a
  refresh succeeds (fail closed during a long outage, which matches a
  6-week rotation with 7-day overlap). So any flood costs at most one
  outbound request per minute per isolate, whatever the trigger, and a
  real rotation is picked up within a minute.

Tests (`access.test.ts`) generate an RSA key pair with WebCrypto, sign
tokens, and cover: valid token; wrong `aud`; `aud` as array; `aud`
substring (must fail); wrong `iss`; expired; `exp` as string (must
fail); `nbf` in future; unknown `kid` inside and outside the cooldown
(fetch count asserted); stale cache plus failing fetches makes one
attempt per minute, not one per request; keys older than 24 hours are
refused; concurrent requests share one fetch; malformed certs
response; tampered payload; `alg: none`; missing email; email not on
the allowlist; allowlist with spaces and mixed case; dev bypass only
in development.

### Storage: `migrations/0002_claim_review.sql`

```sql
-- Volunteer verdicts on claims and cached example paragraphs. The
-- example text is produced from a fixed synthetic person
-- (src/comment-tool/verify-person.json), never from a real commenter,
-- so storing it keeps the rule in 0001 that no commenter text is stored.
-- reviewer is the Cloudflare Access email of a WCEC volunteer.
CREATE TABLE claim_review (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  claim_id    TEXT    NOT NULL,
  claim_hash  TEXT    NOT NULL,   -- sha256 of the claim record as reviewed
  reviewer    TEXT    NOT NULL,
  verdict     TEXT    NOT NULL CHECK (verdict IN ('verified','needs_change','cannot_verify')),
  notes       TEXT    NOT NULL DEFAULT '',
  created_at  INTEGER NOT NULL
);
CREATE INDEX claim_review_claim ON claim_review (claim_id, created_at);

CREATE TABLE claim_sample (
  claim_id    TEXT    NOT NULL,
  fingerprint TEXT    NOT NULL,   -- sampleFingerprint(), see verify.ts
  body        TEXT    NOT NULL,   -- letter body, signature and sources removed
  flags       TEXT    NOT NULL,   -- JSON array of non-blocking flags
  cents       INTEGER NOT NULL,
  created_at  INTEGER NOT NULL,
  PRIMARY KEY (claim_id, fingerprint)
);
```

Samples are keyed by claim **and** fingerprint, so a slow generation
for an old fingerprint lands in its own row and can never replace a
newer one; readers ask for the exact fingerprint they rendered with.
Rows for superseded fingerprints are deleted by the existing
`cleanupExpired` sweep when older than 30 days.

Two hashes, both in `src/lib/comment/verify.ts` and both plain
`sha256` over `JSON.stringify` of a **fixed-order array** (not an
object, so key order cannot vary between the Worker and Node; arrays
stay arrays and missing optionals become `null`, so the encoding is
injective):

- `claimHash(claim)`: `JSON.stringify([id, themes, audience, claim,
  source, source_url ?? null, numbers, suggested_ask, legal_hook ??
  null, isp_ref ?? null, pairs_with ?? null, confidence])`, every field
  a reviewer judges or the model sees. A verdict applies only to the text that
  was on screen; when any of these changes the claim shows as
  unreviewed again. The partner's text is not part of the claim's hash
  (a partner edit invalidates the partner's own verdicts).
- `sampleFingerprint(claim, partner, recipe)`: `claimHash(claim)`,
  `claimHash(partner)` or empty, and `SAMPLE_RECIPE`, a string constant
  in `verify.ts` bumped by hand whenever the synthetic person, the
  prompts, the model, or the letter composer changes
  (`"2026-12-17-a"`). The page sends the fingerprint it rendered with;
  the endpoint refuses a mismatch with 409.

**Effective verdict.** Rows are append-only history. For each
(reviewer, claim_id, claim_hash) the effective verdict is the row with
the greatest `(created_at, id)`. All counting, navigation and the
"qualifies" rule use effective verdicts only; the page shows history
underneath. A reviewer changes their mind by submitting again.

Store functions added to `store.ts`: `insertReview`,
`readReviews(db, claimId?)`, `readSample(db, claimId)`,
`writeSample(db, row)`.

### Module: `src/lib/comment/verify.ts` (pure, tested)

- `claimHash(claim, partner)`.
- `reviewOrder(claims, triageIds)`: the ten triage plan claims and
  their law partners first in triage order, then the rest sorted by id.
  `triageIds` is a new exported constant `VERIFY_TRIAGE` in
  `settings.ts`, copied from the volunteer guide table, so the guide and
  the page cannot drift apart.
- `effective(reviews)`: collapses history to effective verdicts (rule
  above).
- `nextFor(order, effective, reviewer, currentHashes)`: the first claim
  in order with no effective verdict from this reviewer at its current
  hash.
- `sampleInput(claim, bank, person, settings, prompts)`: returns a
  `DraftInput` or `{ unsupported: reason }`. It does **not** reimplement
  pairing or anchors. It picks a subset of the bank and a theme, then
  calls the production `selectClaims(subset, [theme], mode)` and uses
  its `claims` and `anchorsByTheme` verbatim, so a change to the
  selection rules changes the samples the same day:
  1. **Plan claim** (has `isp_ref`): subset = `[claim, bank[pairs_with]]`,
     theme = `claim.themes[0]`, mode = `claim.audience === "technical"
     ? "deep" : "standard"` (a technical plan claim is only ever chosen
     in deep mode, see `selectClaims`'s `fits`).
  2. **Law claim with a plan claim pairing to it**: the plan claim is
     the alphabetically first claim whose `pairs_with` is this id and
     which shares a theme with it; proceed as case 1 around that plan
     claim, so the law sentence is shown in its real position. No such
     plan claim → case 3.
  3. **Law claim nobody pairs with**: subset = `[claim]`, theme =
     `claim.themes[0]`, mode standard. `selectClaims` returns the claim
     alone with an empty anchor map, which is the path a public letter
     takes when a theme has no pair.
  `unsupported` is returned when `selectClaims` returns no claims
  (which the build rules should make impossible) and names the claim.
  A test runs `sampleInput` over the whole real bank and asserts no
  `unsupported` and that the reviewed claim is in `claims`.
  The person is `src/comment-tool/verify-person.json`: a short,
  neutral interview (a Tacoma homeowner with gas heat, one sentence of
  concern) chosen so the paragraph is about the claim, not the person.
- `summarize(effective, hashes, minVerified)`: per claim, the distinct
  reviewers whose effective verdict is `verified` at the current hash,
  the reviewers whose effective verdict is `needs_change` (with notes),
  and `qualifies` = at least `minVerified` verified and zero
  `needs_change`. Used by the export script and the progress strip.

Tests: order puts triage pairs first and dedupes; `effective` picks the
latest row with an `id` tie-break and a verified→needs_change→verified
sequence ends verified; `nextFor` skips stale-hash verdicts;
`summarize` counts distinct reviewers only; `sampleInput` over the
real bank returns no `unsupported`, places the plan claim first, sets
the anchor, and uses an empty anchor map for an unpaired law claim;
`claimHash` is byte-stable for a fixture (literal expected hex in the
test, so Node and the Worker are pinned to the same answer).

### Endpoints

All in `src/pages/api/verify/`, all `prerender = false`, all begin with
`identify()`; null → 404 empty.

- `POST /api/verify/review` — form or JSON body `{ claimId, verdict,
  notes, claimHash }`. Validates: claim exists; `claimHash` equals the
  current hash (else 409 with a plain message "This claim changed since
  you loaded it; reload"); `verdict` in the three values; `notes` at
  most 2,000 characters after trim. Inserts the row. Returns 303 to
  `/verify?claim=<next>` for form posts, JSON for `Accept:
  application/json`. Rate limit: 60 per reviewer per hour through
  `rateLimitTake` with bucket `review` and key `HMAC(email | hour)`.
- `POST /api/verify/sample` — body `{ claimId, fingerprint }`. 409 if
  `fingerprint` differs from the current `sampleFingerprint`. If
  `claim_sample` has a row with that fingerprint, return it with
  `cached: true`. Otherwise call `runDraft` with `sampleInput` and a
  `deps.reserve` that is the public one with a **lower day cap**:
  `reserveBudget(db, cents, { day: Math.floor(caps.day *
  settings.verify.ledgerShare), campaign: caps.campaign }, now)`.
  `reserveBudget` (`store.ts:44`) is a single conditional `UPDATE`, so
  the ceiling is enforced atomically on every call the pipeline makes,
  the first draft and the repair alike, with no separate read. Public
  drafts keep the full cap. The ceiling is on total reserved cents for
  the day, not on verification spend alone, so heavy public use would
  block sampling for the rest of that day; before launch public use is
  nil, and after launch the operator can raise `daily_cap_cents` live
  in the `control` table. Worst case per sample: a standard draft
  reserves about 7¢ and a repair call another 7¢ (`worstCaseCents`),
  so 48 claims reserve at most about 672¢; with `ledgerShare` 0.5 of a
  1,000¢ cap that is two days if every claim needs a repair. A refused
  reservation surfaces as 503 `budget`. Store the body
  (`extractBody`) and non-blocking flags, and return `{ body, flags,
  cents, fingerprint, cached: false }`. On `StandardsBlocked` return
  422 with the flag kinds, which is itself useful information for the
  reviewer ("the model could not write this claim without tripping a
  check"). The write is `INSERT OR IGNORE` on the composite key, so the
  first finished generation for a fingerprint is the one kept. If two
  isolates generate the same fingerprint at once both calls are
  charged; that duplicate is accepted for a team this size and is
  bounded by the per-reviewer limit and the ledger caps. Within one
  isolate a module `Map<fingerprint, Promise>` shares an in-flight
  generation; the entry is removed in `finally` so a failure never
  poisons later clicks. Rate limit: 20 per reviewer per hour.
- `GET /api/verify/export` — JSON `{ generatedAt, environment,
  reviews: [...], samples: [...] }`, every row. Only when
  `isOperator()`; others get 404.

### Page: `src/pages/verify/index.astro`

Server-rendered; works without JavaScript except for the sample
button. Layout, top to bottom:

1. **Progress strip**: "Claim 7 of 48 · you have reviewed 6 · 3 claims
   have two verifications" and a link "Show list".
2. **The claim**, large type, with a label "Plan claim" or "Law claim",
   its theme labels, `confidence`, and `audience`.
3. **Check it against**: the `source` line; a button "Open source" to
   `source_url`, with `#page=N` appended when `isp_ref` ends in
   `p. N` so the PDF opens on the slide; `isp_ref` and `legal_hook`
   shown verbatim; the `numbers` list, each number also highlighted in
   the claim text.
4. **Paired claim**: the partner's text and source, read-only, with a
   link to review it next.
5. **How it reads in a letter**: the cached example paragraph, shown
   only if the stored `fingerprint` equals the fingerprint computed for
   this render (otherwise the button appears as if no sample existed),
   or a button "Write an example paragraph (about 1¢)". The paragraph
   is shown as the letter would show it, with the citation in
   parentheses and the request sentence, and any non-blocking flags
   under it in the same wording the public tool uses. A note says the
   person in the example is invented. Sample text, notes, flags and
   claim fields are rendered as text only: Astro's default escaping in
   the template, `textContent` in the browser script, never
   `set:html` or `innerHTML`. A test posts a note containing
   `<script>` and asserts the page source has it escaped.
6. **Your verdict**: three radio buttons with one line each:
   - *Verified*: the source says exactly this, numbers and qualifiers
     included.
   - *Needs a change*: close, but something is wrong or missing (say
     what below).
   - *Can't verify*: the source is unavailable, or this needs someone
     else.
   A textarea "Comments for the editor (optional, up to 2,000
   characters)" with the hint "About the claim and its source only.
   Don't paste anything about a real person." Notes are volunteer
   working text, not commenter text, so they do not fall under the
   store's privacy rule; the hint and the deletion note in the
   deployment doc (operator deletes a row by id with `wrangler d1
   execute`) cover a mistaken paste. A hidden `claimHash`, and buttons
   "Save and next" and "Skip". Previous verdicts on this claim
   (reviewer, verdict, date, notes) appear below the form so a second
   reviewer sees the first reviewer's comment.
7. `/verify?list=1` renders the full table: order, id, type, verified
   count, needs-change count, your verdict, link.

Styling follows `comment.astro` (Tailwind utilities, native controls,
`fieldset`/`legend`). Browser script `src/scripts/verify.ts` does only
the sample fetch and the radio-dependent hint; the form posts normally.

### Operator script: `scripts/apply-reviews.ts`

```
npm run reviews:apply -- --from export.json [--min 2] [--write]
npm run reviews:apply -- --rehash <claim-id>
```

Run through `tsx`, added as a **devDependency** only (Node's native
type stripping does not resolve the repo's extensionless relative
imports, and `vite-node` no longer ships with Vitest 4). It never
reaches the Worker bundle, so the no-runtime-dependency rule holds. The
script imports `claimHash` and `summarize` from
`src/lib/comment/verify.ts`, and `parseClaimsYaml` for validation.

`--rehash <id>` is for the operator's own trivial edit to a verified
claim (a typo, a straight quote): it recomputes and stamps
`review_hash` for that one claim without touching status, and prints
the claim text so the operator sees what they are attesting to. It is
deliberately one claim per call.

Reads an export (saved from `/api/verify/export` while signed in),
recomputes `claimHash` for every claim in `claims.yaml` with the same
function the Worker uses, and prints a
table: claim, verified-by, needs-change notes, qualifies, plus two
warning groups: **verified in YAML but hash changed** and **verified in
YAML but no longer qualifying**.

**How it writes.** The `yaml` package's Document API was measured
against the real file: `parseDocument(text).toString()` changes 988
lines (it re-wraps long quoted strings and respaces flow sequences), so
it cannot be used to write. Instead the script edits lines. Each claim
block runs from its `- id: <id>` line to the line before the next
`- id:` (or end of file); `status`, `last_reviewed` and `review_hash`
are single-line scalars at two-space indent, which is the only form
the file uses (the test asserts this for every block). The script
replaces or inserts those three lines within the block and touches
nothing else. Proof, not trust: it re-parses the new text with
`parseClaimsYaml` and aborts, writing nothing, unless every claim is
deep-equal to the original except for those three fields on exactly
the claims it meant to change. The write goes to a temp file and is
renamed over `claims.yaml`. It never changes claim text.

**Demotion.** With `--write`, a claim that is `verified` in the YAML,
has at least one effective verdict at its current hash in the export,
and does not qualify under those verdicts (fewer than `--min`
`verified`, or any `needs_change`) is set back to `status: draft` with
its `review_hash` removed, and listed under "Demoted". That covers a
reviewer withdrawing to `cannot_verify` as well as a `needs_change`. A
verified claim with **no** rows at its current hash in the export is
left alone and listed under "No verdicts in this export", so a fresh
environment with an empty table never demotes anything by accident. A
claim `verified` in the YAML whose `review_hash` no longer matches is
already a build failure; the script lists it under "Edited since
verified" and leaves it for the operator (`--rehash` or re-review). So
the export/apply cycle, not the build, is what reacts to new verdicts,
and the deployment doc says to pull a fresh export before each apply.
`--min` defaults to 2, matching the volunteer guide's "second-checked";
Don can pass `--min 1` while he is the only reviewer.

**Two environments.** Verdicts recorded on the preview database do not
move to production by themselves. `--from` may be given more than once;
the script merges the exports, keying each row by `(environment, id)`
so re-reading the same export is harmless, and computes effective
verdicts over the merged history with the same `(created_at, id)`
ordering. The deployment doc tells the operator to keep pulling the
preview export alongside the production one for as long as preview
verdicts matter, and gives the one-time copy
(`wrangler d1 export` of `claim_review` from preview, `wrangler d1
execute` into production) for when the preview period ends. A test
covers a claim verified twice on preview and then reviewed once on
production, which must stay verified.

### Build rule: a verified claim carries the hash it was verified at

New optional claim field `review_hash` (`claims.ts` schema, 64 hex
chars). `bankProblems` adds: a `status: verified` claim must have a
`review_hash` equal to `claimHash(claim)` as the file now stands;
otherwise the build fails with "claim X was edited after it was
verified; set it back to draft or re-verify it". This closes the gap
where a verified claim is edited and stays live. Only the apply script
writes `review_hash`; a volunteer editing YAML by hand (the old path)
cannot set it correctly without running the script, which is the
point. `claimHash` must therefore ignore `status`, `last_reviewed` and
`review_hash` themselves, which the field list above already does.

### Settings and types

- `settings.ts`: `VERIFY_TRIAGE: string[]` (ten plan claim ids in
  order) and `verify: { minVerified: 2, notesMaxChars: 2000,
  reviewsPerHour: 60, samplesPerHour: 20, ledgerShare: 0.5 }`.
- `package.json`: `tsx` devDependency; script `reviews:apply`.
- `env.d.ts`: `ACCESS_TEAM_DOMAIN?`, `ACCESS_AUD?`,
  `ACCESS_REVIEWER_EMAILS?`, `ACCESS_OPERATOR_EMAILS?`,
  `ACCESS_DEV_EMAIL?`.
- `wrangler.jsonc`: no change (secrets and vars set in the dashboard;
  documented in deployment.md step 4b).
- `types.ts`: `ReviewVerdict`, `ClaimReview`, `ClaimSample`.

### Documents

- `docs/comment-tool/volunteer-guide.md`: a new short "Verifying on
  the website" section at the top of "Verification triage", written for
  volunteers: the URL, what the three verdicts mean, that the example
  person is invented, and that comments go to the editor. The YAML
  instructions stay for the editor.
- `docs/comment-tool/deployment.md`: step 4b (find the AUD tag, set
  the four variables, add volunteers to the Access policy), and the
  apply-reviews command under operations.

### Error handling and edge cases

- Claim renamed or deleted after a review: the review row stays, the
  export marks it `orphan`, nothing is applied.
- Volunteer saves with a stale hash: 409, page reloads with the current
  text and a notice.
- Sample generation blocked by standards: shown as a finding, not an
  error; the reviewer can still record a verdict and should say so in
  the notes.
- Budget caps: the sample endpoint uses the same ledger, so the public
  tool's daily cap also bounds verification spend; 48 claims at about
  1¢ each is well under the 1,000¢ daily cap.
- Access misconfigured: everything 404s; the smoke test in deployment.md
  checks `/verify` in a private window (login page), signed in as a
  listed reviewer (claim page), and signed in as an account member who
  is not on `ACCESS_REVIEWER_EMAILS` (404).
- Dependency drift: the certs endpoint has no version; the fetcher
  validates the `keys` shape and fails closed, and the test fixture is
  a captured real response so a format change shows up as a test
  failure after the fixture is refreshed. A model, prompt or SDK change
  requires bumping `SAMPLE_RECIPE`, noted in a comment beside each of
  those settings.

### Telemetry

Counters `review_saved` and `sample_generated` through
`incrementCounters`, so `/stats` shows verification activity by day.
No reviewer identity in counters.

### Rollback

The migration adds tables only. Removing the three routes and the
page reverts the feature; the tables can stay.

## Out of scope

- Editing claim text in the browser. Edits go through the operator and
  `claims.yaml`, where the build rules run.
- Adding new claims from the page.
- Any public exposure of verdicts.
- Replacing the YAML as the source of truth.

## Decisions (Don, 2026-12-17)

1. **Minimum verifications.** Two, as the guide says, with
   `--min 1` available while Don is the only reviewer.
2. **Reviewer email stored** in D1 and shown to other reviewers on the
   page. Accepted: emails.
3. **Sample paragraph cost at page load.** Plan is a button, not
   automatic, so a volunteer paging through claims does not spend money
   on claims they skip. Confirmed.

## Sources

- Cloudflare Access, Validate JWTs:
  https://developers.cloudflare.com/cloudflare-one/identity/authorization-cookie/validating-json/
- Cloudflare Access, Authorization cookie and headers:
  https://developers.cloudflare.com/cloudflare-one/identity/authorization-cookie/
- Cloudflare Pages, Preview deployments and access policy:
  https://developers.cloudflare.com/pages/configuration/preview-deployments/
- Cloudflare Access, Self-hosted applications (path destinations):
  https://developers.cloudflare.com/cloudflare-one/applications/configure-apps/self-hosted-public-app/
