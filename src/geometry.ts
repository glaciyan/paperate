// Rectangles on the page for a range of the document text.
//
// Rectangles are normalised to the page (0..1 on both axes), so they stay valid at any zoom.

import type { PageViewport } from "./pdf.ts";
import type { DocText, TextItem, FontStyle } from "./textmodel.ts";

export interface NRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface PageRects {
  page: number;
  rects: NRect[];
}

let ctx: CanvasRenderingContext2D | null = null;
const widthCache = new Map<string, number>();
const fontListeners = new Set<() => void>();
let fontTimer = 0;
let loadedFamilies: Set<string> | null = null;

/** Embedded fonts that pdf.js has registered (under each item's fontName) and loaded. */
function fontLoaded(name: string): boolean {
  if (typeof document === "undefined" || !document.fonts) return false;
  loadedFamilies ??= new Set(
    [...document.fonts].filter((f) => f.status === "loaded").map((f) => f.family.replace(/^["']|["']$/g, "")),
  );
  return loadedFamilies.has(name);
}

/** Called after a page rendered: its fonts are loaded now, so earlier rectangles may be off. */
export function fontsMayHaveChanged() {
  loadedFamilies = null;
  clearTimeout(fontTimer);
  fontTimer = window.setTimeout(() => {
    for (const fn of fontListeners) fn();
  }, 120);
}

/** Calls `fn` when newly loaded fonts make earlier rectangles inaccurate. Returns an unsubscribe. */
export function onFontsChanged(fn: () => void): () => void {
  fontListeners.add(fn);
  return () => fontListeners.delete(fn);
}

function textWidth(s: string, family: string): number {
  const key = family + "\u0000" + s;
  let w = widthCache.get(key);
  if (w === undefined) {
    ctx ??= document.createElement("canvas").getContext("2d")!;
    ctx.font = `100px ${family}`;
    w = ctx.measureText(s).width;
    widthCache.set(key, w);
  }
  return w;
}

function spaces(s: string): number {
  let n = 0;
  for (const ch of s) if (ch === " ") n++;
  return n;
}

/** Horizontal position of character offset `k` in an item, as a fraction of its width. */
function fraction(item: TextItem, style: FontStyle | undefined, k: number): number {
  if (k <= 0) return 0;
  if (k >= item.str.length) return 1;
  // Until the page is rendered its embedded font is unknown; measure with the fallback.
  const fallback = style?.fontFamily || "serif";
  const family = fontLoaded(item.fontName) ? `"${item.fontName}", ${fallback}` : fallback;
  const total = textWidth(item.str, family);
  if (total <= 0) return k / item.str.length;
  const prefix = textWidth(item.str.slice(0, k), family);
  // Justified lines are wider than their glyphs; TeX puts the extra width between words.
  const size = Math.hypot(item.transform[0], item.transform[1]) || 1;
  const actual = (item.width / size) * 100;
  const extra = actual - total;
  const n = spaces(item.str);
  if (n > 0 && extra > 0 && extra < actual * 0.4) {
    return (prefix + (spaces(item.str.slice(0, k)) * extra) / n) / actual;
  }
  return prefix / total;
}

function itemRect(item: TextItem, style: FontStyle | undefined, from: number, to: number, vp: PageViewport): NRect {
  const [a, b, c, d, e, f] = item.transform;
  const fontHeight = Math.hypot(c, d) || item.height || 10;
  const ascent = style?.ascent && style.ascent > 0.5 && style.ascent < 1.2 ? style.ascent : 0.8;
  const descent = style?.descent && style.descent < 0 && style.descent > -0.5 ? style.descent : -0.22;
  const r0 = fraction(item, style, from);
  const r1 = fraction(item, style, to);
  // Direction of the baseline, for the rare rotated item.
  const len = Math.hypot(a, b) || 1;
  const ux = a / len;
  const uy = b / len;
  const x0 = e + ux * item.width * r0;
  const y0 = f + uy * item.width * r0;
  const x1 = e + ux * item.width * r1;
  const y1 = f + uy * item.width * r1;
  // Perpendicular to the baseline.
  const px = -uy;
  const py = ux;
  const pts = [
    [x0 + px * fontHeight * descent, y0 + py * fontHeight * descent],
    [x1 + px * fontHeight * descent, y1 + py * fontHeight * descent],
    [x0 + px * fontHeight * ascent, y0 + py * fontHeight * ascent],
    [x1 + px * fontHeight * ascent, y1 + py * fontHeight * ascent],
  ].map(([x, y]) => vp.convertToViewportPoint(x, y));
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  const left = Math.min(...xs);
  const top = Math.min(...ys);
  return {
    x: left / vp.width,
    y: top / vp.height,
    w: (Math.max(...xs) - left) / vp.width,
    h: (Math.max(...ys) - top) / vp.height,
  };
}

/** Joins rectangles that sit on the same line and touch or nearly touch. */
function mergeLine(rects: NRect[]): NRect[] {
  const out: NRect[] = [];
  for (const r of rects) {
    const last = out[out.length - 1];
    const sameLine = last && Math.abs(last.y + last.h / 2 - (r.y + r.h / 2)) < Math.max(last.h, r.h) * 0.5;
    const gap = last ? r.x - (last.x + last.w) : Infinity;
    if (last && sameLine && gap > -0.02 && gap < 0.03) {
      const x = Math.min(last.x, r.x);
      const y = Math.min(last.y, r.y);
      last.w = Math.max(last.x + last.w, r.x + r.w) - x;
      last.h = Math.max(last.y + last.h, r.y + r.h) - y;
      last.x = x;
      last.y = y;
    } else {
      out.push({ ...r });
    }
  }
  return out;
}

/** Rectangles covering raw range [start, end), grouped by page. */
export function rangeRects(doc: DocText, viewports: PageViewport[], start: number, end: number): PageRects[] {
  const spans = new Map<number, [number, number]>(); // item -> [from, to)
  for (let r = Math.max(0, start); r < Math.min(end, doc.raw.length); r++) {
    const item = doc.rawItem[r];
    if (item < 0) continue;
    const off = doc.rawOff[r];
    const s = spans.get(item);
    if (s) {
      s[0] = Math.min(s[0], off);
      s[1] = Math.max(s[1], off + 1);
    } else {
      spans.set(item, [off, off + 1]);
    }
  }
  const byPage = new Map<number, NRect[]>();
  for (const [g, [from, to]] of spans) {
    const p = doc.itemPage[g];
    const pageText = doc.pages[p];
    const item = pageText.items[doc.itemLocal[g]];
    if (!item.str.slice(from, to).trim()) continue;
    const rect = itemRect(item, pageText.styles[item.fontName], from, to, viewports[p]);
    if (!byPage.has(p)) byPage.set(p, []);
    byPage.get(p)!.push(rect);
  }
  return [...byPage.entries()].map(([page, rects]) => ({ page, rects: mergeLine(rects) }));
}
