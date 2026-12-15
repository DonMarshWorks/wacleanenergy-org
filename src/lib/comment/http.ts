// JSON and NDJSON responses for the comment API. _headers doesn't apply to
// Worker responses, so the security headers are set here.

const BASE_HEADERS = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
};

export function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...BASE_HEADERS,
      "Content-Type": "application/json; charset=utf-8",
    },
  });
}

export function errorResponse(
  status: number,
  code: string,
  message: string,
  extra?: Record<string, unknown>,
): Response {
  return json(status, { error: { code, message, ...extra } });
}

export function noContent(): Response {
  return new Response(null, { status: 204, headers: BASE_HEADERS });
}

/** Messages the person sees. Keep them plain and honest. */
export const MESSAGES = {
  not_open: "The comment assistant isn't open yet. Please check back soon.",
  misconfigured:
    "The comment assistant is temporarily unavailable. Please try again later.",
  paused: "The comment assistant is paused right now. Please try again later.",
  budget:
    "The comment assistant has reached its limit for now. Please try again tomorrow, or write your comment directly using the addresses below.",
  rate_limited:
    "You've reached the limit of 5 drafts and revisions an hour. Please try again later, or edit your draft yourself.",
  turnstile: "We couldn't confirm you're not a bot. Please try again.",
  bad_request:
    "Something in the request wasn't right. Please reload the page and try again.",
  generation: "We couldn't write a draft this time. Please try again.",
  standards:
    "We couldn't write a draft that meets our standards this time. Please try again; changing a few words in your answers often helps.",
  busy: "The writing service is busy right now. Please try again in a minute.",
  revision_used:
    "This draft has already used its one revision. You can keep editing it yourself and send it.",
  revision_failed:
    "The revision didn't work this time. Your draft is unchanged. You can keep editing it yourself and send it.",
} as const;

export type ErrorLine = {
  type: "error";
  status: number;
  code: string;
  message: string;
};

/**
 * Streams NDJSON: a {"type":"working"} heartbeat every `heartbeatMs` so
 * Cloudflare never sees an idle connection, then exactly one result or
 * error line.
 */
export function ndjsonStream(
  work: () => Promise<{ type: "result"; [k: string]: unknown } | ErrorLine>,
  opts: {
    /** The request's ctx.waitUntil, so work outlives a disconnect. */
    waitUntil?: (p: Promise<unknown>) => void;
    heartbeatMs?: number;
  } = {},
): Response {
  const heartbeatMs = opts.heartbeatMs ?? 10_000;
  const encoder = new TextEncoder();
  // If the person leaves mid-draft the stream is cancelled: stop writing to
  // it, but let `work` finish. Registering it with waitUntil gives it
  // Cloudflare's post-disconnect grace period (about 30 s) — enough for the
  // counters and a revision release, not a guarantee that a long model call
  // completes. Budget is reserved before each call, so a cut-off call can't
  // overspend.
  let closed = false;
  let timer: ReturnType<typeof setInterval> | undefined;
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (obj: unknown) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(`${JSON.stringify(obj)}\n`));
        } catch {
          closed = true;
        }
      };
      send({ type: "working" });
      timer = setInterval(() => send({ type: "working" }), heartbeatMs);
      const pending = work();
      opts.waitUntil?.(pending.catch(() => undefined));
      let last: unknown;
      try {
        last = await pending;
      } catch {
        last = {
          type: "error",
          status: 500,
          code: "generation",
          message: MESSAGES.generation,
        };
      } finally {
        clearInterval(timer);
      }
      send(last);
      if (!closed) {
        closed = true;
        try {
          controller.close();
        } catch {
          /* already cancelled */
        }
      }
    },
    cancel() {
      closed = true;
      clearInterval(timer);
    },
  });
  return new Response(stream, {
    status: 200,
    headers: {
      ...BASE_HEADERS,
      "Content-Type": "application/x-ndjson; charset=utf-8",
    },
  });
}
