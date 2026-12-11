// A small, safe Markdown renderer for review text: paragraphs, lists, block quotes,
// **bold**, *italic*, `code`, [links](https://...) and $math$ / $$math$$ via KaTeX.
// All input is escaped first, so a review cannot inject markup.

import katex from "katex";
import type { Piece } from "./diff.ts";

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

function math(tex: string, display: boolean): string {
  try {
    return katex.renderToString(tex, { displayMode: display, throwOnError: false, trust: false, output: "html" });
  } catch {
    return `<code>${esc(tex)}</code>`;
  }
}

/** Inline Markdown to HTML. */
export function inline(src: string): string {
  // Pull out code and math first so their contents are not touched by other rules.
  const slots: string[] = [];
  const keep = (html: string) => `\u0000${slots.push(html) - 1}\u0000`;
  let s = src
    .replace(/`([^`]+)`/g, (_, c: string) => keep(`<code>${esc(c)}</code>`))
    .replace(/\$\$([^$]+)\$\$/g, (_, t: string) => keep(math(t, true)))
    .replace(/(^|[^\\$])\$([^$\n]+?)\$(?!\d)/g, (_, pre: string, t: string) => pre + keep(math(t, false)))
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, (_, text: string, url: string) =>
      keep(`<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(text)}</a>`))
    .replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/g, (_, pre: string, url: string) =>
      pre + keep(`<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(url)}</a>`));
  s = esc(s)
    .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[^*\w])\*(?!\s)(.+?)\*(?!\w)/g, "$1<em>$2</em>")
    .replace(/(^|[^\w])_(?!\s)(.+?)_(?!\w)/g, "$1<em>$2</em>");
  return s.replace(/\u0000(\d+)\u0000/g, (_, i: string) => slots[Number(i)]);
}

/** Block Markdown to HTML. */
export function markdown(src: string): string {
  const lines = src.replace(/\r\n?/g, "\n").split("\n");
  const out: string[] = [];
  let para: string[] = [];
  let list: { tag: "ul" | "ol"; items: string[] } | null = null;
  let quote: string[] = [];

  const flushPara = () => {
    if (para.length) out.push(`<p>${inline(para.join(" "))}</p>`);
    para = [];
  };
  const flushList = () => {
    if (list) out.push(`<${list.tag}>${list.items.map((i) => `<li>${inline(i)}</li>`).join("")}</${list.tag}>`);
    list = null;
  };
  const flushQuote = () => {
    if (quote.length) out.push(`<blockquote>${markdown(quote.join("\n"))}</blockquote>`);
    quote = [];
  };
  const flush = () => {
    flushPara();
    flushList();
    flushQuote();
  };

  for (const line of lines) {
    const bullet = /^\s*[-*+]\s+(.*)$/.exec(line);
    const numbered = /^\s*\d+[.)]\s+(.*)$/.exec(line);
    const q = /^\s*>\s?(.*)$/.exec(line);
    const heading = /^\s*#{1,6}\s+(.*)$/.exec(line);
    if (!line.trim()) {
      flush();
    } else if (q) {
      flushPara();
      flushList();
      quote.push(q[1]);
    } else if (heading) {
      flush();
      out.push(`<p><strong>${inline(heading[1])}</strong></p>`);
    } else if (bullet || numbered) {
      flushPara();
      flushQuote();
      const tag = bullet ? "ul" : "ol";
      if (list && list.tag !== tag) flushList();
      list ??= { tag, items: [] };
      list.items.push((bullet ?? numbered)![1]);
    } else if (list && /^\s{2,}/.test(line)) {
      list.items[list.items.length - 1] += " " + line.trim();
    } else {
      flushList();
      flushQuote();
      para.push(line.trim());
    }
  }
  flush();
  return out.join("");
}

/** Renders diff pieces; math inside a piece is typeset. */
export function piecesHtml(pieces: Piece[]): string {
  return pieces
    .map((p) => {
      const body = inline(p.text);
      if (p.type === "del") return `<del>${body}</del>`;
      if (p.type === "ins") return `<ins>${body}</ins>`;
      return `<span>${body}</span>`;
    })
    .join(" ");
}

export { esc };
