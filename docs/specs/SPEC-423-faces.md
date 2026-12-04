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

So: a line inserted above a range moves it down; a line inserted inside a multi-line range makes it one line longer; a line deleted above moves it up; a line deleted inside makes it one line shorter; text inserted strictly between the start and the end of a range makes it longer; text inserted exactly at its start or at its end is outside it; text deleted at the beginning or the end of a range shortens it; a range whose whole text is deleted is removed, and so is a range left empty.

One door. `insert` and `delete` return early when the text does not change (an insertion of no text, a deletion of nothing); those returns go through the same rule too, with the point asked as their zone. So the early return and the full road never disagree about a range: a range left empty is removed by the next edit of its buffer, whatever the edit. An edit that is refused (a position inside a character, a range asked backwards by the primitive) changes nothing.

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

**The way to the two renderers.** The ranges of the buffer a frame shows become spans when the state is read: `faceSpans`, by the number of the line (`FaceSpans`, `src/core/contracts/editor.ts`). A line that has a span has a key; a line that has none has none. It is not an array from line 0 as `flashSpans` is: a flash lasts some milliseconds and a range stays as long as the buffer is shown, and a range at line 100 000 must not put 99 999 empty lines on the wire at every poll of a client. A range gives one span to each of its lines (its column slice on that line, cut to the length of the line).

The spans of a buffer are made once, at the first read, and kept by the buffer object (`faceSpansOf`, `src/syntax/faces.ts`): a buffer is a value (an edit makes another buffer), and the state is read at every poll of a client and drawn again for each key. The result is frozen, each span and its style included, and shared: no reader can change what another reads.

The field rides the wire as the flash does (`EditorState.faceSpans`, the serialized state, the frame state of the server). Two places say which buffer a frame shows, and each makes the spans from THAT buffer: the editor (its current buffer, `getEditorState`) and a frame of the daemon (`frameToEditorState`: the buffer it gives the frame, never the current buffer of the editor, which may be another one — an inactive frame that is polled shows another buffer).

The renderers do not merge the faces where they merge the tokens and the flash. `renderBufferLines` merges them for the window it draws, under the tokens and the flash, by a function beside the one that merges the flash (`mergeUnderSpans`, `src/render/flash-merge.ts`): one window takes the faces of the frame; with several windows each pane takes the faces of the buffer ITS window carries, so the faces of one buffer never land on another pane. (A window carries its buffer in the capture of the daemon and in the embedded editor. The wire of a client carries no text of a window, `src/server/serialize.ts`: there a second pane has no buffer to draw today, with or without a face.)

The tokens and the flash of a frame are made for ONE buffer, the buffer the frame shows, and so they are laid over a pane only when that pane shows that buffer. A pane on another buffer is drawn without them: they are the colours of the words of another text, and over the faces of the pane they hid them (round 2: a pane of the help lost its title wherever a token of the focused file fell). A window does not carry the file name of its buffer, so a pane cannot make the tokens of its own buffer today. **This is one difference from main for a buffer that has no range:** in a split of two different buffers main laid the tokens of the focused file over the text of the other pane, and now that pane has no tokens. The frames of F1-9, those of one window, are those of main. A face span is cut around the cells a token or the flash styles, so on such a cell the token is drawn and on the other cells of the range the face is. (A row styles a cell with the first span that holds it by the start: a face put after the tokens would hide every token inside a range wider than it.)

The row draws an underline for a span of a face only. A span of a face carries the name of its face (`face` on `HighlightSpan`); a span of a token has none. The theme gives an underline to the tokens `link` and `wiki-link` (`src/syntax/types.ts:37-43`), and no row ever drew it: a Markdown file with links draws as on main. The terminal client draws a frame again when the faces change. The page of a capture reads the code of underline (4 and 24).

