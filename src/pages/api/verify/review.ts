// POST /api/verify/review — a volunteer's verdict on one version of a claim.
// Form post from /verify (303 back to the next claim) or JSON. 404 for
// anyone without a valid Access identity on the reviewer list.

import type { APIRoute } from "astro";
import { settings, VERIFY_TRIAGE } from "../../../comment-tool/settings";
import { claimHash } from "../../../lib/comment/claim-hash";
import { cleanText } from "../../../lib/comment/interview";
import { allClaims } from "../../../lib/comment/server";
import {
  incrementCounters,
  insertReview,
  rateKey,
  rateLimitTake,
  readReviews,
} from "../../../lib/comment/store";
import {
  REVIEW_VERDICTS,
  type ReviewVerdict,
} from "../../../lib/comment/types";
import { effective, nextFor, reviewOrder } from "../../../lib/comment/verify";
import {
  notFound,
  readSmallBody,
  redirect,
  sameOrigin,
  verifyJson,
  verifyReady,
  vlog,
  guarded,
  methodNotAllowed,
} from "../../../lib/comment/verify-server";

export const prerender = false;

const ROUTE = "review";
const MAX_BODY_BYTES = 16 * 1024;
const FIELDS = new Set(["claimId", "claimHash", "verdict", "notes"]);

export const ALL = methodNotAllowed;

export const POST: APIRoute = guarded(ROUTE, async ({ request, locals }) => {
  const env = locals.runtime.env;
  const r = await verifyReady(request, env);
  if (!r.ok) return r.response;
  const { who, db } = r;
  if (!sameOrigin(request)) {
    vlog(ROUTE, "csrf");
    return new Response(null, { status: 403, headers: notFound().headers });
  }
  const body = await readSmallBody(request, MAX_BODY_BYTES);
  const bad = (message: string) =>
    body.ok && body.json
      ? verifyJson(400, { error: { code: "bad_request", message } })
      : redirect(`/verify?error=${encodeURIComponent(message)}`);
  if (!body.ok)
    return bad("The form could not be read. Please reload and try again.");
  const f = body.fields;
  if (Object.keys(f).some((k) => !FIELDS.has(k)))
    return bad("Unexpected field.");

  const bank = await allClaims();
  const claim = bank.find((c) => c.id === f.claimId);
  if (!claim) return bad("That claim no longer exists.");
  const hash = claimHash(claim);
  if (f.claimHash !== hash) {
    vlog(ROUTE, "stale_hash", claim.id);
    const message =
      "This claim changed since you loaded it. Please read it again.";
    return body.json
      ? verifyJson(409, { error: { code: "stale", message } })
      : redirect(
          `/verify?claim=${claim.id}&error=${encodeURIComponent(message)}`,
        );
  }
  if (!(REVIEW_VERDICTS as readonly string[]).includes(f.verdict ?? "")) {
    return bad("Please choose a verdict.");
  }
  const verdict = f.verdict as ReviewVerdict;
  const notes = cleanText(f.notes ?? "", true);
  if (notes.length > settings.verify.notesMaxChars) {
    return bad(
      `Please keep comments under ${settings.verify.notesMaxChars} characters.`,
    );
  }

  const now = Date.now();
  const secret = env.RATE_LIMIT_SECRET;
  if (!secret) return notFound();
  const key = await rateKey(secret, who.email, now);
  if (
    !(await rateLimitTake(
      db,
      key,
      settings.verify.reviewsPerHour,
      now,
      "review",
    ))
  ) {
    vlog(ROUTE, "rate_limited");
    const message =
      "You have saved a lot of verdicts this hour. Please take a break and come back.";
    return body.json
      ? verifyJson(429, { error: { code: "rate_limited", message } })
      : redirect(
          `/verify?claim=${claim.id}&error=${encodeURIComponent(message)}`,
        );
  }

  await insertReview(db, {
    claim_id: claim.id,
    claim_hash: hash,
    reviewer: who.email,
    verdict,
    notes,
    created_at: now,
  });
  await incrementCounters(db, [{ event: "review_saved" }], now).catch(() =>
    vlog(ROUTE, "counter_failed"),
  );
  vlog(ROUTE, "ok", `${claim.id} ${verdict}`);

  const eff = effective(await readReviews(db));
  const next = nextFor(
    reviewOrder(bank, VERIFY_TRIAGE),
    eff,
    who.email,
    claim.id,
  );
  if (body.json)
    return verifyJson(200, { saved: claim.id, next: next?.id ?? null });
  return redirect(
    next
      ? `/verify?claim=${next.id}&saved=${claim.id}`
      : `/verify?list=1&saved=${claim.id}`,
  );
});
