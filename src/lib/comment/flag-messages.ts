// What the review step says about each flag. Pure, so it is tested; the
// browser renders it. Flags saved in a tab before `kind` existed are
// figure flags.

import type { Flag, FlagKind } from "./types";

const NOTES: Record<FlagKind, string> = {
  figure:
    "We couldn’t match this figure to our fact sheet. Please check it or remove it.",
  citation:
    "This looks like a reference to the plan that isn’t in our fact sheet. Please check it or remove it.",
  pairing:
    "A plan item and the law that applies to it usually appear together. If you removed one on purpose, you can ignore this.",
  legal:
    "This is legal wording. The assistant doesn’t judge whether PSE follows the law. Please check that it says what you mean.",
};

export interface FlagView {
  /** The matched text, shown in bold. */
  label: string;
  note: string;
  /** The surrounding letter text, or "" when there's none to show. */
  context: string;
}

export function flagView(
  f: Pick<Flag, "figure" | "context"> & { kind?: FlagKind },
): FlagView {
  const kind = f.kind && f.kind in NOTES ? f.kind : "figure";
  return { label: f.figure, note: NOTES[kind], context: f.context ?? "" };
}
