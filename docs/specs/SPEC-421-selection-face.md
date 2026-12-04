# SPEC-421: the selected cells have a background of their own, under the tokens of the language

**Status:** Proposed 2026-12-05. A bug, filed by the lead on 2026-12-04 on a question of the user; the reproduction is the one of the issue. Issue: #421.

Every file and line of section 2 is from `main` at `bc11cf5d`.

## 1. Goal

In the three visual modes (line `V`, character `v`, block `C-v`) the selected cells have a background of their own, so that the user sees what the selection covers. A token of the language keeps its colour over that background (a selected string stays a coloured string), and the block cursor stays visible on it.

## 2. What happens today

### 2.1 The reproduction, measured

The keys of the issue in an editor of the test fixture, on the code of `main` (`GRADE/421/red-on-main.log`: the 26 tests of section 4, 26 fail, 0 pass). A T-Lisp file of five lines: `(defun one ()`, `  "two words")`, `;; three comment`, `x`, `z`.

- `V`, then `j`: the two first lines are selected. The row of each line is the row of an editor that never selected: on its text cells the only codes are those of its tokens. The one cell with a background is the cell of the cursor, `48;5;231`.
- `v`, `l`, `l`; `C-v`, `j`, `l`, `l`: the same. No code of any row changes with the selection.

The same keys on a real client in a pseudo-terminal of 110 by 30, with the binary of `bc11cf5d` (`GRADE/421/evidence/before/report.txt`, the script `GRADE/421/evidence/live-repro.ts`): after every key the screen of the client has 0 cells with the background of the selection and 1 with the block cursor; the picture through the daemon and its page the same. The selection is where the state says (after `V`, `j`: the mode `visual`, the selection lines 1 to 2, line mode) and nothing on the screen shows it.

### 2.2 The cause: two facts

**Fact 1 — no renderer can know the selection.** The selection lives in one place: a local variable of the factory of the visual operators, closed over by `session.visual` (`src/editor/api/visual-ops.ts:100-105`), and read through `session.visual.get()` (`:197-218`, and `Editor.getSelection()`, `src/editor/editor.ts:4270-4276`). It is on no model, no state of a frame and no wire. `renderBufferLines` (`src/frontend/render/buffer-lines.ts:1205`), which every renderer uses (the terminal client, `src/client/tui-client.ts:133`; the capture, `src/render/capture-frame.ts:70`), receives the state of a frame and knows the cursor and nothing of any selection.

**Fact 2 — a cell takes one style.** A row is styled span by span by `applyHighlights` (`:420-464`): each span claims, in the order of its start, the cells no span before it claimed, and a cell is drawn with the style of the span that claims it and no other. So a token with a colour and a background under it cannot both come from the list of spans. The faces of #423 go under the tokens by being cut around them (`mergeUnderSpans`, `src/render/flash-merge.ts:26-49`): what is under is drawn on the cells nothing else styles.

### 2.3 What the selection covers: the rule of the operators

The operators of the visual mode read the same selection (`visual-yank`, `:472-515`; `visual-delete`, `:376-399`). The start and the end are the anchor and the cursor, in either order; the line that comes first and the column that comes first are found each time:

