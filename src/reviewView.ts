// The review screen: the PDF on the left with highlighted quotes, the review on the right.

import { h, icon } from "./dom.ts";
import { header, zoomControl, button, split } from "./chrome.ts";
import { PdfViewer, type Highlight } from "./viewer.ts";
import { findQuote, type AnchorMatch } from "./anchor.ts";
import { rangeRects, onFontsChanged } from "./geometry.ts";
import { SEVERITIES, SEVERITY_LABEL, suggestionOriginal, type Change, type Finding, type Review } from "./format.ts";
import { markdown, inline } from "./markdown.ts";
import { copyReport, showReport, suggestionHtml, type ReportContext } from "./report.ts";
import { getPref, loadDismissed, saveDismissed, setPref } from "./store.ts";
import type { LoadedPdf } from "./pdf.ts";

export interface ReviewInput {
  pdf: LoadedPdf;
  review: Review | null;
  reviewName?: string;
  warnings: string[];
}

type Item = { kind: "finding"; f: Finding } | { kind: "change"; c: Change };
type Filter = "all" | "major" | "minor" | "suggestion" | "change";

interface Resolved {
  item: Item;
  id: string;
  matches: AnchorMatch[];
  /** 1-based page shown on the card. */
  page?: number;
  status: "exact" | "fuzzy" | "missing" | "none";
  order: number;
}

const SUMMARY_ID = "__summary";

export class ReviewView {
  readonly root: HTMLElement;
  private viewer: PdfViewer;
  private panel: HTMLElement;
  private input: ReviewInput;
  private resolved: Resolved[] = [];
  private dismissed: Set<string>;
  private filter: Filter = getPref<Filter>("filter:review", "all");
  private showDismissed = false;
  private summaryOpen = getPref("review:summaryOpen", false);
  private selected: string | null = null;
  private unsubscribeFonts: () => void;

  constructor(host: HTMLElement, input: ReviewInput, opts: { onBack: () => void }) {
    this.input = input;
    this.dismissed = loadDismissed(this.scope());
    const pdfPane = h("section", { class: "pdf-pane", "aria-label": "Paper" });
    this.panel = h("aside", { class: "panel", "aria-label": "Review" });
    this.viewer = new PdfViewer(pdfPane);
    this.root = h("div", { class: "screen" });
    this.root.append(
      header({
        title: input.pdf.name,
        subtitle: input.reviewName,
        onBack: opts.onBack,
        right: [
          zoomControl(this.viewer),
          button("View as Report", "report", () => this.input.review && showReport(this.reportContext()), "Show the whole review as one document"),
          button("Copy Report", "copy", () => this.input.review && copyReport(this.reportContext()), "Copy the review as Markdown, without dismissed findings"),
        ],
      }),
      split(pdfPane, this.panel),
    );
    host.replaceChildren(this.root);

    this.viewer.onHighlightClick = (id) => this.select(id, "pdf");
    this.viewer.onHighlightHover = (id) => {
      for (const el of this.panel.querySelectorAll<HTMLElement>(".card.hover")) el.classList.remove("hover");
      if (id) this.card(id)?.classList.add("hover");
      this.viewer.setActive(id ?? this.selected);
    };
    this.viewer.setPdf(input.pdf, false, `review:${input.pdf.name}`);
    this.resolve();
    this.render();
    this.unsubscribeFonts = onFontsChanged(() => this.updateHighlights());
  }

  /** Replaces the PDF and/or review, e.g. when a watched file changed on disk. */
  update(input: Partial<ReviewInput>) {
    const pdfChanged = input.pdf && input.pdf !== this.input.pdf;
    this.input = { ...this.input, ...input };
    if (pdfChanged) this.viewer.setPdf(this.input.pdf, true, `review:${this.input.pdf.name}`);
    this.dismissed = loadDismissed(this.scope());
    this.resolve();
    this.render();
  }

  destroy() {
    this.unsubscribeFonts();
    this.viewer.destroy();
    this.root.remove();
  }

  /** Dismissals belong to a review, so they survive opening it on another PDF version. */
  private scope() {
    return this.input.reviewName ?? this.input.pdf.name;
  }

