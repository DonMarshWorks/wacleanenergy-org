import { describe, it, expect } from "vitest";
import { flagView } from "./flag-messages";
import type { FlagKind } from "./types";

describe("flagView", () => {
  it.each<[FlagKind, RegExp]>([
    ["figure", /figure/],
    ["citation", /reference to the plan/],
    ["pairing", /removed one on purpose/],
    ["legal", /legal wording/],
  ])("has a message for %s", (kind, re) => {
    const v = flagView({ kind, figure: "x", context: "…x…" });
    expect(v.note).toMatch(re);
    expect(v.label).toBe("x");
    expect(v.context).toBe("…x…");
  });

  it("treats flags saved before kinds existed as figures", () => {
    expect(flagView({ figure: "40", context: "c" }).note).toMatch(/figure/);
  });

  it("keeps an empty context empty", () => {
    expect(
      flagView({ kind: "pairing", figure: "no plan item cited", context: "" })
        .context,
    ).toBe("");
  });
});
