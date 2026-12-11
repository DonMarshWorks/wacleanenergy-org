// GET /api/comment/stats — aggregate counts only, with
// `Authorization: Bearer <STATS_TOKEN>`. 404 when unset or wrong.

import type { APIRoute } from "astro";
import { settings } from "../../../comment-tool/settings";
import { tokenMatches } from "../../../lib/comment/events";
import { json, noContent } from "../../../lib/comment/http";
import {
  readBudget,
  readControl,
  readCounters,
} from "../../../lib/comment/store";

export const prerender = false;

export const GET: APIRoute = async ({ request, locals }) => {
  const env = locals.runtime.env;
  const expected = env.STATS_TOKEN;
  const given =
    /^Bearer (.+)$/.exec(request.headers.get("Authorization") ?? "")?.[1] ?? "";
  const notFound = () => {
    const r = noContent();
    return new Response(null, { status: 404, headers: r.headers });
  };
  if (!expected || expected.length < 16 || !tokenMatches(given, expected))
    return notFound();
  const db = env.COMMENT_DB;
  if (!db) return notFound();

  const [control, budget, rows] = await Promise.all([
    readControl(db),
    readBudget(db),
    readCounters(db),
  ]);
  const totals: Record<string, number> = {};
  const byTheme: Record<string, Record<string, number>> = {};
  const byDay: Record<string, Record<string, number>> = {};
  for (const r of rows) {
    if (r.theme) {
      (byTheme[r.event] ??= {})[r.theme] =
        (byTheme[r.event]?.[r.theme] ?? 0) + r.n;
      continue;
    }
    totals[r.event] = (totals[r.event] ?? 0) + r.n;
    (byDay[r.day] ??= {})[r.event] = r.n;
  }
  return json(200, {
    generationEnabled: control.generationEnabled,
    caps: {
      dailyCapCents: control.dailyCapCents ?? settings.budget.dailyCapCents,
      campaignCapCents:
        control.campaignCapCents ?? settings.budget.campaignCapCents,
    },
    budget,
    totals,
    byTheme,
    byDay,
  });
};
