# SPEC-431: the keys typed after `/` reach the search

**Status:** Proposed 2026-12-09. A bug. Issue: #431. Its rule is the body of #431 and SPEC-044, step 1.2 (its two criteria: "Typing `/foo<CR>` in a buffer with multiple `foo` matches moves cursor to next match and highlights all"; "`:nohl<CR>` clears highlights; pressing `n` after still works"). The face of a match is #422 (`docs/specs/SPEC-422-search-face.md`).

Round 1 of the grading (8.5/10) corrected four things: a count of S-2 (three matches of `de`, not two); the direction in the table of 3.2 (`?` goes to the match before the start and says `I-search backward: `); the environment of the process, which the tests of a real client changed and did not put back (`HOME`, `TMAX_WORKSPACE_AUTOSAVE_MS`: put back after each row now, and an `afterAll` fails the file when they are not); two titles that claimed more than their rows assert.

Round 2 of the grading gave 9/10 with one HIGH finding, closed after that grade (so not graded again): Enter said `Pattern not found` when a program had taken the matches off while the search ran (`search-clear-highlights`), because the finish read the matches the editor held; it asks the buffer now (3.3; a row in S-6; the mutation F5).

Every file and line of section 2 is from `main` at `790e6579`, measured in an editor with the real core bindings by `GRADE/431/probe-1.test.ts` (`GRADE/431/probe-1c.log`) and, as #422 measured it on a real client, in `GRADE/422/evidence/before/`.

## 1. Goal

`/` (and `?`) starts a search, and every key typed after it is a key of that search until Enter or Escape. The letters narrow the search step by step and every match has its background. Enter ends the search and leaves the colour on the matches. Escape cancels it. `n`, `N`, `*` and `#` go to a match with the colours.

## 2. What happens today

### 2.1 The reproduction, measured

A T-Lisp file of six lines (`(defun one ()`, `  "two words")`, `;; defun comment`, `(defun two ())`, `x`, `z`), the cursor at the start:

| The keys | What happens on `main` |
|---|---|
| `/` | `isearch-forward` runs: `search-incremental-start` puts `I-search: ` on the status line. The mode stays `normal`. The editor holds no match. |
| `d`, `e`, `f`, `u`, `n` | Each letter is a key of the normal mode: `d` opens the delete operator (`d operator` on the status line). No letter reaches the search. |
| Enter, then `n` | `[TL4001] No previous search pattern`. The cursor has not moved. |

`M-x`, `isearch`, Enter starts `isearch-backward` the same way: the minibuffer closes, the mode is `normal` again, and the letters after it go to the normal mode (`GRADE/431/probe-1c.log`, `[after d]`).

### 2.2 The cause: two facts

**Fact 1 — nothing routes a key to the search.** The normal mode routes a key to a state that waits for it — a register prefix, a replace, a find, a mark, a text object, an operator (`src/editor/handlers/normal-handler.ts:92-229`) — and has no route for a search. So the key goes on to the bindings of the mode. `isearch-update`, which would feed one letter to the search, is called by nothing (`src/tlisp/core/commands/isearch.tlisp:17-20`).

**Fact 2 — no function says that a search is in progress.** The fact is in TypeScript (`isearchActive`, `src/editor/functional/domain-state.ts:61`), and no primitive answers it: the only reader is the error of `search-incremental-update` (`src/editor/api/search-ops.ts:739-741`).

`minibuffer-set`, which `isearch-forward` calls (`isearch.tlisp:9`), sets the text of the M-x line (`src/editor/editor.ts:1442-1452`). That line is shown in the mode `mx` only (`src/frontend/render/command-input.ts:10`). So the prompt of the search is the status line that `search-incremental-start` writes.

### 2.3 The matches after Enter

`search-incremental-finish` takes the matches off the editor (`search-ops.ts:861-862`), and `search-next`, `search-previous`, `word-under-cursor-next` and `word-under-cursor-previous` move the cursor and hold no match. So, even by a program, no match keeps its background after Enter, and no match has one under `n`.

## 3. The rule

### 3.1 One fact says that a search is in progress

A search is in progress from `search-incremental-start` until `search-incremental-finish` or `search-incremental-cancel`. The mode does not change: it stays `normal`.

A new primitive answers the fact: `search-incremental-active-p` takes no argument and answers `t` while a search is in progress, `nil` otherwise. It reads `isearchActive` of the editor and nothing else: T-Lisp keeps no state of its own for it. It is a predicate, not a command: it is not in the list of M-x.

### 3.2 Every key of the normal mode goes to the search

