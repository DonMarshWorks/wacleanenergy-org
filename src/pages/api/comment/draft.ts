// POST /api/comment/draft — interview + Turnstile token → NDJSON stream
// ending in one draft letter. Order: cheap checks and reads first; D1
// writes only after Turnstile succeeds. See docs/plans/comment-tool.md.

import type { APIRoute } from "astro";
import { settings } from "../../../comment-tool/settings";
import { clientIp, readJsonBody } from "../../../lib/comment/body";
import { selectClaims, usableClaims } from "../../../lib/comment/claims";
import { pipelineSettingsFrom } from "../../../lib/comment/config";
import { createClient } from "../../../lib/comment/generate";
import {
  errorResponse,
  MESSAGES,
  ndjsonStream,
} from "../../../lib/comment/http";
import { validateInterview } from "../../../lib/comment/interview";
import { runDraft, StandardsBlocked } from "../../../lib/comment/pipeline";
import {
  allClaims,
  caps,
  errorCategory,
  failureLine,
  log,
  prompts,
  ready,
} from "../../../lib/comment/server";
import {
  cleanupExpired,
  createDraftToken,
  incrementCounters,
  rateKey,
  rateLimitReached,
  rateLimitTake,
  reserveBudget,
  type CounterIncrement,
} from "../../../lib/comment/store";
import { verifyTurnstile } from "../../../lib/comment/turnstile";
import type { DraftResult } from "../../../lib/comment/types";

export const prerender = false;

const ROUTE = "draft";
const MAX_BODY_BYTES = 12 * 1024;

export const POST: APIRoute = async ({ request, locals }) => {
  const env = locals.runtime.env;

  const body = await readJsonBody(request, MAX_BODY_BYTES);
  if (!body.ok) {
    log(ROUTE, "rejected", body.code);
    return errorResponse(body.status, body.code, MESSAGES.bad_request);
  }
  const b = body.value as { interview?: unknown; turnstileToken?: unknown };
  if (
    typeof b !== "object" ||
    b === null ||
    Object.keys(b).some((k) => k !== "interview" && k !== "turnstileToken") ||
    typeof b.turnstileToken !== "string"
  ) {
    return errorResponse(400, "bad_request", MESSAGES.bad_request);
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
      {
        fields: iv.errors,
      },
    );
  }
  const interview = iv.value;
  const mode = interview.deep ? "deep" : "standard";

  const r = await ready(ROUTE, env);
  if (!r.ok) return r.response;
  const { guard, db, control } = r;

  const selection = selectClaims(
    usableClaims(
      await allClaims(),
      guard.claimMode,
      guard.kind === "production",
    ),
    interview.themes,
    mode,
  );
  const claims = selection.claims;
  const anchored = Object.values(selection.anchorsByTheme).filter(
    (ids) => ids.length,
  ).length;
  if (claims.length === 0) {
    log(ROUTE, "not_open", "no usable claims");
    return errorResponse(503, "not_open", MESSAGES.not_open);
  }

  const now = Date.now();
  const ip = clientIp(request) ?? "unknown";
  const key = await rateKey(guard.secrets.rateLimit, ip, now);
  const limit = settings.limits.requestsPerIpPerHour;
  if (await rateLimitReached(db, key, limit, now)) {
    log(ROUTE, "rate_limited");
    return errorResponse(429, "rate_limited", MESSAGES.rate_limited);
  }

  const ts = await verifyTurnstile({
    token: b.turnstileToken,
    secret: guard.secrets.turnstile,
    ip: clientIp(request),
    idempotencyKey: crypto.randomUUID(),
    expectedAction: "draft",
    kind: guard.kind,
    hostnames: settings.turnstile.hostnames,
    previewHostnameSuffix: settings.turnstile.previewHostnameSuffix,
  });
  if (!ts.ok) {
    log(ROUTE, "turnstile", ts.reason);
    return errorResponse(403, "turnstile", MESSAGES.turnstile);
  }

  // --- authenticated: writes allowed from here on
  if (!(await rateLimitTake(db, key, limit, now))) {
    log(ROUTE, "rate_limited");
    return errorResponse(429, "rate_limited", MESSAGES.rate_limited);
  }
  if (Math.random() < 0.1)
    locals.runtime.ctx.waitUntil(cleanupExpired(db, now));

  const budgetCaps = caps(control);
  let centsReserved = 0;

  return ndjsonStream(
    async () => {
      const counters: CounterIncrement[] = [];
      try {
        const out = await runDraft(
          {
            client: createClient(guard.secrets.anthropic),
            reserve: async (cents) => {
              const ok = await reserveBudget(db, cents, budgetCaps, Date.now());
              if (ok) centsReserved += cents;
              return ok;
            },
          },
          {
            interview,
            claims,
            anchorsByTheme: selection.anchorsByTheme,
            preview: guard.claimMode === "preview",
            settings: pipelineSettingsFrom(settings),
            prompts,
          },
        );
        const draftId = crypto.randomUUID();
        await createDraftToken(
          db,
          {
            id: draftId,
            deep: interview.deep,
            claimIds: claims.map((c) => c.id),
            themes: interview.themes,
          },
          Date.now(),
        );
        counters.push(
          { event: "draft" },
          ...interview.themes.map((theme) => ({ event: "draft", theme })),
        );
        if (interview.deep) counters.push({ event: "draft_deep" });
        if (out.calls.some((c) => c.label === "repair"))
          counters.push({ event: "repair" });
        if (out.flags.length) {
          counters.push(
            { event: "drafts_with_flags" },
            { event: "flags_total", n: out.flags.length },
          );
        }
        log(
          ROUTE,
          "ok",
          `flags=${out.flags.length} words=${out.words} anchors=${anchored}/${interview.themes.length}`,
        );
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
        log(
          ROUTE,
          "failed",
          `${errorCategory(e)} anchors=${anchored}/${interview.themes.length}`,
        );
        if (e instanceof StandardsBlocked) {
          // No letter, no draft id, no token row. The attempt still
          // counts against the hourly limit and the reservations stand.
          counters.push(
            { event: "blocked" },
            ...interview.themes.map((theme) => ({ event: "blocked", theme })),
          );
          if (e.calls.some((c) => c.label === "repair"))
            counters.push({ event: "repair" });
        }
        return failureLine(e, MESSAGES.generation, "standards");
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
