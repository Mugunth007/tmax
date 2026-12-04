# SPEC-423: a face on a range of a buffer, so that the help page gets colour for its links and titles, and the colours of T-Lisp for its code

**Status:** Proposed 2026-12-04. The two pieces are decided by the word "both"; the names and the details of the design are those of RFC-052 on main `ffb9fd03` (part 6.7 and, in part 6.1, the paragraph "The colours"). Issue: #423, in two pieces; piece 1 lands before piece 2 begins.

Every file and line is from `main` at `ffb9fd03`.

## The words of the user (the only decisions here)

1. On the revised page of RFC-052: "Why is there no syntax highlighting for any of the today (real) mockups. The goal is to have color for code and links" (2026-12-04).
2. On the question what Emacs colours and tmax does not: "is the anything that is usually colored in emacs that is not colored in tmax?"; then, to the recommendation to build the face on part of a line (6.7) as its own piece before the rest of the help: "both" (2026-12-04). The other half is #421 and #422.

## 1. Goal

The real help page has colour: the links and the titles by a face on a range of the buffer (piece 1), and the code of its Source section by the tokenizer of T-Lisp (piece 2). The proposed pictures of the first and the fourth pair of RFC-052 become the real page.

## 2. What exists today

| What | Where |
|---|---|
| A line of a buffer gets the colours of the theme only by the extension of the file name of the buffer; a buffer with no file has one colour | `src/syntax/highlight-buffer.ts:24-29`, `:41-45` |
| The flash of the goggles: a primitive writes spans on the state of the model; they ride the wire; the two renderers merge them over the spans of the tokens | `src/editor/api/flash-ops.ts:32-93`, `src/editor/functional/update.ts:125-126`, `src/server/serialize.ts:270-272`, `:432`, `src/server/rpc/types.ts:212-213`, `src/client/tui-client.ts:107-131`, `src/render/capture-frame.ts:49-60`, `src/render/flash-merge.ts:8-20` |
| A row is styled span by span: the spans are sorted by their start, and a span styles only the cells no span before it styles | `src/frontend/render/buffer-lines.ts:427-461` |
| A style of a span is a colour, a background, bold, underline and dim; the row styles a colour, a background, bold and dim, not underline | `src/core/contracts/editor.ts:49-55`, `src/frontend/render/buffer-lines.ts:443-447` |
| The page of a capture reads the codes 0, 1, 2, 22, 7, 27, 39 and 49 and the two forms of a 24-bit colour; the code of underline is not among them | `src/render/ansi-to-html.ts:100-145` |
| The buffer is a value: an edit returns a new buffer made of the old one, by `insert`, `delete` or `replace` (`replace` calls the other two); a buffer made by `create` has nothing of an older one | `src/core/buffer.ts:172-179`, `:229-304`, `:313-376`, `:423-435` |
| Every primitive that edits swaps the current buffer through one closure | `src/editor/editor.ts:463-481` |
| The help page is written by `describe-to-help`: the buffer is emptied, the title and the body are inserted, the buffer becomes read-only | `src/tlisp/core/commands/describe.tlisp:38-65` |
| No range of a buffer carries a property; the word `face` names a segment of a row of the minibuffer, the block cursor and the functions of Fikra that write colour codes into a text | `src/core/contracts/editor.ts:105-108`, `src/frontend/render/buffer-lines.ts:519`, `src/tlisp/core/fikra/diff-face.tlisp:17-26` |

## 3. Piece 1 — a face on a range of a buffer

### 3.1 The design

**Where a range lives.** On the buffer, as its text does. `TextBufferImpl` holds a list of ranges; `insert`, `delete` and `replace` give the new buffer the ranges of the old one, moved. The contract of a buffer (`TextBuffer`) does not change: a buffer that can hold ranges answers two more questions, `getFaces` and `withFaces`, and a type guard tells the two apart. So nothing that holds a `TextBuffer` changes, and no buffer of a test changes.

A range is `{ start: Position, end: Position, face: string }`: the end is the first cell after the range.

