// Parsing for /api/comment/event and the /stats bearer-token check.

import { BROWSER_EVENTS, type BrowserEvent } from "./types";

export const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Only `{ draftId, event }` with a browser event from the closed list. */
export function parseEventBody(
  v: unknown,
): { draftId: string; event: BrowserEvent } | null {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  if (Object.keys(o).some((k) => k !== "draftId" && k !== "event")) return null;
  if (typeof o.draftId !== "string" || !UUID_RE.test(o.draftId)) return null;
  if (
    typeof o.event !== "string" ||
    !(BROWSER_EVENTS as readonly string[]).includes(o.event)
  ) {
    return null;
  }
  return { draftId: o.draftId, event: o.event as BrowserEvent };
}

/** Constant-time string comparison. */
export function tokenMatches(given: string, expected: string): boolean {
  const a = new TextEncoder().encode(given);
  const b = new TextEncoder().encode(expected);
  let diff = a.length ^ b.length;
  for (let i = 0; i < b.length; i++) diff |= (a[i] ?? 0) ^ b[i]!;
  return diff === 0;
}
