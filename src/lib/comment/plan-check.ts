// Plan-citation, pairing and legal-verdict checks on the letter text
// (docs/plans/plan-citations.md §5–6). Pure functions. They read the body
// itself and never trust the model's claim_ids_used as proof of use.
//
// These are mechanical checks, not proof: whether a fact is worded
// faithfully and whether a citation sits next to the right sentence is
// still the person's review. Known gaps: spelled-out page numbers ("page
// forty") and a number with no locator word ("40 of the draft").

import { contextAround, extractExact } from "./factcheck";
import { normSentence, SENTENCE_BREAK } from "./revision-diff";
import type { Claim, Flag, FlagKind, Mode } from "./types";

// ---------------------------------------------------------------- locators

const WORD_NORM: Record<string, string> = {
  p: "page",
  pp: "page",
  pg: "page",
  page: "page",
  pages: "page",
  ch: "chapter",
  chap: "chapter",
  chapter: "chapter",
  chapters: "chapter",
  sec: "section",
  "§": "section",
  section: "section",
  sections: "section",
  tbl: "table",
  table: "table",
  tables: "table",
  fig: "figure",
  figure: "figure",
  figures: "figure",
  app: "appendix",
  appx: "appendix",
  appendix: "appendix",
  appendices: "appendix",
  vol: "volume",
  volume: "volume",
  volumes: "volume",
  part: "part",
  parts: "part",
  para: "paragraph",
  paragraph: "paragraph",
  paragraphs: "paragraph",
};

/** Words after which a capital letter or Roman numeral is an identifier. */
const LETTER_ID_WORDS = new Set(["appendix", "part", "volume", "chapter"]);

// A locator word, then an identifier: digits (dotted parts and ranges
// kept) or a word, which is accepted only if it's a capital letter or a
// Roman numeral after appendix/part/volume/chapter (checked in code).
// A numeric identifier keeps a one-letter suffix ("112A" is not "112").
// Identifiers are read whole, so a longer one never matches as a shorter
// allowed one ("112AB" stays "112AB", "H2" stays "H2").
// The whole token is read: alphanumerics joined by "." or "/" (and "-"
// for letter ids), so "3A.1", "3/4.5", "112AB" and "H/A" never shrink to
// a shorter allowed identifier. Only the first part is validated.
const NUM_PART = String.raw`\d[A-Za-z0-9]*(?:[./][A-Za-z0-9]+)*`;
const NUM_ID = String.raw`${NUM_PART}(?:\s*(?:-|–|—|to)\s*${NUM_PART})?`;
const ALPHA_ID = String.raw`[A-Za-z][A-Za-z0-9]*(?:[-–./][A-Za-z0-9]+)*`;

/** A letter identifier's first part: a capital, a Roman numeral, or a capital with digits. */
function validLetterId(id: string): boolean {
  const head = id.split(/[-–./]/)[0]!;
  return (
    /^[A-Z]$/.test(head) ||
    /^[IVXLC]+$/.test(head) ||
    (/^[A-Z]/.test(head) && /\d/.test(head))
  );
}
const LOCATOR_RE = new RegExp(
  String.raw`(?<![A-Za-z0-9])(pp?\.|pg\.?|pages?|chap\.?|ch\.?|chapters?|sec\.?|sections?|§|tbl\.?|tables?|fig\.?|figures?|appx?\.?|appendix|appendices|vol\.?|volumes?|parts?|para\.?|paragraphs?)(?![A-Za-z])\s*(${NUM_ID}|${ALPHA_ID})`,
  "gi",
);
// More identifiers in a list ("pp. 112, 999", "pages 40 and 41"); read
// after a plural word, or inside parentheses.
const LIST_CONT_RE = new RegExp(
  String.raw`[ \t]*(?:,[ \t]*(?:and|&)?|and|&)[ \t]*(${NUM_ID}|${ALPHA_ID})`,
  "y",
);
const PLURAL_WORD_RE =
  /^(?:pp\.?|pages|chapters|sections|tables|figures|appendices|volumes|parts|paragraphs)$/i;

const PLAN_WORD_RE = /\b(?:plan|ISP|integrated system plan|draft)\b/i;
const PLAN_WINDOW = 80;

export interface LocatorRef {
  start: number;
  end: number;
  text: string;
  /** Normalized locators in order, e.g. ["chapter 5", "page 112"]. */
  locs: string[];
  /** Inside parentheses, or a plan word within 80 characters. */
  planContext: boolean;
}

