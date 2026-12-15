// Draft and revision pipelines: prompt → (reserve budget) → model call →
// checks (figures, plan citations, pairing, legal wording) → for drafts,
// at most one repair call → recheck → compose, or StandardsBlocked.
// Shared by the /draft and /revise endpoints and by the sample harness,
// so samples exercise exactly the production path. No storage or HTTP.

import type {
  Claim,
  ClaimUsed,
  Flag,
  FlagKind,
  Interview,
  Mode,
  Usage,
} from "./types";
import { buildAllowed, checkFigures } from "./factcheck";
import { checkPlanUse, type PlanCheckInput } from "./plan-check";
import { callModel, GenerationError, type StreamingClient } from "./generate";
import { interviewForModel, letterForModel } from "./model-input";
import { interviewTexts } from "./interview";
import { composeLetter, wordCount } from "./letter";
import {
  buildRequest,
  draftUserMessage,
  renderSystemPrompt,
  repairInstruction,
  revisionUserMessage,
  type RepairProblems,
} from "./prompt";
import { personSentences } from "./revision-diff";
import { worstCaseCents, type Pricing } from "./budget";

export interface PipelineSettings {
  docket: string;
  salutation: string;
  subject: string;
  disclosureLine: string;
  knownCitations: string[];
  deadline: { date: string; label: string } | null;
  words: Record<Mode, { max: number }>;
  pricing: Pricing;
  themeLabels: ReadonlyMap<string, string>;
}

export interface Prompts {
  system: string;
  revise: string;
}

export type CallLabel = "draft" | "repair" | "revision";

export interface PipelineDeps {
  client: StreamingClient;
  /** Reserve worst-case cents before a call; false = refused. */
  reserve: (cents: number, label: CallLabel) => Promise<boolean>;
}

/** Budget refused. `dispatched` = an earlier call in this request already went out. */
export class BudgetRefused extends Error {
  constructor(readonly dispatched: boolean) {
    super("budget refused");
    this.name = "BudgetRefused";
  }
}

export interface PipelineOutput {
  letterText: string;
  claimsUsed: ClaimUsed[];
  claimIdsUsed: string[];
  flags: Flag[];
  words: number;
  maxWords: number;
  overLimit: boolean;
  /** The repair pass ran and its letter was kept. */
  repaired: boolean;
  calls: { label: CallLabel; cents: number; usage?: Usage }[];
}

/**
 * The letter text failed a blocking check (plan §6). Drafts: after the
 * repair pass. Revisions: on the returned body. Carries only flag kinds,
 * never text, so it is safe to log.
 */
export class StandardsBlocked extends Error {
  constructor(
    readonly kinds: FlagKind[],
    readonly calls: PipelineOutput["calls"],
  ) {
    super(`blocked: ${kinds.join(",")}`);
    this.name = "StandardsBlocked";
  }
}

const SHORTEN_TOLERANCE = 1.1;

function toClaimUsed(c: Claim): ClaimUsed {
  return {
    id: c.id,
    claim: c.claim,
    source: c.source,
    ...(c.source_url && { source_url: c.source_url }),
  };
}

interface Ctx {
  deps: PipelineDeps;
  settings: PipelineSettings;
  mode: Mode;
  claims: Claim[];
  calls: PipelineOutput["calls"];
}

async function reservedCall(
  ctx: Ctx,
  label: CallLabel,
  system: string,
  user: string,
): Promise<{ letterText: string; claimIdsUsed: string[] }> {
  const ids = ctx.claims.map((c) => c.id);
  const params = buildRequest(system, user, ids, ctx.mode);
  const cents = worstCaseCents(params, ctx.settings.pricing);
  if (!(await ctx.deps.reserve(cents, label))) {
    throw new BudgetRefused(ctx.calls.length > 0);
  }
  const call: PipelineOutput["calls"][number] = { label, cents };
  ctx.calls.push(call);
  const out = await callModel(ctx.deps.client, params, ids);
  call.usage = out.usage;
  return out;
}

interface Checked {
  body: string;
  ids: string[];
  flags: Flag[];
  blocking: Flag[];
  words: number;
  tooLong: boolean;
}

/** Every check, on exactly the body that would be returned. */
function evaluate(
  ctx: Ctx,
  interview: Interview,
  body: string,
  ids: string[],
  extraPersonTexts: string[],
  plan: Omit<PlanCheckInput, "body" | "selected" | "mode">,
): Checked {
  const used = ctx.claims.filter((c) => ids.includes(c.id));
  const s = ctx.settings;
  const allowed = buildAllowed({
    claimNumbers: used.flatMap((c) => c.numbers),
    claimTexts: used.flatMap((c) => [c.claim, c.source, c.legal_hook ?? ""]),
    citationTexts: used.flatMap((c) => [c.isp_ref ?? "", c.source]),
    personTexts: [...interviewTexts(interview), ...extraPersonTexts],
    settingsTexts: [
      s.subject,
      s.salutation,
      s.deadline?.label ?? "",
      ...s.knownCitations,
    ],
    exactStrings: [s.docket, s.deadline?.date ?? ""],
  });
  const flags = [
    ...checkFigures(body, allowed),
    ...checkPlanUse({ body, selected: ctx.claims, mode: ctx.mode, ...plan }),
  ];
  const words = wordCount(body);
  return {
    body,
    ids,
    flags,
    blocking: flags.filter((f) => f.blocking),
    words,
    tooLong: words > Math.round(s.words[ctx.mode].max * SHORTEN_TOLERANCE),
  };
}

const kindsOf = (flags: Flag[]) => [...new Set(flags.map((f) => f.kind))];

