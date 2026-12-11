// POST /api/comment/event — anonymous send-click counts. The live draft
// id is the capability; each browser event counts at most once per draft.

import type { APIRoute } from "astro";
import { readJsonBody } from "../../../lib/comment/body";
import { errorResponse, MESSAGES, noContent } from "../../../lib/comment/http";
import { parseEventBody } from "../../../lib/comment/events";
import { log } from "../../../lib/comment/server";
import {
  incrementCounters,
  markEvent,
  readDraftToken,
} from "../../../lib/comment/store";

export const prerender = false;

const ROUTE = "event";

export const POST: APIRoute = async ({ request, locals }) => {
  const body = await readJsonBody(request, 1024);
  if (!body.ok)
    return errorResponse(body.status, body.code, MESSAGES.bad_request);
  const ev = parseEventBody(body.value);
  if (!ev) return errorResponse(400, "bad_request", MESSAGES.bad_request);

  const db = locals.runtime.env.COMMENT_DB;
  if (!db) return noContent();
  try {
    const now = Date.now();
    const token = await readDraftToken(db, ev.draftId, now);
    if (!token) return noContent();
    if (await markEvent(db, ev.draftId, ev.event)) {
      await incrementCounters(
        db,
        [
          { event: ev.event },
          ...token.themes.map((theme) => ({ event: ev.event, theme })),
        ],
        now,
      );
    }
  } catch {
    log(ROUTE, "failed");
  }
  return noContent();
};
