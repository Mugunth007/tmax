# SPEC-417: a table wider than the window wraps after the same cell on every row

**Status:** Proposed 2026-12-02, built in the worktree `tmax.wt-416` on branch `issue-417` from main `fca116ec`. Issue: #417.

## The words of the user (the only decisions here)

1. "global-visual-line mode removes syntax highlighting in markdown-mode and possibly other modes" and, under it, "table construction also breaks" (a note of 2026-12-02).
2. "use the daemon to create large wide tables in my 'tmax-demo' buffer to see the result" (2026-12-02). The lead did it on the demo editor and filed #417 with the captures.
3. How a wide table row wraps: "Same cells for all rows", chosen on 2026-12-02 through a question with options. Every row of one table wraps after the same cell, so that the wrapped part lines up under the part above it. A row wraps only at a cell edge, never inside a cell.
4. Who builds it: "Same tab, after #416".

## 1. Goal

With word wrap on, a pipe table wider than the window is still a table on the screen: the header, the delimiter row and every data row break after the same cell, so the pipes of one row line up with the pipes of the next, in the part shown first and in every wrapped part.

## 2. The defect (from the body of #417, checked by the lead on the demo editor)

Each line breaks on its own, at its own last space before the edge (`wrapLine`, main's `src/frontend/render/buffer-lines.ts:821-856`). It knows nothing of the line above it. So the header breaks after `Col 6`, the delimiter row in the middle of a cell (it has no space there), and a data row after `r1c5-xxxxx |`: three different columns, and the pipes no longer line up.

## 3. Definitions (the tab's proposal; the rule itself is word 3)

- **A table row** is what `markdown-table-row-p` (`src/tlisp/core/commands/markdown/tables.tlisp:24-30`) calls one: a line whose trimmed text is longer than two characters, begins with `|`, ends with `|`, and has more than the two edge pieces when split on `|`. The renderer has the same test in TypeScript (`isPipeTableRow`); it is textual and does not know the major mode.
- **One table** is a run of contiguous buffer lines that are table rows, as long as it can be. A line that begins with a pipe and is no table row (no closing pipe, or only the two edge pieces) is not a table row: it wraps as any other line, and it ends the table on both sides of it.
- **A cell edge** is a pipe that separates two cells. A row breaks BEFORE that pipe: the row above the break ends with the whitespace of its last cell, and the next row begins with the pipe (`| Col 7      | Col 8      |`). This is where the word wrap of today breaks a row that has spaces; what changes is that every row of the table breaks there, at the same cell.
- **The break cells** of a table at a content width are the cells k1 < k2 < … chosen so. From a first cell p (cell 1 at first, then the cell after the last break), take the largest endpoint k for which EVERY row of the table that has a cell p shows its whole piece within the content width. A row's piece begins at index 0 of the line (its leading spaces and its first pipe) or, on a later wrapped row, at the pipe before cell p; it ends before the pipe that opens the next cell, and, when it holds the row's last cell, at the END OF THE LINE: the closing pipe and whatever follows it are part of the piece, because they are drawn with it. Then p becomes k + 1, and the same is chosen again, until no row has a cell left. If even the endpoint p does not fit (a cell wider than the content width), the count moves on by one cell all the same, and that piece is cut as any text is (section 6). A row breaks before the pipe that opens cell k + 1, and only when it has that cell: a row never breaks after its last cell.
  - Grading round 1 found this definition incomplete: the measure left the closing pipe out, so a row whose closing pipe did not fit (`| a | bbb|` at a content width of 9) got no break and was cut inside its second cell. The piece is measured whole now: the closing pipe, the spaces after it, and the spaces before the first pipe count.

## 4. The fix (the least change: `wrapLine` and its callers)

- **`wrapLine(rawLine, width, breaks?)`** (after the helpers, `buffer-lines.ts:977`) takes a third argument: the string indexes of the table's break pipes in this line. With breaks, the line is cut at them; the rows concatenate to the line exactly, as before. A table whose rows all fit the width is one row per line, as before; a row that would fit the width whole but sits in a wider table is cut with its table, after the same cells. A piece wider than the content width (the limit of section 6) is cut as `wrapLine` cuts any text, and keeps every character.
- **One function computes the break cells of a table** (`tableWrapBreaks`): the pipes of every row and the content width go in, the break indexes of every row come out (section 3).
- **One context gives every caller the same answer** (`makeTableWrap`): it finds the table of a line (the contiguous rows), computes its breaks once and remembers them for the lines of the table. Every place that calls `wrapLine` asks it: the renderer (`renderSingleWindowWrapped`), the row counter (`makeRowsOfDisplay`, used by the top advance of #321), the default row counter of `advanceWrappedTop`, and the two cursor helpers (`getWrappedCursorRow`, `getWrappedCursorColumn`). One wrap for all of them: the rows the cursor is placed on are the rows the renderer draws. The display line of the wiki-link transform gets the breaks mapped onto it as the cursor column is.
- No second renderer. No dependency. A line that is no table row wraps exactly as today. Every table row is wrapped by its cells, a table of one row included.

## 5. Completion criteria (each is a test that fails before the fix)

- **C1 — same cell for the whole table.** In a pipe table wider than the content width, the header, the delimiter row and every data row break after the same cell: each row's first wrapped row ends with its cell k1, and each next row begins with the pipe of cell k1 + 1. In a table whose cells are equally wide, the pipes of the wrapped rows stand in the same columns as the pipes of the rows above them.
- **C2 — never inside a cell.** No row of a table breaks inside a cell: the delimiter row (which has no space in a cell) and a row with no space in a cell break at a pipe, like the others.
- **C3 — any number of wrapped rows.** The break cells are the same for every row over two and more wrapped rows: a table of 30 columns in a content width of 76 and of 36 breaks after the same cells on every row, on every wrapped row.
- **C4 — outside a table nothing changes.** A line that is no table row breaks where it breaks today: a paragraph, a long path without spaces, a line that begins with a pipe and is no table row. A table of one row is a table: its row breaks at its cells too (today it can break in the whitespace after a cell's pipe, and its last row can be a lone `|`).
- **C5 — what exists stays.** The gutter, the cursor block on its wrapped row (the hardware cursor and the block on the same cell, on a wrapped table row too), the folds, the ghost line, a character unit wider than the row (#379), the wiki-link transform, and the colours under wrap (#416): the suites that hold them pass unchanged (`render-wrap-boundary`, `render-wide-ansi`, `render-ghost-text`, `render-block-cursor`, `wiki-link-display`, `visual-line-mode`, `viewport-scroll-wrap`, `serialize-wrap-window`, `render-wrap-highlight`), and a table row keeps its colours on each wrapped row.
- **C6 — a table that fits is drawn as today.** No row of the table wider than the content width: every row is one row, as without the rule.

## 6. What the rule cannot hold for, and what is left open

- **A piece that cannot fit.** A row's piece is measured whole (section 3): its first pipe, the spaces before it, and, when it holds the row's last cell, the closing pipe and the spaces after it. When even a piece of ONE cell is wider than the content width, there is no cell edge to break at. That piece is cut inside, as `wrapLine` cuts any text (which prefers the last space before the edge: a wide cell whose text begins after its pipe and a space can leave that pipe alone on a row), and every character of it stays on the screen. The other rows of the table keep their cell edges, and the count of cells moves on by one. This is the one case where a row breaks inside a cell. It is stated here, not decided: a cell wider than the window cannot be shown whole under wrap. The editor pads every cell of a column to its widest text, so when a column is wider than the window, a SHORT cell of it is its text followed by a run of spaces longer than the window: cut as any text is cut, that run can leave a row of spaces after the cell (seen live: the header of a table whose `Note` column holds a long text draws `| Name | Value`, `| Note`, a row of spaces, `| Flag |`). To take that row away, the place of a row in its line would have to be kept apart from the lengths of the rows before it, which the cursor mapping of #328 and #379 stands on; it is not done here.
- **A pipe row inside a fenced code block** passes the test of a table row, so it is wrapped as one. The wrap does not read the fence.
- **The test is textual and does not know the major mode**: a pipe row in any buffer is wrapped by cells.
- **Typing inside a wide table under wrap and the table align (`, t`) under wrap** (#417, "Not checked") are not in this spec.

## 7. The proof

- Unit tests for C1 to C6 in `test/unit/render-table-wrap.test.ts`, red on main's code before the fix (recorded under `GRADE/417/evidence/`).
- Recorded live evidence: the tables of the demo buffer (`/tmp/tmax-demo-editor/wide-tables.md`, its text copied into a private folder; the socket of the demo editor is never opened), in a window of 80 columns and in one of 40, with wrap on and off, `--capture` and one `--capture-html`, on a private editor with the build of this worktree.
- Mutations: each way the code can be wrong is made on purpose and a test must fail — under `GRADE/417/mutations/`.
