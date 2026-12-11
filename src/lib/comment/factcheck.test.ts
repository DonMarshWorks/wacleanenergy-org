import { describe, it, expect } from "vitest";
import {
  buildAllowed,
  checkFigures,
  extractExact,
  extractFigures,
  type AllowedSources,
} from "./factcheck";

const fig = (text: string) =>
  extractFigures(text).map(({ text, value, kind, unit }) => ({
    text,
    value,
    kind,
    unit,
  }));

describe("extractFigures", () => {
  it("reads currency with scale words", () => {
    expect(fig("costs $4.56 billion")).toEqual([
      { text: "$4.56 billion", value: 4.56e9, kind: "currency", unit: null },
    ]);
    expect(fig("$4,560 million")[0]!.value).toBeCloseTo(4.56e9);
    expect(fig("$5k")[0]).toMatchObject({ value: 5000, kind: "currency" });
    expect(fig("300 dollars")[0]).toMatchObject({
      value: 300,
      kind: "currency",
    });
  });

  it("reads percents, units and years", () => {
    expect(fig("45% of homes")[0]).toMatchObject({
      value: 45,
      kind: "percent",
    });
    expect(fig("45 percent")[0]).toMatchObject({ value: 45, kind: "percent" });
    expect(fig("123 MW of gas")[0]).toMatchObject({ value: 123, unit: "MW" });
    expect(fig("123 megawatts")[0]).toMatchObject({ value: 123, unit: "MW" });
    expect(fig("123MW")[0]).toMatchObject({ value: 123, unit: "MW" });
    expect(fig("1,500 homes")[0]).toMatchObject({ value: 1500, unit: "homes" });
    expect(fig("by 2045")[0]).toMatchObject({ value: 2045, kind: "year" });
    expect(fig("in the 1990s")[0]).toMatchObject({ value: 1990, kind: "year" });
    expect(fig("2,045 customers")[0]).toMatchObject({ kind: "quantity" });
  });

  it("does not attach units to prices", () => {
    expect(fig("a $4.56 billion plant")[0]).toMatchObject({ unit: null });
  });

  it("skips identifiers, ordinals and chemical names", () => {
    expect(fig("NO2 and PM2.5 and CO2")).toEqual([]);
    expect(fig("COVID-19 on I-5")).toEqual([]);
    expect(fig("my 3rd outage")).toEqual([]);
    expect(fig("5G phones")).toEqual([]);
    expect(fig("open 24/7")).toEqual([]);
  });

  it("keeps both ends of a year range", () => {
    expect(fig("2030-2045").map((f) => f.value)).toEqual([2030, 2045]);
  });

  it("treats dotted section numbers as labels", () => {
    expect(fig("section 4.3.2")[0]).toMatchObject({
      kind: "label",
      text: "4.3.2",
    });
  });
});

describe("extractExact", () => {
  it("finds cites, dockets, bills and dates", () => {
    const toks = extractExact(
      "Docket U-240841 under RCW 19.280.030(1) and WAC 480-96-080, chapter 19.405 RCW, SB 5116, by January 18, 2027 or 1/18/27.",
    );
    expect(toks.map((t) => t.norm)).toEqual([
      "U-240841",
      "RCW 19.280.030(1)",
      "WAC 480-96-080",
      "RCW 19.405",
      "SB 5116",
      "2027-01-18",
      "2027-01-18",
    ]);
  });
});

const base: AllowedSources = {
  claimNumbers: ["123 MW", "$4.56 billion", "2099"],
  claimTexts: [
    "PLACEHOLDER: PSE's draft adds 123 MW of gas at $4.56 billion by 2099.",
    "RCW 19.280.030",
  ],
  citationTexts: ["Draft ISP, Ch. 5, p. 112", "PLACEHOLDER source"],
  personTexts: ["Kent", "My bill was $300 last January and we have 3 kids."],
  settingsTexts: [
    "Comment on PSE 2027 Draft Integrated System Plan - Docket U-240841",
    "PSE accepts comments on the draft through January 18, 2027.",
    "RCW 19.280.020",
  ],
  exactStrings: ["U-240841", "2027-01-18"],
};
const allowed = buildAllowed(base);
const flagged = (letter: string) =>
  checkFigures(letter, allowed).map((f) => f.figure);

