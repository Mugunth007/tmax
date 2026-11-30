# RFC-051: Live development inside tmax — the exploration

**Status:** Proposed 2026-11-30. An exploration, not a design. Decided by the user on 2026-11-30: the nine decisions under "Decisions of the user". Two of them fix what is built first (D8: the `*tlisp-repl*` buffer) and its name (D9). The order of the other steps in §7 is a proposal. Nothing is approved beyond the nine decisions, and no step is implemented before the user decides on it.

**Related:** [RFC-042](RFC-042-agent-aware-workspaces.md) (hosting the agents: the terminal, layout tabs, the control verbs; decided, no code on main), [RFC-043](RFC-043-tlisp-debugger.md) (the T-Lisp debugger: phase 1 partly built), [RFC-047](RFC-047-daemon-as-agent-control-surface.md) (the daemon as a control surface; §4.9 the window policy, decided), [RFC-048](RFC-048-the-pipeline-as-a-program.md) (the pipeline as a program: what is graded), [RFC-049](RFC-049-adw-mode-in-tmax.md) and [RFC-050](RFC-050-adw-mode-open-parts.md) (the adw mode), [RFC-014A](RFC-014A-shell-mode.md) (the shell), [RFC-045](RFC-045-fikra-ollama-backend-tabled.md) and [RFC-046](RFC-046-fikra-shared-machinery-modules.md) (fikra), #367 (the debugger), #351 (the exit status of a terminal), `src/tlisp/core/commands/eval.tlisp`, `src/tlisp/core/commands/describe.tlisp`, `src/tlisp/core/commands/debugger.tlisp`

Every line number is from this worktree, at `d8924215`. Paths are relative to its root, with these short forms. Under `src/editor/`: `editor.ts`, `error-report.ts`, `tlisp-api.ts`, `api/`, `handlers/`, `runtime/` and `functional/`; `syntax/` and `frontend/` are under `src/`. Under `src/tlisp/core/`: `commands/` and `fikra/`. `tlisp/` is `src/tlisp/`; `cli/`, `client/`, `server/` and `core/` are under `src/`. "RFC-043 §6.4" is a section of another document; "§4.2" is a section of this one.

**The name of the REPL.** The buffer is `*tlisp-repl*`, the command that opens it is `tlisp-repl`, and its mode is `tlisp-repl-mode` (D9). Where this document says "the `*tlisp-repl*` buffer" it means that buffer. "REPL" alone is the name of the kind of tool, as in the words of the user.

Five statements are marked *measured*: the four probes of §4.2 and one statement of §4.4. Each was run on 2026-11-30 with the bare interpreter, `bun src/tlisp/cli.ts -e '…'`, on this worktree. No editor was started and no socket was used. Everything else about the code was read.

## Decisions of the user

The user answered eight questions of this exploration on 2026-11-30, each through a question with options, and took a ninth decision later the same day. Each is final. D1 to D8 are quoted as the order of the lead gives them; D9 is quoted as the lead wrote it to this tab. The paragraph after D9 holds what the same order records as decided before the questions. No other part of this document may record a decision of the user that this section does not hold. It may refer to one of them.

**D1. Testing and production = "Private first, then yours":** An agent tries a change live in a private tmax of its own. When it works, the same change is applied live to the editor the user works in, with the permission of the user. No rebuild, no restart, in either.

**D2. The editor of the user = "Allow once per session":** The user allows an agent once per session; after that its changes go in without asking. The user can take the permission back and see what it changed.

**D3. The agent inside = "A terminal in tmax":** A session (claude, codex) in a terminal of tmax, as the trial runs it. It works with any agent tool. It needs the hosting layer of RFC-042, which is not built.

**D4. The REPL = "You first":** The ielm-like buffer is for the user at the keyboard, built on the evaluation that exists today. An agent gets the same buffer later, by its keys.

**D5. A live change and a file = "A file, to count":** A live change is for trying. It counts when it is in a file (a module, the init file) that survives a restart. The instance can show what changed live and is not yet in a file.

**D6. Tests and grade = "Same bar as today":** A change is tried live, then written as code on a branch with its tests, graded by codex to 9 and landed on main as today. Only then is it applied to the editor of the user.

**D7. The REPL and the debugger = "One REPL":** When the debugger pauses, that same buffer is where the user looks at variables, redefines a function and continues. This is the nested command loop of RFC-043.

**D8. What is built first = "The REPL buffer":** For the user, on the evaluation that exists today. It needs no runtime change. The results of the trial can change what comes after it, not this.

**D9. The name of the REPL = "tlisp-repl":** The buffer is `*tlisp-repl*`, the command is `tlisp-repl` and the mode is `tlisp-repl-mode`. The lead wrote it to this tab so: "the name of the REPL is tlisp-repl. Buffer star tlisp-repl star, command tlisp-repl, mode tlisp-repl-mode."

**Decided before the questions, the same day, as the order of the lead records it.** Two things: the trial runs (a tab drives a private editor through a pseudo-terminal and starts an agent inside a terminal of tmax; both run with permissions skipped), and this RFC is written now, with the results of the trial added when the trial has them. They have no letter: they are not decisions on the design.\n\n**A consequence of D1 and D6 together, not a decision.** A change reaches the editor of the user live only after it is on main. The private instance is where a change is tried. The editor of the user is never a place to try.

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

**The trial.** The trial runs by the decision recorded under "Decisions of the user". §5 gives its method and its results.

## 0. Summary

An agent sits in a terminal of tmax. It changes the tmax it sits in while that tmax runs. The user wants three things: that, a REPL and a debugger that are part of the work, and help tools an agent can use.

Today the evaluation exists and the `*tlisp-repl*` buffer does not. The code has three keys that bring a form to the running instance, and the trial found that none of the three could be used from a keyboard in the trial (§4.1, §5.3). `tmax -e` works: an agent in a terminal defined a function, redefined a command and bound a key through it, and the editor used all three at once (§5.3). No buffer shows a prompt and prints a value under a form (§4.4). A search of `src/`, `test/`, `package.json` and `docs/tmax/` for `tlisp-repl` prints nothing: the name is free. A redefinition made at the top level is seen by a key and by a caller of the global environment, and not by a function of the same module (§4.2, measured). A module is loaded once and never again into the same instance (§4.3, measured). The debugger reports an error after it happened and cannot stop the program (§4.5). Each help tool has a primitive that returns a value, and the commands a human uses change the buffer that is current (§4.6).

| # | The goal | Today | Decided |
|---|---|---|---|
| 1 | The instance the agent sits in is changed live | evaluation by `-e`; no eval key could be used from a keyboard in the trial; one terminal; no permission | D1, D2, D3, D5, D6 |
| 2 | `*tlisp-repl*` and the debugger in the work | a script REPL on the bare interpreter; a report after an error | D7, D8, D9 |
| 3 | The help tools for an agent | a value from each `*-data` primitive; for seven rows of §4.6, no text a program can read as a human reads it | — |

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
| G1 | An agent inside a private tmax defines or redefines a T-Lisp function. The editor it sits in behaves differently at its next use, with no restart and no rebuild. After the change is on main it reaches the editor of the user in the same way (D1, D6). | M1. Four callers of the redefined name give the new value at their next call: a key bound to it, `M-x`, a function of the same module, and `funcall` by name. M2. The instance lists every definition and every binding made live and not yet in a file, with its count (D5). A variable, a buffer or a mode changed live is not in the list: that is open. M3. No change reaches the editor of the user before the user allowed the agent in that session, and the permission can be taken back by one command (D2). |
| G2 | The user types a form in the `*tlisp-repl*` buffer, sees its value under the form, and the instance changed. After an error, the same buffer shows the stack, a variable of the frame, takes a redefinition, and the program goes on (D7). | M4. One round "type a form, see the value" takes two keys or fewer, and the value is in the buffer. M5. One round "error, stack, a variable, redefine, run again" ends with the new behaviour, and a variable and a buffer made before the error are still there. |
| G3 | An agent asks the instance about itself and gets the answer as text, with no change to the screen of the user. | M6. Each of the twelve rows of §4.6 answers a program with the text a human reads, as a value. M7. After each call the current buffer of the user and its cursor are as before. M8. The agent solves the task of §5 (step k) by asking the instance only, and writes down every name it had to guess. |

## 4. What exists today

### 4.1 The ways a T-Lisp expression reaches the running instance