**The rule of the following (criterion F1-4).** Every edit replaces a zone of the old buffer, from `(A, s)` to `(B, e)`, by `K` new lines: the text before `(A, s)` and the text from `(B, e)` on are not changed. A position of a range:

- the start of a range: strictly before `(A, s)` it does not move; at `(A, s)` or inside the zone it is treated as after the zone, so text inserted exactly at the start of a range is outside it;
- from `(B, e)` on: its line moves by the change of the number of lines, `K - 1 - (B - A)`;
- the end of a range: at or before `(A, s)` it does not move, so text inserted exactly at the end of a range is outside it;
- inside the zone: it becomes the edge of the zone next to the part of the range that still exists. The end of a range becomes the start of the zone `(A, s)`; the start of a range becomes where the text after the zone begins, `(A + K - 1, the length of the last new line)`.

So: a line inserted above a range moves it down; a line inserted inside a multi-line range makes it one line longer; a line deleted above moves it up; a line deleted inside makes it one line shorter; text inserted strictly between the start and the end of a range makes it longer; text inserted exactly at its start or at its end is outside it; text deleted at the beginning or the end of a range shortens it; a range whose whole text is deleted is removed, and so is a range left empty. An edit that is refused changes nothing.

**What does not keep a range.** A buffer made anew from a text (`TextBufferImpl.create`: a buffer created, a buffer set to a text, a workspace saved and loaded, a workspace switched, a buffer renamed by a copy) has no range. The help page sets its faces each time it writes the page, so its ranges are right each time it is shown.

**The primitives.** In `src/editor/api/face-ops.ts`, registered beside the flash (`src/editor/tlisp-api.ts:558-563`):

- `buffer-set-face START-LINE START-COL END-LINE END-COL "FACE"` marks the range of the current buffer. Five arguments: four numbers and a string. A number that is not a whole number of lines and columns, a range that is backwards, a start or an end outside the buffer (a line beyond the last, a column beyond the length of its line) is refused with an error that names the range. A word that is not in the table of the faces is refused with an error that names the word.
- `buffer-faces` returns the ranges of the current buffer as a list of `(start-line start-col end-line end-col "face")`, in the order they were set.
- `buffer-face-clear` takes no argument and removes every range of the current buffer.

A range is set on the object of the current buffer: the primitive gives the editor a new buffer by `withFaces`, through the one closure every edit goes through. Another buffer is never touched: `buffer-faces` of another buffer answers its own ranges.

**The table of the faces.** In `src/syntax/faces.ts`, beside the theme of the tokens (`src/syntax/types.ts:14-56`): four names and their styles, each a colour or an attribute the theme already draws.

| The face | The style | Where the theme has it |
|---|---|---|
| `help-heading` | bold | `keyword` (`src/syntax/types.ts:15`) |
| `help-link` | `#61afef` | `function` and `link` (`:20`, `:37`) |
| `help-path` | `#61afef`, underlined | `link` (`:37`) |
| `help-count` | dim | `comment` (`:18`) |

T-Lisp names a face; it does not define one.

**The way to the two renderers.** The ranges of the buffer a frame shows become spans when the state of the editor is read: `faceSpans`, an array indexed by the line of the buffer, as `flashSpans` is; a range gives one span a line (its column slice on that line, cut to the length of the line). The field rides the wire as the flash does (`EditorState.faceSpans`, the serialized state, the frame state of the server). The terminal client and the capture merge it under the tokens and the flash, by a function beside the one that merges the flash (`mergeUnderSpans`, `src/render/flash-merge.ts`): a face span is cut around the cells a token or the flash styles, so on such a cell the token is drawn and on the other cells of the range the face is. (A row styles a cell with the first span that holds it by the start: a face put after the tokens would hide every token inside a range wider than it.) The terminal client draws a frame again when the faces change. The row styles an underlined span (one line added beside bold and dim), and the page of a capture reads the code of underline (4 and 24).