describe("checkFigures", () => {
  it("accepts claim, person and settings figures", () => {
    expect(
      flagged(
        "On PSE's 2027 plan (Docket U-240841): 123 megawatts costing $4,560 million by 2099. My $300 bill; my 3 kids. Comments close January 18.",
      ),
    ).toEqual([]);
  });

  it("flags unit substitution", () => {
    expect(flagged("adds 123 GW of gas")).toEqual(["123 GW"]);
  });

  it("flags a bare number borrowed from a figure with a unit", () => {
    expect(flagged("a total of 123")).toEqual(["123"]);
    expect(flagged("about 4.56 GW")).toEqual(["4.56 GW"]);
  });

  it("flags percent-for-quantity and currency-for-quantity", () => {
    expect(flagged("123% more gas")).toEqual(["123%"]);
    expect(flagged("$123 in costs")).toEqual(["$123"]);
  });

  it("does not let a person's unrelated number become a price", () => {
    expect(flagged("PSE plans to spend $3 billion")).toEqual(["$3 billion"]);
  });

  it("only accepts page numbers in a citation context", () => {
    expect(flagged("(Draft ISP, p. 112)")).toEqual([]);
    expect(flagged("PSE adds 112 MW")).toEqual(["112 MW"]);
    expect(flagged("PSE will build 112 plants")).toEqual(["112 plants"]);
  });

  it("checks statute cites exactly, allowing less specific ones", () => {
    expect(flagged("RCW 19.280.030 requires")).toEqual([]);
    expect(flagged("RCW 19.280 requires")).toEqual([]);
    expect(flagged("RCW 19.280.090 requires")).toEqual(["RCW 19.280.090"]);
    expect(flagged("under WAC 480-100-620")).toEqual(["WAC 480-100-620"]);
  });

  it("flags a subsection the sources don't contain", () => {
    expect(flagged("RCW 19.280.030(1)(k) requires")).toEqual([
      "RCW 19.280.030(1)(k)",
    ]);
    const withSub = buildAllowed({
      ...base,
      settingsTexts: [...base.settingsTexts, "RCW 19.280.030(1)(k)"],
    });
    const f = (s: string) => checkFigures(s, withSub).map((x) => x.figure);
    expect(f("RCW 19.280.030(1)(k) requires")).toEqual([]);
    expect(f("RCW 19.280.030(1)(K) requires")).toEqual([]);
    expect(f("RCW 19.280.030(1) requires")).toEqual([]);
    expect(f("RCW 19.280.030(9) requires")).toEqual(["RCW 19.280.030(9)"]);
    expect(f("RCW 19.280.030(1) (k) requires")).toEqual([]);
    expect(f("RCW 19.280.030(1) (z) requires")).toEqual([
      "RCW 19.280.030(1) (z)",
    ]);
  });

  it("treats a spaced parenthesis after a cite as prose", () => {
    expect(flagged("RCW 19.280.030 (CETA) requires")).toEqual([]);
    expect(flagged("RCW 19.280.030 (a) says")).toEqual([]);
  });

  it("flags invented years, dates and the injection example", () => {
    expect(flagged("since 2019")).toEqual(["2019"]);
    expect(flagged("by March 3, 2030")).toEqual(["March 3, 2030"]);
    expect(flagged("PSE plans 40 gas plants")).toEqual(["40"]);
  });

  it("de-duplicates repeated figures and gives context", () => {
    const flags = checkFigures("We need 40 now. Not 40 later.", allowed);
    expect(flags).toHaveLength(1);
    expect(flags[0]!.context).toContain("We need 40 now");
  });
});
