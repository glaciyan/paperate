# Paperate

Read a paper next to an agent's review, and see what an agent's rewrite changed.

- **Review a paper**: open a PDF and a review file. Each finding is a card (Major, Minor,
  Suggestion) and its quote is highlighted on the page; click a card to jump to the
  passage, or a highlight to jump to the card. Proposed wording is shown as a word diff.
  Filter by type, dismiss what you have dealt with, view the review as one report, or copy
  it as Markdown (without dismissed findings) to hand back to an agent.
- **Compare versions**: open the old and the new PDF, and optionally the agent's rewrite
  log. Paperate computes the word diff of the two PDFs and marks it on the pages (After:
  added text green, changed text yellow, a red marker where text was removed; Before: the
  reverse). With a log, each change shows why it was made, and changes the agent did not
  report are flagged.

Files come from your computer (choose or drop them) or **from GitLab**: connect a project
once with a personal access token (`read_api` scope), then pick the branch, the PDF and its
versions from dropdowns that list every commit that changed it. Every dropdown also offers a
local file, e.g. to compare the last commit with a PDF you just built. Requests go from your
browser straight to GitLab; the token is sent nowhere else.

Reviews and rewrite logs use one JSON format, described for agents in
[REVIEW_FORMAT.md](REVIEW_FORMAT.md).

## Run

Needs Node.js 23.6 or later (it runs the TypeScript CLI directly) and pnpm.

```sh
pnpm install
pnpm dev            # http://localhost:5173: choose or drop the files
```

Or open files from the command line; the page reloads a file when it changes on disk, so
you can keep it open while an agent works:

```sh
pnpm paperate open main.pdf notes/review.review.json
pnpm paperate diff HEAD~1:main.pdf main.pdf notes/fix.rewrite.json   # <rev>:<path> reads from git
pnpm paperate check notes/review.review.json main.pdf                  # are all quotes in the PDF?
```

From another directory, e.g. the paper's repository, use `pnpm --dir ~/dev/paperate paperate …`;
paths and git revisions are resolved where you are. To call it as plain `paperate`, run
`pnpm link --global` here once.

## Examples

`examples/` holds the deep review of 2026-12-11 and the corrections log of the same day for
the RL and memory survey in `../msi-ws27-team5-rl-memory`, converted to this format:

```sh
pnpm paperate open ../msi-ws27-team5-rl-memory/main.pdf examples/deep-review-26-12-11.review.json
cd ../msi-ws27-team5-rl-memory
node ../paperate/bin/paperate.ts diff 72b606a:main.pdf 9aa4997:main.pdf ../paperate/examples/corrections-2026-12-11.rewrite.json
```

## How it works

- `src/textmodel.ts` turns the pdf.js text of every page into one string (lines joined,
  hyphenation undone) and keeps, for each character, the text item it came from.
- `src/anchor.ts` finds a quote by comparing letters and digits only, so line breaks,
  punctuation, citations and simple LaTeX do not matter; it falls back to matching the
  quote's start and end.
- `src/geometry.ts` turns a text range into rectangles, measured with the PDF's own fonts.
- `src/diff.ts` diffs two PDFs word by word (Myers, via `diff`).
- `src/reviewView.ts` and `src/diffView.ts` are the two screens; `bin/paperate.ts` is the CLI.

## Stored in your browser

Nothing is uploaded anywhere. The browser keeps, until you clear the site's data:

- the last six sessions with their files (Recent on the start screen), in IndexedDB;
- PDF versions downloaded from GitLab, cached by commit (the 40 most recently used);
- the GitLab project, the token (unless you untick "Remember the token on this device";
  "Forget token" removes it), and per project the branch, PDF, versions and review files
  last chosen; a newest-version choice follows new commits;
- the theme (system, light or dark; PDF pages dark or white in dark mode, from the
  half-circle button at the top right);
- the start screen's mode and source, zoom, panel width, filters, the Before/After side,
  "Read more", and the scroll position per document;
- dismissed findings, per review file.

## Deploy

The hosted version (https://paperate.glcywork.workers.dev) is the same app as `pnpm dev`:
files are opened by choosing or dropping them and stay in the browser. The command-line
`open`/`diff` sessions and file watching need the local dev server.

It is a Cloudflare Worker that only serves `dist/` (`wrangler.toml`, no script):

```sh
pnpm build && pnpm deploy          # needs `pnpm exec wrangler login` or CLOUDFLARE_API_TOKEN
```

- `.github/workflows/deploy.yml`: every push to `main` (or a manual run) type-checks, builds
  and runs `wrangler deploy`. Without the secrets it builds and skips the deploy.
- `.github/workflows/preview.yml`: every other branch uploads a version of the separate
  `paperate-preview` Worker under a per-branch preview alias; the URL is in the job summary.
  Skips while `CLOUDFLARE_API_TOKEN` is unset.

Repository secrets (Settings → Secrets and variables → Actions):

- `CLOUDFLARE_API_TOKEN`: account token with *Workers Scripts: Edit*.
- `CLOUDFLARE_ACCOUNT_ID`: the account id (dashboard sidebar).

The site is public at its workers.dev URL even though the repository is private. To restrict
it, put it behind Cloudflare Access (Zero Trust → Access → Applications).