function finish(
  ctx: Ctx,
  interview: Interview,
  c: Checked,
  includeDisclosure: boolean,
  preview: boolean,
  repaired: boolean,
): PipelineOutput {
  const s = ctx.settings;
  const claimsUsed = ctx.claims
    .filter((cl) => c.ids.includes(cl.id))
    .map(toClaimUsed);
  return {
    letterText: composeLetter({
      body: c.body,
      interview,
      claimsUsed,
      includeDisclosure,
      preview,
      settings: { docket: s.docket, disclosureLine: s.disclosureLine },
    }),
    claimsUsed,
    claimIdsUsed: c.ids,
    flags: c.flags,
    words: c.words,
    maxWords: s.words[ctx.mode].max,
    overLimit: c.tooLong,
    repaired,
    calls: ctx.calls,
  };
}

function systemFor(ctx: Ctx, prompts: Prompts, revise: boolean): string {
  return renderSystemPrompt(
    prompts.system,
    {
      docket: ctx.settings.docket,
      salutation: ctx.settings.salutation,
      maxWords: ctx.settings.words[ctx.mode].max,
      mode: ctx.mode,
    },
    revise ? prompts.revise : undefined,
  );
}

/** The repair instruction for exactly the problems in `c`. */
function problemsOf(ctx: Ctx, c: Checked): RepairProblems {
  const labels = ctx.settings.themeLabels;
  const pairing = c.blocking.filter((f) => f.kind === "pairing");
  return {
    ...(c.tooLong && { maxWords: ctx.settings.words[ctx.mode].max }),
    citations: c.blocking
      .filter((f) => f.kind === "citation")
      .map((f) => f.figure),
    pairing: {
      missing: pairing.length > 0,
      topics: pairing.flatMap((f) =>
        f.theme === undefined ? [] : [labels.get(f.theme) ?? f.theme],
      ),
    },
    legal: c.blocking.filter((f) => f.kind === "legal").map((f) => f.figure),
  };
}

export interface DraftInput {
  interview: Interview;
  claims: Claim[];
  /** From selectClaims: the paired plan claims per chosen theme. */
  anchorsByTheme: Record<string, string[]>;
  preview: boolean;
  settings: PipelineSettings;
  prompts: Prompts;
}

/**
 * Draft, check, and at most one repair call if the letter is too long or
 * fails a blocking check. Still blocking after that (or the repair call
 * failed with a blocking flag) → StandardsBlocked. Too long but clean →
 * returned with overLimit.
 */
export async function runDraft(
  deps: PipelineDeps,
  x: DraftInput,
): Promise<PipelineOutput> {
  const mode: Mode = x.interview.deep ? "deep" : "standard";
  const ctx: Ctx = {
    deps,
    settings: x.settings,
    mode,
    claims: x.claims,
    calls: [],
  };
  const labels = x.settings.themeLabels;
  const modelInterview = interviewForModel(x.interview, labels);
  const check = (out: { letterText: string; claimIdsUsed: string[] }) =>
    evaluate(ctx, x.interview, out.letterText, out.claimIdsUsed, [], {
      kind: "draft",
      anchorsByTheme: x.anchorsByTheme,
    });

  const first = check(
    await reservedCall(
      ctx,
      "draft",
      systemFor(ctx, x.prompts, false),
      draftUserMessage(x.claims, labels, modelInterview),
    ),
  );
  if (!first.tooLong && !first.blocking.length) {
    return finish(ctx, x.interview, first, true, x.preview, false);
  }

  let second: Checked;
  try {
    second = check(
      await reservedCall(
        ctx,
        "repair",
        systemFor(ctx, x.prompts, true),
        revisionUserMessage(
          x.claims,
          labels,
          modelInterview,
          first.body,
          [],
          repairInstruction(problemsOf(ctx, first)),
        ),
      ),
    );
  } catch (e) {
    if (!(e instanceof GenerationError || e instanceof BudgetRefused)) throw e;
    if (first.blocking.length) {
      throw new StandardsBlocked(kindsOf(first.blocking), ctx.calls);
    }
    return finish(ctx, x.interview, first, true, x.preview, false);
  }
  if (second.blocking.length) {
    throw new StandardsBlocked(kindsOf(second.blocking), ctx.calls);
  }
  return finish(ctx, x.interview, second, true, x.preview, true);
}

export interface RevisionInput extends Omit<DraftInput, "anchorsByTheme"> {
  mode: Mode;
  originalText: string;
  currentText: string;
  instruction: string;
  includeDisclosure: boolean;
}

/**
 * One revision call, no repair. A blocking flag on text the model wrote
 * → StandardsBlocked (the route reports revision_failed). The person's
 * own sentences never block.
 */
export async function runRevision(
  deps: PipelineDeps,
  x: RevisionInput,
): Promise<PipelineOutput> {
  const ctx: Ctx = {
    deps,
    settings: x.settings,
    mode: x.mode,
    claims: x.claims,
    calls: [],
  };
  const dl = x.settings.disclosureLine;
  const name = x.interview.name;
  const labels = x.settings.themeLabels;
  const currentBody = letterForModel(x.currentText, dl, name);
  const theirs = personSentences(
    letterForModel(x.originalText, dl, name),
    currentBody,
  );
  const out = await reservedCall(
    ctx,
    "revision",
    systemFor(ctx, x.prompts, true),
    revisionUserMessage(
      x.claims,
      labels,
      interviewForModel(x.interview, labels),
      currentBody,
      theirs,
      x.instruction,
    ),
  );
  const c = evaluate(
    ctx,
    x.interview,
    out.letterText,
    out.claimIdsUsed,
    theirs,
    {
      kind: "revision",
      ownSentences: theirs,
    },
  );
  if (c.blocking.length) {
    throw new StandardsBlocked(kindsOf(c.blocking), ctx.calls);
  }
  return finish(ctx, x.interview, c, x.includeDisclosure, x.preview, false);
}
