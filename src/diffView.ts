// The compare screen: two versions of a PDF, the word diff between them marked on the
// pages, and (optionally) an agent's rewrite log checked against what actually changed.

import { h, icon, copyText, toast } from "./dom.ts";
import { header, zoomControl, button, split } from "./chrome.ts";
import { PdfViewer, type Highlight } from "./viewer.ts";
import { diffDocs, hunkKind, hunkPieces, tokenRawRange, type Hunk } from "./diff.ts";
import { findQuote } from "./anchor.ts";
import { rangeRects, onFontsChanged, type PageRects } from "./geometry.ts";
import { pageOfRaw } from "./textmodel.ts";
import { markdown, piecesHtml, inline } from "./markdown.ts";
import { suggestionHtml } from "./report.ts";
import type { Change, Review } from "./format.ts";
import type { LoadedPdf } from "./pdf.ts";
import { getPref, setPref } from "./store.ts";

export interface DiffInput {
  oldPdf: LoadedPdf;
  newPdf: LoadedPdf;
  oldName: string;
  newName: string;
  log: Review | null;
  logName?: string;
  warnings: string[];
}

type Side = "old" | "new";
type Filter = "all" | "explained" | "unexplained";

interface HunkInfo {
  hunk: Hunk;
  kind: "added" | "removed" | "changed";
  oldRects: PageRects[];
  newRects: PageRects[];
  oldCaret: boolean;
  newCaret: boolean;
  /** 1-based pages. */
  oldPage: number;
  newPage: number;
  words: { added: number; removed: number };
  changes: Change[];
}

interface LogStatus {
  change: Change;
  hunks: string[];
  found: boolean;
}

export class DiffView {
  readonly root: HTMLElement;
  private viewer: PdfViewer;
  private panel: HTMLElement;
  private input: DiffInput;
  private side: Side = getPref<Side>("diff:side", "new");
  private hunks: HunkInfo[] = [];
  private logStatus: LogStatus[] = [];
  private filter: Filter = getPref<Filter>("filter:diff", "all");
  private selected: string | null = null;
  private sideButtons: Record<Side, HTMLButtonElement>;
  private unsubscribeFonts: () => void;

