// Finds a quote from a review in the PDF text.
//
// Both sides are reduced to letters and digits (see textmodel.ts), so line breaks,
// hyphenation, punctuation, ligatures, numeric citations and simple LaTeX ($\pi_{0.6}$
// matches "π0.6") do not matter. When the exact quote is not there, the start and end of
// the quote are matched separately, which survives small wording differences in between.

import { CITATION_RE, normChar, pageOfRaw, type DocText } from "./textmodel.ts";

export type AnchorStatus = "exact" | "fuzzy" | "missing";

export interface AnchorMatch {
  status: AnchorStatus;
  /** Raw range [start, end); -1 when missing. */
  start: number;
  end: number;
  /** 0-based page, or -1 when missing. */
  page: number;
}

const DROP_COMMANDS = /\\(?:cite[tp]?|citeauthor|ref|eqref|autoref|cref|Cref|label|url|footnote)\*?(?:\[[^\]]*\])*\{[^}]*\}/g;

/** Strips LaTeX that does not appear as text in the PDF. */
export function cleanQuote(q: string): string {
  return q
    .replace(DROP_COMMANDS, " ")
    .replace(CITATION_RE, " ")
    .replace(/\\([a-zA-Z]+)\*?(?=\s*[{[])/g, " ") // \textbf{x} -> {x}
    .replace(/\\(alpha|beta|gamma|delta|epsilon|varepsilon|zeta|eta|theta|vartheta|iota|kappa|lambda|mu|nu|xi|pi|varpi|rho|varrho|sigma|tau|upsilon|phi|varphi|chi|psi|omega)(?![a-zA-Z])/gi,
      (_, name: string) => name.replace(/^var/, ""))
    .replace(/\\[a-zA-Z]+/g, " ") // other commands: \times, \ldots, ...
    .replace(/\\./g, " "); // \%, \&, \_, ...
}

export function normalize(q: string): string {
  let out = "";
  for (const ch of cleanQuote(q)) out += normChar(ch);
  return out;
}

const CITE_AT = /\[\d+(?:[^\]\n]{0,40})?\]/y;

/** Length of the quote's tail after its last word: punctuation and citations like " [2], [5]." */
function tailLength(q: string): number {
  let s = q.replace(DROP_COMMANDS, "[1]");
  let n = 0;
  for (;;) {
    const m = /(?:\s*\[\d+[^\]\n]{0,40}\]|[^\p{L}\p{N}])$/u.exec(s);
    if (!m) return n;
    s = s.slice(0, -m[0].length);
    n += m[0].length;
  }
}

/** Letters and digits decide the match; extend its end over the punctuation and citations
 *  that the quote ends with, so a highlight includes "[2], [5]." when the quote does. */
function extendEnd(doc: DocText, end: number, quote: string): number {
  const tail = tailLength(quote);
  if (!tail) return end;
  let budget = Math.max(tail * 3, tail + 12);
  let r = end;
  while (r < doc.raw.length && budget > 0) {
    CITE_AT.lastIndex = r;
    const m = CITE_AT.exec(doc.raw);
    if (m) {
      r += m[0].length;
      budget -= m[0].length;
      continue;
    }
    const ch = doc.raw[r];
    if (/[\p{L}\p{N}]/u.test(ch) || (ch === "\n" && doc.raw[r + 1] === "\n")) break;
    r++;
    budget--;
  }
  // End on the same character as the quote: "[5]" should not take the "." after it.
  const last = quote.trimEnd().slice(-1);
  const trimmed = doc.raw.lastIndexOf(last, r - 1);
  if (trimmed >= end) r = trimmed + 1;
  while (r > end && /\s/.test(doc.raw[r - 1])) r--;
  return r;
}

function allIndexes(hay: string, needle: string, from = 0, to = hay.length): number[] {
  const out: number[] = [];
  if (!needle) return out;
  for (let i = hay.indexOf(needle, from); i !== -1 && i + needle.length <= to; i = hay.indexOf(needle, i + 1)) {
    out.push(i);
    if (out.length > 500) break;
  }
  return out;
}

