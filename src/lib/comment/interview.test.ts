import { describe, it, expect } from "vitest";
import { cleanText, validateInterview } from "./interview";
import { interviewForModel, letterForModel } from "./model-input";

const themes = ["cost", "health", "equity"];
const good = {
  name: "Ana Ruiz",
  city: "Kent",
  customer: "electric",
  home: "rent",
  heating: "gas",
  experiences: ["outages"],
  experienceDetails: "Out for 3 days in 2024.",
  concerns:
    "My bills keep going up and I worry about new gas plants being built.",
  themes: ["cost"],
  deep: false,
};

describe("validateInterview", () => {
  it("accepts a good interview", () => {
    const r = validateInterview(good, themes, 2);
    expect(r.ok).toBe(true);
  });

  it("requires name, city and a real concerns answer", () => {
    const r = validateInterview(
      { ...good, name: " ", city: undefined, concerns: "too short" },
      themes,
      2,
    );
    expect(r.ok).toBe(false);
    if (!r.ok)
      expect(Object.keys(r.errors).sort()).toEqual([
        "city",
        "concerns",
        "name",
      ]);
  });

  it("rejects unknown keys, bad enums, too many or unknown themes", () => {
    const bad = (over: object) =>
      validateInterview({ ...good, ...over }, themes, 2).ok;
    expect(bad({ extra: 1 })).toBe(false);
    expect(bad({ customer: "sometimes" })).toBe(false);
    expect(bad({ themes: ["cost", "health", "equity"] })).toBe(false);
    expect(bad({ themes: [] })).toBe(false);
    expect(bad({ themes: ["nope"] })).toBe(false);
    expect(bad({ experiences: ["alien abduction"] })).toBe(false);
    expect(bad({ deep: "yes" })).toBe(false);
    expect(bad({ work: "x".repeat(301) })).toBe(false);
  });

  it("strips control and direction-override characters", () => {
    expect(cleanText("a\u0000b‮c\r\nd", true)).toBe("abc\nd");
    expect(cleanText("a\nb", false)).toBe("a b");
  });
});

describe("model input", () => {
  it("never includes the name field", () => {
    const r = validateInterview(good, themes, 2);
    if (!r.ok) throw new Error("bad fixture");
    const m = interviewForModel(
      r.value,
      new Map([["cost", "Cost and affordability"]]),
    );
    expect(JSON.stringify(m)).not.toContain("Ana Ruiz");
    expect(m).not.toHaveProperty("name");
    expect(m.topics).toEqual(["Cost and affordability"]);
  });

  it("strips the code-added signature from a revision letter", () => {
    const text =
      "To PSE:\n\nBody.\n\nDisclosure.\n\nSincerely,\nAna Ruiz\nKent\n\nSources:\n- X";
    expect(letterForModel(text, "Disclosure.", "Ana Ruiz")).toBe(
      "To PSE:\n\nBody.",
    );
  });

  it("strips the signature when the person changed the sign-off", () => {
    const text =
      "To PSE:\n\nBody.\n\nBest regards,\nAna Ruiz\nKent\nPSE electric customer\n\nSources:\n- X";
    expect(letterForModel(text, "Disclosure.", "Ana Ruiz")).toBe(
      "To PSE:\n\nBody.",
    );
  });

  it("strips the signature when the sign-off was deleted", () => {
    const text = "To PSE:\n\nBody.\n\nana ruiz\nKent";
    expect(letterForModel(text, "Disclosure.", "Ana Ruiz")).toBe(
      "To PSE:\n\nBody.",
    );
  });

  it("drops a stray name line without cutting the letter", () => {
    const text =
      "To PSE:\n\nAna Ruiz\n\nOne.\n\nTwo.\n\nThree.\n\nFour.\n\nFive.";
    expect(letterForModel(text, "Disclosure.", "Ana Ruiz")).toBe(
      "To PSE:\n\nOne.\n\nTwo.\n\nThree.\n\nFour.\n\nFive.",
    );
  });
});
