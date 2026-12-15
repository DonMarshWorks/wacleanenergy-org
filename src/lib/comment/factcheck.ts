// Figure check (in code, not a second model call). Every number in the
// model's letter must match a figure from the claims it used, the
// person's own answers, or WCEC's settings; statute cites, bill numbers,
// docket ids and dates must match exactly. Anything else is flagged for
// the person to check. See docs/plans/comment-tool.md § Figure check.
//
// Known limit: spelled-out numbers ("twelve") aren't checked; the system
// prompt requires digits.

import type { Flag } from "./types";

export type FigureKind = "currency" | "percent" | "year" | "quantity" | "label";

export interface Figure {
  text: string;
  /** Numeric value after scale words; NaN for kind "label" (e.g. "4.3.2"). */
  value: number;
  kind: FigureKind;
  /** Canonical unit, or null for a bare figure. */
  unit: string | null;
  start: number;
  end: number;
}

/** Statute cite, bill number, docket id, or date — matched as exact strings. */
export interface ExactToken {
  kind: "cite" | "date";
  /** Normalized form used for matching. */
  norm: string;
  text: string;
  start: number;
  end: number;
}

// ---------------------------------------------------------------- units

const UNIT_SYNONYMS: Record<string, string[]> = {
  kWh: [
    "kwh",
    "kilowatt-hours",
    "kilowatt-hour",
    "kilowatt hours",
    "kilowatt hour",
  ],
  MWh: [
    "mwh",
    "megawatt-hours",
    "megawatt-hour",
    "megawatt hours",
    "megawatt hour",
  ],
  GWh: [
    "gwh",
    "gigawatt-hours",
    "gigawatt-hour",
    "gigawatt hours",
    "gigawatt hour",
  ],
  TWh: ["twh", "terawatt-hours", "terawatt hours"],
  kW: ["kw", "kilowatts", "kilowatt"],
  MW: ["mw", "megawatts", "megawatt"],
  GW: ["gw", "gigawatts", "gigawatt"],
  aMW: ["amw", "average megawatts", "average megawatt"],
  therms: ["therms", "therm"],
  dekatherms: ["dekatherms", "dekatherm", "dth", "mmbtu"],
  homes: ["homes", "home", "households", "household"],
  customers: ["customers", "customer", "ratepayers"],
  plants: ["plants", "plant", "power plants"],
  turbines: ["turbines", "turbine", "peakers", "peaker"],
  reactors: ["reactors", "reactor", "smrs"],
  tons: ["tons", "ton", "tonnes", "tonne", "metric tons"],
  degrees: ["degrees", "degree", "°f", "°c", "°"],
  years: ["years", "year", "yrs"],
  months: ["months", "month"],
  days: ["days", "day"],
  hours: ["hours", "hour", "hrs"],
  miles: ["miles", "mile"],
  acres: ["acres", "acre"],
  jobs: ["jobs", "job"],
  people: ["people", "residents", "persons"],
  deaths: ["deaths", "premature deaths"],
};

const UNIT_LOOKUP = new Map<string, string>();
for (const [canon, syns] of Object.entries(UNIT_SYNONYMS)) {
  for (const s of syns) UNIT_LOOKUP.set(s, canon);
}
const UNIT_ALTERNATION = [...UNIT_LOOKUP.keys()]
  .sort((a, b) => b.length - a.length)
  .map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/ /g, "\\s+"))
  .join("|");
// Optional space or hyphen, the unit, then a non-word boundary.
const UNIT_RE = new RegExp(`^[\\s-]?(${UNIT_ALTERNATION})(?![A-Za-z0-9])`, "i");

const SCALE: Record<string, number> = {
  thousand: 1e3,
  million: 1e6,
  billion: 1e9,
  trillion: 1e12,
};

// ---------------------------------------------------------------- exact tokens

const MONTHS: Record<string, number> = {
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  oct: 10,
  nov: 11,
  dec: 12,
};

const pad = (n: number) => String(n).padStart(2, "0");

interface PatternDef {
  re: RegExp;
  kind: ExactToken["kind"];
  norm: (m: RegExpExecArray) => string;
}

