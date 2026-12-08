# SPEC-428: the 33 special forms and the macros have a page (RFC-052, phase 5)

**Status:** Proposed 2026-12-08. Issue: #428. The design is RFC-052 (`docs/rfcs/RFC-052-help-after-helpful.html`), section 6.5 and its pair 5; its measure is M6 (section 9); its decision is decision 4 of section 11 (all 33 forms: the text of the manual for the forms that have an entry, one line for each other that says the manual has no entry yet).

Round 2 of the grading (9/10) corrected the fallback of `help-goto-ref`: a valid pattern that matches nothing is an empty list.

Round 1 of the grading (8/10) changed 3.1, 3.3, 3.4 and the criteria S-2, S-3 and S-4: Tab and S-Tab now land on the name wherever its brackets begin, an installation without the manual says so, the start-up assertion reads every binding.

Every number of section 2 is from `main` at `85f85fe6`, read by the probes of `GRADE/428/probe/` (`main-facts.json`, `arity.json`) and by the record `test/fixtures/help-428/pages-of-main.json` (47 pages, made on a clean export of that commit).

## 1. Goal

`SPC h f defun` shows a page. Each of the 33 special forms has one: its signature and, when the manual has an entry for it, the text of that entry and the node it is in. A macro has a page, with its parameters and its docstring.

## 2. What happens today

| What a person does today | What they get |
|---|---|
| `(describe-function "defun")` | `Function: defun` and `defun is not defined.` So for 32 of the 33 forms |
| `(describe-function "current-module")` | `Function: current-module`, `[current-module] ()`, `No documentation available`: the hand-written table has an entry under that name. The page calls a form a function |
| `(describe-function "deftest")`, a macro a daemon holds | `deftest is not defined.` |
| `(defmacro name params "docstring" body)` | The docstring is read and dropped. The macro value keeps its name only (`src/tlisp/types.ts:153` on `main`) |
| The signature of a form | Nothing shows the field `description` of the table of the forms (`src/tlisp/evaluator/special-form-dispatch.ts:62`), and nine of its 33 entries do not say what the evaluator accepts (3.2) |
| The manual | The T-Lisp manual (`docs/tmax/tlisp.info`, 45 nodes) has an entry for 21 of the 33 forms and none for 12 (3.3). The help never reads it |

## 3. The rule

### 3.1 `describe-form-data`

A new primitive, `describe-form-data` (`src/editor/api/describe-ops.ts:304`): `(describe-form-data NAME)`. NAME is a string, and the only argument. It answers a hashmap, or nil.

| The name is | What it answers |
|---|---|
| A special form of the table (the first thing asked: at the head of a list the evaluator runs the form, whatever else is bound under the name, `src/tlisp/evaluator.ts:851`) | `name`, `kind` `special-form`, `signature`; `text` and `node` when the manual has an entry for it; `manual` `not-installed` when the file of the manual cannot be read |
| No special form, and a macro is reached by the resolver of a name (the global environment, then the public name of a module, then the unique export of the loaded modules: the door of a function, `src/editor/editor.ts:2426`) | `name`, `kind` `macro`, `signature` (the name and its parameters in parentheses, as the page of a function writes them), `text` (its docstring) when it has one, `module` when a module exported it |
| Anything else: a function, a variable, a name nowhere, the empty name, a name that is a property of every object (`constructor`) | nil |

A call with no argument, with two, or with a value that is not a string is an error. The table is asked by a property of its own, so `constructor` and `toString` are no forms.

Tab and S-Tab on a page of the help put the cursor on the first character of the name in brackets of a reference, wherever the brackets begin on their line (`help-goto-ref`, `describe.tlisp:646`): before, they went to the second cell of the line, which is a space on a line that begins inside an example. A reference whose brackets left its page since its references were read puts the cursor on its line, at the first cell the line has: the search answers an empty list for a valid pattern that matches nothing, and no element of it is read.

### 3.2 The signature

The page writes the field `description` of the table of the special forms. RFC-052 section 6.5 names two entries that say less than the evaluator accepts (`defun`, `defvar`). Each of the 33 was checked against the evaluator (`GRADE/428/probe/arity.json`, `arity2.log`, and the rows of S-1): nine do not say what it accepts. The nine are written as the evaluator accepts them, in the table itself, so the table stays the one source:

| Form | The field on `main` | The field now | Where the evaluator says so |
|---|---|---|---|
| `defun` | `(defun name params [docstring] body...)` | `(defun name params [docstring] [(interactive)] body...)` | `src/tlisp/evaluator/form-shapes.ts:402` |
| `defvar` | `(defvar name value)` | `(defvar name value [docstring])` | `src/tlisp/evaluator.ts:2238` |
| `defmacro` | `(defmacro name params body...)` | `(defmacro name params [docstring] body)` | `src/tlisp/evaluator.ts:1784`: exactly one body form, and a docstring before it |
| `condition-case` | `(condition-case handler body...)` | `(condition-case var body-form (condition (var) handler-body...)...)` | `src/tlisp/evaluator.ts:2635`: the variable comes first, then one body form, then the clauses |
| `assert-type` | `(assert-type value type message)` | `(assert-type value type)` | `src/tlisp/evaluator.ts:2480`: two arguments; a third is never read |
| `require-module` | `(require-module "name")` | `(require-module name [:as alias \| :import (symbols...)])` | `src/tlisp/evaluator/module-forms.ts:309` |
| `assert-error` | `(assert-error body...)` | `(assert-error form)` | `src/tlisp/evaluator.ts:2586`: exactly one form |
| `defmodule` | `(defmodule name (export ...) body...)` | `(defmodule name [(export ...)] body...)` | `src/tlisp/evaluator/module-forms.ts:161`: a name and a body; the export is not asked for |
| `async-let` | `(async-let bindings body...)` | `(async-let bindings body...) — the asynchronous evaluator only` | `src/tlisp/evaluator.ts:852`: a synchronous evaluation (the module loader, the path of a command in the tests) takes it for the call of a function, and there is none; the asynchronous evaluator (`executeAsync`, which the `eval` of a daemon runs) has the form |

The other 24 are as the table has them, their notes included (`(unquote expr) — quasiquote-only`).

### 3.3 The text of the manual

The text is the entry of the form in the T-Lisp manual (`tlisp.info`), read as the reader of manuals reads it: the same reading of the file as `info-parse` (`src/editor/api/info-nodes.ts`), the nodes of the manual in the order of their file. An entry begins at a line ` -- Category: [Form ]NAME` (`info-nodes.ts:104`), whatever its category, and ends before the head of the next entry or before the first line after it that begins at its first cell (a title of the manual) (`info-nodes.ts:130`). Its head line is not shown: the page has the signature of the table. Each line loses the margin the manual puts before it: five cells before a line of text, ten before a line of an example. The answer names the node the entry is in.

The manual has an entry for 21 of the 33 forms: 12 in the node Special Forms (`quote`, `if`, `let`, `lambda`, `defun`, `defmacro`, `progn`, `cond`, `defvar`, `defmodule`, `require-module`, `set!`), 3 in the node Quasiquote System (`quasiquote`, `unquote`, `unquote-splicing`), and 6 under the category Function (`setq`, `current-module`, `provide`, `featurep`, `require`, `assert-error`). The 12 others have none: `let*`, `while`, `async-let`, `when`, `unless`, `return-from`, `assert-type`, `condition-case`, `unwind-protect`, `dolist`, `and`, `or`. The test reads the two lists from the file of the manual (S-2); the two counts of this paragraph are of the day of the build.

When the file of the manual cannot be read, the answer of a form has its name, its kind and its signature, `manual` `not-installed`, and no `text` and no `node` (`src/editor/api/describe-ops.ts:325`): the page must not say that the manual has no entry.

What a page costs: nothing at a frame, since a page is made when it is asked for. On a warm daemon the text of the page of `defun` (the signature and the entry of the manual) takes 2.17 ms a call from the binary and 2.38 from the source tree; the page of `when` 0.47 and 0.53; the page of the function `help-follow` 10.85 and 15.78; the page that `main` made for `defun` (`defun is not defined.`) 0.15 (`GRADE/428/evidence/<before|after|after-source>/pictures.txt`, section C).

### 3.4 The page

`help-form-text` (`src/tlisp/core/commands/describe.tlisp:173`) makes the page from the answer of the primitive. It is known inside its module only. `help-function-text` (`describe.tlisp:200`) asks the primitive first, so `describe-function`, the key Enter of the help buffer and a program (by `help-function-text`) show the page.

A special form:

```
Special form: defun

(defun name params [docstring] [(interactive)] body...)

Define a named function in the current environment.
(defun square (x)
  (* x x))
(square 5)  ; => 25

— Manual —  T-Lisp manual, node “Special Forms”
```

- The title is `Special form: NAME`. The third line is the signature.
- A form with an entry has the text of the entry, a blank line, and the line of the manual: `— Manual —  T-Lisp manual, node “NODE”`.
- A form without one has one line instead of the text and the line of the manual: `The T-Lisp manual has no entry for this form yet.`
- When the manual is not installed on the editor, the line is instead: `The T-Lisp manual is not installed on this editor: it cannot show the entry of this form.`
- The text of the manual has the names of functions put in brackets, as every text of a documentation on a page has (`help-linkify`): the example of `progn` shows `[buffer-insert]` and `[cursor-move]`, Tab and S-Tab put the cursor on the first character of such a name, wherever its brackets begin on their line (`help-goto-ref`, `describe.tlisp:646`), and Enter follows it.
- The brackets of the signature are the notation of an optional part (`[docstring]`, `[else]`): they are no reference. On the page of a special form the third line has no name in brackets for the faces (`describe.tlisp:124`) and for Tab and S-Tab (`help-detect-references`, `describe.tlisp:586`).

A macro is the page of a function with `Macro: NAME` as its title: the signature, the docstring (or `No documentation available`, as the page of a function says), `From module: …` when a module exported it, the Source section (`help-source-location`, the excerpt of the file that holds the form), and the References.

Faces (the rule of SPEC-423 piece 1): the title of the page is bold. The line of the manual has its title `— Manual —` bold and the rest plain: a line that begins with a title of a section and goes on after two cells is a title followed by its text (`help-inline-title-width`, `describe.tlisp:135`). The other spans are those of the page of a function.

### 3.5 A macro keeps what a function keeps