| The mode | The lines | On each line |
|---|---|---|
| character | from the first line to the last | from the column of the anchor on the first line; every cell on a line between; to the column of the cursor on the last line, **that cell included** (`:405-409`, #232) |
| line | from the first line to the last | the whole line |
| block | from the first line to the last | from the smaller column to the larger, that cell included, where the line has a cell |

The block cursor is painted after the row is styled (`renderWithBlockCursorAnsi`, `:557-585`): the unit under the cursor is drawn in the face of the cursor and the codes that were in force are opened again after it (#335, #378, #379). That code does not change.

## 3. The rule

**The selected cells have a background of their own, UNDER the tokens of the language. A token keeps its colour and takes the background; the cursor block is painted over both.**

### 3.1 The selection rides the state of a frame

- `EditorState.visualSelection?: { mode, start, end }` (`src/core/contracts/editor.ts`): the selection as the editor holds it. It is present only while the mode is visual: `Editor.getEditorState()` attaches it when the mode of the model is `visual` (`src/editor/editor.ts:3600`, with `selectionForFrame`, `:169-177`), as a copy — the state never hands out the selection the editor keeps.
- A frame of the daemon (`frameToEditorState`, `src/server/server.ts:1021-1025`) carries the selection of the editor while **its own** mode is visual and while it shows the buffer the editor's selection is in (the current buffer of the editor). A frame keeps the mode it was left in: one that stayed in the visual mode carries no selection once the editor left that mode or went to another buffer.
- The wire: `editorStateToJson` writes it (`src/server/serialize.ts:279-282`), `jsonToEditorState` reads it back (`:446-447`), `SerializedEditorState` names it (`src/server/rpc/types.ts:217-218`).
- The client repaints on a change of the selection alone (`repaint-decision.ts:28-30, 53, 73`): `C-v` inside the character mode changes the selection and neither the cursor nor the mode.

No field of the model, no reducer, no field of a frame: a value of the session, read when the state is read. The editor holds ONE selection for all its frames, as the operators do.

### 3.2 One span under, for each line drawn

- (`src/frontend/render/buffer-lines.ts:430-451`): the cells of a line that the selection covers, by the table of section 2.3, as ONE span in the string indexes of the line — as the spans of the tokens are — with the background and a new mark, `HighlightSpan.under` (`src/core/contracts/editor.ts:68-72`). None when the selection covers no cell of the line.
- The span goes into the list of spans of the line (`withSelectionSpan`), so every way a row is made from a line carries it as it carries a token: the cut of a long row, the shift behind the `«` of a scrolled row, the cut of each wrapped row (SPEC-416), the map of the wiki transform. The renderer makes these spans: none is on the wire.
- `applyHighlights` (`:479-526`): a span under never claims a cell. Each piece of text — the piece of a token, or text with no token — is cut where a span under begins or ends, and each part takes the background of the first span under that holds it (by the order of the sort). The background goes UNDER the style of the token: the token keeps its colour, its weight and its dim. **A token or a face that has a background of its own keeps it** on its cells.
- Only the focused pane, on the buffer the editor shows, receives the selection (`renderBufferLines`, `:1382-1386`): a pane is drawn from the buffer IT shows, and the selection is the editor's. Whether a pane shows that buffer is asked by NAME when the window carries the name of its buffer (a window on the wire does), and by the buffer object otherwise.
- The cursor block is painted after, by the code of today.

So, on a selected row: a cell with no token has the background alone; a cell of a token has the colour of the token and the background; the cell of the cursor has the face of the cursor, and the cells after it what they would have had.

### 3.3 What has no background

The gutter; the padding of a row (the cells right of the text of its line); a line hidden by a fold (it is not drawn); a row of a buffer that is not the one the editor shows; a pane without the focus. The marker `«` of a scrolled row has none, and the text behind it has it. The three dots of a cut row have it when the selection reaches the cut: they are part of the row the line is drawn as.

A tab of a selected line is written as it is, inside the run with the background: the editor does not expand it and does not know the tab stops of the terminal. Whether the cells the terminal skips over it take the background is the terminal's (not seen in a terminal by this tab).

## 4. Completion Criteria

Each numbered, each with tests in `test/unit/selection-face-421.test.ts` unless said. A row of the tests is read cell by cell, next to the same row of an editor that never selected: a selected cell has the codes it had and `48;2;62;68;81`; any other cell has what it had.

- **V-1 — the reproduction, on the real path.** A real client in a pseudo-terminal of 80 by 24, on a daemon of this process and a private socket, a T-Lisp file. `V`: every cell of line 1 has the background, the cell of the cursor (line 1, column 1) the block. `j`: the cells of lines 1 and 2 have it, the block on line 2, column 1; line 3 has none. `Escape`: no line has it. `k`, `v`, `l`, `l`: columns 1 and 2 of line 1 have the background and the block is on column 3. `Escape`, `C-v`, `j`, `l`: columns 3 and 4 of lines 1 and 2 have the background and the block is on line 2, column 4. `Escape`: none. Through the daemon, after `V` and `j`: the mode is `visual` and the selection is lines 1 to 2, line mode.
- **V-2 — the three modes in an editor, by the capture.** The keys on the five lines of section 2.1; the selection on the state is asserted as the operators see it, then the rows. Line mode (`V`, `j`): lines 1 and 2 whole, the cursor on the first cell of line 2; lines 3 to 5 nothing. Character mode: forward (`v`, `l`, `l`: cells 1 to 3 of line 1, the cursor on the third); backwards (the cursor left of the anchor: `v` at column 6, `h`, `h`); over two lines (`v` at column 5, `j`, `l`: line 1 from column 5 to its end, line 2 to the cursor at column 6); over three lines (the line between, whole); the cursor one past the end of a line of one cell (that cell has the background; the block sits on the padding after it, the rule 3 of #379). Block mode (`C-v` at column 4, `j`, `l`, `l`: columns 4 to 6 on both lines); a block over a line with no cell in its columns (that line shows no background).
- **V-3 — a token keeps its colour and takes the background, in both renderers.** Line mode: the keyword is bold and coloured over the background, the string coloured over it, in the capture and in the row the terminal client writes. The page of a capture draws the string in its colour on `rgb(62,68,81)`.
- **V-4 — the cursor block stays visible on the selection.** The cursor inside a selected string: its cell has the codes of the string, the background, and the two codes of the block after them (on the row of the terminal client, whole); the cells on each side keep the colour of the string. The cursor on a wide character inside the selection: the block paints the whole unit.
- **V-5 — the selection is gone with the mode.** After `Escape` and after the yank of the selection: the editor is in the normal mode, its state carries no selection, and no row has the background. The state carries a selection in the visual mode only. The editor leaves the visual mode by the update every command sends, with no command around it: the editor still holds a selection, the state carries none, and no row has the background.
- **V-6 — the ways a row is drawn.** A wrapped line, in line mode (each of its rows) and in character mode (the last cell of the text of a row, and the block on the first cell of the next). A cut row (what the row shows, the three dots included, and no cell of the padding). A scrolled row (the marker has nothing; the cells behind it have the background; the block one cell right of the marker; the lines below and the line too short for the scroll have nothing). Two panes on one buffer object: the focused pane has the background, the other has none. Two panes as the wire carries them (a buffer object of its own for each, the names telling which is which): the focused pane that carries the name of the buffer of the editor has the background; a pane of another name has none, with the focus or without; a pane without a name is asked by its buffer object. A tab inside a selected line: the editor writes the tab as it is, in the run with the background. The gutter of line numbers and the padding of a row never have it. A face with a weight alone and a flash with a colour alone keep what they have and take the background; a span with a background of its own keeps it on its cells.
- **V-7 — the wire.** The selection is on the wire and comes back whole. The selection on the state is a copy. A change of the selection alone asks the client for a frame. A frame of the daemon: in the normal mode it carries none while the editor holds one; with `V` it carries the selection of the line of its cursor; with `j` the selection grows with the cursor; its capture draws the background on the text and not on the gutter; a second frame opens with the state of the editor; when the editor goes to another buffer, the frame left on the first buffer carries none while the state of the editor still carries a selection; when the editor leaves the visual mode by a primitive, the frame keeps the visual mode and carries none.
- **V-8 — the live proof, recorded.** The steps of V-1 with the keys written to the terminal of a real client (110 by 30, the size of the reproduction of the issue) on a private daemon: the state read through the daemon after each step, the codes of the screen of the client cell by cell, and a picture through the daemon (`tmax --capture` and `tmax --capture-html --size 110x30 --tab-bar`). Before (the binary of `bc11cf5d`) and after (the binary of this change), in `GRADE/421/evidence/before/` and `GRADE/421/evidence/after/`. Measured (`report.txt` of each; a cell of the text of each line: `S` the background of the selection, `C` the block cursor, `.` neither):

| The keys | The state through the daemon | Before | After |
|---|---|---|---|
| `V` | the visual mode, line mode, line 1 | `(defun one ()` C............ | CSSSSSSSSSSSS |
| `j` | line mode, lines 1 to 2 | line 1 ............. ; line 2 C............. | line 1 SSSSSSSSSSSSS ; line 2 CSSSSSSSSSSSSS |
| `Escape` | the normal mode | no cell | no cell |
| `k`, `v`, `l`, `l` | character mode, columns 1 to 3 of line 1 | ..C.......... | SSC.......... |
| `Escape`, `C-v`, `j`, `l` | block mode, lines 1 and 2, columns 3 and 4 | line 1 ............. ; line 2 ...C.......... | line 1 ..SS......... ; line 2 ..SC.......... |
| `Escape` | the normal mode | no cell | no cell |

After, the lines 3 to 5 have no background at every step, as before. After `V`, `j`: the 11 coloured cells of line 1 and the 12 coloured cells of line 2 have the colour of their token AND the background (the string `"two words"` in `38;2;152;195;121` on `48;2;62;68;81`); the picture through the daemon (`3-V-j.ansi.txt`) and its page (`3-V-j.html`: `color:rgb(152,195,121)` on `background:rgb(62,68,81)`) show the same runs.

The binary before is built from the source of `bc11cf5d` put back in this worktree for the build (`GRADE/421/build-main.log`; the tree clean after it); its page names the commit `cf3ef68d`, because the stamp of a build is the name of `HEAD`. The binary after is `dist/tmax` of `cf3ef68d` (`GRADE/421/build-branch.log`).
- **V-9 — the gates.** The typecheck of the four projects; the tests of the branch; the attack on the tests by mutation; the test files that read what the change touches; the full unit suite and the sweep once, on the final code, clean against the known failures.

## 5. PROPOSALS to the user (each one can be changed)

Nobody has decided these. They are built as they stand so that the issue can close; each is one constant or one rule, and the user can say otherwise.

1. **The colour: `#3e4451`** (`SELECTION_BG`, `src/frontend/render/buffer-lines.ts:422`), a grey-blue one step lighter than the background of the page of a capture (`#282c34`). The editor does not know the background of the terminal, so it is a fixed colour and not a named colour of a theme. It must be seen in a terminal by the user.
2. **The line mode covers the cells of the text of each line, not the padding to the edge of the window** (vim's rule; in Emacs the region reaches the edge on a terminal).
3. **A token or a face that has a background of its own keeps it** over the selection. In vim the selection wins over the tokens.
4. **The three dots of a cut row take the background** when the selection reaches the cut.
5. **A frame shows the selection while its own mode is visual and it shows the buffer of the editor.**

## 6. What this spec does not change

- The operators of the visual mode, the keys, the ranges of section 2.3: the renderer reads the selection; it decides nothing.
- The cursor block: its code, its face and its rule are those of #378 and #379. One of their effects shows on a selected row: when the cursor is one past the end of a line, the block sits on a blank of the padding, which has no background (the line has it up to its last cell).
- The faces of #423 (`mergeUnderSpans`): a face is still cut around the tokens. A face that owns a cell takes the background under it when its style has no background (a bold title is bold on the background), and keeps its own background when it has one — the rule of every span (V-6, the row of a face and a flash).
- The flash of the goggles (#231): a flash span claims its cells as before; the same rule gives it the background under a style with no background (V-6).
- A pane on the wire carries the name of its buffer and an EMPTY buffer (`src/server/serialize.ts`): in a real client that shows several panes no pane shows its text, and so neither the tokens of its buffer nor the selection are drawn there. This was so before the change (the tokens by the same comparison of objects, `buffer-lines.ts:1380`; #420 named it for the popup of a capture). Not of this issue; named for the lead.
- A tab inside a line: the rows keep it as it is, for the tokens and for the cursor block as for the selection. Whether the editor should draw a tab as blanks is a question for the user; not of this issue.
- #422 (the search matches have no colour) and the region of T-Lisp (RFC-052, 6.7): not of this issue. The span under of this change is a way for them, not a decision.
- A row of the capture whose cursor is on its FIRST cell: the capture cuts every row to the width of the frame with `Bun.sliceAnsi`, which may drop or keep any of the codes that were in force before the block on that cell (measured, `GRADE/421/probe-2.log`: three codes before the first cell, the first dropped; a row with the block on a dim comment keeps the dim and drops the colour and the background). The block keeps its own two codes, which give the cell its face. This was so before the change — the dropped code was the colour of the token under the cursor — and the terminal client, which cuts nothing, shows every code. Not of this issue; named for the lead.
- `comment-ops.ts:147` reads the selection from another holder (`access.getModel().session.visual.selection`) than the operators write (`session.visual` of the editor). Seen while the hops were read; not of this issue; not touched.

## 7. Open

- The five proposals of section 5: the colour first.
