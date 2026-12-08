# SPEC-429: every command has a docstring in the list of M-x (RFC-052, phase 6)

**Status:** Proposed 2026-12-08. Issue: #429. The design is RFC-052 (`docs/rfcs/RFC-052-help-after-helpful.html`), section 6.6, its defect D6 and its measure M1 (section 9). Its decision is decision 9 of section 11: the three names that a command of T-Lisp and a function of TypeScript share go to #419.

Round 1 of the grading (8/10) corrected five things: the description of `word-under-cursor-previous` at the boundary of the cursor (3.1); the helper of the delta of the page of the current mode, which now checks each key it names (3.3); S-4 (a name without a page fails the row) and S-5 (an empty docstring on the page); the comment of `docstringOf`, which named every reader where five do not come to it (section 5); and the limit of the snapshot of M-x, now written in 3.2 with a row by the keys (S-8).

Every number of section 2 is from `main` at `39212c0f`, read in an editor with the real core bindings by `GRADE/429/probe.test.ts` (`GRADE/429/probe-facts-main.json`, read in a clean export of that commit). The names of that reading are kept in `test/fixtures/help-429/callables-of-main.json`.

## 1. Goal

The list that M-x is built from has a line of documentation for every command. For a command of TypeScript that line is the description of the hand-written table (`src/editor/api/documentation.ts`), as the page of the command already shows it.

## 2. What happens today

`callable-command-details` makes one entry for each callable: its name, the first line of its docstring, its keys, whether it is a command. With the argument `t` it keeps the commands only. M-x builds its candidates from that table (`execute-extended-command.tlisp:49`) and writes `[key] documentation` beside each name (`marginalia.tlisp:43`).

| The count on `main` | The value |
|---|---|
| Callables in `(callable-command-details)` | 1559 |
| Commands in `(callable-command-details t)` | 250 |
| Commands whose `documentation` is empty | 14 |

The 14 are of three kinds:

| Kind | The names | Why the line is empty |
|---|---|---|
| 1. A function of TypeScript with no docstring and no entry in the table (D6) | `line-first-non-blank`, `line-last-column`, `redo`, `search-next`, `search-previous`, `tab-next`, `tab-prev`, `undo`, `word-under-cursor-next`, `word-under-cursor-previous`, `yank-pop` | A primitive of TypeScript cannot carry a docstring. Their pages say `No documentation available` |
| 2. A function of TypeScript with an entry in the table | `editor-quit` | The list reads the docstring of the function only. The page of the same name shows the description of the table |
| 3. A name that a command of T-Lisp and a function of TypeScript share (D5) | `split-window-below`, `split-window-right` | The function of TypeScript is found first. The command of T-Lisp has a docstring (`windows.tlisp:11`, `:16`) |

The issue was written with 15 of 249. One is `apropos-documentation`: its page shows the docstring of the command of T-Lisp since #424 (the search of TypeScript has a name of its own now). One command was added to the list since the issue was written; which issue added it was not read.

Of the 1559 callables, the line of the list and the first line of the page agree for 1537. For the other 22 it is empty where the page shows the description of the table: `editor-quit` and 21 callables that are not commands.

## 3. The rule

### 3.1 The eleven entries

The table has an entry for each name of kind 1. An entry is a name, a category that the table has already, the signature `(name)`, a description of one line, an example, the names of related functions and the type `function`. A description says what the code does: each sentence of it is proved by a row of the tests that drives the primitive in an editor (S-6).

### 3.2 The list reads the table

The list takes the description of the table when the function has no docstring of its own; the docstring of the function comes first when it has one. This was the precedence of the page (`describe-function-data`, `describe-ops.ts:252` on `main`), and it is the same function for the two readers now (`docstringOf`, `documentation.ts`): the list and the page. So the line of a name in the list is the first line of what the page of that name shows, for every callable. The list writes an empty line when there is nothing: it has no placeholder. The other readers of the docstring of a function value do not come to that function (section 5).

The prompt of M-x is built from a snapshot of the list that is kept until a module is registered (BUG-78, `execute-extended-command.tlisp:44`). So the precedence holds for the list each time it is read; a function defined again while the snapshot is kept shows the line of the snapshot in the prompt of M-x, and its new docstring on its page, until a module is registered. That was so on `main` for every function; this change does not touch the snapshot.

A person sees it in three places: beside the name in the prompt of M-x, on the page of the command (`SPC h f`), and on the page of the current mode (`SPC h m`), which writes the first line of the docstring beside each key: the page already read the table on `main`, so the eleven entries appear there beside their keys.

### 3.3 What does not change

- The two names of kind 3 stay as they are on `main`: their line in the list is empty and their page says `No documentation available`. Decision 9 gives them to #419. This change does not say which of the two functions a key or M-x runs, so it shows no docstring for them.
- The commands of the list: the same 250 names, in the same order.
- What a key runs, the categories of the table, and the entries of the table that exist today.
- The keys: none new.
- The pages that the tests of #424, #425 and #428 compare with the record of `main`. One differs: the page of the current mode, in the entries of the keys of the eleven and in nothing else. `test/helpers/help-pages-429.ts` names each entry, and checks that on this code each carries exactly the description of the table and that on the record each is bare. One witness of #424 (H-4: a function with neither a docstring nor an entry) named `search-next`; it names `line-first-column` now.

## 4. Completion Criteria