`defmacro` keeps three fields on the macro value, as `defun` does on the function value (`src/tlisp/evaluator.ts:1905`; the type `TLispMacro`, `src/tlisp/types.ts:164`): `docstring`, `parameters` (as written, `&rest` included) and `definitionLocation` (the line and the column of the name, and the revision of the source). The page reads the docstring and the parameters through `describe-form-data`. The definition location is for the page of the source (RFC-052, 6.1: #426, not on `main`); nothing reads it in this phase.

The form of a macro does not change: one body form, with a docstring before it or without.

The editor holds no macro at its start. A daemon loads the test framework (`loadTrtFrameworkSync`, `src/server/server.ts:226`), whose six `defmacro` forms give five macros of the global scope (`deftest`, `deftest-async`, `trt-run`, `trt-run-json`, `use-fixtures`) and one of the module `editor/trt/assertions` (`defassertion`). The five have a page by their bare name on a daemon.

## 4. Completion Criteria

Each numbered, with tests in `test/unit/special-forms-428.test.ts`, `test/unit/macro-page-428.test.ts`, `test/unit/info-nodes-428.test.ts`, `test/unit/help-page-faces.test.ts` and `test/unit/special-forms-428-real.test.ts`.

- **S-1 — `describe-form-data` for a special form.** The table has the 33 forms, and each answers a hashmap with `name`, `kind` `special-form` and `signature`; each of the 33 signatures is written out in the test and is the field `description` of the table. The nine signatures of 3.2 differ from the field of `main`; the other 24 are the field of `main`. Each of the 33 is as the evaluator accepts it: for each form the test evaluates the forms its signature admits and gives the evaluator the forms it does not admit — 30 forms have a row that says no, and the three that take any number of forms (`progn`, `and`, `or`) have none; `async-let` is admitted by the asynchronous evaluator and refused by a synchronous one. A name that is a property of every object is no form: the primitive answers nil and the page says that the name is not defined.
- **S-2 — the text of the manual.** For each form that has an entry in `tlisp.info` — read by the test from the file, by a reader of its own — `text` is the lines of the entry after its head, without the margin, and `node` is its node. For each form without an entry the two are absent. The test counts the two sets from the file: 21 and 12 on the day of the build, and the 12 of the node Special Forms are among the 21 (M6). Six entries are written out by hand. On a manual written for the test: an entry ends at the head of the next entry, at a title of the manual and with its node; a name is matched whole (`if` is not `ifx`); the blank line inside an entry stays; a line of three cells loses them and one of an example that goes on keeps its two. A file that is not there has no text and no nodes. Without the manual, the primitive answers the kind and the signature of a form, neither `text` nor `node`, and `manual` `not-installed`; the T-Lisp manual is the one asked for. The page of a form then says that the manual is not installed on this editor — for `defun`, which the manual has an entry for, as for `when` — and never that the manual has no entry; the page of a macro and the page of a function are as with a manual.
- **S-3 — the page of a special form.** `(describe-function "defun")` shows the page of 3.4, exactly. For each of the 33: the title is `Special form: NAME`, the third line is the signature, a form with an entry has its text and the line of its manual with its node, a form without one has the one line; the names in brackets on the 33 pages are two, both in the example of `progn`, and both are functions. A function, a variable or a macro bound under the name of a form does not take its place: after a `defun`, a `defvar` or a `defmacro` of that name at the global scope the form still runs and the page is still the page of the form. Where `main` said that the form is not defined, or called it a function, the page is the page of the form: the 33 pages changed, and no other. Tab and S-Tab find no reference on the page of `defun`; on the page of `progn` they walk the two names of its example and no other line, and put the cursor on the fourth cell of each line, where each name begins (`symbol-at-point` reads the name); on a page whose reference begins at the first cell Tab lands on the second, as before. Tab, then Enter, follows to the page of that function; `l` comes back to the page of the form; `r` goes to the page of the function again. A reference whose brackets left its page after its references were read is no error: the cursor goes to its line, at the first cell the line has.
- **S-4 — a macro keeps its docstring, its parameters and its location.** A macro defined at the global scope with a docstring keeps it, its parameters as written and the place of its name, with the revision of its text; one defined without a docstring keeps its parameters and its place, and no docstring. A macro defined in the file of a module keeps the same three, and its revision is that file. The six `defmacro` forms under `src/tlisp/core` are six: each has one body form and at most a docstring before it; before the framework is loaded the editor holds no macro value (every binding of the chain of the global environment and of every loaded module is read); loaded as the daemon loads it, the editor holds the six and no other, and each keeps its parameters and the place of its name.
- **S-5 — `describe-form-data` for a macro.** A macro a module exports answers `kind` `macro`, its signature, its docstring and its module, by its bare name and by `module/name`; one without a docstring answers no `text`. A macro defined at the global scope answers the same without a module; the five macros the test framework defines at the global scope answer. A function, a variable, a name nowhere, the empty name and a macro only its module defines answer nil. A call with no argument, two arguments or a non-string is an error. On an access of the test: a macro that keeps nothing but its kind answers its name and an empty parameter list.
- **S-6 — the page of a macro.** `Macro: NAME`, the signature with its parameters, the docstring, `From module:`, the Source section with the excerpt of its definition, and the References; a macro without a docstring says `No documentation available`. A macro defined at the global scope has no module, no source and no references; `deftest`, once the framework is loaded, has its page. The page of a function does not change: a function and a macro under one name give the page of the function, and the primitive answers nil.
- **S-7 — a program reads the page.** `help-function-text` answers a string for a form with an entry, a form without one and a macro, by its bare name and by `module/name`, and changes no buffer, no mode and no cursor.
- **S-8 — the other pages.** The pages of the two modes, of apropos-documentation for `terminal`, of helpgrep, of a function, of a name nowhere, of a variable of a module and of a key bound and unbound are the record of `main` (`test/fixtures/help-428/pages-of-main.json`, 47 pages). The pages that change, each by what this spec adds: apropos for `form` has one row more, that of `describe-form-data`; apropos for `describe` has the same row and the row of `describe-function` with its new docstring; apropos-documentation for `form` has three rows more, those of the three functions whose docstring this change rewrote (`help-function-text`, `describe-function`, `help-detect-references`). The pages of #424 and of #425 are compared with their own records by their own test files, which run with the tests of the branch.
- **S-9 — the faces.** On the page of a form: the title of the page is bold, the title `— Manual —` of its line is bold and no other cell of that line, and no other cell of the page has a face but a name in brackets. A line that begins with a title and goes on after two cells has its title bold; a line with one cell after its dash, a line that begins with a dash and no space, and a line that ends with a dash and begins with none have no face. On the page of a macro: the title, the titles of the sections, the path of the Source line and the names in brackets, and nothing else.
- **S-10 — the real path.** The terminal client in a pseudo-terminal of 80 by 24, on a daemon of this process: `SPC h f`, `defun` and Enter show `Special form: defun`, the signature and the sentence of the manual on the screen; `SPC h f`, `deftest` and Enter show `Macro: deftest`.
- **S-11 — the gates.** The typecheck of the four projects; the tests of the branch; the attack on the tests by mutation; the test files that read what the change touches; the full unit suite and the sweep once, on the final code, against the known failures.

## 5. Open — what nobody has decided, and what was built meanwhile

- **How many forms the manual has an entry for.** Decision 4 says "the 12 that have an entry" and counts the node Special Forms. Nine more forms have an entry elsewhere in the same manual, three under `Special: Form` and six under `Function` (3.3). Built: the 21 have the text of their entry and the 12 others the line that says the manual has no entry yet. To print that line for a form the manual documents would be false. If the node Special Forms alone was meant, it is one condition in `manualEntry`: say so.
- **The signatures of 3.2.** The RFC names `defun` and `defvar`. Seven more entries of the table did not say what the evaluator accepts; four of them said something else (`condition-case`, `assert-type`, `assert-error`, `defmodule`), and `async-let` said nothing about the evaluator that has it. Built: the nine, each with its rows. The other 24 are copied from the table as they are, their notes included.
- **A macro only its module defines** has no page by its bare name: `defassertion` (the module `editor/trt/assertions`, once the test framework is loaded) answers `defassertion is not defined`. Decision 8 (describe it, when one module defines it) is for functions and is built in #426, which is not on `main`. When it lands, its resolver should take a macro too.
- **The list of the prompt** (`SPC h f`) offers the commands and the functions; it offers neither the 33 forms nor a macro. Enter accepts any name, so `SPC h f defun` works.
- **`documentation`** answers nil for a form and for a macro, as before: section 7 of the RFC gives it no second source.
- **The line of the manual is not a link**: Enter on it does not open the node in `*Info*`. The phase adds no key and no link (RFC-052, 6.5: "The keys. None new.").
- **The brackets of the signature are no reference** (3.4): nothing says whether `[docstring]` should lead somewhere; it is the notation of an optional part on every page of a form, and the page of a function uses brackets for a name to follow.
- **The colours of the signature and of the example** (RFC-052, 6.7) are a proposal and not a phase.
- **The text of the manual has the names of functions in brackets**, as every text of a documentation on a page has (3.4). On one page it changes an example: the example of `progn` shows `([buffer-insert] "Hello")`, which is not code as it stands, and Enter on the name opens the page of the function. M6 says that the page has the text of the manual. If the text must be shown as the manual has it, it is one call to take out (`help-linkify` in `help-form-text`).
- **The place of a macro in a text evaluated without a name.** The daemon evaluates the files of the test framework without a name (`loadOne`, `src/tlisp/trt/bootstrap.ts:319`), so the revision that `deftest` keeps names no file: the page of `deftest` has no Source section. That is the finding of #426 for the files of the bindings and of the user; it is not changed here.
- **Seen on the way, not changed:** (1) `(defmacro name params FORM body)` — five elements whose fourth is not a string — is accepted, and `FORM` is dropped without a word (`src/tlisp/evaluator.ts:1795`); no file under `src/tlisp/core` writes it (S-4 counts the forms). (2) `(require-module name :flag x)`, a flag that is neither `:as` nor `:import`, is accepted and the flag is never read (`src/tlisp/evaluator/module-forms.ts:366`). (3) In a string of T-Lisp two backslashes give none to the engine: the pattern of the link faces (`help-set-faces-from`, `describe.tlisp:122`, written with two) is read as `[[a-zA-Z][-a-zA-Z0-9]*]`, a class that also matches a letter followed by `]`; the scan of the references (`help-scan-references`) has its pattern in TypeScript and is exact. `help-goto-ref` writes its pattern with four (`GRADE/428/probe-goto-3.log`).

## 6. What this spec does not change

- `describe-function-data`: nil for a form and for a macro, as before.
- The page of a function, the page of a variable, the page of a key, the page of a mode, helpgrep and the reader of manuals. `info-parse` reads a file through the same function as the page of a form, and answers what it answered.
- The form of `defmacro`, and what any special form accepts: nine notes of the table are corrected, no evaluator.
- The bindings of `SPC h f` and `C-h f`, and the keys of the help buffer.
