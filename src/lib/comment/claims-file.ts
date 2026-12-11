// Parses src/comment-tool/claims.yaml text with every rule applied, so a
// bad edit fails `npm run build` with a plain-words message. Used by the
// content collection loader, the tests and the sample harness.

import { parse } from "yaml";
import { bankProblems, claimSchema } from "./claims";
import type { Claim } from "./types";

export function parseClaimsYaml(
  text: string,
  themeIds: readonly string[],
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
  problems.push(...bankProblems(claims, themeIds));
  if (problems.length) {
    throw new Error(`claims.yaml has problems:\n- ${problems.join("\n- ")}`);
  }
  return claims;
}
