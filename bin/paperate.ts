#!/usr/bin/env node
// paperate: open the viewer on files, compare two PDFs, or check a review's quotes.

import { readFileSync, existsSync, writeFileSync, mkdtempSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { parseReview, FormatError, SEVERITIES } from "../src/format.ts";
import { buildDocText, toPageText, type DocText } from "../src/textmodel.ts";
import { findQuote, type AnchorMatch } from "../src/anchor.ts";

const APP_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
// Under `pnpm paperate`, the working directory is the app; resolve paths where pnpm was run.
const CWD = process.env.INIT_CWD ?? process.cwd();

const USAGE = `Usage:
  paperate open <paper.pdf> [review.json]       View a paper with a review
  paperate diff <old.pdf> <new.pdf> [log.json]  Compare two versions of a paper
  paperate check <review.json> [paper.pdf]      Check a review file and find its quotes in the PDF

A PDF can also be given as <git-revision>:<path>, e.g. HEAD~1:main.pdf.
open and diff reload the page when a file changes.

Options:
  --port <n>   Port for the viewer (default 5173, or the next free one)
  --no-open    Do not open a browser`;

const tty = process.stdout.isTTY;
const c = (code: string) => (s: string) => (tty ? `\x1b[${code}m${s}\x1b[0m` : s);
const green = c("32");
const yellow = c("33");
const red = c("31");
const dim = c("2");
const bold = c("1");

function fail(msg: string): never {
  console.error(red(msg));
  process.exit(2);
}

/** Resolves a path, or extracts <rev>:<path> from git into a temporary file. */
function resolveFile(arg: string): { path: string; name: string } {
  const p = resolve(CWD, arg);
  if (existsSync(p)) return { path: p, name: basename(p) };
  const m = /^([^:]+):(.+)$/.exec(arg);
  if (m) {
    const [, rev, file] = m;
    let data: Buffer;
    try {
      data = execFileSync("git", ["show", `${rev}:${file.replace(/^\.\//, "")}`], { cwd: CWD, maxBuffer: 512 * 1024 * 1024 });
    } catch {
      fail(`Cannot read ${arg}: not a file, and git cannot show it.`);
    }
    const short = (() => {
      try {
        return execFileSync("git", ["rev-parse", "--short", rev], { cwd: CWD, encoding: "utf8" }).trim();
      } catch {
        return rev;
      }
    })();
    const dir = mkdtempSync(join(tmpdir(), "paperate-"));
    const out = join(dir, basename(file));
    writeFileSync(out, data);
    return { path: out, name: `${basename(file)} @ ${short}` };
  }
  fail(`File not found: ${arg}`);
}

async function loadDocText(path: string): Promise<DocText> {
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const data = new Uint8Array(readFileSync(path));
  const doc = await getDocument({ data, verbosity: 0 }).promise;
  const pages = [];
  for (let i = 1; i <= doc.numPages; i++) {
    pages.push(toPageText(await (await doc.getPage(i)).getTextContent()));
  }
  return buildDocText(pages);
}

async function check(reviewArg: string, pdfArg?: string): Promise<number> {
  const reviewPath = resolve(CWD, reviewArg);
  let json: unknown;
  try {
    json = JSON.parse(readFileSync(reviewPath, "utf8"));
  } catch (e) {
    fail(`${reviewArg}: ${(e as Error).message}`);
  }
  let parsed;
  try {
    parsed = parseReview(json);
  } catch (e) {
    if (e instanceof FormatError) fail(`${reviewArg}: ${e.message}`);
    throw e;
  }
  const { review, warnings } = parsed;
  const counts = SEVERITIES.map((s) => `${review.findings.filter((f) => f.severity === s).length} ${s}`).join(", ");
  console.log(bold(basename(reviewPath)) + `: ${review.findings.length} findings (${counts}), ${review.changes.length} changes`);
  for (const w of warnings) console.log(yellow(`  warning: ${w}`));

  // The PDF: given, or paper.file relative to the review.
  let pdfPath = pdfArg ? resolveFile(pdfArg).path : undefined;
  if (!pdfPath && review.paper?.file) {
    const p = resolve(dirname(reviewPath), review.paper.file);
    if (existsSync(p)) pdfPath = p;
  }
  if (!pdfPath) {
    console.log(dim("  No PDF given (and paper.file not found): quotes not checked."));
    return warnings.length ? 1 : 0;
  }
  const doc = await loadDocText(pdfPath);
  console.log(dim(`  Quotes checked against ${pdfPath}`));

  let missing = 0;
  let fuzzy = 0;
  let total = 0;
  const line = (m: AnchorMatch, id: string, title: string, quote: string, hint?: number) => {
    total++;
    const page = m.page >= 0 ? `p.${m.page + 1}` : "  — ";
    const pageNote = hint && m.page >= 0 && m.page + 1 !== hint ? yellow(` (review says p.${hint})`) : "";
    if (m.status === "exact") console.log(`  ${green("✓")} ${id.padEnd(6)} ${page.padEnd(5)} ${title}${pageNote}`);
    else if (m.status === "fuzzy") {
      fuzzy++;
      console.log(`  ${yellow("≈")} ${id.padEnd(6)} ${page.padEnd(5)} ${title}${pageNote}`);
      console.log(dim(`      approximate match for: "${quote.slice(0, 90)}${quote.length > 90 ? "…" : ""}"`));
    } else {
      missing++;
      console.log(`  ${red("✗")} ${id.padEnd(6)} ${page.padEnd(5)} ${title}`);
      console.log(red(`      not found: "${quote.slice(0, 90)}${quote.length > 90 ? "…" : ""}"`));
    }
  };
  for (const f of review.findings) {
    const anchors = f.anchors.filter((a) => a.quote.trim());
    if (!anchors.length) {
      console.log(`  ${dim("·")} ${f.id.padEnd(6)} ${(f.anchors[0]?.page ? `p.${f.anchors[0].page}` : "").padEnd(5)} ${f.title} ${dim("(no quote)")}`);
      continue;
    }
    for (const a of anchors) line(findQuote(doc, a.quote, a.page), f.id, f.title, a.quote, a.page);
  }
  for (const ch of review.changes) {
    if (ch.replacement.trim()) {
      line(findQuote(doc, ch.replacement, ch.page), ch.id, `${ch.title} ${dim("(new text)")}`, ch.replacement, ch.page);
      continue;
    }
    // A deletion: its text should be gone from the (new) PDF.
    total++;
    const m = findQuote(doc, ch.original, ch.page);
    if (m.status === "missing") console.log(`  ${green("✓")} ${ch.id.padEnd(6)} ${"".padEnd(5)} ${ch.title} ${dim("(removed text is gone)")}`);
    else {
      fuzzy++;
      console.log(`  ${yellow("!")} ${ch.id.padEnd(6)} ${`p.${m.page + 1}`.padEnd(5)} ${ch.title} ${yellow("(removed text is still in this PDF)")}`);
    }
  }
  console.log();
  if (missing) {
    console.log(red(`${missing} of ${total} quotes not found.`) + " Copy quotes from the PDF text, e.g. `pdftotext -layout paper.pdf -`.");
  } else if (fuzzy) {
    console.log(yellow(`All ${total} quotes found, ${fuzzy} approximately.`));
  } else {
    console.log(green(`All ${total} quotes found.`));
  }
  return missing || warnings.length ? 1 : 0;
}

async function serve(mode: "review" | "diff", files: Record<string, { path: string; name: string }>, port?: number, open = true) {
  process.env.PAPERATE_SESSION = JSON.stringify({ mode, files });
  const { createServer } = await import("vite");
  const server = await createServer({
    root: APP_ROOT,
    configFile: join(APP_ROOT, "vite.config.ts"),
    server: { port: port ?? 5173, open: open ? "/" : false },
    logLevel: "warn",
  });
  await server.listen();
  console.log(bold("Paperate") + " is showing:");
  for (const [role, f] of Object.entries(files)) console.log(`  ${role.padEnd(7)} ${f.path}`);
  console.log(`\n  ${bold(server.resolvedUrls?.local[0] ?? "")}\n`);
  console.log(dim("  Files are watched; the page reloads them when they change. Ctrl+C to stop."));
}

async function main() {
  const args = process.argv.slice(2);
  const flags = new Set(args.filter((a) => a.startsWith("--")));
  const portIdx = args.indexOf("--port");
  const port = portIdx >= 0 ? Number(args[portIdx + 1]) : undefined;
  const pos = args.filter((a, i) => !a.startsWith("--") && !(portIdx >= 0 && i === portIdx + 1));
  const [cmd, ...rest] = pos;
  const open = !flags.has("--no-open");

  if (!cmd || flags.has("--help") || cmd === "help") {
    console.log(USAGE);
    return;
  }
  if (cmd === "check") {
    if (!rest[0]) fail(USAGE);
    process.exit(await check(rest[0], rest[1]));
  }
  if (cmd === "open") {
    if (!rest[0]) fail(USAGE);
    const files: Record<string, { path: string; name: string }> = { pdf: resolveFile(rest[0]) };
    if (rest[1]) files.review = resolveFile(rest[1]);
    await serve("review", files, port, open);
    return;
  }
  if (cmd === "diff") {
    if (!rest[1]) fail(USAGE);
    const files: Record<string, { path: string; name: string }> = { oldPdf: resolveFile(rest[0]), newPdf: resolveFile(rest[1]) };
    if (rest[2]) files.log = resolveFile(rest[2]);
    await serve("diff", files, port, open);
    return;
  }
  fail(`Unknown command: ${cmd}\n\n${USAGE}`);
}

await main();
