# SPEC-424: a program reads the help — seven functions return the text of a page as a value (RFC-052, phase 1)

**Status:** Proposed 2026-12-07. Issue: #424. The design is RFC-052 (`docs/rfcs/RFC-052-help-after-helpful.html`), section 7; its measure is M7 (section 9); its decisions are those of section 11.

Every file and line of section 2 is from `main` at `14016545`.

## 1. Goal

A program — an agent that works inside the editor, from the daemon or from a buffer — calls one function and gets the text of a page of the help as a value. The call changes no buffer, no mode and no cursor: it never takes the screen away from the person at a terminal. And the three calls that failed answer.

## 2. What happens today

Measured on the code of `main`: on a daemon started from its binary (`tmax -e`; the record is `GRADE/419/evidence/report.txt`, made on 2026-12-07 for #419, and `GRADE/424/evidence/before/report.txt` for this spec, made from the binary of `14016545`), in an editor of the fixture (`GRADE/424/red-on-main.log`), and once for the pages (`test/fixtures/help-424/`, made by `GRADE/424/probe/pages.test.ts`).

| What a program does today | What it gets |
|---|---|
| `(help-function-text "help-follow")`, `(help-variable-text …)`, `(help-key-text …)`, `(help-mode-text …)`, `(apropos-text …)`, `(apropos-documentation-text …)`, `(helpgrep-text …)` | `Undefined symbol`: no function carries these names |
| `(documentation 'buffer-save)` | `Undefined symbol: documentation`. The module of the documentation (`src/editor/api/documentation.ts`) registers `documentation-list`, `-search`, `-get`, `-categories`, `-by-category`; nothing is named `documentation` |
| `(editor/commands/describe/apropos-documentation-run "terminal")` (#405) | `lambda expects 0-0 arguments, got 1`. Inside its module the name `apropos-documentation` is the command, which takes no parameter, before the primitive of TypeScript that searches (`describe.tlisp:340` on `main`) |
| `(describe-key "SPC h A")` by the bare name (D7) | `["(apropos-documentation)", "SPC h A", "normal", "No documentation available"]`: the function of TypeScript (`src/editor/editor.ts:888-937` on `main`) answers one fixed sentence for every key. The command of T-Lisp of the same name shows a page with the real docstring, and is reached by its module name only |
| The text of a page | two calls: `(describe-function "key-bind")` answers `*Help*` and switches the buffer shown; then `(buffer-text)` |

## 3. The rule

**Each tool of the help is two functions: one returns the text of its page, and one shows it. A page and a text for a program are one composition. A function that returns a text changes no buffer, no mode and no cursor.**

### 3.1 The seven functions (`src/tlisp/core/commands/describe.tlisp`)

| The function | Takes | Returns the text of the page of | Its line |
|---|---|---|---|
| `help-function-text` | a name | `describe-function` | `:139` |
| `help-variable-text` | a name | `describe-variable` | `:277` |
| `help-key-text` | a key | `describe-key` | `:335` |
| `help-mode-text` | an editor mode (the current one when none is given) | `describe-mode` | `:246` |
| `apropos-text` | a regular expression | `apropos` | `:382` |
| `apropos-documentation-text` | a regular expression | `apropos-documentation` | `:405` |
| `helpgrep-text` | a regular expression | `helpgrep` | `:569` |

- The text is what the page puts in the buffer: the title, an empty line, the body (`help-page-text`, `:81`). The command, or the accept function of its prompt, shows it (`help-show-text`, `:85`): `describe-to-help` stays the one that shows (`:41`).
- The text has no face and no language: a face is a property of a buffer, set by the page (`help-set-faces`), never by the text. The text is composed by the same code as the page.
- They are exported by their module, so a program reaches each by its bare name — from the daemon too: a name that nothing in the environment chain carries is looked for among the exports of the modules (`src/tlisp/evaluator.ts:740-752`).
- None is a command: none declares `(interactive)`, so none is in the list of M-x.
- `helpgrep-run` still sets the mode `helpgrep` after it shows the page.

### 3.2 `documentation` (`:181`)

`(documentation NAME)` returns the first docstring the page of the function shows — the docstring of its definition, else the text of the table of the functions of TypeScript — or nil when NAME is no function or has neither. It reads the field `docstring` of `describe-function-data` (`src/editor/api/describe-ops.ts:150-163`), and answers nil where that field says `No documentation available`. NAME is a symbol or a string.

### 3.3 The search of the docstrings has its own name

The primitive of TypeScript that searches the docstrings is `apropos-documentation-search` (`src/editor/editor.ts:1143`): it takes a pattern and answers `(name type docstring)` for each function whose docstring matches, as it did under the name of the command. No function of TypeScript is named `apropos-documentation` any more, and `TS_COMMAND_NAMES` (`editor.ts:48-63`) does not list that name: the set is for the primitives of TypeScript. Its callers: `apropos-documentation-text` (`describe.tlisp:408`) and `test/unit/apropos.test.ts:65`.

### 3.4 The old `describe-key` answers what `describe-key-data` answers

The primitive `describe-key` of TypeScript (`editor.ts:887-906`) keeps its list of four — the command, the key, the mode, the docstring — and its fourth slot is the docstring of the command the key runs, as `describe-key-data` resolves it (`describe-ops.ts:306-358`). An unbound key answers nil.

### 3.5 What does not change

The pages a person sees. For fifteen calls the text of the `*Help*` buffer is the text recorded on the source of `main` (H-3): the line a Source section names in `describe.tlisp` is not compared (this change moves the lines of that file). The two pages that differ are those that show the docstring of `apropos-documentation`: its own page, and the entry of its keys in the page of a mode. On `main` they said `No documentation available`, because a function of TypeScript was found before the command of T-Lisp (#419 has the record); now the command is the one that carries the name, and they show its docstring.

## 4. Completion Criteria

Each numbered, each with tests in `test/unit/help-text-424.test.ts` unless said. H-10 was added by round 1 of the grading.

- **H-1 — the text is the page.** For each of the seven functions: the answer is a string; it begins with the title of the page; after the call that shows the page the text of the `*Help*` buffer is that string. The same for a pattern with no match (three tools), for a name that is not defined, and for a mode that is not the current one (`help-mode-text "insert"`). Each answers by its bare name.
- **H-2 — a call changes nothing.** For the seven functions and `documentation`: in an editor where `*Help*` does not exist, no buffer is made and the buffer, the mode, the cursor, the list of buffers, the text and the faces stay as they were; after a page was shown, the page, the buffer, the mode, the cursor and the faces stay as they were. Each call answers a string, not the report of an error.
- **H-3 — the pages of `main`.** For fifteen calls (the function of a command of T-Lisp, of a function of TypeScript, of a name they share, of a name that is not defined; a variable; a key; two modes; two apropos; two helpgrep) the text of the `*Help*` buffer is the text recorded on the source of `main` (`test/fixtures/help-424/pages-of-main.json`), with the two exceptions of section 3.5.
- **H-4 — `documentation`.** For a function of TypeScript with an entry in the table (`editor-quit`): the text of the table, for a symbol and for a string. For a command of T-Lisp with a docstring: the docstring of its definition. For a name that is no function, and for a function that has neither a docstring nor an entry in the table: nil. The call changes nothing.
- **H-5 — the search has its own name, and `apropos-documentation-run` answers.** `(editor/commands/describe/apropos-documentation-run "terminal")` answers the name of the help buffer and shows the page of the matches. `apropos-documentation-search` answers the matches; nothing in the environment of the builtins is named `apropos-documentation`. Since the search has its own name, `apropos-documentation` is the command of T-Lisp: its page shows its docstring, the page of its key `SPC h A` shows it, and the list of M-x shows its first line.
- **H-6 — the keys `SPC h A` and `C-h A` open the prompt.** In an editor: `SPC h A` opens the prompt `Apropos doc (regex): `; a regex and Enter show the page, which is the text of `apropos-documentation-text`; the status line does not carry the error of `main`. `C-h A` opens the prompt. On the real path: the terminal client in a pseudo-terminal of 80 by 24 on a daemon of this process shows the prompt on the screen, then the page of the matches.
- **H-7 — the old `describe-key`.** For `SPC h A` and `q`: the first three slots are those recorded on `main` (`test/fixtures/help-424/old-describe-key-of-main.json`); the fourth is what `describe-key-data` resolves, and no longer the fixed sentence. For `C-w s`, a name that a function of TypeScript shares with its command (#419): the four slots are those of `main`. An unbound key answers nil.
- **H-8 — none of the eight is a command of M-x.** The list of the commands holds none of them, and still holds the commands that show the pages.
- **H-9 — the gates.** The typecheck of the four projects; the tests of the branch; the attack on the tests by mutation; the test files that read what the change touches; the full unit suite and the sweep once, on the final code, clean against the known failures.
- **H-10 — no docstring of the change says what the code does not.** Three sentences of `main` were false and are gone: `apropos-text` said "the first line of its docstring" (the page holds the whole docstring of a match); `describe-function` said "Returns nil for an unknown name" (it shows a page and answers the name of the help buffer); `describe-key` said "Uses the current editor mode when none is supplied" (it takes the key only). None of the three is in a recorded page of `main`. A test reads the whole docstring of each through `documentation` (the command `describe-key` by the name of its module: its bare name is a function of TypeScript, #419).

## 5. Open — what nobody has decided, and what was built meanwhile

- **The old `describe-key`.** RFC-052 section 7 says: "The old describe-key returns what describe-key-data returns, or it is removed." Nobody chose between the two. Built: the first, in the list of four the primitive always answered — the two tests and the playbook of the sweep that read it keep their shape, and a program never runs the command of T-Lisp by accident. If the user chooses the list to become the map of `describe-key-data`, or the primitive to go, it is a small change; the tests and `tmax-use/playbooks/eval-34-describe-introspection.yaml` follow.
- **The name `apropos-documentation` now runs the command of T-Lisp.** RFC-052 closes defect D11 by giving the search its own name (section "Where each defect goes"), and its section 11 says "This design does not change what a key runs"; decision 9 leaves three shared names to #419. The two sentences meet on this one name: since the search has its own name, the key `SPC h A` (and `C-h A`), M-x and a call by the bare name reach the command of T-Lisp, which opens the prompt — where on `main` they reached the function of TypeScript and failed with an error and a backtrace (#419 has the record). Built as section 7 says, and pinned by H-5 and H-6 so that it does not change again unseen. Whether it stands is for the user, in #419. The other two names of #419 (`split-window-below`, `split-window-right`) are not touched, and `describe-key` is a fourth of their class: the bare name runs the function of TypeScript.
- **The name of the search.** `apropos-documentation-search` is a proposal: RFC-052 says that the primitive "gets its own name" and does not give it.
- **`documentation` is a function of T-Lisp** in the module of the help, not a primitive of TypeScript: it is one lookup in what `describe-function-data` answers. It takes a symbol or a string; `help-mode-text` takes its mode optionally, as `describe-mode` does.
- **A command that a program calls** still switches the buffer (#401): not of this phase.

## 6. What this spec does not change

- The pages of the help: their composition, their faces (SPEC-423), their keys.
- The prompts: `apropos`, `apropos-documentation` and `helpgrep` open their prompt as before; their accept functions show the text.
- The primitives that answer data: `describe-function-data`, `describe-variable-data`, `describe-key-data`, `describe-mode-data`, `apropos-command`, `helpgrep-search`.
- `TS_COMMAND_NAMES` loses the name `apropos-documentation`. Nothing can be seen: the command of T-Lisp is a command by its `(interactive)`, with or without the entry.
- The three shared names of #419, except the one that section 3.3 names.
- **A test that reads `describe.tlisp` as its fixture.** `test/unit/capture-size-411.test.ts` shows that file and wrote two things by hand: a gutter of 3 cells, and "line 5". This change takes the file from 994 to 1082 lines, and the editor draws the gutter one cell wider from 1000 lines (`gutterWidth`, `src/frontend/render/gutter.ts`); its export list moved the line. Six tests of SPEC-411 were red for that reason and for no other (58 pass on the source of `main` with the three source files put back). The test now reads the width of its gutter from `gutterWidth` and chooses its long line by what the line is. Its assertions are as strong as before, and it passes on the source of `main` too (`GRADE/424/solo-411-main-2.log`).
- **The keys in the page of apropos.** The text of `apropos-text` puts the keys of a match on its row when the search gives them, as the page of `main` did. The search gives none: `apropos-command` (`src/editor/editor.ts:1087`) compares the text a binding gives — the form a key is bound to, such as `(split-window-below)` — with the bare name of a function, and they never agree. No row of a page of apropos carries a key, on `main` (the recorded page of `apropos-run window`) and here (ten patterns probed, `GRADE/424/probe-keys.log`). Not of this phase; named in the closing comment.
