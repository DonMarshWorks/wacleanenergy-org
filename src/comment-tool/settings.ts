/**
 * Comment assistant settings — the one place for every value WCEC
 * provides or may want to change. Edit, commit, and Cloudflare Pages
 * redeploys. See docs/comment-tool/volunteer-guide.md.
 *
 * Anything marked VERIFY was filled in from research on 2026-12-11 and
 * must be re-checked when PSE publishes the draft ISP.
 */

export interface Theme {
  /** Stable id used by claims.yaml. Lowercase, hyphenated. Don't rename lightly. */
  id: string;
  /** Shown to the commenter. */
  label: string;
  /** One-line explanation under the label. */
  hint: string;
}

export interface Recipient {
  name: string;
  email: string;
}

export interface CommentEvent {
  title: string;
  when: string;
  howToJoin: string;
  url?: string;
}

export const settings = {
  /**
   * Launch switch. While false, the /comment page is hidden from search
   * engines and the sitemap, shows a "Preview" banner, and the production
   * server refuses to write drafts. Flip to true only after real claims
   * are verified.
   */
  launched: false,

  /** UTC docket. Confirmed open 2026-12-11. VERIFY when PSE files. */
  docket: "U-240841",

  /** Who the letter goes to. To PSE (runs the draft comment period), CC the UTC docket. */
  to: [{ name: "Puget Sound Energy", email: "isp@pse.com" }] as Recipient[],
  cc: [
    {
      name: "Washington Utilities and Transportation Commission",
      email: "comments@utc.wa.gov",
    },
  ] as Recipient[],

  /** First line of every letter. */
  salutation:
    "To Puget Sound Energy and the Washington Utilities and Transportation Commission:",

  /** Email subject. {docket} is replaced. Plain ASCII hyphen on purpose (Outlook garbles en dashes). */
  subject: "Comment on PSE 2027 Draft Integrated System Plan - Docket {docket}",

  /** Shown on the page. Set to null to hide. VERIFY (PSE's work plan said mid-January 2027). */
  commentDeadline: {
    date: "2027-01-18",
    label: "PSE’s deadline for comments is January 18.",
  } as { date: string; label: string } | null,

  /** "CC WCEC so we can count comments" address. null hides the checkbox. */
  wcecCcAddress: null as string | null,

  /** Webinars, hearings, etc. shown on the thank-you step. */
  events: [] as CommentEvent[],

  utcCommentFormUrl:
    "https://www.utc.wa.gov/consumers/submit-comment/public-comment-form",
  pseCommentInfoUrl: "https://www.cleanenergyplan.pse.com",

  /**
   * Statute/rule citations a letter may mention without being flagged
   * (in addition to the legal_hook of the claims it uses). Note: WAC
   * 480-100-620 does not apply to PSE's ISP (exempt under WAC 480-96-015).
   */
  knownCitations: [
    "RCW 19.280.020",
    "RCW 19.280.030",
    "RCW 80.86.020",
    "WAC 480-96",
    "RCW 19.405",
  ],

  /** Optional closing line, included by default, removable by the commenter. */
  disclosureLine:
    "I prepared this comment with help from the Washington Clean Energy Coalition's comment guide.",

  /** Commenters pick 1-2. Add, remove, or reword freely; ids must match claims.yaml. */
  themes: [
    {
      id: "cost",
      label: "Cost and affordability",
      hint: "Energy bills and who pays for PSE's choices",
    },
    {
      id: "climate-ceta",
      label: "Climate and clean energy law (CETA)",
      hint: "Whether the plan meets Washington's clean energy requirements",
    },
    {
      id: "resilience",
      label: "Reliability and outages",
      hint: "Keeping the lights and heat on, especially in storms",
    },
    {
      id: "gas-buildout",
      label: "New gas plants and stranded costs",
      hint: "Building fossil plants customers may pay for long after they're needed",
    },
    {
      id: "nuclear-smr",
      label: "Nuclear and small modular reactor risk",
      hint: "Cost, schedule, and technology risk of new nuclear",
    },
    {
      id: "clean-alternatives",
      label: "Clean alternatives",
      hint: "Efficiency, rooftop solar, batteries, virtual power plants, geothermal",
    },
    {
      id: "load-growth",
      label: "Load growth and data centers",
      hint: "Who should pay for serving big new loads",
    },
    {
      id: "equity",
      label: "Equity and named communities",
      hint: "Fair treatment of low-income and highly impacted communities",
    },
    {
      id: "health",
      label: "Health and air quality",
      hint: "Pollution from burning gas, indoors and out",
    },
  ] as Theme[],

  limits: {
    /** Drafts + revisions per IP address per UTC hour. */
    requestsPerIpPerHour: 5,
    maxThemes: 2,
    /** Longest mailto: link that includes the letter body (Windows truncates near 2,000). */
    mailtoMaxChars: 1900,
    /** Longest Gmail/Outlook.com compose link that includes the body. Raise only after testing. */
    webComposeMaxChars: 2000,
  },

  /**
   * Claim verification page (/verify). See
   * docs/plans/claim-verification-ui.md and the volunteer guide.
   */
  verify: {
    /** Distinct reviewers saying "verified" before a claim can go live. */
    minVerified: 2,
    notesMaxChars: 2000,
    reviewsPerHour: 60,
    samplesPerHour: 20,
    /** Share of the daily cap that example paragraphs may reserve. */
    ledgerShare: 0.5,
  },

  /**
   * Spend ceilings in cents of WORST-CASE cost (a standard draft reserves
   * about 7¢ and actually costs about 1¢). Can be changed live without a
   * redeploy — see
   * docs/comment-tool/deployment.md ("Kill switch and caps").
   */
  budget: {
    dailyCapCents: 1000,
    campaignCapCents: 4000,
    pricing: {
      model: "claude-sonnet-5-5",
      inputPerMTok: 2,
      outputPerMTok: 10,
      checked: "2026-12-11",
    },
  },

  /** Target body length (excluding signature, sources, disclosure). */
  words: {
    standard: { max: 400 },
    deep: { max: 800 },
  },

  turnstile: {
    /** Public site key of the "WCEC comment assistant" Turnstile widget (created 2026-12-14). */
    siteKey: "0x4AAAAAAGviv1DryRl9_Y4K",
    /** Cloudflare's always-pass test key, used by `astro dev`. */
    devSiteKey: "1x00000000000000000000AA",
    hostnames: ["wacleanenergy.org", "www.wacleanenergy.org"],
    previewHostnameSuffix: ".wacleanenergy-org.pages.dev",
  },
};

export type Settings = typeof settings;

/**
 * Verification triage: the ten plan claims (and, through pairs_with, their
 * law partners) that cover every theme the launch gate checks. The /verify
 * page shows these first, in this order. Mirrors the table in
 * docs/comment-tool/volunteer-guide.md.
 */
export const VERIFY_TRIAGE: readonly string[] = [
  "isp-peakers-largest-addition",
  "isp-emissions-vs-state-goal-line",
  "isp-gas-system-flat-rates-up",
  "isp-energy-burden-and-rate-path",
  "isp-no-long-duration-storage",
  "isp-emerging-tech-small-and-late",
  "isp-health-not-assessed",
  "isp-nothing-new-before-2031",
  "isp-large-loads-not-quantified",
  "isp-heat-pump-financing-terms",
];
