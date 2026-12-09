# SPEC-433: a script reads its own arguments with `command-line-args`

**Status:** Proposed 2026-12-10. Issue: #433, row 1 of L1 (`L1-ORDER.md`). The form is stated by RFC-018 (`docs/rfcs/RFC-018-tlisp-scripting-primitives.md`, lines 173 to 200, Step 1.3) and by SPEC-058 (`docs/specs/SPEC-058-tlisp-adw-portability-primitives.md`): a function `command-line-args`, the words after the script or after the expression of `-e`, an option of the standalone interpreter. One MUST of RFC-018 is not built by this row and is left to the user (section 5, item 2). The user decided on 2026-12-10: the goal is L3, the first step is L1, the work is built in tmax. The user decided nothing about the name of this function or about a variable: section 5 says what stays a proposal.

Every file and line of section 2 is from `main` at `0c774211`. The measures are the answers of the standalone on that code, through `bun src/tlisp/cli.ts`.

## 1. Goal

A script run as `tlisp script.tlisp a b` reads `a` and `b`. In T-Lisp, `(command-line-args)` gives the arguments of the program as a list of strings. The arguments are not parsed: a word that begins with a dash is a word.

## 2. What is on main today

- `src/tlisp/cli.ts:79` reads `const [first, second] = argv`. A script gets its text and nothing else (`runScript`, `:64`): `tlisp script.tlisp "" script.tlisp` runs the script once and the two words after it are dropped.
- `command-line-args` is bound in no profile. In the standalone it answers `error[TL1001]: Undefined symbol: command-line-args` and the exit code 1. The name occurs in `src/`, `test/`, `bin/`, `scripts/` and `tmax-use/` nowhere; in `docs/` it occurs in four files: RFC-018, the index of the RFCs, SPEC-058, and the index of the specs (the row of SPEC-058, `docs/specs/index.md:54`).
- `--help` prints `Usage: tlisp [options] [script.tlisp]` and three examples. It says nothing about arguments.
- The words of a command line are a fact of the process: no primitive of T-Lisp gives them. So the change is a primitive of TypeScript.
- `src/tlisp/sys-ops.ts:13` holds the options of the system primitives: `allowProcess`, `allowShell`, `exit`, `env`. `env` and `exit` are given to the profile by `src/tlisp/profiles/standalone.ts:15`.
- `defineBuiltin` (`src/tlisp/interpreter.ts:362`) takes a name and a function, and no docstring: `(doc 'getenv)` prints `getenv` and `(no docstring)`. So no primitive of the standalone has a docstring today.
- `defineBuiltin` registers the function in `builtinsEnv`, "so modules can see editor primitives".
- A string prints between quotes: `(print (list "a" "b"))` prints `("a" "b")`. RFC-018 writes that `tlisp -e '(print (command-line-args))' a b c` prints `(a b c)`. With the print of today that command writes two lines, `("a" "b" "c")` and `nil`: the second is the value of the expression, which `-e` prints after every expression. Its first acceptance line, `(princ (string-join " " (command-line-args)))`, prints `a b c` as the RFC writes.
- With a piped standard input the REPL reads the first line and drops the lines after it: on that code, `(+ 1 2)`, `(+ 3 4)` and `(exit)` on three lines print `3` and the process does not end in 20 seconds (`GRADE/433/evidence/repl-pipe-before.log`). This defect is before the change and is not changed by it (section 6).

## 3. The rule

### 3.1 The function

`(command-line-args)` takes no argument and gives a list of strings: the arguments of the program, in the order of the command line, each word as it is written. It gives an empty list when there is none. One argument is an error: `command-line-args requires 0 arguments`.

The function is a primitive of TypeScript in `src/tlisp/sys-ops.ts`. It parses nothing.

### 3.2 Where the words come from

| The command | The arguments |
|---|---|
| `tlisp script.tlisp a b` | `a`, `b`: every word after the name of the script |
| `tlisp -e '(+ 1 2)' x y` | `x`, `y`: every word after the expression of `-e` (`--eval` is the same option) |
| `tlisp` (the REPL) | none |
| `tlisp --help`, `tlisp -h`, `tlisp --version` as the first word | none: nothing is evaluated |

There is no separator: after the name of a script, `--help`, `-e` and `--version` are words. RFC-018 makes a word that begins with a dash an argument (its MUST for `--feature`), and its question Q3 leans towards no separator. Before the name of a script they stay the options of `cli.ts`, as today: `-h`, `--help`, `--version` and `-e` are read by `cli.ts` and are not changed.

