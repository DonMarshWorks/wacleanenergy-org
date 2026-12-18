-- Claim verification (docs/plans/claim-verification-ui.md, "Storage").
-- Volunteer verdicts on claims and cached example paragraphs. The example
-- text is produced from a fixed synthetic person
-- (src/comment-tool/verify-person.json), never from a real commenter, so
-- storing it keeps the rule in 0001 that no commenter text is stored.
-- reviewer is the Cloudflare Access email of a WCEC volunteer; notes are
-- the volunteer's working comments for the editor.

-- Append-only history. The effective verdict for (reviewer, claim_id,
-- claim_hash) is the row with the greatest (created_at, id).
CREATE TABLE claim_review (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  claim_id    TEXT    NOT NULL,
  claim_hash  TEXT    NOT NULL,
  reviewer    TEXT    NOT NULL,
  verdict     TEXT    NOT NULL CHECK (verdict IN ('verified','needs_change','cannot_verify')),
  notes       TEXT    NOT NULL DEFAULT '',
  created_at  INTEGER NOT NULL
);
CREATE INDEX claim_review_claim ON claim_review (claim_id, created_at);

-- One example paragraph per (claim, fingerprint). A slow generation for an
-- older fingerprint lands in its own row and can never replace a newer one.
CREATE TABLE claim_sample (
  claim_id    TEXT    NOT NULL,
  fingerprint TEXT    NOT NULL,
  body        TEXT    NOT NULL,
  flags       TEXT    NOT NULL,
  cents       INTEGER NOT NULL,
  created_at  INTEGER NOT NULL,
  PRIMARY KEY (claim_id, fingerprint)
);
