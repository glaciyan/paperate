# Paperate review format, version 1

A review is one JSON file next to the paper. Agents write it, Paperate shows it next to the
PDF and highlights each finding's quote. The same file type also records a rewrite: the
changes an agent made, with the reason for each. Paperate then checks the log against the
actual difference between the old and the new PDF.

- Name reviews `*.review.json` and rewrite logs `*.rewrite.json`.
- JSON Schema: [`schema/paperate-review.schema.json`](schema/paperate-review.schema.json).
- Check a file before handing it over: `paperate check review.json paper.pdf`. It lists every
  quote as found (✓), found approximately (≈) or not found (✗), and exits non-zero on ✗.
- Worked examples: [`examples/deep-review-26-12-11.review.json`](examples/deep-review-26-12-11.review.json)
  and [`examples/corrections-2026-12-11.rewrite.json`](examples/corrections-2026-12-11.rewrite.json).

## A review

```json
{
  "format": "paperate-review",
  "version": 1,
  "title": "Expert review, RL focus",
  "paper": { "title": "Reinforcement Learning and Memory for VLA Models", "file": "../main.pdf", "revision": "9aa4997" },
  "reviewer": { "name": "RL expert agent", "model": "Claude Opus 5.5" },
  "created": "2026-12-11",
  "summary": "Two or three sentences on what the paper does and how well.",
  "strengths": ["One strength per item."],
  "weaknesses": ["One weakness per item."],
  "findings": [
    {
      "id": "F01",
      "severity": "major",
      "title": "Overgeneralization that all surveyed VLAs predict action chunks",
      "body": "This is inaccurate for **VLA-RL** [5], which predicts single-step actions. Qualify the statement.",
      "section": "II. Background",
      "category": "accuracy",
      "anchors": [
        { "quote": "The surveyed VLAs couple a pre-trained vision-language backbone with an action output that predicts action chunks", "page": 1 }
      ],
      "suggestion": {
        "replacement": "Most surveyed VLAs couple a pre-trained vision-language backbone with an action output that predicts action chunks"
      }
    }
  ]
}
```

