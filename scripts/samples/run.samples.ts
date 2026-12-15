// Sample-person harness (brief §8). Runs every persona in people.json
// through the production pipeline (same prompt, model call, checks,
// repair pass and composition) with the real Anthropic API, in preview
// claim mode, and writes docs/comment-tool/samples/.
//
//   npm run samples                      # effort "low" (production setting)
//   SAMPLE_EFFORT=medium npm run samples # comparison run → samples/effort-medium/
//
// Plan-citation runs (docs/plans/plan-citations.md §11):
//   SAMPLE_CLAIMS=scripts/samples/fixture-plan-claims.yaml  appended to the bank
//   SAMPLE_PEOPLE=a.json,b.json                             persona files
//   SAMPLE_OUT=docs/comment-tool/samples/plan-citations     output folder
//   SAMPLE_ONLY=id1,id2                                     a subset
//
// Needs ANTHROPIC_API_KEY in the environment or in .dev.vars. Costs about
// $0.25–0.50 per run. Not part of `npm test`.

import { test } from "vitest";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import type Anthropic from "@anthropic-ai/sdk";
import { settings } from "../../src/comment-tool/settings";
import { parseClaimsYaml } from "../../src/lib/comment/claims-file";
import { selectClaims, usableClaims } from "../../src/lib/comment/claims";
import { pipelineSettingsFrom } from "../../src/lib/comment/config";
import {
  createClient,
  type StreamingClient,
} from "../../src/lib/comment/generate";
import { validateInterview } from "../../src/lib/comment/interview";
import {
  runDraft,
  runRevision,
  StandardsBlocked,
  type PipelineOutput,
} from "../../src/lib/comment/pipeline";
import { actualCents } from "../../src/lib/comment/budget";

interface Person {
  id: string;
  label: string;
  interview: Record<string, unknown>;
  revision?: { instruction: string };
}

function apiKey(): string {
  if (process.env.ANTHROPIC_API_KEY) return process.env.ANTHROPIC_API_KEY;
  const line = readFileSync(".dev.vars", "utf8")
    .split(/\r?\n/)
    .find((l) => l.startsWith("ANTHROPIC_API_KEY="));
  const key = line?.slice("ANTHROPIC_API_KEY=".length).trim();
  if (!key) throw new Error("Set ANTHROPIC_API_KEY or add it to .dev.vars");
  return key;
}

/** Wraps the client to override effort for comparison runs. */
function withEffort(
  client: StreamingClient,
  effort: string | undefined,
): StreamingClient {
  if (!effort) return client;
  return {
    messages: {
      stream: (p: Anthropic.MessageStreamParams) =>
        client.messages.stream({
          ...p,
          output_config: { ...p.output_config, effort: effort as "low" },
        }),
    },
  };
}

const themeIds = settings.themes.map((t) => t.id);
const prompts = {
  system: readFileSync("src/comment-tool/system-prompt.md", "utf8"),
  revise: readFileSync("src/comment-tool/revise-prompt.md", "utf8"),
};

const flagList = (out: PipelineOutput) =>
  out.flags.length
    ? out.flags
        .map((f) => `${f.kind}${f.blocking ? "!" : ""} \`${f.figure}\``)
        .join(", ")
    : "none";

const centsOf = (calls: PipelineOutput["calls"]) =>
  calls.reduce(
    (s, c) => s + (c.usage ? actualCents(c.usage, settings.budget.pricing) : 0),
    0,
  );

function blockedMd(e: StandardsBlocked, kind: "Draft" | "Revision"): string {
  const calls = e.calls.map((c) => c.label).join(", ");
  return `## ${kind}: BLOCKED\n\n- Blocking kinds: ${e.kinds.join(", ")}\n- Calls: ${calls}\n`;
}

function md(
  out: PipelineOutput,
  kind: "Draft" | "Revision",
  seconds: number,
): string {
  const usage = out.calls
    .map(
      (c) =>
        `${c.label}: ${c.usage?.input_tokens ?? "?"} in / ${c.usage?.output_tokens ?? "?"} out, ` +
        `${c.usage ? actualCents(c.usage, settings.budget.pricing).toFixed(2) : "?"}¢ actual, ${c.cents}¢ reserved`,
    )
    .join("; ");
  return [
    `## ${kind}`,
    "",
    `- Words (body): ${out.words} / ${out.maxWords}${out.overLimit ? " — OVER LIMIT" : ""}${out.repaired ? " (repaired once)" : ""}`,
    `- Claims used: ${out.claimIdsUsed.join(", ")}`,
    `- Flags: ${flagList(out)}`,
    `- Calls: ${usage}`,
    `- Time: ${seconds.toFixed(1)} s`,
    "",
    "```text",
    out.letterText,
    "```",
    "",
  ].join("\n");
}

