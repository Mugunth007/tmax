# SPEC-425: the page of a variable, with a long value over several lines and the key `v` (RFC-052, phase 2)

**Status:** Proposed 2026-12-07. Issue: #425. The design is RFC-052 (`docs/rfcs/RFC-052-help-after-helpful.html`), section 6.3; its measure is M4 (section 9); its decisions are those of section 11: decision 2 (the value breaks where the window ends; `v` puts it on one line and back) and decision 6 (`v` is one of the two keys the help buffer gains).

Every number of section 2 is from `main` at `8bbeaa69` (`GRADE/425/probe-facts.log`). Round 1 of the grading changed sections 3.2 to 3.5 and the criteria V-1, V-2, V-4 and V-5. Round 2 changed 3.4, 3.5 and 3.6 and the criteria V-4, V-5 and V-6. Round 3 changed 3.4 and 3.5 and the criteria V-4 and V-5. Round 4 changed 3.4 and the criterion V-4. Round 5 corrected the numbers of 3.5 and of V-5, and widened V-3 and V-4.

## 1. Goal

`SPC h v` opens its prompt always. A variable that a module defines has a page, with its docstring. A value too long for the window is read over several lines, and `v` puts it on one line and back.

## 2. What happens today

| What a person does today | What they get |
|---|---|
| `SPC h v`, with no variable of their own defined | The prompt opens: the list of the prompt is empty |
| `SPC h v`, after one `(defvar …)` of their own | No prompt. The row of messages says `Undefined function: describe-variable-candidate`: the table of the prompt maps a name by its bare name, and that function is known inside its module only (defect D1) |
| `(describe-variable "help-buffer-name")` | `help-buffer-name is not defined.` The primitive looks in the global environment only (defect D2); of 391 `defvar` forms under `src/tlisp/core`, none is reached |
| A variable whose value is a list or a hashmap | `name is [object Object],[object Object]` — the value on one line, whatever its length |
| `(defvar name value "docstring")` | The third argument is read and dropped. 283 of the 391 forms carry one; the page never shows it |

## 3. The rule

### 3.1 The prompt opens always (D1)

The table of the prompt (`describe-variable-table`, `src/tlisp/core/commands/describe.tlisp:372`) maps each name of the list to its candidate inside the module: `(lambda (name) (describe-variable-candidate name))`, not the bare name of a function of the module.

### 3.2 A variable of a module has a page (D2)