function normWord(w: string): string {
  return WORD_NORM[w.toLowerCase().replace(/\.$/, "")] ?? w.toLowerCase();
}

function normId(id: string): string {
  return id.replace(/\s*(?:-|–|—|\bto\b)\s*/g, "-").replace(/\s+/g, "");
}

/**
 * `insideParens(start, end)` for one text: the span sits between an
 * unclosed "(" before it and a ")" after it with no "(" in between.
 * Positions are precomputed so each call is O(1) (16k-character bodies).
 */
function parenChecker(text: string): (start: number, end: number) => boolean {
  const n = text.length;
  const lastOpen = new Int32Array(n + 1); // last "(" at or before i, or -1
  const lastClose = new Int32Array(n + 1);
  let o = -1;
  let c = -1;
  for (let i = 0; i <= n; i++) {
    if (text[i] === "(") o = i;
    if (text[i] === ")") c = i;
    lastOpen[i] = o;
    lastClose[i] = c;
  }
  const nextOpen = new Int32Array(n + 1); // first "(" at or after i, or -1
  const nextClose = new Int32Array(n + 1);
  o = -1;
  c = -1;
  for (let i = n; i >= 0; i--) {
    if (text[i] === "(") o = i;
    if (text[i] === ")") c = i;
    nextOpen[i] = o;
    nextClose[i] = c;
  }
  return (start, end) => {
    const open = lastOpen[Math.min(start, n)]!;
    if (open < 0 || (start > 0 && lastClose[start - 1]! > open)) return false;
    const close = nextClose[Math.min(end, n)]!;
    if (close < 0) return false;
    const after = nextOpen[Math.min(end, n)]!;
    return after < 0 || close < after;
  };
}

/**
 * Plan locators in `text`, grouped into sequences ("Ch. 5, p. 112" is one
 * sequence). Locators inside statute cites and dockets are skipped.
 */
export function parseLocators(text: string): LocatorRef[] {
  const exact = extractExact(text);
  const insideParens = parenChecker(text);
  const inExact = (s: number, e: number) =>
    exact.some((t) => s < t.end && e > t.start);
  const found: { start: number; end: number; locs: string[] }[] = [];
  for (const m of text.matchAll(LOCATOR_RE)) {
    const start = m.index;
    let end = start + m[0].length;
    if (inExact(start, end)) continue;
    const word = normWord(m[1]!);
    const id = m[2]!;
    const idOk = (x: string) =>
      /^\d/.test(x) || (LETTER_ID_WORDS.has(word) && validLetterId(x));
    if (!idOk(id)) continue;
    const locs = [`${word} ${normId(id)}`];
    if (PLURAL_WORD_RE.test(m[1]!) || insideParens(start, end)) {
      LIST_CONT_RE.lastIndex = end;
      for (let c = LIST_CONT_RE.exec(text); c; c = LIST_CONT_RE.exec(text)) {
        // "pages 40 and I think…" ends the list at "I".
        if (!idOk(c[1]!)) break;
        locs.push(`${word} ${normId(c[1]!)}`);
        end = LIST_CONT_RE.lastIndex;
      }
    }
    found.push({ start, end, locs });
  }
  const refs: LocatorRef[] = [];
  for (const f of found) {
    const last = refs[refs.length - 1];
    // A sequence never crosses a line break.
    if (last && /^[ \t,]*$/.test(text.slice(last.end, f.start))) {
      last.end = f.end;
      last.locs.push(...f.locs);
      last.text = text.slice(last.start, last.end);
    } else {
      refs.push({
        start: f.start,
        end: f.end,
        text: text.slice(f.start, f.end),
        locs: [...f.locs],
        planContext: false,
      });
    }
  }
  for (const r of refs) {
    const window = text.slice(
      Math.max(0, r.start - PLAN_WINDOW),
      Math.min(text.length, r.end + PLAN_WINDOW),
    );
    r.planContext = insideParens(r.start, r.end) || PLAN_WORD_RE.test(window);
  }
  return refs;
}

/** All locators of an isp_ref, in order. Empty = unparseable (build rule 6). */
export function ispSequence(ispRef: string): string[] {
  return parseLocators(ispRef).flatMap((r) => r.locs);
}

/**
 * A reference matches a claim's isp_ref if its locators are an in-order
 * subsequence of the claim's and it keeps the claim's page, if any. So
 * "p. 112" matches "Ch. 5, Sec. 2, p. 112"; "p. 11" and "Ch. 5" don't.
 */
