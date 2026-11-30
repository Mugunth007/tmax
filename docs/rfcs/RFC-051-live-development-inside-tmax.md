# RFC-051: Live development inside tmax — the exploration

**Status:** Proposed 2026-11-30. An exploration, not a design. Decided by the user on 2026-11-30: the nine decisions under "Decisions of the user". Two of them fix what is built first (D8: the `*tlisp-repl*` buffer) and its name (D9). The order of the other steps in §7 is a proposal. Nothing is approved beyond the nine decisions, and no step is implemented before the user decides on it.

**Related:** [RFC-042](RFC-042-agent-aware-workspaces.md) (hosting the agents: the terminal, layout tabs, the control verbs; decided, no code on main), [RFC-043](RFC-043-tlisp-debugger.md) (the T-Lisp debugger: phase 1 partly built), [RFC-047](RFC-047-daemon-as-agent-control-surface.md) (the daemon as a control surface; §4.9 the window policy, decided), [RFC-048](RFC-048-the-pipeline-as-a-program.md) (the pipeline as a program: what is graded), [RFC-049](RFC-049-adw-mode-in-tmax.md) and [RFC-050](RFC-050-adw-mode-open-parts.md) (the adw mode), [RFC-014A](RFC-014A-shell-mode.md) (the shell), [RFC-045](RFC-045-fikra-ollama-backend-tabled.md) and [RFC-046](RFC-046-fikra-shared-machinery-modules.md) (fikra), #367 (the debugger), #351 (the exit status of a terminal), `src/tlisp/core/commands/eval.tlisp`, `src/tlisp/core/commands/describe.tlisp`, `src/tlisp/core/commands/debugger.tlisp`

Every line number is from this worktree, at `d8924215`. Paths are relative to its root, with these short forms. Under `src/editor/`: `editor.ts`, `error-report.ts`, `api/`, `handlers/`, `runtime/` and `functional/`. Under `src/tlisp/core/`: `commands/` and `fikra/`. `tlisp/` is `src/tlisp/`; `cli/`, `client/`, `server/` and `core/` are under `src/`. "RFC-043 §6.4" is a section of another document; "§4.2" is a section of this one.

**The name of the REPL.** The buffer is `*tlisp-repl*`, the command that opens it is `tlisp-repl`, and its mode is `tlisp-repl-mode` (D9). Where this document says "the `*tlisp-repl*` buffer" it means that buffer. "REPL" alone is the name of the kind of tool, as in the words of the user.

Five statements are marked *measured*: the four probes of §4.2 and one statement of §4.4. Each was run on 2026-11-30 with the bare interpreter, `bun src/tlisp/cli.ts -e '…'`, on this worktree. No editor was started and no socket was used. Everything else about the code was read.

## Decisions of the user

The user answered eight questions of this exploration on 2026-11-30, each through a question with options, and took a ninth decision later the same day. Each is final. D1 to D8 are quoted as the order of the lead gives them; D9 is quoted as the lead wrote it to this tab. No other part of this document may call something a decision of the user.

**D1. Testing and production = "Private first, then yours":** An agent tries a change live in a private tmax of its own. When it works, the same change is applied live to the editor the user works in, with the permission of the user. No rebuild, no restart, in either.

**D2. The editor of the user = "Allow once per session":** The user allows an agent once per session; after that its changes go in without asking. The user can take the permission back and see what it changed.

**D3. The agent inside = "A terminal in tmax":** A session (claude, codex) in a terminal of tmax, as the trial runs it. It works with any agent tool. It needs the hosting layer of RFC-042, which is not built.

**D4. The REPL = "You first":** The ielm-like buffer is for the user at the keyboard, built on the evaluation that exists today. An agent gets the same buffer later, by its keys.

**D5. A live change and a file = "A file, to count":** A live change is for trying. It counts when it is in a file (a module, the init file) that survives a restart. The instance can show what changed live and is not yet in a file.

**D6. Tests and grade = "Same bar as today":** A change is tried live, then written as code on a branch with its tests, graded by codex to 9 and landed on main as today. Only then is it applied to the editor of the user.

**D7. The REPL and the debugger = "One REPL":** When the debugger pauses, that same buffer is where the user looks at variables, redefines a function and continues. This is the nested command loop of RFC-043.

**D8. What is built first = "The REPL buffer":** For the user, on the evaluation that exists today. It needs no runtime change. The results of the trial can change what comes after it, not this.

**D9. The name of the REPL = "tlisp-repl":** The buffer is `*tlisp-repl*`, the command is `tlisp-repl` and the mode is `tlisp-repl-mode`. The lead wrote it to this tab so: "the name of the REPL is tlisp-repl. Buffer star tlisp-repl star, command tlisp-repl, mode tlisp-repl-mode."

**A consequence of D1 and D6 together, not a decision.** A change reaches the editor of the user live only after it is on main. The private instance is where a change is tried. The editor of the user is never a place to try.

**What the decisions settle of the reading of the lead (the next section).** D1, D3, D4 and D7 confirm the first, the third and the fourth item of that reading, and they answer what "testing and production" means. No decision confirms or corrects the fifth item, on the help tools.

## Words of the user

Six things, all of 2026-11-30, as the order gives them. They are goals, not a design.

1. "The  goal is to  move development over to tmax asap, how would it do now?"
2. "my goal is to have agents use interactive development workflows unique to lisp so that agents can in real time update the instance they are in for testing and production do you know what i mean?"
3. "another goal is to involve the repl and debugger in the interactive lisp workflow. As well as agents should becable to use all help tools to understandvthe system its in"
4. "im talking about an internal ielm-like reple in Tmax similar to emacs"
5. "run the trial"
6. "create an rfc so that we can document this exploration"

**The reading of the lead.** The lead read the words so, and told them to the user:

- "The instance": one running tmax. An agent sits inside it (today: a session in a terminal of tmax) and changes that same tmax while it runs. It defines or redefines a T-Lisp function, and the editor it sits in behaves differently at once, with no restart and no rebuild.
- "For testing and production": the running instance is the test system and the production system together, as in a Lisp image or a Smalltalk image.
- "The REPL": the `*tlisp-repl*` buffer, a buffer inside the editor like the ielm buffer of Emacs (the name is D9). NOT the script `scripts/repl.ts`.
- "The debugger in the workflow": after an error, the loop is: look at the stack, look at a variable, redefine, run again, without leaving the editor and without losing the state.
- "The help tools": the system tells an agent about itself, as it tells a human today.

**The trial.** The user decided that the trial runs: a tab drives a private editor through a pseudo-terminal and starts an agent inside a terminal of tmax, and both run with permissions skipped. §5 gives its method and its results.

## 0. Summary

