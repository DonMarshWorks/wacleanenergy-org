// Server-only glue for /verify and /api/verify/* (claim verification UI,
// docs/plans/claim-verification-ui.md). Everything here answers 404 with
// no body unless the request carries a valid Cloudflare Access identity on
// the reviewer allowlist and the database is bound. Pure logic lives in
// verify.ts and access.ts.

import type { APIRoute } from "astro";
import type { D1Database } from "@cloudflare/workers-types";
import { settings } from "../../comment-tool/settings";
import person from "../../comment-tool/verify-person.json";
import { identify, type AccessIdentity } from "./access";
import { pipelineSettingsFrom } from "./config";
import { createClient, GenerationError } from "./generate";
import { validateInterview } from "./interview";
import { extractBody } from "./letter";
import { BudgetRefused, runDraft, StandardsBlocked } from "./pipeline";
import { prompts } from "./server";
import {
  incrementCounters,
  reserveBudget,
  writeSample,
  type CounterIncrement,
} from "./store";
import type { Claim, ClaimSample, Interview } from "./types";
import { sampleInput } from "./verify";

export const VERIFY_HEADERS = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  // same-origin, not no-referrer: under no-referrer, browsers send
  // "Origin: null" on form posts and fetch POSTs, so Astro's cross-site
  // check and sameOrigin() reject the page's own submissions. Cross-site
  // links (RCW, PDFs) still get no referrer.
  "Referrer-Policy": "same-origin",
  "X-Robots-Tag": "noindex, nofollow",
};

/** 404 with no body: the route does not exist for this caller. */
export function notFound(): Response {
  return new Response(null, { status: 404, headers: VERIFY_HEADERS });
}

export function verifyJson(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...VERIFY_HEADERS,
      "Content-Type": "application/json; charset=utf-8",
    },
  });
}

export function redirect(location: string): Response {
  return new Response(null, {
    status: 303,
    headers: { ...VERIFY_HEADERS, Location: location },
  });
}

/** Browser POSTs must come from our own page. */
export function sameOrigin(request: Request): boolean {
  const origin = request.headers.get("Origin");
  return Boolean(origin) && origin === new URL(request.url).origin;
}

export type VerifyReady =
  | { ok: true; who: AccessIdentity; db: D1Database }
  | { ok: false; response: Response };

/** Identity, allowlist, database. Reads only. */
export async function verifyReady(
  request: Request,
  env: App.Locals["runtime"]["env"],
): Promise<VerifyReady> {
  const who = await identify(request, env);
  if (!who) return { ok: false, response: notFound() };
  const db = env.COMMENT_DB;
  if (!db) return { ok: false, response: notFound() };
  return { ok: true, who, db };
}

/** Structured log line: route, outcome, detail. Never notes or emails. */
export function vlog(route: string, outcome: string, detail?: string): void {
  console.log(
    JSON.stringify({
      route: `verify/${route}`,
      outcome,
      ...(detail && { detail }),
    }),
  );
}

let cachedPerson: Interview | undefined;

/** The invented person every example paragraph is written for. */
export function verifyPerson(): Interview {
  if (cachedPerson) return cachedPerson;
  const r = validateInterview(
    { ...person, themes: [settings.themes[0]!.id] },
    settings.themes.map((t) => t.id),
    settings.limits.maxThemes,
  );
  if (!r.ok) {
    throw new Error(
      `verify-person.json is invalid: ${JSON.stringify(r.errors)}`,
    );
  }
  cachedPerson = r.value;
  return cachedPerson;
}

/**
 * Reads a small POST body as either a form or JSON, with a byte cap. Returns
 * a flat string map (JSON values must be strings).
 */
export async function readSmallBody(
  request: Request,
  maxBytes: number,
): Promise<
  { ok: true; fields: Record<string, string>; json: boolean } | { ok: false }
> {
  const type = request.headers.get("Content-Type") ?? "";
  const isJson = /^application\/json\s*(;|$)/i.test(type);
  const isForm = /^application\/x-www-form-urlencoded\s*(;|$)/i.test(type);
  if (!isJson && !isForm) return { ok: false };
  if (!request.body) return { ok: false };
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      return { ok: false };
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    bytes.set(c, off);
    off += c.byteLength;
  }
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return { ok: false };
  }
  const fields: Record<string, string> = {};
  if (isJson) {
    let v: unknown;
    try {
      v = JSON.parse(text);
    } catch {
      return { ok: false };
    }
    if (typeof v !== "object" || v === null || Array.isArray(v))
      return { ok: false };
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
      if (typeof val !== "string") return { ok: false };
      fields[k] = val;
    }
  } else {
    for (const [k, val] of new URLSearchParams(text)) fields[k] = val;
  }
  return { ok: true, fields, json: isJson };
}

