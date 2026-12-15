// Finds the sentences the person wrote or changed themselves, so the
// revision keeps them word for word.

/**
 * Sentence boundaries: line breaks, or end punctuation before a capital.
 * Not after a locator abbreviation followed by its identifier ("Ch. 5",
 * "p. 112", "App. H"), so a plan citation never splits a sentence. The
 * legal check (plan-check.ts) and personSentences must agree on this.
 */
export const SENTENCE_BREAK =
  /\n+|(?<=[.!?]["')\]]?)(?<!\b(?:[Pp]{1,2}|[Pp]g|[Cc]h|[Cc]hap|[Ss]ec|[Tt]bl|[Ff]ig|[Aa]ppx?|[Vv]ol|[Pp]ara)\.(?=\s+(?:\d|[IVXLC]+\b|[A-Z](?:\b|[A-Za-z0-9]*\d))))\s+(?=[A-Z0-9"'(])/;

export function splitSentences(text: string): string[] {
  return text
    .replace(/\r\n?/g, "\n")
    .split(SENTENCE_BREAK)
    .map((s) => s.replace(/\s+/g, " ").trim())
    .filter((s) => /[A-Za-z0-9]/.test(s));
}

/** Comparison form of a sentence: case, punctuation and spacing ignored. */
export const normSentence = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
const norm = normSentence;

/** Sentences in `current` that don't appear in `original`. */
export function personSentences(original: string, current: string): string[] {
  const before = new Set(splitSentences(original).map(norm));
  const out: string[] = [];
  for (const s of splitSentences(current)) {
    if (!before.has(norm(s)) && !out.includes(s)) out.push(s);
  }
  return out;
}