  private reportContext(): ReportContext {
    const pages = new Map<string, number>();
    for (const r of this.resolved) if (r.page) pages.set(r.id, r.page);
    return { review: this.input.review!, paperName: this.input.pdf.name, dismissed: this.dismissed, pages };
  }

  private dismissKey(id: string) {
    const r = this.resolved.find((x) => x.id === id);
    const title = r ? (r.item.kind === "finding" ? r.item.f.title : r.item.c.title) : "";
    return `${id}|${title}`;
  }

  private isDismissed(id: string) {
    return this.dismissed.has(this.dismissKey(id));
  }

  private setDismissed(id: string, on: boolean) {
    const key = this.dismissKey(id);
    if (on) this.dismissed.add(key);
    else this.dismissed.delete(key);
    saveDismissed(this.scope(), this.dismissed);
    if (on && this.selected === id) this.selected = null;
    this.render();
  }

  private resolve() {
    const { pdf, review } = this.input;
    const text = pdf.text;
    const items: Item[] = [
      ...(review?.findings ?? []).map((f) => ({ kind: "finding" as const, f })),
      ...(review?.changes ?? []).map((c) => ({ kind: "change" as const, c })),
    ];
    this.resolved = items.map((item, i) => {
      let matches: AnchorMatch[] = [];
      let hint: number | undefined;
      if (item.kind === "finding") {
        hint = item.f.anchors.find((a) => a.page)?.page;
        matches = item.f.anchors.filter((a) => a.quote.trim()).map((a) => findQuote(text, a.quote, a.page));
      } else {
        hint = item.c.page;
        // A deletion has nothing to point at in the new text; it keeps its page hint.
        const q = item.c.replacement.trim();
        matches = q ? [findQuote(text, q, item.c.page)] : [];
      }
      const found = matches.filter((m) => m.status !== "missing");
      const status: Resolved["status"] = !matches.length
        ? "none"
        : !found.length
          ? "missing"
          : found.length === matches.length && found.every((m) => m.status === "exact")
            ? "exact"
            : "fuzzy";
      const page = found.length ? found[0].page + 1 : hint;
      const order = found.length
        ? Math.min(...found.map((m) => m.start))
        : hint
          ? (text.pageStart[hint - 1] ?? text.raw.length) + 0.5
          : text.raw.length + i;
      const id = item.kind === "finding" ? item.f.id : item.c.id;
      return { item, id, matches, page, status, order };
    });
    this.resolved.sort((a, b) => a.order - b.order);
  }

  private visible(r: Resolved): boolean {
    if (this.filter === "all") return true;
    if (this.filter === "change") return r.item.kind === "change";
    return r.item.kind === "finding" && r.item.f.severity === this.filter;
  }

  private highlightClass(r: Resolved) {
    return r.item.kind === "finding" ? `hl-${r.item.f.severity}` : "hl-change";
  }

  private updateHighlights() {
    const { pdf } = this.input;
    const hls: Highlight[] = [];
    for (const r of this.resolved) {
      if (!this.visible(r) || this.isDismissed(r.id)) continue;
      for (const m of r.matches) {
        if (m.status === "missing") continue;
        for (const pr of rangeRects(pdf.text, pdf.viewports, m.start, m.end)) {
          hls.push({ target: r.id, page: pr.page, rects: pr.rects, cls: this.highlightClass(r) });
        }
      }
    }
    this.viewer.setHighlights(hls);
    this.viewer.setActive(this.selected);
  }

  private card(id: string): HTMLElement | null {
    return this.panel.querySelector<HTMLElement>(`.card[data-id="${CSS.escape(id)}"]`);
  }

  private select(id: string, from: "pdf" | "card") {
    this.selected = id;
    for (const el of this.panel.querySelectorAll(".card.selected")) el.classList.remove("selected");
    const card = this.card(id);
    card?.classList.add("selected");
    this.viewer.setActive(id);
    if (from === "pdf") {
      card?.scrollIntoView({ behavior: "smooth", block: "center" });
      card?.classList.remove("flash");
      void card?.offsetWidth;
      card?.classList.add("flash");
    } else {
      const r = this.resolved.find((x) => x.id === id);
      if (!this.viewer.scrollToTarget(id) && r?.page) this.viewer.scrollToPage(r.page - 1);
      this.viewer.flash(id);
    }
  }

