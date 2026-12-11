import "katex/dist/katex.min.css";
import "./styles.css";
import { h, icon, toast } from "./dom.ts";
import { loadPdf, type LoadedPdf } from "./pdf.ts";
import { parseReview, FormatError, type Review } from "./format.ts";
import { ReviewView } from "./reviewView.ts";
import { DiffView } from "./diffView.ts";
import { getPref, loadSessions, saveSession, setPref, type StoredFile, type StoredSession } from "./store.ts";
import { gitlabPicker } from "./gitlabPicker.ts";
import { themeMenu } from "./theme.ts";

const app = document.getElementById("app")!;
let current: ReviewView | DiffView | null = null;

type Role = StoredFile["role"];
interface Picked {
  name: string;
  bytes: Uint8Array;
}

// ---------------------------------------------------------------- loading

function readReview(p: Picked | undefined): { review: Review | null; warnings: string[] } {
  if (!p) return { review: null, warnings: [] };
  let json: unknown;
  try {
    json = JSON.parse(new TextDecoder().decode(p.bytes));
  } catch (e) {
    return { review: null, warnings: [`${p.name} is not valid JSON: ${(e as Error).message}`] };
  }
  try {
    return parseReview(json);
  } catch (e) {
    if (e instanceof FormatError) return { review: null, warnings: [`${p.name}: ${e.message}`] };
    throw e;
  }
}

async function openReview(files: Partial<Record<Role, Picked>>, persist: boolean) {
  const pdfFile = files.pdf!;
  const pdf = await loadPdf(pdfFile.name, pdfFile.bytes);
  const { review, warnings } = readReview(files.review);
  current?.destroy();
  current = new ReviewView(app, { pdf, review, reviewName: files.review?.name, warnings }, { onBack: showStart });
  document.title = `${pdfFile.name} · Paperate`;
  if (persist) void store("review", files);
}

async function openDiff(files: Partial<Record<Role, Picked>>, persist: boolean) {
  const [oldPdf, newPdf] = await Promise.all([
    loadPdf(files.oldPdf!.name, files.oldPdf!.bytes),
    loadPdf(files.newPdf!.name, files.newPdf!.bytes),
  ]);
  const { review, warnings } = readReview(files.log);
  current?.destroy();
  current = new DiffView(
    app,
    { oldPdf, newPdf, oldName: files.oldPdf!.name, newName: files.newPdf!.name, log: review, logName: files.log?.name, warnings },
    { onBack: showStart },
  );
  document.title = `${files.oldPdf!.name} → ${files.newPdf!.name} · Paperate`;
  if (persist) void store("diff", files);
}

async function store(mode: StoredSession["mode"], files: Partial<Record<Role, Picked>>) {
  await saveSession({
    mode,
    savedAt: Date.now(),
    files: Object.entries(files).map(([role, f]) => ({ role: role as Role, name: f!.name, bytes: f!.bytes })),
  });
}

async function withBusy<T>(label: string, fn: () => Promise<T>): Promise<T | undefined> {
  const busy = h("div", { class: "busy" }, h("div", { class: "spinner" }), label);
  document.body.append(busy);
  try {
    return await fn();
  } catch (e) {
    console.error(e);
    toast(`Could not open the files: ${(e as Error).message}`);
    return undefined;
  } finally {
    busy.remove();
  }
}

// ------------------------------------------------- files from the command line

interface ServerSession {
  mode: "review" | "diff";
  files: Partial<Record<Role, { name: string; url: string }>>;
}

async function fetchFile(f: { name: string; url: string }): Promise<Picked> {
  const res = await fetch(f.url, { cache: "no-store" });
  if (!res.ok) throw new Error(`${f.name}: HTTP ${res.status}`);
  return { name: f.name, bytes: new Uint8Array(await res.arrayBuffer()) };
}

async function openServerSession(): Promise<boolean> {
  let s: ServerSession;
  try {
    const res = await fetch("/__paperate/session", { cache: "no-store" });
    if (res.status !== 200) return false;
    s = (await res.json()) as ServerSession;
  } catch {
    return false;
  }
  const files: Partial<Record<Role, Picked>> = {};
  await withBusy("Opening…", async () => {
    for (const [role, f] of Object.entries(s.files)) files[role as Role] = await fetchFile(f!);
    if (s.mode === "diff") await openDiff(files, false);
    else await openReview(files, false);
  });

  // `paperate open/diff` watches the files; reload the one that changed.
  import.meta.hot?.on("paperate:changed", async ({ role }: { role: Role }) => {
    const meta = s.files[role];
    if (!meta || !current) return;
    try {
      const f = await fetchFile(meta);
      if (role === "review" || role === "log") {
        const { review, warnings } = readReview(f);
        if (current instanceof ReviewView) current.update({ review, warnings });
        else current.update({ log: review, warnings });
      } else {
        const pdf: LoadedPdf = await loadPdf(f.name, f.bytes);
        if (current instanceof ReviewView) current.update({ pdf });
        else current.update(role === "oldPdf" ? { oldPdf: pdf } : { newPdf: pdf });
      }
      toast(`Reloaded ${f.name}`);
    } catch (e) {
      toast(`Could not reload ${meta.name}: ${(e as Error).message}`);
    }
  });
  return true;
}

