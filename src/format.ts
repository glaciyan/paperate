// The Paperate review format (version 1). See REVIEW_FORMAT.md.
//
// One JSON file holds what an agent says about a paper:
//   - a review: summary, strengths, weaknesses and findings anchored to quotes in the PDF
//   - a rewrite log: the changes an agent made, with the reason for each
// A file may contain both. The parser is lenient: it accepts common variants that agents
// produce (capitalised severities, "critical", a single `quote` instead of `anchors`) and
// reports them as warnings instead of rejecting the file.

export type Severity = "major" | "minor" | "suggestion";
export const SEVERITIES: Severity[] = ["major", "minor", "suggestion"];
export const SEVERITY_LABEL: Record<Severity, string> = {
  major: "Major",
  minor: "Minor",
  suggestion: "Suggestion",
};

export interface Anchor {
  /** Text copied from the paper, as it reads in the PDF. Ellipses (...) skip text. */
  quote: string;
  /** 1-based PDF page, used to pick between repeated quotes and as a fallback. */
  page?: number;
}

export interface Suggestion {
  /** The text to replace. Defaults to the first anchor's quote. */
  original?: string;
  /** The proposed text. An empty string proposes deleting `original`. */
  replacement: string;
}

export interface Finding {
  id: string;
  severity: Severity;
  title: string;
  /** Markdown with $math$. */
  body: string;
  anchors: Anchor[];
  suggestion?: Suggestion;
  section?: string;
  category?: string;
}

export interface Change {
  id: string;
  title: string;
  /** Markdown with $math$. */
  reason?: string;
  /** Text before the change, as it reads in the old PDF. Empty for an insertion. */
  original: string;
  /** Text after the change, as it reads in the new PDF. Empty for a deletion. */
  replacement: string;
  page?: number;
  file?: string;
  section?: string;
  /** Ids of the findings this change addresses. */
  addresses?: string[];
}

export interface Review {
  format: "paperate-review";
  version: 1;
  title?: string;
  paper?: { title?: string; file?: string; revision?: string };
  reviewer?: { name?: string; model?: string };
  created?: string;
  summary?: string;
  strengths: string[];
  weaknesses: string[];
  findings: Finding[];
  changes: Change[];
}

export class FormatError extends Error {}

const SEVERITY_ALIASES: Record<string, Severity> = {
  major: "major",
  critical: "major",
  fatal: "major",
  high: "major",
  minor: "minor",
  low: "minor",
  nit: "minor",
  typo: "minor",
  suggestion: "suggestion",
  optional: "suggestion",
  idea: "suggestion",
  info: "suggestion",
};

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function str(v: unknown): string | undefined {
  if (typeof v === "string") return v;
  if (typeof v === "number") return String(v);
  return undefined;
}

function page(v: unknown): number | undefined {
  const n = typeof v === "string" ? Number.parseInt(v, 10) : v;
  return typeof n === "number" && Number.isFinite(n) && n >= 1 ? Math.floor(n) : undefined;
}

function strList(v: unknown, where: string, warnings: string[]): string[] {
  if (v === undefined || v === null) return [];
  if (typeof v === "string") return [v];
  if (!Array.isArray(v)) {
    warnings.push(`${where} should be a list of strings; ignored.`);
    return [];
  }
  return v.map((x) => str(x)).filter((x): x is string => !!x && x.trim() !== "");
}

function parseAnchors(f: Record<string, unknown>, where: string, warnings: string[]): Anchor[] {
  const out: Anchor[] = [];
  const raw = f.anchors ?? f.anchor ?? f.locations;
  const list = raw === undefined ? [] : Array.isArray(raw) ? raw : [raw];
  for (const [i, a] of list.entries()) {
    if (typeof a === "string") {
      out.push({ quote: a, page: page(f.page) });
    } else if (isObj(a) && str(a.quote ?? a.text)) {
      out.push({ quote: str(a.quote ?? a.text)!, page: page(a.page) });
    } else if (isObj(a) && page(a.page)) {
      out.push({ quote: "", page: page(a.page) });
    } else {
      warnings.push(`${where}.anchors[${i}] has no quote; ignored.`);
    }
  }
  // Shorthand: { "quote": "...", "page": 3 } directly on the finding.
  const q = str(f.quote);
  if (q) out.push({ quote: q, page: page(f.page) });
  if (out.length === 0 && page(f.page)) out.push({ quote: "", page: page(f.page) });
  return out;
}

