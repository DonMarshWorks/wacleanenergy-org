// POST /api/verify/sample — the example paragraph for one version of a
// claim, cached per (claim, fingerprint). Generation itself lives in
// verify-server.ts (generateSample); this route authenticates, validates,
// serves the cache, rate-limits, and serializes the outcome.

import type { APIRoute } from "astro";
import { settings } from "../../../comment-tool/settings";
import { readJsonBody } from "../../../lib/comment/body";
import { sampleFingerprint } from "../../../lib/comment/claim-hash";
import { checkEnvironment } from "../../../lib/comment/guards";
import { allClaims, caps } from "../../../lib/comment/server";
import {
  rateKey,
  rateLimitTake,
  readControl,
  readSample,
} from "../../../lib/comment/store";
import { partnerOf } from "../../../lib/comment/verify";
import {
  generateSample,
  guarded,
  methodNotAllowed,
  notFound,
  verifyJson,
  verifyReady,
  vlog,
} from "../../../lib/comment/verify-server";

export const prerender = false;

const ROUTE = "sample";
const MAX_BODY_BYTES = 4 * 1024;

const error = (status: number, code: string, message: string) =>
  verifyJson(status, { error: { code, message } });

export const POST: APIRoute = guarded(ROUTE, async ({ request, locals }) => {
  const env = locals.runtime.env;
  const r = await verifyReady(request, env);
  if (!r.ok) return r.response;
  const { who, db } = r;

  // readJsonBody also enforces same-origin and the JSON content type.
  const body = await readJsonBody(request, MAX_BODY_BYTES);
  if (!body.ok) {
    vlog(ROUTE, "rejected", body.code);
    return body.status === 403
      ? new Response(null, { status: 403, headers: notFound().headers })
      : error(body.status, body.code, "Bad request.");
  }
  const b = body.value as { claimId?: unknown; fingerprint?: unknown };
  if (
    typeof b !== "object" ||
    b === null ||
    typeof b.claimId !== "string" ||
    typeof b.fingerprint !== "string" ||
    Object.keys(b).some((k) => k !== "claimId" && k !== "fingerprint")
  ) {
    return error(400, "bad_request", "Bad request.");
  }

  const bank = await allClaims();
  const claim = bank.find((c) => c.id === b.claimId);
  if (!claim) return error(404, "no_claim", "That claim no longer exists.");
  const fingerprint = sampleFingerprint(claim, partnerOf(claim, bank));
  if (b.fingerprint !== fingerprint) {
    vlog(ROUTE, "stale_fingerprint", claim.id);
    return error(
      409,
      "stale",
      "This claim changed since you loaded it. Please reload.",
    );
  }

  const cached = await readSample(db, claim.id, fingerprint);
  if (cached) return verifyJson(200, { ...cached, cached: true });

  const now = Date.now();
  const secret = env.RATE_LIMIT_SECRET;
  if (!secret) return notFound();
  const key = await rateKey(secret, who.email, now);
  if (
    !(await rateLimitTake(
      db,
      key,
      settings.verify.samplesPerHour,
      now,
      "sample",
    ))
  ) {
    vlog(ROUTE, "rate_limited");
    return error(
      429,
      "rate_limited",
      "You have asked for many examples this hour. Please wait a while.",
    );
  }

  // Secrets and kill switch, without the public launch gate: verification
  // runs before launch by design.
  const guard = checkEnvironment(env, true);
  if (!guard.ok) {
    vlog(ROUTE, guard.code, guard.log);
    return error(503, guard.code, "The writing service is not configured.");
  }
  const control = await readControl(db);
  if (!control.generationEnabled)
    return error(503, "paused", "Generation is paused right now.");

  const result = await generateSample({
    claim,
    bank,
    fingerprint,
    db,
    apiKey: guard.secrets.anthropic,
    caps: caps(control),
  });
  if (result.ok)
    return verifyJson(200, { ...result.sample, cached: result.cached });
  return verifyJson(result.status, {
    error: {
      code: result.code,
      message: result.message,
      ...(result.kinds && { kinds: result.kinds }),
    },
  });
});

export const ALL = methodNotAllowed;
