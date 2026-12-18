// D1 queries. Every guard is one atomic statement: D1 runs each database
// single-threaded, so conditional updates are serialized. No interview
// answers or letter text from a real commenter are ever written here; the
// claim_sample table holds example paragraphs written for an invented
// person (migrations/0002_claim_review.sql).

import type { D1Database } from "@cloudflare/workers-types";
import {
  BROWSER_EVENTS,
  type BrowserEvent,
  type ClaimReview,
  type ClaimSample,
  type Flag,
} from "./types";

export const DRAFT_TOKEN_TTL_MS = 24 * 60 * 60 * 1000;
export const RATE_LIMIT_TTL_MS = 2 * 60 * 60 * 1000;

// ---------------------------------------------------------------- control

export interface Control {
  generationEnabled: boolean;
  dailyCapCents?: number;
  campaignCapCents?: number;
}

export async function readControl(db: D1Database): Promise<Control> {
  const { results } = await db
    .prepare("SELECT key, value FROM control")
    .all<{ key: string; value: string }>();
  const map = new Map(results.map((r) => [r.key, r.value]));
  const num = (k: string) => {
    const v = map.get(k);
    if (v === undefined) return undefined;
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0; // unreadable cap = 0 (fail closed)
  };
  return {
    generationEnabled: map.get("generation_enabled") === "1",
    dailyCapCents: num("daily_cap_cents"),
    campaignCapCents: num("campaign_cap_cents"),
  };
}

// ---------------------------------------------------------------- budget

export function utcDay(now: number): string {
  return new Date(now).toISOString().slice(0, 10);
}

/** Atomically reserve cents against both caps. true = reserved. */
export async function reserveBudget(
  db: D1Database,
  cents: number,
  caps: { day: number; campaign: number },
  now: number,
): Promise<boolean> {
  const r = await db
    .prepare(
      `UPDATE budget SET
         day_cents = (CASE WHEN day = ?1 THEN day_cents ELSE 0 END) + ?2,
         day = ?1,
         campaign_cents = campaign_cents + ?2
       WHERE id = 1
         AND (CASE WHEN day = ?1 THEN day_cents ELSE 0 END) + ?2 <= ?3
         AND campaign_cents + ?2 <= ?4`,
    )
    .bind(utcDay(now), cents, caps.day, caps.campaign)
    .run();
  return r.meta.changes === 1;
}

export async function readBudget(
  db: D1Database,
): Promise<{ day: string; day_cents: number; campaign_cents: number } | null> {
  return db
    .prepare("SELECT day, day_cents, campaign_cents FROM budget WHERE id = 1")
    .first();
}

// ---------------------------------------------------------------- rate limit