An agent sits in a terminal of tmax. It changes the tmax it sits in while that tmax runs. The user wants three things: that, a REPL and a debugger that are part of the work, and help tools an agent can use.

Today the evaluation exists and the `*tlisp-repl*` buffer does not. A form reaches the running instance by `M-:`, by `SPC e e`, by `SPC e b` and by `tmax -e` (§4.1). No buffer shows a prompt and prints a value under a form (§4.4). A search of `src/`, `test/`, `package.json` and `docs/tmax/` for `tlisp-repl` prints nothing: the name is free. A redefinition made at the top level is seen by a key and by a caller of the global environment, and not by a function of the same module (§4.2, measured). A module is loaded once and never again into the same instance (§4.3, measured). The debugger reports an error after it happened and cannot stop the program (§4.5). Each help tool has a primitive that returns a value, and the commands a human uses change the buffer that is current (§4.6).

| # | The goal | Today | Decided |
|---|---|---|---|
| 1 | The instance the agent sits in is changed live | evaluation by keys and by `-e`; one terminal; no permission | D1, D2, D3, D5, D6 |
| 2 | `*tlisp-repl*` and the debugger in the work | a script REPL on the bare interpreter; a report after an error | D7, D8, D9 |
| 3 | The help tools for an agent | a value from each `*-data` primitive; no text a program can read as a human reads it | — |

**One diagram: how the parts connect.**

```
        THE FILES  (a restart keeps them)              THE INSTANCE  (memory only)
  +------------------------------------+          +--------------------------------------+
  | ~/.config/tmax/init.tlisp          |--------->| the interpreter:                      |
  | a module file (.tlisp)             |  loaded  |   the global environment              |
  | the binary, with the modules inside|  at the  |   one environment per module          |
  |                                    |  start   | the editor: buffers, modes,           |
  |  a live change is in none of them  |          |   key strings, one terminal           |
  |  until it is written (D5)          |          +--------------------------------------+
  +------------------------------------+                      ^       |
            ^    |                                       eval |       | shows
            |    | lands on main after the             (4.1)  |       v
            |    | grade (D6)                                 |   the window of the user
            |    v                                           |   and the *tlisp-repl* buffer
  +-----------------------------+    +---------------------+---------------------------+
  | the repository: the branch, |    | THE WAYS IN TODAY:  M-:   SPC e e   SPC e b       |
  | then main                   |    |  tmax -e EXPR  ->  the eval request on the socket |
  +-----------------------------+    +---------------------^---------------------------+
                                                               | starts a process
                                     +-------------------------+---------------------------+
                                     | A TERMINAL OF TMAX (SPC !): a shell                  |
                                     |   claude or codex runs in it (D3)                    |
                                     |   it types  tmax -e ...  on the socket it finds      |
                                     +-------------------------------------------------------+
```

Read from the bottom. The agent sits in a terminal of the instance. It reaches the instance by an evaluation (§4.1). The evaluation changes the memory of the instance (§4.2). A file is changed only when the agent writes it, and the instance reads a module file once, at its load (§4.3).

## 1. The three goals and their measures

The measures are **proposed**. A measure is a number or an observation that shows a goal is reached. No measure was measured for this document.

| # | The goal, in plain words | The measure that shows it is reached (proposed) |
|---|---|---|
| G1 | An agent inside a private tmax defines or redefines a T-Lisp function. The editor it sits in behaves differently at its next use, with no restart and no rebuild. After the change is on main it reaches the editor of the user in the same way (D1, D6). | M1. Four callers of the redefined name give the new value at their next call: a key bound to it, `M-x`, a function of the same module, and `funcall` by name. M2. The instance lists every change made live and not yet in a file, with its count (D5). M3. No change reaches the editor of the user before the user allowed the agent in that session, and the permission can be taken back by one command (D2). |
| G2 | The user types a form in the `*tlisp-repl*` buffer, sees its value under the form, and the instance changed. After an error, the same buffer shows the stack, a variable of the frame, takes a redefinition, and the program goes on (D7). | M4. One round "type a form, see the value" takes two keys or fewer, and the value is in the buffer. M5. One round "error, stack, a variable, redefine, run again" ends with the new behaviour, and a variable and a buffer made before the error are still there. |
| G3 | An agent asks the instance about itself and gets the answer as text, with no change to the screen of the user. | M6. Each of the twelve rows of §4.6 answers a program with the text a human reads, as a value. M7. After each call the current buffer of the user and its cursor are as before. M8. The agent solves the task of §5 (step k) by asking the instance only, and names no guess. |

## 4. What exists today

### 4.1 The ways a T-Lisp expression reaches the running instance

| # | The way | Sync? | Where the value goes | On an error | Where |
|---|---|---|---|---|---|
| 1 | `M-:` `eval-expression`: a form read in the minibuffer, with a history for `M-p` and `M-n` | sync (row 7) | the status line `=> <value>`, and `*Messages*` | the status line `Eval error: <message>`, and a line in `*Messages*` | `commands/eval.tlisp:18-29`, `:39-51` |
| 2 | `SPC e e` `eval-last-sexp`: the balanced form before the cursor, **on the line of the cursor only** | sync (row 7) | the same | the same; with no form before the cursor: the status line `No sexp before point` | `commands/eval.tlisp:54-70`; `api/eval-ops.ts:152-157` |
| 3 | `SPC e b` `eval-buffer`: the whole text of the buffer, as one program | sync (row 7) | the value of the last form is not shown. The status line says `=> (buffer evaluated)` | `Eval error: <message>`. The forms before the one that failed have run | `commands/eval.tlisp:73-96`; `tlisp/interpreter.ts:294-300` |
| 4 | `eval-init-file`: reads the init file again and evaluates it | sync | no value is shown | `Init file error: <message>` on the status line | `editor.ts:2235-2238`, `:2362-2370`; `runtime/binding-runtime.ts:252-260` |
| 5 | `tmax -e EXPR`: the launcher starts an editor when none answers, then runs the client with `--eval` | async on the server (row 6) | the value as JSON on the standard output of the client, when it is not `undefined` | the client prints `Error evaluating code: <message>` and exits with 1. No report buffer opens | `cli/launcher.ts:328-336`, `:109-110`; `client/cli.ts:614-621`; `client/rpc-client.ts:228-235`; `error-report.ts:67` |
| 6 | The `eval` request of the server: one request, any client on the socket | async when the interpreter has `executeAsync` | the value as JSON, to the caller | the error with its diagnostic goes back to the caller. The reporting function does nothing for an `eval` request | `server/rpc/handlers/editing.ts:139-191`; `error-report.ts:66-67` |
| 7 | `editor-eval-tlisp`, the primitive under rows 1 to 3 | sync | a hashmap `{ok value error}`. The value is printed to one string | `ok` is nil and `error` holds the message. No position and no stack | `api/eval-ops.ts:77-146`; `editor.ts:583-593` |
| 8 | `load FILE`: reads a file and evaluates its text | sync | nil | the error of the evaluation | `api/load-ops.ts:46-74`, `:77-93` |
| 9 | The update `EvalTlisp` of the model of the editor | sync | the result goes to the caller of the command | the status line `Eval failed: <message>` | `functional/messages.ts:95-96`; `functional/update.ts:172-175`, `:185-188`; `functional/cmd.ts:68-82`; `runtime/command-runtime.ts:95-96` |