**What it costs.** A buffer with no range puts nothing on the state and nothing on the wire. A buffer with ranges makes its spans once (its ranges, times the lines each covers) and reads them afterwards. On the wire it is one entry for each line that has a span, at every poll of a client and in every answer to a key, for as long as the buffer is shown; the client compares it as a string (`src/client/repaint-decision.ts`) and cuts it around the tokens of the window at each frame. Measured on the pages of today (`GRADE/423/evidence/count-faces.test.ts`): `describe-function` for `help-follow` has 6 ranges on 6 lines of its 24, 448 bytes on the wire; for `key-bind`, 13 ranges on 10 lines of its 29, 916 bytes; `describe-function` for `describe-variable`, 14 ranges on 12 lines of its 45, 1 014 bytes. No bound of time is set for a buffer with thousands of ranges: no buffer of the editor has them today.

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
| F1-4 | A range follows the text by the rule of 3.1. | the tests `F1-4 …` (a line inserted above, inside, deleted above, under; text inserted inside, at the start, at the end; the range deleted; a refused edit; `F1-4 an edit that changes no text goes through the same rule …`; a range that begins at the end of a line and a text inserted there, asked at that end or beyond it) |
| F1-5 | Both renderers draw a face on a line of a window; under a wrapped line it covers exactly the cells of its range on every row (wrap on and off). The faces of a frame are those of the buffer the frame shows; each pane has the faces of its own buffer. | `F1-5 …`: the capture, the terminal client, the page of a capture, the wrapped line, the wire; `F1-5 a frame on another buffer has the faces of that buffer, not those of the current buffer of the editor`; the six tests `F1-5 the capture: …` and `F1-5 the terminal client: …` of two panes on two buffers; in `test/unit/buffer-faces.test.ts`, `F1-5 …` on `faceSpansOf` (one key for a line that has a span; the spans made once; the shared spans changed by no reader; a range far down a long buffer); `F1-5 the capture: a pane on another buffer keeps its faces whole …` and `F1-5 the terminal client: …` (two panes on two different buffers, the tokens of the focused one over the cells of the faces of the other), and `… a pane on the buffer of the frame has the tokens of that buffer …` |
| F1-6 | A face and a token on one cell: the face is under the tokens, as the flash is; a bold title is bold; a dim count is dim. | `F1-6 …` |
| F1-7 | The cursor block stays visible on a cell with a face. | `F1-7 …` |
| F1-8 | A face changes no key: Enter follows a name in brackets as today. | `F1-8 …` |
| F1-9 | Nothing changes for a buffer with no face: the frames of main. | `F1-9 x.tlisp, wrap off: the capture and the rows of the terminal client are those recorded on main ffb9fd03` and the five tests like it (`x.md`, `x.ts`; wrap off at 80x10, wrap on at 30x12). The frames of main are recorded in `test/fixtures/faces-423/main-frames.json` by `test/fixtures/faces-423/record-frames.ts`, run on the source of `ffb9fd03` (`git archive`, never a checkout). A test that compared the branch with itself proved nothing (round 1) |
| F1-10 | The help page of today sets its faces when it writes the page; a page for a program sets no face. | `F1-10 …`, and over the whole page: `F1-10 every name in brackets has the colour of a link, brackets included, and no other cell of the page has it`, `F1-10 every span of the page of … is a title, the path of the Source line or a name in brackets` (four pages) |

## 4. Piece 2 — the colours of the code in the page

### 4.1 The design

**Where a declared range lives.** On the buffer, beside a range with a face: the buffer holds one list of ranges (`BufferRange`: a range with a face, or one declared in a language), and both follow the text by the same rule and through the one door of 3.1. A range declared in a language is `{ start: Position, end: Position, language: string }`: whole lines, from the first to the last. Its end is the cell after the last one of its last line, as the end of a range with a face is the first cell after it: a position of the text, never a line beyond the buffer. So every declared range is inside its text, and the emptying of a buffer removes every one of them, as it removes any range (round 1: the end was the line after the last one, a position beyond the buffer when the range reached its last line; emptying the buffer did not always remove such a range). The rule of 3.1 holds as it is written: a text inserted strictly between the start and the end is inside the range; a text inserted exactly at the start (on its first line) or exactly at the end (after the last cell of its last line) is outside it. So a line inserted at the start of a line of the range is inside it, except at its two ends: on its first line (that is the start of the range) and on its last line when that line is empty (its end is then the start of that line). In a range of several lines whose last line is not empty, a line inserted at the start of that last line extends the range; on an empty line inside the range too. A range is declared on a last line that has a cell (the primitive refuses an empty last line and names it). After an edit the last line of a range may be empty: the range then ends at the start of that line, and that line is no longer in it (`lastLineOf`). `buffer-set-languages` gives the WHOLE list (a list given again replaces the one the buffer had); `buffer-set-face` and `buffer-face-clear` never touch the declared ranges, and `buffer-set-languages` never touches the ranges with a face.