async function hmacHex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(message),
  );
  return [...new Uint8Array(sig)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/** Keyed, hourly-rotating hash of the IP: not reversible, not linkable across hours. */
export async function rateKey(
  secret: string,
  ip: string,
  now: number,
): Promise<string> {
  const hour = new Date(now).toISOString().slice(0, 13);
  return (await hmacHex(secret, `${ip}|${hour}`)).slice(0, 32);
}

/** Rate-limit buckets: public model calls, and the two /verify endpoints. */
export type RateBucket = "model" | "review" | "sample";

/** Read-only check, so requests already over the limit cause no writes. */
export async function rateLimitReached(
  db: D1Database,
  key: string,
  limit: number,
  now: number,
  bucket: RateBucket = "model",
): Promise<boolean> {
  const row = await db
    .prepare(
      "SELECT n FROM rate_limit WHERE bucket = ? AND key = ? AND expires_at > ?",
    )
    .bind(bucket, key, now)
    .first<{ n: number }>();
  return (row?.n ?? 0) >= limit;
}

/** Atomically count one request. false = the limit was already reached. */
export async function rateLimitTake(
  db: D1Database,
  key: string,
  limit: number,
  now: number,
  bucket: RateBucket = "model",
): Promise<boolean> {
  const r = await db
    .prepare(
      `INSERT INTO rate_limit (bucket, key, n, expires_at) VALUES (?4, ?1, 1, ?2)
       ON CONFLICT (bucket, key) DO UPDATE SET n = n + 1 WHERE n < ?3`,
    )
    .bind(key, now + RATE_LIMIT_TTL_MS, limit, bucket)
    .run();
  return r.meta.changes === 1;
}

// ---------------------------------------------------------------- draft tokens

export interface DraftToken {
  id: string;
  revision_used: number;
  deep: number;
  claim_ids: string[];
  themes: string[];
  events: number;
  expires_at: number;
}

export async function createDraftToken(
  db: D1Database,
  t: { id: string; deep: boolean; claimIds: string[]; themes: string[] },
  now: number,
): Promise<void> {
  await db
    .prepare(
      "INSERT INTO draft_token (id, deep, claim_ids, themes, expires_at) VALUES (?, ?, ?, ?, ?)",
    )
    .bind(
      t.id,
      t.deep ? 1 : 0,
      JSON.stringify(t.claimIds),
      JSON.stringify(t.themes),
      now + DRAFT_TOKEN_TTL_MS,
    )
    .run();
}

/** A live (unexpired) token, or null. */
export async function readDraftToken(
  db: D1Database,
  id: string,
  now: number,
): Promise<DraftToken | null> {
  const row = await db
    .prepare("SELECT * FROM draft_token WHERE id = ? AND expires_at > ?")
    .bind(id, now)
    .first<
      Omit<DraftToken, "claim_ids" | "themes"> & {
        claim_ids: string;
        themes: string;
      }
    >();
  if (!row) return null;
  return {
    ...row,
    claim_ids: JSON.parse(row.claim_ids),
    themes: JSON.parse(row.themes),
  };
}

/** Atomically spend the one revision. true = this request won it. */
export async function consumeRevision(
  db: D1Database,
  id: string,
  now: number,
): Promise<boolean> {
  const r = await db
    .prepare(
      "UPDATE draft_token SET revision_used = 1 WHERE id = ? AND revision_used = 0 AND expires_at > ?",
    )
    .bind(id, now)
    .run();
  return r.meta.changes === 1;
}

/** Only used when the budget refuses before anything is sent to Anthropic. */
export async function releaseRevision(
  db: D1Database,
  id: string,
): Promise<void> {
  await db
    .prepare("UPDATE draft_token SET revision_used = 0 WHERE id = ?")
    .bind(id)
    .run();
}

export function eventBit(event: BrowserEvent): number {
  return 1 << BROWSER_EVENTS.indexOf(event);
}

/** Sets the event's bit once per draft. true = first time (count it). */
export async function markEvent(
  db: D1Database,
  id: string,
  event: BrowserEvent,
): Promise<boolean> {
  const bit = eventBit(event);
  const r = await db
    .prepare(
      "UPDATE draft_token SET events = events | ?1 WHERE id = ?2 AND (events & ?1) = 0",
    )
    .bind(bit, id)
    .run();
  return r.meta.changes === 1;
}

// ---------------------------------------------------------------- counters

export interface CounterIncrement {
  event: string;
  theme?: string;
  n?: number;
}

export async function incrementCounters(
  db: D1Database,
  items: CounterIncrement[],
  now: number,
): Promise<void> {
  if (!items.length) return;
  const day = utcDay(now);
  const stmt = db.prepare(
    `INSERT INTO counter (day, event, theme, n) VALUES (?, ?, ?, ?)
     ON CONFLICT (day, event, theme) DO UPDATE SET n = n + excluded.n`,
  );
  await db.batch(
    items.map((i) => stmt.bind(day, i.event, i.theme ?? "", i.n ?? 1)),
  );
}

export async function readCounters(
  db: D1Database,
): Promise<{ day: string; event: string; theme: string; n: number }[]> {
  const { results } = await db
    .prepare(
      "SELECT day, event, theme, n FROM counter ORDER BY day, event, theme",
    )
    .all<{ day: string; event: string; theme: string; n: number }>();
  return results;
}

// ---------------------------------------------------------------- claim reviews

/** Append one verdict (history is never updated in place). */
export async function insertReview(
  db: D1Database,
  r: Omit<ClaimReview, "id">,
): Promise<void> {
  await db
    .prepare(
      "INSERT INTO claim_review (claim_id, claim_hash, reviewer, verdict, notes, created_at) VALUES (?, ?, ?, ?, ?, ?)",
    )
    .bind(
      r.claim_id,
      r.claim_hash,
      r.reviewer,
      r.verdict,
      r.notes,
      r.created_at,
    )
    .run();
}

/** Every row, oldest first; optionally one claim's. */
export async function readReviews(
  db: D1Database,
  claimId?: string,
): Promise<ClaimReview[]> {
  const stmt = claimId
    ? db
        .prepare(
          "SELECT * FROM claim_review WHERE claim_id = ? ORDER BY created_at, id",
        )
        .bind(claimId)
    : db.prepare("SELECT * FROM claim_review ORDER BY created_at, id");
  const { results } = await stmt.all<ClaimReview>();
  return results;
}

export async function readSample(
  db: D1Database,
  claimId: string,
  fingerprint: string,
): Promise<ClaimSample | null> {
  const row = await db
    .prepare(
      "SELECT * FROM claim_sample WHERE claim_id = ? AND fingerprint = ?",
    )
    .bind(claimId, fingerprint)
    .first<Omit<ClaimSample, "flags"> & { flags: string }>();
  return row ? { ...row, flags: JSON.parse(row.flags) as Flag[] } : null;
}

export async function readSamples(db: D1Database): Promise<ClaimSample[]> {
  const { results } = await db
    .prepare("SELECT * FROM claim_sample ORDER BY claim_id, created_at")
    .all<Omit<ClaimSample, "flags"> & { flags: string }>();
  return results.map((r) => ({ ...r, flags: JSON.parse(r.flags) as Flag[] }));
}

/** First finished generation for a fingerprint wins; later ones are ignored. */
export async function writeSample(
  db: D1Database,
  s: ClaimSample,
): Promise<void> {
  await db
    .prepare(
      "INSERT OR IGNORE INTO claim_sample (claim_id, fingerprint, body, flags, cents, created_at) VALUES (?, ?, ?, ?, ?, ?)",
    )
    .bind(
      s.claim_id,
      s.fingerprint,
      s.body,
      JSON.stringify(s.flags),
      s.cents,
      s.created_at,
    )
    .run();
}

export const SAMPLE_TTL_MS = 30 * 24 * 60 * 60 * 1000;

// ---------------------------------------------------------------- cleanup

export async function cleanupExpired(
  db: D1Database,
  now: number,
): Promise<void> {
  await db.batch([
    db.prepare("DELETE FROM rate_limit WHERE expires_at <= ?").bind(now),
    db.prepare("DELETE FROM draft_token WHERE expires_at <= ?").bind(now),
    db
      .prepare("DELETE FROM claim_sample WHERE created_at <= ?")
      .bind(now - SAMPLE_TTL_MS),
  ]);
}