| # | The way | Sync? | Where the value goes | On an error | Where |
|---|---|---|---|---|---|
| 1 | `M-:` `eval-expression`: a form read in the minibuffer, with a history for `M-p` and `M-n` | sync (row 7) | the status line `=> <value>`, and `*Messages*` | the status line `Eval error: <message>`, and a line in `*Messages*` | `commands/eval.tlisp:18-29`, `:39-51` |
| 2 | `SPC e e` `eval-last-sexp`: the balanced form before the cursor, **on the line of the cursor only** | sync (row 7) | the same | the same; with no form before the cursor: the status line `No sexp before point` | `commands/eval.tlisp:54-70`; `api/eval-ops.ts:152-157` |
| 3 | `SPC e b` `eval-buffer`: the whole text of the buffer, as one program | sync (row 7) | the value of the last form is not shown. The status line says `=> (buffer evaluated)` | `Eval error: <message>`. The forms before the one that failed have run | `commands/eval.tlisp:73-96`; `tlisp/interpreter.ts:294-300` |
| 4 | `eval-init-file`: reads the init file again and evaluates it | sync | no value is shown | `Init file error: <message>` on the status line | `editor.ts:2235-2238`, `:2362-2370`; `runtime/binding-runtime.ts:252-260` |
| 5 | `tmax -e EXPR`: the launcher starts an editor when none answers and no diagnostic flag is on the command line, then runs the client with `--eval` | async on the server (row 6) | the value as JSON on the standard output of the client, when it is not `undefined` | the client prints `Error evaluating code: <message>` and exits with 1. No report buffer opens | `cli/launcher.ts:328-336`, `:109-110`; `client/cli.ts:614-621`; `client/rpc-client.ts:228-235`; `error-report.ts:67` |
| 6 | The `eval` request of the server: one request, any client on the socket | async when the interpreter has `executeAsync` | the value as JSON, to the caller | the error with its diagnostic goes back to the caller. The reporting function does nothing for an `eval` request | `server/rpc/handlers/editing.ts:139-191`; `error-report.ts:66-67` |
| 7 | `editor-eval-tlisp`, the primitive under rows 1 to 3 | sync | a hashmap `{ok value error}`. The value is printed to one string | `ok` is nil and `error` holds the message. No position and no stack | `api/eval-ops.ts:77-146`; `editor.ts:583-593` |
| 8 | `load FILE`: reads a file and evaluates its text | sync | nil | the error of the evaluation | `api/load-ops.ts:46-74`, `:77-93` |
| 9 | The update `EvalTlisp` of the model of the editor | sync | the result goes to the caller of the command | the status line `Eval failed: <message>` | `functional/messages.ts:95-96`; `functional/update.ts:172-175`, `:185-188`; `functional/cmd.ts:68-82`; `runtime/command-runtime.ts:95-96` |

Four facts on the table.

1. **Rows 1 to 3 run on the sync evaluator.** `editor-eval-tlisp` calls `ctx.evalTlisp`, and that calls `interpreter.execute` (`editor.ts:583-585`). A builtin that works on the async evaluator only fails there.
2. **Row 5 changes the editor when none runs.** When its arguments reach the branch of `-e`, the launcher calls `ensureDaemon` before it evaluates (`cli/launcher.ts:328-329`). A diagnostic flag on the same command line is served first (`:298-303`). An expression meant for the editor of the user can start an empty editor instead, when that editor does not answer. The trial timed a call: 0.142 s from inside a terminal of the editor, 0.098 s from outside (§5.3, step i).
3. **Row 9 has no sender.** A search of `src/` for `EvalTlisp` finds its two messages, its cases in the reducer and in the command runner, and the two lines of `command-runtime.ts`. No file under `src/` sends the message.
4. **In the trial, the keys of rows 1 to 3 could not be used from a keyboard.** This is the trial, not the code (§5.3, F6 and F7). `M-:` arrived as Escape and `:`, which opens the command line of vim. `SPC e` is bound to `markdown-edit-src` (`commands/markdown/src-blocks.tlisp:462`), which is why `SPC e e` and `SPC e b` ran nothing. `M-:` worked when its name was sent through the socket.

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

**How a caller finds a definition.** At each call the evaluator looks up the head of the call in the environment of the call (`tlisp/evaluator.ts:1943`). A name without a slash is resolved in this order: a selective import, when the environment has one for that name (`:721-738`); the chain of environments (`:740`); then the one module that exports the name, when it is the only one (`:742-752`). A name with a slash is resolved through a public name of a module first (`:650-655`); its other routes are at `:657-719`.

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
| 2 | The cache of the exports of the modules. It holds the function objects as they were at the load. Its own comment says that a redefinition inside a module, without a load, reads stale there. The unique-export fallback and a public name read it. `funcall` with a name and the command dispatch of the editor read it when the global environment has no such name | `module-registry.ts:69-86`, `:215-224`; `tlisp/evaluator.ts:743-750`, `:650-653`; `tlisp/stdlib.ts:276-290`; `editor.ts:2430-2442` |
| 3 | A function value saved in a variable, or a call that is already running | probe P5; `tlisp/evaluator.ts:1943-1966`; RFC-043 §5.13 |
| 4 | The source the debugger opens: the text as it was loaded, not the live definition | `commands/debugger.tlisp:623-647` |

**What does not keep it.** A key. A binding is a command string, and the string is evaluated at each key press (`editor.ts:700-712`; `handlers/normal-handler.ts:359-371`; `editor.ts:2518-2521`). So a key whose command names that function finds at once a definition made at the top level. A macro too: the parse cache keeps the form unexpanded, so a macro that is defined again is used at the next dispatch (`tlisp/interpreter.ts:186-195`).

**Taking a change back.** For a key, the earlier binding is gone: `key-bind` replaces the mapping of the same key, mode and major mode (`editor.ts:706-712`). For a function, the interpreter keeps no earlier definition on purpose. The four rows above keep the old one as a side effect, not as a way back. No primitive keeps the definition a name had before.

### 4.3 Files and the instance

| Fact | Where |
|---|---|
| The init file is `$HOME/.config/tmax/init.tlisp`, or the path given to `--init-file`. An absent default file means: the defaults, in silence | `runtime/binding-runtime.ts:212-219`, `:242-249`; `cli/launcher.ts:44`, `:121` |
| It is read and evaluated at the start, on the sync evaluator, in the global environment | `runtime/binding-runtime.ts:239-252`; `editor.ts:418`, `:3795-3797` |
| Nothing asks who wrote it. The function reads the file and evaluates it. No signature, no owner and no question about the caller is in the code of the function | `runtime/binding-runtime.ts:212-262` |
| `eval-init-file` reads it again. A `defvar` in it evaluates its value form again: `defvar` has no test for a name that is bound | `editor.ts:2362-2370`; `tlisp/evaluator.ts:2217-2254` |
| The module loader looks in this order: the embedded map of the loader, a core path, then the working folder, `TLISP_PATH`, the package roots and the user roots | `tlisp/module-loader.ts:93-105`, `:135-196` |
| A module is loaded **once**. `require-module` loads from disk only when the registry has no record, or a record that is not `loaded`. `defmodule` returns at once for a name the registry knows, whatever its state | `tlisp/evaluator/module-forms.ts:344-349`, `:206-209`; probe P1 |
| Nothing removes a record: a search of `tlisp/module-registry.ts` for `modules.delete` and `unregister` prints nothing. By reading the code, a module that failed is not loaded again in the same instance: `require-module` loads the file, `defmodule` returns at once for the failed record, and the request ends with "did not finish loading" | `tlisp/module-registry.ts` (the search); `tlisp/evaluator/module-forms.ts:344-349`, `:206-209`, `:351-356` |
| `load FILE` evaluates a file in the global environment, sync. A file of plain `defun` forms puts them there, beside the modules | `api/load-ops.ts:46-74` |
| `provide` and `featurep` keep a set of feature names | `tlisp/evaluator/module-forms.ts:59-89` |
| `build:tlisp` compiles the **standalone interpreter** to `dist/tlisp`. It is not the editor | `package.json:32` |
| `build:tmax` puts `./src/tlisp/core` into the binary as assets. A module that the embedded map of the loader holds is loaded from the embedded text before any path is searched | `package.json:31`; `tlisp/module-loader.ts:140-143` |
| The revisions of phase 1: a revision is the exact text that was parsed. The loader makes one per load, the registry keeps it on the module, and the debugger keeps a handle per revision that a report names, until no report names it | `tlisp/source-identity.ts:31-39`; `tlisp/module-loader.ts:118-123`; `tlisp/module-registry.ts:26-27`, `:191-196`; `tlisp/debug-state.ts:204-210`, `:413-450` |

So a definition evaluated from a string is in no revision of the loader. The instance puts it in no file: it lives in the memory of the instance until the instance ends. The same text can be in a file because the agent wrote it (D5); the instance does not know that.

