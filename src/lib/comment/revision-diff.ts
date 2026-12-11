// Finds the sentences the person wrote or changed themselves, so the
// revision keeps them word for word.

export function splitSentences(text: string): string[] {
  return text
    .replace(/\r\n?/g, "\n")
    .split(/\n+|(?<=[.!?]["')\]]?)\s+(?=[A-Z0-9"'(])/)
    .map((s) => s.replace(/\s+/g, " ").trim())
    .filter((s) => /[A-Za-z0-9]/.test(s));
}

const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

/** Sentences in `current` that don't appear in `original`. */
export function personSentences(original: string, current: string): string[] {
  const before = new Set(splitSentences(original).map(norm));
  const out: string[] = [];
  for (const s of splitSentences(current)) {
    if (!before.has(norm(s)) && !out.includes(s)) out.push(s);
  }
  return out;
}
