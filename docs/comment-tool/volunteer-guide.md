# Comment assistant — volunteer guide

For WCEC volunteers who write and check the facts the comment assistant
uses. No programming needed: you edit one text file on GitHub, and the
site rebuilds itself.

## What you're editing

The assistant writes letters **only** from WCEC's fact sheet, the
_claim bank_: [`src/comment-tool/claims.yaml`](../../src/comment-tool/claims.yaml).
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
5. Try the preview site with a few made-up people (see _Checking your
   work_), then merge.

## The fields

```yaml
- id: gas-peaker-cost # unique, lowercase-with-hyphens; never reuse an old id
  themes: [cost, gas-buildout] # 1+ topic ids from settings.ts (list below)
  audience: general # general | technical (technical = deep comments only)
  claim: "PSE's draft plan adds 250 MW of new gas peakers at an estimated cost of $1.2 billion."
  source: "PSE 2027 Draft ISP, Chapter 9"
  source_url: "https://…" # required once verified
  numbers: ["250 MW", "$1.2 billion"] # every figure in `claim`, copied exactly
  suggested_ask: "Remove the new gas peakers from the preferred portfolio."
  legal_hook: "RCW 80.86.020" # optional
  confidence: high # high | medium
  status: draft # draft | verified
  last_reviewed: 2027-01-05
  isp_ref: "Draft ISP, Ch. 9, p. 212" # optional; required for verified technical claims
  pairs_with: isp-lowest-reasonable-cost # optional; plan claims only, names one law claim
```

### Plan claims, law claims and pairs

Every letter, standard or deep, cites one specific part of the draft
plan next to the law that applies to it. That comes from two kinds of
claim:

- A **plan claim** has an `isp_ref`. It says, neutrally, what the draft
  plan says or does: "PSE's draft plan adds 250 MW of new gas
  peakers…". It never says whether that is legal.
- A **law claim** has a `legal_hook` and no `isp_ref`. It says what a
  statute or rule says: "RCW 19.405.040 requires…".

