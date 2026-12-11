// Validates and normalizes the interview the browser sends. The client
// runs the same checks for friendly messages; this is the authority.

import {
  CUSTOMER_TYPES,
  EXPERIENCES,
  HEATING_TYPES,
  HOME_TYPES,
  type Interview,
} from "./types";

export const INTERVIEW_LIMITS = {
  name: 100,
  city: 100,
  work: 300,
  experienceDetails: 1000,
  concernsMin: 40,
  concerns: 2000,
};

const KEYS = new Set([
  "name",
  "city",
  "customer",
  "home",
  "heating",
  "work",
  "experiences",
  "experienceDetails",
  "concerns",
  "themes",
  "deep",
]);

/** Strip control characters (keeping newlines), normalize line endings, trim. */
export function cleanText(s: string, multiline: boolean): string {
  let t = s.replace(/\r\n?/g, "\n").replace(/\t/g, " ");
  // Control and invisible direction-override characters.
  t = t.replace(/[\u0000-\u0009\u000B-\u001F\u007F​-‏‪-‮⁦-⁩]/g, "");
  if (!multiline) t = t.replace(/\n+/g, " ");
  return t
    .replace(/[ ]{2,}/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export type InterviewResult =
  | { ok: true; value: Interview }
  | { ok: false; errors: Record<string, string> };

export function validateInterview(
  input: unknown,
  themeIds: readonly string[],
  maxThemes: number,
): InterviewResult {
  const errors: Record<string, string> = {};
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return { ok: false, errors: { interview: "Missing answers." } };
  }
  const o = input as Record<string, unknown>;
  for (const k of Object.keys(o)) {
    if (!KEYS.has(k)) errors[k] = "Unknown field.";
  }

  const text = (
    key: keyof typeof INTERVIEW_LIMITS,
    required: boolean,
    multiline: boolean,
  ): string | undefined => {
    const v = o[key];
    if (v === undefined || v === null || v === "") {
      if (required) errors[key] = "This answer is required.";
      return undefined;
    }
    if (typeof v !== "string") {
      errors[key] = "Must be text.";
      return undefined;
    }
    const t = cleanText(v, multiline);
    const max = INTERVIEW_LIMITS[key];
    if (t.length > max)
      errors[key] = `Please keep this under ${max} characters.`;
    if (required && t.length === 0) errors[key] = "This answer is required.";
    return t || undefined;
  };

  const choice = <T extends readonly string[]>(
    key: string,
    options: T,
  ): T[number] | undefined => {
    const v = o[key];
    if (v === undefined || v === null || v === "") return undefined;
    if (typeof v !== "string" || !options.includes(v)) {
      errors[key] = "Please choose one of the options.";
      return undefined;
    }
    return v as T[number];
  };

  const name = text("name", true, false);
  const city = text("city", true, false);
  const work = text("work", false, false);
  const experienceDetails = text("experienceDetails", false, true);
  const concerns = text("concerns", true, true);
  if (
    concerns !== undefined &&
    concerns.length < INTERVIEW_LIMITS.concernsMin
  ) {
    errors.concerns = `Please write at least ${INTERVIEW_LIMITS.concernsMin} characters, in your own words.`;
  }

  const customer = choice("customer", CUSTOMER_TYPES);
  const home = choice("home", HOME_TYPES);
  const heating = choice("heating", HEATING_TYPES);

  let experiences: Interview["experiences"] = [];
  if (o.experiences !== undefined) {
    if (
      !Array.isArray(o.experiences) ||
      !o.experiences.every(
        (e) =>
          typeof e === "string" &&
          (EXPERIENCES as readonly string[]).includes(e),
      )
    ) {
      errors.experiences = "Please choose from the listed experiences.";
    } else {
      experiences = [...new Set(o.experiences as Interview["experiences"])];
    }
  }

  let themes: string[] = [];
  if (
    !Array.isArray(o.themes) ||
    !o.themes.every((t) => typeof t === "string" && themeIds.includes(t))
  ) {
    errors.themes = "Please choose from the listed topics.";
  } else {
    themes = [...new Set(o.themes as string[])];
    if (themes.length < 1 || themes.length > maxThemes) {
      errors.themes = `Please choose 1 or ${maxThemes} topics.`;
    }
  }

  if (o.deep !== undefined && typeof o.deep !== "boolean") {
    errors.deep = "Must be true or false.";
  }

  if (Object.keys(errors).length) return { ok: false, errors };
  return {
    ok: true,
    value: {
      name: name!,
      city: city!,
      ...(customer && { customer }),
      ...(home && { home }),
      ...(heating && { heating }),
      ...(work && { work }),
      experiences,
      ...(experienceDetails && { experienceDetails }),
      concerns: concerns!,
      themes,
      deep: o.deep === true,
    },
  };
}

/** Every answer as text, for the figure check's "person" namespace. */
export function interviewTexts(iv: Interview): string[] {
  return [
    iv.name,
    iv.city,
    iv.work ?? "",
    iv.experienceDetails ?? "",
    iv.concerns,
  ].filter(Boolean);
}