  private render() {
    const { review, warnings } = this.input;
    const scroll = this.panel.scrollTop;
    this.panel.replaceChildren();

    if (warnings.length) {
      this.panel.append(
        h("details", { class: "notice" }, h("summary", null, icon("warn", 18), ` ${warnings.length} problem${warnings.length === 1 ? "" : "s"} reading the review`),
          h("ul", null, warnings.map((w) => h("li", null, w)))),
      );
    }

    if (!review) {
      this.panel.append(
        h("div", { class: "card empty" }, h("h3", null, "No review loaded"),
          h("p", null, "Go back and add a review file (.json) to see feedback next to the paper. The format is described in REVIEW_FORMAT.md.")),
      );
      this.updateHighlights();
      return;
    }

    if (review.summary || review.strengths.length || review.weaknesses.length) {
      if (!this.dismissed.has(SUMMARY_ID)) this.panel.append(this.summaryCard(review));
    }

    // A remembered filter may not apply to this review (e.g. "Changes" without changes).
    if (this.filter === "change" && !review.changes.length) this.filter = "all";
    const counts: Record<Filter, number> = { all: 0, major: 0, minor: 0, suggestion: 0, change: 0 };
    for (const r of this.resolved) {
      if (this.isDismissed(r.id)) continue;
      counts.all++;
      counts[r.item.kind === "finding" ? r.item.f.severity : "change"]++;
    }
    const select = h("select", {
      class: "filter",
      "aria-label": "Show feedback of type",
      onchange: (ev: Event) => {
        this.filter = (ev.target as HTMLSelectElement).value as Filter;
        setPref("filter:review", this.filter);
        this.render();
      },
    });
    const opts: Array<[Filter, string]> = [["all", "All Types"], ...SEVERITIES.map((s) => [s, SEVERITY_LABEL[s]] as [Filter, string])];
    if (review.changes.length) opts.push(["change", "Changes"]);
    for (const [v, label] of opts) {
      select.append(h("option", { value: v, selected: v === this.filter }, `${label} (${counts[v]})`));
    }
    const heading = review.findings.length ? "Detailed Feedback" : "Changes";
    this.panel.append(h("div", { class: "section-head" }, icon("feedback", 26), h("h2", null, heading), select));

    const list = h("div", { class: "cards" });
    let shown = 0;
    let hiddenDismissed = 0;
    for (const r of this.resolved) {
      if (!this.visible(r)) continue;
      const dismissed = this.isDismissed(r.id);
      if (dismissed && !this.showDismissed) {
        hiddenDismissed++;
        continue;
      }
      list.append(this.itemCard(r, dismissed));
      shown++;
    }
    if (!shown) list.append(h("p", { class: "muted pad" }, hiddenDismissed ? "Everything here is dismissed." : "Nothing of this type."));
    this.panel.append(list);

    const totalDismissed = this.resolved.filter((r) => this.isDismissed(r.id)).length + (this.dismissed.has(SUMMARY_ID) ? 1 : 0);
    if (totalDismissed) {
      this.panel.append(
        h("div", { class: "dismissed-bar" },
          h("span", null, `${totalDismissed} dismissed`),
          h("button", { class: "link", onclick: () => ((this.showDismissed = !this.showDismissed), this.render()) }, this.showDismissed ? "Hide" : "Show"),
          h("button", {
            class: "link",
            onclick: () => {
              this.dismissed.clear();
              saveDismissed(this.scope(), this.dismissed);
              this.render();
            },
          }, "Restore all")),
      );
    }

    this.panel.scrollTop = scroll;
    this.updateHighlights();
  }