const normSpace = (s: string) => s.replace(/\s+/g, " ").trim().toUpperCase();

const EXACT_PATTERNS: PatternDef[] = [
  // Docket ids: U-240841, UE-220066, UG-230393
  {
    re: /\bU[EGT]?-\d{5,6}\b/g,
    kind: "cite",
    norm: (m) => normSpace(m[0]),
  },
  // RCW 19.280.030(1)(k), WAC 480-96-080. Subsections are kept, so an
  // invented "(9)" is flagged; a less specific cite is still accepted
  // (see exactAllowed). The first subsection must touch the number (so
  // "RCW 19.405 (CETA)" is prose); later ones may follow a space.
  {
    re: /\b(RCW|WAC)\s+(\d+[A-Z]?(?:[.-]\d+[A-Z]?)*)((?:\(\w{1,4}\)(?:\s?\(\w{1,4}\))*)?)/g,
    kind: "cite",
    norm: (m) =>
      `${m[1]!.toUpperCase()} ${m[2]!.toUpperCase()}${(m[3] ?? "").replace(/\s/g, "").toLowerCase()}`,
  },
  // Chapter 19.405 RCW
  {
    re: /\b(?:[Cc]hapter\s+)?(\d+[A-Z]?(?:\.\d+[A-Z]?)+)\s+(RCW|WAC)\b/g,
    kind: "cite",
    norm: (m) => `${m[2]!.toUpperCase()} ${m[1]!.toUpperCase()}`,
  },
  // Bills: SB 5116, E2SHB 1589, HB 1589
  {
    re: /\b((?:E?\d?S?S?)(?:SB|HB))\s?(\d{3,4})\b/g,
    kind: "cite",
    norm: (m) => `${m[1]!.toUpperCase()} ${m[2]}`,
  },
  // January 18, 2027 / Jan. 18 / March 2nd, 2030
  {
    re: /\b(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.?\s+(\d{1,2})(?:st|nd|rd|th)?\b(?:,?\s+(\d{4})\b)?/g,
    kind: "date",
    norm: (m) => {
      const mm = pad(MONTHS[m[1]!.slice(0, 3).toLowerCase()]!);
      const dd = pad(Number(m[2]));
      return m[3] ? `${m[3]}-${mm}-${dd}` : `--${mm}-${dd}`;
    },
  },
  // 2027-01-18
  {
    re: /\b(\d{4})-(\d{2})-(\d{2})\b/g,
    kind: "date",
    norm: (m) => `${m[1]}-${m[2]}-${m[3]}`,
  },
  // 1/18/2027, 1/18/27
  {
    re: /\b(\d{1,2})\/(\d{1,2})\/(\d{4}|\d{2})\b/g,
    kind: "date",
    norm: (m) => {
      const y = m[3]!.length === 2 ? `20${m[3]}` : m[3]!;
      return `${y}-${pad(Number(m[1]))}-${pad(Number(m[2]))}`;
    },
  },
  // 24/7 is not a figure.
  { re: /\b24\/7\b/g, kind: "date", norm: () => "24/7" },
];

/** Exact tokens (cites, dockets, bills, dates) in text, non-overlapping. */
export function extractExact(text: string): ExactToken[] {
  const found: ExactToken[] = [];
  for (const p of EXACT_PATTERNS) {
    p.re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = p.re.exec(text))) {
      const start = m.index;
      const end = start + m[0].length;
      if (found.some((t) => start < t.end && end > t.start)) continue;
      found.push({ kind: p.kind, norm: p.norm(m), text: m[0], start, end });
    }
  }
  return found.sort((a, b) => a.start - b.start);
}

// ---------------------------------------------------------------- figures

const NUM_RE = /(\$\s?)?(\d{1,3}(?:,\d{3})+|\d+)((?:\.\d+)*)/g;

/**
 * Numeric figures in text, skipping exact tokens and identifiers such as
 * NO2, PM2.5, COVID-19, I-5, ordinals (3rd) and model names.
 */
