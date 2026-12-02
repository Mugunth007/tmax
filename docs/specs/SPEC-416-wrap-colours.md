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

In `renderSingleWindowWrapped`, at the one loop where a wrapped row is drawn (`buffer-lines.ts:940-956`):

1. Keep the display spans: start from `highlightSpans?.[logicalLine]`, and when the wiki transform changed the line, take the spans it mapped onto the display text (`t.spans`) — the same substitution the path without wrap makes at `:696-706`.
2. Record, for each wrapped row, the string index in the display line where it starts. `wrapLine` returns rows that concatenate exactly to the display line (it slices successive prefixes), so the offsets are cumulative row lengths.
3. For each row, cut the display spans to the columns the row shows (the row's string range, shifted to row-local indexes) and colour the row with `applyHighlights` — the same function the path without wrap uses at `:743` and `:752`. A span cut by the row's end ends there; the next row applies its own remainder, freshly opened and closed by `style` — one row's colour never runs into the next.
4. Pad the coloured row to the content width after the spans (`padAnsiToWidth`), then render the cursor block as today (`renderWithBlockCursorAnsi`, which re-emits the active SGR after its own face).

No second renderer. No dependency. No change of how a line is wrapped: `wrapLine` and where it breaks stay untouched.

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
