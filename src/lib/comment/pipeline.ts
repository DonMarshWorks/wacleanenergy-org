// Draft and revision pipelines: prompt → (reserve budget) → model call →
// optional shorten pass → figure check → compose. Shared by the /draft
// and /revise endpoints and by the sample harness, so samples exercise
// exactly the production path. No storage or HTTP here.

import type { Claim, ClaimUsed, Flag, Interview, Mode, Usage } from "./types";
import { buildAllowed, checkFigures } from "./factcheck";
import { callModel, GenerationError, type StreamingClient } from "./generate";
import { interviewForModel, letterForModel } from "./model-input";
import { interviewTexts } from "./interview";
import { composeLetter, wordCount } from "./letter";
import {
  buildRequest,
  draftUserMessage,
  renderSystemPrompt,
  revisionUserMessage,
  shortenInstruction,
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

export type CallLabel = "draft" | "shorten" | "revision";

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
  shortened: boolean;
  calls: { label: CallLabel; cents: number; usage?: Usage }[];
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

function finish(
  ctx: Ctx,
  interview: Interview,
  body: string,
  claimIdsUsed: string[],
  extraPersonTexts: string[],
  includeDisclosure: boolean,
  preview: boolean,
  shortened: boolean,
): PipelineOutput {
  const used = ctx.claims.filter((c) => claimIdsUsed.includes(c.id));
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
  const flags = checkFigures(body, allowed);
  const claimsUsed = used.map(toClaimUsed);
  const maxWords = s.words[ctx.mode].max;
  const words = wordCount(body);
  return {
    letterText: composeLetter({
      body,
      interview,
      claimsUsed,
      includeDisclosure,
      preview,
      settings: { docket: s.docket, disclosureLine: s.disclosureLine },
    }),
    claimsUsed,
    claimIdsUsed,
    flags,
    words,
    maxWords,
    overLimit: words > Math.round(maxWords * SHORTEN_TOLERANCE),
    shortened,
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

/** One automatic shorten pass if the body is >10% over; failures keep the long draft. */
async function maybeShorten(
  ctx: Ctx,
  prompts: Prompts,
  interview: Interview,
  body: string,
  ids: string[],
  keep: string[],
): Promise<{ body: string; ids: string[]; shortened: boolean }> {
  const max = ctx.settings.words[ctx.mode].max;
  if (wordCount(body) <= Math.round(max * SHORTEN_TOLERANCE)) {
    return { body, ids, shortened: false };
  }
  try {
    const out = await reservedCall(
      ctx,
      "shorten",
      systemFor(ctx, prompts, true),
      revisionUserMessage(
        ctx.claims,
        ctx.mode,
        interviewForModel(interview, ctx.settings.themeLabels),
        body,
        keep,
        shortenInstruction(max),
      ),
    );
    return { body: out.letterText, ids: out.claimIdsUsed, shortened: true };
  } catch (e) {
    if (e instanceof GenerationError || e instanceof BudgetRefused) {
      return { body, ids, shortened: false };
    }
    throw e;
  }
}

export interface DraftInput {
  interview: Interview;
  claims: Claim[];
  preview: boolean;
  settings: PipelineSettings;
  prompts: Prompts;
}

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
  const first = await reservedCall(
    ctx,
    "draft",
    systemFor(ctx, x.prompts, false),
    draftUserMessage(
      x.claims,
      mode,
      interviewForModel(x.interview, x.settings.themeLabels),
    ),
  );
  const s = await maybeShorten(
    ctx,
    x.prompts,
    x.interview,
    first.letterText,
    first.claimIdsUsed,
    [],
  );
  return finish(
    ctx,
    x.interview,
    s.body,
    s.ids,
    [],
    true,
    x.preview,
    s.shortened,
  );
}

export interface RevisionInput extends DraftInput {
  mode: Mode;
  originalText: string;
  currentText: string;
  instruction: string;
  includeDisclosure: boolean;
}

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
      x.mode,
      interviewForModel(x.interview, x.settings.themeLabels),
      currentBody,
      theirs,
      x.instruction,
    ),
  );
  return finish(
    ctx,
    x.interview,
    out.letterText,
    out.claimIdsUsed,
    theirs,
    x.includeDisclosure,
    x.preview,
    false,
  );
}
