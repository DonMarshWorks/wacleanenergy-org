// Derives the pipeline's settings from src/comment-tool/settings.ts.

import type { Settings } from "../../comment-tool/settings";
import { subjectFor } from "./email";
import type { PipelineSettings } from "./pipeline";

export function pipelineSettingsFrom(s: Settings): PipelineSettings {
  return {
    docket: s.docket,
    salutation: s.salutation,
    subject: subjectFor(s.subject, s.docket),
    disclosureLine: s.disclosureLine,
    knownCitations: s.knownCitations,
    deadline: s.commentDeadline,
    words: s.words,
    pricing: s.budget.pricing,
    themeLabels: new Map(s.themes.map((t) => [t.id, t.label])),
  };
}
