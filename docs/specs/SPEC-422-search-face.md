# SPEC-422: the matches of a search have a background of their own, under the tokens of the language

**Status:** Proposed 2026-12-05. A bug, filed by the lead on 2026-12-04 on a question of the user. Issue: #422.

Every file and line of section 2 is from `main` at `0756d405`.

## 1. Goal

While a search holds matches, every match on the screen has a background of its own, under the tokens of the language, in the terminal client and in the pictures through the daemon. The match the cursor is on has a second background. The backgrounds go when the matches go.

## 2. What happens today

### 2.1 The reproduction, as the issue writes it

The issue says: press `/`, type `defun`, press Enter; the cursor is on a match and no match has a background. On the code of `main` the first two steps do not do that, and they did not on `036f23ec` either (the binary the issue names: the two files of the search are the same). Measured on a real client in a pseudo-terminal of 80 by 24, with a private socket, a private temp folder and a private home (`GRADE/422/probe-3.log`, `probe-3c.log`, `probe-3d.log`), and in an editor of the fixture (`probe-1.log`):

| The keys | What happens |
|---|---|
| `/` | `isearch-forward` runs: the search starts and the status line says `I-search: `. The mode stays `normal`; the editor holds no match. |
| `d`, `e`, `f`, `u`, `n` | The letters are keys of the normal mode: `d` opens the delete operator (`d operator` on the status line). No letter reaches the search. |
| Enter, then `n` | `[TL4001] No previous search pattern`. The cursor has not moved. |

`M-x` `isearch` and Enter starts `isearch-backward` the same way, and the letters after it go to the normal mode too. The cause is one line of the search: `isearch-forward` starts the search and calls `minibuffer-set` (`src/tlisp/core/commands/isearch.tlisp:5-9`), which sets the text of the command line and no mode (`src/editor/editor.ts:1498-1509`); `isearch-update` (`isearch.tlisp:11-14`), which would feed a letter to the search, is called by nothing in `src/`. The playbook of the sweep says it itself: "typing the pattern via keys (/the<Enter>) does not work end-to-end yet. That is a real Phase 1.D gap" (`tmax-use/playbooks/eval-20-vim-search.yaml:16-20`, SPEC-044).

So no key of the editor puts a match on the model today. The matches come only from the primitives, which the playbook and the tests drive: `search-incremental-start`, then `search-incremental-update` a character at a time.

The reproduction, measured with the binary of `0756d405` on a real client in a pseudo-terminal of 110 by 30, the search run as section 4, S-8 runs it (`GRADE/422/evidence/before/report.txt`): the cursor goes to the matches (after `d` it is on line 1, column 2; it stays there to the end of the pattern), and after every step the screen of the client has no cell with a background but the block cursor; the wire carries no `searchMatches`; the picture through the daemon and its page have none.

### 2.2 The cause of the missing colour: two facts

**Fact 1 — the matches are held and never sent.** The search puts its matches on the model (`src/editor/api/search-ops.ts:764-780`, by `SetSearchMatches`, `src/editor/functional/update.ts:131-132`; the field `src/editor/functional/model.ts:128`). The state of the editor carries them (`src/core/contracts/editor.ts:305`). The wire does not: `searchMatches` is in no file under `src/server/` on `main` — not in `editorStateToJson`, not in `jsonToEditorState`, not in the state of a frame. So the terminal client never receives them. (The issue says they are "sent to a client" by `workspace.ts:156` and `editor.ts:281`: the first is the record of a workspace, the second the type of the state; neither reaches a client.)

**Fact 2 — no renderer reads them.** The name is in no file under `src/frontend/render/` and not in `src/render/capture-frame.ts`. Even the capture, which receives the state of the editor with its matches, draws none.

The way to draw a background under a token exists since #421: a span marked `under` (`HighlightSpan.under`) gives its background to every cell of its range, under the style of the token that owns the cell (`applyHighlights`, `src/frontend/render/buffer-lines.ts:479-526`).

### 2.3 When the matches come and go

