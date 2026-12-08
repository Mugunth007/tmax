# SPEC-432: the colour of the selected region is a dark blue

**Status:** Proposed 2026-12-09. Issue: #432. Its rule is the body of #432 and the decision of the user of 2026-12-07: the question had three options (keep the grey, a darker grey, a dark blue) and the user chose "A dark blue". The rules that stay are those of SPEC-421 (`docs/specs/SPEC-421-selection-face.md`) for the selection and of SPEC-422 (`docs/specs/SPEC-422-search-face.md`) for the matches of a search.

Every file and line of section 2 is from `main` at `53348f26`. The measures are from `GRADE/432/measure.ts` (`GRADE/432/measure.txt`): the contrast of WCAG 2.x between two colours.

## 1. Goal

The selected cells of the visual modes have a dark blue background in place of the grey `#3e4451`. A match of a search keeps the rule of SPEC-422 — it has the colour of the selection — so it becomes the same dark blue. Nothing else changes in the way a row is drawn.

## 2. What is on main today

### 2.1 Three constants, one renderer, three readers

`src/frontend/render/buffer-lines.ts` holds the three colours:

| The constant | The colour | What it paints |
|---|---|---|
| `SELECTION_BG` (`:423`) | `#3e4451` | The cells of the selection of the visual mode (`selectionSpanOf`, `:450`) |
| `MATCH_BG` (`:456`) | `= SELECTION_BG` | Every match of a search but one (`underSpansOf`, `:504`) |
| `CURRENT_MATCH_BG` (`:457`) | `#4b5263` | The match whose first cell is the cell of the cursor (`:506`) |

They are written as one span under the tokens of a line, and reach three readers through it: the capture of a frame (`captureFrame`), the row the terminal client writes (`renderFrame`), and the page (`ansiLinesToHtmlDocument`, which writes each code as `background:rgb(r,g,b)`). No other file of `src/` holds one of the three colours.

Three test files read the codes: `test/unit/selection-face-421.test.ts` (`SEL`, and `rgb(62,68,81)` on the page at `:332`), `test/unit/search-face-422.test.ts` (`MATCH`, `CURRENT`) and `test/unit/search-keys-431.test.ts` (`MATCH_BG`, `CURRENT_BG`).

### 2.2 The candidate, measured against the theme of the tokens

The theme gives ten colours to tokens (`src/syntax/types.ts`, `src/syntax/faces.ts`). The page of a capture is `#282c34`.

| The background | Its contrast with the page | The token least legible on it | The tokens under a contrast of 3.0 |
|---|---|---|---|
| `#3e4451`, the selection of today | 1.43 | `#5c6370` (a comment): 1.62 | two: the comment, `#f85149` (2.91) |
| `#264f78`, the candidate of #432 | 1.65 | `#5c6370`: 1.41 | four: the comment, `#f85149` (2.53), `#e06c75` (2.66), `#c678dd` (2.89) |

So the dark blue stands out more from the page than the grey did (1.65 against 1.43), and every token of the theme is a little less legible on it than on the grey: four tokens fall under a contrast of 3.0 where two did. The editor does not know the background of the terminal, so it is a fixed colour, as the grey was.

### 2.3 The second colour of a match

On `main` the match the cursor is on is `#4b5263`: the grey of a match with 13, 14 and 18 added to its three channels — "one step lighter" (proposal 1 of SPEC-422). The contrast between the two is 1.25. Kept as it is beside a match of `#264f78`, that grey has a contrast of 1.09 with it: the two would be less easy to tell apart than today, and the grey would no longer be one step from the colour of a match.

## 3. The rule

### 3.1 The selection

The cells of the selection have the background `#264F78` (`SELECTION_BG`). Every rule of SPEC-421 stays as it is: the background is under the tokens of the language and a token keeps its colour; a token or a face that has a background of its own keeps it; the block cursor stays visible on a selected cell; a wrapped row is covered on each of its rows; the padding of a row and the gutter have no background.

### 3.2 A match of the search

The rule of SPEC-422 stays: a match has the colour of the selection (`MATCH_BG = SELECTION_BG`). So a match is `#264F78` too. The body of #432 leaves this open as a proposal (a match keeps the colour of the selection, or has one of its own); nobody said otherwise, so the rule stands.

### 3.3 The match the cursor is on

The second colour of SPEC-422 stays "one step lighter" than a match: the same step of 13, 14 and 18 on the three channels. So it is `#335D8A` (`CURRENT_MATCH_BG`). Measured: its contrast with a match is 1.24 (today the two are at 1.25); the comment token is at 1.13 on it (today 1.29). **A proposal:** the user may prefer another blue next to it, or the grey `#4b5263` kept.

### 3.4 What does not change

