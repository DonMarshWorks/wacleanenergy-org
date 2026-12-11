// The one place that decides what personal text goes to Anthropic. Both
// the draft and the revision request are built from these functions:
// the name field is never included, and code-added parts of the letter
// (signature with the name, sources, disclosure) are stripped first.

import type { Interview } from "./types";
import { extractBody } from "./letter";

export interface ModelInterview {
  city: string;
  pse_customer?: string;
  home?: string;
  heating?: string;
  work_or_expertise?: string;
  experiences?: string[];
  experience_details?: string;
  concerns: string;
  topics: string[];
}

export function interviewForModel(
  iv: Interview,
  themeLabels: ReadonlyMap<string, string>,
): ModelInterview {
  // Deliberately no `name`.
  return {
    city: iv.city,
    ...(iv.customer && { pse_customer: iv.customer }),
    ...(iv.home && { home: iv.home }),
    ...(iv.heating && { heating: iv.heating }),
    ...(iv.work && { work_or_expertise: iv.work }),
    ...(iv.experiences.length > 0 && { experiences: iv.experiences }),
    ...(iv.experienceDetails && { experience_details: iv.experienceDetails }),
    concerns: iv.concerns,
    topics: iv.themes.map((t) => themeLabels.get(t) ?? t),
  };
}

/** Lines after the name that still count as the signature (city, customer phrase, spare). */
const MAX_SIGNATURE_TAIL = 4;
/** "Best,", "Thank you,", "With gratitude," — a short line ending in a comma. */
const SIGN_OFF_LINE = /^[^,\n]{1,30},$/;

/**
 * A letter as the model may see it: body only, no signature/sources/
 * disclosure. extractBody cuts at our "Sincerely," — but the person may
 * have changed or deleted it, so also cut at a line that is exactly their
 * name when it sits in a signature position (few lines after it), taking a
 * short sign-off line above it too. A standalone name line elsewhere is
 * dropped without cutting the rest of the letter.
 */
export function letterForModel(
  text: string,
  disclosureLine: string,
  name: string,
): string {
  const body = extractBody(text, disclosureLine);
  const who = name.trim().toLowerCase();
  if (who.length < 2) return body;
  const lines = body.split("\n");
  const isName = (l: string) => l.trim().toLowerCase() === who;

  let at = -1;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (isName(lines[i]!)) {
      at = i;
      break;
    }
  }
  if (at < 0) return body;

  const tail = lines.slice(at + 1).filter((l) => l.trim()).length;
  let kept: string[];
  if (tail <= MAX_SIGNATURE_TAIL) {
    let cut = at;
    let j = at - 1;
    while (j >= 0 && !lines[j]!.trim()) j--;
    if (j >= 0 && SIGN_OFF_LINE.test(lines[j]!.trim())) cut = j;
    kept = lines.slice(0, cut);
  } else {
    kept = lines;
  }
  return kept
    .filter((l) => !isName(l))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