**The help page sets its faces.** In `describe.tlisp`, `help-set-faces` is called by `describe-to-help` and by `help-history-render` after the page is written and before the buffer is made read-only. A page written again has the faces of the new page only: the ranges of the old page go with its text when the buffer is emptied, by the rule of the following. For each line of the page:

- the first line (the title of the page): `help-heading`, the whole line;
- a line that begins with `— ` and ends with `—` (the title of a section): `help-heading`, the whole line;
- the line after the title `— Source —` (the path of the file and its line): `help-path`, the whole line;
- every `[name]`, brackets included: `help-link`.

Today's page has no count, so the page sets no `help-count`: the face is in the table, and criterion F1-6 proves that a range set with it is drawn dim. The names in brackets are those `help-scan-references` follows (`src/editor/editor.ts:1275-1298`): the same pattern of a name, so what is blue is what <kbd>Enter</kbd> follows. `describe-function-data` and the other functions that return values write no buffer and set no face.

### 3.2 The criteria of piece 1

Each is a test in `test/unit/faces.test.ts` or `test/unit/help-page-faces.test.ts`, and each fails on the code of main.

| # | The criterion | The test |
|---|---|---|
| F1-1 | `buffer-set-face` takes the start, the end and the name of a face, and marks the range. A range that is backwards or outside the buffer is refused with an error that names the range. | `F1-1 buffer-set-face marks a range`, `F1-1 a range that is backwards is refused and named`, `F1-1 a range outside the buffer is refused and named`, `F1-1 wrong arguments are refused` |
| F1-2 | A name that is not in the table is an error that names the word given. | `F1-2 an unknown face is refused and named`, `F1-2 the four faces of the table are accepted` |
| F1-3 | `buffer-faces` returns the ranges in the order they were set; `buffer-face-clear` removes every range; neither touches another buffer. | `F1-3 buffer-faces gives the ranges in order`, `F1-3 buffer-face-clear removes every range`, `F1-3 another buffer is not touched` |
| F1-4 | A range follows the text by the rule of 3.1. | the tests `F1-4 …` (a line inserted above, inside, deleted above, under; text inserted inside, at the start, at the end; the range deleted; a refused edit) |
| F1-5 | Both renderers draw a face on a line of a window; under a wrapped line it covers exactly the cells of its range on every row (wrap on and off). | `F1-5 …` |
| F1-6 | A face and a token on one cell: the face is under the tokens, as the flash is; a bold title is bold; a dim count is dim. | `F1-6 …` |
| F1-7 | The cursor block stays visible on a cell with a face. | `F1-7 …` |
| F1-8 | A face changes no key: Enter follows a name in brackets as today. | `F1-8 …` |
| F1-9 | Nothing changes for a buffer with no face: the frames of main. | `F1-9 …` on a T-Lisp file, a Markdown file and a TypeScript file |
| F1-10 | The help page of today sets its faces when it writes the page; a page for a program sets no face. | `F1-10 …` |

## 4. Piece 2 — the colours of the code in the page

The design of piece 2 is written in full when piece 2 begins; the criteria are those of the order.

| # | The criterion |
|---|---|
| F2-1 | `buffer-set-languages` takes a list of `(FIRST LAST "tlisp")` for the current buffer, lines numbered from 0, both ends in; `buffer-languages` returns the list. A language the editor does not know is an error. |
| F2-2 | The lines of a declared range get the colours of that language's tokens in both renderers, and only those lines; the other lines of the buffer are as they were. Word wrap on and off. |
| F2-3 | A buffer with a file keeps its colours by its file name; the declared ranges add to them. |
| F2-4 | The Source section of the help page of today declares its lines T-Lisp, so its six lines are coloured as a T-Lisp file is on main. |
| F2-5 | A buffer with no declared range draws as on main. |
| F2-6 | The text for a program is the same text as before: no colour code and no marker goes into `buffer-text`. |

## 5. What is out of it

Every other part of RFC-052: the whole definition with a way to open it, callers and callees, the 33 forms, the docstrings, the help for an agent. #421 and #422. A face defined by T-Lisp. A range that survives a buffer made anew from its text.
