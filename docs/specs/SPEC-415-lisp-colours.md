# SPEC-415: the Lisp syntax colours — a string across lines, a call, a name that is defined

**Status:** Proposed 2026-12-02, built in the worktree `tmax.wt-416` on branch `issue-415` from main `036f23ec`. Issue: #415. Seven completion criteria: the three of the issue, what stays, the other languages, and one the tab found while writing them (a block comment across lines). Two more members of the class were found by the tab's own probes before any grading: a `;` or a block comment inside a string (section 3, point 5), and an escaped quote on a line inside a string (point 1).

## The words of the user (the only decisions here)

From the body of #415, "What is expected":

1. "Every cell between the opening quote and the closing quote of a string has the string colour, over any number of lines."
2. "The first symbol of a call has the colour of a function."
3. "The name that a defining form defines has a colour of its own."

And the order of 2026-12-02: #415 is built in this tab, third, after #416 and #417.

The names of the token types below are the tab's proposal. The rule is the three lines above.

## 1. Goal

In a buffer of a `.tlisp`, `.lisp` or `.el` file (and wherever a T-Lisp file is shown with its colours, as the Source section of a help page): a docstring has the colour of a string on every line it spans; a function that is called has the colour of a function; the name a `defun`, `defmacro` or `defvar` defines has a colour.

## 2. The defect (reproduced on main `036f23ec`: `GRADE/415/evidence/probe-today.log`)

The rules of the Lisp language are eight regular expressions, each on one line (`src/syntax/languages/lisp.ts:10-27`). The tokens of `help-follow` (`src/tlisp/core/commands/describe.tlisp:368-375`), one state for all the lines:

| Line | Text | Tokens today |
|---|---|---|
| 368 | `(defun help-follow ()` | `defun` is a keyword; `help-follow` has no token |
| 369 | `  "Describe the symbol at point in *Help* and push o…` | one token: `and`, a builtin |
| 370 | `Bound to RET in help-mode."` | no token |
| 372 | `  (let ((name (symbol-at-point)))` | `symbol-at-point` has no token |
| 373 | `    (if (or (nilp name) (string= name ""))` | `or` is a builtin; `nilp` has no token |
| 374 | `      (message "No symbol at cursor")` | `"No symbol at cursor"` is a string; `message` has no token |
| 375 | `      (describe-function name))))` | `describe-function` has no token |

- **The string across lines.** The rule of strings matches only a string that opens and closes on the same line (`"(?:[^"\\]|\\.)*"`). A docstring that opens on one line and closes on the next makes no token, so no state is set; the words of the second line are tokenized as code (`and` is a builtin), and the rest has no token. The tokenizer has a state for a string that spans lines (`ParseState.stringType`, `tokenizer.ts:121-151`; a string is entered at `tokenizer.ts:180-190`): when a line begins inside a string, the line is a string up to its closing quote. Nothing makes the Lisp rules enter it.
- **A call.** No Lisp rule makes a token of type `function`, though the theme has it (`src/syntax/types.ts:20`, blue).
- **A name that is defined.** Nothing colours the symbol after `defun`, `defmacro` or `defvar`.

## 3. The design (the tab's proposal)

All in `src/syntax/languages/lisp.ts`, and one line of the tokenizer's way of leaving a string.

1. **A string across lines.** The rule of strings matches a string that closes on its line, as today, AND a string that opens on the line and does not close on it (from the quote to the end of the line). The tokenizer, for the Lisp rules only, enters its state "inside a string" when a token of type string does not end with a closing quote (`\"` being an escaped quote, not a closing one), and leaves it on the line of the closing quote, as it already does for the other languages (`tokenizer.ts:121-151`). So: on the opening line the string token runs from the quote to the end of the line; every whole line between is one string token; on the closing line the token runs to the closing quote, and the rest of that line is tokenized as code.
2. **A call.** A new rule: a symbol that follows an opening parenthesis (spaces between allowed) has the type `function`, unless the list is a parameter list or a binding list: a list that opens right after another opening parenthesis (`(let ((name (symbol-at-point)))`: `name` is a binding), or right after `lambda`, `let`, `let*`, or the name of a `defun` or `defmacro` (`(defun name (x)`: `x` is a parameter). Its priority (58) is below the rules of the special forms (70), the names of defining forms (68), the builtin list (60) and the booleans (65), which are applied first and keep their spans: a word of the builtin list keeps the colour of a builtin (`(car xs)`: `car` is a builtin, as the existing test `syntax-highlighter.test.ts` holds), a special form keeps the colour of a keyword, and every other first symbol of a call has the colour of a function. A call inside a call is a call (`(message (nilp name))`).
   - The first form of this rule coloured every first symbol, and the first run of the tests showed `x` in `(defun name (x)` and `name` in `(let ((name …)))` in the colour of a function: parameter lists and binding lists are not calls.
3. **A name that is defined.** Two new rules: the symbol after `defun` or `defmacro` has the type `function`; the symbol after `defvar` or `defconst` has the type `variable`. Both types exist in the theme (`function`, blue; `variable`, red): no type is added.

4. **A block comment across lines (found while C5 was written; the same defect in the same mechanism).** Today an opening `#|` that does not close on its line makes no token, and the next line is tokenized as code; and a block comment that closes on ONE line enters the state all the same, so every line after it is a comment until a `|#` comes (`GRADE/415/evidence/probe-block-comment.log`). Two changes, for the Lisp rules only: the block-comment rule matches a comment that opens at the start of its line and does not close on it (from `#|` to the end of the line); and a comment token that opens and closes on one line no longer enters the state (`lispTransitions.checkBlockComment`, `src/syntax/parse-state.ts:132-137`). The alternative is limited to the start of a line on purpose: the comment rules run before the string rule, and a `#|` in the middle of a line must not swallow a string that holds one (`"see #| here"`).