test(
  "sample people",
  async () => {
    const effort = process.env.SAMPLE_EFFORT;
    const outDir =
      process.env.SAMPLE_OUT ??
      (effort
        ? `docs/comment-tool/samples/effort-${effort}`
        : "docs/comment-tool/samples");
    mkdirSync(outDir, { recursive: true });

    const peopleFiles = (
      process.env.SAMPLE_PEOPLE ?? "scripts/samples/people.json"
    ).split(",");
    const people = peopleFiles.flatMap(
      (f) => JSON.parse(readFileSync(f.trim(), "utf8")) as Person[],
    );
    const only = process.env.SAMPLE_ONLY?.split(",");
    // The fixture is appended to the real bank text, so its pairs_with can
    // name real law claims and every build rule still runs.
    const fixture = process.env.SAMPLE_CLAIMS;
    const bankText =
      readFileSync("src/comment-tool/claims.yaml", "utf8") +
      (fixture ? `\n${readFileSync(fixture, "utf8")}` : "");
    const claims = usableClaims(
      parseClaimsYaml(bankText, themeIds, {
        onWarning: (w) => console.warn(w),
      }),
      "preview",
      false,
    );
    const client = withEffort(createClient(apiKey()), effort);
    const ps = pipelineSettingsFrom(settings);
    const deps = { client, reserve: async () => true };
    const rows: string[] = [];
    let totalCents = 0;
    let drafts = 0;
    let repaired = 0;
    let blocked = 0;

    for (const p of people) {
      if (only && !only.includes(p.id)) continue;
      const v = validateInterview(
        p.interview,
        themeIds,
        settings.limits.maxThemes,
      );
      if (!v.ok) throw new Error(`${p.id}: ${JSON.stringify(v.errors)}`);
      const iv = v.value;
      const mode = iv.deep ? "deep" : "standard";
      const selection = selectClaims(claims, iv.themes, mode);
      const anchors = Object.entries(selection.anchorsByTheme)
        .map(([t, ids]) => `${t}: ${ids.join(", ") || "none"}`)
        .join("; ");
      const sections: string[] = [
        `# ${p.label}`,
        "",
        `Persona \`${p.id}\` · mode **${mode}** · effort **${effort ?? "low"}** · themes ${iv.themes.join(", ")}`,
        "",
        `Claims sent (${selection.claims.length}): ${selection.claims.map((c) => c.id).join(", ")}`,
        "",
        `Anchors: ${anchors}`,
        "",
        "## Interview (fictional person)",
        "",
        "```json",
        JSON.stringify(p.interview, null, 2),
        "```",
        "",
      ];
      let row = `| [${p.id}](${p.id}.md) | ${mode} |`;
      drafts++;
      try {
        let t0 = Date.now();
        let draft: PipelineOutput;
        try {
          draft = await runDraft(deps, {
            interview: iv,
            claims: selection.claims,
            anchorsByTheme: selection.anchorsByTheme,
            preview: true,
            settings: ps,
            prompts,
          });
        } catch (e) {
          if (!(e instanceof StandardsBlocked)) throw e;
          blocked++;
          if (e.calls.some((c) => c.label === "repair")) repaired++;
          const cents = centsOf(e.calls);
          totalCents += cents;
          sections.push(blockedMd(e, "Draft"));
          row += ` — | — | BLOCKED (${e.kinds.join(", ")}) | — | ${cents.toFixed(2)}¢ |`;
          writeFileSync(`${outDir}/${p.id}.md`, sections.join("\n"));
          rows.push(row);
          console.log(row);
          continue;
        }
        if (draft.repaired) repaired++;
        sections.push(md(draft, "Draft", (Date.now() - t0) / 1000));
        const cents = centsOf(draft.calls);
        totalCents += cents;
        row += ` ${draft.words}${draft.repaired ? " (repaired)" : ""} | ${draft.claimIdsUsed.length} | ${flagList(draft)} |`;
        if (p.revision) {
          sections.push(
            `Revision instruction: “${p.revision.instruction}”`,
            "",
          );
          t0 = Date.now();
          try {
            const rev = await runRevision(deps, {
              interview: iv,
              claims: selection.claims,
              preview: true,
              settings: ps,
              prompts,
              mode,
              originalText: draft.letterText,
              currentText: draft.letterText,
              instruction: p.revision.instruction,
              includeDisclosure: true,
            });
            sections.push(md(rev, "Revision", (Date.now() - t0) / 1000));
            totalCents += centsOf(rev.calls);
            row += " revised |";
          } catch (e) {
            if (!(e instanceof StandardsBlocked)) throw e;
            totalCents += centsOf(e.calls);
            sections.push(blockedMd(e, "Revision"));
            row += ` revision BLOCKED (${e.kinds.join(", ")}) |`;
          }
        } else {
          row += " |";
        }
        row += ` ${cents.toFixed(2)}¢ |`;
      } catch (e) {
        sections.push(`## FAILED\n\n${String(e)}\n`);
        row += ` FAILED: ${String(e).slice(0, 80)} | | | | |`;
      }
      writeFileSync(`${outDir}/${p.id}.md`, sections.join("\n"));
      rows.push(row);
      console.log(row);
    }

    writeFileSync(
      `${outDir}/index.md`,
      [
        `# Sample people — effort ${effort ?? "low"}`,
        "",
        `Generated ${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC in preview mode, model ${settings.budget.pricing.model}${fixture ? `, with the TEST ONLY fictional plan claims in \`${fixture}\` (invented page numbers and figures)` : ""}.`,
        "All people are fictional. Review each letter against the brief's checklist:",
        "no invented facts or personal details, flags work, letters sound like the person",
        "and differ because the people differ, and length limits hold.",
        "",
        "| Persona | Mode | Words | Claims | Flags | Revision | Draft cost |",
        "|---|---|---|---|---|---|---|",
        ...rows,
        "",
        `Drafts: ${drafts}. Repair pass ran: ${repaired}. Blocked: ${blocked}.`,
        "",
        `Total actual cost: ${totalCents.toFixed(1)}¢`,
        "",
      ].join("\n"),
    );
  },
  30 * 60 * 1000,
);