Each criterion is a test in `test/unit/command-docstrings-429.test.ts` unless it says otherwise.

- **S-1 The eleven entries.** `getDocumentation` answers an entry for each of the eleven names: its category is one of the twelve the table has on `main`, its signature is `(name)`, its description is one line that ends with a period, its example is a call of the name, each name of `related` is a callable of the editor, its type is `function`. `documentation-categories` answers the same twelve names as on `main`.
- **S-2 M1.** The commands of `(callable-command-details t)` whose `documentation` is empty are `split-window-below` and `split-window-right`, and no other.
- **S-3 The names of the list.** `(callable-command-details t)` answers the 250 names of `main`, in the same order; `(callable-command-details)` answers the 1559 names of `main`, in the same order.
- **S-4 The list and the page agree.** Each of the 1559 names has a page (a name whose page is not there fails the row, it is not read as a page without documentation). For each: `documentation` of the list is the first line of `docstring` of `(describe-function-data "name")`, or an empty string when the page says `No documentation available`. No name has an empty line where the page has a docstring.
- **S-5 The precedence.** A function that has a docstring of its own under a name of the table keeps it: in the list its first line, on the page the whole docstring. The same function without a docstring, or with an empty one, shows the description of the table in both.
- **S-6 Each description says what the code does.** One row for each of the eleven: the row drives the primitive in an editor and checks every fact its description names. The row of `search-previous` leaves out a second call right after one (section 5).
- **S-7 The other readers of the table.** For each of the eleven (and the page of the current mode, which shows the description beside the key): `(documentation 'name)` is the description; the `docstring` of `(describe-function-data "name")` is the description; `describe-key-data` of a key bound to the bare cell `(name)` answers it (`SPC x u` for `undo`, `g _` for `line-last-column`: the file of the tests says why); the entry of that key in `describe-mode-data "normal"` answers it; the page of the current mode has the line `KEY  →  [(name)]  ; description` for each of its keys there (fourteen entries: `test/helpers/help-pages-429.ts`); `documentation-get` writes it; `documentation-search` finds the name by its own name; `documentation-by-category` lists the name under its category; `documentation-list` lists the name.
- **S-8 By the keys.** `SPC ;` then `undo`: a row of the prompt of M-x holds `[u] ` and the description of `undo`. `SPC h f`, `undo`, Enter: the `*Help*` buffer shows the description and does not say `No documentation available`. The limit of the snapshot of M-x (3.2), by the same keys: a row for each of its three facts.
- **S-9 The names of #419.** The page of each of the two names says `No documentation available`, as on `main`.
- **S-10 The live proof.** Recorded under `GRADE/429/evidence/`, on a private socket: a real client in a pseudo-terminal shows the line of `undo` in the prompt of M-x and the page of `undo`, from the binary built from this worktree and from the source tree; the same two screens on the binary of `main` show the key alone beside `undo` and `No documentation available` on the page. The measure M1 read on the daemon through `tmax -e`: the commands whose `documentation` is empty are the two names of #419.

## 5. Open

- **The two names of #419 (decision 9).** M1 reads 2 of 250 after this change, not 0, because decision 9 gives `split-window-below` and `split-window-right` to #419. Two ways would bring it to 0: an entry of the table for the two functions of TypeScript (what a key and M-x run today, by the record of #419), or a decision of #419 that the command of T-Lisp runs. Both are for #419 and the user.
- **The body of #429** says that the page of the three commands of T-Lisp shows their docstring after this phase. That sentence was written before decision 9; the decision is the only rule, so this change leaves the two names to #419.
- **The 21 callables that are not commands** and have an entry in the table but no docstring: their line in the list is no longer empty (S-4). They are not commands of M-x, so no list shows them; nothing else is done for them.
- **The other pages** that say `No documentation available` are phase 7 (#430).
- **Five readers of the docstring of a function value do not read the table** (`src/editor/editor.ts`: `describe-function-info`, `apropos-command`, `apropos-documentation-search`, `get-command-documentation`, `get-command-documentation-truncated`). The page of apropos is made from `apropos-command` and the page of the search of the docstrings from `apropos-documentation-search`: for the eleven they answer as on `main`, `No documentation available` or no match, while the page of each command shows the description. They answer so for `editor-quit` on `main` too. The other three have no caller in the source outside their own file (a search of `src` finds their definitions and their errors only). To read the table in these five changes the pages of apropos and of the search of the docstrings: not of #429. For the user.
- **The snapshot of M-x** (3.2) is kept until a module is registered: a function defined again keeps its old line in the prompt until then (BUG-78). Not of #429.
- **A defect seen on the way, not changed.** `search-previous` called twice in a row goes back the other way: the second call searches forward. It gives the last pattern to `search-forward`, which sets the direction of the last search again (`src/editor/api/search-ops.ts:387`; the same call at `:356` keeps the direction for `search-next`). The description of `search-previous` says what one call does; its row checks one call after a search of each direction and leaves the second call in a row out. It is a defect of `main` and an issue of its own, not of #429.
- **Seen on the way, not changed.** `$` in the normal mode runs a form, `(progn (vim-count-reset) (line-last-column))`, not the bare cell of the command. `describe-key-data` reads the name of a command cell only, so the page of `$` still says `No documentation available`, and `$` is not among the keys the list gives to `line-last-column` (`g _` is). A key bound to a form, whatever the form runs, gets that answer from `describe-key-data` on `main`.
