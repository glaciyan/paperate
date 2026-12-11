// A scrolling PDF view: lazily rendered pages, a selectable text layer and highlights.

import { pdfjs, type LoadedPdf } from "./pdf.ts";
import { fontsMayHaveChanged, type NRect } from "./geometry.ts";
import { getPref, recallPosition, rememberPosition, setPref } from "./store.ts";

export interface Highlight {
  /** Id of the card this highlight belongs to. */
  target: string;
  page: number;
  rects: NRect[];
  /** CSS class for the colour, e.g. "hl-major". */
  cls: string;
  /** Draw a thin marker at the left edge instead of a box (for deleted or inserted text). */
  caret?: boolean;
}

interface Slot {
  div: HTMLDivElement;
  canvas: HTMLCanvasElement | null;
  hlLayer: HTMLDivElement;
  textLayer: HTMLDivElement;
  renderedScale: number;
  task: { cancel(): void } | null;
  visible: boolean;
}

const PAD = 24;

export class PdfViewer {
  readonly el: HTMLDivElement;
  onHighlightClick?: (target: string) => void;
  onHighlightHover?: (target: string | null) => void;

  private pdf: LoadedPdf | null = null;
  private slots: Slot[] = [];
  private zoom = getPref("zoom", 1);
  private positionKey = "";
  private scrollTimer = 0;
  private baseScale = 1;
  private highlights: Highlight[] = [];
  private active: string | null = null;
  private hover: string | null = null;
  private observer: IntersectionObserver;
  private resizeObserver: ResizeObserver;
  private lastWidth = 0;
  private resizeTimer = 0;