**The primitives.** In `src/editor/api/face-ops.ts`, beside the three of piece 1:

- `buffer-set-languages LIST` takes one argument, a list of `(FIRST LAST "LANGUAGE")`: the first and the last line of a range, numbered from 0, both in; the name of a language. A list of another shape (not a list; an element that is not a list of exactly three; a first or a last that is not a number; a name that is not a string), a first line after the last, a line that is not a whole number or not a line of the buffer, and a word that is not a language the editor knows are each refused with an error that names what is wrong; a refused call declares nothing. A language the editor knows is one a file can have (the values of the map of the extensions, `src/syntax/highlight-buffer.ts`): `tlisp`, `lisp`, `typescript`, `python`, `markdown`, …; the error names the word given and the languages.
- `buffer-languages` takes no argument and answers `((FIRST LAST "LANGUAGE") …)`, in the order they were given; `LAST` is the last line of the range (both ends are in).

**The way to the two renderers.** The declared ranges of the buffer a frame shows are on the state of a frame (`EditorState.bufferLanguages`), made from THAT buffer by the two places that say which buffer a frame shows (the editor and `frameToEditorState`), and they ride the wire as plain objects. The renderers do not run the tokenizer in their entry points: `renderBufferLines` gives the declared lines their tokens for the window it draws (one window: the ranges of the frame; several windows: those of the buffer of each pane, whoever is focused), by `declaredLanguageSpans` (`src/syntax/highlight-buffer.ts`): each declared range is tokenized by the same function as a file (`computeHighlightSpans`), with the lines of the range numbered from 0 and the name of a file of that language — so the range reads as an excerpt of a file whose first line its first line is: nothing is primed from the lines before it: a declared range says where its language begins. The tokens of the declared ranges are cut around the tokens of the file of the buffer (`mergeUnderSpans`, the function that puts the faces under the tokens): on every cell where both have a token — the one that begins there, the one that begins earlier, the one that covers the other — the token of the file is drawn, and the declared tokens colour the cells the file does not colour. The faces go under both, as in piece 1. (Round 1 put the tokens of the file first in one list, which settled the cells where both begin only.) A range with no line left (an edit removed its lines) gives no token.

**What does not change.** A buffer with no declared range: the field is an empty list or absent, `declaredLanguageSpans` answers undefined, and no row differs from main (the frames of F1-9 are compared again by the tests of piece 1, which run with those of piece 2). No colour code and no marker goes into the text: the declared ranges are a list beside the text, and `buffer-text` and `buffer-line` are what they were.

**The help page declares its source.** In `describe.tlisp`, `help-set-languages` is called by `describe-to-help` and by `help-history-render`, after `help-set-faces`. Every page gives the WHOLE list: when it has a Source section (the line `— Source —`, then the path), the lines of the source are declared T-Lisp — from the first line after the blank that follows the path, to the last line that is not blank before the next title of a section, or before the end of the page; when it has no source line, the list is empty. A page without a Source section — a function of TypeScript, a page of the hand-written table, the page of a variable today (`help-source-location` looks for definitions of functions) — and a page whose Source section holds no line of source give the empty list. So no page keeps what another declared. (The ranges of the old page go with its text when the buffer is emptied; the empty list says it again: round 1 relied on the first alone, while a range could outlive its text.)

**What it costs.** Three things happen for the lines a buffer declares.