While a search is in progress, the normal mode gives every key to `isearch-dispatch-key` (a function of T-Lisp, in `isearch.tlisp`), before any binding is asked — as it gives a key to a register prefix or to an operator that waits for it. The handler routes the key as the minibuffer routes it (`src/editor/handlers/mx-handler.ts:9-11`): a key of text as it is (`isTextKey`, #381), any other key by its name.

`isearch-dispatch-key` runs the primitive of the search for the key:

| The key | What runs | What the user sees |
|---|---|---|
| a key of text | `search-incremental-update` | The pattern grows by the text. Every match of the pattern in the buffer has its background and the match the cursor is on the second (#422). The cursor goes to the first match at or after the place the search started from, for `/`; for `?`, to the match before it (each wraps at the end of the buffer it reaches). The status line says `I-search: ` and the pattern, or `I-search backward: ` for `?`; `Failing I-search: ` (or `Failing I-search backward: `) and the pattern when the pattern finds nothing. |
| Backspace | `search-incremental-backspace` | The pattern loses its last character and the matches are those of the shorter pattern. |
| Enter | `isearch-exit` | 3.3. |
| Escape, C-g | `isearch-cancel` | The cursor goes back to where the search started. The editor holds no match. The status line says `Quit`. |
| any other key (Tab, an arrow, C-n, …) | nothing | The search goes on: the pattern, the cursor and the status line do not change. |

No binding runs while a search is in progress: not `d`, `x`, `i`, `q`, `:`, `n`, `N`, `*`, `#`, a digit, the leader, and not a binding of the buffer or of the major mode.

The keys of another mode are not the search's. A search is in progress in the normal mode only in this sense: a program that puts the editor in another mode while a search is in progress leaves the keys of that mode to that mode; when the normal mode is back, the search is still in progress and takes the keys again.

A macro that is being recorded keeps the keys of the search, as it keeps the keys of a find or of an operator that waits for them: the replay runs the same search.

### 3.3 Enter leaves the colour on the matches

Enter ends the search: the cursor stays where the pattern put it, the status line says `Found: ` and the pattern, and the editor keeps the matches of the pattern with their backgrounds — the one under the cursor the second — until `:nohl` (`search-clear-highlights`) or the next search: its start takes them off. The next key is a key of the normal mode again.

The status line says `Found: ` only when the pattern has a match in the buffer. Whether it has one is read from the buffer, not from the matches the editor holds: a program may have taken those off (`search-clear-highlights`) while the search ran, and Enter then says `Found: ` and holds no match. Enter on a pattern that finds nothing ends the search, holds no match and says `Pattern '<the pattern>' not found`, as `search-forward` does when it finds nothing. Enter on an empty pattern ends the search, holds no match and says `Search ended`.

The primitives keep their contract otherwise. `search-incremental-finish` called by a program keeps the matches too: there is one finish, for a key and for a program.

### 3.4 `n`, `N`, `*` and `#` hold the matches of their pattern

After `n`, `N`, `*` and `#`, the editor holds every match of the pattern in the current buffer, and the cursor is on one of them. So the matches have their background after `:nohl` and `n`, and after `*`, as they do after Enter. When the pattern is no longer in the buffer, `n`, `N`, `*` and `#` answer their error as they did and hold what they held. `search-forward` and `search-backward` hold nothing: they are the motions, and a program that calls them is not changed.

### 3.5 What does not change

- The primitives of the search: what they find, where they put the cursor, what the backspace does (`incremental-search.test.ts`).
- The keys: `/`, `?`, `n`, `N`, `*`, `#` are bound as they were. No key is added.
- The face of a match and the wire (#422): the ranges are cells of the buffer they were found in.
- The M-x line: `isearch-forward` still calls `minibuffer-set`.
- The record of the names of main that the tests of #429 read (`test/fixtures/help-429/callables-of-main.json`, the 250 commands and the 1559 callables): it stays as it was. The test of #429 states the delta of #431 — two callables more, neither a command — as the tests of the issues before state theirs. The inventory of the primitives of the editor is refrozen for the new one (`.chore44-baseline/api-names-static.txt`, 458 names).
- The playbooks `eval-20-vim-search` and `eval-39-search-replace` drove the search by its primitives and said that the keys do not reach it. Each drives one search by the real keys now (`/TARGET<Enter>`, `?OMEGA<Enter>`) and says what is true.

## 4. Completion Criteria

Each criterion is one test or more in `test/unit/search-keys-431.test.ts`, unless another file is named.

- **S-1 — the reproduction of the issue, on the real path.** A real client in a pseudo-terminal of 80 by 24, on a daemon of this process and a private socket, the file of 2.1. `/`: the search starts (`I-search: ` on the screen) and no cell has a background. `d`, `e`, `f`, `u`, `n` typed as real keys, no binding made by hand: after `d` the four `d` have the background and the block is on the first; the matches narrow at each letter; after `defun` three matches of five cells, the second background on the four cells of the match the cursor is on after its first. Enter, a real key: the cursor stays, the three matches keep their background. `n`: the cursor is on the second match and the second background is there only. `N`: back on the first. `:nohl`: no cell has a background.
- **S-2 — Escape cancels, on the real path.** The same client: `/`, `d`, `e`, `f`: three matches. Backspace: three (`de`): every `defun` of the file has `de`. Escape: the cursor is back at its start, no cell has a background, and `x` deletes the character under the cursor (the keys are the normal mode's again). `?`, `d`, `e`, `f`, `u`, `n`: the cursor is on the match before the place the search started from, the status line says `I-search backward: defun`, three matches. Enter.
- **S-3 — the keys after `/` in an editor.** `/` starts a search and the mode stays `normal`. The letters `defun`: the matches are those of #422 at each step, the cursor on the first, the status line `I-search: defun`. The buffer is not changed, no operator waits for a key.
- **S-4 — no binding runs.** One row for each key that is a binding of the normal mode (`x`, `i`, `q`, `:`, a digit, the leader with `;`), one row for a binding of the buffer: the key is text of the pattern and its binding does not run. A row for a key that is not ASCII (a letter with an accent, a character of CJK, an emoji) and a row for the space.
- **S-5 — the backspace, a key the search does not know.** Backspace narrows the pattern back; the last one puts the cursor back at the start and holds no match. Tab, an arrow and C-n change nothing and the search goes on.
- **S-6 — Enter.** The search ends (`search-incremental-active-p` is `nil`), the cursor stays, the matches stay with their backgrounds in the rows of the capture, the status line says `Found: defun`, and `n` after it runs `search-next`. After a program took the matches off while the search ran, Enter still says `Found: defun`. A pattern that finds nothing: no match, `Pattern '<the pattern>' not found`. An empty pattern: no match, `Search ended`.
- **S-7 — Escape and C-g.** The cursor is back at the start, no match, `Quit`, the search is over, and `x` deletes a character.
- **S-8 — `?` and M-x.** `?` searches backward from the start. `M-x`, `isearch`, Enter starts a backward search and the letters typed after reach it.
- **S-9 — a program and the other modes.** A search started by a program takes the keys. A search ended by a program gives the keys back. In the insert mode (set by a program) a letter goes into the buffer; back in the normal mode the search takes the keys.
- **S-10 — a macro.** `/`, `def`, Enter recorded while a macro is recorded: the replay starts and ends the same search.
- **S-11 — `n`, `N`, `*`, `#`.** Each holds the matches of its pattern with the cursor on one. `search-forward` by itself holds nothing. After `:nohl`, `n` holds them again.
- **S-12 — the primitive and its page.** `search-incremental-active-p` takes no argument, answers `t` between the start and the finish or the cancel, `nil` before and after, and its page shows the description of the table.
- **S-13 — the record of #422.** S-4 of SPEC-422 (`search-face-422.test.ts`) reads: after the finish the matches stay; after the cancel and after `:nohl` there are none. S-1 and the S-7 row of the daemon type the letters with no binding made by hand, and the frame carries the matches after the finish.
- **S-14 — the gates.** The typecheck of the four projects; the tests of the branch; the attack on the tests by mutation; the test files that read what the change touches; the full unit suite and the sweep once, on the final code, clean against the known failures.
- **S-15 — the live proof, recorded.** The steps of S-1 on a private daemon, before (the binary of `main` `790e6579`) and after (the binary of this change): the state through the daemon, the cells of the screen of a real client, and a picture through the daemon after Enter.

## 5. Open

Questions for the user. What is done today is written first in each.

1. **The keys the search does not know.** Tab, the arrows, C-n and the others do nothing while a search is in progress. In Vim Up and Down bring the patterns searched before. Not built; a question: should Up and Down walk the patterns of the searches before?
2. **Enter on an empty pattern.** The search ends and the last pattern is forgotten (`Search ended`; `n` after it says `No previous search pattern`). That is what `search-incremental-finish` did on `main`; the key makes it reachable. In Vim, `/` and Enter repeat the last search. Not changed.
3. **The matches after Enter stay where they were found.** They are cells of the buffer (the design of #422). A change of the buffer after Enter moves the text and not the matches: the background stays on the cells where the pattern was, until `n`, `N`, `*`, `#`, `:nohl` or a new search. Vim keeps the pattern and finds its matches again at each change; Emacs takes the colour off when the search ends. A question: should the colour go at the first change of the buffer, or follow the text? Following the text needs a revision of the buffer on the state, which the editor does not have today.
4. **`isearch-update`.** It writes `I-search: ` followed by the pattern of the LAST search (not the one in progress) to the text of the M-x line. Nothing shows that line while the mode is `normal`, and `isearch-dispatch-key` calls the primitive, not this function. Seen, not changed.

Defects seen on the way, not changed: `isearch-forward` and `isearch-backward` write to the M-x line, which is not shown (3.5); a search in progress belongs to the editor, not to a frame: two clients of one daemon share it; `search-clear` forgets the pattern and leaves the colour of the matches that are held; a count typed before `/` stays pending after the search (it did on `main`); the direction of the last search turns with `N` (`search-ops.ts`, said on #429), so `n` after `N` goes the other way — no row of this spec depends on it.
