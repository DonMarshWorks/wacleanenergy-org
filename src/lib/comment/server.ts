// Server-only glue for the /api/comment/* endpoints: claims from the
// content collection, prompts, shared request steps and logging. Kept
// apart from the pure modules so those stay testable without Astro.

import { getCollection } from "astro:content";
import type { D1Database } from "@cloudflare/workers-types";
import systemPrompt from "../../comment-tool/system-prompt.md?raw";
import revisePrompt from "../../comment-tool/revise-prompt.md?raw";
import { settings } from "../../comment-tool/settings";
import { checkEnvironment, type GuardResult } from "./guards";
import { readControl, type Control } from "./store";
import { errorResponse, MESSAGES } from "./http";
import { GenerationError } from "./generate";
import { BudgetRefused, StandardsBlocked, type Prompts } from "./pipeline";
import type { Claim } from "./types";

export const prompts: Prompts = { system: systemPrompt, revise: revisePrompt };

export async function allClaims(): Promise<Claim[]> {
  return (await getCollection("claims")).map((e) => e.data as Claim);
}

/** Structured log line with no personal text: route, outcome, category. */
export function log(route: string, outcome: string, detail?: string): void {
  console.log(JSON.stringify({ route, outcome, ...(detail && { detail }) }));
}

export type Ready =
  | {
      ok: true;
      guard: Extract<GuardResult, { ok: true }>;
      db: D1Database;
      control: Control;
    }
  | { ok: false; response: Response };

/** Environment guards, database, kill switch — reads only. */
export async function ready(
  route: string,
  env: App.Locals["runtime"]["env"],
): Promise<Ready> {
  const guard = checkEnvironment(env, settings.launched);
  if (!guard.ok) {
    log(route, guard.code, guard.log);
    return {
      ok: false,
      response: errorResponse(503, guard.code, MESSAGES[guard.code]),
    };
  }
  const db = env.COMMENT_DB;
  if (!db) {
    log(route, "misconfigured", "no COMMENT_DB binding");
    return {
      ok: false,
      response: errorResponse(503, "misconfigured", MESSAGES.misconfigured),
    };
  }
  let control: Control;
  try {
    control = await readControl(db);
  } catch {
    log(route, "misconfigured", "control read failed");
    return {
      ok: false,
      response: errorResponse(503, "misconfigured", MESSAGES.misconfigured),
    };
  }
  if (!control.generationEnabled) {
    log(route, "paused");
    return {
      ok: false,
      response: errorResponse(503, "paused", MESSAGES.paused),
    };
  }
  return { ok: true, guard, db, control };
}

export function caps(control: Control): { day: number; campaign: number } {
  return {
    day: control.dailyCapCents ?? settings.budget.dailyCapCents,
    campaign: control.campaignCapCents ?? settings.budget.campaignCapCents,
  };
}

/**
 * Maps a pipeline failure to the NDJSON error line the browser shows.
 * `blockedCode`: what a StandardsBlocked letter reports on this route
 * (drafts "standards", revisions "revision_failed").
 */
export function failureLine(
  e: unknown,
  failedMessage: string,
  blockedCode: "standards" | "revision_failed",
): { type: "error"; status: number; code: string; message: string } {
  if (e instanceof StandardsBlocked) {
    return {
      type: "error",
      status: 422,
      code: blockedCode,
      message: MESSAGES[blockedCode],
    };
  }
  if (e instanceof BudgetRefused) {
    return {
      type: "error",
      status: 503,
      code: "budget",
      message: MESSAGES.budget,
    };
  }
  if (e instanceof GenerationError) {
    if (e.kind === "spend_limit") {
      return {
        type: "error",
        status: 503,
        code: "budget",
        message: MESSAGES.budget,
      };
    }
    if (e.kind === "busy")
      return {
        type: "error",
        status: 503,
        code: "busy",
        message: MESSAGES.busy,
      };
    return {
      type: "error",
      status: 502,
      code: "generation",
      message: failedMessage,
    };
  }
  return {
    type: "error",
    status: 500,
    code: "generation",
    message: failedMessage,
  };
}

export function errorCategory(e: unknown): string {
  if (e instanceof BudgetRefused) return "budget";
  if (e instanceof GenerationError) return e.kind;
  // Flag kinds only, never letter text.
  if (e instanceof StandardsBlocked) return `blocked:${e.kinds.join(",")}`;
  return "internal";
}

export { UUID_RE } from "./events";