  constructor(host: HTMLElement) {
    this.el = document.createElement("div");
    this.el.className = "pdf-scroll";
    host.append(this.el);
    this.observer = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          const slot = this.slots.find((s) => s.div === e.target);
          if (!slot) continue;
          slot.visible = e.isIntersecting;
          if (slot.visible) this.renderSlot(slot);
        }
      },
      { root: this.el, rootMargin: "800px 0px" },
    );
    this.resizeObserver = new ResizeObserver(() => {
      if (!this.pdf || Math.abs(this.el.clientWidth - this.lastWidth) < 2) return;
      clearTimeout(this.resizeTimer);
      this.resizeTimer = window.setTimeout(() => this.layout(true), 120);
    });
    this.resizeObserver.observe(this.el);
    this.el.addEventListener("scroll", () => {
      if (!this.positionKey) return;
      clearTimeout(this.scrollTimer);
      const key = this.positionKey;
      this.scrollTimer = window.setTimeout(() => rememberPosition(key, this.getPosition()), 300);
    }, { passive: true });
  }

  /** Shows `pdf`. With `positionKey`, returns to where that document was last scrolled to. */
  setPdf(pdf: LoadedPdf, keepPosition = false, positionKey = "") {
    const pos = keepPosition ? this.getPosition() : positionKey ? recallPosition(positionKey) : null;
    this.positionKey = positionKey;
    for (const s of this.slots) {
      s.task?.cancel();
      this.observer.unobserve(s.div);
    }
    this.el.replaceChildren();
    this.pdf = pdf;
    this.slots = pdf.viewports.map((_, i) => this.createSlot(i));
    this.layout(false);
    this.drawHighlights();
    if (pos) this.setPosition(pos);
    else this.el.scrollTop = 0;
  }

  getZoom() {
    return this.zoom;
  }

  setZoom(z: number) {
    const clamped = Math.min(4, Math.max(0.25, Math.round(z * 100) / 100));
    if (clamped === this.zoom) return;
    this.zoom = clamped;
    setPref("zoom", clamped);
    this.layout(true);
  }

  setHighlights(list: Highlight[]) {
    this.highlights = list;
    this.drawHighlights();
  }

  setActive(target: string | null) {
    this.active = target;
    for (const el of this.el.querySelectorAll<HTMLElement>(".hl")) {
      el.classList.toggle("active", target !== null && el.dataset.target === target);
    }
  }

  flash(target: string) {
    const els = [...this.el.querySelectorAll<HTMLElement>(".hl")].filter((e) => e.dataset.target === target);
    for (const el of els) {
      el.classList.remove("flash");
      void el.offsetWidth;
      el.classList.add("flash");
    }
  }

  hasTarget(target: string) {
    return this.highlights.some((h) => h.target === target);
  }

  /** Scrolls to the first highlight of `target`. Returns false when it has none. */
  scrollToTarget(target: string, smooth = true): boolean {
    const hs = this.highlights.filter((h) => h.target === target && h.rects.length);
    if (!hs.length) return false;
    const first = hs.reduce((a, b) => (b.page < a.page || (b.page === a.page && b.rects[0].y < a.rects[0].y) ? b : a));
    this.scrollToPage(first.page, first.rects[0].y, smooth);
    return true;
  }

  /** Scrolls so that `frac` (0..1 down the page) of page `page` sits a third down the view. */
  scrollToPage(page: number, frac = 0, smooth = true) {
    const slot = this.slots[page];
    if (!slot) return;
    const top = slot.div.offsetTop + frac * slot.div.offsetHeight - (frac > 0 ? this.el.clientHeight / 3 : PAD);
    this.el.scrollTo({ top: Math.max(0, top), behavior: smooth ? "smooth" : "auto" });
  }

  getPosition(): { page: number; frac: number } {
    const y = this.el.scrollTop + this.el.clientHeight / 3;
    for (let i = 0; i < this.slots.length; i++) {
      const d = this.slots[i].div;
      if (y < d.offsetTop + d.offsetHeight + PAD || i === this.slots.length - 1) {
        return { page: i, frac: Math.max(0, (y - d.offsetTop) / d.offsetHeight) };
      }
    }
    return { page: 0, frac: 0 };
  }

  setPosition(pos: { page: number; frac: number }) {
    const slot = this.slots[Math.min(pos.page, this.slots.length - 1)];
    if (!slot) return;
    this.el.scrollTop = slot.div.offsetTop + pos.frac * slot.div.offsetHeight - this.el.clientHeight / 3;
  }

  destroy() {
    for (const s of this.slots) s.task?.cancel();
    this.observer.disconnect();
    this.resizeObserver.disconnect();
    this.el.remove();
  }

  private createSlot(i: number): Slot {
    const div = document.createElement("div");
    div.className = "pdf-page";
    div.dataset.page = String(i + 1);
    const hlLayer = document.createElement("div");
    hlLayer.className = "hl-layer";
    const textLayer = document.createElement("div");
    textLayer.className = "textLayer";
    div.append(hlLayer, textLayer);
    this.el.append(div);
    const slot: Slot = { div, canvas: null, hlLayer, textLayer, renderedScale: 0, task: null, visible: false };
    this.observer.observe(div);

    // Highlights sit under the text layer so text stays selectable; hit-test them here.
    const hit = (ev: MouseEvent): string | null => {
      const r = div.getBoundingClientRect();
      const x = (ev.clientX - r.left) / r.width;
      const y = (ev.clientY - r.top) / r.height;
      const pad = 0.003;
      for (const h of this.highlights) {
        if (h.page !== i) continue;
        for (const rc of h.rects) {
          const w = h.caret ? 0.008 : rc.w;
          if (x >= rc.x - pad && x <= rc.x + w + pad && y >= rc.y - pad && y <= rc.y + rc.h + pad) return h.target;
        }
      }
      return null;
    };
    div.addEventListener("mousemove", (ev) => {
      const t = hit(ev);
      div.classList.toggle("over-hl", t !== null);
      if (t !== this.hover) {
        this.hover = t;
        this.onHighlightHover?.(t);
      }
    });
    div.addEventListener("mouseleave", () => {
      div.classList.remove("over-hl");
      if (this.hover !== null) {
        this.hover = null;
        this.onHighlightHover?.(null);
      }
    });
    div.addEventListener("click", (ev) => {
      if (String(window.getSelection() ?? "").trim()) return;
      const t = hit(ev);
      if (t) this.onHighlightClick?.(t);
    });
    return slot;
  }

  private scale() {
    return this.baseScale * this.zoom;
  }

  private layout(keepPosition: boolean) {
    if (!this.pdf) return;
    const pos = keepPosition ? this.getPosition() : null;
    this.lastWidth = this.el.clientWidth;
    const maxW = Math.max(...this.pdf.viewports.map((v) => v.width));
    this.baseScale = Math.max(0.2, (this.el.clientWidth - 2 * PAD) / maxW);
    const scale = this.scale();
    this.pdf.viewports.forEach((vp, i) => {
      const s = this.slots[i];
      s.div.style.width = `${Math.floor(vp.width * scale)}px`;
      s.div.style.height = `${Math.floor(vp.height * scale)}px`;
      s.div.style.setProperty("--total-scale-factor", String(scale));
    });
    if (pos) this.setPosition(pos);
    for (const s of this.slots) if (s.visible) this.renderSlot(s);
  }

  private async renderSlot(slot: Slot) {
    const pdf = this.pdf;
    if (!pdf) return;
    const scale = this.scale();
    if (slot.renderedScale === scale) return;
    slot.renderedScale = scale;
    slot.task?.cancel();
    const index = this.slots.indexOf(slot);
    const page = await pdf.doc.getPage(index + 1);
    if (this.pdf !== pdf || slot.renderedScale !== scale) return;
    const viewport = page.getViewport({ scale });
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    const canvas = document.createElement("canvas");
    canvas.width = Math.floor(viewport.width * dpr);
    canvas.height = Math.floor(viewport.height * dpr);
    const task = page.render({
      canvas,
      viewport,
      transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined,
    });
    slot.task = task;
    try {
      await task.promise;
    } catch {
      return; // cancelled
    }
    if (slot.renderedScale !== scale || this.pdf !== pdf) return;
    slot.task = null;
    // Swap only once the new canvas is ready, so zooming does not flash white.
    slot.canvas?.remove();
    slot.canvas = canvas;
    slot.div.prepend(canvas);
    slot.div.classList.add("rendered");
    fontsMayHaveChanged();

    slot.textLayer.replaceChildren();
    const textLayer = new pdfjs.TextLayer({
      textContentSource: pdf.contents[index],
      container: slot.textLayer,
      viewport,
    });
    await textLayer.render().catch(() => {});
  }

  private drawHighlights() {
    for (const s of this.slots) s.hlLayer.replaceChildren();
    for (const h of this.highlights) {
      const slot = this.slots[h.page];
      if (!slot) continue;
      for (const r of h.rects) {
        const el = document.createElement("div");
        el.className = `hl ${h.cls}${h.caret ? " caret" : ""}`;
        el.dataset.target = h.target;
        el.style.left = `${r.x * 100}%`;
        el.style.top = `${r.y * 100}%`;
        el.style.height = `${r.h * 100}%`;
        if (!h.caret) el.style.width = `${r.w * 100}%`;
        if (this.active === h.target) el.classList.add("active");
        slot.hlLayer.append(el);
      }
    }
  }
}