### 4.4 The REPL: what exists, and what `*tlisp-repl*` needs

| Fact | Where |
|---|---|
| `scripts/repl.ts` calls `runREPL` | `scripts/repl.ts:8`, `:17-18` |
| `src/tlisp/repl.ts` is a REPL on the **bare interpreter**: it makes a standalone interpreter, reads a form with `readline`, evaluates on the sync evaluator, and prints the value or the diagnostic | `tlisp/repl.ts:66-74`, `:116-118`, `:92-101`, `:176-192` |
| It keeps `*1`, `*2`, `*3` and `*e` | `tlisp/repl.ts:120-136` |
| `bun run repl` is the CLI of the interpreter | `package.json:13`; `tlisp/cli.ts:73-77` |
| `run-node` and `run-python` start a Node or a Python REPL in an ordinary buffer with a subprocess. It is not a T-Lisp REPL | `commands/comint.tlisp:6-21`, `:23-30` |
| `*scratch*` is an ordinary buffer. It is made when no file is opened: empty, or with the splash text. A comment names its major mode `fundamental`; no mode is made for it | `main.ts:177-182`; `editor.ts:3804-3806`, `:3276` |
| The language has no function `eval` in the bare interpreter: `(eval …)` is "Undefined symbol". The editor has `editor-eval-tlisp`, a string in and a hashmap out | measured; `api/eval-ops.ts:77-146` |

**What the `*tlisp-repl*` buffer needs and what is missing.** A search of the whole of `src/` for `ielm`, `lisp-interaction`, `inferior-lisp`, `slime` and `cider` prints nothing. A search for the word `repl` finds the two files above, `tlisp/cli.ts`, `comint.tlisp`, and two comments of `api/eval-ops.ts`.

| `*tlisp-repl*` would need | Exists today |
|---|---|
| A buffer with a prompt | **No.** The two searches above found nothing |
| A key that evaluates the form at the prompt | **Partly.** `SPC e e` evaluates the form before the cursor, on one line (`commands/eval.tlisp:58-70`). In the trial it ran nothing from a keyboard (§5.3, F7) |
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
| These flags start no editor | | `cli/launcher.ts:240-243`, `:298-303` |
| The report goes when its frame goes | | `server/server.ts:820-830` |

**What is not on main.**

- **A pause.** A search of `tlisp/evaluator.ts` and `tlisp/debug-state.ts` for `pause`, `breakpoint` and `stop point` prints nothing. After an error the frames are gone; the report holds the snapshot.
- **The scheduler.** Its design is written on a local branch and is under review. It is not on main and it is not built: a listing of `docs/specs/` for `DBG` prints nothing. RFC-043 §6.4 names the file it would be (`docs/rfcs/RFC-043-tlisp-debugger.md:855`).

**What phases 2 to 4 add to the loop.** Each row of the right column is a section of RFC-043.

| Step of the loop | Today | After phase 2 |
|---|---|---|
| Look at the stack | the report buffer or `--backtrace`, after the error | the buffer opens with the frames alive (RFC-043 §5.3) |
| Look at a variable | the value at the failure, from the snapshot, with `Tab` | the live local variables of the selected frame, and an expression evaluated in the frame (RFC-043 §6.5) |
| Redefine | by hand, with `tmax -e`. The keys `M-:` and `SPC e e` did not work from a keyboard in the trial (§5.3). The run is over | on the eval line, or by the redefine command that names its target (RFC-043 §5.13) |
| Run again | the key is pressed again | `1` continues; `2` returns a value from a frame; `3` goes back to the top level (RFC-043 §6.5) |

Phase 2 begins with the change of the runtime: every start of T-Lisp on a key press goes to the async evaluator, under design A (RFC-043 §6.5, step 1; `docs/rfcs/RFC-043-tlisp-debugger.md:1005-1016`). The user decided design A on 2026-11-29, and decided that "the performance limits must hold before the runtime change lands" (`:1527`). It is not built. Phase 3 adds breakpoints, conditions, log marks and stepping (§6.6). Phase 4 would run a frame again, and undoes no side effect (§6.7).

### 4.6 The help tools

Each tool writes for a human, and each has a primitive that returns a value. The primitives of `describe-ops.ts` "deliberately do NOT mutate editor state" (`api/describe-ops.ts:12`).

| Tool | A human, in a buffer | A program, through a value | Where |
|---|---|---|---|
| describe-function | `*Help*` | `describe-function-data "name"` gives a hashmap or nil. `callable-command-details` lists the visible callable names | `commands/describe.tlisp:84-115`; `api/describe-ops.ts:132`; `editor.ts:1583` |
| describe-variable | `*Help*` | `describe-variable-data`, and `describe-variables-list` | `commands/describe.tlisp:191-211`; `api/describe-ops.ts:255`, `:291` |
| describe-mode | `*Help*` | `describe-mode-data` | `commands/describe.tlisp:167-188`; `api/describe-ops.ts:202` |
| describe-key | `*Help*` | `describe-key-data` | `commands/describe.tlisp:243-259`; `api/describe-ops.ts:306` |
| apropos | `*Help*` | `apropos-command "regex"` gives a list of `(name bindings docstring)` | `commands/describe.tlisp:285-304`, `:324-328`; `editor.ts:1062-1136` |
| apropos-documentation | `*Help*` | `apropos-documentation "regex"` gives `(name type docstring)`. The command `apropos-documentation-run` with one argument failed in the trial (§5.3, F13) | `commands/describe.tlisp:306-322`, `:330-334`; `editor.ts:1157-1217` |
| helpgrep | `*Help*`, in the mode `helpgrep` | `helpgrep-search "regex"` gives `(file line text)` | `commands/describe.tlisp:456-477`; `editor.ts:1221-1250` |
| The info reader | `*Info*` | `info-manual-nodes "tmax"` gives a hashmap of nodes, each with its `text` | `commands/describe.tlisp:792-816`, `:787-790`; `editor.ts:1333` |
| man | `*Man*` | `man-format "topic"` gives `{text …}` or nil | `commands/man.tlisp:64-111`; `editor.ts:1721-1734` |
| The primitive documentation | a block inside the page of describe-function | `documentation-get`, `-list`, `-search`, `-categories`, `-by-category` give strings and lists. There is no function named `documentation`: that is the name of the group (`tlisp-api.ts:665-670`). The source is a table written by hand: the file holds 49 lines of the form `name: '…'`. The trial: `(documentation "name")` is "Undefined symbol" (§5.3, F12) | `api/describe-ops.ts:128-131`; `api/documentation.ts:37`, `:660-760` |
| help-source-location | the "Source" block of a page | `{file line excerpt}` or nil. It reads the file **on disk as it is now**, and skips a module whose path it cannot read | `editor.ts:1668-1696` |
| help-symbol-references | the "References" block | the modules whose source has the name as a word | `editor.ts:1698-1719` |

Four limits for a program.

1. **The commands switch the buffer.** The commands of `describe.tlisp` make `*Help*` the current buffer (`commands/describe.tlisp:53`), its info reader makes `*Info*` (`:529`), and `man` makes `*Man*` (`commands/man.tlisp:84`). A call from `tmax -e` changes what the user's window shows (`docs/learnings.md:268-270`).
2. **For seven rows of the table, no call gives the text a human reads.** For describe-function, describe-variable, describe-mode, describe-key, apropos, apropos-documentation and helpgrep, a program composes the text from the values of the third column, or reads the buffer after the command; the second way changes the buffer (limit 1). For the info reader, for man and for the primitive documentation, the value holds the text (`hashmap-get` of a node, `man-format`, `documentation-get`), and the page around it is composed by the command. The last two rows of the table give a location or a list of names, not a page.
3. **These tools do not find the source of a definition made live.** `help-source-location` searches the files of the loaded modules for a defining form of the name (`editor.ts:1680-1683`). A definition evaluated from a string is in no such file, and the search can return an older form of the same name that a module holds. A module loaded from the embedded map of the loader has the path `<embedded:name>`, which is not a file (`tlisp/module-loader.ts:142`). What path a module has in the compiled binary, the trial saw: a path inside the binary (§5.3, step j). I did not open one.
4. **Apropos finds no key among the 335 `key-bind` forms that a search finds under `src/tlisp/core`, by reading the code.** `apropos-command` finds the keys of a name only when the stored command string equals the bare name (`editor.ts:1102-1109`). The text search finds 335 `key-bind` forms under `src/tlisp/core` whose command is written `(name)`, and none whose command is a bare name. A binding made at run time with a bare name as its command would be found. `describe-key-data` takes the name out of the parentheses before it resolves it (`api/describe-ops.ts:79-82`). `apropos-command` does not. I did not run it.

