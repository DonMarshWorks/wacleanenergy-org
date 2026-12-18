// Pull volunteer verdicts into claims.yaml (docs/plans/claim-verification-ui.md,
// "Operator script"). Run through tsx:
//
//   npm run reviews:apply -- --from export.json [--from more.json] [--min 2] [--write]
//   npm run reviews:apply -- --rehash <claim-id>
//
// Without --write it only reports. With --write it sets status, last_reviewed
// and review_hash on qualifying claims, demotes verified claims whose
// current-hash verdicts no longer qualify, and proves the result by
// re-parsing before anything is written. It never changes claim text.
// The logic lives in src/lib/comment/apply-reviews.ts, which is tested.

import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { settings } from "../src/comment-tool/settings";
import {
  applyUpdates,
  layoutProblem,
  mergeExports,
  parseExport,
  planApply,
  proveUpdates,
  updatesFor,
  type ClaimUpdate,
} from "../src/lib/comment/apply-reviews";
import { claimHash } from "../src/lib/comment/claim-hash";
import { parseClaimsYaml } from "../src/lib/comment/claims-file";
import type { Claim } from "../src/lib/comment/types";

const CLAIMS = "src/comment-tool/claims.yaml";
const themeIds = settings.themes.map((t) => t.id);
const today = new Date().toISOString().slice(0, 10);

function die(msg: string): never {
  console.error(msg);
  process.exit(1);
}

// ---------------------------------------------------------------- args

const args = process.argv.slice(2);
const froms: string[] = [];
let min = settings.verify.minVerified;
let write = false;
let rehash: string | undefined;
for (let i = 0; i < args.length; i++) {
  const a = args[i]!;
  if (a === "--from") froms.push(args[++i] ?? "");
  else if (a === "--min") min = Number(args[++i]);
  else if (a === "--write") write = true;
  else if (a === "--rehash") rehash = args[++i];
  else die(`Unknown argument ${a}`);
}
if (!Number.isInteger(min) || min < 1) die("--min must be a whole number ≥ 1");
if (!rehash && !froms.length)
  die("Give --from <export.json> (repeatable) or --rehash <id>");

// ---------------------------------------------------------------- load

const original = readFileSync(CLAIMS, "utf8").replace(/\r\n?/g, "\n");
const bank = parseClaimsYaml(original, themeIds, {
  onWarning: () => undefined,
});
const layout = layoutProblem(original);
if (layout) die(layout);

function commit(updates: ClaimUpdate[]): void {
  const text = applyUpdates(original, updates);
  try {
    proveUpdates(bank, text, updates, themeIds);
  } catch (e) {
    die(e instanceof Error ? e.message : String(e));
  }
  const tmp = `${CLAIMS}.tmp`;
  writeFileSync(tmp, text, { encoding: "utf8" });
  renameSync(tmp, CLAIMS);
}

// ---------------------------------------------------------------- --rehash

if (rehash) {
  const c = bank.find((x) => x.id === rehash);
  if (!c) die(`No claim ${rehash}`);
  console.log(`\n${c.id}\n\n  ${c.claim}\n\n  source: ${c.source}`);
  if (c.isp_ref) console.log(`  isp_ref: ${c.isp_ref}`);
  if (c.legal_hook) console.log(`  legal_hook: ${c.legal_hook}`);
  console.log(`  suggested_ask: ${c.suggested_ask}\n`);
  const h = claimHash(c);
  if (c.review_hash === h) {
    console.log("review_hash already matches; nothing to do.");
    process.exit(0);
  }
  commit([{ id: c.id, review_hash: h }]);
  console.log(
    `Stamped review_hash on ${c.id}. You are attesting that the text above is still what was verified.`,
  );
  process.exit(0);
}

// ---------------------------------------------------------------- --from

const exports = froms.map((f) => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(f, "utf8").replace(/^﻿/, ""));
  } catch (e) {
    die(`${f}: ${e instanceof Error ? e.message : String(e)}`);
  }
  try {
    return { label: f, data: parseExport(parsed, f) };
  } catch (e) {
    die(e instanceof Error ? e.message : String(e));
  }
});
const rows = mergeExports(exports);
const plan = planApply(bank, rows, min);

const list = (title: string, cs: Claim[], extra?: (c: Claim) => string) => {
  if (!cs.length) return;
  console.log(`\n${title} (${cs.length})`);
  for (const c of cs) console.log(`  ${c.id}${extra ? "  " + extra(c) : ""}`);
};
const verdicts = (c: Claim) => {
  const s = plan.summary.get(c.id)!;
  const parts = [`verified by ${s.verifiedBy.length}`];
  for (const n of s.needsChange)
    parts.push(`needs_change (${n.reviewer}): ${n.notes || "no note"}`);
  if (s.cannotVerify.length)
    parts.push(`cannot_verify by ${s.cannotVerify.length}`);
  return parts.join("; ");
};

console.log(
  `Exports: ${froms.join(", ")} · ${rows.length} rows · --min ${min}`,
);
list("Will be marked verified", plan.promote, verdicts);
list("Will be demoted to draft", plan.demote, verdicts);
list("Edited since verified (fix by hand or --rehash)", plan.edited);
list(
  "Verified in YAML but no verdicts in these exports (left alone)",
  plan.noVerdicts,
);
list("Reviewed but not yet qualifying", plan.notYet, verdicts);
list(
  "Qualifies, but held back until its law claim is verified",
  plan.blockedByLaw,
  (c) => `pairs with ${c.pairs_with}`,
);

const updates = updatesFor(plan, today);
if (!updates.length) console.log("\nNothing to write.");
if (!write) {
  console.log("\nDry run. Add --write to apply.");
  process.exit(0);
}
if (updates.length) {
  commit(updates);
  console.log(
    `\nWrote ${CLAIMS} (${updates.length} claims). Run npm test, then commit.`,
  );
}
