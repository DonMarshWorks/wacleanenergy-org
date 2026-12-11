-- Comment assistant storage (docs/plans/comment-tool.md, "Storage: D1").
-- No interview answers or letter text are ever stored here: only ids,
-- keyed hashes, claim/theme ids, and aggregate counts.

-- Operator switches. generation_enabled is the kill switch; cap rows
-- (daily_cap_cents, campaign_cap_cents) may be added to override settings.
CREATE TABLE control (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
INSERT INTO control (key, value) VALUES ('generation_enabled', '1');

-- The single spend ledger row, in cents of worst-case cost.
CREATE TABLE budget (
  id             INTEGER PRIMARY KEY CHECK (id = 1),
  day            TEXT    NOT NULL,
  day_cents      INTEGER NOT NULL,
  campaign_cents INTEGER NOT NULL
);
INSERT INTO budget (id, day, day_cents, campaign_cents) VALUES (1, '', 0, 0);

-- Per-IP request counts. key = HMAC(secret, ip | utc hour), so rows can't
-- be reversed to an IP or linked across hours.
CREATE TABLE rate_limit (
  bucket     TEXT    NOT NULL,
  key        TEXT    NOT NULL,
  n          INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  PRIMARY KEY (bucket, key)
);
CREATE INDEX rate_limit_expires ON rate_limit (expires_at);

-- One row per draft: the revision entitlement, what the revision may use,
-- and which browser events were already counted (bitmask).
CREATE TABLE draft_token (
  id            TEXT PRIMARY KEY,
  revision_used INTEGER NOT NULL DEFAULT 0,
  deep          INTEGER NOT NULL,
  claim_ids     TEXT    NOT NULL,
  themes        TEXT    NOT NULL,
  events        INTEGER NOT NULL DEFAULT 0,
  expires_at    INTEGER NOT NULL
);
CREATE INDEX draft_token_expires ON draft_token (expires_at);

-- Aggregate counts by UTC day, event, and (optionally) theme.
CREATE TABLE counter (
  day   TEXT    NOT NULL,
  event TEXT    NOT NULL,
  theme TEXT    NOT NULL DEFAULT '',
  n     INTEGER NOT NULL,
  PRIMARY KEY (day, event, theme)
);