Three facts on the table.

1. **Rows 1 to 3 run on the sync evaluator.** `editor-eval-tlisp` calls `ctx.evalTlisp`, and that calls `interpreter.execute` (`editor.ts:583-585`). A builtin that works on the async evaluator only fails there.
2. **Row 5 changes the editor when none runs.** `-e` calls `ensureDaemon` before it evaluates (`cli/launcher.ts:329`). An expression meant for the editor of the user can start an empty editor instead, when that editor does not answer.
3. **Row 9 has no sender.** A search of `src/` for `EvalTlisp` finds its two messages, its cases in the reducer and in the command runner, and the two lines of `command-runtime.ts`. No file under `src/` sends the message.

A program outside the editor can also read `*Messages*` (`tmax --messages`, `client/cli.ts:418-428`) and the last errors (`--diagnostics`, `client/cli.ts:552-573`; the server keeps the last 50, `server/server.ts:172`, `:712-722`).

### 4.2 The state of the instance, and how a redefinition takes effect

**What the state is.**

| The state | What it is | Where |
|---|---|---|
| The global environment | a child of the environment of the builtins. `defun` and `defvar` at the top level define in it | `tlisp/evaluator.ts:4363-4364`; `tlisp/interpreter.ts:274`, `:313` |
| A module environment | one per module, a child of the environment of the builtins and **not** of the global environment. The registry holds name, environment, exports, path and state | `tlisp/evaluator/module-forms.ts:211-213`; `tlisp/module-registry.ts:20-28` |
| The buffers | a map on the editor, by name | `editor.ts:208` |
| The key bindings made at run time | `key-bind` keeps a command **string** per key, mode and major mode, in a map on the editor. `key-unbind` removes one | `editor.ts:659-712`, `:729` |
| The modes | a major mode per buffer, set by `major-mode-set`; the minor modes by `minor-mode-set` | `api/major-mode-ops.ts:228`, `:153`; `editor.ts:3329-3338`; `api/minor-mode-ops.ts:316` |
| The terminal | one id in `*active-terminal*` | `commands/shell.tlisp:8-10` |

All of it is in memory. `define` puts a value in a map (`tlisp/environment.ts:48-50`). I found one part of this state that the editor writes to a file: the recorded macros, to `~/.config/tmax/macros.tlisp` (`editor.ts:2304-2313`). A search of `src/` for `save-image`, `dump-image` and `save-environment` prints nothing.

**How a caller finds a definition.** At each call the evaluator looks up the head of the call in the environment of the call (`tlisp/evaluator.ts:1943`). A name is resolved in this order: a public name of a module, for a name with a slash (`:650-655`); the chain of environments (`:740`); then the one module that exports the name, when it is the only one (`:742-752`).

So a caller finds a new definition at its next call **when the definition is in a place that caller looks**.

**Measured.** Four probes on the bare interpreter.

| Probe | The expression | The result | What it shows |
|---|---|---|---|
| P1 | `(progn (defmodule probe/m (export f x) (defvar x 1) (defun f () x)) (defmodule probe/m (export f x) (defvar x 2) (defun f () x)) (list (probe/m/f) probe/m/x))` | `(1 1)` | A module that is registered is not evaluated again |
| P3 | `(progn (defmodule probe/m (export f g) (defun f () 1) (defun g () (f))) (defun f () 2) (list (f) (probe/m/f) (probe/m/g) (funcall "f")))` | `(2 1 1 2)` | A `defun` at the top level goes to the global environment. `m/g`, a function of the module, still calls the old `f` |
| P4 | `(progn (defun caller () (f)) (defun f () 1) (defvar a (caller)) (defun f () 2) (list a (caller)))` | `(1 2)` | A caller defined before the change finds the new definition at its next call |
| P5 | `(progn (defun f () 1) (defvar saved f) (defun f () 2) (list (funcall saved) (f)))` | `(1 2)` | A function value that was saved keeps the old object |

**What keeps the OLD definition.**

| # | What keeps it | Where |
|---|---|---|
| 1 | The environment of a module: its own functions look there before they look anywhere else | probe P3; `tlisp/evaluator.ts:740`; `module-forms.ts:211-213` |
| 2 | The cache of the exports of the modules. It holds the function objects as they were at the load. Its own comment says that a redefinition inside a module, without a load, reads stale there. The unique-export fallback, a public name, `funcall` with a name and the command dispatch of the editor read it | `module-registry.ts:69-86`, `:215-224`; `tlisp/evaluator.ts:743-750`, `:650-653`; `tlisp/stdlib.ts:276-290`; `editor.ts:2430-2442` |
| 3 | A function value saved in a variable, or a call that is already running | probe P5; `tlisp/evaluator.ts:1943-1966`; RFC-043 §5.13 |
| 4 | The source the debugger opens: the text as it was loaded, not the live definition | `commands/debugger.tlisp:623-647` |

**What does not keep it.** A key. A binding is a command string, and the string is evaluated at each key press (`editor.ts:700-712`; `handlers/normal-handler.ts:359-371`; `editor.ts:2518-2521`). So a key finds at once a definition made at the top level. A macro too: the parse cache keeps the form unexpanded, so a macro that is defined again is used at the next dispatch (`tlisp/interpreter.ts:186-195`).

**Taking a change back.** For a key, the earlier binding is gone: `key-bind` replaces the mapping of the same key, mode and major mode (`editor.ts:706-712`). For a function, the interpreter keeps no earlier definition on purpose. The four rows above keep the old one as a side effect, not as a way back. No primitive keeps the definition a name had before.

### 4.3 Files and the instance