| Field | Required | Meaning |
|---|---|---|
| `format`, `version` | yes | Always `"paperate-review"` and `1`. |
| `title` | no | Title of the review. |
| `paper` | no | `title`, `file` (path of the PDF relative to this file; `paperate check` uses it when no PDF is given) and `revision` (e.g. the git commit reviewed). |
| `reviewer` | no | `name` and `model`. |
| `created` | no | `YYYY-MM-DD`. |
| `summary` | no | Markdown. Shown in the Summary card. |
| `strengths`, `weaknesses` | no | Lists of Markdown strings, shown under "Read more". |
| `findings` | for a review | See below. Order does not matter; Paperate sorts by position in the paper. |
| `changes` | for a rewrite log | See [A rewrite log](#a-rewrite-log). |

### Findings

| Field | Required | Meaning |
|---|---|---|
| `id` | yes | Unique in the file: `F01`, `R-M1`, … Dismissals and rewrite logs refer to it. |
| `severity` | yes | `major`, `minor` or `suggestion` (below). |
| `title` | yes | The problem in one line, stated as a claim: "Table I omits resets for RL Token", not "Table I". |
| `body` | yes | Markdown: why it is a problem, the evidence (quote the source, give its locator), what to do. |
| `anchors` | no | Where in the paper: a list of `{ "quote", "page" }`. Several anchors for a problem in several places; none for a finding about the whole paper. |
| `suggestion` | no | Proposed text: `{ "original", "replacement" }`. `original` defaults to the first anchor's quote; an empty `replacement` proposes a deletion. Shown as a word diff. |
| `section` | no | Section of the paper, e.g. `"IV-B. Offline RL on Recorded Data"`. |
| `category` | no | Free tag: `accuracy`, `consistency`, `evidence`, `method`, `clarity`, `related work`, `style`, … |

### Severity

- **major**: wrong, unsupported or self-contradictory, and it affects a claim, a number or a
  conclusion; also a missing piece of method or evidence that a reader needs to trust a claim.
  Must be fixed. (What some reviews call *critical* or *fatal* is also `major`.)
- **minor**: a local error that changes no conclusion: a typo, an undefined acronym or
  symbol, a small inconsistency between text and table, a non-sequitur in one sentence.
- **suggestion**: optional: added context or related work, a clearer structure, a better
  example. The paper is correct without it.

### Quotes

Paperate finds each quote in the PDF's text and highlights it.

- Copy the quote from the paper as it reads in the PDF, e.g. from `pdftotext -layout paper.pdf -`.
  A sentence or clause of at least about six words is unique; a lone word or number is not.
- Matching ignores case, line breaks, hyphenation, punctuation, ligatures, numeric citations
  (`[2]`, `[1, Fig. 3]`) and simple LaTeX, so a quote copied from the `.tex` source also works:
  `$\pi_{0.6}$` matches "π0.6", `\cite{…}`, `\mbox{…}` and `~` are ignored.
- Use `...` (or `…`) to skip text inside a long passage: `"The likelihood of such a chunk ... do not apply off the shelf"`.
- Give `page` (1-based, as in the PDF viewer). It decides between repeated text and is shown when a quote is not found.
- Small differences in the middle of a quote still match approximately (≈). A quote that is
  not found shows a warning on its card; the finding is still listed.

### Markdown

`body`, `summary`, `strengths`, `weaknesses` and `reason` support paragraphs, `-` and `1.` lists,
`>` quotes, `**bold**`, `*italic*`, `` `code` ``, `[links](https://…)`, `$inline math$` and
`$$display math$$` (KaTeX). HTML is shown as text.

## A rewrite log

An agent that edits the paper writes what it changed, one entry per edit:

```json
{
  "format": "paperate-review",
  "version": 1,
  "title": "Corrections after the expert reviews of 2026-12-11",
  "paper": { "file": "../main.pdf", "revision": "72b606a → 9aa4997" },
  "summary": "Applies only the accepted Major findings.",
  "changes": [
    {
      "id": "C1",
      "title": "Abstract names the RL categories as in Sec. III",
      "addresses": ["R-M1"],
      "file": "sections/00_abstract.tex",
      "section": "Abstract",
      "original": "The RL categories distinguish simulation, offline updates on recorded robot experience, and online learning with a small network around a frozen VLA.",
      "replacement": "The RL categories distinguish online RL in simulation, offline RL on recorded robot data, and online RL on the real robot.",
      "reason": "The abstract now uses the category names from Sec. III."
    }
  ]
}
```

| Field | Required | Meaning |
|---|---|---|
| `id`, `title` | yes | As for findings. |
| `original` | yes | Text before the edit, as in the old PDF. `""` for an insertion. |
| `replacement` | yes | Text after the edit, as in the new PDF. `""` for a deletion. |
| `reason` | no | Markdown: why, with the source. |
| `addresses` | no | Ids of the findings this edit fixes. |
| `file`, `section`, `page` | no | Where the edit is; `page` is in the new PDF. |

Each changed sentence is one entry; text in LaTeX comments or files that do not reach the PDF
can be logged but will not appear in the PDF diff. In *Compare versions*, Paperate computes the
word diff between the two PDFs itself and marks each difference as explained by a log entry or
**not in the log**, and each log entry it cannot find in the diff as **not found**. An agent that
changed more than it reported, or reported more than it changed, shows up there.

## Prompt for a review agent

> Review the paper `<paper.pdf>` (source in `<dir>`). Write the review as JSON in the Paperate
> review format, version 1, to `<notes/name.review.json>`; the format is described in
> `<path>/paperate/REVIEW_FORMAT.md` and `schema/paperate-review.schema.json`.
>
> - One finding per problem, with `severity` `major`, `minor` or `suggestion` as defined there,
>   a one-line `title` that states the problem, and a `body` with the evidence and what to do.
> - Anchor every finding that concerns a passage with a quote copied from the PDF text
>   (`pdftotext -layout <paper.pdf> -`), at least six words, with its 1-based `page`.
> - Where you propose wording, put it in `suggestion.replacement`.
> - Fill `summary`, `strengths` and `weaknesses`, and set `paper.file` and `paper.revision`.
> - Finally run `paperate check <review.json> <paper.pdf>` and fix every quote marked ✗.

## Prompt for a rewrite agent

> Apply the accepted findings of `<review.json>` to the paper. For every edit that reaches the
> PDF, add an entry to `<notes/name.rewrite.json>` (Paperate review format, `changes`): the old
> and the new text as they read in the PDF, the `reason`, and in `addresses` the ids of the
> findings it fixes. Do not change anything you do not log. Rebuild the PDF, then run
> `paperate check <rewrite.json> <new.pdf>`.

The person then opens `paperate diff <old.pdf> <new.pdf> <rewrite.json>` (`HEAD~1:main.pdf`
reads the old PDF from git) to see every change on the page.
