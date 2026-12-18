// D1 integration tests against a local, in-memory D1 via wrangler's
// getPlatformProxy, with the real migration applied.

import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { getPlatformProxy } from "wrangler";
import type { D1Database } from "@cloudflare/workers-types";
import {
  cleanupExpired,
  consumeRevision,
  createDraftToken,
  incrementCounters,
  markEvent,
  rateKey,
  rateLimitReached,
  rateLimitTake,
  readControl,
  readCounters,
  readDraftToken,
  releaseRevision,
  reserveBudget,
  insertReview,
  readReviews,
  readSample,
  readSamples,
  writeSample,
  SAMPLE_TTL_MS,
} from "./store";
import type { ClaimReview } from "./types";

let db: D1Database;
let dispose: () => Promise<void>;

async function migrate() {
  // Normalize CRLF first: with `core.autocrlf=true` the checkout has \r\n,
  // `.` does not match \r, so the comment strip below would miss every
  // line and a ";" inside a comment would become an empty statement.
  const sql = [
    "migrations/0001_comment_tool.sql",
    "migrations/0002_claim_review.sql",
  ]
    .map((f) => readFileSync(f, "utf8"))
    .join("\n")
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((l) => l.replace(/--.*$/, ""))
    .join("\n");
  for (const stmt of [
    "DROP TABLE IF EXISTS control",
    "DROP TABLE IF EXISTS budget",
    "DROP TABLE IF EXISTS rate_limit",
    "DROP TABLE IF EXISTS draft_token",
    "DROP TABLE IF EXISTS counter",
    "DROP TABLE IF EXISTS claim_review",
    "DROP TABLE IF EXISTS claim_sample",
  ]) {
    await db.prepare(stmt).run();
  }
  for (const stmt of sql
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean)) {
    await db.prepare(stmt).run();
  }
}

beforeAll(async () => {
  const proxy = await getPlatformProxy<{ COMMENT_DB: D1Database }>({
    persist: false,
  });
  db = proxy.env.COMMENT_DB;
  dispose = proxy.dispose;
}, 60_000);
afterAll(async () => dispose?.());
beforeEach(migrate);

const NOW = Date.parse("2026-12-11T12:00:00Z");
const ID = "0b9f9f3e-7c1f-4c1e-9a49-2b4a5d9c1f00";

describe("budget ledger", () => {
  it("never exceeds the daily cap under concurrency", async () => {
    const results = await Promise.all(
      Array.from({ length: 30 }, () =>
        reserveBudget(db, 9, { day: 100, campaign: 4000 }, NOW),
      ),
    );
    expect(results.filter(Boolean)).toHaveLength(11);
  });

  it("refuses a 13¢ request with 10¢ left, and everything at cap 0", async () => {
    expect(await reserveBudget(db, 90, { day: 100, campaign: 4000 }, NOW)).toBe(
      true,
    );
    expect(await reserveBudget(db, 13, { day: 100, campaign: 4000 }, NOW)).toBe(
      false,
    );
    expect(await reserveBudget(db, 10, { day: 100, campaign: 4000 }, NOW)).toBe(
      true,
    );
    expect(await reserveBudget(db, 1, { day: 0, campaign: 4000 }, NOW)).toBe(
      false,
    );
  });

  it("resets the day but not the campaign total", async () => {
    expect(await reserveBudget(db, 100, { day: 100, campaign: 150 }, NOW)).toBe(
      true,
    );
    const tomorrow = NOW + 24 * 3600 * 1000;
    expect(
      await reserveBudget(db, 50, { day: 100, campaign: 150 }, tomorrow),
    ).toBe(true);
    expect(
      await reserveBudget(db, 1, { day: 100, campaign: 150 }, tomorrow),
    ).toBe(false); // campaign full
  });
});

describe("revision token", () => {
  beforeEach(() =>
    createDraftToken(
      db,
      { id: ID, deep: false, claimIds: ["a"], themes: ["cost"] },
      NOW,
    ),
  );

  it("has exactly one winner among parallel consumes", async () => {
    const wins = await Promise.all(
      Array.from({ length: 20 }, () => consumeRevision(db, ID, NOW)),
    );
    expect(wins.filter(Boolean)).toHaveLength(1);
  });

  it("can be released (only used on a refused reservation) and expires", async () => {
    expect(await consumeRevision(db, ID, NOW)).toBe(true);
    await releaseRevision(db, ID);
    expect(await consumeRevision(db, ID, NOW)).toBe(true);
    expect(await readDraftToken(db, ID, NOW + 25 * 3600 * 1000)).toBeNull();
  });

  it("stores claim ids and themes, no text", async () => {
    const t = await readDraftToken(db, ID, NOW);
    expect(t).toMatchObject({
      claim_ids: ["a"],
      themes: ["cost"],
      revision_used: 0,
    });
  });
});

describe("events", () => {
  it("counts each browser event once per draft", async () => {
    await createDraftToken(
      db,
      { id: ID, deep: false, claimIds: ["a"], themes: ["cost"] },
      NOW,
    );
    expect(await markEvent(db, ID, "send_gmail")).toBe(true);
    expect(await markEvent(db, ID, "send_gmail")).toBe(false);
    expect(await markEvent(db, ID, "finished")).toBe(true);
  });
});

