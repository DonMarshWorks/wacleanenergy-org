# Comment assistant — volunteer guide

For WCEC volunteers who write and check the facts the comment assistant
uses. No programming needed: you edit one text file on GitHub, and the
site rebuilds itself.

## What you're editing

The assistant writes letters **only** from WCEC's fact sheet, the
*claim bank*: [`src/comment-tool/claims.yaml`](../../src/comment-tool/claims.yaml).
Each entry is one fact, with its source and one request a letter can
make. The AI may reword a fact slightly to fit a letter, but it must
keep the meaning, the qualifiers, and every number exactly as written.

Today every claim is a **PLACEHOLDER** with obviously fake numbers
(123 MW, $4.56 billion, the year 2099). They exist so the tool can be
tested. Replace them with real claims once PSE publishes the draft plan.

**The live site only uses claims marked `status: verified`, and never a
claim containing the word PLACEHOLDER.** Draft claims appear only on the
preview site.

## How to edit

1. Open [`src/comment-tool/claims.yaml`](../../src/comment-tool/claims.yaml)
   on GitHub and click the pencil icon.
2. Edit or add claims (copy an existing one as a template; keep the
   two-space indentation and the `- id:` at the start of each claim).
3. At the bottom, choose **Create a new branch** and propose the change.
   Cloudflare builds a preview of the branch; the build checks every
   rule below.
4. If the build fails, open its log: it lists each problem in plain
   words, for example
   `Claim "gas-plant-cost": the claim text contains "$1.2 billion", which must also be listed in numbers.`
5. Try the preview site with a few made-up people (see *Checking your
   work*), then merge.

## The fields

```yaml
- id: gas-peaker-cost                  # unique, lowercase-with-hyphens; never reuse an old id
  themes: [cost, gas-buildout]         # 1+ topic ids from settings.ts (list below)
  audience: general                    # general | technical (technical = deep comments only)
  claim: "PSE's draft plan adds 250 MW of new gas peakers at an estimated cost of $1.2 billion."
  source: "PSE 2027 Draft ISP, Chapter 9"
  source_url: "https://…"              # required once verified
  numbers: ["250 MW", "$1.2 billion"]  # every figure in `claim`, copied exactly
  suggested_ask: "Remove the new gas peakers from the preferred portfolio."
  legal_hook: "RCW 80.86.020"          # optional
  confidence: high                     # high | medium
  status: draft                        # draft | verified
  last_reviewed: 2027-01-05
  isp_ref: "Draft ISP, Ch. 9, p. 212"  # optional; required for verified technical claims
```

Topic ids (from [`settings.ts`](../../src/comment-tool/settings.ts)):
`cost`, `climate-ceta`, `resilience`, `gas-buildout`, `nuclear-smr`,
`clean-alternatives`, `load-growth`, `equity`, `health`.

### Rules the build enforces

| Rule | Why |
|---|---|
| Every figure in `claim` is listed in `numbers`, and every `numbers` entry appears in `claim` exactly as written. | The fact checker uses `numbers` to approve figures in letters. |
| A claim containing `PLACEHOLDER` must be `status: draft`. | Placeholders can never go live. |
| `confidence: medium` claims contain a hedge word (may, might, could, likely, about, approximately, estimated, up to, projected…). | Uncertain facts must read as uncertain. |
| `status: verified` needs a `source_url`. | Every argument in a letter is traceable. |
| Verified `technical` claims need an `isp_ref`. | Deep letters cite pages; the AI must never invent one. |
| Ids are unique and lowercase-with-hyphens; topics exist. | |
| Lengths: claim ≤ 700 characters, suggested_ask ≤ 300, source ≤ 200, isp_ref ≤ 80. | Keeps costs bounded. |

### Writing good claims

- **One fact per claim**, in a sentence a member of the public could say
  aloud. Write it the way you'd want it in a letter.
- **Write numbers in digits with their units**: `250 MW`, `$1.2 billion`,
  `45%`, `2030`. The checker can't read "two hundred fifty".
- **Don't combine facts** the AI shouldn't combine. If two numbers
  belong in one sentence, put them in one claim.
- **Make `suggested_ask` one specific, doable request** ("Publish a
  bill-impact analysis for each portfolio"), not a slogan.
- **Give technical claims an `isp_ref`** in the same short form every
  time: `Draft ISP, Ch. 5, p. 112` or `Draft ISP, App. H, p. 88`.
- **Have a second volunteer check** every claim against its source
  before setting `status: verified`, and update `last_reviewed`.
- Aim for at least two general claims per topic so letters differ.

### Legal citations

Only cite law you've checked. Note for this plan: **WAC 480-100-620
(the electric IRP rule) does not govern PSE's integrated system plan**;
PSE's ISP is governed by RCW 80.86 and WAC 480-96. The citations the AI
may use without being flagged are the `legal_hook`s of the claims a
letter uses plus `knownCitations` in `settings.ts`.

## How the fact checker works (and its limits)

After each draft, the page checks every number, percentage, dollar
amount, year, date, docket number and statute citation in the letter.
Each must match:

- a `numbers` entry of a claim the letter used (same value **and** same
  unit: `123 MW` never matches `123 GW` or a bare `123`), or
- something the person wrote in their own answers, or
- WCEC's settings (docket, deadline, the plan's name), or, for page and
  chapter numbers, the `isp_ref` of a claim used.

Anything else is shown to the person as *"We couldn't match this figure
to our fact sheet. Please check it or remove it."*

Known limits:

- Spelled-out numbers ("twelve") aren't checked. The AI is told to use
  digits.
- A figure the person typed themselves is accepted anywhere in their
  letter, because it's their own testimony, even if they typed a wrong
  "fact" about the plan. The AI is told not to repeat such numbers.
- The checker checks figures, not wording. That's why people see the
  "Facts used in your letter" panel and confirm they've read the letter.

## Other things you can edit

All in [`src/comment-tool/`](../../src/comment-tool/):

| File | What it controls |
|---|---|
| `settings.ts` | Docket, recipients, subject, deadline text, the "CC WCEC" address, hearing/webinar events on the thank-you page, the nine topics, limits and spending caps. |
| `system-prompt.md` | The rules the AI follows when writing. Change with care and re-run the samples. |
| `revise-prompt.md` | Extra rules for the one revision. |

The page text (explainer, privacy notice) is in
[`src/pages/comment.astro`](../../src/pages/comment.astro).

## Checking your work

On the preview site (behind Cloudflare Access), write two or three
letters as made-up people with different topics. For each, check:

- Every fact in the letter is in the claim bank and says the same thing.
- Nothing about the person was invented.
- Flags appear for any figure you didn't supply.
- The letter sounds like the person and stays under the word limit.

A developer can also run all 21 sample people at once with
`npm run samples` (costs about 25¢); results land in
[`docs/comment-tool/samples/`](samples/index.md).

## Launch checklist

1. All placeholder claims removed or replaced; real claims `verified`
   and second-checked; every topic has claims.
2. `settings.ts`: docket confirmed, deadline confirmed, `wcecCcAddress`
   and `events` filled in if wanted, Turnstile `siteKey` replaced.
3. Samples re-run against the real claims and read by a second person.
4. Email test matrix done ([`email-client-test-matrix.md`](email-client-test-matrix.md)).
5. Deployment steps done ([`deployment.md`](deployment.md)).
6. Set `launched: true` in `settings.ts` and merge.
