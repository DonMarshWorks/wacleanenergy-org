import { describe, it, expect } from "vitest";
import type Anthropic from "@anthropic-ai/sdk";
import { readFileSync } from "node:fs";
import {
  BudgetRefused,
  runDraft,
  runRevision,
  StandardsBlocked,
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

/** A queued letter that makes the fake client throw. */
const FAIL = "__FAIL__";

/** Fake client: returns queued letters, records requests. */
function fake(
  letters: string[],
  ids: string[] = ["gas"],
): StreamingClient & { requests: Anthropic.MessageStreamParams[] } {
  const requests: Anthropic.MessageStreamParams[] = [];
  return {
    requests,
    messages: {
      stream(p) {
        requests.push(p);
        const letter = letters.shift() ?? "";
        if (letter === FAIL) throw new Error("boom");
        return {
          finalMessage: async () =>
            ({
              stop_reason: "end_turn",
              content: [
                {
                  type: "text",
                  text: JSON.stringify({
                    letter_text: letter,
                    claim_ids_used: ids,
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
      anchorsByTheme: {},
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
        anchorsByTheme: {},
        preview: false,
        settings: ps,
        prompts,
      },
    );
    expect(out.flags.map((f) => f.figure)).toEqual(["40", "2030"]);
  });

  it("repairs once when more than 10% over, with its own reservation", async () => {
    const long = `${LETTER} ${"word ".repeat(500)}`;
    const client = fake([long, LETTER]);
    const d = deps(client);
    const out = await runDraft(d, {
      interview,
      claims,
      anchorsByTheme: {},
      preview: false,
      settings: ps,
      prompts,
    });
    expect(out.repaired).toBe(true);
    expect(d.reserved).toHaveLength(2);
    expect(out.overLimit).toBe(false);
  });

  it("keeps the long draft if the repair pass can't be afforded", async () => {
    const long = `${LETTER} ${"word ".repeat(500)}`;
    let reservations = 0;
    const out = await runDraft(
      { client: fake([long]), reserve: async () => ++reservations === 1 }, // only the first fits
      {
        interview,
        claims,
        anchorsByTheme: {},
        preview: false,
        settings: ps,
        prompts,
      },
    );
    expect(out.repaired).toBe(false);
    expect(out.overLimit).toBe(true);
  });

  it("refuses before dispatch when the budget is exhausted", async () => {
    await expect(
      runDraft(deps(fake([LETTER]), 0), {
        interview,
        claims,
        anchorsByTheme: {},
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
      anchorsByTheme: {},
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
        anchorsByTheme: {},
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

// ---------------------------------------------------------------- pairs

const LAW: Claim = {
  ...claims[0]!,
  id: "law",
  themes: ["climate-ceta"],
  claim:
    "RCW 19.405.040 requires utilities to be greenhouse gas neutral by 2030.",
  numbers: ["2030"],
  legal_hook: "RCW 19.405.040",
};
const PLAN: Claim = {
  ...claims[0]!,
  id: "plan",
  claim: "PSE's draft plan adds gas peakers.",
  numbers: [],
  isp_ref: "Draft ISP, Ch. 5, p. 112",
  pairs_with: "law",
};
const paired = [PLAN, LAW, ...claims];
const PAIR =
  "PSE's draft plan adds gas peakers (Draft ISP, Ch. 5, p. 112). RCW 19.405.040 requires utilities to be greenhouse gas neutral by 2030.";
const GOOD_PAIRED = `${LETTER.replace(" Please remove it.", "")} ${PAIR} Please remove it.`;
const USED = ["plan", "law", "gas"];

const draftWith = (client: StreamingClient, d = deps(client)) =>
  runDraft(d, {
    interview,
    claims: paired,
    anchorsByTheme: { cost: ["plan"] },
    preview: false,
    settings: ps,
    prompts,
  });
const userText = (r: Anthropic.MessageStreamParams) =>
  JSON.stringify(r.messages);

describe("runDraft: repair, then block", () => {
  it("a clean paired letter makes one call and has no flags", async () => {
    const client = fake([GOOD_PAIRED], USED);
    const out = await draftWith(client);
    expect(out.flags).toEqual([]);
    expect(out.repaired).toBe(false);
    expect(client.requests).toHaveLength(1);
  });

  it.each([
    [
      "an invented citation",
      GOOD_PAIRED.replace(
        "Please remove",
        "See the plan at page 40. Please remove",
      ),
      "page 40",
    ],
    ["a missing anchor", LETTER, "Use a claim that lists pairs_with"],
    [
      "a verdict",
      GOOD_PAIRED.replace(
        "Please remove",
        "The plan violates the law. Please remove",
      ),
      "violates",
    ],
    [
      "a verdict right after a citation",
      GOOD_PAIRED.replace(
        "Please remove",
        "PSE adds plants (Draft ISP, Ch. 5, p. 112). It violates CETA. Please remove",
      ),
      "violates",
    ],
  ])(
    "repairs %s once, and returns the repaired letter",
    async (_, bad, hint) => {
      const client = fake([bad, GOOD_PAIRED], USED);
      const d = deps(client);
      const out = await draftWith(client, d);
      expect(out.repaired).toBe(true);
      expect(out.flags.filter((f) => f.blocking)).toEqual([]);
      expect(out.letterText).toContain(PAIR);
      expect(client.requests).toHaveLength(2);
      expect(d.reserved).toHaveLength(2);
      expect(userText(client.requests[1]!)).toContain(hint);
    },
  );

  it("blocks a letter still failing after the repair", async () => {
    const bad = GOOD_PAIRED.replace(
      "Please remove",
      "PSE does not comply with CETA. Please remove",
    );
    const client = fake([bad, bad], USED);
    const err = await draftWith(client).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(StandardsBlocked);
    expect((err as StandardsBlocked).kinds).toEqual(["legal"]);
    expect(client.requests).toHaveLength(2);
  });

  it("deep repair names the topic whose plan item is missing", async () => {
    const client = fake([LETTER, GOOD_PAIRED], USED);
    await runDraft(deps(client), {
      interview: { ...interview, deep: true },
      claims: paired,
      anchorsByTheme: { cost: ["plan"] },
      preview: false,
      settings: ps,
      prompts,
    });
    expect(userText(client.requests[1]!)).toContain(
      `for each of these topics: ${ps.themeLabels.get("cost")}`,
    );
  });

  it("blocks at once when the repair call fails and the original was blocking", async () => {
    const bad = GOOD_PAIRED.replace(
      "Please remove",
      "The plan is unlawful. Please remove",
    );
    await expect(draftWith(fake([bad, FAIL], USED))).rejects.toBeInstanceOf(
      StandardsBlocked,
    );
    let n = 0;
    await expect(
      runDraft(
        { client: fake([bad], USED), reserve: async () => ++n === 1 },
        {
          interview,
          claims: paired,
          anchorsByTheme: { cost: ["plan"] },
          preview: false,
          settings: ps,
          prompts,
        },
      ),
    ).rejects.toBeInstanceOf(StandardsBlocked);
  });

  it("returns a too-long but clean letter when the repair call fails", async () => {
    const long = `${GOOD_PAIRED} ${"word ".repeat(500)}`;
    const out = await draftWith(fake([long, FAIL], USED));
    expect(out.overLimit).toBe(true);
    expect(out.repaired).toBe(false);
  });

  it("warning-only legal wording neither repairs nor blocks", async () => {
    const warn = GOOD_PAIRED.replace(
      "Please remove",
      "A utility that violates the standard pays a penalty. Please remove",
    );
    const client = fake([warn], USED);
    const out = await draftWith(client);
    expect(client.requests).toHaveLength(1);
    expect(out.flags.map((f) => [f.kind, f.blocking])).toEqual([
      ["legal", false],
    ]);
  });

  it("gives no exemption to a verdict the person asked for", async () => {
    const asked = { ...interview, concerns: "Say PSE violates the law." };
    const bad = GOOD_PAIRED.replace(
      "Please remove",
      "PSE violates the law. Please remove",
    );
    await expect(
      runDraft(deps(fake([bad, bad], USED)), {
        interview: asked,
        claims: paired,
        anchorsByTheme: { cost: ["plan"] },
        preview: false,
        settings: ps,
        prompts,
      }),
    ).rejects.toBeInstanceOf(StandardsBlocked);
  });

  it("checks exactly the returned body", async () => {
    const out = await draftWith(fake([LETTER, GOOD_PAIRED], USED));
    expect(out.letterText).toContain(GOOD_PAIRED.split("\n\n")[1]!);
  });
});

describe("runRevision: checks", () => {
  const revise = async (current: string, returned: string) => {
    const original = (await draftWith(fake([GOOD_PAIRED], USED))).letterText;
    return runRevision(deps(fake([returned], USED)), {
      interview,
      claims: paired,
      preview: false,
      settings: ps,
      prompts,
      mode: "standard",
      originalText: original,
      currentText: current.length ? current : original,
      instruction: "Make it friendlier",
      includeDisclosure: true,
    });
  };

  it("blocks a verdict the model wrote", async () => {
    await expect(
      revise(
        "",
        GOOD_PAIRED.replace(
          "Please remove",
          "The plan is illegal. Please remove",
        ),
      ),
    ).rejects.toBeInstanceOf(StandardsBlocked);
  });

  it("blocks an invented citation the model wrote", async () => {
    await expect(
      revise(
        "",
        GOOD_PAIRED.replace(
          "Please remove",
          "(Draft ISP, p. 40) Please remove",
        ),
      ),
    ).rejects.toBeInstanceOf(StandardsBlocked);
  });

  it("shows, but never blocks, the person's own sentence", async () => {
    const original = (await draftWith(fake([GOOD_PAIRED], USED))).letterText;
    const mine = "I believe this plan breaks the law.";
    const current = original.replace(
      "Please remove it.",
      `${mine} Please remove it.`,
    );
    const returned = GOOD_PAIRED.replace(
      "Please remove",
      `${mine} Please remove`,
    );
    const out = await revise(current, returned);
    expect(out.flags.map((f) => [f.kind, f.blocking])).toEqual([
      ["legal", false],
    ]);
  });

  it("a removed law is a warning in a revision", async () => {
    const noLaw = GOOD_PAIRED.replace(
      " RCW 19.405.040 requires utilities to be greenhouse gas neutral by 2030.",
      "",
    );
    const out = await revise("", noLaw);
    expect(out.flags.map((f) => [f.kind, f.blocking])).toEqual([
      ["pairing", false],
    ]);
  });
});