A plan claim can name **one** law claim in `pairs_with`. The letter then
states both as two separate facts: the plan fact with its page in
parentheses, then the law naming its statute. **The plan claim's
`suggested_ask` is the only place the two are linked**, and it is
written as a request ("Please show how the new gas plants fit with the
2030 standard"), never as a finding ("remedy its failure to comply").

Keep **at most 3 paired plan claims per topic**; the build warns if you
add more, because only the first few by id are sent with each letter.

**Review checklist for each pair.** Two volunteers check, and both sign
off, before either claim is `verified`:

1. Does this law actually apply to this part of the plan?
2. Is the law claim current and accurate, checked against
   app.leg.wa.gov?
3. Is the plan claim worded neutrally, and does the page in `isp_ref`
   say it?
4. Does the `suggested_ask` avoid presupposing a violation?

Unpaired plan claims are fine too, for example a stand-alone cost
figure. They add depth but don't count as a topic's pair.

Topic ids (from [`settings.ts`](../../src/comment-tool/settings.ts)):
`cost`, `climate-ceta`, `resilience`, `gas-buildout`, `nuclear-smr`,
`clean-alternatives`, `load-growth`, `equity`, `health`.

### Rules the build enforces

| Rule                                                                                                                                                                                                                                               | Why                                                                                                             |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| Every figure in `claim` is listed in `numbers`, and every `numbers` entry appears in `claim` exactly as written.                                                                                                                                   | The fact checker uses `numbers` to approve figures in letters.                                                  |
| A claim containing `PLACEHOLDER` must be `status: draft`.                                                                                                                                                                                          | Placeholders can never go live.                                                                                 |
| `confidence: medium` claims contain a hedge word (may, might, could, likely, about, approximately, estimated, up to, projected…).                                                                                                                  | Uncertain facts must read as uncertain.                                                                         |
| `status: verified` needs a `source_url`.                                                                                                                                                                                                           | Every argument in a letter is traceable.                                                                        |
| Verified `technical` claims need an `isp_ref`.                                                                                                                                                                                                     | Deep letters cite pages; the AI must never invent one.                                                          |
| Ids are unique and lowercase-with-hyphens (≤ 60 characters); topics exist.                                                                                                                                                                         |                                                                                                                 |
| Lengths: claim ≤ 700 characters, suggested_ask ≤ 300, source ≤ 200, isp_ref ≤ 80.                                                                                                                                                                  | Keeps costs bounded.                                                                                            |
| `pairs_with` names another claim in the file, only plan claims have it, and it names a `general` law claim.                                                                                                                                        | Every pair is a plan fact plus a law fact.                                                                      |
| A `verified` plan claim pairs only with a `verified` law claim.                                                                                                                                                                                    | Nothing unchecked goes live through a pair.                                                                     |
| Every `isp_ref` starts with `Draft ISP` and has a page, chapter, section, table, figure or appendix the checker can read; a paired plan claim's `isp_ref` includes a page. Every law claim's `legal_hook` has a statute cite (`RCW …` or `WAC …`). | The letter checker matches citations against these.                                                             |
| No `claim` or `suggested_ask` reads as a verdict on whether PSE or its plan follows the law ("the plan violates…", "PSE does not comply…", "is consistent with CETA").                                                                             | Using a claim faithfully must never get a letter blocked. Reword neutrally.                                     |
| **Once `launched: true`:** every topic has a verified, general plan claim paired with a verified law claim.                                                                                                                                        | Every letter can cite the plan, whatever topics the person picks. The build names any topic that's missing one. |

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
- **Two volunteers verify every claim** on the `/verify` page (see
  "Verifying on the website"); the editor's script sets
  `status: verified`, `last_reviewed` and `review_hash`.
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

Anything else is shown to the person as _"We couldn't match this figure
to our fact sheet. Please check it or remove it."_

### Plan citations, pairs and legal wording

The page also checks the letter's wording:

- **Plan citations.** Every reference to a page, chapter, section,
  table, figure or appendix of the plan must match the `isp_ref` of a
  claim that was sent. A shorter form is fine if it keeps the page
  (`p. 112` for `Draft ISP, Ch. 5, Sec. 2, p. 112`).
- **Pairs.** A cited plan claim that has `pairs_with` needs its law's
  statute in the letter. Standard letters must cite one paired plan
  claim; deep letters, one for each topic that has one.
- **Legal verdicts.** Wording that says or implies whether PSE or its
  plan follows the law, either way, is not allowed.

If a new draft fails one of these, the assistant makes one repair
attempt. If it still fails, the person sees _"We couldn't write a draft
that meets our standards this time…"_ and can try again. A revision
that fails keeps their current letter. Sentences the person typed into
the letter themselves are shown as flags but never block.

Flags the person may see:

| Flag     | Shown as                                                                                                                  |
| -------- | ------------------------------------------------------------------------------------------------------------------------- |
| figure   | "We couldn't match this figure to our fact sheet…"                                                                        |
| citation | "This looks like a reference to the plan that isn't in our fact sheet…"                                                   |
| pairing  | "A plan item and the law that applies to it usually appear together. If you removed one on purpose, you can ignore this." |
| legal    | "This is legal wording. The assistant doesn't judge whether PSE follows the law…"                                         |

Known limits:

- Spelled-out numbers ("twelve", "page forty") aren't checked, nor a
  page number with no word like "page" or "p." before it. The AI is
  told to use digits and to cite only `isp_ref`s.
- The legal check catches defined patterns of wording. It can't promise
  that no legal conclusion slips through; neutral claims, the AI's
  rules and the person's own review are the other safeguards.
- A figure the person typed themselves is accepted anywhere in their
  letter, because it's their own testimony, even if they typed a wrong
  "fact" about the plan. The AI is told not to repeat such numbers.
- The checker checks figures, not wording. That's why people see the
  "Facts used in your letter" panel and confirm they've read the letter.

## Other things you can edit

All in [`src/comment-tool/`](../../src/comment-tool/):

| File               | What it controls                                                                                                                                            |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `settings.ts`      | Docket, recipients, subject, deadline text, the "CC WCEC" address, hearing/webinar events on the thank-you page, the nine topics, limits and spending caps. |
| `system-prompt.md` | The rules the AI follows when writing. Change with care and re-run the samples.                                                                             |
| `revise-prompt.md` | Extra rules for the one revision.                                                                                                                           |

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

## Verifying on the website

You do not need to edit this file to verify claims. Sign in at
**`/verify`** on the preview site (Don will send the link and add your
email; you log in through Cloudflare Access). The page shows one claim
at a time:

- the claim, with its figures highlighted, and an **Open the source**
  button that opens the PDF on the right slide or the statute page;
- the law or plan claim it is shown with in letters;
- **Write an example paragraph**: the assistant writes the claim into a
  letter for an invented Tacoma homeowner, with the same rules the
  public tool uses, so you can see what a commenter would send. Click it
  when you want it; it costs about a cent. Read the paragraph as a
  stranger would: does it say what the claim says, and no more?
- your verdict:
  - **Verified**: the source says exactly this, numbers and qualifiers
    included.
  - **Needs a change**: close, but something is wrong or missing. Say
    what in the comment box; the editor reads every comment.
  - **Can't verify**: the source is unavailable, or this needs someone
    else.
- **Save and next** records your verdict and moves on. You can change
  your mind later: open the claim from **Show list** and save again.

Comments are for the editor and are about the claim and its source
only; please don't paste anything about a real person. A claim goes
live once two volunteers have said **Verified** on the same text and
nobody has an open **Needs a change**. If the claim's text is edited
afterwards, every verdict on it is cleared and it comes round again.

The editor pulls the verdicts into this file with
`npm run reviews:apply`, which also stamps `review_hash`. **Do not set
`status: verified` by hand**: the build refuses a verified claim whose
`review_hash` is missing or stale.

## Verification triage

The launch gate needs, for every theme, one verified plan claim paired
with a verified law claim. These ten plan claims and their eight law
partners cover all nine themes, so the `/verify` page shows them first
in this order. Each plan claim names the Draft Summary slide to open;
each law claim names the statute section to read at
`app.leg.wa.gov/RCW/default.aspx?cite=...`. Two reviewers per claim.

| #   | Plan claim                         | Open                                            | Law partner                            | Read                     |
| --- | ---------------------------------- | ----------------------------------------------- | -------------------------------------- | ------------------------ |
| 1   | `isp-peakers-largest-addition`     | slides 40, 44                                   | `ceta-100-percent-2045`                | RCW 19.405.050           |
| 2   | `isp-emissions-vs-state-goal-line` | slide 39 chart                                  | `state-emission-limits`                | RCW 70A.45.020           |
| 3   | `isp-gas-system-flat-rates-up`     | slides 103, 173                                 | `isp-gas-electrification`              | RCW 80.86.020(4)(h)      |
| 4   | `isp-energy-burden-and-rate-path`  | slides 27, 59, 172, 173; May 28 feedback report | `ceta-equitable-benefits`              | RCW 19.405.040(8)        |
| 5   | `isp-no-long-duration-storage`     | slides 43, 113                                  | `isp-lowest-reasonable-cost`           | RCW 80.86.020(4)(q)      |
| 6   | `isp-emerging-tech-small-and-late` | slides 28, 40, 44                               | `isp-lowest-reasonable-cost`           | same                     |
| 7   | `isp-health-not-assessed`          | slides 53, 164, 167                             | `ceta-health-cost-resilience-benefits` | RCW 19.405.040(8)        |
| 8   | `isp-nothing-new-before-2031`      | slides 24, 35, 113                              | `isp-long-range-assessment`            | RCW 80.86.020(4)(c), (u) |
| 9   | `isp-large-loads-not-quantified`   | slides 21, 64                                   | `isp-20-year-demand-forecasts`         | RCW 80.86.020(4)(b)      |
| 10  | `isp-heat-pump-financing-terms`    | slides 71, 175                                  | `isp-gas-electrification`              | same as 3                |

Themes covered: 1 gas-buildout; 2 climate-ceta; 3 cost and
gas-buildout; 4 equity; 5 clean-alternatives and resilience; 6
nuclear-smr and clean-alternatives; 7 health; 8 resilience and
load-growth; 9 load-growth; 10 cost. The law claims are quick: each is
a one-paragraph reading of the statute. Unverified claims are never
sent in production, so the tool can launch on these alone and the
other 30 can follow.

## Launch checklist

1. All placeholder claims removed or replaced; real claims `verified`
   and second-checked; every topic has claims, including a verified
   paired plan claim (the build enforces this once `launched: true`).
2. `settings.ts`: docket confirmed, deadline confirmed, `wcecCcAddress`
   and `events` filled in if wanted, Turnstile `siteKey` replaced.
3. Samples re-run against the real claims and read by a second person.
4. Email test matrix done ([`email-client-test-matrix.md`](email-client-test-matrix.md)).
5. Deployment steps done ([`deployment.md`](deployment.md)).
6. Set `launched: true` in `settings.ts` and merge.