| The primitive | The matches on the model |
|---|---|
| `search-incremental-start` (`:721-732`) | `[]` |
| `search-incremental-update` (`:738-791`) and `search-incremental-backspace` (`:797-850`) | every occurrence of the pattern in the buffer, a range on one line for each; `[]` when the pattern is empty or finds nothing. The cursor goes to the first match at or after the origin; it stays where it was when nothing is found. |
| `search-set-highlight-ranges` (`:690-715`) | the ranges it is given |
| `search-incremental-finish` (`:856-865`), `search-incremental-cancel` (`:871-881`), `search-clear-highlights` (`:457-472`) | `[]` |

The search ends with the matches: after Enter no match is held, and nothing is left to colour.

## 3. The rule

**While the model holds matches, every match on a row drawn has a background of its own, UNDER the tokens of the language. The match whose first cell is the cell of the cursor has a second background.**

### 3.1 The change

- The renderer: the spans under of a line are those of the selection of the visual mode (SPEC-421) and those of the matches of the search, made by one function, `underSpansOf` (`src/frontend/render/buffer-lines.ts:467-509`). A match gives one span, from its first column to its last, in the string indexes of the line, marked `under`; the row cuts it to the text it shows (a cut row, a scrolled row, a wrapped row), as it does a token. The matches are grouped by their line once per render: a row asks for its own line only.
- **The match the cursor is on takes its whole range, over any other match and over the selection.** The search finds matches that overlap (`aaa` in `aaaa`, at columns 0 and 1), and a cell takes the first span under that holds it; so every other span under is cut around that match (`:486-506`), as the faces are cut around the tokens. Several ranges that start at the cursor are together the match the cursor is on.
- The colours (`:456-457`): a match `#3e4451`, the colour of the selection; the match the cursor is on `#4b5263`, one step lighter.
- A match lies on one line: a range that runs from one line to another is drawn on neither (the search makes none).
- **The matches are cells of the buffer the search ran on, and of no other.** That buffer itself — the object, never its name: two buffers of two workspaces can carry one name — is kept on the model with them (`searchMatchesBuffer`, `src/editor/functional/model.ts:131`; written by `SetSearchMatches`, `src/editor/functional/update.ts:132-133`, and by the adapter of an external state, `model.ts:338`). The state of the editor carries the matches only while it shows that buffer (`modelToEditorState`, `model.ts:284-288`), and a model that shows no buffer owns none. They stay on the model, and are shown again when that buffer comes back. A buffer made anew — at a switch of workspace every buffer is deep-copied — is another buffer: there the old matches are shown never, and a search run on the buffer as it is now makes new ones.
- The two renderers (`:1380`, `:1400` for one window, `:1448` for the panes) pass the spans under as they pass those of the selection. Only the focused pane, on the buffer the editor shows, has them. The cursor block is painted after, as before.
- The wire (`src/server/serialize.ts:279-285`): the state of a frame carries the matches **of the rows the wire carries**, never those of the whole buffer — a letter of a pattern can have a match on every line, and the wire of a frame is the rows of its window (#46). None when there is no match. `jsonToEditorState` reads them back (`:453-454`); `SerializedEditorState` names them (`src/server/rpc/types.ts:219-220`). A frame of the daemon receives the matches of the editor only while the buffer it shows IS the current buffer of the editor (`src/server/server.ts:1032`); the buffer of a frame is read from the buffers of its own workspace — those of the editor itself when that is the active one, so that a frame is shown the buffer as it is now and not an instance it kept (`:969-974`). A frame left on another buffer carries none; a frame of another workspace on a buffer that carries the same name carries none.
- The client repaints on a change of the matches alone (`src/client/repaint-decision.ts:31-33, 57, 78`): a letter that finds nothing changes the matches and leaves the cursor where it was.

### 3.2 What has no background

The gutter, the padding of a row, a line hidden by a fold, a pane without the focus: as for the selection (SPEC-421, 3.3). The cells of a match beyond the end of its line (a range set by hand): the row cuts the span to its text. A match on a row the wire does not carry: the client does not receive it, and does not draw that row.

## 4. Completion Criteria

Each numbered, each with tests in `test/unit/search-face-422.test.ts` unless said. A row of the tests is read cell by cell, next to the same row of an editor that holds no match: a cell of a match keeps the codes it had and takes `48;2;62;68;81`; a cell of the match the cursor is on takes `48;2;75;82;99`.

- **S-1 — the real path.** A real client in a pseudo-terminal of 80 by 24, on a daemon of this process and a private socket, a T-Lisp file of six lines. `/`: the search starts (the status line says `I-search: `) and no cell has a background. Each letter of `defun` is bound by hand, through the socket, to `search-incremental-update` (section 2.1: no typed letter reaches the search), then typed on the real client: after `d` the four `d` of the file have the background and the block is on the first; after `de`, `def`, `defu` the matches narrow; after `defun` three matches of five cells — on line 4 too, read on the screen at the first letter and at the last — the block on the first cell of the first and the second background on its four other cells. Enter, bound by hand to `search-incremental-finish`: no cell has a background but the block; the editor holds no match.
- **S-2 — the search in an editor, by the capture.** The primitives in an editor: the start holds no match and no row changes. One letter (`d`): every `d` of four lines, on the first the block; the `d` of a string keeps the colour of the string. A letter at a time: the matches narrow with the pattern; the comment keeps its dim and its colour on every cell of its match. A pattern that finds nothing: no background, the cursor where the last match left it. The backspace: the pattern narrows back; the last one leaves nothing. Ranges set by hand with the cursor away from every match: the background of a match and never the second; the cursor on the first cell of one: the second background there only. A range across two lines: drawn on neither. Matches that overlap (`aaa` in `aaaa`): with the cursor on the first, on the second, on a cell where no match starts; the match the cursor is on takes its whole range over the other; a selection of the visual mode over the line takes none of its cells. Several ranges that start at the cursor — a shorter and a longer one, in either order — are together the match the cursor is on: with a selection of the line and without, the second background reaches the end of the longer one and the two cells after it have none. A range past the end of its line and one on a line that is not there: the cells of the line only.
- **S-3 — both renderers.** In one test: a line without a match, a line with one, and the line of the match the cursor is on, each read in the capture and in the row the terminal client writes.
- **S-4 — the face goes with the matches.** After the finish, after the cancel and after `search-clear-highlights` (`:nohl`): the editor holds no match and no row has a background.
- **S-5 — the ways a row is drawn.** A wrapped line: a match cut by a break has its background on both rows, and the match the cursor is on the second. A scrolled row: the marker has nothing; the cells of a match behind it have the background; the block one cell right of the marker. Two panes on one buffer: the focused pane has the backgrounds, the other none. The gutter and the padding never have one.
- **S-6 — the cursor block stays visible on the match it is on.** Its code is that of #378 and #379, unchanged; it is painted over the spans under. It has no row of its own: S-1, S-2, S-3 and S-5 read, each in its rows, the block on the first cell of the match the cursor is on and the second background on its other cells.
- **S-7 — the wire.** The matches ride the wire and come back whole. A buffer of a hundred lines with a match on each: the wire carries those of its rows only. A change of the matches alone asks the client for a frame. The matches are cells of the buffer they were found in: after a switch of buffer the state of the editor carries none and no row of the other buffer has a background; back on the first buffer they are shown again; a model that shows no buffer carries none. A frame of the daemon: the letters pressed in it carry its matches to its state and the capture of the frame draws the second background on the match the cursor is on; a frame left on another buffer carries none and its capture colours no cell; when the search ends the frame carries none. A buffer of another workspace that carries the same name is another buffer: the editor switched to another workspace carries none of the matches though the model still holds them; back on the first workspace none is shown until a search runs again; a frame of the second workspace on its own buffer of that name carries none, while the frame of the first workspace carries those of the buffer as it is now.
- **S-8 — the live proof, recorded.** The steps of S-1 with the keys written to the terminal of a real client (110 by 30) on a private daemon: the state through the daemon and the wire, the codes of the screen of the client cell by cell, and a picture through the daemon after each step. Before (the binary of `0756d405`) and after (the binary of this change), in `GRADE/422/evidence/before/` and `GRADE/422/evidence/after/`. Measured (`report.txt` of each; a cell of the text of each line: `M` a match, `U` the match the cursor is on, `C` the block cursor, `.` nothing):

| The key | The matches on the wire | Before | After |
|---|---|---|---|
| `/` | none | no cell | no cell |
| `d` | four | no cell | line 1 `.C...........` ; line 2 `..........M...` ; line 3 `...M............` ; line 4 `.M............` |
| `de` | three | no cell | line 1 `.CU..........` ; line 3 `...MM...........` ; line 4 `.MM...........` |
| `def` | three | no cell | line 1 `.CUU.........` ; line 3 `...MMM..........` ; line 4 `.MMM..........` |
| `defu` | three | no cell | line 1 `.CUUU........` ; line 3 `...MMMM.........` ; line 4 `.MMMM.........` |
| `defun` | three, of five cells | no cell | line 1 `.CUUUU.......` ; line 3 `...MMMMM........` ; line 4 `.MMMMM........` |
| Enter | none | no cell | no cell but the block |

After `defun`, the picture through the daemon and its page show the same cells: on the page the keyword `defun` of line 4 is bold and coloured on `background:rgb(62,68,81)` and the comment of line 3 dim and coloured on it (two runs), the four cells of the match the cursor is on, after its first cell (the block cursor), on line 1, are bold and coloured on `background:rgb(75,82,99)`, and the string `"two words"` keeps its colour with no match on it (`7-defun.html`). The lines `x` and `z` have no background at any step, before and after.
- **S-9 — the gates.** The typecheck of the four projects; the tests of the branch (those of SPEC-421 with them); the attack on the tests by mutation; the test files that read what the change touches; the full unit suite and the sweep once, on the final code, clean against the known failures.

## 5. PROPOSALS to the user (each one can be changed)

Nobody has decided these. They are built as they stand so that the issue can close.

1. **The colours.** A match takes `#3e4451`, the colour of the selection (one colour for a highlighted range in the editor); the match the cursor is on takes `#4b5263`, one step lighter. The editor does not know the background of the terminal, so they are fixed colours.
2. **The match the cursor is on** is the one whose first cell is the cell of the cursor. When the cursor is on no match (a pattern that finds nothing), no match has the second background.
3. **The wire carries the matches of its rows only.** A client never receives the matches of the rows it cannot draw.
4. **Nothing is left after the search ends.** Enter ends the search and the matches go, as the issue says; so does the colour. (In vim `hlsearch` keeps the matches lit after Enter.)

## 6. What this spec does not change

- **The keys of the search.** `/` starts a search and no typed letter reaches it (section 2.1). The fix draws the matches the model holds; it does not make a key feed the search. So today the colour is seen by a user only through a program that calls the primitives. Whether the letters typed after `/` should run the search is a question for the user (section 7).
- The primitives of the search: what they find, where they put the cursor, when they clear the matches.
- `n`, `N`, `*`, `#` (`search-next`, `search-previous`, `word-under-cursor-next`, `word-under-cursor-previous`): they move the cursor and hold no match; nothing is drawn for them.
- The selection of the visual mode (SPEC-421): its rule, its tests and its attack are kept; the code that carries its span is now shared with the matches (`underSpansOf`, `withUnderSpans`). Its ranges are not checked against the buffer they were made in: a selection held across a change of buffer would be drawn on the other buffer as the matches would have been. Named for the lead; not of this issue.
- The faces of #423, the flash of the goggles, a tab inside a match, a pane on the wire: as in SPEC-421, section 6.
- A command asked through the socket does not reach the fields of a frame of a client (#418): the cursor and the status of a search run by the primitives alone stay those of the frame. The tests bind the letters to the primitive and press them in the frame, so that every step is a key.

## 7. Open

- **The letters typed after `/`.** Should they run the incremental search (as in vim and in Emacs)? It is a piece of the editor's logic, in T-Lisp: the minibuffer would feed each letter to `isearch-update`, and Enter would run `isearch-exit` (which `M-x` does not know today either). Not of this issue; for the user to decide, and to file if wanted.
- The four proposals of section 5: the colours first.