`describe-variable-data NAME` (`src/editor/api/describe-ops.ts:352`) looks in the global environment chain, as before: the nearest environment that DEFINES the name (the global one, or the one of the builtins above it) gives the value and the docstring. When no environment of the chain defines the name, it looks in the environment of each loaded module that DEFINES the name (the module's own bindings, not what its chain finds). A loaded module is one that finished loading (`state` is `loaded`, `src/editor/editor.ts:2194`): a module that failed after defining some of its variables is not one of them.

| What it finds | What it answers |
|---|---|
| An environment of the global chain | `name`, `bound`, `value`, `docstring` when it has one, `documentation` when the hand-written table has an entry |
| One module | The same, and `module`: the name of the module |
| More than one module | `name`, `bound`, `modules`: the names of the modules, and no value |
| None | `bound` nil, as before |

`describe-variables-list` (`:426`) answers the names of the global variables and the names of the variables of the loaded modules, a name once.

### 3.3 The docstring of a defvar

`(defvar NAME VALUE DOCSTRING)`: the third argument is a string as written. The evaluator keeps it beside the value, in the environment that defines the name (`variableDocstrings` on the environment, `src/tlisp/types.ts:202`; `evalDefvar`, `src/tlisp/evaluator.ts:2219`). A defvar written again WITH a docstring replaces it; one written without keeps what was there. A third argument that is not a string is an error and defines nothing. Two arguments are still the least.

The page shows the docstring under the value, in the place where it shows the text of the table today (`help-variable-page`, `describe.tlisp:281`). When a variable has both, the docstring is under `Documentation:` and the text of the table under `From the table of the documentation:`. A variable of a module also names its module (`From module: …`), as the page of a function does.

### 3.4 The value: `format-value`

A new primitive, `format-value` (`src/editor/api/describe-ops.ts:454`): `(format-value VALUE WIDTH)`. It answers a string. WIDTH is a number of cells, or nil for one line however long.

- A list or a hashmap that fits on one line is written on one line: `(a b c)`, `{"key" value}`. A string keeps its quotes and its escapes; numbers, symbols, `t` and `nil` are written as they are (a symbol is never broken); a function or a macro is `#<function NAME>`, a lambda or a macro without a name `#<function anonymous>`; a promise is `#<promise>`.
- One that does not fit is broken before each element. An element sits one cell to the right of the opening bracket, and an element that does not fit is broken the same way. The edge is the same at every level: a nested collection is written on one line when it ends before the edge from the column it begins at. A word is never broken, and an empty collection is always written: `()` and `{}` cannot be broken. The closing bracket of a broken collection is on its last row when that row still ends before the edge; when it does not, the bracket has a row of its own, under the opening bracket — so a bracket never crosses the edge. A broken collection of one row begins one cell further in than the row of its parent: the bracket of that row is counted from that cell.
- At most 50 elements of a list or a hashmap are written, then `... N more` says how many are left out. A hashmap is not read past its twenty-fifth pair: the limit is read after a pair is kept and before the next is fetched, and the count of what is left out comes from its size. Nesting is written to 20 levels; a collection at the twenty-first is `...` and is not opened.
- A WIDTH that is neither a number nor nil is an error.

### 3.5 The width of the window (decision 2)

The page writes `NAME is ` and the value on that line. The value may take the cells a row of text has in the window that shows the page, less the cells its name takes on the screen (`string-display-width`, the one function of the renderer that counts cells: a wide character is two). `window-text-width` (`src/editor/api/window-ops.ts:722`) answers the width of the current window less its gutter, read with the two functions the renderers use; given a number of lines, it reads the gutter of a page of that many lines. The gutter belongs to the page, not to the buffer the page is opened from. The page is first written for a page of few lines; then, while the width it was written with is not the width its own lines leave, it is written again for its own number of lines, as long as that number changes the width a row has (`help-variable-page-fit`, `describe.tlisp:339`): a page of a thousand lines and more has a gutter of six cells where a short page has four. In an editor of 80 cells whose gutter has 4, the value of `zz-v425-list` has 76 − 15 cells on the line of its name.

### 3.6 The key `v` (decisions 2 and 6)

One new key in the help mode: `(key-bind "v" "(help-value-toggle)" "normal" "help")` (`describe.tlisp:659`).

- A new page of a variable begins with its value broken, whatever the page before it did with `v`: `describe-variable` (`describe.tlisp:354`) puts the state back before it shows the page.
- On the page of a variable, `v` shows the value on one line, however long; `v` again breaks it where the window ends. The page is written again in its place: the entry of the history at the current position takes the new text, and nothing is pushed.
- On another page, `v` changes nothing and says so.
- The history keeps, with each page, the name of the variable it describes (`help-page-variable`) and whether its value was on one line (`help-value-one-line`). A page come back by `l` or `r` gives `v` that page and that state.

## 4. Completion Criteria

Each numbered, each with tests in `test/unit/variable-page-425.test.ts`.

- **V-1 — the prompt opens always (D1).** `SPC h v` opens the prompt in an editor with variables defined; every name of the list is a candidate of the table, with its display, an empty annotation and an empty metadata, before and after a variable of the user is defined; the list holds more than 200 names. On the real path: the terminal client in a pseudo-terminal of 80 by 24 on a daemon of this process shows the prompt `Describe variable: `, with no `Undefined function` on the screen.
- **V-2 — a variable of a module has a page (D2).** `help-buffer-name`: bound, its value, its docstring and its module; the page shows the value, the docstring and `From module:`; the list holds the name. Two modules that define one name: the page lists the two modules and nothing else; the list holds the name once. A variable of the global environment keeps its page. A name that an environment above the global one defines (a builtin) keeps its value on its page. A module that failed to load is not a loaded module: its variables have no page and are not in the list, and they make no other page ambiguous. A name no environment and no loaded module defines is not defined, as before.
- **V-3 — the docstring of a defvar.** The page shows the docstring of the defvar under the value; a defvar with a new docstring replaces it, one without keeps it. A third argument that is not a string as written is an error and defines nothing; two arguments are still the least. Every defvar in the file of a loaded module of the core is defined in the environment of its module (212 of 212 on the day of the build), and every defvar with a docstring there holds in that environment the text the parser reads in its literal (146 on the day of the build, more than 100 at the least).
- **V-4 — `format-value`.** One line when it fits, for each kind of value: a list, a hashmap, a string, a number, a symbol (alone and in a list, never broken), a boolean that is false, a function, a macro with and without a name, a promise; nil or 0 writes one line however long. Broken before each element when it does not fit, an element one cell right of the bracket, at the edge of the width exactly. An element that does not fit is broken the same way. At a nested level a collection that fits exactly is on one line. An empty collection is written, whatever the width. A closing bracket never crosses the edge: it has a row of its own when the last row is full — a nested list, a last element that fills the row, a hashmap, and several brackets that would stack; and for a nested collection of one element (a number, a string, an empty collection; after a sibling; two levels in) the bracket is counted from the cell that row begins at. At most 50 elements, then `... N more`; a hashmap is not read past its twenty-fifth pair (a hashmap that counts its pairs: 25). 20 levels. A WIDTH that is neither a number nor nil is an error, and a call with no value or with two widths.
- **V-5 — the value breaks where the window ends.** `window-text-width` is the width of the current window less its gutter, for the buffer shown or for a number of lines given. The gutter is that of the help page, not of the buffer of 1200 lines the page is opened from; a page of 1100 lines has a gutter of six cells where a short page has four, so its value has two cells less. A page whose second writing crosses ten thousand lines is written a third time: the widths the page asks for are asked in that order — a page of few lines, its own lines, and its own lines again. A name of wide characters takes the cells it takes on the screen: its value breaks where a name counted in characters would let it on one line. A list of six names is six lines in a window of 80 cells (M4), then an empty line, then `Documentation:`. A value as wide as the row is on the line of its name; one element more is broken.
- **V-6 — the key `v`.** On the page of a variable in the `*Help*` buffer: `v` puts the value on one line, `v` again breaks it, and the history does not grow. On another page `v` changes nothing and says so. A page come back by `l` is the page of its variable, before any toggle and after one: `v` works on it, from the state it was shown in. A new page begins with its value broken after a page was put on one line: another variable, the same variable again, and after a page come back by `l`. On the real path: `SPC h v`, a name and Enter show six lines on the screen and in the buffer; `v` shows one line; `v` again six lines.
- **V-7 — a program reads the page.** `help-variable-text` answers a string that begins with the title of the page for a variable of a module, a global one, a name two modules define and a name nowhere, and changes no buffer, no mode and no cursor.
- **V-8 — the other pages.** Eleven pages of the tools of the help are those recorded on the source of `main` (`test/fixtures/help-424/pages-of-main.json`). Four change, each by what this spec adds: the page of the current mode has one entry more, that of the key `v`; the page of apropos for `window` has one row more, that of the new primitive `window-text-width`; the two pages of a variable show the value and the docstring. Each of the four is compared exactly and in order with the record: the page of the mode has the entry of `v` (four lines) where the editor's table lists the key, and the binding that was there on main follows it.
- **V-9 — the gates.** The typecheck of the four projects; the tests of the branch; the attack on the tests by mutation; the test files that read what the change touches; the full unit suite and the sweep once, on the final code, against the known failures.

## 5. Open — what nobody has decided, and what was built meanwhile

- **The width of a value on a line.** Decision 2 says "window width". Built: the cells a row of text has in the window that shows the page, less its gutter, less the cells the name takes on the first line. Whether the gutter is drawn is read from the minor modes of the buffer shown when the page is made (the buffer the page is opened from, or `*Help*` for `v`): a buffer of the user that turns line numbers off only for itself gives the page the gutter of the help buffer, not of its own. A page is written once, for the size the editor has at that moment: in a daemon, a frame that is narrower sees the long lines of a page written for a wider one, and `v` writes the page again for the frame that presses it.
- **How a hashmap and a string are written.** RFC-052 section 6.3 says that a string keeps its quotes and nothing about a hashmap. Built: `{"key" value …}`, the keys with their quotes, in the order the hashmap holds them; the keys and the values count as parts for the limit of 50. A string is written with the escapes `\n`, `\t`, `\r`, `\\` and `\"`; every other character is written as it is.
- **A name two modules define.** The RFC says that the page lists the modules "and nothing else". Built so. The page gives no way to see either value: a program reaches each inside its module.
- **A docstring and an entry of the table.** The RFC says that the page shows the docstring where it shows the text of the table today. Built: both when a variable has both, under two titles.
- **The colours of the lines of the value.** Section 6.3 of the RFC says that they are the colours the editor gives to code (6.7), which is a proposal and not a phase. Not of this spec: piece 2 of #423.
- **The Source section of a variable** stays as today (RFC-052, 6.3).

## 6. What this spec does not change

- The binding `SPC h v` and `C-h v`: both run `describe-variable-at-point`, as before.
- The commands that show the other pages, their text and their faces (SPEC-423).
- A `defvar` of two arguments; every form under `src/tlisp/core` loads as before: of the 391 forms, 108 have two arguments and 283 have a string as their third.
- `describe-function-data` and the page of a function.
