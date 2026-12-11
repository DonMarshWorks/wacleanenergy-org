// Parts of the letter written by code, not the model: docket line,
// disclosure, signature, sources list, preview banner. Also splits a
// (possibly edited) letter back into its body for a revision. Shared by
// the server and the browser.

import type { ClaimUsed, Interview } from "./types";

export const SIGN_OFF = "Sincerely,";
export const SOURCES_HEADING = "Sources:";
export const PREVIEW_BANNER =
  "[PREVIEW - uses unverified test facts. Do not send.]";

export interface LetterSettings {
  docket: string;
  disclosureLine: string;
}

export function customerPhrase(customer: Interview["customer"]): string | null {
  switch (customer) {
    case "electric":
      return "PSE electric customer";
    case "gas":
      return "PSE natural gas customer";
    case "both":
      return "PSE electric and natural gas customer";
    default:
      return null;
  }
}

/** Inserts a docket line after the salutation if the docket isn't in the first three lines. */
export function ensureDocketLine(body: string, docket: string): string {
  const lines = body.split("\n");
  const firstThree = lines
    .filter((l) => l.trim())
    .slice(0, 3)
    .join(" ");
  if (firstThree.includes(docket)) return body;
  const i = lines.findIndex((l) => l.trim());
  if (i < 0) return body;
  lines.splice(
    i + 1,
    0,
    "",
    `Re: PSE 2027 Draft Integrated System Plan, Docket ${docket}`,
  );
  return lines.join("\n");
}

export function signatureBlock(
  iv: Pick<Interview, "name" | "city" | "customer">,
): string {
  return [SIGN_OFF, iv.name, iv.city, customerPhrase(iv.customer)]
    .filter((l): l is string => Boolean(l))
    .join("\n");
}

export function sourcesBlock(claims: ClaimUsed[]): string {
  const seen = new Set<string>();
  const lines: string[] = [];
  for (const c of claims) {
    const line = c.source_url
      ? `- ${c.source}: ${c.source_url}`
      : `- ${c.source}`;
    if (seen.has(line)) continue;
    seen.add(line);
    lines.push(line);
  }
  return lines.length ? `${SOURCES_HEADING}\n${lines.join("\n")}` : "";
}

export interface ComposeInput {
  body: string;
  interview: Pick<Interview, "name" | "city" | "customer">;
  claimsUsed: ClaimUsed[];
  includeDisclosure: boolean;
  preview: boolean;
  settings: LetterSettings;
}

export function composeLetter(x: ComposeInput): string {
  const parts = [
    x.preview ? PREVIEW_BANNER : "",
    ensureDocketLine(x.body.trim(), x.settings.docket),
    x.includeDisclosure ? x.settings.disclosureLine : "",
    signatureBlock(x.interview),
    sourcesBlock(x.claimsUsed),
  ];
  return parts.filter(Boolean).join("\n\n");
}

/**
 * The model-writable part of a letter: drops the preview banner, the
 * disclosure line, and everything from the last sign-off (signature and
 * sources). If the person removed the sign-off, cuts at the sources
 * heading instead.
 */
export function extractBody(text: string, disclosureLine: string): string {
  let t = text.replace(/\r\n?/g, "\n");
  t = t
    .split("\n")
    .filter((l) => l.trim() !== PREVIEW_BANNER && l.trim() !== disclosureLine)
    .join("\n");
  const signOff = t.lastIndexOf(`\n${SIGN_OFF}`);
  if (signOff >= 0) {
    t = t.slice(0, signOff);
  } else {
    const sources = t.lastIndexOf(`\n${SOURCES_HEADING}`);
    if (sources >= 0) t = t.slice(0, sources);
  }
  return t.replace(/\n{3,}/g, "\n\n").trim();
}

export function wordCount(text: string): number {
  return text.split(/\s+/).filter((w) => /[A-Za-z0-9]/.test(w)).length;
}

/** Adds or removes the exact disclosure line; returns the text unchanged if it can't. */
export function toggleDisclosure(
  text: string,
  disclosureLine: string,
  include: boolean,
): string {
  const has = text.includes(disclosureLine);
  if (include === has) return text;
  if (!include) {
    return text
      .replace(`\n\n${disclosureLine}`, "")
      .replace(disclosureLine, "");
  }
  const at = text.lastIndexOf(`\n\n${SIGN_OFF}`);
  if (at < 0) return `${text.trimEnd()}\n\n${disclosureLine}`;
  return `${text.slice(0, at)}\n\n${disclosureLine}${text.slice(at)}`;
}