interface NormMatch {
  start: number;
  end: number;
  fuzzy: boolean;
}

/** Finds one normalised segment in norm[from, to), preferring positions close to `near`. */
function findSegment(norm: string, seg: string, from: number, to: number, near: (i: number) => number): NormMatch | null {
  const pick = (cands: NormMatch[]) =>
    cands.length ? cands.reduce((a, b) => (near(b.start) < near(a.start) ? b : a)) : null;

  const exact = allIndexes(norm, seg, from, to).map((i) => ({ start: i, end: i + seg.length, fuzzy: false }));
  if (exact.length) return pick(exact);
  if (seg.length < 16) return null;

  // Match the beginning and the end separately; the middle may differ.
  for (const len of [40, 28, 18, 12]) {
    if (seg.length < len * 2) continue;
    const head = seg.slice(0, len);
    const tail = seg.slice(-len);
    const heads = allIndexes(norm, head, from, to);
    const tails = allIndexes(norm, tail, from, to);
    const both: NormMatch[] = [];
    for (const h of heads) {
      for (const t of tails) {
        const span = t + len - h;
        if (span >= seg.length * 0.6 && span <= seg.length * 1.6 + 20) {
          both.push({ start: h, end: t + len, fuzzy: true });
        }
      }
    }
    if (both.length) return pick(both);
    // Only one end found: assume the quote's length from there.
    if (len <= 18) continue;
    const one = [
      ...heads.map((h) => ({ start: h, end: Math.min(norm.length, h + seg.length), fuzzy: true })),
      ...tails.map((t) => ({ start: Math.max(0, t + len - seg.length), end: t + len, fuzzy: true })),
    ];
    if (one.length) return pick(one);
  }
  return null;
}

/**
 * Finds `quote` in the document. `pageHint` is 1-based. Text after "..." or "…" is a
 * further part of the same quote, searched after the previous part.
 */
export function findQuote(doc: DocText, quote: string, pageHint?: number): AnchorMatch {
  const missing: AnchorMatch = { status: "missing", start: -1, end: -1, page: -1 };
  const parts = quote
    .split(/\s*(?:\.\.\.|…|\[\s*\.\.\.\s*\])\s*/)
    .map(normalize)
    .filter((p) => p.length > 0);
  if (!parts.length) return missing;

  const { norm, normRaw } = doc;
  const hint = pageHint !== undefined ? pageHint - 1 : undefined;
  const near = (i: number) => {
    if (hint === undefined) return i / Math.max(1, norm.length); // earliest wins
    return Math.abs(pageOfRaw(doc, normRaw[i]) - hint) + i / Math.max(1, norm.length);
  };

  const first = findSegment(norm, parts[0], 0, norm.length, near);
  let start: number;
  let end: number;
  let fuzzy = false;
  if (first) {
    start = first.start;
    end = first.end;
    fuzzy = first.fuzzy;
    for (const part of parts.slice(1)) {
      const next = findSegment(norm, part, end, Math.min(norm.length, end + 4000), (i) => i);
      if (!next) {
        fuzzy = true;
        continue;
      }
      end = next.end;
      fuzzy ||= next.fuzzy;
    }
  } else {
    // The first part is missing; anchor on any later part.
    let found: NormMatch | null = null;
    for (const part of parts.slice(1)) {
      found = findSegment(norm, part, 0, norm.length, near);
      if (found) break;
    }
    if (!found) return missing;
    start = found.start;
    end = found.end;
    fuzzy = true;
  }

  const rawStart = normRaw[start];
  const rawEnd = extendEnd(doc, normRaw[end - 1] + 1, quote);
  return { status: fuzzy ? "fuzzy" : "exact", start: rawStart, end: rawEnd, page: pageOfRaw(doc, rawStart) };
}