export function extractFigures(text: string): Figure[] {
  const exact = extractExact(text);
  const inExact = (i: number) => exact.some((t) => i >= t.start && i < t.end);
  const figures: Figure[] = [];
  NUM_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = NUM_RE.exec(text))) {
    const start = m.index;
    const dollar = Boolean(m[1]);
    const digitsStart = start + (m[1]?.length ?? 0);
    if (inExact(digitsStart)) continue;

    const before = text[start - 1] ?? "";
    const before2 = text[start - 2] ?? "";
    // Glued to letters on the left: NO2, PM2.5, H2, Q3.
    if (!dollar && /[A-Za-z_]/.test(before)) continue;
    // Hyphenated identifier: COVID-19, I-5, SMR-300 (but keep 2030-2045).
    if (!dollar && before === "-" && /[A-Za-z]/.test(before2)) continue;
    // Continuation of something we already skipped (e.g. "4.3" after "v").
    if (!dollar && /[.,]/.test(before) && /\d/.test(before2)) continue;

    const intPart = m[2]!;
    const frac = m[3] ?? "";
    let end = start + m[0].length;
    const rawNumber = intPart + frac;

    // Dotted identifiers like 4.3.2 are labels, matched by text.
    if ((frac.match(/\./g) ?? []).length > 1) {
      figures.push({
        text: text.slice(start, end),
        value: NaN,
        kind: "label",
        unit: null,
        start,
        end,
      });
      continue;
    }

    let value = Number(rawNumber.replace(/,/g, ""));
    let kind: FigureKind = dollar ? "currency" : "quantity";
    let unit: string | null = null;
    let rest = text.slice(end);

    // Ordinals and other letter suffixes: 3rd, 5G, 2x.
    const glued = /^[A-Za-z]+/.exec(rest)?.[0];
    if (glued) {
      const g = glued.toLowerCase();
      if (/^(st|nd|rd|th)$/.test(g)) continue;
      if (g === "s" && /^\d{4}$/.test(rawNumber)) {
        // 1990s
        end += 1;
        figures.push({
          text: text.slice(start, end),
          value,
          kind: "year",
          unit: null,
          start,
          end,
        });
        continue;
      }
      if (g === "k") {
        value *= 1e3;
        end += 1;
        rest = text.slice(end);
      } else if (dollar && /^(m|mn|b|bn)$/.test(g)) {
        value *= g.startsWith("b") ? 1e9 : 1e6;
        end += glued.length;
        rest = text.slice(end);
      } else if (!UNIT_RE.test(rest)) {
        continue; // 5G, 2x, 3D — an identifier, not a figure
      }
    }

    const pct = /^\s?(%|percent\b|per\s?cent\b)/i.exec(rest);
    if (pct) {
      kind = "percent";
      end += pct[0].length;
    } else {
      const scale = /^\s+(thousand|million|billion|trillion)\b/i.exec(rest);
      if (scale) {
        value *= SCALE[scale[1]!.toLowerCase()]!;
        end += scale[0].length;
        rest = text.slice(end);
      }
      const dollars = /^\s+dollars?\b/i.exec(rest);
      const cents = /^\s?(cents?\b|¢)/i.exec(rest);
      if (dollars) {
        kind = "currency";
        end += dollars[0].length;
      } else if (cents && !dollar) {
        kind = "currency";
        value /= 100;
        end += cents[0].length;
      } else if (kind === "quantity") {
        // Units only attach to quantities: "$4.56 billion plant" is a price.
        const u = UNIT_RE.exec(rest);
        if (u) {
          unit =
            UNIT_LOOKUP.get(u[1]!.toLowerCase().replace(/\s+/g, " ")) ?? null;
          end += u[0].length;
        }
      }
    }

    if (
      kind === "quantity" &&
      unit === null &&
      !intPart.includes(",") &&
      frac === "" &&
      /^\d{4}$/.test(intPart) &&
      value >= 1900 &&
      value <= 2100
    ) {
      kind = "year";
    }

    figures.push({
      text: text.slice(start, end).trim(),
      value,
      kind,
      unit,
      start,
      end,
    });
    NUM_RE.lastIndex = end;
  }
  return figures;
}

export function figuresMatch(a: Figure, b: Figure): boolean {
  if (a.kind !== b.kind || a.unit !== b.unit) return false;
  if (a.kind === "label") return a.text === b.text;
  const tol = 1e-9 * Math.max(1, Math.abs(a.value), Math.abs(b.value));
  return Math.abs(a.value - b.value) <= tol;
}