| Fact | Where |
|---|---|
| The init file is `$HOME/.config/tmax/init.tlisp`, or the path given to `--init-file`. An absent default file means: the defaults, in silence | `runtime/binding-runtime.ts:212-219`, `:242-249`; `cli/launcher.ts:44`, `:121` |
| It is read and evaluated at the start, on the sync evaluator, in the global environment | `runtime/binding-runtime.ts:239-252`; `editor.ts:418`, `:3795-3797` |
| Nothing asks who wrote it. The function reads the file and evaluates it. No signature, no owner and no question about the caller is in the code of the function | `runtime/binding-runtime.ts:212-262` |
| `eval-init-file` reads it again. A `defvar` in it evaluates its value form again: `defvar` has no test for a name that is bound | `editor.ts:2362-2370`; `tlisp/evaluator.ts:2217-2254` |
| The module loader looks in this order: the embedded text, a core path, then the working folder, `TLISP_PATH`, the package roots and the user roots | `tlisp/module-loader.ts:93-105`, `:135-196` |
| A module is loaded **once**. `require-module` loads from disk only when the registry has no record, or a record that is not `loaded`. `defmodule` returns at once for a name the registry knows, whatever its state | `tlisp/evaluator/module-forms.ts:344-349`, `:206-209`; probe P1 |
| Nothing removes a record: a search of `tlisp/module-registry.ts` for `modules.delete` and `unregister` prints nothing. By reading the code, a module that failed is not loaded again in the same instance: `require-module` loads the file, `defmodule` returns at once for the failed record, and the request ends with "did not finish loading" | `tlisp/module-registry.ts` (the search); `tlisp/evaluator/module-forms.ts:344-349`, `:206-209`, `:351-356` |
| `load FILE` evaluates a file in the global environment, sync. A file of plain `defun` forms puts them there, beside the modules | `api/load-ops.ts:46-74` |
| `provide` and `featurep` keep a set of feature names | `tlisp/evaluator/module-forms.ts:59-89` |
| `build:tlisp` compiles the **standalone interpreter** to `dist/tlisp`. It is not the editor | `package.json:32` |
| `build:tmax` puts `./src/tlisp/core` into the binary as assets. In the binary, a module is loaded from the embedded text | `package.json:31`; `tlisp/module-loader.ts:140-143` |
| The revisions of phase 1: a revision is the exact text that was parsed. The loader makes one per load, the registry keeps it on the module, and the debugger keeps a handle per revision that a report names, until no report names it | `tlisp/source-identity.ts:31-39`; `tlisp/module-loader.ts:118-123`; `tlisp/module-registry.ts:26-27`, `:191-196`; `tlisp/debug-state.ts:204-210`, `:413-450` |

So a definition made live is in no file and in no revision. It lives in the memory of the instance until the instance ends.

### 4.4 The REPL: what exists, and what `*tlisp-repl*` needs

| Fact | Where |
|---|---|
| `scripts/repl.ts` calls `runREPL` | `scripts/repl.ts:8`, `:17-18` |
| `src/tlisp/repl.ts` is a REPL on the **bare interpreter**: it makes a standalone interpreter, reads a form with `readline`, evaluates on the sync evaluator, and prints the value or the diagnostic | `tlisp/repl.ts:66-74`, `:116-118`, `:92-101`, `:176-192` |
| It keeps `*1`, `*2`, `*3` and `*e` | `tlisp/repl.ts:120-136` |
| `bun run repl` is the CLI of the interpreter | `package.json:13`; `tlisp/cli.ts:73-77` |
| `run-node` and `run-python` start a Node or a Python REPL in an ordinary buffer with a subprocess. It is not a T-Lisp REPL | `commands/comint.tlisp:6-21`, `:23-30` |
| `*scratch*` is an ordinary buffer. It is made when no file is opened: empty, or with the splash text. It has no mode of its own | `main.ts:177-182`; `editor.ts:3804-3806` |
| The language has no function `eval` in the bare interpreter: `(eval …)` is "Undefined symbol". The editor has `editor-eval-tlisp`, a string in and a hashmap out | measured; `api/eval-ops.ts:77-146` |

**What the `*tlisp-repl*` buffer needs and what is missing.** A search of the whole of `src/` for `ielm`, `lisp-interaction`, `inferior-lisp`, `slime` and `cider` prints nothing. A search for the word `repl` finds the two files above, `tlisp/cli.ts`, `comint.tlisp`, and two comments of `api/eval-ops.ts`.

| `*tlisp-repl*` would need | Exists today |
|---|---|
| A buffer with a prompt | **No.** The two searches above found nothing |
| A key that evaluates the form at the prompt | **Partly.** `SPC e e` evaluates the form before the cursor, on one line (`commands/eval.tlisp:58-70`) |
| The value printed in the buffer, under the form | **No.** The value goes to the status line and to `*Messages*` (`commands/eval.tlisp:24-25`) |
| The forms kept in the buffer as a history | **No.** The history of `M-:` is that of the minibuffer (`commands/eval.tlisp:47-51`) |
| An error shown in the buffer, with its source | **Partly.** `editor-eval-tlisp` returns the message alone (`api/eval-ops.ts:121-134`). The rendered diagnostic is had by a second call, `(tlisp-last-error)` (`tlisp/interpreter.ts:91-95`). RFC-043 says that a failing `editor-eval-tlisp` updates the latest diagnostic (its check 41, `docs/rfcs/RFC-043-tlisp-debugger.md:984`). I did not run it |
| A form that spans more than one line | **No.** The scan is of the line of the cursor (`api/eval-ops.ts:152-157`) |
| The mode `tlisp-repl-mode`, with its keys | **No.** No major mode `tlisp-repl-mode` is registered (`commands/describe.tlisp:442`, `:492`, `:876` register `help`, `helpgrep` and `info`) |

### 4.5 The debugger

**What of phase 1 of RFC-043 is on main.** Items 1 and 3 to 12 are built (RFC-043 §6.4, `docs/rfcs/RFC-043-tlisp-debugger.md:852-866`). Item 2, the scheduler and the cooperative wait, is not.

| Piece | What it gives | Where |
|---|---|---|
| A stack for each evaluation, the snapshot of a failure, the arguments and the active environment of a frame, three kinds of location with the revision | the facts of a report | `tlisp/debug-state.ts`; `tlisp/debug-snapshot.ts`; `tlisp/source-identity.ts` |
| The reporting function | a command of a frame: the report of that frame and the hook `debugger-on-error`. An `eval` request: nothing, the diagnostic went back to the caller. A callback: the message in `*Messages*`, once in a row for the same message | `error-report.ts:66-93` |
| The report buffer `*Backtrace:<owner-id>*` | read-only, in `backtrace-mode`. Keys: `j`, `k`, `Enter`, `Tab`, `q`. It opens by itself only for an error made in code that is not the editor's own | `commands/debugger.tlisp:15-20`, `:396-407`, `:219-230`, `:569-588` |
| `M-x debugger-last-error` | opens the latest report of the frame | `commands/debugger.tlisp:590-599` |
| `(debugger-last-report "owner")` | the latest report of a frame, as a value a program can read | `tlisp/interpreter.ts:113-118` |
| `tmax --last-error` | the latest diagnostic, rendered. It is the result of `(tlisp-last-error)` | `client/cli.ts:574-587`; `tlisp/interpreter.ts:91-95` |
| `tmax --backtrace` | the frames of the latest error, each with its module and its position, or "(no source)". It is the result of `(tlisp-backtrace)` | `client/cli.ts:588-603`; `tlisp/interpreter.ts:142-154` |
| `tmax --messages` | the entries of the message log | `client/cli.ts:418-428`; `server/rpc/handlers/editing.ts:415-428` |
| `tmax --diagnostics` | the last errors with their code | `client/cli.ts:552-573` |
| The four flags start no editor | | `cli/launcher.ts:240-243`, `:298-303` |
| The report goes when its frame goes | | `server/server.ts:820-830` |

