// Word diffs: between two PDFs (on their token streams) and between two short texts.

import { diffArrays } from "diff";
import type { DocText } from "./textmodel.ts";

export interface Hunk {
  id: string;
  /** Token ranges [start, end) in the old and new document. */
  oldStart: number;
  oldEnd: number;
  newStart: number;
  newEnd: number;
}

export type Piece = { type: "eq" | "del" | "ins"; text: string };

/** Equal runs this short between two changes are folded into one hunk. */
const MERGE_GAP = 3;

export function diffDocs(a: DocText, b: DocText): Hunk[] {
  const parts = diffArrays(
    a.tokens.map((t) => t.key),
    b.tokens.map((t) => t.key),
  );
  const raw: Array<[number, number, number, number]> = [];
  let oi = 0;
  let ni = 0;
  for (const part of parts) {
    const n = part.count ?? part.value.length;
    if (part.added) {
      raw.push([oi, oi, ni, ni + n]);
      ni += n;
    } else if (part.removed) {
      raw.push([oi, oi + n, ni, ni]);
      oi += n;
    } else {
      oi += n;
      ni += n;
    }
  }
  const merged: Array<[number, number, number, number]> = [];
  for (const r of raw) {
    const last = merged[merged.length - 1];
    if (last && r[0] - last[1] <= MERGE_GAP && r[2] - last[3] <= MERGE_GAP) {
      last[1] = Math.max(last[1], r[1]);
      last[3] = Math.max(last[3], r[3]);
    } else {
      merged.push([...r]);
    }
  }
  return merged.map(([oldStart, oldEnd, newStart, newEnd], i) => ({
    id: `H${i + 1}`,
    oldStart,
    oldEnd,
    newStart,
    newEnd,
  }));
}

/** Pieces of one hunk, with `context` unchanged words on each side. */
export function hunkPieces(a: DocText, b: DocText, h: Hunk, context = 8): Piece[] {
  const oldWords = a.tokens.slice(h.oldStart, h.oldEnd).map((t) => t.text);
  const newWords = b.tokens.slice(h.newStart, h.newEnd).map((t) => t.text);
  const before = b.tokens.slice(Math.max(0, h.newStart - context), h.newStart).map((t) => t.text);
  const after = b.tokens.slice(h.newEnd, h.newEnd + context).map((t) => t.text);
  const out: Piece[] = [];
  if (before.length) out.push({ type: "eq", text: (h.newStart > context ? "… " : "") + before.join(" ") });
  out.push(...diffWordLists(oldWords, newWords));
  if (after.length) out.push({ type: "eq", text: after.join(" ") + (h.newEnd + context < b.tokens.length ? " …" : "") });
  return out;
}

/** Splits text into words, keeping $...$ math together. */
export function words(text: string): string[] {
  return text.match(/\$[^$]+\$\S*|\S+/g) ?? [];
}

function diffWordLists(a: string[], b: string[]): Piece[] {
  const out: Piece[] = [];
  for (const part of diffArrays(a, b)) {
    const type = part.added ? "ins" : part.removed ? "del" : "eq";
    const text = part.value.join(" ");
    const last = out[out.length - 1];
    if (last && last.type === type) last.text += " " + text;
    else out.push({ type, text });
  }
  return out;
}

/** Word diff of two texts, e.g. a suggestion's original and replacement. */
export function wordDiff(a: string, b: string): Piece[] {
  return diffWordLists(words(a), words(b));
}

export function hunkKind(h: Hunk): "added" | "removed" | "changed" {
  if (h.oldEnd === h.oldStart) return "added";
  if (h.newEnd === h.newStart) return "removed";
  return "changed";
}

/** Raw range covered by a token range; for an empty range, the point where it would be. */
export function tokenRawRange(doc: DocText, start: number, end: number): { start: number; end: number; caret: boolean } {
  if (end > start) return { start: doc.tokens[start].start, end: doc.tokens[end - 1].end, caret: false };
  const t = doc.tokens[start] ?? doc.tokens[start - 1];
  if (!t) return { start: 0, end: 0, caret: true };
  return doc.tokens[start] ? { start: t.start, end: t.start + 1, caret: true } : { start: t.end - 1, end: t.end, caret: true };
}
