// Light and dark theme. index.html applies the saved choice before the first paint; this
// module keeps it in step with the system setting and offers the menu to change it.

import { h, icon } from "./dom.ts";
import { getPref, setPref } from "./store.ts";

type ThemePref = "system" | "light" | "dark";
type PagesPref = "dark" | "light";

const media = window.matchMedia("(prefers-color-scheme: dark)");

export function applyTheme() {
  const theme = getPref<ThemePref>("theme", "system");
  const dark = theme === "dark" || (theme === "system" && media.matches);
  const root = document.documentElement;
  root.dataset.theme = dark ? "dark" : "light";
  root.dataset.pages = dark && getPref<PagesPref>("pages", "dark") === "dark" ? "dark" : "light";
}

media.addEventListener("change", applyTheme);
// Print in light colours whatever is on screen.
window.addEventListener("beforeprint", () => {
  document.documentElement.dataset.theme = "light";
  document.documentElement.dataset.pages = "light";
});
window.addEventListener("afterprint", applyTheme);
applyTheme();

let menuCount = 0;

/** A button that opens the theme menu. */
export function themeMenu(): HTMLElement {
  const id = `theme-menu-${++menuCount}`;
  const button = h("button", { class: "icon-btn theme-btn", title: "Theme", "aria-label": "Theme", popovertarget: id }, icon("theme", 22));
  const menu = h("div", { class: "menu", id, popover: "auto", role: "dialog", "aria-label": "Theme" });

  const group = <T extends string>(title: string, key: string, fallback: T, options: Array<[T, string]>, note?: string) => {
    const current = getPref<T>(key, fallback);
    return h("div", { class: "menu-group", role: "radiogroup", "aria-label": title },
      h("p", { class: "menu-title" }, title),
      options.map(([value, label]) =>
        h("label", null,
          h("input", {
            type: "radio",
            name: `${id}-${key}`,
            value,
            checked: value === current,
            onchange: () => {
              setPref(key, value);
              applyTheme();
            },
          }),
          label)),
      note ? h("p", { class: "menu-note" }, note) : null);
  };

  const render = () =>
    menu.replaceChildren(
      group<ThemePref>("Theme", "theme", "system", [["system", "Same as the system"], ["light", "Light"], ["dark", "Dark"]]),
      group<PagesPref>("PDF pages in dark mode", "pages", "dark", [["dark", "Dark"], ["light", "White, as printed"]]),
    );

  // Popovers open in the top layer; place this one under its button.
  menu.addEventListener("beforetoggle", (ev) => {
    if ((ev as ToggleEvent).newState !== "open") return;
    render();
    const r = button.getBoundingClientRect();
    menu.style.top = `${r.bottom + 6}px`;
    menu.style.right = `${Math.max(8, window.innerWidth - r.right)}px`;
  });
  return h("span", { class: "theme" }, button, menu);
}