- The wire, the model, the primitives: no value changes. The colour is written by the one renderer at the moment it draws.
- The keys, the modes, the ranges of the operators.
- The faces of #423 and the flash of the goggles.
- The texts of SPEC-421 and SPEC-422: they are records of their time. Their proposal of a colour is replaced by this issue for the selection (`#3e4451` → `#264F78`) and for the match the cursor is on (`#4b5263` → `#335D8A`).

## 4. Completion Criteria

Each criterion is one test or more in `test/unit/selection-colour-432.test.ts`, unless another file is named.

- **S-1 — the three colours on one row, in the three readers.** Line 2 of a T-Lisp file (`  "two words")`), a search for `wo` typed and ended (its matches: `wo` of `two`, columns 4 and 5; `wo` of `words`, columns 7 and 8; and line 4), the cursor moved to the space after `two`, then `v` and `l`: a selection of the character mode of the space and of the `w` of `words`. The match under the cursor takes the second colour over the selection. A cell a mark — `.` none, `M` a match or a selected cell (they have one colour), `C` the block with the second background under it, `U` the match the cursor is on — the row reads `....MMMCU.....`: the two first `M` the match, the third the selected space. On the page, the plain cells and the string up to the space have `background:rgb(38,79,120)` (the match and the selection: one background) and the `o` of `words` `background:rgb(51,93,138)`.
- **S-2 — the colours are what 3.1 to 3.3 say, read from the codes.** The code of a match is the code of the selection (`48;2;38;79;120`); the match the cursor is on has another code, `48;2;51;93;138`, lighter than a match; the selection is neither the colour of the page (`#282c34`) nor that of the block cursor (white, `48;5;231`).
- **S-3 — a token keeps its colour and takes the background.** A keyword, a string and a comment, each over the background of the selection: each cell keeps the codes it had with no selection and takes the one code of the selection, in the capture and in the row the terminal client writes.
- **S-4 — the block cursor on a selected cell.** Its two codes come last on the cell, and the background of the selection is under them.
- **S-5 — the rules of SPEC-421 with the new colour.** The rows of `selection-face-421.test.ts` read the new code and the new `rgb`, and pass as they are otherwise: every wrapped row covered, the padding and the gutter with none, the two panes, the wire.
- **S-6 — the rules of SPEC-422 with the new colours.** The rows of `search-face-422.test.ts` and of `search-keys-431.test.ts` read the two new codes and pass as they are otherwise.
- **S-7 — the real path.** A real client in a pseudo-terminal of 80 by 24: `j`, `V`: every cell of line 2 has the code of the selection on the screen, the block on its first, and no other cell has it; `Escape`, `/`, `w`, `o`: on line 2 the `wo` of `two` (columns 4 and 5) is the match the cursor is on — the block on its first cell, the second colour under it and on its second cell — and the `wo` of `words` (columns 7 and 8) has the colour of a match; the marks of the line are `....CU.MM.....`; on line 4 the `wo` of `two` (columns 8 and 9) has the colour of a match; no cell has one of the two old codes.
- **S-8 — the gates.** The typecheck of the four projects; the tests of the branch; the attack on the tests by mutation; the test files that read what the change touches; the full unit suite and the sweep once, on the final code, clean against the known failures.
- **S-9 — the live proof, recorded.** The steps of S-7 on a private daemon, before (the binary of `main` `53348f26`) and after (the binary of this change): on the screen of the real client, the count of the cells of each of the four colours (the two of `main` and the two of the change) and the lines of the file as marks; the rows the daemon holds (`--capture`) as marks; and, on the page (`--capture-html`), the count of the cells of each colour, read from the text of its spans (and the count of its runs).

Round 1 of the grading (8/10) corrected four things: the gates of S-8 were not run when the grader read (they are run before round 2 now, and once more if the code changes after); the row of S-3 and S-4 checks every cell of the line but the cursor's, as its title says; the comment of `SELECTION_BG` said the user decided `#264F78` (the user decided a dark blue; `#264F78` is the candidate the issue names); S-9 said the page was counted in cells where the script counted the occurrences of a colour (it counts the cells now, read from the text of the spans of the page).

## 5. Open

1. **The match the cursor is on (3.3).** `#335D8A` is one step lighter than a match, as `#4b5263` was one step lighter than the grey. On it the colour of a comment is at a contrast of 1.13 (1.29 today). If the user wants the current match easier to read: `#3a6ea5` (its contrast with a match 1.60; the comment 1.14) or `#3f78b5` (1.85; 1.31).
2. **A match of the search has the colour of the selection** (3.2): kept by the rule of SPEC-422. The body of #432 names the other way (a colour of its own) as possible.
3. **The tokens are less legible on the dark blue than on the grey** (2.2): a consequence of the decision, written here so that it is known. The theme could answer it with a lighter comment colour.

Defects seen on the way, not changed: none.