/**
 * Wraps a route so an uncaught error still answers with the protected
 * headers (no-store) and no body, and is logged by category only.
 */
export function guarded(route: string, fn: APIRoute): APIRoute {
  return async (ctx) => {
    try {
      return await fn(ctx);
    } catch (e) {
      vlog(route, "error", e instanceof Error ? e.name : "unknown");
      return new Response(null, { status: 500, headers: VERIFY_HEADERS });
    }
  };
}

/** Fallback for methods a verify route does not implement: the same empty 404. */
export const methodNotAllowed: APIRoute = () => notFound();

// ---------------------------------------------------------------- samples

export type SampleOutcome =
  | { ok: true; sample: ClaimSample; cached: boolean }
  | {
      ok: false;
      status: number;
      code: string;
      message: string;
      kinds?: string[];
    };

const fail = (
  status: number,
  code: string,
  message: string,
  kinds?: string[],
): SampleOutcome => ({
  ok: false,
  status,
  code,
  message,
  ...(kinds && { kinds }),
});

/** In-flight generations in this isolate, by fingerprint; removed in finally. */
const inflight = new Map<string, Promise<SampleOutcome>>();

export interface SampleJob {
  claim: Claim;
  bank: readonly Claim[];
  fingerprint: string;
  db: D1Database;
  apiKey: string;
  /** Full caps from control/settings; the day cap is lowered here. */
  caps: { day: number; campaign: number };
}

/**
 * Writes, checks and stores the example paragraph for one claim version,
 * reserving every model call (first draft and repair alike) against the
 * shared ledger with the day cap lowered to settings.verify.ledgerShare.
 * Concurrent calls in one isolate for the same fingerprint share one run.
 */
export function generateSample(job: SampleJob): Promise<SampleOutcome> {
  let pending = inflight.get(job.fingerprint);
  if (!pending) {
    pending = runSample(job).finally(() => inflight.delete(job.fingerprint));
    inflight.set(job.fingerprint, pending);
  }
  return pending;
}

async function runSample(job: SampleJob): Promise<SampleOutcome> {
  const { claim, bank, fingerprint, db } = job;
  const verifyCaps = {
    day: Math.floor(job.caps.day * settings.verify.ledgerShare),
    campaign: job.caps.campaign,
  };
  const si = sampleInput(
    claim,
    bank,
    verifyPerson(),
    pipelineSettingsFrom(settings),
    prompts,
  );
  if (!si.ok) return fail(422, "unsupported", si.unsupported);
  let cents = 0;
  const count = (items: CounterIncrement[]) =>
    incrementCounters(db, items, Date.now()).catch(() =>
      vlog("sample", "counter_failed"),
    );
  try {
    const out = await runDraft(
      {
        client: createClient(job.apiKey),
        reserve: async (c) => {
          const ok = await reserveBudget(db, c, verifyCaps, Date.now());
          if (ok) cents += c;
          return ok;
        },
      },
      si.input,
    );
    const sample: ClaimSample = {
      claim_id: claim.id,
      fingerprint,
      body: extractBody(out.letterText, settings.disclosureLine),
      flags: out.flags,
      cents,
      created_at: Date.now(),
    };
    await writeSample(db, sample);
    await count([
      { event: "sample_generated" },
      { event: "cents_reserved", n: cents },
    ]);
    vlog(
      "sample",
      "ok",
      `${claim.id} cents=${cents} flags=${out.flags.length}`,
    );
    return { ok: true, sample, cached: false };
  } catch (e) {
    if (cents) await count([{ event: "cents_reserved", n: cents }]);
    if (e instanceof StandardsBlocked) {
      vlog("sample", "blocked", `${claim.id} ${e.kinds.join(",")}`);
      return fail(
        422,
        "standards",
        "The assistant could not write this claim without tripping one of its checks. That is worth noting in your comment.",
        e.kinds,
      );
    }
    if (
      e instanceof BudgetRefused ||
      (e instanceof GenerationError && e.kind === "spend_limit")
    ) {
      vlog("sample", "budget", claim.id);
      return fail(
        503,
        "budget",
        "The example-paragraph budget for today is used up. Try again tomorrow.",
      );
    }
    if (e instanceof GenerationError) {
      vlog("sample", "failed", `${claim.id} ${e.kind}`);
      return fail(
        502,
        "generation",
        "The writing service did not answer this time. Please try again.",
      );
    }
    vlog("sample", "failed", `${claim.id} internal`);
    return fail(500, "generation", "Something went wrong. Please try again.");
  }
}
