// The review as one document: shown in a dialog ("View as Report") and as Markdown
// ("Copy Report"), e.g. to hand the accepted findings back to an agent.

import { h, icon, copyText, toast } from "./dom.ts";
import { SEVERITIES, SEVERITY_LABEL, suggestionOriginal, type Change, type Finding, type Review } from "./format.ts";
import { markdown, piecesHtml, inline } from "./markdown.ts";
import { wordDiff } from "./diff.ts";

export interface ReportContext {
  review: Review;
  paperName: string;
  /** Ids of dismissed findings and changes; they are left out. */
  dismissed: Set<string>;
  /** 1-based page where each finding or change was found. */
  pages: Map<string, number>;
}

function location(ctx: ReportContext, item: Finding | Change): string {
  const page = ctx.pages.get(item.id);
  return [page ? `p. ${page}` : "", item.section ?? ""].filter(Boolean).join(", ");
}

export function reportMarkdown(ctx: ReportContext): string {
  const { review } = ctx;
  const out: string[] = [];
  out.push(`# ${review.title ?? `Review of ${review.paper?.title ?? ctx.paperName}`}`, "");
  const meta = [
    review.reviewer?.name,
    review.reviewer?.model,
    review.created,
    review.paper?.revision ? `revision ${review.paper.revision}` : "",
  ].filter(Boolean);
  if (meta.length) out.push(meta.join(" · "), "");
  if (review.summary) out.push("## Summary", "", review.summary.trim(), "");
  if (review.strengths.length) out.push("## Strengths", "", ...review.strengths.map((s) => `- ${s}`), "");
  if (review.weaknesses.length) out.push("## Weaknesses", "", ...review.weaknesses.map((s) => `- ${s}`), "");

  const findings = review.findings.filter((f) => !ctx.dismissed.has(f.id));
  if (findings.length) out.push("## Findings", "");
  for (const sev of SEVERITIES) {
    const list = findings.filter((f) => f.severity === sev);
    if (!list.length) continue;
    out.push(`### ${SEVERITY_LABEL[sev]}`, "");
    for (const f of list) {
      const loc = location(ctx, f);
      out.push(`#### ${f.id}. ${f.title}${loc ? ` (${loc})` : ""}`, "");
      for (const a of f.anchors.filter((a) => a.quote)) out.push(`> ${a.quote}`, "");
      if (f.body.trim()) out.push(f.body.trim(), "");
      if (f.suggestion) {
        if (f.suggestion.original && f.suggestion.original !== f.anchors[0]?.quote) {
          out.push(`Original: "${f.suggestion.original}"`, "");
        }
        out.push(f.suggestion.replacement ? `Suggested text: "${f.suggestion.replacement}"` : "Suggested: delete this text.", "");
      }
    }
  }
  const changes = review.changes.filter((c) => !ctx.dismissed.has(c.id));
  if (changes.length) {
    out.push("## Changes", "");
    for (const c of changes) {
      const loc = [location(ctx, c), c.file].filter(Boolean).join(", ");
      out.push(`#### ${c.id}. ${c.title}${loc ? ` (${loc})` : ""}`, "");
      if (c.addresses?.length) out.push(`Addresses: ${c.addresses.join(", ")}`, "");
      if (c.original) out.push(`Old: "${c.original}"`, "");
      if (c.replacement) out.push(`New: "${c.replacement}"`, "");
      if (c.reason) out.push(c.reason.trim(), "");
    }
  }
  const omitted = review.findings.length + review.changes.length - findings.length - changes.length;
  if (omitted) out.push(`_${omitted} dismissed item${omitted === 1 ? "" : "s"} omitted._`, "");
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim() + "\n";
}

export async function copyReport(ctx: ReportContext) {
  const ok = await copyText(reportMarkdown(ctx));
  const n = ctx.review.findings.filter((f) => !ctx.dismissed.has(f.id)).length;
  const d = ctx.dismissed.size;
  toast(ok ? `Copied the report as Markdown: ${n} finding${n === 1 ? "" : "s"}${d ? `, ${d} dismissed left out` : ""}.` : "Copying failed.");
}

export function suggestionHtml(original: string, replacement: string): string {
  return piecesHtml(wordDiff(original, replacement));
}

export function showReport(ctx: ReportContext) {
  const { review } = ctx;
  const doc = h("article", { class: "report-doc" });
  doc.append(h("h1", null, review.title ?? `Review of ${review.paper?.title ?? ctx.paperName}`));
  const meta = [review.reviewer?.name, review.reviewer?.model, review.created, review.paper?.revision ? `revision ${review.paper.revision}` : ""].filter(Boolean);
  if (meta.length) doc.append(h("p", { class: "meta" }, meta.join(" · ")));
  if (review.summary) doc.append(h("h2", null, "Summary"), h("div", { class: "md", html: markdown(review.summary) }));
  const list = (title: string, items: string[]) => {
    if (!items.length) return;
    doc.append(h("h2", null, title), h("ul", null, items.map((s) => h("li", { html: inline(s) }))));
  };
  list("Strengths", review.strengths);
  list("Weaknesses", review.weaknesses);

  const findings = review.findings.filter((f) => !ctx.dismissed.has(f.id));
  for (const sev of SEVERITIES) {
    const fs = findings.filter((f) => f.severity === sev);
    if (!fs.length) continue;
    doc.append(h("h2", null, `${SEVERITY_LABEL[sev]} (${fs.length})`));
    for (const f of fs) {
      const loc = location(ctx, f);
      doc.append(
        h(
          "section",
          { class: "report-item" },
          h("h3", null, h("span", { class: `badge ${f.severity}` }, SEVERITY_LABEL[f.severity]), h("span", { html: inline(f.title) })),
          loc ? h("p", { class: "meta" }, loc) : null,
          f.anchors.filter((a) => a.quote).map((a) => h("blockquote", null, a.quote)),
          h("div", { class: "md", html: markdown(f.body) }),
          f.suggestion ? h("p", { class: "suggest", html: suggestionHtml(suggestionOriginal(f), f.suggestion.replacement) }) : null,
        ),
      );
    }
  }
  const changes = review.changes.filter((c) => !ctx.dismissed.has(c.id));
  if (changes.length) {
    doc.append(h("h2", null, `Changes (${changes.length})`));
    for (const c of changes) {
      const loc = [location(ctx, c), c.file].filter(Boolean).join(", ");
      doc.append(
        h(
          "section",
          { class: "report-item" },
          h("h3", null, h("span", { class: "badge change" }, "Change"), h("span", { html: inline(c.title) })),
          loc ? h("p", { class: "meta" }, loc) : null,
          h("p", { class: "suggest", html: suggestionHtml(c.original, c.replacement) }),
          c.reason ? h("div", { class: "md", html: markdown(c.reason) }) : null,
        ),
      );
    }
  }

  const dialog = h("dialog", { class: "report" });
  const close = () => dialog.close();
  dialog.append(
    h(
      "div",
      { class: "report-bar" },
      h("span", { class: "report-title" }, "Report"),
      h("button", { class: "btn", onclick: () => copyReport(ctx) }, icon("copy"), h("span", null, "Copy as Markdown")),
      h("button", { class: "btn", onclick: () => window.print() }, icon("print"), h("span", null, "Print")),
      h("button", { class: "icon-btn", title: "Close (Esc)", "aria-label": "Close", onclick: close }, icon("close", 22)),
    ),
    h("div", { class: "report-scroll" }, doc),
  );
  dialog.addEventListener("close", () => dialog.remove());
  dialog.addEventListener("click", (ev) => ev.target === dialog && close());
  document.body.append(dialog);
  dialog.showModal();
}