describe("rate limit", () => {
  it("takes at most the limit, atomically", async () => {
    const key = await rateKey("secret", "1.2.3.4", NOW);
    const takes = await Promise.all(
      Array.from({ length: 8 }, () => rateLimitTake(db, key, 5, NOW)),
    );
    expect(takes.filter(Boolean)).toHaveLength(5);
    expect(await rateLimitReached(db, key, 5, NOW)).toBe(true);
  });

  it("keys are keyed and rotate hourly", async () => {
    const a = await rateKey("secret", "1.2.3.4", NOW);
    expect(a).toMatch(/^[0-9a-f]{32}$/);
    expect(await rateKey("other", "1.2.3.4", NOW)).not.toBe(a);
    expect(await rateKey("secret", "1.2.3.4", NOW + 3600 * 1000)).not.toBe(a);
  });

  it("cleanup removes expired rows", async () => {
    const key = await rateKey("secret", "1.2.3.4", NOW);
    await rateLimitTake(db, key, 5, NOW);
    await cleanupExpired(db, NOW + 3 * 3600 * 1000);
    expect(await rateLimitReached(db, key, 1, NOW)).toBe(false);
  });
});

describe("control and counters", () => {
  it("reads the seeded kill switch and optional caps", async () => {
    expect(await readControl(db)).toEqual({
      generationEnabled: true,
      dailyCapCents: undefined,
      campaignCapCents: undefined,
    });
    await db
      .prepare("INSERT INTO control VALUES ('daily_cap_cents', '250')")
      .run();
    await db
      .prepare(
        "UPDATE control SET value = '0' WHERE key = 'generation_enabled'",
      )
      .run();
    expect(await readControl(db)).toMatchObject({
      generationEnabled: false,
      dailyCapCents: 250,
    });
  });

  it("increments counters", async () => {
    await incrementCounters(
      db,
      [{ event: "draft" }, { event: "draft", theme: "cost" }],
      NOW,
    );
    await incrementCounters(
      db,
      [{ event: "draft" }, { event: "flags_total", n: 3 }],
      NOW,
    );
    const rows = await readCounters(db);
    expect(rows).toContainEqual({
      day: "2026-12-11",
      event: "draft",
      theme: "",
      n: 2,
    });
    expect(rows).toContainEqual({
      day: "2026-12-11",
      event: "flags_total",
      theme: "",
      n: 3,
    });
  });
});

describe("claim reviews and samples", () => {
  const HASH = "a".repeat(64);
  const row = (over: Partial<Omit<ClaimReview, "id">> = {}) => ({
    claim_id: "isp-x",
    claim_hash: HASH,
    reviewer: "v@example.org",
    verdict: "verified" as const,
    notes: "",
    created_at: NOW,
    ...over,
  });

  it("appends reviews and reads them back in order", async () => {
    await insertReview(db, row());
    await insertReview(
      db,
      row({ verdict: "needs_change", notes: "typo", created_at: NOW + 1 }),
    );
    await insertReview(db, row({ claim_id: "other" }));
    const all = await readReviews(db);
    expect(all).toHaveLength(3);
    const one = await readReviews(db, "isp-x");
    expect(one.map((r) => r.verdict)).toEqual(["verified", "needs_change"]);
    expect(one[1]).toMatchObject({ notes: "typo", reviewer: "v@example.org" });
  });

  it("keeps the first sample per fingerprint and reads by exact fingerprint", async () => {
    const s = {
      claim_id: "isp-x",
      fingerprint: "f1",
      body: "First paragraph.",
      flags: [],
      cents: 7,
      created_at: NOW,
    };
    await writeSample(db, s);
    await writeSample(db, { ...s, body: "Second attempt." });
    await writeSample(db, { ...s, fingerprint: "f2", body: "Newer text." });
    expect((await readSample(db, "isp-x", "f1"))?.body).toBe(
      "First paragraph.",
    );
    expect((await readSample(db, "isp-x", "f2"))?.body).toBe("Newer text.");
    expect(await readSample(db, "isp-x", "f3")).toBeNull();
    expect(await readSamples(db)).toHaveLength(2);
  });

  it("rate limits per bucket and sweeps old samples", async () => {
    const key = await rateKey("secret", "v@example.org", NOW);
    expect(await rateLimitTake(db, key, 1, NOW, "review")).toBe(true);
    expect(await rateLimitTake(db, key, 1, NOW, "review")).toBe(false);
    expect(await rateLimitTake(db, key, 1, NOW, "sample")).toBe(true);
    expect(await rateLimitReached(db, key, 1, NOW, "review")).toBe(true);
    expect(await rateLimitReached(db, key, 1, NOW)).toBe(false);

    await writeSample(db, {
      claim_id: "isp-x",
      fingerprint: "old",
      body: "x",
      flags: [],
      cents: 1,
      created_at: NOW,
    });
    await cleanupExpired(db, NOW + SAMPLE_TTL_MS + 1);
    expect(await readSample(db, "isp-x", "old")).toBeNull();
  });
});