  private summaryCard(review: Review): HTMLElement {
    const meta = [review.reviewer?.name, review.reviewer?.model, review.created].filter(Boolean).join(" · ");
    const body = h("div", { class: "summary-body" + (this.summaryOpen ? " open" : "") });
    if (review.summary) body.append(h("div", { class: "md", html: markdown(review.summary) }));
    if (this.summaryOpen) {
      for (const [title, items] of [["Strengths", review.strengths], ["Weaknesses", review.weaknesses]] as const) {
        if (!items.length) continue;
        body.append(h("h4", null, title), h("ul", null, items.map((s) => h("li", { html: inline(s) }))));
      }
    }
    const hasMore = review.strengths.length + review.weaknesses.length > 0 || (review.summary?.length ?? 0) > 320;
    return h(
      "article",
      { class: "card summary" },
      h("h3", null, review.title && review.findings.length === 0 ? review.title : "Summary"),
      meta ? h("p", { class: "meta" }, meta) : null,
      body,
      h(
        "div",
        { class: "card-foot" },
        hasMore
          ? h("button", { class: "pill", onclick: () => ((this.summaryOpen = !this.summaryOpen), setPref("review:summaryOpen", this.summaryOpen), this.render()) },
              this.summaryOpen ? "Show less" : "Read more")
          : h("span"),
        h("button", { class: "pill", onclick: () => ((this.dismissed.add(SUMMARY_ID), saveDismissed(this.scope(), this.dismissed)), this.render()) },
          icon("dismiss"), "Dismiss"),
      ),
    );
  }

  private itemCard(r: Resolved, dismissed: boolean): HTMLElement {
    const sev = r.item.kind === "finding" ? r.item.f.severity : "change";
    const label = r.item.kind === "finding" ? SEVERITY_LABEL[r.item.f.severity] : "Change";
    const title = r.item.kind === "finding" ? r.item.f.title : r.item.c.title;
    const section = r.item.kind === "finding" ? r.item.f.section : r.item.c.section ?? r.item.c.file;

    const content: Node[] = [];
    if (r.item.kind === "finding") {
      const f = r.item.f;
      if (f.body.trim()) content.push(h("div", { class: "md", html: markdown(f.body) }));
      if (f.suggestion) {
        content.push(h("p", { class: "suggest", title: "Suggested text", html: suggestionHtml(suggestionOriginal(f), f.suggestion.replacement) }));
      }
      if (r.status === "missing") {
        for (const a of f.anchors.filter((a) => a.quote)) content.push(h("blockquote", { class: "missing-quote" }, a.quote));
      }
    } else {
      const c = r.item.c;
      content.push(h("p", { class: "suggest", html: suggestionHtml(c.original, c.replacement) }));
      if (c.reason) content.push(h("div", { class: "md", html: markdown(c.reason) }));
      if (c.addresses?.length) content.push(h("p", { class: "meta" }, `Addresses ${c.addresses.join(", ")}`));
    }

    const status =
      r.status === "missing"
        ? h("span", { class: "status warn", title: "The quote was not found in this PDF. The review may be for another version." }, icon("warn", 16), "Quote not found")
        : r.status === "fuzzy"
          ? h("span", { class: "status", title: "The quote was found approximately; the highlight may be off by a few words." }, "≈ approximate")
          : null;

    const card = h(
      "article",
      {
        class: `card item ${sev}${dismissed ? " dismissed" : ""}${this.selected === r.id ? " selected" : ""}`,
        "data-id": r.id,
        tabindex: 0,
        onclick: (ev: MouseEvent) => {
          if ((ev.target as HTMLElement).closest("button, a")) return;
          this.select(r.id, "card");
        },
        onkeydown: (ev: KeyboardEvent) => ev.key === "Enter" && this.select(r.id, "card"),
        onmouseenter: () => this.viewer.setActive(r.id),
        onmouseleave: () => this.viewer.setActive(this.selected),
      },
      h("div", { class: "card-head" }, h("span", { class: `badge ${sev}` }, label), h("h3", { html: inline(title) })),
      ...content,
      h(
        "div",
        { class: "card-foot" },
        h("span", { class: "loc" }, [r.page ? `Page ${r.page}` : "", section ?? ""].filter(Boolean).join(" · "), status),
        h("span", { class: "id muted", title: "Id in the review file" }, r.id),
        dismissed
          ? h("button", { class: "pill", onclick: () => this.setDismissed(r.id, false) }, icon("restore"), "Restore")
          : h("button", { class: "pill", onclick: () => this.setDismissed(r.id, true) }, icon("dismiss"), "Dismiss"),
      ),
    );
    return card;
  }
}
