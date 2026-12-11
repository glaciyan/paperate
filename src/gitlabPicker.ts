// "From GitLab" on the start screen: pick versions of a PDF (and review files) from a
// GitLab project's history instead of exporting them by hand.
//
// Remembered in the browser: the project and token (see gitlab.ts), and per project the
// branch, PDF, chosen versions and files, and the last listings, so the picker shows at once
// and refreshes in the background. PDF versions are cached in IndexedDB by commit.

import { h, icon } from "./dom.ts";
import { GitLab, GitLabError, forgetToken, loadConn, parseProjectUrl, saveConn, tokenPageUrl, type Commit, type Project } from "./gitlab.ts";
import { cacheGet, cachePut, getPref, setPref } from "./store.ts";

export type Role = "pdf" | "review" | "oldPdf" | "newPdf" | "log";
export interface Picked {
  name: string;
  bytes: Uint8Array;
}
type Mode = "review" | "diff";

const LOCAL = "__local";
const NONE = "";

interface Saved {
  project: Project;
  branches: string[];
  branch: string;
  files: string[];
  pdfPath: string;
  commits: Commit[];
  sel: Record<Role, string>;
  /** Which version selections were the newest commit when saved: they follow new commits. */
  newest: Partial<Record<Role, boolean>>;
}

// Kept across visits to the start screen.
const state = {
  url: "",
  gl: null as GitLab | null,
  project: null as Project | null,
  branches: [] as string[],
  branch: "",
  files: [] as string[],
  pdfPath: "",
  commits: [] as Commit[],
  sel: { pdf: "", review: NONE, oldPdf: "", newPdf: "", log: NONE } as Record<Role, string>,
  newest: {} as Partial<Record<Role, boolean>>,
  local: {} as Partial<Record<Role, Picked>>,
  busy: "",
  error: "",
  editing: false,
  started: false,
  /** What was typed into the connect form, kept when a failed attempt re-renders it. */
  draft: null as { url: string; token: string; remember: boolean } | null,
};

const memory = new Map<string, Uint8Array>();
const basename = (p: string) => p.split("/").pop() ?? p;
const prefKey = (url: string) => `gitlab:${url}`;

function persist() {
  if (!state.project || !state.url) return;
  const sel = { ...state.sel };
  // A local file cannot be restored after a reload; fall back to GitLab versions then.
  for (const r of Object.keys(sel) as Role[]) if (sel[r] === LOCAL) sel[r] = r === "review" || r === "log" ? NONE : "";
  const saved: Saved = {
    project: state.project,
    branches: state.branches,
    branch: state.branch,
    files: state.files,
    pdfPath: state.pdfPath,
    commits: state.commits,
    sel,
    newest: { pdf: sel.pdf === state.commits[0]?.id, newPdf: sel.newPdf === state.commits[0]?.id },
  };
  setPref(prefKey(state.url), saved);
}

function commitLabel(c: Commit): string {
  const d = new Date(c.committed_date);
  const date = d.toLocaleDateString(undefined, { day: "numeric", month: "short" }) + " " +
    d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
  const title = c.title.length > 64 ? c.title.slice(0, 63) + "…" : c.title;
  return `${c.short_id} · ${date} · ${title}`;
}

