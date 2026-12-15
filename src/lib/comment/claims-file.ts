// Parses src/comment-tool/claims.yaml text with every rule applied, so a
// bad edit fails `npm run build` with a plain-words message. Used by the
// content collection loader, the tests and the sample harness.

import { parse } from "yaml";
import {
  bankProblems,
  bankWarnings,
  claimSchema,
  type BankOptions,
} from "./claims";
import type { Claim } from "./types";

export interface ParseOptions extends BankOptions {
  /** Advice that doesn't fail the build (default: console.warn). */
  onWarning?: (message: string) => void;
}

export function parseClaimsYaml(
  text: string,
  themeIds: readonly string[],
  opts: ParseOptions = {},
): Claim[] {
  const raw: unknown = parse(text);
  if (!Array.isArray(raw)) {
    throw new Error(
      "claims.yaml must be a list of claims (each starting with '- id:').",
    );
  }
  const claims: Claim[] = [];
  const problems: string[] = [];
  raw.forEach((entry, i) => {
    const r = claimSchema.safeParse(entry);
    if (r.success) {
      claims.push(r.data);
    } else {
      const id = (entry as { id?: unknown })?.id ?? `#${i + 1}`;
      for (const issue of r.error.issues) {
        problems.push(
          `Claim "${String(id)}": ${issue.path.join(".") || "entry"} — ${issue.message}`,
        );
      }
    }
  });
  problems.push(...bankProblems(claims, themeIds, { launched: opts.launched }));
  if (problems.length) {
    throw new Error(`claims.yaml has problems:\n- ${problems.join("\n- ")}`);
  }
  const warn = opts.onWarning ?? ((m: string) => console.warn(m));
  for (const w of bankWarnings(claims, themeIds)) warn(`claims.yaml: ${w}`);
  return claims;
}
