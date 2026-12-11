// Sample-person harness (brief §8). Runs every persona in people.json
// through the production pipeline (same prompt, model call, shorten pass,
// figure check and composition) with the real Anthropic API, in preview
// claim mode, and writes docs/comment-tool/samples/.
//
//   npm run samples                      # effort "low" (production setting)
//   SAMPLE_EFFORT=medium npm run samples # comparison run → samples/effort-medium/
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
import { createClient, type StreamingClient } from "../../src/lib/comment/generate";
import { validateInterview } from "../../src/lib/comment/interview";
import { runDraft, runRevision, type PipelineOutput } from "../../src/lib/comment/pipeline";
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
function withEffort(client: StreamingClient, effort: string | undefined): StreamingClient {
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

function md(out: PipelineOutput, kind: "Draft" | "Revision", seconds: number): string {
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
    `- Words (body): ${out.words} / ${out.maxWords}${out.overLimit ? " — OVER LIMIT" : ""}${out.shortened ? " (shortened once)" : ""}`,
    `- Claims used: ${out.claimIdsUsed.join(", ")}`,
    `- Flags: ${out.flags.length ? out.flags.map((f) => `\`${f.figure}\``).join(", ") : "none"}`,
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
    const outDir = effort ? `docs/comment-tool/samples/effort-${effort}` : "docs/comment-tool/samples";
    mkdirSync(outDir, { recursive: true });

    const people = JSON.parse(readFileSync("scripts/samples/people.json", "utf8")) as Person[];
    const only = process.env.SAMPLE_ONLY?.split(",");
    const claims = usableClaims(
      parseClaimsYaml(readFileSync("src/comment-tool/claims.yaml", "utf8"), themeIds),
      "preview",
      false,
    );
    const client = withEffort(createClient(apiKey()), effort);
    const ps = pipelineSettingsFrom(settings);
    const deps = { client, reserve: async () => true };
    const rows: string[] = [];
    let totalCents = 0;

    for (const p of people) {
      if (only && !only.includes(p.id)) continue;
      const v = validateInterview(p.interview, themeIds, settings.limits.maxThemes);
      if (!v.ok) throw new Error(`${p.id}: ${JSON.stringify(v.errors)}`);
      const iv = v.value;
      const mode = iv.deep ? "deep" : "standard";
      const selected = selectClaims(claims, iv.themes, mode);
      const sections: string[] = [
        `# ${p.label}`,
        "",
        `Persona \`${p.id}\` · mode **${mode}** · effort **${effort ?? "low"}** · themes ${iv.themes.join(", ")}`,
        "",
        "## Interview (fictional person)",
        "",
        "```json",
        JSON.stringify(p.interview, null, 2),
        "```",
        "",
      ];
      let row = `| [${p.id}](${p.id}.md) | ${mode} |`;
      try {
        let t0 = Date.now();
        const draft = await runDraft(deps, {
          interview: iv,
          claims: selected,
          preview: true,
          settings: ps,
          prompts,
        });
        sections.push(md(draft, "Draft", (Date.now() - t0) / 1000));
        const cents = draft.calls.reduce(
          (s, c) => s + (c.usage ? actualCents(c.usage, settings.budget.pricing) : 0),
          0,
        );
        totalCents += cents;
        row += ` ${draft.words} | ${draft.claimIdsUsed.length} | ${draft.flags.map((f) => `\`${f.figure}\``).join(" ") || "—"} |`;
        if (p.revision) {
          sections.push(`Revision instruction: “${p.revision.instruction}”`, "");
          t0 = Date.now();
          const rev = await runRevision(deps, {
            interview: iv,
            claims: selected,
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
          totalCents += rev.calls.reduce(
            (s, c) => s + (c.usage ? actualCents(c.usage, settings.budget.pricing) : 0),
            0,
          );
          row += " revised |";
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
        `Generated ${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC with placeholder claims (preview mode), model ${settings.budget.pricing.model}.`,
        "All people are fictional. Review each letter against the brief's checklist:",
        "no invented facts or personal details, flags work, letters sound like the person",
        "and differ because the people differ, and length limits hold.",
        "",
        "| Persona | Mode | Words | Claims | Flags | Revision | Draft cost |",
        "|---|---|---|---|---|---|---|",
        ...rows,
        "",
        `Total actual cost: ${totalCents.toFixed(1)}¢`,
        "",
      ].join("\n"),
    );
  },
  30 * 60 * 1000,
);