- The tokenizer runs on every declared range of each window shown, at each frame, whole, whether it is on the screen or not: that cost follows the declared lines (a range of six lines of T-Lisp for the page of a definition). A declared range is tokenized from its own first line. The tokenizer of a file, by contrast, primes its state from line 0 to the first line shown, a cost that follows the position of the first line shown.
- The composition of the spans (`mergeUnderSpans`, twice: the tokens of the declared lines under the tokens of the file, then the faces under both) copies the lines of its base that have a span, by their keys, and never walks to the last index of the base. It costs the lines that have a span — the tokens of the window, the declared lines, the lines with a face — whatever the position of a declared range or of a face in the buffer, and it allocates nothing for the lines before them. The tokens of the declared lines and the face spans are kept by the number of their line (`SpansByLine`). (Round 1 kept the declared tokens in an array up to the last declared line; round 2 keyed them by the line but still copied the base of a merge up to its last index.)
- The list rides the wire at every poll: three small objects for one range.

No bound of time is set for a buffer that declares thousands of lines: the help page declares one definition of at most six lines.

### 4.2 The criteria of piece 2

Each is a test in `test/unit/languages.test.ts` or `test/unit/help-page-languages.test.ts`, and each fails on the code of main (`711a41bf`: 0 pass, 28 fail, `GRADE/423/p2-red-on-main.log`).

| # | The criterion | The test |
|---|---|---|
| F2-1 | `buffer-set-languages` takes a list of `(FIRST LAST "tlisp")` for the current buffer, lines numbered from 0, both ends in; `buffer-languages` returns the list. A language the editor does not know is an error.  the tests `F2-1 …` (the list given and answered, several ranges, the whole list replaced; the state of a frame and the wire; a language not known, named; a range that is not two lines of the buffer, named; a list of another shape; another buffer untouched, and the range follows the text; the end of a range is a position of the text (in a range of two lines whose last line is not empty, a line inserted at the start of that last line extends the range, a text inserted at the end of that last line is outside it, and the emptying of the buffer removes a range that reaches the last line); a text inserted exactly at the start of the first line is outside it; a range is not declared on an empty last line, a line inserted at the start of an empty line inside the range is inside it, and an edit that empties the last line of a range takes that line out of it; the ranges with a face and the declared ranges leave each other alone) |
| F2-2 | The lines of a declared range get the colours of that language's tokens in both renderers, and only those lines; the other lines of the buffer are as they were. Word wrap on and off.  `F2-2 the capture: …` and `F2-2 the terminal client: …` (the declared lines coloured as the same lines in a file of that language, cell for cell; only the declared lines; a range read from its first line, a string across two of its lines; a declared line under wrap: the selected rows); `F2-2 the composition copies the lines of its base that have a span …` |
| F2-3 | A buffer with a file keeps its colours by its file name; the declared ranges add to them.  `F2-3 the capture: …` and `F2-3 the terminal client: …` (a file of TypeScript: its tokens stay, and a range declared Python adds the colour of a comment; a cell where a token of each begins; a declared token that covers tokens of the file: `**const n = 1**`, one token to Markdown, and the keyword and the number of the file keep their colours); `F2-3 the capture: in each pane of a split …` (two: the cell where both begin, and the covering token) |
| F2-4 | The Source section of the help page of today declares its lines T-Lisp, so its six lines are coloured as a T-Lisp file is on main.  `F2-4 …` in `test/unit/help-page-languages.test.ts` (the six lines declared; the capture and the terminal client, wrap off and on: the rows of the source against those of a file of T-Lisp with the same six lines, cell for cell; some cells with the colours of T-Lisp and the first cells of four lines around with neither a string nor a keyword; a fresh page without a source, then one with, then one without; a page shown again from the history; a source of one line and a source that ends the page, then a page without a source and a Source section with no line; the source ends at the last line that is not blank before the next title (no blank between, two blanks, a blank inside the source); the page of a variable; a page for a program) |
| F2-5 | A buffer with no declared range draws as on main.  `F2-5 the field absent and the field empty give the same capture …` (it does not itself compare with main: the six tests of F1-9 in `test/unit/faces.test.ts` do, and run with it) |
| F2-6 | The text for a program is the same text as before: no colour code and no marker goes into `buffer-text`.  `F2-6 the text for a program is the same text …` |

## 5. What is out of it

Every other part of RFC-052: the whole definition with a way to open it, callers and callees, the 33 forms, the docstrings, the help for an agent. #421 and #422. A face defined by T-Lisp. A range that survives a buffer made anew from its text.