A program outside the editor can take the frame as text with `tmax --capture` (`client/cli.ts:604-608`). That is the third way to read: a capture of what is on the screen. `--capture` is one of the diagnostic flags of §4.5: it starts no editor (`cli/launcher.ts:240-243`, `:298-303`).

### 4.7 An agent inside tmax

**A terminal.** This is the way D3 names. The rows of the terminal are in RFC-042 §2 (`docs/rfcs/RFC-042-agent-aware-workspaces.md:25-42`), which was brought up to date with the code on 2026-11-30. This RFC restates only what the goals need.

| It can today | It cannot today | Where |
|---|---|---|
| Start a shell in a pseudo-terminal. `SPC !` starts one | use more than one terminal at a time: one is active | `commands/shell.tlisp:12-20`, `:41`, `:8-10` |
| Send the keys the handler knows to the child | send a key the handler does not know: that key is dropped | `handlers/terminal-handler.ts:13-57`, `:86-91` |
| Let a program outside send text with `shell-send` and read the visible rows with `shell-get-lines` | read the scrollback; know the exit status of the child (#351) | `api/shell-ops.ts:46-60`, `:106-116`; RFC-042 §2 |
| Let the agent run any command a shell can run, `tmax -e` among them. On which socket, §5 says | come back to a terminal left with `C-\`: nothing in `src/tlisp` sets `*active-terminal*` again to a terminal left before | `core/socket-path.ts:35-37`; `commands/shell.tlisp:22-27` |
| | be one tab among several, show its state, be waited for | RFC-042 §4 to §6: #351 and #362 to #366, none built |

What the trial saw of this terminal is in §5.3: eight faults (F1 to F6, F8, F9), and sessions of an agent hosted for about 59 minutes over three sessions, the longest 29 minutes.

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
| I found no primitive that records a permission for an agent to change an instance, among the ways of §4.1 and the facts above. I did not search for every other name | the same search; RFC-042 §4 (`docs/rfcs/RFC-042-agent-aware-workspaces.md:93`) |

**The init file and provenance.** RFC-027 is on main; the memory note on the L2 model of fikra is not a document of the repository. What the code shows is in §4.3: the init file is read from the HOME of the process and evaluated, with no question about who wrote it (§4.3, row 3). The check called *provenance-checked* in the code is on two primitives (the row above), and its comment says why the init file passes: at the start the kind of the caller is "unknown" (`api/confirmation-ops.ts:59-63`).

So today the rule is one: any caller that can send an `eval` request to the socket changes the instance. #341 protects the text of a read-only buffer. The two primitives protect the approvals. Nothing protects a definition.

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
| `SPC !` opens a terminal. `claude --dangerously-skip-permissions` is typed into it. Both run with permissions skipped, by the decision recorded under "Decisions of the user" | TRIAL-ORDER.md, PART 0, steps c to e |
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

**The source.** `TRIAL-REPORT.md` of 2026-11-30, 07:35 to 08:52, written by the trial tab in `tmax.wt-trial`, on the branch `trial-inner-agent` at `51be0464`. The report stays in that worktree, untracked. Every result below is copied from it. Where this document adds a line of the code that the report does not name, it says so.

**How it ran.** The binary was built once in the worktree of the trial (`bun run build`, 2 s) and run as a user runs it: `dist/tmax --daemon`, then `dist/tmax trial-scratch.txt`, under a pseudo-terminal of 160 columns by 50 rows. The socket, the temp folder and the HOME were private, and the private variables were printed in the terminal before anything was typed there (twice). The default socket `/tmp/tmax-501` did not exist before and does not exist now.

**The two answers**, in the words of the report.

- **Q-HOSTING: partly.** "An agent session ran inside a terminal of tmax for about 59 minutes over three sessions (the longest 29 minutes), took every prompt I typed, drew clean screens after its first frame, and was read from outside with `tmax --capture` (about 98 ms a call). It is not yet a place to leave an agent alone: its first frame was drawn over old text (F1), it worked in a terminal of 80 by 23 inside a 160 by 50 window that never resizes (F2), text past the last column was lost (F4), and a help call from inside took the screen away from the terminal three times (F9)."
- **Q-LIVE: the core works today, the loop from the keyboard does not.** "From the terminal, the agent defined a function, redefined an editor command, bound a key and called all three through `tmax -e`, and the editor used them at once with no restart: `SPC T` typed in the editor printed `TRIAL-HELLO-LIVE`, M-x `project-status` printed the redefined message, and a variable, a buffer and the redefinitions survived each other and an error. What does not work: no eval key can be reached from a keyboard (F6, F7), there is no REPL buffer, a changed module file cannot be loaded again, and a change in TypeScript needs a rebuild and a restart (1.4 s and 6.3 s here)."

#### Part 0: the start

| Step | Time | What happened |
|---|---|---|
| a. Build | 07:35:18 → 07:35:20 | `bun run build`, 2 s, three binaries. Load about 9. |
| b. Editor | daemon 07:39:58, listening 07:40:06 | 8 s to the socket. The window showed the file, `--NORMAL--`, message `Opened trial-scratch.txt`. |
| c. `SPC !` | 07:43:13 | Open in under 3 s. Row 1: `mekael@Mekaels-MacBook-Pro tmax.wt-trial %`. Status line: `--TERMINAL--  trial-scratch.txt  L1 C1 [text] (Indent Wiki WikiC Ln)`. `*Messages*`: `-- TERMINAL -- (C- to return to editor)`; the backslash is lost (F10). |
| d. Variables | 07:44:02 | `SOCK=/tmp/tmax-trial.*/s TMP=/tmp/tmax-trial.*/tmp HOME=/tmp/tmax-trial.*/home`: the private ones. `stty size` → `23 80`. |
| e. Agent | typed 07:44:50, first screen 07:44:56, ready 07:50:24 | Six questions before it took input. The second start in the same private HOME: typed 08:01:26, ready 08:01:34, no question. |

The login of the user comes from the shell environment (six `ANTHROPIC` names in the inner shell). No file was copied. The six questions of the first start were answered by keys: theme; the use of the API key found in the environment (Yes); the security notes; the trust of the folder (`Yes, I trust this folder`); the imports of external `CLAUDE.md` files (Yes); the warning about the mode without permissions (`Yes, I accept`). The question about the key prints the head and the tail of the key on the screen.

#### Part 1: HOSTING

The inner agent did about 27 minutes of turns: one drawing task (2 min 34 s), one file task (stopped by the tab after 4 min: it had gone off to debug a shell problem of its own), one batch of 19 commands (3 min 00 s), one self-knowledge task (15 min 42 s, ended by an Escape), one edit task (2 min).

| # | Step | What happened | Time | Verdict |
|---|---|---|---|---|
| 1 | Runs, draws right | Runs. After the first frame: tables, code blocks, lists and colours clean in about 60 screen reads; no escape code shown as text, no doubled line seen. Faults: F1 (first frame), F2 (size), F4 (long lines). The same agent in a plain pseudo-terminal of 80 by 23 drew clean from the first frame. | 58 min hosted | partly |
| 2 | Keys | Enter: works (every prompt). Backspace: works (`C-\` erased letter by letter). Escape: works (`Interrupted · What should Claude do instead?`). Shift+Tab: works (`bypass permissions on` → `auto mode on` → `manual mode on` → `accept edits on` → `plan mode on` → bypass). Up: works (recalled the last input). Paste with brackets: works, 3 lines stayed in the box. Paste without brackets: every line became a message (F8). Fast keys: F5. Alt chord: F6. | — | partly |
| 3 | Leave and come back | `C-\` typed as the key byte left the terminal (mode `terminal` → `normal`, last check 08:51). The agent kept working while the editor showed other buffers; nothing of its work was lost. `SPC !` after that started a NEW terminal (`shell-list` → two ids, a second zsh), the frame kept the old one on screen and the keys went to the new one (F3). `M-x shell` is the same call (`shell-start`). No key or command returns to the first terminal. From outside, `(editor-set-mode "terminal")` showed the same terminal again. | — | partly |
| 4 | Resize | Window 160x50 → 120x40: the status line moved to row 40 and became shorter. The inner terminal stayed 23 rows of 80 (F2). Back to 160x50: same. | 08:13:11 | does not work |
| 5 | Reading | Two ways. The output of the outer pseudo-terminal: whole frames, about 50 KB a second when idle. `dist/tmax --capture`: the rows of the terminal with colours, 3905 bytes for 24 rows, about 98 ms a call; good for a lead that waits for a line, after the escape codes are stripped. `--frames`: one line, mode and a render count only. | — | works |
| 6 | Load, size | Load (1 minute) 5.0 to 6.3 on 8 cores while the agent thought, with three other tabs running single test files. Daemon 65 to 135 MB and about 3 % CPU; TUI client 16 to 40 MB; launcher 8 to 17 MB; agent 170 to 520 MB. The client redraws the whole frame 5 to 9 times a second when nothing changes (11306 renders in 20.5 minutes). | 08:02, 08:22 | works (cost noted) |
| 7 | State of the agent from outside | Nothing. `--frames` says `tui ready renders=… mode=terminal`; `--status` says mode, buffer, errors. No sign of working or waiting for a permission. | — | as expected: none |

#### Part 2: LIVE DEVELOPMENT

Steps a, b, d, e, c, k and j were done by the inner agent from its terminal with `./dist/tmax -e`, then checked by the tab from outside. The tab gave the steps in batches, not one by one: a turn of the agent takes 20 s to 3 minutes. Steps f and g were timed by the tab, with the two edits made by the agent.

| # | Step | What happened | Time | Verdict |
|---|---|---|---|---|
| a | Define | `(defun trial-double (n) (* n 2))` through `-e`, then `(trial-double 21)` → `42`; checked from outside a minute later: `42`. | 08:17 → 08:20 | works |
| b | Redefine | `(project-status)` → `No project`. Redefined through `-e` with the message `TRIAL: project-status redefined live`. Then `-e` → the new message; M-x `project-status` typed in the editor → row 49 `TRIAL: project-status redefined live`. No restart. | 08:17 → 08:27 | works |
| c | A key | The agent ran `(key-bind "SPC T" "(trial-hello)" "normal")`. The tab typed `SPC T` in the editor → row 49 `TRIAL-HELLO-LIVE`. `(describe-key "SPC T")` → `["(trial-hello)","SPC T","normal","No documentation available"]`. | 08:33 | works |
| d | State kept | `(defvar *trial-count* 7)`, `(buffer-create "trial-state")`, `(visual-line-mode)`, then redefinitions, an error, `(require-module …)` again and `(eval-init-file)`: `*trial-count*` → `7` each time; `trial-state` in `(buffer-list)` each time. The mode was not read again (not tried). | — | works (mode not checked) |
| e | An error | `(defun trial-broken () (interactive) (message (concat "x" (undefined-trial-fn))))`, then the call: `-e` → `Undefined symbol: undefined-trial-fn`; no report buffer, the editor alive. By key (`SPC Y` bound to it): the editor opened `*Backtrace:frame-1795996863718-gosjnisjb*`, row 49 `[TL1001] Undefined symbol: undefined-trial-fn (seen 1 time)`, text `1  trial-broken  <string>:1  ()`. The editor survived. The broken definition stayed in place (and for `project-status` the new one stayed: the old behaviour is gone until it is defined again). | 08:20, 08:40 | partly |
| f | Files | Init file `$HOME/.config/tmax/init.tlisp` (looked for at `runtime/binding-runtime.ts:217`): loaded at start. After the restart `(trial-from-init)` → `99`, the variable → `"from-init-file"`, `SPC I` typed in the editor → `TRIAL-INIT-FILE`. It can also be loaded into the running instance: `(eval-init-file)` (`editor.ts:2235`) → same three results, `*trial-count*` still 7. Module file: the agent added `trial-module-fn` to `shell.tlisp`; in the running instance the function stayed undefined; `(require-module "editor/commands/shell")` again returned `null` and loaded nothing new (state kept). After rebuild and restart: `(trial-module-fn)` → `7`. After the restart the live definitions were gone (`*trial-count*`, `trial-double`, `trial-hello` undefined); the list of buffers came back from the workspace, with the text of `*scratch*`. | 08:43 → 08:44 | init: works; module: partly |
| g | The border | One TypeScript message (`Buffer is read-only` → `Buffer is read-only (trial)`, `api/buffer-ops.ts:376`): not in the running instance; after `bun run build` (1.4 s) and a restart (6.3 s from the kill to the first answer) it is there. The binary holds the T-Lisp files too, so a module file takes the same road. | 08:44 | needs rebuild + restart |
| h | From the editor itself | Three commands are written (`commands/eval.tlisp:100-104` in the report; the three `key-bind` forms are at `:102-104`): `M-:` eval-expression, `SPC e e` eval-last-sexp, `SPC e b` eval-buffer. From a keyboard none can be used: ESC and `:` arrive as Escape then `:` and open the vim command line (F6); `SPC e` runs `markdown-edit-src` (F7), so `SPC e e` and `SPC e b` do nothing (tried by terminal keys at 500 ms and by names through the socket). `M-:` sent by name through the socket works (`Eval:` in the minibuffer). A value never goes into a buffer: the command writes `=> value` to the status line and `*Messages*`. The vim command line does not evaluate a form (`Unknown command: (trial-cl)`). | 08:38 → 08:48 | does not work by key |

#### Step i: the REPL

Recorded in the running editor.

1. `SPC e e` after a form typed in `*scratch*`: nothing. The value was not shown anywhere; the function was not defined (`Undefined symbol: trial-from-buffer`), with the cursor on the closing paren and with it after the form. Cause F7.
2. `M-:`: cannot be typed from a terminal (F6). By name through the socket: the minibuffer shows `Eval:`. A form `(+ 1 2)` typed as single keys came through without its spaces (`Undefined symbol: +12`), so the report has no clean value from it.
3. State kept between calls: through `-e` yes (`*trial-count*` → 7 in call after call; `trial-hello` defined in one call and bound in the next). Through `SPC e e`: no call happens.
4. One `-e` call from inside the terminal: ten calls took 1.419 s, so **0.142 s a call**. From outside: 0.098 s a call.
5. The table of the report:

| Feature of an ielm-like buffer | Today | Where, in the report |
|---|---|---|
| A prompt in a buffer | missing | no REPL buffer in `src` (search for ielm, lisp-interaction, repl-mode, `*repl*`: nothing) |
| A key that evaluates in the running editor | written, not reachable from a keyboard | `commands/eval.tlisp:100-104` in the report; the `key-bind` forms are at `:102-104`; F6, F7 |
| The value printed in the buffer | missing | the value goes to the status line and `*Messages*` (`commands/eval.tlisp:19-29` in the report) |
| The history in the buffer | missing | only a minibuffer history for `M-:` (`eval-expression-history`, `commands/eval.tlisp:47-51`) |
| An error shown with its source | partly | by key: a `*Backtrace:<frame>*` buffer with `name module:line:col`; by `-e`: no buffer |
| The state live | works | same interpreter as `tmax -e` (`commands/eval.tlisp:39-41` in the report; the docstring runs from `:40`); steps a, b, c |

6. The loop by hand, with what works today. From the keyboard alone there is no round: no eval key works. The shortest round that works: type the form in `*scratch*` (`A`, the form, Escape); `SPC !` (2 keys) to open a terminal; type `./dist/tmax -e '` the same form a second time `'`, Enter (about 30 keys and the form twice); read the value in the terminal; `C-\` (1 key) to come back. **One round is the form typed twice and about 35 keys, and the value is never in the buffer.** If `SPC e e` were free, a round would be: type the form, Escape, `SPC e e` (3 keys), then open `*Messages*` to see the value again. What is unpleasant: the value is not under the form, the form must be typed again or copied, and the screen leaves the buffer.

The two older questions of the report: `scripts/repl.ts` runs the bare interpreter (`tlisp/repl.ts` holds a `TLispInterpreterImpl`; no editor is created there), so it cannot read `(cursor-line)` of the open editor; the tab did not run it. A REPL in a terminal of tmax against the editor it sits in is not built; the nearest thing is a shell there and one `-e` a call.

#### Step j: the debugger

With the error of step e, from the terminal, the agent read:

| Call | What it gave |
|---|---|
| `--last-error` | `error[TL1001]: Undefined symbol: undefined-trial-fn` and `--> 1:60` (the place in the `-e` text) |
| `--backtrace` | `1: trial-broken at <string>:1:2` |
| `--diagnostics` | the last 30 errors, one line each |
| `--messages` | the log |

For a function that lives in a module file the backtrace names every frame with module, line and column:

```
1: string-trim at editor/commands/man:36:13
2: man--parse-topic at editor/commands/man:99:18
3: man-run at editor/commands/man:107:6
4: editor/commands/man/man at <string>:1:2
```

The file is not spelled out. `help-source-location` gives it: `{"file":"/$bunfs/root/core/commands/project.tlisp","line":93,…}`, a path inside the binary; the file on disk is `src/tlisp/core/commands/project.tlisp`. The agent can open that place with its own editor. The report buffer is readable by a program: `(buffer-text)` after the call gives its two lines. A pause was not seen: the call returned the error at once; the tab did not search the code for one (this document did: §4.5). So the loop "error, look at the stack, read a variable, redefine, run again" has: the stack (text, by module:line:col), the redefinition and the new run. It lacks: a pause, a way to read a variable at the error, a report for an error made by `-e`, and a place for a function that was defined through `-e` (`<string>:1`).

#### Step k: the help tools

| Tool | Can an agent reach it today | How | What is missing |
|---|---|---|---|
| describe-function | yes, as a buffer | `(describe-function "name")` by `-e` → `*Help*`; text by `(buffer-text)` | the frame jumps to `*Help*` and leaves the terminal (F9); shows the module's first text, not the live definition; `No documentation available` for a redefined function; `defun is not defined.` for the special form |
| describe-variable | not called by the tab | same file, exported | — |
| describe-mode | yes, as a buffer | `(describe-mode)` or `(describe-mode "normal")`; 457 lines for normal | F9 |
| describe-key | yes, as a value and a buffer | `(describe-key "SPC !")` → `["(shell-start)","SPC !","normal","No documentation available"]` | F9; no docstring for `shell-start` |
| apropos | yes, as a buffer | `(editor/commands/describe/apropos-run "regex")`; `apropos` itself opens a prompt | F9; the agent had to drive the minibuffer from `-e` |
| apropos-documentation | one error | `(editor/commands/describe/apropos-documentation-run "terminal")` → `lambda expects 0-0 arguments, got 1` | the call is not clear; F9 |
| helpgrep | yes, as a buffer | `(editor/commands/describe/helpgrep-run "shell-start")` → `helpgrep`; the agent used `helpgrep-search` | F9 |
| the info reader | yes, as a buffer | `(editor/commands/describe/info-tlisp)` → `*Info*`, `Node: Top` | F9 |
| man | yes, as a buffer | `(man "ls")` → `*Man*` | F9 |
| `documentation` | no | `(documentation "project-status")` and with `quote` → `Undefined symbol: documentation`, although the contribution is defined (`tlisp-api.ts:666`) | reachable under that name |
| help-source-location | yes, as a value | `(help-source-location "project-status")` → file, line, excerpt (`editor.ts:1668`) | the file is the path inside the binary |
| help-symbol-references | yes, as a value | → `["editor/commands/project"]` (`editor.ts:1698`) | — |
| `--capture`, `--messages` | yes, as text | the launcher | — |

**The test from the goal.** The agent may solve a task by asking the instance only: "find, from what this editor tells you, how a command is defined and bound to a key, then define one and bind it". It found how a command is defined and how a key is bound. From `describe-function` on two existing commands it saw `(defun name () "doc" (interactive) …)`, and from `describe-function "key-bind"` and the manual node `Key Bindings` it got the signature and the examples of `key-bind`. It defined `trial-hello` and bound `SPC T`, and the editor confirmed both by lookup. What it could not find: the manual does not say that a command needs `(interactive)`; `helpgrep-search "interactive"` finds four lines and none is about declaring a command; `describe-function` cannot describe `defun` or `interactive`. Where it had to guess: the name `buffer-text` (taken from the instructions of the project, not from the editor), `hashmap-get` (from an error message), and the ordinary Lisp names. It could not press the key from its terminal: "I found no function that delivers a key press to the editor" (TRIAL-K.md:61, the report of the agent), although `tmaxclient --key` exists (`client/cli.ts:35`). The task took 15 min 42 s and 111k tokens. Most of that went into two things: driving the prompts of apropos and info from `-e`, and finding how to get the screen back to its terminal after its first describe call.

#### The faults, with their evidence

"The report" is the place of each fault. "Code" is the line the report names; each was opened again for this document. The issue numbers were given by the lead on 2026-11-30, after the report; the lead filed them. F7 is held by #343, which existed before the trial.

| F | The fault | The evidence | Code |
|---|---|---|---|
| F1 (#394) | The first frame of the agent is drawn over the old text | Screen at 07:44:56, row 1: `WelcomeMtoaClaudecCode-v2.1.329.wt-trial % echo "SOCK=$TMAX_SOCKET TMP=$TMPDIR H`; row 3: `SLet'stgettstarted.l.wDllTJ/s TMP=/tmp/tmax-trial.wDllTJ/tmp HOME=/tmp/tmax-tria`. The plain pseudo-terminal at the same moment, row 5: `Welcome to Claude Code v2.1.329`. The agent begins with `ESC 7`, `ESC [ r`, `ESC 8`. Reproduced apart from the editor: the bytes of the plain terminal, given to the parser and the screen buffer of tmax, give `Welcome\x1b[0mM\x1b[4;…mto` | `syntax/ansi-parser.ts:128-129`: "ESC 7 / ESC 8 — save/restore cursor (no-op for now, acknowledge)" |
| F2 (#395) | The inner terminal is 80 by 23 and does not follow the window | `stty size` → `23 80` in a window of 160 by 50; after the window went to 120 by 40, the rows were still 23 lines of 80 | `api/shell-ops.ts:31-37` takes the size the daemon knows and takes one row off; `shell-resize` has no caller in `src` |
| F3 (#396) | After `C-\`, `SPC !` starts a new terminal and the frame keeps the old one | `(shell-list)` → `["term-9c7099bb","term-ae19addb"]`, a second zsh (pid 76637). The tab typed `echo TYPED-INTO-SECOND`: the rows of the new terminal hold `TYPED-INTO-SECOND`; the frame still showed the text of the agent and its input box. The module variable cannot be set from `-e` (`set!: variable … is not defined`) | `editor.ts:186-200`: the cached id is cleared only when the function runs while the mode is not terminal, and on leaving the terminal it does not run |
| F4 (#397) | Text past the last column is lost | In the plain terminal zsh wrapped: `…01234567` then `89 rg -c defun src/x`. In the terminal of tmax the next row stayed empty (at 8, 20 and 60 ms a key) | the report did not look for the place |
| F5 (#398) | Keys that come fast are not safe | At 8 ms a key one prompt arrived changed: `rg -c defun` → `r -gc defun`. Two keys 60 ms apart (`l`, `x`) changed another character than the one meant. At 8 ms nine short messages (12 to 92 characters) arrived whole; single keys 150 ms or more apart always arrived | `client/tui-client.ts:407-441`: each piece of input runs in a loop of its own; the report did not find the place |
| F6 (#399) | An Alt chord cannot be typed | ESC then `:` (60 ms apart, or both bytes in one write) → `49| :` and `--COMMAND--` | `frontend/render/input.ts:54-96` makes no `M-` key |
| F7 (#343) | `SPC e e` and `SPC e b` do nothing | `(describe-key "SPC e")` → `["(markdown-edit-src)","SPC e","normal","No documentation available"]`. The same defect as #343. No entry in `*Messages*` after the keys | not named by the report. For this document: `(key-bind "SPC e" "(markdown-edit-src)" "normal")` at `commands/markdown/src-blocks.tlisp:462`, beside the two bindings at `commands/eval.tlisp:103-104` |
| F8 (#400) | A paste is not bracketed | The agent asks for bracketed paste inside; the outer terminal never gets it. Sent bare, three lines became two messages and one line in the box | no `2004` in `client/tui-client.ts` or `frontend/render/input.ts` |
| F9 (#401) | A help call from the terminal takes the screen away | Three times (08:23, 08:25, 08:27) after a describe call by `-e`. Row 49: `TRIAL: project-status redefined live`; row 50: `--NORMAL--    *Help*    L1 C1 [help] (Indent …`. Keys typed then went into `*Help*` (`Buffer is read-only`). `(editor-set-mode "terminal")` from outside brought the terminal back | the report names no line. For this document: §4.6, limit 1 |
| F10 (#402) | The backslash is lost in a message | `*Messages*`: `-- TERMINAL -- (C- to return to editor)` | `commands/shell.tlisp:19` |
| F11 (#403) | An error made by `-e` makes no report buffer, and its frame has no place | `*Backtrace:<frame>*` is made for the keys of a frame only. `--backtrace` → `1: trial-broken at <string>:1:2` | the report names `server.ts:829`; this document counts `server/server.ts:820-830`; §4.5 |
| F12 (#404) | `documentation` is not found by `-e` | `Undefined symbol: documentation` | the report names `tlisp-api.ts:666` and did not look further. For this document: `:665-670` is the contribution; §4.6 says what it registers |
| F13 (#405) | `apropos-documentation-run` with one argument fails | `lambda expects 0-0 arguments, got 1` | `commands/describe.tlisp:306-322`; the report gives no cause |

Two notes of the report that are not faults of the terminal: T-Lisp has no `map` (`Undefined symbol: map`); the agent in the file task wrote and removed its own temp files under `/tmp/.trial-b-err-$$`, outside the worktree, against the rule it was given.

#### What the trial says is missing

The order of the report is "the order that reaches it soonest". The numbers are those of the report.

| The goal | What is missing |
|---|---|
| Hosting an agent in a terminal | 1. Save and restore the cursor in the ANSI parser (F1, #394). 2. The inner terminal takes the size of the window and follows its resize (F2, #395). 3. Text past the last column goes to the next row (F4, #397). 4. `SPC !` returns to the terminal that runs, or a command lists and switches terminals; the frame shows the terminal that gets the keys (F3, #396). 5. Fast keys keep their order; an Alt chord arrives as one key (F5, #398; F6, #399). 6. The outer terminal gets bracketed paste when the program inside asks for it (F8, #400). 7. A call from the terminal that opens a buffer does not take the screen away, or one key brings the terminal back (F9, #401). |
| The instance changed live | 8. An eval key that works from a keyboard (F7, #343; F6, #399). 9. The buffer `*tlisp-repl*` in the mode `tlisp-repl-mode` (the report names issue 393 for it): prompt in the buffer, a key that evaluates in the running editor, the value under the form, the history in the buffer, an error with its source, the live state. 10. A way to load a changed module again into the running instance, and, in the binary, a module that is read from disk. 11. `describe-function` shows the definition that runs now. 12. A report for an error made by `-e`, with the place of a function defined through `-e` (F11, #403). |
| The debugger in the work | 13. The pause (phase 2): stop at the error, read the stack, read a variable, redefine, run again. 14. The backtrace names the file as well as the module, and the path is one on disk. |
| The help tools for an agent | 15. `documentation` by name (F12, #404); `apropos-documentation-run` that takes its argument (F13, #405). 16. The help says that a command needs `(interactive)`, and how to define and bind one (the manual does not). 17. One place where the editor tells an agent what it can do from a terminal: `-e` to change the instance, `--key` to press a key, `--capture` to read the screen, `(buffer-text)` to read a help buffer. |

#### What the trial did not try

- The single-process editor (`tmax file` with no daemon) and the source mode (`bun src/main.ts`).
- A module read from disk in the running instance, and the load of a changed module in the source mode.
- The mode of step d after the redefinitions (the lighters were not read again).
- A frame of the report buffer for a function that lives in a module file (the backtrace of `-e` does name it).
- `scripts/repl.ts`.
- Ctrl keys one by one (C-c, C-l, C-a, C-u gave results the tab could not read), Down, Left, Right, Home, End, PageUp, function keys, the mouse, emoji and wide characters typed in the terminal.
- A paste from a real terminal program: the tab sent the bytes itself, with and without the markers.
- A comparison frame by frame with the plain terminal: about 60 screens were read by eye. The run of the agent in the plain terminal stopped at its question about the folder (a wrong key of the tab).
- A resize while the frame shows a buffer.
- Thirty minutes of one turn of the agent without an interrupt of the tab: the longest turn was 15 min 42 s, the longest session 29 minutes.
- Whether the agent left files in the system temp folder: the tab does not scan that folder (the rule).

#### What the trial changes in §4

| Where | §4 says, from the code | The trial saw |
|---|---|---|
| §4.1, rows 1 to 3 | three keys evaluate a form | none of the three can be used from a keyboard (F6, F7). `M-:` works when its name is sent through the socket |
| §4.1, row 5 | `-e` starts an editor when none answers | a call takes 0.142 s from inside the terminal and 0.098 s from outside |
| §4.2 | a function of the same module keeps the old definition | not exercised. The trial redefined `project-status` at the top level and called it by `M-x`. It did not look at a function of the same module that calls it |
| §4.3 | a module is loaded once | met: `require-module` again loaded nothing |
| §4.5 | an `eval` request makes no report | met (F11) |
| §4.6 | the commands switch the buffer | met, with a cost the code does not show: the screen left the terminal (F9) |
| §4.7 | one terminal; nothing returns to a terminal left before | met, and more: the frame keeps the old terminal while the keys go to the new one (F3) |

One disagreement between the report and another document. RFC-042 §2 says "The PTY follows the size of the editor (`src/editor/editor.ts:3771-3774`)" (`docs/rfcs/RFC-042-agent-aware-workspaces.md:29`). The code it names resizes the PTY of the terminal inside a resize of the editor (`editor.ts:3769-3775`). The trial saw the inner terminal stay at 23 rows of 80 in a window of 160 by 50, and stay so after the window was resized (F2). This document records the two; it changes neither.

## 6. The gap, from the goals to today

One list of parts. "Exists" points at §4. "Missing" is what no file under `src/` holds today.

| # | The part | Exists | Missing | Depends on |
|---|---|---|---|---|
| 1 | The `*tlisp-repl*` buffer | the evaluation (§4.1). No eval key worked from a keyboard in the trial (§5.3, F6, F7) | the buffer, a prompt, a key that can be typed, the value under the form, a history in the buffer, a mode with keys, a form on several lines (§4.4) | nothing. No runtime change |
| 2 | A redefinition is seen at once by every caller that looks the name up at its next call. A function value that was saved and a call that is running keep the old one (§4.2) | a key and a caller of the global environment (§4.2) | a redefine that reaches a function of the same module and the cache of the exports; a module loaded again into its environment (§4.3) | an interpreter change. Not the runtime change of RFC-043 |
| 3 | A redefinition can be taken back | `key-unbind` for a key | the definition a name had before, kept per name; a command that puts it back | nothing |
| 4 | The instance shows what changed live and is not in a file (D5) | nothing | the list, of the definitions and the bindings first; a way to write an item of the list into a file. A variable, a buffer or a mode changed live are not in it (open) | nothing of RFC-043. A change of the interpreter and of the registry (§7, step 3) |
| 5 | A private instance for an agent (D1) | a private socket by `TMAX_SOCKET`, as the trial does | a rule or a command that makes one, built from main, and names it | nothing for the rule; RFC-042 for one per tab |
| 6 | The permission of the user: once per session, taken back, a list of what the agent changed (D2) | nothing asks (§4.8) | the permission, the two commands, the list | nothing. The window policy of RFC-047 §4.9 is about typing in a window, not about this |
| 7 | A change on main is applied live to the editor of the user (D1, D6) | `tmax -e`, `load`, `eval-init-file` (§4.1) | a way to apply the text of a module of main to a running instance (part 2); a record of what was applied, from which commit | parts 2, 4, 6 |
| 8 | The debugger in the loop (D7) | the report after the error (§4.5) | the pause, a variable alive, the eval line, continue | part 1; the scheduler (RFC-043 phase 1, item 2), the runtime change of design A with its limits, phase 2 |
| 9 | Help tools a program can read | a value from each tool (§4.6) | one call per tool that gives the text a human reads and changes no buffer; the source of an embedded module for `help-source-location` | nothing. No runtime change |
| 10 | An agent inside that works for hours (D3) | one terminal (§4.7) | the hosting layer: #351, #362 to #366 | RFC-042 |
| 11 | Several agents in one instance | one terminal; one interpreter per editor | several terminals with layout tabs; a rule for several agents that change one instance | RFC-042; a decision (§9, Q6) |
| 12 | Tests and the grading loop (D6) | RFC-048 grades a commit: a state `fixed` is "a commit exists that can be graded", and the grader works in a worktree of that commit (`docs/rfcs/RFC-048-the-pipeline-as-a-program.md:210`, `:314`) | the step from a live change to that commit: the file of D5 | part 4 |

## 7. The order of work

The order intends that each step gives something usable once the steps it names in "What it needs" are built. Step 1 is first **by decision** (D8). Steps 2 to 8 are a **PROPOSAL**. The results of the trial can change steps 2 to 8.

| Step | What is built | What it needs | How it is checked | The runtime change of RFC-043? |
|---|---|---|---|---|
| 1. The `*tlisp-repl*` buffer (DECIDED first, D8; its name is D9; its design is §9, Q1 and Q7) | The buffer `*tlisp-repl*`, with a prompt, for the user, in the mode `tlisp-repl-mode`, opened by the command `tlisp-repl`. A key that can be typed evaluates the form before the cursor through `editor-eval-tlisp`: not an Alt chord and not under the prefix `SPC e` (§5.3, F6, F7). The value is printed under the form. An error is printed with the rendered diagnostic of `(tlisp-last-error)`. The forms stay in the buffer. A form on several lines is not in this step: the scan of today is of one line (§4.4). That is open | the evaluation of §4.1 | M4. A test: a form on one line is typed, the key, the value in the buffer, and two keys from the end of the form to the value. An error: the message and the position in the buffer. A `defun` made in the buffer runs from a key at once | **No** |
| 2. The help tools as values (PROPOSAL) | One function per tool that returns the text a human reads and changes no buffer | the primitives of §4.6 | M6, M7. A test per tool: the text comes back as a value, and the current buffer and the cursor are as before. M8. The task of step k (§5.3) is run again, and the agent writes down the names it guessed; that list is read | **No** |
| 3. The instance says what changed live (PROPOSAL; D5) | A list of the definitions and the bindings made after the start, each with its text or its command string, and a way to write one into a file | nothing | M2. A test: three live changes, the list names three; after they are written to a file and loaded, the list is empty | **No**. It is a change of the interpreter and of the registry |
| 4. A redefinition reaches every caller that looks the name up (PROPOSAL) | A redefine that names its target: a module or the top level. It replaces the binding there and drops the cache of the exports. And a module is loaded again into its own environment | RFC-043 §5.13 names the same command for the debugger | M1. The four callers give the new value: probe P3 then gives `(2 2 2 2)`. A module loaded again gives its new text: probe P1 then gives `(2 2)` | **No**. Not the runtime change of design A |
| 5. The permission and the private instance (PROPOSAL; D1, D2) | A command in a window of the user gives the permission for the session and one takes it back. The instance lists what the agent changed under it. A rule names how an agent makes a private instance | steps 3 and 4 of this table; §9, Q4 and Q5 | M3. A change to the editor of the user is refused before the permission and goes after it. After the permission is taken back it is refused again | **No** |
| 6. A change on main reaches the editor of the user (PROPOSAL; D6) | The text of a module from the commit on main is applied to the editor of the user, under the permission. The instance records the commit | steps 4 and 5 of this table; §9, Q2 and Q3 | A test: a module changed on main, the editor of the user shows the new behaviour after the apply, with no restart. The record names the commit. A check of its own, not one of M1 to M8 | **No** for a module of T-Lisp. A change to TypeScript is §9, Q2 |
| 7. The debugger in `*tlisp-repl*` (PROPOSAL; D7) | Phase 2 of RFC-043, with the `*tlisp-repl*` buffer as the buffer of the pause | the `*tlisp-repl*` buffer of step 1; the scheduler of phase 1; the runtime change of design A, after its performance limits hold; phase 2 | M5. The checks of RFC-043 §6.5, with the `*tlisp-repl*` buffer in the place of the eval line | **Yes** |
| 8. The agent inside (PROPOSAL; D3) | The hosting layer of RFC-042. An agent gets the `*tlisp-repl*` buffer by its keys (D4) | #351, #362 to #366; the `*tlisp-repl*` buffer of step 1, for the agent to get it | the checks of RFC-042. None of M1 to M8 | **No** |

Step 2 is placed before step 3 because it needs no earlier step and has no order in it.

**What no step of this table covers.** §6 part 3 (a change taken back) has no step and no question here: it is open. Of the seventeen items of the list in §5.3, item 9 is step 1, item 13 is step 7, and item 10 has a step for its first half only (step 4). Items 1 to 8, 12 and 15 name faults or what a fault leaves missing; those faults are issues the lead filed (F1 to F13, with their numbers in the table of §5.3), and no step here fixes one of them. Items 10 (its second half), 11, 14, 16 and 17 have no step here: they are open. Steps 3, 4, 5 and 6 are in the order of their needs.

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
| 1 | An agent changes the running editor the user works in | D1, D2, D6: tried in a private instance, allowed once per session, only from main. The code of the permission is not built: today any caller that can send an `eval` request to the socket changes the instance (§4.8) | M3 |
| 2 | A change that is not in a file is lost when the instance ends | D5. The list is not built | M2 |
| 3 | A half-changed instance: one caller has the new definition, another the old | nothing. Measured: probe P3 | M1 |
| 4 | A lost socket. `-e` starts an editor when none answers (§4.1). In the one-process mode that editor is another instance: "the embedded editor cannot share the daemon's state" (`cli/launcher.ts:396-404`). The sweep removed the socket of the user's editor twice (#380; `docs/learnings.md:307-315`) | every command of a test carries a private socket, a private temp folder and a private HOME (`docs/learnings.md:312`). The wrapper of the tests refuses the default socket | none of M1 to M8. Open. RFC-047 §4.1 proposes that no editor is started by accident; it is not approved and not built |
| 5 | The agent in a terminal of the editor of the user can reach that editor: when its shell has no `TMAX_SOCKET` of its own, `tmax -e` names the socket of the user (`core/socket-path.ts:35-37`) | D1: the agent works in a private instance. How that instance is made is §9, Q4 | the trial found that the shell of the terminal has the three private variables of its editor (§5.3, step d) |
| 6 | The machine rules: one heavy run at a time; never the default socket; never the two folders of the demo editor | `docs/learnings.md:307-321`; the order of every tab | — |
| 7 | The source of a definition made live is not found: the debugger opens the text as loaded, and the help tools search the files of the modules, where an older form of the same name can be (§4.2, §4.6) | nothing | none of M1 to M8. M6 is about the text of the help tools, not about the source of a live definition. Open |

### 9.2 Measures of done

The measures M1 to M8 are in §1, and each is **proposed**. An exploration has no date of done. It is done when the user decides what to build of §7.

### 9.3 Questions for the user

The decisions D1 to D9 are under "Decisions of the user". These questions are open. Each has its options and a recommendation. None is answered here.

**Q1. Where does a definition made in the `*tlisp-repl*` buffer live?**
- (a) In the global environment, as today. A key and a caller of the global environment get it (probe P3, probe P4). The dispatch of a command by name looks in the global environment first (`editor.ts:2430-2434`). A function of the same module keeps the old one (probe P3). The buffer says so when the name is already defined in a module.
- (b) When the name is the export of one module, the definition replaces it there, and every caller that looks the name up gets it.
- (c) The buffer asks for the module each time.
- *Recommendation:* (a) in step 1, which needs no runtime change by D8, with the buffer saying so; then (b) in step 4.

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
- (c) The form is evaluated by `SPC e e` only, as in any buffer today. That key ran nothing from a keyboard in the trial; #343 holds it (§5.3, F7).
- *Recommendation:* (a).

### 9.4 Out of scope

The hosting layer (RFC-042). The phases of the debugger (RFC-043). The code of the window policy (RFC-047). The pipeline (RFC-048). The adw mode (RFC-049, RFC-050). Fikra as the way in (D3). A `*tlisp-repl*` buffer for an agent before the user has one (D4). Saving the state of an instance to a file as an image. A change to TypeScript applied live (§9, Q2).

### 9.5 What I did not check

- I started no editor. The four probes ran on the bare interpreter, which has no primitive of the editor.
- I ran no compiled binary. That a module of the embedded text has the path `<embedded:name>` is read from the loader.
- I did not check whether `M-x` lists a function defined at the top level before the next module is loaded.
- I did not run apropos in an editor (§4.6, limit 4), nor `help-source-location` in a compiled binary (§4.6, limit 3).
- I did not check the permissions of the socket file.
- I did not read RFC-046 and RFC-027 whole. I read their status lines and what RFC-042 §1 says of them.
- I ran none of the steps of the trial. The results of §5.3 are those of the report, and each line of the code the report names was opened again.

## 10. Review record

The review was by codex, read only, on 2026-11-30, against the code, the report of the trial and the document itself. A coach (codex, read only) ran between the grader and the fix of each round below the bar.

| Round | Commit graded | Grade | What the round found |
|---|---|---|---|
| 1 | `940bb0b1` | 7/10, provisional: 11 of the 48 claims of the plan were not checked, because outputs were cut | five findings. The coach found nineteen more members of their classes |
| 2 | `670b3009` | 8/10. The 21 claims of the plan were confirmed | three findings. The coach found seven more members |
| 3 | `f0369621` | 9/10. The 14 claims of the plan were confirmed | one finding, of low severity |

The first round at 9 is the last. The grade is on commit `f0369621`. Two changes were made after it and are not graded: the fix of that one finding (the last sentence of the second section), and this record. The prompt of each round, its verdict, the coach documents and the answers of the author are in `CODEX/`, which is not committed.

The classes that the three rounds closed: a claim on a call or a flag that forgets an earlier branch; a named thing (a measure, a fault, a need) that no step covers and that was not named open; a promise wider than its evidence; a count that disagrees with its list; a decision recorded outside the section of the decisions; a step whose needs leave out what it uses; and a number that its source does not give.