// ---------------------------------------------------------------- check

export interface AllowedFigures {
  /** Accepted anywhere: claim `numbers`, interview answers, settings text. */
  anywhere: Figure[];
  /** Accepted only in a citation context (page/chapter/section numbers). */
  citation: Figure[];
  /** Normalized cites/dates accepted (exact match or less-specific cite). */
  exact: Set<string>;
}

export interface AllowedSources {
  claimNumbers: string[];
  /** Text of used claims, sources, legal hooks (for cites and dates). */
  claimTexts: string[];
  /** isp_ref and source strings of used claims. */
  citationTexts: string[];
  /** Every interview answer. */
  personTexts: string[];
  /** Settings strings (subject, salutation, deadline label, known citations). */
  settingsTexts: string[];
  /** Additional exact strings (docket, deadline date). */
  exactStrings: string[];
}

export function buildAllowed(src: AllowedSources): AllowedFigures {
  const anywhere: Figure[] = [];
  for (const t of [
    ...src.claimNumbers,
    ...src.personTexts,
    ...src.settingsTexts,
  ]) {
    anywhere.push(...extractFigures(t));
  }
  const citation: Figure[] = [];
  for (const t of src.citationTexts) citation.push(...extractFigures(t));
  const exact = new Set<string>();
  for (const t of [
    ...src.claimTexts,
    ...src.citationTexts,
    ...src.personTexts,
    ...src.settingsTexts,
    ...src.exactStrings,
  ]) {
    for (const tok of extractExact(t)) {
      exact.add(tok.norm);
      // A full date also allows the same date written without a year.
      if (tok.kind === "date" && /^\d{4}-/.test(tok.norm)) {
        exact.add(`--${tok.norm.slice(5)}`);
      }
    }
  }
  return { anywhere, citation, exact };
}

const CITATION_CONTEXT =
  /(\bp\.|\bpp\.|\bpages?\b|\bch\.|\bchapters?\b|\bsections?\b|§|\btables?\b|\bfigures?\b|\bfig\.|\bappendix\b|\bvol\.|\bvolume\b)/i;

export function exactAllowed(tok: ExactToken, allowed: Set<string>): boolean {
  if (allowed.has(tok.norm)) return true;
  if (tok.kind !== "cite") return false;
  // A less specific cite is fine: "RCW 19.280" when "RCW 19.280.030" is allowed.
  for (const a of allowed) {
    if (a.startsWith(tok.norm) && /[.\-( ]/.test(a[tok.norm.length] ?? "")) {
      return true;
    }
  }
  return false;
}

export function contextAround(
  text: string,
  start: number,
  end: number,
): string {
  const from = Math.max(0, start - 40);
  const to = Math.min(text.length, end + 40);
  return (
    (from > 0 ? "…" : "") +
    text.slice(from, to).replace(/\s+/g, " ").trim() +
    (to < text.length ? "…" : "")
  );
}

/** Unmatched figures and exact tokens in `letter`, de-duplicated by text. */
export function checkFigures(letter: string, allowed: AllowedFigures): Flag[] {
  const flags: Flag[] = [];
  const seen = new Set<string>();
  const add = (text: string, start: number, end: number) => {
    if (seen.has(text)) return;
    seen.add(text);
    flags.push({
      kind: "figure",
      blocking: false,
      figure: text,
      context: contextAround(letter, start, end),
    });
  };

  for (const tok of extractExact(letter)) {
    if (tok.norm === "24/7") continue;
    if (!exactAllowed(tok, allowed.exact)) add(tok.text, tok.start, tok.end);
  }
  for (const f of extractFigures(letter)) {
    if (allowed.anywhere.some((a) => figuresMatch(f, a))) continue;
    const lead = letter.slice(Math.max(0, f.start - 12), f.start);
    if (
      CITATION_CONTEXT.test(lead) &&
      allowed.citation.some((a) => figuresMatch(f, a))
    ) {
      continue;
    }
    add(f.text, f.start, f.end);
  }
  return flags;
}