  constructor(host: HTMLElement, input: DiffInput, opts: { onBack: () => void }) {
    this.input = input;
    const pdfPane = h("section", { class: "pdf-pane", "aria-label": "Paper" });
    this.panel = h("aside", { class: "panel", "aria-label": "Changes" });
    this.viewer = new PdfViewer(pdfPane);
    this.sideButtons = {
      old: h("button", { onclick: () => this.setSide("old"), title: "Show the old version; removed text is marked red" }, "Before"),
      new: h("button", { onclick: () => this.setSide("new"), title: "Show the new version; added text is marked green" }, "After"),
    };
    this.root = h("div", { class: "screen" });
    this.root.append(
      header({
        title: `${input.oldName}  →  ${input.newName}`,
        subtitle: input.logName,
        onBack: opts.onBack,
        right: [
          h("div", { class: "segmented", role: "group", "aria-label": "Version" }, this.sideButtons.old, this.sideButtons.new),
          zoomControl(this.viewer),
          button("Copy Changes", "copy", () => this.copy(), "Copy the list of changes as Markdown"),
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
    this.compute();
    this.setSide(this.side, true);
    this.unsubscribeFonts = onFontsChanged(() => {
      this.computeRects();
      this.updateHighlights();
    });
  }

  update(input: Partial<DiffInput>) {
    const pdfChanged = (input.oldPdf && input.oldPdf !== this.input.oldPdf) || (input.newPdf && input.newPdf !== this.input.newPdf);
    this.input = { ...this.input, ...input };
    this.compute();
    if (pdfChanged) this.viewer.setPdf(this.side === "old" ? this.input.oldPdf : this.input.newPdf, true);
    this.render();
  }

  destroy() {
    this.unsubscribeFonts();
    this.viewer.destroy();
    this.root.remove();
  }

  private setSide(side: Side, first = false) {
    if (side === this.side && !first) return;
    // Keep the selected change, or else the current page, in view across versions.
    const pos = first ? null : this.viewer.getPosition();
    this.side = side;
    setPref("diff:side", side);
    this.sideButtons.old.classList.toggle("on", side === "old");
    this.sideButtons.new.classList.toggle("on", side === "new");
    this.viewer.setPdf(side === "old" ? this.input.oldPdf : this.input.newPdf, false, this.positionKey());
    if (pos) this.viewer.setPosition(pos);
    this.render();
    if (this.selected) this.viewer.scrollToTarget(this.selected, false);
  }

  private compute() {
    const { oldPdf, newPdf } = this.input;
    const a = oldPdf.text;
    const b = newPdf.text;
    const hunks = diffDocs(a, b);
    this.hunks = hunks.map((hunk) => {
      const o = tokenRawRange(a, hunk.oldStart, hunk.oldEnd);
      const n = tokenRawRange(b, hunk.newStart, hunk.newEnd);
      return {
        hunk,
        kind: hunkKind(hunk),
        oldRects: [],
        newRects: [],
        oldCaret: o.caret,
        newCaret: n.caret,
        oldPage: pageOfRaw(a, o.start) + 1,
        newPage: pageOfRaw(b, n.start) + 1,
        words: { added: hunk.newEnd - hunk.newStart, removed: hunk.oldEnd - hunk.oldStart },
        changes: [],
      };
    });

    this.computeRects();

    // Match the rewrite log against the diff: a logged change explains every hunk that
    // overlaps the place where its new (or, for deletions, old) text is.
    this.logStatus = [];
    for (const change of this.input.log?.changes ?? []) {
      const useNew = change.replacement.trim() !== "";
      const doc = useNew ? b : a;
      const m = findQuote(doc, useNew ? change.replacement : change.original, change.page);
      const st: LogStatus = { change, hunks: [], found: m.status !== "missing" };
      if (st.found) {
        for (const info of this.hunks) {
          const r = useNew ? tokenRawRange(b, info.hunk.newStart, info.hunk.newEnd) : tokenRawRange(a, info.hunk.oldStart, info.hunk.oldEnd);
          if (r.start < m.end && r.end > m.start) {
            st.hunks.push(info.hunk.id);
            info.changes.push(change);
          }
        }
      }
      this.logStatus.push(st);
    }
  }

  private computeRects() {
    const { oldPdf, newPdf } = this.input;
    for (const info of this.hunks) {
      const o = tokenRawRange(oldPdf.text, info.hunk.oldStart, info.hunk.oldEnd);
      const n = tokenRawRange(newPdf.text, info.hunk.newStart, info.hunk.newEnd);
      info.oldRects = rangeRects(oldPdf.text, oldPdf.viewports, o.start, o.end);
      info.newRects = rangeRects(newPdf.text, newPdf.viewports, n.start, n.end);
    }
  }

  /** Scroll position is remembered per pair of documents. */
  private positionKey() {
    return `diff:${this.input.oldName}|${this.input.newName}`;
  }

  private visible(info: HunkInfo) {
    const filter = this.input.log ? this.filter : "all";
    if (filter === "explained") return info.changes.length > 0;
    if (filter === "unexplained") return info.changes.length === 0;
    return true;
  }

  private updateHighlights() {
    const hls: Highlight[] = [];
    for (const info of this.hunks) {
      if (!this.visible(info)) continue;
      const onOld = this.side === "old";
      const rects = onOld ? info.oldRects : info.newRects;
      const caret = onOld ? info.oldCaret : info.newCaret;
      // On the old page, removed text is red and a green marker shows where text was added;
      // on the new page, added text is green and a red marker shows where text was removed.
      const cls = caret ? (onOld ? "hl-ins" : "hl-del") : onOld ? "hl-del" : info.kind === "changed" ? "hl-chg" : "hl-ins";
      for (const pr of rects) {
        hls.push({ target: info.hunk.id, page: pr.page, rects: caret ? pr.rects.slice(0, 1) : pr.rects, cls, caret });
      }
    }
    this.viewer.setHighlights(hls);
    this.viewer.setActive(this.selected);
  }

  private card(id: string) {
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
      this.viewer.scrollToTarget(id);
      this.viewer.flash(id);
    }
  }

  private render() {
    const { log, warnings } = this.input;
    const scroll = this.panel.scrollTop;
    this.panel.replaceChildren();
    const a = this.input.oldPdf.text;
    const b = this.input.newPdf.text;

    if (warnings.length) {
      this.panel.append(
        h("details", { class: "notice" }, h("summary", null, icon("warn", 18), ` ${warnings.length} problem${warnings.length === 1 ? "" : "s"} reading the rewrite log`),
          h("ul", null, warnings.map((w) => h("li", null, w)))),
      );
    }

    const added = this.hunks.reduce((s, x) => s + x.words.added, 0);
    const removed = this.hunks.reduce((s, x) => s + x.words.removed, 0);
    const explained = this.hunks.filter((x) => x.changes.length).length;
    const notFound = this.logStatus.filter((s) => !s.hunks.length);
    const summary = h(
      "article",
      { class: "card summary" },
      h("h3", null, log?.title ?? "Changes"),
      h("p", { class: "stats" },
        h("strong", null, String(this.hunks.length)), ` change${this.hunks.length === 1 ? "" : "s"} · `,
        h("span", { class: "plus" }, `+${added}`), " / ", h("span", { class: "minus" }, `−${removed}`), " words"),
      log?.summary ? h("div", { class: "md", html: markdown(log.summary) }) : null,
      log
        ? h("p", { class: "coverage" },
            `${explained} of ${this.hunks.length} changes are explained by the rewrite log.`,
            this.hunks.length - explained ? h("strong", null, ` ${this.hunks.length - explained} are not in the log.`) : null,
            notFound.length ? h("strong", null, ` ${notFound.length} logged change${notFound.length === 1 ? " was" : "s were"} not found in the diff.`) : null)
        : h("p", { class: "muted" }, "Add the agent's rewrite log (.json with \"changes\") to see why each change was made and to catch changes it did not report."),
    );
    this.panel.append(summary);

    const select = h("select", {
      class: "filter",
      "aria-label": "Show changes",
      onchange: (ev: Event) => {
        this.filter = (ev.target as HTMLSelectElement).value as Filter;
        setPref("filter:diff", this.filter);
        this.render();
      },
    });
    const opts: Array<[Filter, string, number]> = [["all", "All changes", this.hunks.length]];
    if (log) opts.push(["explained", "In the log", explained], ["unexplained", "Not in the log", this.hunks.length - explained]);
    for (const [v, label, n] of opts) select.append(h("option", { value: v, selected: v === this.filter }, `${label} (${n})`));
    this.panel.append(h("div", { class: "section-head" }, icon("compare", 26), h("h2", null, "Changes"), select));

    const list = h("div", { class: "cards" });
    // Logged changes that match no difference come first: they need attention.
    for (const st of notFound) {
      if (this.input.log && this.filter === "explained") break;
      list.append(
        h("article", { class: "card item notfound" },
          h("div", { class: "card-head" }, h("span", { class: "badge warn" }, "Not found"), h("h3", { html: inline(st.change.title) })),
          h("p", { class: "muted" }, st.found
            ? "The log reports this change, but the text there is the same in both versions."
            : "The log reports this change, but its text is not in the new version."),
          h("p", { class: "suggest", html: suggestionHtml(st.change.original, st.change.replacement) }),
          st.change.reason ? h("div", { class: "md", html: markdown(st.change.reason) }) : null,
          h("div", { class: "card-foot" }, h("span", { class: "loc" }, [st.change.file, st.change.section].filter(Boolean).join(" · ")), h("span", { class: "id muted" }, st.change.id))),
      );
    }
    for (const info of this.hunks) {
      if (!this.visible(info)) continue;
      const label = info.kind === "added" ? "Added" : info.kind === "removed" ? "Removed" : "Changed";
      const page = this.side === "old" ? info.oldPage : info.newPage;
      const logged = info.changes[0];
      list.append(
        h(
          "article",
          {
            class: `card item hunk ${info.kind}${log && !info.changes.length ? " unlogged" : ""}${this.selected === info.hunk.id ? " selected" : ""}`,
            "data-id": info.hunk.id,
            tabindex: 0,
            onclick: (ev: MouseEvent) => !(ev.target as HTMLElement).closest("button, a") && this.select(info.hunk.id, "card"),
            onkeydown: (ev: KeyboardEvent) => ev.key === "Enter" && this.select(info.hunk.id, "card"),
            onmouseenter: () => this.viewer.setActive(info.hunk.id),
            onmouseleave: () => this.viewer.setActive(this.selected),
          },
          h("div", { class: "card-head" },
            h("span", { class: `badge ${info.kind}` }, label),
            logged ? h("h3", { html: info.changes.map((c) => inline(c.title)).join(" · ") }) : log ? h("h3", { class: "muted" }, "Not in the rewrite log") : null),
          h("p", { class: "diff-text", html: piecesHtml(hunkPieces(a, b, info.hunk)) }),
          ...info.changes.filter((c) => c.reason).map((c) => h("div", { class: "md reason", html: markdown(c.reason!) })),
          h("div", { class: "card-foot" },
            h("span", { class: "loc" }, `Page ${page}`, info.words.added ? h("span", { class: "plus" }, ` +${info.words.added}`) : null, info.words.removed ? h("span", { class: "minus" }, ` −${info.words.removed}`) : null),
            h("span", { class: "id muted" }, [...info.changes.map((c) => c.id), ...info.changes.flatMap((c) => c.addresses ?? [])].filter((v, i, arr) => arr.indexOf(v) === i).join(", "))),
        ),
      );
    }
    if (!list.childElementCount) list.append(h("p", { class: "muted pad" }, this.hunks.length ? "No changes of this kind." : "The two versions have the same text."));
    this.panel.append(list);
    this.panel.scrollTop = scroll;
    this.updateHighlights();
  }

  private async copy() {
    const a = this.input.oldPdf.text;
    const b = this.input.newPdf.text;
    const lines = [`# Changes: ${this.input.oldName} → ${this.input.newName}`, ""];
    for (const info of this.hunks) {
      if (!this.visible(info)) continue;
      const old = a.tokens.slice(info.hunk.oldStart, info.hunk.oldEnd).map((t) => t.text).join(" ");
      const neu = b.tokens.slice(info.hunk.newStart, info.hunk.newEnd).map((t) => t.text).join(" ");
      lines.push(`- p. ${info.newPage}${info.changes.length ? ` (${info.changes.map((c) => c.id).join(", ")})` : ""}: ${old ? `"${old}"` : "(nothing)"} → ${neu ? `"${neu}"` : "(removed)"}`);
    }
    const ok = await copyText(lines.join("\n") + "\n");
    toast(ok ? "Copied the changes as Markdown." : "Copying failed.");
  }
}
