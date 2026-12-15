// POST /api/comment/revise — one revision per draft. Claim ids and mode
// come from the draft_token row, never from the browser. The revision is
// spent once the request is dispatched; it is released only if the budget
// refuses before anything is sent to Anthropic.

import type { APIRoute } from "astro";
import { settings } from "../../../comment-tool/settings";
import { clientIp, readJsonBody } from "../../../lib/comment/body";
import { usableClaims } from "../../../lib/comment/claims";
import { pipelineSettingsFrom } from "../../../lib/comment/config";
import { createClient } from "../../../lib/comment/generate";
import {
  errorResponse,
  MESSAGES,
  ndjsonStream,
} from "../../../lib/comment/http";
import { cleanText, validateInterview } from "../../../lib/comment/interview";
import {
  BudgetRefused,
  runRevision,
  StandardsBlocked,
} from "../../../lib/comment/pipeline";
import {
  allClaims,
  caps,
  errorCategory,
  failureLine,
  log,
  prompts,
  ready,
  UUID_RE,
} from "../../../lib/comment/server";
import {
  consumeRevision,
  incrementCounters,
  rateKey,
  rateLimitReached,
  rateLimitTake,
  readDraftToken,
  releaseRevision,
  reserveBudget,
  type CounterIncrement,
} from "../../../lib/comment/store";
import type { DraftResult } from "../../../lib/comment/types";

export const prerender = false;

const ROUTE = "revise";
// A draft body may be up to 12,000 chars (generate.ts) before the code adds
// the docket line, disclosure, signature and sources: leave headroom so any
// draft we return can be revised.
const MAX_BODY_BYTES = 100 * 1024;
const MAX_TEXT = 16_000;
const MAX_INSTRUCTION = 200;
const KEYS = new Set([
  "draftId",
  "originalText",
  "currentText",
  "instruction",
  "interview",
  "includeDisclosure",
]);

export const POST: APIRoute = async ({ request, locals }) => {
  const env = locals.runtime.env;

  const body = await readJsonBody(request, MAX_BODY_BYTES);
  if (!body.ok) {
    log(ROUTE, "rejected", body.code);
    return errorResponse(body.status, body.code, MESSAGES.bad_request);
  }
  const b = body.value as Record<string, unknown>;
  const instruction =
    typeof b?.instruction === "string" ? cleanText(b.instruction, false) : "";
  if (
    typeof b !== "object" ||
    b === null ||
    Object.keys(b).some((k) => !KEYS.has(k)) ||
    typeof b.draftId !== "string" ||
    !UUID_RE.test(b.draftId) ||
    typeof b.originalText !== "string" ||
    typeof b.currentText !== "string" ||
    b.originalText.length > MAX_TEXT ||
    b.currentText.length > MAX_TEXT ||
    !b.currentText.trim() ||
    typeof b.includeDisclosure !== "boolean"
  ) {
    return errorResponse(400, "bad_request", MESSAGES.bad_request);
  }
  if (!instruction || instruction.length > MAX_INSTRUCTION) {
    return errorResponse(
      400,
      "invalid_instruction",
      `Please describe the change in ${MAX_INSTRUCTION} characters or fewer.`,
    );
  }
  const iv = validateInterview(
    b.interview,
    settings.themes.map((t) => t.id),
    settings.limits.maxThemes,
  );
  if (!iv.ok) {
    return errorResponse(
      400,
      "invalid_interview",
      "Please check your answers.",
      { fields: iv.errors },
    );
  }
  const draftId = b.draftId;
  const originalText = cleanText(b.originalText, true);
  const currentText = cleanText(b.currentText, true);
  const includeDisclosure = b.includeDisclosure;

  const r = await ready(ROUTE, env);
  if (!r.ok) return r.response;
  const { guard, db, control } = r;

  const now = Date.now();
  const token = await readDraftToken(db, draftId, now);
  if (!token || token.revision_used) {
    log(ROUTE, "revision_used");
    return errorResponse(409, "revision_used", MESSAGES.revision_used);
  }
  const mode = token.deep ? "deep" : "standard";
  const usable = usableClaims(
    await allClaims(),
    guard.claimMode,
    guard.kind === "production",
  );
  const claims = usable.filter((c) => token.claim_ids.includes(c.id));
  if (claims.length === 0) {
    log(ROUTE, "not_open", "token claims no longer usable");
    return errorResponse(503, "not_open", MESSAGES.not_open);
  }

  const key = await rateKey(
    guard.secrets.rateLimit,
    clientIp(request) ?? "unknown",
    now,
  );
  const limit = settings.limits.requestsPerIpPerHour;
  if (await rateLimitReached(db, key, limit, now)) {
    log(ROUTE, "rate_limited");
    return errorResponse(429, "rate_limited", MESSAGES.rate_limited);
  }

  // --- authenticated by a live, unused draft id: writes allowed from here on
  if (!(await rateLimitTake(db, key, limit, now))) {
    log(ROUTE, "rate_limited");
    return errorResponse(429, "rate_limited", MESSAGES.rate_limited);
  }
  if (!(await consumeRevision(db, draftId, now))) {
    log(ROUTE, "revision_used", "lost race");
    return errorResponse(409, "revision_used", MESSAGES.revision_used);
  }

  const budgetCaps = caps(control);
  let centsReserved = 0;

  return ndjsonStream(
    async () => {
      const counters: CounterIncrement[] = [];
      try {
        const out = await runRevision(
          {
            client: createClient(guard.secrets.anthropic),
            reserve: async (cents) => {
              const ok = await reserveBudget(db, cents, budgetCaps, Date.now());
              if (ok) centsReserved += cents;
              return ok;
            },
          },
          {
            interview: iv.value,
            claims,
            preview: guard.claimMode === "preview",
            settings: pipelineSettingsFrom(settings),
            prompts,
            mode,
            originalText,
            currentText,
            instruction,
            includeDisclosure,
          },
        );
        counters.push({ event: "revision" });
        if (out.flags.length)
          counters.push({ event: "revision_flags_total", n: out.flags.length });
        log(ROUTE, "ok", `flags=${out.flags.length} words=${out.words}`);
        const result: DraftResult = {
          draftId,
          letterText: out.letterText,
          claimsUsed: out.claimsUsed,
          flags: out.flags,
          words: out.words,
          maxWords: out.maxWords,
          overLimit: out.overLimit,
          mode,
          preview: guard.claimMode === "preview",
        };
        return { type: "result" as const, ...result };
      } catch (e) {
        log(ROUTE, "failed", errorCategory(e));
        // A blocked revision stays used, like every other failure after
        // the call went out.
        if (e instanceof StandardsBlocked)
          counters.push({ event: "revision_blocked" });
        if (e instanceof BudgetRefused && !e.dispatched) {
          await releaseRevision(db, draftId).catch(() =>
            log(ROUTE, "release_failed"),
          );
        }
        return failureLine(e, MESSAGES.revision_failed, "revision_failed");
      } finally {
        if (centsReserved)
          counters.push({ event: "cents_reserved", n: centsReserved });
        await incrementCounters(db, counters, Date.now()).catch(() =>
          log(ROUTE, "counter_failed"),
        );
      }
    },
    { waitUntil: (p) => locals.runtime.ctx.waitUntil(p) },
  );
};
