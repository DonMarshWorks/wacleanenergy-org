import { describe, it, expect } from "vitest";
import type Anthropic from "@anthropic-ai/sdk";
import { readFileSync } from "node:fs";
import {
  BudgetRefused,
  runDraft,
  runRevision,
  type PipelineDeps,
} from "./pipeline";
import { pipelineSettingsFrom } from "./config";
import { settings } from "../../comment-tool/settings";
import type { StreamingClient } from "./generate";
import type { Claim, Interview } from "./types";

const prompts = {
  system: readFileSync("src/comment-tool/system-prompt.md", "utf8"),
  revise: readFileSync("src/comment-tool/revise-prompt.md", "utf8"),
};
const ps = pipelineSettingsFrom(settings);

const claims: Claim[] = [
  {
    id: "gas",
    themes: ["cost"],
    audience: "general",
    claim: "PSE adds 123 MW at $4.56 billion.",
    source: "Draft ISP",
    source_url: "https://example.org/isp",
    numbers: ["123 MW", "$4.56 billion"],
    suggested_ask: "Remove it.",
    confidence: "high",
    status: "verified",
    last_reviewed: "2026-12-11",
  },
];
const interview: Interview = {
  name: "Ana Ruiz",
  city: "Kent",
  customer: "electric",
  experiences: [],
  concerns: "My bill went up $80 this winter and I worry about gas plants.",
  themes: ["cost"],
  deep: false,
};

/** Fake client: returns queued letters, records requests. */
function fake(
  letters: string[],
): StreamingClient & { requests: Anthropic.MessageStreamParams[] } {
  const requests: Anthropic.MessageStreamParams[] = [];
  return {
    requests,
    messages: {
      stream(p) {
        requests.push(p);
        const letter = letters.shift() ?? "";
        return {
          finalMessage: async () =>
            ({
              stop_reason: "end_turn",
              content: [
                {
                  type: "text",
                  text: JSON.stringify({
                    letter_text: letter,
                    claim_ids_used: ["gas"],
                  }),
                },
              ],
              usage: { input_tokens: 100, output_tokens: 50 },
            }) as unknown as Anthropic.Message,
        };
      },
    },
  };
}

const deps = (
  client: StreamingClient,
  budget = Infinity,
): PipelineDeps & { reserved: number[] } => {
  const reserved: number[] = [];
  let left = budget;
  return {
    client,
    reserved,
    reserve: async (c) => {
      if (c > left) return false;
      left -= c;
      reserved.push(c);
      return true;
    },
  };
};

const LETTER = `${settings.salutation}\n\nThis is my comment on PSE's 2027 Draft Integrated System Plan, Docket U-240841. I live in Kent and my bill went up $80. PSE adds 123 MW at $4.56 billion. Please remove it.`;

describe("runDraft", () => {
  it("composes, fact-checks, and never sends the name", async () => {
    const client = fake([LETTER]);
    const d = deps(client);
    const out = await runDraft(d, {
      interview,
      claims,
      preview: false,
      settings: ps,
      prompts,
    });
    expect(out.flags).toEqual([]);
    expect(out.letterText).toContain(
      "Sincerely,\nAna Ruiz\nKent\nPSE electric customer",
    );
    expect(out.letterText).toContain(settings.disclosureLine);
    expect(out.letterText).toContain(
      "Sources:\n- Draft ISP: https://example.org/isp",
    );
    expect(JSON.stringify(client.requests)).not.toContain("Ana Ruiz");
    expect(d.reserved).toHaveLength(1);
  });

  it("flags figures that aren't in the claims or the answers", async () => {
    const out = await runDraft(
      deps(fake([`${LETTER} PSE plans 40 gas plants by 2030.`])),
      {
        interview,
        claims,
        preview: false,
        settings: ps,
        prompts,
      },
    );
    expect(out.flags.map((f) => f.figure)).toEqual(["40", "2030"]);
  });

  it("shortens once when more than 10% over, with its own reservation", async () => {
    const long = `${LETTER} ${"word ".repeat(500)}`;
    const client = fake([long, LETTER]);
    const d = deps(client);
    const out = await runDraft(d, {
      interview,
      claims,
      preview: false,
      settings: ps,
      prompts,
    });
    expect(out.shortened).toBe(true);
    expect(d.reserved).toHaveLength(2);
    expect(out.overLimit).toBe(false);
  });

  it("keeps the long draft if the shorten pass can't be afforded", async () => {
    const long = `${LETTER} ${"word ".repeat(500)}`;
    let reservations = 0;
    const out = await runDraft(
      { client: fake([long]), reserve: async () => ++reservations === 1 }, // only the first fits
      { interview, claims, preview: false, settings: ps, prompts },
    );
    expect(out.shortened).toBe(false);
    expect(out.overLimit).toBe(true);
  });

  it("refuses before dispatch when the budget is exhausted", async () => {
    await expect(
      runDraft(deps(fake([LETTER]), 0), {
        interview,
        claims,
        preview: false,
        settings: ps,
        prompts,
      }),
    ).rejects.toMatchObject({ dispatched: false });
    expect(new BudgetRefused(true).dispatched).toBe(true);
  });

  it("marks preview letters", async () => {
    const out = await runDraft(deps(fake([LETTER])), {
      interview,
      claims,
      preview: true,
      settings: ps,
      prompts,
    });
    expect(out.letterText.startsWith("[PREVIEW")).toBe(true);
  });
});

describe("runRevision", () => {
  it("keeps the person's sentences, allows their figures, strips the signature", async () => {
    const original = (
      await runDraft(deps(fake([LETTER])), {
        interview,
        claims,
        preview: false,
        settings: ps,
        prompts,
      })
    ).letterText;
    const current = original.replace(
      "Please remove it.",
      "I have 2 kids at home. Please remove it.",
    );
    const client = fake([
      `${LETTER.replace("Please remove it.", "I have 2 kids at home. Please remove it.")}`,
    ]);
    const out = await runRevision(deps(client), {
      interview,
      claims,
      preview: false,
      settings: ps,
      prompts,
      mode: "standard",
      originalText: original,
      currentText: current,
      instruction: "Make it friendlier",
      includeDisclosure: false,
    });
    const sent = JSON.stringify(client.requests[0]);
    expect(sent).toContain("I have 2 kids at home.");
    expect(sent).toContain("This is a revision");
    expect(sent).not.toContain("Ana Ruiz");
    expect(out.flags).toEqual([]);
    expect(out.letterText).not.toContain(settings.disclosureLine);
  });
});
