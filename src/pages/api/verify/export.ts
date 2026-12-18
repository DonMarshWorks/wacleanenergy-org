// GET /api/verify/export — every review row and cached sample, for
// scripts/apply-reviews.ts. Operators only (ACCESS_OPERATOR_EMAILS).

import type { APIRoute } from "astro";
import { isOperator } from "../../../lib/comment/access";
import { environmentOf } from "../../../lib/comment/guards";
import { readReviews, readSamples } from "../../../lib/comment/store";
import {
  notFound,
  verifyJson,
  verifyReady,
  vlog,
  guarded,
  methodNotAllowed,
} from "../../../lib/comment/verify-server";

export const prerender = false;

export const ALL = methodNotAllowed;

export const GET: APIRoute = guarded("export", async ({ request, locals }) => {
  const env = locals.runtime.env;
  const r = await verifyReady(request, env);
  if (!r.ok) return r.response;
  if (!isOperator(r.who, env)) return notFound();
  const [reviews, samples] = await Promise.all([
    readReviews(r.db),
    readSamples(r.db),
  ]);
  vlog("export", "ok", `reviews=${reviews.length}`);
  return verifyJson(200, {
    generatedAt: new Date().toISOString(),
    environment: environmentOf(env),
    reviews,
    samples,
  });
});
