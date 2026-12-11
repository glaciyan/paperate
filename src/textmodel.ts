// The text of a PDF as one string, with a way back from every character to the pdf.js
// text item it came from. Anchoring and diffing work on this string; highlighting maps
// the result back to items and from there to rectangles on the page.
//
// Pure: no DOM, no pdf.js import, so the command-line checker can use it too.

export interface TextItem {
  str: string;
  hasEOL: boolean;
  transform: number[];
  width: number;
  height: number;
  fontName: string;
}

export interface FontStyle {
  fontFamily?: string;
  ascent?: number;
  descent?: number;
  vertical?: boolean;
}

export interface PageText {
  items: TextItem[];
  styles: Record<string, FontStyle>;
}

export interface Token {
  /** Comparison key: normalised spelling, hyphens removed. */
  key: string;
  text: string;
  /** Raw range [start, end). */
  start: number;
  end: number;
}

export interface DocText {
  pages: PageText[];
  /** Reading-order text of the whole document; lines end with \n, pages with \n\n. */
  raw: string;
  /** For each raw character: global item index, or -1 for an inserted separator. */
  rawItem: Int32Array;
  /** For each raw character: offset inside its item's string. */
  rawOff: Int32Array;
  /** Global item index -> page index (0-based) and index inside that page's items. */
  itemPage: Int32Array;
  itemLocal: Int32Array;
  /** Raw index at which each page starts. */
  pageStart: number[];
  /** Letters and digits only, lower case, Greek spelled out, citations removed. */
  norm: string;
  /** For each norm character: its raw index. */
  normRaw: Int32Array;
  tokens: Token[];
}

const GREEK: Record<string, string> = {
  α: "alpha", β: "beta", γ: "gamma", δ: "delta", ε: "epsilon", ϵ: "epsilon", ζ: "zeta",
  η: "eta", θ: "theta", ϑ: "theta", ι: "iota", κ: "kappa", λ: "lambda", μ: "mu", ν: "nu",
  ξ: "xi", ο: "o", π: "pi", ϖ: "pi", ρ: "rho", ϱ: "rho", σ: "sigma", ς: "sigma", τ: "tau",
  υ: "upsilon", φ: "phi", ϕ: "phi", χ: "chi", ψ: "psi", ω: "omega",
};

const normCache = new Map<string, string>();

/** Normalised form of one character: lower-case letters and digits, possibly several. */
export function normChar(ch: string): string {
  let out = normCache.get(ch);
  if (out !== undefined) return out;
  const lower = ch.toLowerCase();
  if (GREEK[lower]) {
    out = GREEK[lower];
  } else {
    out = "";
    for (const c of lower.normalize("NFKD")) {
      if (/[\p{L}\p{N}]/u.test(c) && !/\p{M}/u.test(c)) out += c;
    }
  }
  normCache.set(ch, out);
  return out;
}

/** Numeric citations like [2], [1, Fig. 3] or [3, Sec. II]. They are left out of `norm`,
 *  so quotes match whether or not they include them (or contain \cite{...} instead). */
export const CITATION_RE = /\[\d+(?:[^\]\n]{0,40})?\]/g;

function tokenKey(text: string): string {
  return text
    .normalize("NFKC")
    .replace(/[‘’‛]/g, "'")
    .replace(/[“”‟]/g, '"')
    .replace(/[-­‐‑]/g, "");
}