export function sequenceMatches(ref: string[], claimSeq: string[]): boolean {
  if (!ref.length) return false;
  const page = claimSeq.find((l) => l.startsWith("page "));
  if (page && !ref.includes(page)) return false;
  let i = 0;
  for (const l of claimSeq) if (l === ref[i]) i++;
  return i === ref.length;
}

// ---------------------------------------------------------------- laws

const citeNorms = (text: string) =>
  extractExact(text)
    .filter((t) => t.kind === "cite")
    .map((t) => t.norm);

/** Same cite, or one is a more specific form of the other. */
function citeCovers(a: string, b: string): boolean {
  if (a === b) return true;
  const [long, short] = a.length > b.length ? [a, b] : [b, a];
  return long.startsWith(short) && /[.\-( ]/.test(long[short.length] ?? "");
}

/** The law claim's legal_hook cite appears in the body. */
export function lawPresent(body: string, law: Claim): boolean {
  const hooks = citeNorms(law.legal_hook ?? "");
  const inBody = citeNorms(body);
  return hooks.some((h) => inBody.some((b) => citeCovers(b, h)));
}

/** Statute cites in a legal_hook. Empty = unparseable (build rule 6). */
export const hookCites = (hook: string) => citeNorms(hook);

// ---------------------------------------------------------------- verdicts

// A compliance verdict about PSE or its plan, in either direction.
const VERDICT_RE = new RegExp(
  String.raw`\b(?:violat\w*|illegal\w*|unlawful\w*|contraven\w*|lawful(?:ly)?|legal(?:ly)? (?:permitted|allowed|required)` +
    String.raw`|(?:does|do|is|are|was|were|would|will|can|could)(?:n't| not) (?:comply\w*|be in compliance|in compliance|follow\w*|meet\w*|satisf\w*|lawfully|legally)` +
    String.raw`|(?:ca|wo)n't (?:comply\w*|follow\w*|meet\w*|satisf\w*|lawfully|legally)` +
    String.raw`|can ?not (?:lawfully|legally)|lacks? (?:legal )?authority|non-?complian\w*|out of compliance|in compliance with|complies|compliant` +
    String.raw`|(?:is|are|was|were|be)(?:n't| not)? legal\b` +
    String.raw`|fail\w* to (?:comply|meet|follow|satisfy)|(?:in)?consistent with (?:the )?(?:laws?|statutes?|RCW|WAC|CETA|requirements?)` +
    String.raw`|break(?:s|ing)? the law|breach\w* (?:of )?(?:the )?(?:laws?|statutes?|RCW|WAC|CETA))`,
  "gi",
);
// Names PSE or its plan only; statutes say "utility" and "resources".
const SUBJECT_RE =
  /\b(?:plans?|ISP|integrated system plan|draft|PSE|Puget Sound Energy|Puget|company|proposal|portfolio)\b/i;
const PRONOUN_RE = /\b(?:it|its|they|their|this|these)\b/i;

interface Span {
  start: number;
  end: number;
  text: string;
}

function sentenceSpans(text: string): Span[] {
  const re = new RegExp(SENTENCE_BREAK.source, "g");
  const spans: Span[] = [];
  let last = 0;
  const push = (s: number, e: number) => {
    const t = text.slice(s, e);
    if (/[A-Za-z0-9]/.test(t)) spans.push({ start: s, end: e, text: t });
  };
  for (const m of text.matchAll(re)) {
    push(last, m.index);
    last = m.index + m[0].length;
  }
  push(last, text.length);
  return spans;
}

interface Hit {
  phrase: string;
  start: number;
  end: number;
  verdict: boolean;
  sentence: Span;
}

/**
 * Legal wording, sentence by sentence. `verdict` = a compliance verdict
 * about PSE or its plan: a subject term in the sentence, or a pronoun
 * before the verdict term and a subject term in the previous sentence.
 */
function legalHits(text: string): Hit[] {
  const spans = sentenceSpans(text);
  const hits: Hit[] = [];
  spans.forEach((s, i) => {
    const t = s.text.replace(/[’‘]/g, "'");
    const prev = i > 0 ? spans[i - 1]!.text : "";
    for (const m of t.matchAll(VERDICT_RE)) {
      const before = t.slice(0, m.index);
      const verdict =
        SUBJECT_RE.test(t) ||
        (PRONOUN_RE.test(before) && SUBJECT_RE.test(prev));
      hits.push({
        phrase: m[0],
        start: s.start + m.index,
        end: s.start + m.index + m[0].length,
        verdict,
        sentence: s,
      });
    }
  });
  return hits;
}

/** Verdict phrases in a claim's text (build rule 7). */
export function verdictPhrases(text: string): string[] {
  return legalHits(text)
    .filter((h) => h.verdict)
    .map((h) => h.phrase);
}

// ---------------------------------------------------------------- check

export interface PlanCheckInput {
  /** Letter body, before signature and sources. */
  body: string;
  /** Claims sent to the model (drafts) or stored with the draft (revisions). */
  selected: Claim[];
  /** Drafts only: anchor plan-claim ids per chosen theme (selectClaims). */
  anchorsByTheme?: Record<string, string[]>;
  mode: Mode;
  kind: "draft" | "revision";
  /** Revisions: sentences the person wrote into the letter themselves. */
  ownSentences?: string[];
}

export function checkPlanUse(x: PlanCheckInput): Flag[] {
  const { body } = x;
  const flags: Flag[] = [];
  const seen = new Set<string>();
  const add = (
    kind: FlagKind,
    blocking: boolean,
    figure: string,
    start: number,
    end: number,
    theme?: string,
  ) => {
    const key = `${kind}|${blocking}|${figure}`;
    if (seen.has(key)) return;
    seen.add(key);
    flags.push({
      kind,
      blocking,
      figure,
      context: end > start ? contextAround(body, start, end) : "",
      ...(theme !== undefined && { theme }),
    });
  };

  const spans = sentenceSpans(body);
  const own = new Set((x.ownSentences ?? []).map(normSentence));
  own.delete("");
  // Each sentence is normalized at most once (bodies run to 16k chars).
  const ownCache = new Map<Span, boolean>();
  const spanIsOwn = (sp: Span) => {
    if (own.size === 0) return false;
    let v = ownCache.get(sp);
    if (v === undefined) {
      v = own.has(normSentence(sp.text));
      ownCache.set(sp, v);
    }
    return v;
  };
  // Own only if every sentence the reference touches is the person's.
  const isOwn = (start: number, end: number) => {
    if (own.size === 0) return false;
    const touched = spans.filter((sp) => sp.start < end && sp.end > start);
    return touched.length > 0 && touched.every(spanIsOwn);
  };

  const byId = new Map(x.selected.map((c) => [c.id, c]));
  const plan = x.selected
    .filter((c) => c.isp_ref)
    .map((c) => ({ c, seq: ispSequence(c.isp_ref!) }));
  const lawOf = (c: Claim) =>
    c.pairs_with ? byId.get(c.pairs_with) : undefined;

  // Plan references: each must match a selected claim's isp_ref, and a
  // paired plan item needs its law next to it.
  const cited = new Set<string>();
  for (const r of parseLocators(body)) {
    if (!r.planContext) continue;
    const candidates = plan
      .filter((p) => sequenceMatches(r.locs, p.seq))
      .map((p) => p.c);
    if (!candidates.length) {
      add("citation", !isOwn(r.start, r.end), r.text, r.start, r.end);
      continue;
    }
    for (const c of candidates) cited.add(c.id);
    const laws = candidates
      .map(lawOf)
      .filter((l): l is Claim => l !== undefined);
    if (laws.length && !laws.some((l) => lawPresent(body, l))) {
      add("pairing", x.kind === "draft", r.text, r.start, r.end);
    }
  }

  // Drafts: the anchors the mode requires.
  if (x.kind === "draft" && x.anchorsByTheme) {
    const entries = Object.entries(x.anchorsByTheme).filter(
      ([, ids]) => ids.length,
    );
    if (x.mode === "standard") {
      if (
        entries.length &&
        !entries.some(([, ids]) => ids.some((id) => cited.has(id)))
      ) {
        add("pairing", true, "no plan item cited", 0, 0);
      }
    } else {
      for (const [theme, ids] of entries) {
        if (!ids.some((id) => cited.has(id))) {
          add("pairing", true, `no plan item cited for ${theme}`, 0, 0, theme);
        }
      }
    }
  }

  // Legal wording: verdicts block (unless the person wrote the sentence);
  // other legal vocabulary is a warning.
  for (const h of legalHits(body)) {
    add("legal", h.verdict && !spanIsOwn(h.sentence), h.phrase, h.start, h.end);
  }
  return flags;
}
