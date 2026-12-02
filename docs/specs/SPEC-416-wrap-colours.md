# SPEC-416: word wrap draws every line without its syntax colours

**Status:** Proposed 2026-12-02, built in the worktree `tmax.wt-416` on branch `issue-416` from origin/main `b39b75c2`. Issue: #416.

## The words of the user (the only decisions here)

1. "global-visual-line mode removes syntax highlighting in markdown-mode and possibly other modes" (a note of 2026-12-02).
2. "investigate" (the same note).
3. "complete issue 416 in its own tab with a descriptive name" (2026-12-02).

## 1. Goal

With word wrap on — `visual-line-mode`, `global-visual-line-mode`, and `auto-fill`, which rides along — every row of the buffer carries the syntax colours of the part of the buffer line it shows, exactly as the path without wrap does today. Nothing else about the wrapped render changes: where a row breaks, the cursor block, the wiki-link transform, the folds, the ghost line, and the path without wrap all stay as they are.

## 2. The defect (from the body of #416, checked on main)

With wrap on, the text of the buffer renders plain; the gutter and the status line keep their colours. It is the same for every language and for the buffer-local mode too.

| What | Where |
|---|---|
| The path without wrap reads `highlightSpans?.[lineNumber]` and colours the line (`applyHighlights` → `padAnsiToWidth`) | `src/frontend/render/buffer-lines.ts:621`, `:691`, `:717-756` |
| The path with wrap takes `highlightSpans` and gives them to one caller only: the wiki-link transform | `renderSingleWindowWrapped`, `src/frontend/render/buffer-lines.ts:818-963`; `:900` |
| Its rows are `wrapLine(displayLine, cw)` put through `fitToWidth` — with no span applied anywhere | `src/frontend/render/buffer-lines.ts:907`, `:947-948` |
| The spans the wiki transform maps onto the display text (`t.spans`) are computed and then DISCARDED: only `t.text` and `t.mapCol` are kept | `src/frontend/render/buffer-lines.ts:897-905` |
| Both paths are called from `renderBufferLines`, once for a single window and once per pane of a split | `src/frontend/render/buffer-lines.ts:968-1070` |
| `wordWrapActive` is true for the modes `visual-line` and `auto-fill`, buffer-local and global | `src/frontend/render/buffer-lines.ts:85` |
| The callers already compute spans under wrap (twice the height, for the wrapped rows) — the data reaches the door and is not used | `src/render/capture-frame.ts:40-60`, `src/client/tui-client.ts:108-131` |

Reproduced by the lead on 2026-12-02 with the compiled tmax on a private editor: a markdown file with the mode off has bold and theme colours in `tmax --capture`; after `(global-visual-line-mode t)` it has none.

## 3. The fix (the least change, in one place)

All in `src/frontend/render/buffer-lines.ts`. The line numbers are those of this branch (main's differ by the fix itself).

1. **Two helpers, beside `clampSpans` (`buffer-lines.ts:464-502`).**
   - `spansOfWrappedRow(spans, from, length)`: the spans of a display line cut to the string range `[from, from + length)` and moved to row-local indexes; a span that does not meet the range is dropped.
   - `shownCharsOf(raw, fitted, cw)`: how many leading characters of a wrapped row the row SHOWS. A row that fits shows all of itself. A clipped one shows up to its `...` marker, and a character unit wider than its row (#379), whose row `fitToWidth` makes empty, shows nothing.
2. **The display spans are kept (`buffer-lines.ts:937-951`).** They are the line's spans, or the spans the wiki transform mapped onto the display text when it changed the line — the same substitution the path without wrap makes. Before, the transform's `t.spans` were computed and dropped.
3. **Each row's start in the display line is recorded (`buffer-lines.ts:954-961`).** `wrapLine` returns rows that concatenate to the display line exactly, so the starts are the sums of the row lengths.
4. **The row is coloured where it is drawn (`buffer-lines.ts:998-1015`).** The row's text is `fitToWidth` as before. Its spans are cut by `spansOfWrappedRow` to `shownCharsOf`, and `applyHighlights` — the function the path without wrap uses — colours the padded row. So the padding of a row is never inside a span. Each span's `style` ends with a reset: a colour open at a row's end is closed there, and the next row opens its own remainder.
5. **The cursor block is painted as before**, on the coloured row (`renderWithBlockCursorAnsi`, which opens the active colour again after its own face).

The rule of `shownCharsOf` was found by the wide-unit test of C5 before any grader ran: the first version cut the spans to the row's whole string, and the blank row of a clipped unit came out painted in the span's colour.

No second renderer. No dependency. No change of how a line is wrapped: `wrapLine` and where it breaks are untouched, and the live proof shows the same rows from main's build and from the fix (`GRADE/416/evidence/COMPARE.md`).

## 4. Completion criteria (each is a test that fails before the fix)

- **C1 — a wrapped row carries the colours of the part of the line it shows.** With wrap on: a markdown heading, an inline code span and a link each show their span's codes on the row that shows them; a string, a comment and a keyword of a T-Lisp file do the same; a list item shows its colour on its wrapped row.
- **C2 — a span cut by the end of a row ends at that row and goes on at the next.** A span wider than the content width styles the text of the first row and the text of the second row; neither row styles the other's text, and the padding of neither row is styled.
- **C3 — a colour open at the end of a row is closed there and opened again on the next.** Every wrapped row ends balanced (each SGR the row opens is closed on that row); the gutter of the next row and the next row's plain text carry no code of the row before.
- **C4 — each pane of a split window keeps its own colours under wrap.** In a two-pane split of one wrapped buffer, both panes' rows carry the spans of the lines they show.
- **C5 — what exists stays.** The cursor block on its wrapped row (including under colours), the wiki-link transform (shorter display text, mapped cursor, its spans), the folds, the ghost line, a character unit wider than the row (#379), and the path without wrap: the existing suites pass unchanged (`test/unit/visual-line-mode.test.ts`, `render-wrap-boundary.test.ts`, `viewport-scroll-wrap.test.ts`, `serialize-wrap-window.test.ts`).
- **C6 — `tmax --capture-html` shows the same colours under wrap.** It uses the same renderer (`src/render/capture-frame.ts`); the HTML capture of a wrapped frame carries the theme colours the ANSI capture carries.

## 5. The proof

- Unit tests for C1–C5 in `test/unit/render-wrap-highlight.test.ts`, red on main's code before the fix (recorded in `GRADE/416/evidence/`).
- Recorded live evidence (the agent runs it; codex reads the logs): `tmax --capture` of a markdown file (heading, paragraph longer than the window, list with code spans, inline code, link) and a T-Lisp file, with the mode off, with `(global-visual-line-mode t)`, and with buffer-local `(visual-line-mode t)` on a second buffer; one `--capture-html` under wrap seen in a headless browser; colour codes counted by a script. Kept under `GRADE/416/evidence/`.
- Mutations: for each criterion, the class of wrong implementations is broken on purpose and a test must fail — kept under `GRADE/416/mutations/`.
- After grading round 1 (grade 9; no finding in the source, two in the tests) the two tests were strengthened, with no change to the source: the gutter test reads the gutter's CELLS (it cut four characters of the string before, and could not fail) and the fold test checks the dim face of the indicator (its title said "dim" and nothing checked it). Two mutations were added for them (`GRADE/416/mutations/results.log`: ten, all killed).