**What is not on main.**

- **A pause.** A search of `tlisp/evaluator.ts` and `tlisp/debug-state.ts` for `pause`, `breakpoint` and `stop point` prints nothing. After an error the frames are gone; the report holds the snapshot.
- **The scheduler.** Its design is written on a local branch and is under review. It is not on main and it is not built: a listing of `docs/specs/` for `DBG` prints nothing. RFC-043 §6.4 names the file it would be (`docs/rfcs/RFC-043-tlisp-debugger.md:855`).

**What phases 2 to 4 add to the loop.** Each row of the right column is a section of RFC-043.

| Step of the loop | Today | After phase 2 |
|---|---|---|
| Look at the stack | the report buffer or `--backtrace`, after the error | the buffer opens with the frames alive (§5.3) |
| Look at a variable | the value at the failure, from the snapshot, with `Tab` | the live local variables of the selected frame, and an expression evaluated in the frame (§6.5) |
| Redefine | by hand, with `M-:`, `SPC e e` or `-e`. The run is over | on the eval line, or by the redefine command that names its target (§5.13) |
| Run again | the key is pressed again | `1` continues; `2` returns a value from a frame; `3` goes back to the top level (§6.5) |

Phase 2 begins with the change of the runtime: every start of T-Lisp on a key press goes to the async evaluator, under design A (RFC-043 §6.5, step 1; `docs/rfcs/RFC-043-tlisp-debugger.md:1005-1016`). The user decided design A on 2026-11-29, and decided that "the performance limits must hold before the runtime change lands" (`:1527`). It is not built. Phase 3 adds breakpoints, conditions, log marks and stepping (§6.6). Phase 4 would run a frame again, and undoes no side effect (§6.7).

### 4.6 The help tools

Each tool writes for a human, and each has a primitive that returns a value. The primitives of `describe-ops.ts` "deliberately do NOT mutate editor state" (`api/describe-ops.ts:12`).

| Tool | A human, in a buffer | A program, through a value | Where |
|---|---|---|---|
| describe-function | `*Help*` | `describe-function-data "name"` gives a hashmap or nil. `callable-command-details` lists every callable | `commands/describe.tlisp:84-115`; `api/describe-ops.ts:132`; `editor.ts:1583` |
| describe-variable | `*Help*` | `describe-variable-data`, and `describe-variables-list` | `commands/describe.tlisp:191-211`; `api/describe-ops.ts:255`, `:291` |
| describe-mode | `*Help*` | `describe-mode-data` | `commands/describe.tlisp:167-188`; `api/describe-ops.ts:202` |
| describe-key | `*Help*` | `describe-key-data` | `commands/describe.tlisp:243-259`; `api/describe-ops.ts:306` |
| apropos | `*Help*` | `apropos-command "regex"` gives a list of `(name bindings docstring)` | `commands/describe.tlisp:285-304`, `:324-328`; `editor.ts:1062-1136` |
| apropos-documentation | `*Help*` | `apropos-documentation "regex"` gives `(name type docstring)` | `commands/describe.tlisp:306-322`, `:330-334`; `editor.ts:1157-1217` |
| helpgrep | `*Help*`, in the mode `helpgrep` | `helpgrep-search "regex"` gives `(file line text)` | `commands/describe.tlisp:456-477`; `editor.ts:1221-1250` |
| The info reader | `*Info*` | `info-manual-nodes "tmax"` gives a hashmap of nodes, each with its `text` | `commands/describe.tlisp:792-816`, `:787-790`; `editor.ts:1333` |
| man | `*Man*` | `man-format "topic"` gives `{text …}` or nil | `commands/man.tlisp:64-111`; `editor.ts:1721-1734` |
| The primitive documentation | a block inside the page of describe-function | `documentation-get`, `-list`, `-search`, `-categories`, `-by-category` give strings and lists. The source is a table written by hand: the file holds 49 lines of the form `name: '…'` | `api/describe-ops.ts:128-131`; `api/documentation.ts:37`, `:660-760` |
| help-source-location | the "Source" block of a page | `{file line excerpt}` or nil. It reads the file **on disk as it is now**, and skips a module whose path it cannot read | `editor.ts:1668-1696` |
| help-symbol-references | the "References" block | the modules whose source has the name as a word | `editor.ts:1698-1719` |

Three limits for a program.

1. **The commands switch the buffer.** Each command makes `*Help*` or `*Info*` the current buffer (`commands/describe.tlisp:53`, `:529`). A call from `tmax -e` changes what the user's window shows (`docs/learnings.md:268-270`).
2. **No call gives the text a human reads.** A program can compose it from the values of the third column, or read the buffer after the command. The second way changes the buffer (limit 1).
3. **A definition made live has no source for these tools.** `help-source-location` searches the files of the loaded modules (`editor.ts:1680-1683`). A module of the embedded text has the path `<embedded:name>`, which is not a file (`tlisp/module-loader.ts:142`). A definition from a string has no module.

A program outside the editor can take the frame as text with `tmax --capture` (`client/cli.ts:604-608`). That is the third way to read: a capture of what is on the screen. Unlike the four diagnostic flags of §4.5, `--capture` starts an editor when none answers (`cli/launcher.ts:350-355`).

### 4.7 An agent inside tmax

**A terminal.** This is the way the user decided (D3). The rows of the terminal are in RFC-042 §2 (`docs/rfcs/RFC-042-agent-aware-workspaces.md:25-42`), which was brought up to date with the code on 2026-11-30. This RFC restates only what the goals need.