function parseFinding(f: unknown, i: number, warnings: string[]): Finding | null {
  const where = `findings[${i}]`;
  if (!isObj(f)) {
    warnings.push(`${where} is not an object; ignored.`);
    return null;
  }
  const title = str(f.title)?.trim();
  if (!title) {
    warnings.push(`${where} has no title; ignored.`);
    return null;
  }
  const sevRaw = (str(f.severity ?? f.type ?? f.level) ?? "").trim().toLowerCase();
  let severity = SEVERITY_ALIASES[sevRaw];
  if (!severity) {
    warnings.push(`${where} ("${title}") has severity "${sevRaw}"; shown as a suggestion.`);
    severity = "suggestion";
  } else if (sevRaw !== severity) {
    warnings.push(`${where} ("${title}") severity "${sevRaw}" is shown as ${severity}.`);
  }
  let suggestion: Suggestion | undefined;
  const s = f.suggestion ?? f.rewrite;
  if (typeof s === "string") suggestion = { replacement: s };
  else if (isObj(s) && str(s.replacement ?? s.new ?? s.text) !== undefined) {
    suggestion = {
      original: str(s.original ?? s.old),
      replacement: str(s.replacement ?? s.new ?? s.text)!,
    };
  }
  return {
    id: str(f.id)?.trim() || `F${i + 1}`,
    severity,
    title,
    body: str(f.body ?? f.description ?? f.comment) ?? "",
    anchors: parseAnchors(f, where, warnings),
    suggestion,
    section: str(f.section),
    category: str(f.category),
  };
}

function parseChange(c: unknown, i: number, warnings: string[]): Change | null {
  const where = `changes[${i}]`;
  if (!isObj(c)) {
    warnings.push(`${where} is not an object; ignored.`);
    return null;
  }
  const original = str(c.original ?? c.old) ?? "";
  const replacement = str(c.replacement ?? c.new) ?? "";
  if (!original && !replacement) {
    warnings.push(`${where} has neither original nor replacement text; ignored.`);
    return null;
  }
  const addresses = strList(c.addresses, `${where}.addresses`, warnings);
  return {
    id: str(c.id)?.trim() || `C${i + 1}`,
    title: str(c.title)?.trim() || (replacement ? "Changed text" : "Removed text"),
    reason: str(c.reason ?? c.body),
    original,
    replacement,
    page: page(c.page),
    file: str(c.file),
    section: str(c.section),
    addresses: addresses.length ? addresses : undefined,
  };
}

/** Parses a review file. Throws FormatError when nothing usable is in it. */
export function parseReview(input: unknown): { review: Review; warnings: string[] } {
  const warnings: string[] = [];
  if (!isObj(input)) throw new FormatError("The review must be a JSON object.");
  if (input.format !== undefined && input.format !== "paperate-review") {
    warnings.push(`"format" is "${String(input.format)}", expected "paperate-review".`);
  }
  if (input.version !== undefined && input.version !== 1) {
    warnings.push(`"version" is ${String(input.version)}; this viewer reads version 1.`);
  }
  const findingsRaw = input.findings ?? [];
  const changesRaw = input.changes ?? [];
  if (!Array.isArray(findingsRaw)) throw new FormatError(`"findings" must be a list.`);
  if (!Array.isArray(changesRaw)) throw new FormatError(`"changes" must be a list.`);

  const findings = findingsRaw
    .map((f, i) => parseFinding(f, i, warnings))
    .filter((f): f is Finding => !!f);
  const changes = changesRaw
    .map((c, i) => parseChange(c, i, warnings))
    .filter((c): c is Change => !!c);

  // Ids must be unique: they key dismissals and link changes to findings.
  const seen = new Set<string>();
  for (const item of [...findings, ...changes]) {
    let id = item.id;
    for (let n = 2; seen.has(id); n++) id = `${item.id}-${n}`;
    if (id !== item.id) {
      warnings.push(`Duplicate id "${item.id}" renamed to "${id}".`);
      item.id = id;
    }
    seen.add(id);
  }

  const summary = str(input.summary);
  if (!findings.length && !changes.length && !summary) {
    throw new FormatError("The file has no summary, findings or changes.");
  }
  const paper = isObj(input.paper)
    ? { title: str(input.paper.title), file: str(input.paper.file), revision: str(input.paper.revision) }
    : undefined;
  const reviewer = isObj(input.reviewer)
    ? { name: str(input.reviewer.name), model: str(input.reviewer.model) }
    : typeof input.reviewer === "string"
      ? { name: input.reviewer }
      : undefined;

  return {
    review: {
      format: "paperate-review",
      version: 1,
      title: str(input.title),
      paper,
      reviewer,
      created: str(input.created ?? input.date),
      summary,
      strengths: strList(input.strengths, "strengths", warnings),
      weaknesses: strList(input.weaknesses, "weaknesses", warnings),
      findings,
      changes,
    },
    warnings,
  };
}

/** The text a finding's suggestion replaces. */
export function suggestionOriginal(f: Finding): string {
  return f.suggestion?.original ?? f.anchors.find((a) => a.quote)?.quote ?? "";
}