An empty word is one argument. A word with spaces is one argument. A word that looks like a number is a string.

### 3.3 The option of the interpreter

`StandaloneSysOptions.argv?: string[]` is the option. `createStandaloneInterpreter({ argv })` makes the function give those words; without `argv` the list is empty. `cli.ts` gives `argv.slice(1)` to a script and `argv.slice(2)` to `-e`. The REPL is started with no `argv`.

### 3.4 What does not change

- The editor profile: this row adds the name in `registerSysPrimitives` only. In `src/` its one caller is `registerStandaloneProfile`, at `src/tlisp/profiles/standalone.ts:105`. `createStandaloneInterpreter` calls that (`:116`), and `cli.ts` and `repl.ts` are the two files of `src/` that call `createStandaloneInterpreter`; no file of the editor does. The name `command-line-args` is not added to the editor (section 5).
- The behaviour of the editor with the names it has today.
- `-e`, `-h`, `--help`, `--version` and the REPL of `cli.ts` as they read the first words of the command line.
- No type of `src/tlisp/types.ts`, no special form, no evaluator.

### 3.5 The docstring

`(doc 'command-line-args)` gives the docstring of the function. `defineBuiltin` takes none, so `sys-ops.ts` puts the docstring on the function value that `defineBuiltin` made: the value that `interpreter.globalEnv.lookup` gives for the name. If that value is not a function, `sys-ops.ts` throws. That cannot happen while `defineBuiltin` makes one.

### 3.6 Where the user reads it

`tlisp --help` says it. The manual says it in two places of `docs/tmax/tlisp.texinfo`: the section "CLI Usage" of its chapter "Standalone Runtime", and its section "System" of the reference of the functions (the entry `command-line-args`). `docs/tmax/tlisp.info` is built from it. On main that file was behind its source: it was last written in `21f8ce32`, and `tlisp.texinfo` changed in `cc864a70` and `28d1dd51`. So the rebuilt file carries also what those two commits had left out of it: the entry of `sort`, which names `stable-sort` as its alias, and the entries `column-after-chars`, `column-before-chars` and `char-joins-before`. The help of the editor reads that file (`src/editor/editor.ts:2174`), and `build:tmax` embeds it (`package.json`): they show those entries from this row on. In the REPL, `(apropos "command-line-args")` gives the name.

The lines this row adds to `tlisp.texinfo` sit above the four matches of `defun` that the page of `helpgrep-run defun` shows in the help of the editor. That page gives a line number a match, so its four numbers move (902 to 909, 907 to 914, 1004 to 1028, 1005 to 1029; measured in `GRADE/433/probe-helpgrep-1.pages.txt`). The text of its matches does not change. No other page of the record of #428 changes.

## 4. Completion Criteria

Each criterion of S-1 to S-9 is one test or more in `test/unit/command-line-args-433.test.ts`, but the last sentence of S-9, which is one row of `test/unit/special-forms-428.test.ts`; S-10 and S-11 have no test there: their records are under `GRADE/433/`, which is not tracked. The branch keeps the criteria and not their logs. The rows of S-1 to S-7 and the first row of S-9 run the real entry point, `src/tlisp/cli.ts`, in a child process with a private `TMPDIR`, a private `HOME` and a private socket. The rows of S-8 and the second row of S-9 read an interpreter and the manual in the process of the test.

