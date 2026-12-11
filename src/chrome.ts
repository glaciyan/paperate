// Parts shared by the review and compare screens: header, zoom control, split layout.

import { h, icon } from "./dom.ts";
import type { PdfViewer } from "./viewer.ts";
import { themeMenu } from "./theme.ts";

export function header(opts: { title: string; subtitle?: string; onBack: () => void; right: Node[] }): HTMLElement {
  return h(
    "header",
    { class: "topbar" },
    h("button", { class: "icon-btn back", title: "Close and open other files", "aria-label": "Back", onclick: opts.onBack }, icon("back", 24)),
    h("div", { class: "doc-title" }, h("span", { class: "name" }, opts.title), opts.subtitle ? h("span", { class: "sub" }, opts.subtitle) : null),
    h("div", { class: "actions" }, ...opts.right, themeMenu()),
  );
}

export function zoomControl(viewer: PdfViewer): HTMLElement {
  const label = h("span", { class: "zoom-value" }, `${Math.round(viewer.getZoom() * 100)}%`);
  const update = () => (label.textContent = `${Math.round(viewer.getZoom() * 100)}%`);
  const step = (dir: number) => {
    const levels = [0.5, 0.67, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3];
    const z = viewer.getZoom();
    const next = dir > 0 ? levels.find((l) => l > z + 0.001) : [...levels].reverse().find((l) => l < z - 0.001);
    if (next) viewer.setZoom(next);
    update();
  };
  const el = h(
    "div",
    { class: "zoom" },
    h("button", { class: "icon-btn", title: "Zoom out (Ctrl -)", "aria-label": "Zoom out", onclick: () => step(-1) }, icon("minus")),
    h("button", { class: "zoom-reset", title: "Fit width", onclick: () => (viewer.setZoom(1), update()) }, label),
    h("button", { class: "icon-btn", title: "Zoom in (Ctrl +)", "aria-label": "Zoom in", onclick: () => step(1) }, icon("plus")),
  );
  // Ctrl + wheel and Ctrl +/- zoom the PDF instead of the page.
  viewer.el.addEventListener(
    "wheel",
    (ev) => {
      if (!ev.ctrlKey) return;
      ev.preventDefault();
      viewer.setZoom(viewer.getZoom() * (ev.deltaY < 0 ? 1.1 : 1 / 1.1));
      update();
    },
    { passive: false },
  );
  const onKey = (ev: KeyboardEvent) => {
    if (!el.isConnected) return document.removeEventListener("keydown", onKey);
    if (!(ev.ctrlKey || ev.metaKey)) return;
    if (ev.key === "+" || ev.key === "=") step(1);
    else if (ev.key === "-") step(-1);
    else if (ev.key === "0") viewer.setZoom(1), update();
    else return;
    ev.preventDefault();
  };
  document.addEventListener("keydown", onKey);
  return el;
}

export function button(label: string, iconName: string, onclick: () => void, title?: string): HTMLButtonElement {
  return h("button", { class: "btn", onclick, title }, icon(iconName), h("span", null, label));
}

/** Two panes with a draggable divider; the panel width is remembered. */
export function split(left: HTMLElement, right: HTMLElement): HTMLElement {
  const saved = Number(localStorage.getItem("paperate:panel-width")) || 0;
  const main = h("main", { class: "split" }, left);
  if (saved) main.style.setProperty("--panel-width", `${saved}px`);
  const divider = h("div", { class: "divider", title: "Drag to resize" });
  divider.addEventListener("pointerdown", (ev) => {
    divider.setPointerCapture(ev.pointerId);
    main.classList.add("resizing");
    const move = (e: PointerEvent) => {
      const w = Math.min(Math.max(main.clientWidth - e.clientX, 320), main.clientWidth - 360);
      main.style.setProperty("--panel-width", `${w}px`);
    };
    const up = () => {
      main.classList.remove("resizing");
      divider.removeEventListener("pointermove", move);
      const w = parseInt(main.style.getPropertyValue("--panel-width"), 10);
      if (w) localStorage.setItem("paperate:panel-width", String(w));
    };
    divider.addEventListener("pointermove", move);
    divider.addEventListener("pointerup", up, { once: true });
  });
  main.append(divider, right);
  return main;
}
