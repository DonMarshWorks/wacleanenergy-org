import { describe, it, expect } from "vitest";
import {
  composeLetter,
  ensureDocketLine,
  extractBody,
  PREVIEW_BANNER,
  signatureBlock,
  sourcesBlock,
  toggleDisclosure,
  wordCount,
} from "./letter";

const DISCLOSURE =
  "I prepared this comment with help from the Washington Clean Energy Coalition's comment guide.";
const settings = { docket: "U-240841", disclosureLine: DISCLOSURE };
const body =
  "To PSE:\n\nThis is my comment on Docket U-240841.\n\nPlease remove the gas plant.";
const used = [
  {
    id: "a",
    claim: "x",
    source: "Draft ISP",
    source_url: "https://example.org/a",
  },
  {
    id: "b",
    claim: "y",
    source: "Draft ISP",
    source_url: "https://example.org/a",
  },
  { id: "c", claim: "z", source: "Study" },
];

describe("composeLetter / extractBody", () => {
  const full = composeLetter({
    body,
    interview: { name: "Ana Ruiz", city: "Kent", customer: "both" },
    claimsUsed: used,
    includeDisclosure: true,
    preview: true,
    settings,
  });

  it("adds banner, disclosure, signature and de-duplicated sources", () => {
    expect(full.startsWith(PREVIEW_BANNER)).toBe(true);
    expect(full).toContain(
      `${DISCLOSURE}\n\nSincerely,\nAna Ruiz\nKent\nPSE electric and natural gas customer`,
    );
    expect(
      full.endsWith("Sources:\n- Draft ISP: https://example.org/a\n- Study"),
    ).toBe(true);
  });

  it("round-trips the body and drops the name", () => {
    const b = extractBody(full, DISCLOSURE);
    expect(b).toBe(body);
    expect(b).not.toContain("Ana Ruiz");
  });

  it("cuts at the sources heading if the sign-off was deleted", () => {
    const edited = full.replace(
      "Sincerely,\nAna Ruiz\nKent\nPSE electric and natural gas customer\n\n",
      "",
    );
    expect(extractBody(edited, DISCLOSURE)).toBe(body);
  });
});

describe("ensureDocketLine", () => {
  it("leaves a letter that names the docket alone", () => {
    expect(ensureDocketLine(body, "U-240841")).toBe(body);
  });
  it("inserts a Re: line after the salutation otherwise", () => {
    const out = ensureDocketLine(
      "To PSE:\n\nHello.\n\nMore.\n\nEven more.",
      "U-240841",
    );
    expect(out.split("\n")[2]).toBe(
      "Re: PSE 2027 Draft Integrated System Plan, Docket U-240841",
    );
  });
});

describe("signature and sources", () => {
  it("omits the customer phrase when not a customer", () => {
    expect(signatureBlock({ name: "A", city: "B", customer: "not sure" })).toBe(
      "Sincerely,\nA\nB",
    );
  });
  it("is empty without claims", () => {
    expect(sourcesBlock([])).toBe("");
  });
});

describe("toggleDisclosure", () => {
  const withIt = `${body}\n\n${DISCLOSURE}\n\nSincerely,\nA`;
  const without = `${body}\n\nSincerely,\nA`;
  it("removes and re-adds the exact line before the sign-off", () => {
    expect(toggleDisclosure(withIt, DISCLOSURE, false)).toBe(without);
    expect(toggleDisclosure(without, DISCLOSURE, true)).toBe(withIt);
  });
  it("is a no-op when already in the requested state", () => {
    expect(toggleDisclosure(withIt, DISCLOSURE, true)).toBe(withIt);
  });
});

describe("wordCount", () => {
  it("counts words, not punctuation", () => {
    expect(wordCount("Hello, world - it's 2027!")).toBe(4);
  });
});