5. **No comment inside a string (found by a probe over every Lisp file of the project, before any grader ran).** The comment rules run before the rule of strings. A `;` inside a string (`"done; ok"`) made a comment from the `;` on, the string before it was left open, and with the first point (a string that does not close goes on) the rest of the file became a string: `src/tlisp/core/trt/parametrize.tlisp`, whose docstring holds a `;`, ended inside a string and its last ten lines were one (`GRADE/415/evidence/probe-one-file.log`). A closed block comment inside a string broke it the same way. The two comment rules now look only outside the strings of their line: a lookbehind walks the line from its start over what opens nothing, over escapes and over whole strings (and, for the block comment, over a block comment closed before it, since a line can hold more than one). A `;` or a `#| … |#` inside a string is a cell of the string. This is inside the user's first rule (every cell between the quotes of a string has the colour of a string). Quotes inside a comment stay a comment, as before.
   - **The cost of the lookbehind, measured** (`GRADE/415/evidence/probe-regex.log`): it is evaluated only where a `;` (a `#|`) stands, and each evaluation walks the line from its start. On the largest Lisp file of the project (963 lines) the rule costs 4 ms for 20 passes, against 3 ms for the rule of today. A form anchored at the start of the line with a captured group is linear on every line but makes every line five times slower for this rule (17 ms), and the renderer tokenizes the lines above the window at every render; it was not taken. The cost on one line is its length for each `;` it holds: a line of 12 000 characters with a `;` every 6 inside strings takes 466 ms. In the project's 164 Lisp files (35 710 lines) the longest line is 846 characters (`src/tlisp/core/commands/operators.tlisp`, line 2) and no line holds more than 6 semicolons (`GRADE/415/evidence/probe-longest-line.log`).
   - With the comment rules of the first version of the fix, the probe found the one file; with these, all 164 files end outside any string and outside any block comment (`probe-all-sources.log`), and that probe is a test.

No dependency. No change to another language's rules. The theme is not changed.

## 4. Completion criteria (each is a test that fails before the fix)

- **C1 — the reproduction.** `help-follow`, its eight lines with one state: lines 369 and 370 each hold one token of type string — the whole of line 370 up to its closing quote, and on line 369 from the opening quote to the end of the line — and no token of type builtin, keyword or other inside them.
- **C2 — any number of lines.** A string of one, two, three and more lines has the string colour between its quotes on every line; the code after the closing quote on the last line is tokenized as code; an escaped quote `\"` inside a string does not close it. A `;` inside a string, and a closed block comment inside a string, are cells of the string, and no state is left open; every Lisp file of the project ends outside any string and outside any block comment.
- **C3 — a call.** `message`, `describe-function`, `symbol-at-point` and `nilp` in a call have the type `function`. A word of the builtin list in a call keeps the type `builtin`; a special form keeps the type `keyword`.
- **C4 — a name that is defined.** The symbol after `defun` and `defmacro` has the type `function`; the symbol after `defvar` has the type `variable`.
- **C5 — outside these three, as today.** A line that is no string has the tokens it has today: keywords, builtins, booleans, numbers, parentheses, a comment, a string that closes on its line (the eight rows of `syntax-highlighter.test.ts` pass unchanged, and rows here pin more).
- **C7 — a block comment across lines.** A block comment that opens on one line and closes on a later one is a comment on every line between, and no string opens inside it; the code after the closing `|#` is tokenized as code. A block comment that closes on its line enters no state: the next line is code. `#|` alone opens one, as today. A `#|` in the middle of a line opens nothing, as today.
- **C6 — the other languages are not touched.** The rules of no other language change, and a line of TypeScript, Python or Markdown is tokenized as today; an opening quote that does not close in those languages does not put the tokenizer into a string.

## 5. What is left open (stated, not decided)

- **The rule reads the parentheses and four words, not the meaning.** Three cases take the colour of a function though nothing is called: a quoted list (`(quote (foo bar))`: `foo`); the first list inside a form such as `(dotimes (i 10) …)` or a parameter list of another form (`(destructuring-bind (a b) …)`: `a`); and a marker form that is in neither list (`(interactive)`), which every command holds. The exclusions of section 3 cover the shapes of every `defun`, `lambda` and `let`.
- **A string that never closes** colours the rest of the buffer as a string, as it does today for a block comment that never closes.
- **A symbol that ends with a word of the builtin list** (`(string-append base …)`): the rule of that list matches the word after the hyphen, as before (`append` keeps the colour of a builtin), and the rule of a call then colours what precedes it (`string-`) as a function: two colours on one symbol (seen in `trt/parametrize.tlisp`). The rule of the builtin list reads word boundaries, not symbols; it is not changed here.
- **The builtin list** (25 words) is not extended. A call of a word outside it has the colour of a function, not of a builtin.
- **A block comment that opens in the middle of a line** and does not close on it is not recognised (it makes no token, as today): only one that opens at the start of its line is. The reason is in section 3, point 4.
- **`.clj` files** have rules of their own (`clojure.ts`) and are not touched.

## 6. The proof

- Unit tests for C1 to C7 in `test/unit/lisp-colours-415.test.ts`, red on main's code before the fix (recorded under `GRADE/415/evidence/`).
- Recorded live evidence: a T-Lisp file with a docstring of two lines and a call, on a private editor with the build of this worktree: `--capture` and one `--capture-html`, main's build against the fix.
- Mutations: each way the code can be wrong is made on purpose and a test must fail — under `GRADE/415/mutations/`.