export function buildDocText(pages: PageText[]): DocText {
  const raw: string[] = [];
  const rawItem: number[] = [];
  const rawOff: number[] = [];
  const itemPage: number[] = [];
  const itemLocal: number[] = [];
  const pageStart: number[] = [];

  const push = (ch: string, item: number, off: number) => {
    raw.push(ch);
    rawItem.push(item);
    rawOff.push(off);
  };

  // Hyphenated compounds that appear inside a line somewhere ("vision-language"). A line
  // break after "vision-" keeps the hyphen when the compound is known, else drops it.
  const compounds = new Set<string>();
  for (const pg of pages) {
    for (const it of pg.items) {
      for (const m of it.str.matchAll(/(\p{L}+)-(\p{L}+)/gu)) compounds.add(m[0].toLowerCase());
    }
  }

  let g = 0;
  // A line ended with a hyphen; decide when the next line's first letter is known.
  let pendingHyphen = false;
  for (let p = 0; p < pages.length; p++) {
    pageStart.push(raw.length);
    pendingHyphen = false;
    const items = pages[p].items;
    for (let i = 0; i < items.length; i++, g++) {
      itemPage.push(p);
      itemLocal.push(i);
      const s = items[i].str;
      // Between a line-end hyphen and the next line, whitespace and empty items say nothing.
      if (pendingHyphen && s.trim() === "") continue;
      if (pendingHyphen) {
        pendingHyphen = false;
        const right = /^\p{L}+/u.exec(s.trimStart())?.[0] ?? "";
        const left = /\p{L}+(?=-$)/u.exec(raw.slice(-40).join("").replace(/[‐‑]$/, "-"))?.[0] ?? "";
        if (/^\p{Ll}/u.test(right) && !compounds.has(`${left}-${right}`.toLowerCase())) {
          // "manip-" + "ulation": a word broken across lines. Drop the hyphen.
          raw.pop();
          rawItem.pop();
          rawOff.pop();
        }
        // "VLA-" + "RL": keep the hyphen and join without a break.
      }
      for (let k = 0; k < s.length; k++) push(s[k], g, k);
      if (items[i].hasEOL) {
        if (/[\p{L}\p{N}][-‐‑]$/u.test(raw.slice(-2).join(""))) pendingHyphen = true;
        else push("\n", -1, 0);
      }
    }
    if (pendingHyphen) push("\n", -1, 0);
    push("\n", -1, 0);
    push("\n", -1, 0);
  }

  const rawStr = raw.join("");

  // Positions inside numeric citations are skipped in `norm`.
  const skip = new Uint8Array(rawStr.length);
  for (const m of rawStr.matchAll(CITATION_RE)) skip.fill(1, m.index!, m.index! + m[0].length);

  const norm: string[] = [];
  const normRaw: number[] = [];
  for (let r = 0; r < rawStr.length; r++) {
    if (skip[r] || rawItem[r] < 0) continue;
    const n = normChar(rawStr[r]);
    for (const c of n) {
      norm.push(c);
      normRaw.push(r);
    }
  }

  const tokens: Token[] = [];
  for (const m of rawStr.matchAll(/\S+/g)) {
    tokens.push({ key: tokenKey(m[0]), text: m[0], start: m.index!, end: m.index! + m[0].length });
  }

  return {
    pages,
    raw: rawStr,
    rawItem: Int32Array.from(rawItem),
    rawOff: Int32Array.from(rawOff),
    itemPage: Int32Array.from(itemPage),
    itemLocal: Int32Array.from(itemLocal),
    pageStart,
    norm: norm.join(""),
    normRaw: Int32Array.from(normRaw),
    tokens,
  };
}

/** 0-based page of a raw index. */
export function pageOfRaw(doc: DocText, r: number): number {
  let lo = 0;
  let hi = doc.pageStart.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (doc.pageStart[mid] <= r) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** Converts pdf.js getTextContent() output into PageText, dropping marked-content entries. */
export function toPageText(content: { items: unknown[]; styles: unknown }): PageText {
  const items: TextItem[] = [];
  for (const it of content.items as Array<Partial<TextItem>>) {
    if (typeof it.str !== "string" || !it.transform) continue;
    items.push({
      str: it.str,
      hasEOL: !!it.hasEOL,
      transform: it.transform,
      width: it.width ?? 0,
      height: it.height ?? 0,
      fontName: it.fontName ?? "",
    });
  }
  return { items, styles: (content.styles ?? {}) as Record<string, FontStyle> };
}