- **S-1 — a script reads its arguments.** A script whose one form is `(princ (string-join " " (command-line-args)))`, run as `tlisp s.tlisp a b c`, prints `a b c` and exits with 0 (RFC-018, acceptance 1). A script that prints `(command-line-args)`, run as `tlisp script.tlisp --feature "add foo"`, prints `("--feature" "add foo")`: no flag is parsed.
- **S-2 — strings, in order.** Run as `tlisp s.tlisp b 42 a`: `(length (command-line-args))` gives 3, `(command-line-args)` gives `("b" "42" "a")`, and `(stringp (nth 0 (command-line-args)))` gives `t`.
- **S-3 — none, and the words as they are written.** With no word after the script, `(null (command-line-args))` gives `t` and the length gives 0. With the words `""`, `two words` and `x`, the list is `("" "two words" "x")`. With the words `-e`, `--help` and `(+ 1 2)` after the script, the list is `("-e" "--help" "(+ 1 2)")` and the script runs.
- **S-4 — with `-e`.** `tlisp -e '(length (command-line-args))' x y` prints 2 (RFC-018, acceptance 2). `tlisp -e '(print (command-line-args))' a b c` writes exactly two lines, `("a" "b" "c")` and `nil`: the first as the body of #433 states, the second the value of the expression. `tlisp -e '(length (command-line-args))'` prints 0. `--eval` is the same option: `tlisp --eval '(length (command-line-args))' x y` prints 2.
- **S-5 — the REPL.** The entry point with no argument, on a pipe of one form `(progn (print (command-line-args)) (exit))`, prints `()` and exits with 0.
- **S-6 — one list for the whole program.** A script loads a module by `require-module`, defines a function `second-word` and prints one list of three answers, each read from `(command-line-args)` in another place: its own function gives the second word, `first-word` of the module gives the first, and `count-words` of the module gives the number of words. Run with the words `a` and `b`, it prints `("b" "a" 2)`.
- **S-7 — the primitive.** `(command-line-args 1)` exits with 1 and its error names the function and says 0 arguments. `(doc 'command-line-args)` prints a docstring and not `(no docstring)`. `(apropos "command-line-args")` holds the name once.
- **S-8 — the option of the interpreter.** `createStandaloneInterpreter()` gives the empty list; `createStandaloneInterpreter({ argv: ["--feature", "add foo"] })` gives the two words as strings, and the same on a second call. A `TLispInterpreterImpl` made alone has no such name: its error is `Undefined symbol: command-line-args`.
- **S-9 — the help and the manual.** `tlisp --help` and `tlisp -h` exit with 0, and their text has the usage line `tlisp [options] [script.tlisp [ARG...]]`, names `command-line-args` and has the example `tlisp script.tlisp --feature "add foo"`. In `docs/tmax/tlisp.texinfo`, the chapter "Standalone Runtime" (from its `@node` to the `@node` of the next chapter) names `command-line-args`, and the reference of the functions has the entry `@deffn Function command-line-args`. In `docs/tmax/tlisp.info`, the node "Standalone Runtime" names it, and so does the entry of the reference of the functions. The page of `helpgrep-run defun` of the help of the editor differs from the record of #428 by its four line numbers only; the row of S-8 of SPEC-428 names it among the pages that change.
- **S-10 — the gates.** The typecheck of the four projects; the tests of the branch; the attack on the tests by mutation; the test files that read what the change touches; the full unit suite and the sweep once, on the final code, clean against the known failures.
- **S-11 — the live proof, recorded.** The two acceptance commands of RFC-018 and the row of S-6, run by the binary of this worktree (`bun run build:tlisp`, then `./dist/tlisp`) in a private `TMPDIR` and `HOME`, and the same script by a binary built from the source of `main` `0c774211` for the "before". A tenth command on each binary: a script whose shebang names that binary by its path, started by its own name with `a b c` after it. On the binary of this worktree it prints `a b c`; on the one of main it answers the undefined symbol. The manual shows `#!/usr/bin/env tlisp`; that spelling needs `tlisp` on the PATH of the user and is not run. The logs are under `GRADE/433/evidence/`.

## 5. Open

Proposals and questions. The user decides; nothing here is built.

1. **A second way: a variable `*args*`.** The first plan of this row proposed a variable `*args*`, the name CLISP gives (`ext:*args*`). CL has no standard name for the arguments of a program. It is not built.
2. **Does the editor profile get the name?** RFC-018 makes it a MUST that `(command-line-args)` gives `nil` in the editor (`docs/rfcs/RFC-018-tlisp-scripting-primitives.md:189`), and SPEC-058 says the same. This row does not build that MUST: the body of #433 asks the question and leaves it to the user (the editor has its own command line).
3. **The name of the script is not given.** A script cannot read its own path in this row. No document states how it would. The body of row 7 (#439) says that `require-module` will look in the folder of the script first.
4. **A count of the arguments is not built.** RFC-018 names `(command-line-args-count)` as optional. `(length (command-line-args))` gives it.

## 6. Seen on the way, not changed

With a piped standard input the REPL reads the first line, drops the lines after it and does not end (measured on `main` `0c774211`: `(+ 1 2)`, `(+ 3 4)`, `(exit)` prints `3` and waits). The row of S-5 gives the REPL one form because of it. The primitives of the standalone have no docstring (`(doc 'getenv)`): only the function of this row gets one.