| It can today | It cannot today | Where |
|---|---|---|
| Start a shell in a pseudo-terminal. `SPC !` starts one | hold more than one terminal | `commands/shell.tlisp:12-20`, `:41`, `:8-10` |
| Send the keys the handler knows to the child | send a key the handler does not know: that key is dropped | `handlers/terminal-handler.ts:13-57`, `:86-91` |
| Let a program outside send text with `shell-send` and read the visible rows with `shell-get-lines` | read the scrollback; know the exit status of the child (#351) | `api/shell-ops.ts:46-60`, `:106-116`; RFC-042 §2 |
| Let the agent run any command a shell can run, `tmax -e` among them. On which socket, §5 says | come back to a terminal left with `C-\`: nothing sets `*active-terminal*` again | `core/socket-path.ts:35-37`; `commands/shell.tlisp:22-27` |
| | be one tab among several, show its state, be waited for | RFC-042 §4 to §6: #351 and #362 to #366, none built |

**Fikra.** The other way an agent is inside tmax today.

| Fact | Where |
|---|---|
| 26 files under `src/tlisp/core/fikra/`, among them the backends for claude, codex, ollama and a replay backend | `ls src/tlisp/core/fikra` |
| A turn is one process. The claude backend runs the CLI with `--print` and `--output-format stream-json`, in the folder of the thread. One message makes one turn | `fikra/backend-claude.tlisp:148-157`, `:593-619` |
| The output goes through a filter into the log of the thread and into `*Fikra*` | `fikra/backend-claude.tlisp:635-667` |
| The ollama backend is tabled by the user | RFC-045, its status line |
| RFC-046 is accepted as the plan and not implemented: `src/tlisp/core/agent/` does not exist | RFC-046, its status line; `ls src/tlisp/core/agent` |

Fikra can run a turn of an agent on a thread, with approvals. It gives the agent no terminal and no interactive session. By D3 the agent inside is a terminal.

### 4.8 Who may change an instance

| Fact | Where |
|---|---|
| The socket is `TMAX_SOCKET`, or `/tmp/tmax-<uid>/server`. The comment on the file calls the second "the socket of the user's running editor" | `core/socket-path.ts:23-37` |
| The handler of `eval` asks nothing about who calls. It evaluates | `server/rpc/handlers/editing.ts:139-191` |
| The server says so itself: any process of the same user can write a request to the socket | `server/server.ts:130-133`, `:1497-1501` |
| The kind of a client is stamped per request: a key press with an attached frame is `interactive`, and every `eval` is `headless` | `server/server.ts:138-150` |
| Two primitives refuse a headless caller: `confirmation-set-resolve-policy` and `fikra-set-approval-guard`. They protect the approvals of fikra. A search of `src/` for `resolverHint` finds it in three files only | `api/confirmation-ops.ts:59-86`; `fikra/approvals.tlisp:48-62`; the search |
| #341 is on main: the read-only buffers of one editor, and the question every primitive that changes the **current** buffer asks. "A primitive that writes ANOTHER buffer (by name) is not concerned" | `api/buffer-readonly.ts:1-20`, `:51-59` |
| The window policy of RFC-047 §4.9 is decided by the user and not built: a frame belongs to its client, and typing into the window of a human needs the permission of that human. `request-frame`, `agent-allow`, `agent-revoke` and `client-drop` are in no file under `src/` | `docs/rfcs/RFC-047-daemon-as-agent-control-surface.md:682-686`, `:713-723`; the search |
| No primitive records a permission for an agent to change an instance | the same search |

**The init file and provenance.** RFC-027 is on main; the memory note on the L2 model of fikra is not a document of the repository. What the code shows is in §4.3: the init file is read from the HOME of the process and evaluated, with no question about who wrote it (§4.3, row 3). The check called *provenance-checked* in the code is on two primitives (the row above), and its comment says why the init file passes: at the start the kind of the caller is "unknown" (`api/confirmation-ops.ts:59-63`).

So today the rule is one: whoever reaches the socket changes the instance. #341 protects the text of a read-only buffer. The two primitives protect the approvals. Nothing protects a definition.

## 5. The trial

### 5.1 Why it was run, and its two questions

The user said "run the trial". The goal behind it is the second of the "Words of the user". The trial uses the editor as it is: it builds no feature and it fixes nothing. It has two questions (TRIAL-ORDER.md, "THE WORDS OF THE USER"):

- **Q-HOSTING.** Can an agent session run inside a terminal of tmax, driven from outside, well enough to work for half an hour?
- **Q-LIVE.** Can work done from inside that terminal change the instance the terminal belongs to, in real time? What of that works today, what does not, and where is the border?

### 5.2 The method

| Fact | Where it comes from |
|---|---|
| A private editor from main at `51be0464`, built once in the worktree of the trial, `tmax.wt-trial` | TRIAL-ORDER.md, "WHERE YOU ARE" and PART 0 |
| The editor is started as a user would, under a pseudo-terminal that a script drives: 160 columns by 50 rows | TRIAL-ORDER.md, PART 0, step b |
| Private everything: a private socket, a private temp folder and a private HOME, on the command line of the editor | TRIAL-ORDER.md, "RULES THAT PROTECT" |
| `SPC !` opens a terminal. `claude --dangerously-skip-permissions` is typed into it. The user decided that both the trial tab and the agent inside run with permissions skipped | TRIAL-ORDER.md, PART 0, steps c to e |
| The tab is the hands of the user: it types through the pseudo-terminal and reads the screen from it | TRIAL-ORDER.md, PART 1 |
| The agent works in the worktree of the trial only, on the branch `trial-inner-agent`, and pushes nothing | TRIAL-ORDER.md, "RULES THAT PROTECT" |

The steps, as TRIAL-ORDER.md numbers them:

| Part | Step | What is tried |
|---|---|---|
| 0 | a to e | the build; the editor under the pseudo-terminal; `SPC !`; the private variables printed in the terminal; the start of the agent |
| 1, HOSTING | 1 to 7 | the screen of the agent; the keys that pass; leaving the terminal and coming back; a resize; how a program outside reads the agent; the load on the machine; the state of the agent seen from outside |
| 2, LIVE DEVELOPMENT | a | DEFINE: a new function in the running instance, by `tmax -e` |
| | b | REDEFINE: an existing command written in T-Lisp, changed, with no restart |
| | c | A KEY: a key bound to a new command |
| | d | STATE KEPT: a variable, a buffer and a mode across a redefinition |
| | e | AN ERROR: what the user sees; whether the editor survives; which definition is in place |
| | f | FILES: the init file and a module file; a restart; a module loaded again |
| | g | THE BORDER: a change to TypeScript, and what it needs |
| | h | FROM THE EDITOR ITSELF: a change made in a buffer and evaluated from there |
| | i | THE REPL: `SPC e e`, `M-:`, the state kept, the time of ten calls of `-e`, a table against the target |
| | j | THE DEBUGGER: what the agent can read as text after the error of step e |
| | k | THE HELP TOOLS: can the agent get the text of each tool; one task solved by asking the instance only |

### 5.3 The results

RESULTS PENDING: this part is written from TRIAL-REPORT.md when it exists.

## 6. The gap, from the goals to today

One list of parts. "Exists" points at §4. "Missing" is what no file under `src/` holds today.

| # | The part | Exists | Missing | Depends on |
|---|---|---|---|---|
| 1 | The `*tlisp-repl*` buffer | the evaluation (§4.1) | the buffer, a prompt, the value under the form, a history in the buffer, a mode with keys, a form on several lines (§4.4) | nothing. No runtime change |
| 2 | A redefinition is seen at once by **every** caller | a key and a caller of the global environment (§4.2) | a redefine that reaches a function of the same module and the cache of the exports; a module loaded again into its environment (§4.3) | an interpreter change. Not the runtime change of RFC-043 |
| 3 | A redefinition can be taken back | `key-unbind` for a key | the definition a name had before, kept per name; a command that puts it back | nothing |
| 4 | The instance shows what changed live and is not in a file (D5) | nothing | the list; a way to write an item of the list into a file | nothing |
| 5 | A private instance for an agent (D1) | a private socket by `TMAX_SOCKET`, as the trial does | a rule or a command that makes one, built from main, and names it | nothing for the rule; RFC-042 for one per tab |
| 6 | The permission of the user: once per session, taken back, a list of what the agent changed (D2) | nothing asks (§4.8) | the permission, the two commands, the list | nothing. The window policy of RFC-047 §4.9 is about typing in a window, not about this |
| 7 | A change on main is applied live to the editor of the user (D1, D6) | `tmax -e`, `load`, `eval-init-file` (§4.1) | a way to apply the text of a module of main to a running instance (part 2); a record of what was applied, from which commit | parts 2, 4, 6 |
| 8 | The debugger in the loop (D7) | the report after the error (§4.5) | the pause, a variable alive, the eval line, continue | the scheduler (RFC-043 phase 1, item 2), the runtime change of design A with its limits, phase 2 |
| 9 | Help tools a program can read | a value from each tool (§4.6) | one call per tool that gives the text a human reads and changes no buffer; the source of an embedded module for `help-source-location` | nothing. No runtime change |
| 10 | An agent inside that works for hours (D3) | one terminal (§4.7) | the hosting layer: #351, #362 to #366 | RFC-042 |
| 11 | Several agents in one instance | one terminal; one interpreter per editor | several terminals with layout tabs; a rule for several agents that change one instance | RFC-042; a decision (§9, Q6) |
| 12 | Tests and the grading loop (D6) | RFC-048 grades a commit: a state `fixed` is "a commit exists that can be graded", and the grader works in a worktree of that commit (`docs/rfcs/RFC-048-the-pipeline-as-a-program.md:210`, `:314`) | the step from a live change to that commit: the file of D5 | part 4 |

## 7. The order of work

Each step is usable alone. Step 1 is first **by decision** (D8). Steps 2 to 8 are a **PROPOSAL**. The results of the trial can change steps 2 to 8.

| Step | What is built | What it needs | How it is checked | The runtime change of RFC-043? |
|---|---|---|---|---|
| 1. The `*tlisp-repl*` buffer (DECIDED first, D8; its name is D9; its design is §9, Q1 and Q7) | The buffer `*tlisp-repl*`, with a prompt, for the user, in the mode `tlisp-repl-mode`, opened by the command `tlisp-repl`. A key evaluates the form before the cursor through `editor-eval-tlisp`. The value is printed under the form. An error is printed with the rendered diagnostic of `(tlisp-last-error)`. The forms stay in the buffer | the evaluation of §4.1 | M4. A test: a form typed, the key, the value in the buffer. An error: the message and the position in the buffer. A `defun` made in the buffer runs from a key at once | **No** |
| 2. The help tools as values (PROPOSAL) | One function per tool that returns the text a human reads and changes no buffer | the primitives of §4.6 | M6, M7. A test per tool: the text comes back as a value, and the current buffer and the cursor are as before | **No** |
| 3. The instance says what changed live (PROPOSAL; D5) | A list of the definitions and the bindings made after the start, each with its text or its command string, and a way to write one into a file | nothing | M2. A test: three live changes, the list names three; after they are written to a file and loaded, the list is empty | **No**. It is a change of the interpreter and of the registry |
| 4. A redefinition reaches every caller (PROPOSAL) | A redefine that names its target: a module or the top level. It replaces the binding there and drops the cache of the exports. And a module is loaded again into its own environment | RFC-043 §5.13 names the same command for the debugger | M1. The four callers give the new value: probe P3 then gives `(2 2 2 2)`. A module loaded again gives its new text: probe P1 then gives `(2 2)` | **No**. Not the runtime change of design A |
| 5. The permission and the private instance (PROPOSAL; D1, D2) | A command in a window of the user gives the permission for the session and one takes it back. The instance lists what the agent changed under it. A rule names how an agent makes a private instance | steps 3 and 4 of this table; §9, Q4 and Q5 | M3. A change to the editor of the user is refused before the permission and goes after it. After the permission is taken back it is refused again | **No** |
| 6. A change on main reaches the editor of the user (PROPOSAL; D6) | The text of a module from the commit on main is applied to the editor of the user, under the permission. The instance records the commit | steps 4 and 5 of this table; §9, Q2 and Q3 | A test: a module changed on main, the editor of the user shows the new behaviour after the apply, with no restart. The record names the commit | **No** for a module of T-Lisp. A change to TypeScript is §9, Q2 |
| 7. The debugger in `*tlisp-repl*` (PROPOSAL; D7) | Phase 2 of RFC-043, with the `*tlisp-repl*` buffer as the buffer of the pause | the scheduler of phase 1; the runtime change of design A, after its performance limits hold; phase 2 | M5. The checks of RFC-043 §6.5, with the `*tlisp-repl*` buffer in the place of the eval line | **Yes** |
| 8. The agent inside (PROPOSAL; D3) | The hosting layer of RFC-042. An agent gets the `*tlisp-repl*` buffer by its keys (D4) | #351, #362 to #366 | the checks of RFC-042 | **No** |

Step 2 is placed before step 3 because it needs nothing and has no order in it. Steps 3, 4, 5 and 6 are in the order of their needs.

## 8. How this exploration relates to the other arcs

| The arc | What it gives to this one | What it does not give |
|---|---|---|
| RFC-042, the hosting layer | the terminal an agent sits in; later several terminals, a state per agent, calls to send and to read (#351, #362 to #366) | any change to the instance; a REPL. No code of it is on main |
| RFC-043, the debugger | the report of an error with its stack and its source (phase 1); later the pause and the eval line (phase 2), which is the loop of D7 | a pause today; the scheduler; the runtime change. Design A is decided and not built |
| RFC-047, the control surface | the `eval` request; the window policy, decided: whose frame is whose, and when an agent may type in the window of a human | a permission to change an instance; `request-frame`. The other parts are not approved |
| RFC-048, the pipeline as a program | the rule that a commit is what is graded, which is the bar of D6 | a step from a live change to a commit |
| RFC-049 and RFC-050, the adw mode | a mode that shows the runs and their rounds, a later user of the terminal of RFC-042 | anything of `*tlisp-repl*` or of a live change |
| RFC-014A, the shell | the design of a normal mode over the scrollback of a terminal: scroll, search and yank | anything built: RFC-042 §7 says none of the three exists today |
| RFC-045 and RFC-046, fikra | a turn of an agent on a thread, with approvals. RFC-045 tables one backend; RFC-046 is a plan accepted and not implemented | an interactive session. By D3 it is not the way in |

## 9. Risks, measures of done, questions, out of scope, what I did not check

### 9.1 Risks

| # | The risk | What holds it back today | Measure |
|---|---|---|---|
| 1 | An agent changes the running editor the user works in | D1, D2, D6: tried in a private instance, allowed once per session, only from main. The code of the permission is not built: today whoever reaches the socket changes the instance (§4.8) | M3 |
| 2 | A change that is not in a file is lost when the instance ends | D5. The list is not built | M2 |
| 3 | A half-changed instance: one caller has the new definition, another the old | nothing. Measured: probe P3 | M1 |
| 4 | A lost socket. `-e` starts an editor when none answers (§4.1). In the one-process mode that editor is another instance: "the embedded editor cannot share the daemon's state" (`cli/launcher.ts:396-404`). The sweep removed the socket of the user's editor twice (#380; `docs/learnings.md:307-315`) | every command of a test carries a private socket, a private temp folder and a private HOME (`docs/learnings.md:312`). The wrapper of the tests refuses the default socket | a change sent to an editor that is not there changes nothing and says so |
| 5 | The agent in a terminal of the editor of the user can reach that editor: when its shell has no `TMAX_SOCKET` of its own, `tmax -e` names the socket of the user (`core/socket-path.ts:35-37`) | D1: the agent works in a private instance. How that instance is made is §9, Q4 | the trial, §5 |
| 6 | The machine rules: one heavy run at a time; never the default socket; never the two folders of the demo editor | `docs/learnings.md:307-321`; the order of every tab | — |
| 7 | A definition made live has no file: the debugger opens the text as loaded, and the help tools search files (§4.2, §4.6) | nothing | M6 |

### 9.2 Measures of done

The measures M1 to M8 are in §1, and each is **proposed**. An exploration has no date of done. It is done when the user decides what to build of §7.

### 9.3 Questions for the user

The decisions D1 to D9 are under "Decisions of the user". These questions are open. Each has its options and a recommendation. None is answered here.

**Q1. Where does a definition made in the `*tlisp-repl*` buffer live?**
- (a) In the global environment, as today. A key and a caller of the global environment get it (probe P3, probe P4). The dispatch of a command by name looks in the global environment first (`editor.ts:2430-2434`). A function of the same module keeps the old one (probe P3). The buffer says so when the name is already defined in a module.
- (b) When the name is the export of one module, the definition replaces it there, and every caller gets it.
- (c) The buffer asks for the module each time.
- *Recommendation:* (a) in step 1, which the user decided needs no runtime change, with the buffer saying so; then (b) in step 4.

**Q2. A change that touches TypeScript.** D1 says: no rebuild, no restart. TypeScript is changed by a new binary and a new start of the editor.
- (a) The live path is for T-Lisp. A change to TypeScript reaches the editor of the user at the next start of the editor by the user, after the binary is built.
- (b) The agent starts the editor of the user again after the binary is built.
- (c) Something else.
- *Recommendation:* (a). Nothing starts the editor of the user again by itself.

**Q3. How a change on main is applied to the editor of the user.**
- (a) The agent sends the text of the file from the commit on main, and the editor of the user evaluates it in the place of step 4. The instance records the commit.
- (b) The editor of the user reads the checkout of main by itself, on a command of the user.
- (c) The user applies each change by one command, as `eval-init-file` does today.
- *Recommendation:* (a), under the permission of D2.

**Q4. How an agent gets its private instance (D1).**
- (a) By environment variables on the command line, as the trial does: a private `TMAX_SOCKET`, a private `TMPDIR` and a private `HOME`. The agent starts it from its own shell.
- (b) One command of the launcher makes the three and starts the editor.
- (c) The hosting layer of RFC-042 makes one per tab.
- *Recommendation:* (a) now, because it exists; (c) when RFC-042 is built.

**Q5. How the user gives the permission and takes it back (D2).**
- (a) Two commands in a window of the user, with the names RFC-047 §4.9 proposes for typing in a window: `agent-allow` and `agent-revoke`.
- (b) A question in the window the first time an agent asks.
- (c) A line in the init file.
- *Recommendation:* (a) with (b) as the way the agent asks. The names and the place are decided with RFC-047.

**Q6. Several agents in one instance.**
- (a) One agent changes one instance. Each agent has its own private instance, and one agent at a time changes the editor of the user.
- (b) Several agents, each in a terminal (RFC-042), and one permission for all.
- (c) Several agents, and one permission for each.
- *Recommendation:* (a) first.

**Q7. The keys of the `*tlisp-repl*` buffer.**
- (a) In the normal mode of `*tlisp-repl*`, `Enter` evaluates the form before the cursor and prints the value under it. In the insert mode of `*tlisp-repl*`, `Enter` makes a new line, as in any buffer.
- (b) `Enter` evaluates in both modes. Another key makes a new line.
- (c) The form is evaluated by `SPC e e` only, as in any buffer today.
- *Recommendation:* (a).

### 9.4 Out of scope

The hosting layer (RFC-042). The phases of the debugger (RFC-043). The code of the window policy (RFC-047). The pipeline (RFC-048). The adw mode (RFC-049, RFC-050). Fikra as the way in (D3). A `*tlisp-repl*` buffer for an agent before the user has one (D4). Saving the state of an instance to a file as an image. A change to TypeScript applied live (§9, Q2).

### 9.5 What I did not check

- I started no editor. The four probes ran on the bare interpreter, which has no primitive of the editor.
- I ran no compiled binary. That a module of the embedded text has the path `<embedded:name>` is read from the loader.
- I did not time a call of `tmax -e`. The trial does (§5).
- I did not check whether `M-x` lists a function defined at the top level before the next module is loaded.
- I did not check the permissions of the socket file.
- I did not read RFC-046 and RFC-027 whole. I read their status lines and what RFC-042 §1 says of them.
- Whether the shell of a terminal inherits the socket of its editor: the trial checks it (§5).