// ----------------------------------------------------------- start screen

function ago(t: number): string {
  const m = Math.round((Date.now() - t) / 60000);
  if (m < 1) return "just now";
  if (m < 60) return `${m} min ago`;
  const hr = Math.round(m / 60);
  return hr < 48 ? `${hr} h ago` : `${Math.round(hr / 24)} days ago`;
}

async function showStart() {
  current?.destroy();
  current = null;
  document.title = "Paperate";
  let mode = getPref<"review" | "diff">("start:mode", "review");
  let source = getPref<"files" | "gitlab">("start:source", "files");
  const picked: Partial<Record<Role, Picked>> = {};

  const slots: Record<Role, { label: string; hint: string; accept: string; mode: "review" | "diff"; optional?: boolean }> = {
    pdf: { label: "Paper", hint: "PDF", accept: ".pdf,application/pdf", mode: "review" },
    review: { label: "Review", hint: "JSON from an agent", accept: ".json,application/json", mode: "review", optional: true },
    oldPdf: { label: "Before", hint: "old PDF", accept: ".pdf,application/pdf", mode: "diff" },
    newPdf: { label: "After", hint: "new PDF", accept: ".pdf,application/pdf", mode: "diff" },
    log: { label: "Rewrite log", hint: "JSON with changes", accept: ".json,application/json", mode: "diff", optional: true },
  };

  const slotsEl = h("div", { class: "slots" });
  const openBtn = h("button", { class: "btn primary", onclick: () => go() }, "Open");
  const filesPane = h("div", null, slotsEl,
    h("div", { class: "start-actions" }, h("span", { class: "muted" }, "Drop files anywhere on this page."), openBtn));
  const gitlab = gitlabPicker({
    mode: () => mode,
    onOpen: (m, files) => withBusy(m === "review" ? "Reading the paper…" : "Comparing…", () =>
      m === "review" ? openReview(files, true) : openDiff(files, true)).then(() => {}),
  });
  const body = h("div", { class: "start-body" });

  const tabs = {
    review: h("button", { role: "tab", onclick: () => setMode("review") }, icon("feedback"), "Review a paper"),
    diff: h("button", { role: "tab", onclick: () => setMode("diff") }, icon("compare"), "Compare versions"),
  };
  const sources = {
    files: h("button", { onclick: () => setSource("files"), title: "Choose or drop files from this computer" }, "Files"),
    gitlab: h("button", { onclick: () => setSource("gitlab"), title: "Pick versions from a GitLab project's history" }, "GitLab"),
  };

  async function pick(role: Role, file: File) {
    picked[role] = { name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) };
    renderSlots();
  }

  function setMode(m: typeof mode) {
    mode = m;
    setPref("start:mode", m);
    tabs.review.classList.toggle("on", m === "review");
    tabs.diff.classList.toggle("on", m === "diff");
    renderSlots();
    gitlab.render();
  }

  function setSource(s: typeof source) {
    source = s;
    setPref("start:source", s);
    sources.files.classList.toggle("on", s === "files");
    sources.gitlab.classList.toggle("on", s === "gitlab");
    body.replaceChildren(s === "files" ? filesPane : gitlab.el);
  }

  function ready() {
    return mode === "review" ? !!picked.pdf : !!picked.oldPdf && !!picked.newPdf;
  }

  function renderSlots() {
    slotsEl.replaceChildren();
    for (const [role, s] of Object.entries(slots) as Array<[Role, (typeof slots)[Role]]>) {
      if (s.mode !== mode) continue;
      const input = h("input", { type: "file", accept: s.accept, hidden: true, onchange: (ev: Event) => {
        const f = (ev.target as HTMLInputElement).files?.[0];
        if (f) void pick(role, f);
      } });
      const file = picked[role];
      const slot = h(
        "label",
        { class: `slot${file ? " filled" : ""}`, "data-role": role },
        input,
        icon(file ? "check" : s.accept.includes("pdf") ? "pdf" : "json", 28),
        h("span", { class: "slot-label" }, s.label, s.optional ? h("span", { class: "muted" }, " (optional)") : null),
        h("span", { class: "slot-file" }, file ? file.name : `Choose ${s.hint}`),
      );
      slot.addEventListener("dragover", (ev) => (ev.preventDefault(), slot.classList.add("drag")));
      slot.addEventListener("dragleave", () => slot.classList.remove("drag"));
      slot.addEventListener("drop", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        slot.classList.remove("drag");
        const f = ev.dataTransfer?.files[0];
        if (f) void pick(role, f);
      });
      slotsEl.append(slot);
    }
    openBtn.disabled = !ready();
    openBtn.textContent = mode === "review" ? "Open" : "Compare";
  }

  async function go() {
    if (!ready()) return;
    const files: Partial<Record<Role, Picked>> = {};
    for (const [role, f] of Object.entries(picked)) if (slots[role as Role].mode === mode) files[role as Role] = f;
    await withBusy(mode === "review" ? "Reading the paper…" : "Comparing…", () =>
      mode === "review" ? openReview(files, true) : openDiff(files, true),
    );
  }

  // Dropping files anywhere sorts them into the slots.
  const onDrop = async (ev: DragEvent) => {
    ev.preventDefault();
    const files = [...(ev.dataTransfer?.files ?? [])];
    const pdfs = files.filter((f) => /\.pdf$/i.test(f.name));
    const jsons = files.filter((f) => /\.json$/i.test(f.name));
    if (!pdfs.length && !jsons.length) return;
    setSource("files");
    if (pdfs.length >= 2) {
      setMode("diff");
      // Older file first, if the browser knows the dates.
      pdfs.sort((a, b) => a.lastModified - b.lastModified);
      await pick("oldPdf", pdfs[0]);
      await pick("newPdf", pdfs[1]);
      if (jsons[0]) await pick("log", jsons[0]);
    } else {
      if (pdfs[0]) await pick(mode === "diff" ? (picked.oldPdf ? "newPdf" : "oldPdf") : "pdf", pdfs[0]);
      if (jsons[0]) await pick(mode === "diff" ? "log" : "review", jsons[0]);
    }
    if (mode === "review" && picked.pdf && picked.review) void go();
  };

  const recent = await loadSessions();
  const reopen = (s: StoredSession) => withBusy("Opening…", () => {
    const files = Object.fromEntries(s.files.map((f) => [f.role, { name: f.name, bytes: f.bytes }]));
    return s.mode === "diff" ? openDiff(files, true) : openReview(files, true);
  });
  const describe = (s: StoredSession) => {
    const name = (r: Role) => s.files.find((f) => f.role === r)?.name;
    return s.mode === "diff"
      ? [`${name("oldPdf")} → ${name("newPdf")}`, name("log")].filter(Boolean).join(" + ")
      : [name("pdf"), name("review")].filter(Boolean).join(" + ");
  };
  const recentEl = recent.length
    ? h("div", { class: "recent" },
        h("p", { class: "recent-title" }, icon("history", 18), " Recent"),
        h("ul", null, recent.map((s) =>
          h("li", null,
            h("button", { class: "link", onclick: () => reopen(s) }, icon(s.mode === "diff" ? "compare" : "feedback", 16), describe(s)),
            h("span", { class: "muted" }, ago(s.savedAt))))))
    : null;

  const screen = h(
    "div",
    { class: "start", ondragover: (ev: DragEvent) => ev.preventDefault(), ondrop: onDrop },
    h("div", { class: "start-theme" }, themeMenu()),
    h("div", { class: "start-card" },
      h("h1", null, "Paperate"),
      h("p", { class: "lead" }, "Read a paper next to an agent's review, or see what an agent's rewrite changed."),
      h("div", { class: "start-switches" },
        h("div", { class: "tabs", role: "tablist" }, tabs.review, tabs.diff),
        h("div", { class: "segmented small", role: "group", "aria-label": "Source" }, sources.files, sources.gitlab)),
      body,
      recentEl,
    ),
    h("p", { class: "foot muted" }, "Reviews and rewrite logs use the Paperate review format (REVIEW_FORMAT.md). ",
      "Check a review with ", h("code", null, "paperate check review.json paper.pdf"), "."),
  );
  app.replaceChildren(screen);
  setMode(mode);
  setSource(source);
}

// ------------------------------------------------------------------ start

if (!(await openServerSession())) await showStart();