export function gitlabPicker(opts: { mode: () => Mode; onOpen: (mode: Mode, files: Partial<Record<Role, Picked>>) => Promise<void> }) {
  const el = h("div", { class: "gitlab" });

  const set = (patch: Partial<typeof state>) => {
    Object.assign(state, patch);
    render();
  };

  async function run(label: string, fn: () => Promise<void>) {
    set({ busy: label, error: "" });
    try {
      await fn();
    } catch (e) {
      state.error = e instanceof GitLabError ? e.message : `Something went wrong: ${(e as Error).message}`;
    }
    state.busy = "";
    persist();
    render();
  }

  async function connect(url: string, token: string, remember: boolean) {
    state.draft = { url, token, remember };
    const parsed = parseProjectUrl(url);
    if (!parsed) {
      set({ error: "Paste the project's address, e.g. https://gitlab.example.org/group/project." });
      return;
    }
    url = url.trim();
    const gl = new GitLab({ ...parsed, token });
    // Show what we knew last time right away; the refresh below brings it up to date.
    const saved = getPref<Saved | null>(prefKey(url), null);
    if (saved && saved.project.path_with_namespace.toLowerCase() === parsed.path.toLowerCase()) {
      Object.assign(state, {
        url, gl, project: saved.project, branches: saved.branches, branch: saved.branch, files: saved.files,
        pdfPath: saved.pdfPath, commits: saved.commits, sel: { ...state.sel, ...saved.sel }, newest: saved.newest ?? {},
        editing: false,
      });
    }
    await run(saved ? "Checking for new versions…" : "Connecting…", async () => {
      const project = await gl.project();
      saveConn(url, token, remember);
      const branches = await gl.branches().catch(() => [project.default_branch]);
      const branch = branches.includes(state.branch) && state.url === url ? state.branch : project.default_branch;
      Object.assign(state, { url, gl, project, branches, branch, editing: false, draft: null });
      await loadBranch();
    });
  }

  async function loadBranch() {
    const gl = state.gl!;
    state.files = await gl.files(state.branch);
    const pdfs = state.files.filter((f) => /\.pdf$/i.test(f));
    if (!pdfs.includes(state.pdfPath)) {
      state.pdfPath = pdfs.find((f) => f === "main.pdf") ?? pdfs.find((f) => !f.includes("/")) ?? pdfs[0] ?? "";
    }
    const jsons = new Set(reviewFiles());
    if (state.sel.review !== LOCAL && !jsons.has(state.sel.review)) state.sel.review = NONE;
    if (state.sel.log !== LOCAL && !jsons.has(state.sel.log)) state.sel.log = NONE;
    await loadCommits();
  }

  async function loadCommits() {
    state.commits = state.pdfPath ? await state.gl!.commitsTouching(state.pdfPath, state.branch) : [];
    const ids = state.commits.map((c) => c.id);
    const pick = (role: Role, fallback: string) => {
      if (state.sel[role] === LOCAL) return;
      if (state.newest[role] || !ids.includes(state.sel[role])) state.sel[role] = fallback;
    };
    pick("pdf", ids[0] ?? "");
    pick("newPdf", ids[0] ?? "");
    pick("oldPdf", ids[1] ?? ids[0] ?? "");
    state.newest = {};
  }

  function reviewFiles(): string[] {
    return state.files.filter((f) => /\.(review|rewrite)\.json$/i.test(f) || /(^|\/)[^/]*review[^/]*\.json$/i.test(f));
  }

  async function fetchRole(role: Role): Promise<Picked | undefined> {
    const v = state.sel[role];
    if (v === NONE) return undefined;
    if (v === LOCAL) {
      const f = state.local[role];
      if (!f) throw new GitLabError("Choose the local file, or pick a version from GitLab.");
      return f;
    }
    const gl = state.gl!;
    if (role === "review" || role === "log") {
      // Review files can change on the branch; always read the latest.
      return { name: basename(v), bytes: await gl.raw(v, state.branch) };
    }
    const commit = state.commits.find((c) => c.id === v);
    if (!commit) throw new GitLabError("That version is no longer on this branch; pick another.");
    // A file at a commit never changes, so it is cached for good.
    const key = `gitlab:${gl.conn.base}/${gl.conn.path}:${state.pdfPath}@${v}`;
    let bytes = memory.get(key) ?? (await cacheGet(key));
    if (!bytes) {
      bytes = await gl.raw(state.pdfPath, v);
      void cachePut(key, bytes);
    }
    memory.set(key, bytes);
    return { name: `${basename(state.pdfPath)} @ ${commit.short_id}`, bytes };
  }

  async function open() {
    const mode = opts.mode();
    if (mode === "diff" && state.sel.oldPdf === state.sel.newPdf && state.sel.oldPdf !== LOCAL) {
      set({ error: "Before and After are the same version." });
      return;
    }
    const roles: Role[] = mode === "review" ? ["pdf", "review"] : ["oldPdf", "newPdf", "log"];
    const files: Partial<Record<Role, Picked>> = {};
    await run("Loading from GitLab…", async () => {
      for (const r of roles) {
        const f = await fetchRole(r);
        if (f) files[r] = f;
      }
    });
    if (!state.error) await opts.onOpen(mode, files);
  }

  // ------------------------------------------------------------ rendering

  function connectForm(): HTMLElement {
    const saved = state.draft ?? loadConn();
    const url = h("input", { class: "text", type: "url", placeholder: "https://gitlab.example.org/group/project", spellcheck: "false" });
    url.value = saved.url;
    const token = h("input", { class: "text", type: "password", placeholder: "glpat-…", autocomplete: "off", spellcheck: "false" });
    token.value = saved.token;
    const remember = h("input", { type: "checkbox", checked: saved.remember });
    const link = h("a", { target: "_blank", rel: "noopener noreferrer" }, "Create a token");
    const linkWrap = h("span", null, " · ", link);
    const updateLink = () => {
      const p = parseProjectUrl(url.value);
      linkWrap.toggleAttribute("hidden", !p);
      if (p) link.setAttribute("href", tokenPageUrl(p.base));
    };
    url.addEventListener("input", updateLink);
    updateLink();
    const submit = (ev: Event) => {
      ev.preventDefault();
      void connect(url.value, token.value.trim(), remember.checked);
    };
    return h(
      "form",
      { class: "gl-form", onsubmit: submit },
      h("label", { class: "field" }, h("span", null, "Project"), url),
      h("label", { class: "field" }, h("span", null, "Access token", linkWrap), token),
      h("label", { class: "check" }, remember, " Remember the token on this device"),
      h("p", { class: "hint" },
        "A personal access token with the ", h("code", null, "read_api"), " scope and an expiry date. ",
        "Paperate sends it only to that GitLab server, and files go straight from GitLab to this browser. ",
        "Leave it empty for a public project."),
      h("div", { class: "gl-actions" },
        state.gl ? h("button", { class: "link", type: "button", onclick: () => set({ editing: false, error: "" }) }, "Cancel") : h("span"),
        h("button", { class: "btn primary", type: "submit", disabled: !!state.busy }, "Connect")),
    );
  }

  function fileInput(role: Role, select: HTMLSelectElement, previous: string): HTMLInputElement {
    const isJson = role === "review" || role === "log";
    const input = h("input", { type: "file", accept: isJson ? ".json,application/json" : ".pdf,application/pdf", hidden: true });
    input.addEventListener("change", async () => {
      const f = input.files?.[0];
      if (!f) return;
      state.local[role] = { name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) };
      state.sel[role] = LOCAL;
      render();
    });
    input.addEventListener("cancel", () => {
      if (!state.local[role]) {
        state.sel[role] = previous;
        select.value = previous;
      }
    });
    return input;
  }

  function versionSelect(role: Role, label: string): HTMLElement {
    const isJson = role === "review" || role === "log";
    const select = h("select", { class: "wide", "data-role": role });
    if (isJson) {
      select.append(h("option", { value: NONE }, "None"));
      for (const f of reviewFiles()) select.append(h("option", { value: f }, f));
    } else {
      for (const c of state.commits) select.append(h("option", { value: c.id }, commitLabel(c)));
    }
    const local = state.local[role];
    select.append(h("option", { value: LOCAL }, local ? `Local file: ${local.name}` : "Choose a local file…"));
    select.value = state.sel[role];
    const input = fileInput(role, select, state.sel[role]);
    select.addEventListener("change", () => {
      if (select.value === LOCAL && !state.local[role]) {
        input.click();
        return;
      }
      state.sel[role] = select.value;
      persist();
    });
    const other = local && state.sel[role] === LOCAL
      ? h("button", { class: "link", type: "button", onclick: () => input.click() }, "other file")
      : null;
    return h("label", { class: "field" }, h("span", null, label, other ? " · " : "", other), select, input);
  }

  function picker(): HTMLElement {
    const p = state.project!;
    const mode = opts.mode();
    const branch = h("select", { class: "wide", onchange: (ev: Event) => {
      state.branch = (ev.target as HTMLSelectElement).value;
      void run("Loading branch…", loadBranch);
    } });
    for (const b of state.branches) branch.append(h("option", { value: b, selected: b === state.branch }, b));
    const pdf = h("select", { class: "wide", onchange: (ev: Event) => {
      state.pdfPath = (ev.target as HTMLSelectElement).value;
      void run("Loading history…", loadCommits);
    } });
    const pdfs = state.files.filter((f) => /\.pdf$/i.test(f));
    for (const f of pdfs) pdf.append(h("option", { value: f, selected: f === state.pdfPath }, f));

    const fields: Node[] = [
      h("div", { class: "row2" },
        h("label", { class: "field" }, h("span", null, "Branch"), branch),
        h("label", { class: "field" }, h("span", null, "PDF"), pdfs.length ? pdf : h("p", { class: "muted" }, "No PDF in this branch."))),
    ];
    if (pdfs.length && !state.commits.length && !state.busy) {
      fields.push(h("p", { class: "muted" }, `No commit on ${state.branch} changes ${state.pdfPath}.`));
    }
    if (mode === "review") {
      fields.push(versionSelect("pdf", "Version"), versionSelect("review", "Review"));
    } else {
      fields.push(versionSelect("oldPdf", "Before"), versionSelect("newPdf", "After"), versionSelect("log", "Rewrite log (optional)"));
    }
    const canOpen = mode === "review"
      ? state.sel.pdf !== "" && (state.sel.pdf !== LOCAL || !!state.local.pdf)
      : state.sel.oldPdf !== "" && state.sel.newPdf !== "";
    return h(
      "div",
      { class: "gl-picker" },
      h("p", { class: "gl-project" }, icon("check", 18),
        h("a", { href: p.web_url, target: "_blank", rel: "noopener noreferrer" }, p.path_with_namespace),
        h("button", { class: "link", type: "button", onclick: () => set({ editing: true, error: "" }) }, "Change"),
        h("button", { class: "link", type: "button", onclick: () => {
          forgetToken();
          set({ gl: null, project: null, editing: false, error: "" });
        } }, "Forget token")),
      ...fields,
      h("div", { class: "gl-actions" },
        h("span", { class: "muted" }, mode === "review" ? "Review files are read from the branch's latest commit." : ""),
        h("button", { class: "btn primary gl-open", type: "button", disabled: !!state.busy || !canOpen, onclick: open },
          mode === "review" ? "Open" : "Compare")),
    );
  }

  function render() {
    el.replaceChildren(state.gl && !state.editing ? picker() : connectForm());
    if (state.busy) el.append(h("p", { class: "gl-status" }, h("span", { class: "spinner small" }), state.busy));
    if (state.error) el.append(h("p", { class: "gl-error" }, icon("warn", 18), state.error));
  }

  // First visit in this page load: reconnect with the saved project and token.
  if (!state.started) {
    state.started = true;
    const saved = loadConn();
    if (saved.url) void connect(saved.url, saved.token, saved.remember);
    else render();
  } else {
    render();
  }

  return { el, render };
}
