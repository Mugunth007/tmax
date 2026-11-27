# RFC-043: A T-Lisp debugger inside tmax

**Status:** Proposed 2026-11-27. The two design decisions in §5 are approved by the user. The requirements list in §6 is approved by the user (2026-11-27). Implementation is tracked in #367. Review record: §11.

**Related:** #367 (the issue), [RFC-042](RFC-042-agent-aware-workspaces.md) (agent-aware workspaces: a pause in one tab must not stop the others), `src/tlisp/evaluator.ts` (`debugState`, the trace hooks), `src/tlisp/interpreter.ts`, `src/tlisp/core/commands/describe.tlisp` (source links), `docs/learnings.md`, `src/tlisp/CLAUDE.md`

---

## 1. Problem

tmax has no way to stop a T-Lisp program and look at it. Most of the editor's own logic is T-Lisp, and the plan is to move development work into tmax, where the loops that run the work will also be T-Lisp. Today, when a T-Lisp function fails, the user gets an error and must find the cause by reading code or by adding print statements.

## 2. What exists today (checked against the source and measured 2026-11-27)

The measurements come from `/Users/mekael/.bun/bin/bun run src/tlisp/cli.ts -e '…'` and from small scripts that call `executeAsync` on a new interpreter.

### 2.1 The interpreter

| Piece | Where | What is there | What is missing |
|---|---|---|---|
| Debug stack | `DebugState`, `src/tlisp/debug-state.ts:23`. One per evaluator, `src/tlisp/evaluator.ts:159`. | A frame has a function name and, sometimes, the position of the call (`debug-state.ts:31`; the type is `src/tlisp/diagnostics.ts:29-34`). The first frame is the outermost. | The arguments, the local variables and the environment of the frame. A function that is not a symbol is named `<anonymous>` (`src/tlisp/evaluator/function-calls.ts:115`). |
| Size limit | `debug-state.ts:11`, `:30` | At most 256 frames. | A frame past the limit is dropped without a count. The pop that ends that call is still made (`debug-state.ts:34-36`), so one more frame is lost. Measured: a recursion of 401 calls stores 255 frames, the outermost ones. The frames next to the error are lost. |
| Hooks | `traceEnter` and `traceExit`, `function-calls.ts:110`, `:137`. Called at `evaluator.ts:334-336`, `:1739-1741` and `:1855-1857`. | They push and pop the frame around each call, on the sync and the async path. They write a trace line for functions named in `(trace …)` only (`function-calls.ts:117-126`). | They cannot stop the program. |
| Last error | One slot, `debug-state.ts:46`. `makeError` fills it, `evaluator.ts:211-242`, and copies the stack into the diagnostic (`:232`). | An error made with `makeError` has a line and a stack. | Not every error is made with it. A text search finds 25 occurrences of `makeError(` and 273 error objects written out by hand in `src/tlisp`. Those have no line, no stack and nothing in the slot. Examples: `+` (`evaluator.ts:2627-2631`) and the T-Lisp `(error …)` (`src/tlisp/stdlib.ts:758-765`). Measured: after `(+ 1 "x")`, after `(car 1)` and after `(error "boom")`, `(tlisp-last-error)` returns nil. |
| Access | `getDebugState()`, `src/tlisp/interpreter.ts:56`. The T-Lisp functions `trace`, `untrace`, `trace-list`, `tlisp-last-error`, `tlisp-last-error-json` and `tlisp-backtrace` (`interpreter.ts:63-120`). | `tlisp-backtrace` shows the live stack. | After an error the live stack is empty. Only a stack saved in a diagnostic lasts, and most errors have none. |
| Tail calls | Only the sync evaluator makes them (`createTailCall`, `evaluator.ts:1714`; the trampoline is `:309-346`). The async call does not (`:1810-1859`). | | Measured: three tail calls leave 0 frames on the sync path and 4 on the async path (section 8, question 3). |

### 2.2 The two evaluators on the key path

Every key press starts on the async evaluator: `handleKey` (`src/editor/editor.ts:2632`), then a mode handler, then `executeCommandAsync` (`src/editor/handlers/normal-handler.ts:381`, `src/editor/editor.ts:2496`), then `executeAsync` (`editor.ts:2499`). But the async evaluator hands most special forms to the sync evaluator.

| On the key path, a form is run by | The forms | Where |
|---|---|---|
| the async evaluator | function calls, and `if`, `let`, `let*`, `cond`, `progn`, `while`, `async-let` | `evalListAsync`, `evaluator.ts:733`, the switch at `:768-780` |
| the sync evaluator | everything inside `when`, `unless`, `and`, `or`, `condition-case`, `dolist`, and the other forms of the table at `src/tlisp/evaluator/special-form-dispatch.ts:64-104` | the default branch at `evaluator.ts:781-782` calls the sync `evalList` (`:622`) for the whole form, body included |
| the sync evaluator | every function called through `funcall`, `apply`, `mapcar`, `filter`, `sort`, `stable-sort` | the sync helper `call`, `src/tlisp/stdlib.ts:322-336`, used at `:479-503` and `:511-524` |
| the sync evaluator | the body of a macro, while a macro call is expanded | `tryMacroExpansion`, `src/tlisp/evaluator/function-calls.ts:59-80`, a sync call at `:76`. The async path uses it at `evaluator.ts:1826` |
| the sync evaluator | the functions that `run-hooks` runs | `src/editor/api/hook-ops.ts:55-56` for a function, `:49-50` for a name. `run-hooks` is at `:157` |

Measured. For `(when t (f 1))`, `(and t (f 2))`, `(condition-case e (f 3) …)` and `(dolist (i (list 4)) (f i))` the async evaluator sees only the first word of the form. `f` and its body run on the sync evaluator. For `(f 5)` and `(let ((a 1)) (f a))` every form runs on the async evaluator. With `mapcar`, the async evaluator sees `mapcar` only. Measured also: an error in a function that `mapcar` calls is reported as a general runtime error with the stack `outer, mapcar`. The function itself has no frame.

Two reasons for that last measurement. The helper `call` does not go through `traceEnter`, so the function it calls gets no frame. And the helper replaces the error of that function by a new `Error` that has only the message (`stdlib.ts:327-331`), so the code and the diagnostic of the error are lost.

Measured also: an async builtin does not work inside the sync forms. Inside `async-let`, `(make-promise (lambda () 7))` returns 7 in the body of `if`, `let`, `progn` and `cond`. Inside `when`, and inside a function that `mapcar` calls, it fails with "make-promise requires async evaluation; use async-let". The sync part runs without the evaluation context.

Counted with a text search in the 156 `.tlisp` files of `src/tlisp/core`: `and` 537, `or` 360, `condition-case` 181, `dolist` 91, `when` 36, `unless` 9. In all 1,214 forms.

Why this matters. The async evaluator can wait for a promise: it waits for the result of an async builtin (`evaluator.ts:1877-1878`). The sync evaluator cannot wait without stopping the event loop of the daemon, and then no key can arrive. So a program can stop only where the async evaluator is. Phase 2 begins by removing the sync part from the key path (section 7.5, step 1). How that was decided is in section 8, question 6.

### 2.3 Source positions

- A source position is a line, a column and an offset (`src/tlisp/source.ts:12-15`). A form does not know its file. A module is loaded without a file name (`src/tlisp/module-loader.ts:108`), although the parser takes one (`src/tlisp/parser.ts:84-86`). The module registry keeps the path of each module (`module-loader.ts:110`). An editor module has the path `<embedded:name>` (`:126`).
- `help-source-location` (`src/editor/editor.ts:1640-1668`) searches every loaded module file for `(def… NAME`. It returns the file, the line and six lines of text, or nil. `describe-function` prints it (`src/tlisp/core/commands/describe.tlisp:50-57`, `:83`).
- `help-follow` (`describe.tlisp:349-356`) describes the word at point. No command opens a file at a line today. The parts exist: `cursor-move` puts the cursor on a line (`src/editor/api/cursor-ops.ts:255`).

### 2.4 Daemon and client

- The daemon has no single request loop. Each connection has its own handler (`src/server/server.ts:1157`). Each piece of data that arrives starts a new pass of that handler. A request that waits holds only its own pass (the `await` at `server.ts:1252`). Other connections are not held. Two requests that arrive in one piece of data are handled one after the other (the loop at `server.ts:1161`).
- The TUI client sends each key as one `keypress` request and waits for the answer (`src/editor/remote-editor.ts:95-102`, `src/client/tui-client.ts:298`). It drops a request after 30 s (`remote-editor.ts:7`, `:193-196`) and shows an error line (`tui-client.ts:314-315`).
- The daemon answers a key press when `handleKey` ends. Only then does it copy the editor state to the frame (`src/server/rpc/handlers/editing.ts:241-253`). `render-state` reads the frame and nothing else (`src/server/rpc/handlers/frames.ts:9`, `:73-76`). The client repaints from that every 200 ms (`tui-client.ts:261-269`). So the client shows nothing of what happens inside a request until the request ends.
- `handleKey` has no lock (`editor.ts:2632-2703`). A second call runs while the first one waits.
- A `keypress` request without a frame goes to the active frame (`editing.ts:231`). Every `eval` request counts as "headless" (`server.ts:147`). An `eval` request can name a frame (`editing.ts:144-147`).
- There is one `Editor` per daemon (`server.ts:217`) and one interpreter per editor (`editor.ts:341`). Workspaces share the interpreter, the key bindings and the message log (`editor.ts:2755-2756`). A frame has its own mode and its own current buffer (`src/core/contracts/workspace.ts:178-205`).
- When a client disconnects, the daemon deletes its frame (`server.ts:1285-1293`).

### 2.5 The single-process editor

`tmax` without a daemon runs the same `handleKey` with another frontend (`src/main.ts:235-243`). That frontend draws after `handleKey` returns (`src/steep/assam.ts:122-126`). It repaints by itself only in terminal mode (`assam.ts:111-120`). Each key starts a new pass of its key handler (`assam.ts:122`).

### 2.6 Client flags

`--last-error`, `--backtrace` and `--diagnostics` (`src/cli/launcher.ts:239-241`). `--backtrace` runs `(tlisp-backtrace)` later, over the socket (`src/client/cli.ts:591`). After an error the live stack is empty, so it prints "No backtrace available." (`cli.ts:599-603`).

### 2.7 Missing

Stepping, breakpoints, a stack buffer and debugger commands. Arguments, local variables and an environment for each frame. A stack for most errors. A file name on a frame.

## 3. How other debuggers work

Read from source on this machine: Emacs 30.1 `debug.el`, `edebug.el`, `backtrace.el`; Clojure 1.12.4 `main.clj`, `stacktrace.clj`.

### 3.1 Emacs: the pause is a nested command loop

The interpreter does not stop. On an error or a breakpoint the interpreter calls `debug` (`debug.el`). That function opens the `*Backtrace*` buffer and starts a second command loop inside the first one. The paused program waits on the call stack. `debugger-continue` calls `exit-recursive-edit`, `debug` returns, and the interpreter goes on or unwinds the error. Emacs calls this a recursive edit.

### 3.2 Emacs: stepping by changing the program

edebug reads the function's source again and inserts a call before and after every form. Every marked form goes through one wrapper, `edebug-enter`. The wrapper decides whether to stop. A step is a stop that lasts once. Source positions are kept in a list next to the program tree, not inside it.

### 3.3 Emacs: four small rules

- Do not enter the debugger twice for one error (`debugger--duplicate-p`).
- Do not enter the debugger during a redraw (`inhibit-redisplay` check in `debug`).
- Do not trace while the debugger's own code runs (`inhibit-trace`, bound in `debug`).
- The stack is a buffer with its own mode, and some frames can be hidden (`backtrace.el`).

### 3.4 Clojure: no pause

The REPL catches the error, prints a stack trace from the Java runtime, and asks for the next input (`repl-caught`, `main.clj`). It follows the chain of causes to the root cause (`root-cause`). It reports which phase failed: reading, compiling, expanding a macro, or running (`ex-triage`). Stepping is done by tools outside the language.

### 3.5 Smalltalk and Common Lisp

| | Emacs | Smalltalk | Common Lisp |
|---|---|---|---|
| What waits | the whole program, on the call stack | one process, suspended | the program, in a nested read-eval-print loop |
| What runs the debugger | a second command loop in the same process | a separate process | the debugger loop |
| Go back and run a frame again | no | yes | yes |
| Fix the code and go on | change the function, continue | compile the new method, restart the frame | change the function, continue |
| Offers numbered choices | no | no | yes (restarts: retry, use value, store value, abort) |

Smalltalk's stack is made of ordinary objects, so the debugger can read it, change it and go back in it.

## 4. What users say about other debuggers

Collected 2026-11-27 from web pages. Two limits on the evidence: the tool that reads pages cuts long quotations at about 125 characters, so some quotes are fragments. Reddit and Emacs Stack Exchange refuse automated readers and were not read.

### 4.1 What users love

| Feature | Where it is praised |
|---|---|
| It opens on the error, with the program still alive | Smalltalk, Common Lisp |
| You can look at any value and change it | IntelliJ, Smalltalk, Common Lisp |
| You can type code at the pause | IntelliJ, Common Lisp, Emacs |
| You fix the code and go on | Smalltalk, Visual Studio, IntelliJ |
| You go back and run a frame again | Smalltalk, IntelliJ, Chrome DevTools |
| Breakpoints with a condition | IntelliJ, Visual Studio, Chrome DevTools |
| Stop when a value changes | Visual Studio, IntelliJ |
| Print a message without stopping (logpoints, tracepoints) | IntelliJ, Visual Studio, Chrome DevTools, VS Code |
| Move the execution point by hand | Visual Studio |
| Go back in time (record the run) | Visual Studio Enterprise, OCaml bytecode debugger |

### 4.2 What users dislike

| Problem | Where |
|---|---|
| Values are hard to read | Rust (top complaint in its 2026 survey), OCaml, Emacs (lines up to 5,000 characters) |
| The stack is hard to read | Emacs (one long line per frame), Common Lisp (not the same between implementations) |
| It does not stop when a crash happens | Clojure |
| Typing code at the pause is hard to find | Common Lisp (SLIME) |
| Breakpoints are weak or absent | Common Lisp, OCaml |
| Stepping is awkward, or shows expanded code | Common Lisp, Emacs (code stays instrumented) |
| Fix and go on is limited | IntelliJ (method body only), Delve (not available), Visual Studio (some users do not rely on it) |
| Going back does not undo side effects | IntelliJ, Chrome DevTools, Visual Studio |
| It is hard to set up | JavaScript in VS Code, OCaml |
| It slows the program | conditional breakpoints; Rust and Go when debug information is poor |
| The debugger breaks itself | Smalltalk (an error in the debugger crashes the system) |
| Neglected, with no maintainer | OCaml, GDB and LLDB |

### 4.3 Which debugger is called the best

- **Most features:** Visual Studio (C# and C++). "Visual Studio's debugger is the undisputed king." IntelliJ for Java is described as equal or close.
- **Changes how people work:** Smalltalk and Common Lisp. "My best debugging experience is still smalltalk from decades ago."

No survey that ranks debuggers was found.

## 5. Design decisions (approved by the user, 2026-11-27)

**5.1 The pause is a nested command loop.** As in Emacs. On an error or a breakpoint the interpreter calls a function that opens the stack buffer and starts a second command loop. The paused program waits on the call stack. Continue ends the second loop and the interpreter goes on. No special evaluator and no second interpreter.

**5.2 A variable switches tracing off inside the debugger.** The debugger's own commands are T-Lisp and run inside the nested loop. A variable turns tracing and breakpoints off while the debugger's own code runs, as Emacs binds `inhibit-trace`. The debugger can never stop inside its own breakpoint.

The two decisions above are not changed by review. Sections 5.3 to 5.7 say what they mean in this codebase. Two readings of 5.1 are put to the user in section 8, question 7. One decision that 5.1 needs is put to the user in question 6.

### 5.3 How 5.1 works in tmax

**One evaluator on the key path.** Phase 2 begins with one change: the async evaluator runs every form of a program on the key path (section 7.5, step 1). After that change a stop can be taken anywhere in a program.

**The pause is a wait inside the async evaluator.** The stop points are in the async evaluator: the list-form evaluator (`evalListAsync`, `evaluator.ts:733`) and the entry of a function (section 7.6). When a form must stop (an error, a breakpoint, a step), the evaluator does not return from that form. It waits for a promise. On this path the evaluator already waits for promises (`evaluator.ts:1877-1878`). The program stays alive: its frames and their environments exist as long as the wait lasts. The event loop of the daemon stays free, so keys keep being served. This is "the paused program waits on the call stack" of 5.1.

**The interpreter calls a function, and that function starts the second loop.** At the stop point the evaluator calls the pause function. The pause function gets the facts: the form, the environment of the form, the stack and the error. It runs the T-Lisp function `debugger-enter`, with the variable of 5.2 set. That T-Lisp opens the stack buffer, sets the debugger mode and binds the debugger keys. Then the pause function waits until a debugger command ends the pause.

**The second command loop.** tmax has no T-Lisp loop that reads keys. Its command loop is the key loop of the client plus the key handler of the daemon: the client sends a key, the daemon runs `handleKey`, the client shows the state. The second loop is this loop, run again, for the debugger mode:

1. A key press stops a command. The request of that key press gets one answer: the debugger state. The daemon copies the state to the frame, and the client shows the stack buffer. The program stays paused.
2. Each next key from that client is a normal `keypress` request. The daemon handles it while the paused evaluation waits (section 2.4: there is no single request loop). The handler loads the state of the frame into the editor (`editing.ts:240`). The mode is now the debugger mode, so `handleKey` sends the key to the debugger's bindings. Those bindings are T-Lisp. After the key, the daemon copies the state back to the frame (`editing.ts:252`), and the client shows it.
3. `Continue` is a T-Lisp command. It calls the resume primitive. That ends the wait and gives the stopped form its result. The program goes on inside the key request that pressed `Continue`, under the frame of that key. The resume primitive returns when the program has ended, or has stopped again, or waits for a file, a process or a timer. The end of that key request (`editing.ts:242-253`) copies the final state to the frame.

**The request that paused is finished at the pause.** The request of item 1 waits for the first of two things: the end of `handleKey`, or a pause in that frame. At a pause it copies the editor state to the frame, answers once, and ends. It has no later part: no second answer, no later copy to the frame, no later restore of the active frame. Today all of that runs after `await handleKey` (`editing.ts:241-255`). A late copy would overwrite the state that `Continue` publishes. From the pause on, the suspended evaluation belongs to the daemon and to no request.

**Publish at the pause.** Today nothing leaves the editor while `handleKey` waits. The daemon copies the state to the frame only when `handleKey` ends (`editing.ts:241-253`), and the single-process frontend draws only then (`assam.ts:122-126`). Without a change, a pause would be invisible: the TUI client would not show the stack buffer, and after 30 s it would drop the key and show an error line (`remote-editor.ts:7`, `tui-client.ts:314-315`). So the pause function announces the new state once, with the call that `handleKey` makes at its end (`notifyStateChange`, `editor.ts:2702`). Then:
- In the daemon, the `keypress` handler answers at that moment (item 1).
- In the single-process editor, the frontend listens for the announcement (`src/main.ts:240`) and draws. Keys keep arriving (`assam.ts:122`). There is no request and no timeout here.

**No key behind a paused request.** Two requests that arrive in one piece of data are handled one after the other (the loop at `server.ts:1161-1281`). A paused request ends when it is answered. So a later request never waits for a paused one.

**No frame, no stop.** A stop needs a frame that can send keys. An evaluation that has no frame does not stop. This is `tmax -e`, a tool that sends `eval`, and a callback that T-Lisp runs later (a timer, a process filter; these are started by `evalTlispAsync`, `editor.ts:3409-3411`). An error there makes a report (section 5.5). A breakpoint there is not taken, and the status line says so when the program ends.

**The pause record.** The debugger never reads the live stack or the last-error slot while it is open. The pause function makes one record when the program stops. It has an ID. It holds the frames (name, kind, position of the call, arguments, and the environment while the frame is alive), the error with its line and its phase, the form that stopped, and the frame that owns the pause. The reason: other tabs can run code between two debugger keys, and the stack and the last-error slot are shared (section 2.4).

**The variable of 5.2.** TypeScript sets the variable and clears it. The debugger's own T-Lisp does not have to remember it, so a mistake in that T-Lisp cannot let the debugger stop inside itself. The variable is set while: (a) a command of the debugger mode runs during a pause; (b) the interpreter evaluates a typed expression, a breakpoint condition or a log mark. The stop point looks at the variable first.

| What fails while the variable is set | What happens |
|---|---|
| A command of the debugger | The error is shown in the stack buffer and in `*Messages*`. The pause stays. Two in a row end the pause. |
| A typed expression | The error is shown under the eval line. The pause stays. |
| A breakpoint condition | The program stops at that breakpoint. The buffer shows the error of the condition. |
| A log mark | One line in `*Messages*` says that the mark failed and why. The program goes on. |

**How a pause ends.**

| The pause ends when | The program | The user sees |
|---|---|---|
| The user chooses 1 (continue) | The stopped form gets the value and the program goes on | The buffer and the mode of before the pause |
| The user chooses 2 (return a value from the frame) | The frame under the cursor returns the value to its caller. The forms left in that frame and in the frames inside it do not run | The same |
| The user chooses 3 or presses `q` (top level) | The program is left with its error | The error on the status line, as without a debugger |
| The debugger gives up (two failed commands in a row) | The program is left with its error | The editor as it was before the pause. The error and the two failures in `*Messages*` |
| The debugger cannot run | The program gets its error back | The error on the status line |
| The client disconnects | The program is left with the error "left: the client disconnected". The pause record is dropped | Nothing. The frame is gone (`server.ts:1285-1293`) |

**The three guards of R8.**
1. The variable (5.2) keeps the debugger from stopping inside its own code.
2. The rule for a failed command is T-Lisp. When a command of the debugger mode fails, TypeScript calls `debugger-command-failed`. That T-Lisp shows the error in the stack buffer and counts the failures in a row. After two it calls the emergency-abort primitive. A command that succeeds starts the count again. A typed expression that fails is not counted, because a typing mistake must not end the program.
3. The emergency-abort primitive is TypeScript. It ends the pause, drops the pause record, puts the owner frame back to the mode and the buffer it had before the pause, and gives the program its error back. A second call does nothing. TypeScript also calls it itself when the T-Lisp of the debugger cannot run: when `debugger-enter` fails, or when `debugger-command-failed` fails. Then it writes the failure to `*Messages*`.

R8 covers these failures and no others: the entry of the debugger, a command of the debugger, a typed expression, a breakpoint condition, a log mark, and the failure handler itself. It does not promise a recovery from a damaged interpreter or a damaged editor.

In every case the work that the program has done stays done. T-Lisp has no cleanup form: the special-form table has no `unwind-protect`, and `return-from` is the only early exit (`src/tlisp/evaluator/special-form-dispatch.ts:64-104`, `:92`).

### 5.4 Execution and pause lifecycle

This section follows one command from the key press to the end of the pause. Each step says who owns the state at that moment.

1. **The key press arrives.** The daemon takes the frame of the request as the owner. It activates that frame and its workspace, and loads the state of the frame into the editor (`editing.ts:238-240`). This is one *execution slice*: the owner is active, and one slice runs at a time.
2. **The command runs.** `handleKey` calls the T-Lisp command on the async evaluator. Each call makes a frame on the stack of this evaluation. The frame keeps its arguments and its environment. Every form runs on the async evaluator (section 7.5, step 1).
3. **An error is made.** The first call boundary that the error passes saves the stack into the error (section 7.4). The evaluation context counts the `condition-case` bodies that are open around the form.
4. **The stop point decides.** A `condition-case` body is open: the error goes to its handler, and nothing stops. None is open: the evaluator calls the pause function at the form that failed. The frames and their environments are alive.
5. **The pause is published.** The pause function makes the pause record, runs `debugger-enter`, and announces the state. The key request of step 1 answers once with the debugger state and ends. The slice is over, and the editor is released.
6. **Another tab runs.** Its requests are slices of their own. Each one activates its own frame, runs, publishes and releases. The pause holds nothing: not the active frame and not the editor.
7. **A debugger key arrives.** The request of that key is a slice with the owner frame. The handler loads the frame, which is in the debugger mode. `handleKey` runs the T-Lisp command of the debugger. The handler publishes and ends.
8. **Resume.** The user chooses 1. The key request of `1` is a slice with the owner frame. Its T-Lisp command calls the resume primitive. The primitive gives the stopped form its value, and the program goes on in this slice. When the program waits for a file, a process or a timer, the evaluator passes one gate (`awaitIfPromise`, `src/tlisp/async.ts:38-43`): the slice publishes the state of the owner and releases the editor. When the wait ends, a new slice of the same evaluation takes the editor, loads the current state of the owner, and goes on. When the program has ended or has stopped again, the request of `1` publishes once and ends.
9. **Return from a frame (choice 2).** The debugger evaluates the value in the frame under the cursor. Then it raises a return signal that names that frame: `DebuggerReturn`. It is made like `return-from`. That one throws `FunctionReturn`, the function that is left catches it (`evaluator.ts:1097`, `:1157`), and every boundary passes it on (`:1780`, `:1884`). `DebuggerReturn` is passed on in the same way. Each frame that the signal passes is removed from the stack before the signal goes on. The frame that the signal names catches it and returns the value to its caller. A frame that is no longer alive is refused, and the pause stays.
10. **Leave, give up, or disconnect.** The pause record is dropped and its environments are released. The owner frame gets back the mode and the buffer it had before the pause. The program is left with its error.

| Thing | Owner | Life |
|---|---|---|
| Evaluation context: the stack, the variable of 5.2, the count of open `condition-case` bodies, the origin, the owner frame | one evaluation | made by each `executeAsync` call (`src/tlisp/interpreter.ts:248`; the type is `src/tlisp/types.ts:86-89`); dropped when the evaluation ends |
| Pause record: the frames, the environments, the error, the form, the owner frame | one pause, with an ID | made at the pause; dropped when the pause ends |
| The active frame and its workspace | the slice that runs | taken when a slice starts; released when the slice ends or waits. Never held across a wait |
| The state of a frame: mode, current buffer, cursor | the frame | each slice loads it at its start and publishes it at its end |
| The stack buffer | the pause. `*Backtrace*`, with a suffix when two pauses are open in one workspace | closed when its pause ends |
| The suspended evaluation | the daemon | from the pause to the end of the pause. It belongs to no request |

Shared by all tabs: global T-Lisp variables and the special buffers such as `*Messages*`. A change that one tab makes is seen by the other tabs, in the order of the slices. Nothing is rolled back.

**The scheduler.** Today requests overlap. A request changes the active frame, waits, and restores it (`editing.ts:238-255`), and two requests can interleave at their waits. That is not enough for a pause, because a resumed program must run under its own frame at every moment. Phase 2 adds a queue of slices in the daemon. One slice runs at a time. A slice that begins an external wait publishes, releases the editor, and goes to the back of the queue. When it runs again, it loads the current state of its owner: the state that another tab has published in the meantime, and never an older copy that the first request saved.

**Two tabs (R9).** A pause is a waiting promise, not a blocked thread. Another tab has its own connection, so its keys are handled. The table above gives the rule for each shared thing. Two tabs can be paused at the same time, each with its own stack buffer. Closing one debugger puts back the layout of its owner frame only.

### 5.5 Which errors open the debugger

**An error that T-Lisp handles never opens it.** T-Lisp handles an error when a `condition-case` catches it. Today `error` and `t` catch everything (`evaluator.ts:2361`).

**Phase 1: after the error.** `condition-case` runs on the sync evaluator today (section 2.2). It tries its handler after the body has returned an error (`evaluator.ts:2311`, `:2317`). A caught error does not arrive at a boundary as an error, so it makes no report.

**Phase 2: at the error.** The debugger stops before any frame is gone. It cannot wait for `condition-case`, because by then the frames are gone. So from Phase 2 on, the body of a `condition-case` runs on the async evaluator, and the evaluation context counts the bodies that are open. The stop point does not stop while the count is above zero. An error that no clause catches stops at the `condition-case` form.

**One reporting function.** Three places in TypeScript receive an uncaught error today, and each one handles it in its own way:
- the command boundary, `reportCommandError` (`editor.ts:2554-2562`): the status line and `*Messages*`;
- the `eval` request of the daemon (`editing.ts:157-169`): the diagnostic goes back to the caller;
- a callback, which goes through `executeCommandAsync` (`editor.ts:3409-3411`).

Phase 1 gives the three places one function. It receives the error, the saved stack, the origin (`command`, `eval` or `callback`) and the owner frame when there is one. The evaluation context carries the origin and the owner frame from the start of the evaluation, so a callback is not taken for a command. Each place calls the function once, after its own handling.

| Origin | The latest diagnostic, for `--backtrace` | The latest command report | `debugger-on-error` |
|---|---|---|---|
| A command, with a frame | updated | updated | called. It opens the buffer |
| A command, with no frame (a callback) | updated | not replaced | not called. The error goes to `*Messages*` |
| An `eval` request | updated | not replaced | not called. The diagnostic goes back to the caller |

`debugger-on-error` is a T-Lisp hook. It decides whether to open the buffer and does it. The hook is not run as a command. An error in the hook is caught where the hook is called. It is written to `*Messages*`, and the hook is not called again for that error.

**One report for one error.** A report has an identity: the error code, the message and the failing position. The rule for a key that fails on every press:
- The first time, the buffer opens in the frame that ran the command.
- The same error again, while that buffer is open in the frame: the buffer stays as it is and the cursor does not move. The first line counts: "seen 12 times".
- After the user closes the buffer with `q`, the same error shows the status line only, with the count. A different error opens the buffer again.
- `M-x debugger-last-error` opens the latest command report in any frame.

### 5.6 TypeScript and T-Lisp: who does what

The rule of the project: TypeScript provides facts and primitives, and T-Lisp owns the editor logic (`src/editor/CLAUDE.md:7`, `src/tlisp/CLAUDE.md:5`).

| TypeScript provides: facts and primitives | T-Lisp owns: decisions |
|---|---|
| The saved stack for every error, with arguments and positions (Phase 1) | The stack buffer: its name, its mode, its rows, their order, what is folded |
| The reporting function and the call of the hook | When the buffer opens. The rule for a repeated error. `q`. The text of the status line |
| The async handlers of the forms and of the higher-order builtins (Phase 2, step 1) | |
| The stop points, the pause function, the pause record and the resume primitives (Phase 2) | The debugger mode and its keys. The numbered choices and what each one does. The eval line |
| The variable of 5.2. The emergency-abort primitive | The rule for a failed command: the count of two |
| The scheduler, the slices, the one answer of a request | |
| The position of a form, with its file. The kind of a frame (Phase 1) | Which frames are open and which are folded |
| The stop mark and the list of armed stops (Phase 3) | Breakpoints, conditions and log marks: the table and the commands. The step policy |
| The lines that carry a mark in the gutter (a display fact) | Which lines carry a mark |

Nothing in the TypeScript column decides what the user sees. Nothing in the T-Lisp column touches the socket or the control flow of the evaluator.

### 5.7 The lessons of section 4 in this design

| Section 4 says | The design |
|---|---|
| Values are hard to read (Rust, OCaml, Emacs) | R1: a short form for every value, one key for one more level |
| The stack is hard to read (Emacs: one long line per frame) | One row for each frame, with a fixed number of short columns |
| It does not stop when a crash happens (Clojure) | Phase 2 opens on the error, and the program is alive |
| Typing code at the pause is hard to find (SLIME) | R2: a visible eval line in the stack buffer |
| Breakpoints are weak or absent (Common Lisp, OCaml) | Phase 3: breakpoints on a name and on a line, with a condition |
| Stepping is awkward, or shows expanded code. Code stays instrumented (Emacs) | R7: the stop mark is in the interpreter. No function is rewritten. A macro can be stopped in at its own line |
| Fix the code and go on is limited (IntelliJ, Delve) | A new `(defun …)` typed on the eval line takes effect for the calls that come after it. A frame that is already open keeps its old code |
| Going back does not undo side effects | Phase 4 keeps the warning of section 6: no tool undoes side effects |
| It is hard to set up (JavaScript, OCaml) | Nothing to set up. The buffer opens on an error |
| It slows the program | With no stop armed, the stop mark is one test per form. Phase 3 has a test for the time of one key press |
| The debugger breaks itself (Smalltalk) | R8: the variable, the T-Lisp rule for a failed command, the emergency abort |

## 6. Requirements (approved by the user, 2026-11-27)

Ordered by how often users name them.

| # | Requirement | Source of the requirement |
|---|---|---|
| R1 | Show values well: a short form for long lists and large structures, with a key to unfold one level | Rust survey: values hard to read is the top complaint. Emacs: one long line. OCaml: lists unfold one element at a time |
| R2 | Let the user type code at the pause, in the frame under the cursor. Show this as a visible line in the stack buffer, not as a hidden key | Common Lisp: the feature exists and users cannot find it. Loved in IntelliJ, Smalltalk, Common Lisp |
| R3 | Open on an error with the program alive, and offer numbered choices: continue, return a value from the frame, go back to the top level | Smalltalk, Common Lisp restarts. Clojure users miss it most |
| R4 | Name every frame with file and line. Put the user's own functions first. Fold the editor's internal frames. Show no frame for a tail call that replaced its caller | Emacs backtrace, Common Lisp, SBCL manual on tail calls |
| R5 | Breakpoints on a function name, and later on a line, with a condition | Common Lisp: never had real breakpoints. Loved in IntelliJ, Visual Studio, Chrome |
| R6 | A mark that prints a value and goes on, without editing the code | Logpoints and tracepoints in IntelliJ, Visual Studio, Chrome DevTools |
| R7 | Stepping runs the real interpreter with a stop mark. It does not rebuild the stack | Smalltalk issue 20173: stepping that rebuilds the stack changes what the program does |
| R8 | The debugger must not break itself. The variable in 5.2 is the first guard. A fallback for when the debugger itself fails is the second | Smalltalk: an error in the debugger crashes the system |
| R9 | A pause in one tab does not stop the other tabs | Clojure: pausing one thread makes others time out. Needed for RFC-042 |
| R10 | Say which phase failed: reading, expanding a macro, or running, with file and line | Clojure `ex-triage` |

**Later, as a fourth phase:** go back to an earlier frame and run it again (Smalltalk, IntelliJ "drop frame"). It is loved, it is the hardest to do correctly, and no tool undoes side effects.

## 7. Phases (each one usable on its own)

### 7.1 Each requirement has a phase and a check

| Requirement | Phase | How it is checked |
|---|---|---|
| R1 Show values well | 1 | A list of 50 numbers and a hashmap three levels deep each show one short line. One key shows one more level. |
| R2 Type code at the pause | 2 | Type `(+ n 1)` on the eval line with the cursor on the frame that has `n`. The result shows under the line. |
| R3 Open on an error, numbered choices | 2 | Choices 1, 2 and 3 each do what section 7.5 says. |
| R4 Name every frame | 1 | A row has a function, and a position when the source has one. Checked with a module function, a builtin and a function defined in a string. User frames are open, editor frames are folded. A tail call is shown as section 8, question 3 says. |
| R5 Breakpoints with a condition | 3 | A breakpoint on a function name and one on a line, each with and without a condition. Also inside `when`, inside `condition-case` and inside `mapcar`. |
| R6 A mark that prints and goes on | 3 | A log mark on a line that runs three times prints three lines and does not stop. |
| R7 Stepping in the real interpreter | 3 | Step into, over and out stop on the listed lines, also through `when`, `and`, `dolist` and `mapcar`. The result and the side effects of the program do not change. |
| R8 The debugger must not break itself | 2 | Each covered failure has one test (section 7.5). A failed command leaves the pause. Two in a row end it, and the editor is as before. |
| R9 A pause does not stop the other tabs | 2, and again in 3 | Two clients: two pauses at the same time, a change of a shared variable, an independent continue in each, and a disconnect. |
| R10 Say which phase failed | 1 | A read error, a macro error and a run error each show their phase and their position. |

**Clarifications of the requirements.** The text of section 6 is the text the user approved, and it is not changed. Review showed four places where it needs one more sentence:
- R4 and R10: a frame shows file and line when the source has them. Otherwise it shows "no source", and `Enter` on it reports "No source for this frame". This is the case for a builtin, for a function defined in a string, and for an error without a position.
- R3: "continue" at an error gives the form that failed a value, because an error in T-Lisp is a returned value and not a signal (section 7.5).
- R8 covers the failures of section 5.3 and no others. It does not promise a recovery from a damaged interpreter.
- R9: the contract of section 5.4 says what a tab may hold while another tab is paused.

### 7.2 How this maps to the tracker (#367)

The tracker has three phases.
- Tracker Phase 1 (see the stack) is RFC Phase 1.
- Tracker Phase 2 (stop and step) is RFC Phase 2 (stop, look, local variables) and the first part of RFC Phase 3 (a breakpoint on a function name, stepping).
- Tracker Phase 3 (a breakpoint from a source line with a marker; continue and stop from the TUI client) is the rest of RFC Phase 3.

The tracker names four design points to settle first. They are settled here: the pause in section 5.3, tail calls in section 8 question 3, keys during a pause in section 5.3, and the line between TypeScript and T-Lisp in section 5.6. The tracker asks for arguments of each frame (Phase 1) and local variables (Phase 2). Both are in the phases below. Its test rule is kept.

**The tracker text needs five corrections.** It was not changed in this review. This list is for the update before implementation starts.
1. "A hook at every function call." A function that the higher-order helper calls has no frame today (`src/tlisp/stdlib.ts:322-336`, section 2.2). The sentence must name that exception, or wait for Phase 1.
2. "`Enter` on a frame jumps to its source line, the way `describe-function` does." `describe-function` shows a file and a line (`src/tlisp/core/commands/describe.tlisp:50-57`). `help-follow` describes the word at point (`describe.tlisp:349-356`). No command opens a file at a line today. The debugger adds it.
3. "A tail call shows no frame for the function that made the call." That is true on the sync path only. On the key path the caller has a frame (section 8, question 3). The test must name the path.
4. "The interpreter is synchronous." The key path is async. Some forms ran on the sync evaluator until Phase 2, step 1.
5. The two other ways to pause (return a special value and continue later; a second interpreter). Section 5.1 replaces them.

### 7.3 Test method for every phase

- Unit tests go through the editor fixture (`createStartedEditor`, `test/helpers/editor-fixture.ts:292`).
- The client path is tested with an in-process daemon on a private socket and with real TUI clients on pseudo-terminals (`src/core/pty.ts`).
- Every new test runs first against the previous commit and must fail there (`docs/learnings.md`).
- Every phase ends with the type checks and the full test suite. Phase 2, step 1 changes how a large part of the editor's code runs, so that step ends with the full test suite on its own.

### 7.4 Phase 1: see the stack

No pause. The control flow of the evaluator does not change.

Built, in TypeScript:
1. **Every error gets a stack.** Two mechanisms, one rule.
   - An error that has no stack receives one when it passes a call. The three places that end a call (`evaluator.ts:336`, `:1741`, `:1857`) save the stack into the error before they pop the frame. They also write the error to the latest diagnostic.
   - A function called by a higher-order builtin goes through one traced invocation boundary, on both paths. Today the helper `call` calls the function without a frame, and replaces its error by a new `Error` that has only the message (`stdlib.ts:322-336`). The boundary pushes the frame of the called function, saves the innermost stack into the error before it pops, and passes the original error and its diagnostic on unchanged.
   - The rule for both: an error that already has a stack is left alone. So the frames nearest the error are saved first.
2. **Each frame keeps its arguments and its environment.** `traceEnter` has the arguments (`function-calls.ts:110-114`). The environment is made when a function is called (`evaluator.ts:1120`, `:1062`). It is attached to the frame that was just pushed. Nothing can run between the push (`evaluator.ts:1855`) and the creation (`:1120`).
3. **The frames nearest the error are kept.** The limit stays 256. The stack keeps the newest frames and counts the others. A push and its pop stay in step.
4. **The line of the error.** When a list form returns an error that has no position, the evaluator of that form adds the position of the form: the async one (`evaluator.ts:733`) and the sync one (`:622`). So an error from the sync part has the line of the form that failed.
5. **A file for each position.** A module is parsed with its path as its source name. The parser takes one (`src/tlisp/parser.ts:84-86`); today none is passed (`src/tlisp/module-loader.ts:108`). A source position gets its file name (`setSourceSpan`, `src/tlisp/source-metadata.ts:11`).
6. **The kind of a frame.** A new fact for T-Lisp: `user`, `editor`, `builtin` or `unknown`. A function from a module with the path `<embedded:…>` is an editor function (`module-loader.ts:126`). A function from any other module is a user function. A TypeScript function is a builtin. A function that is not found is unknown: an anonymous function, or a function defined in a string.
7. **The phase of an error (R10).** Each error gets one of three values where it is made or where it is first classified. `read`: the parser failed (`interpreter.ts:239-241`). `macro`: the error came out of a macro expansion (`src/tlisp/evaluator/function-calls.ts:54-80`). `run`: everything else. A value that is set is not replaced. A read error keeps the position of the parser. Today only the message is kept (`interpreter.ts:240`).
8. **The reporting function** of section 5.5, with the origin and the owner frame. It stores the report: the error, its phase, the saved stack with arguments, the owner frame, and the count. It calls `debugger-on-error` for a command with a frame. T-Lisp reads the report through one fact: the latest command report.
9. **`--backtrace`** shows the stack of the latest diagnostic, whatever its origin.

Built, in T-Lisp:
10. **The stack buffer.** Name `*Backtrace*`. Read-only. Its own major mode, `backtrace-mode`, made the way `*Help*` is (`describe-to-help`, `src/tlisp/core/commands/describe.tlisp:24`). It opens in a window of the tab that ran the command.
    - First line: the error, its phase, the position (`file:line`) or "no source", and the count.
    - Then one row for each frame, the frame nearest the error first. A row has a number, the function, the position of the call that entered the frame, and the arguments in the short form. The first row also has the line that failed, when the error has one. A frame without a position shows "no source".
    - User frames are open. Editor frames and builtin frames are folded into one row, "… K editor frames …".
    - Keys: `j` and `k` move. `Enter` on a row with a position opens the file at the line, in a second window, and leaves the stack buffer open. On a row without a position, the status line says "No source for this frame". `Tab` on a row shows its arguments one per line, and shows one more level of a short value. `Tab` on the folded row shows the editor frames. `q` closes the buffer, and the tab has the layout it had before.
    - The short form (R1, section 8 question 4): one line of at most 80 characters. Two levels deep. At most 10 elements of a list, then "…". A value that contains itself shows `<cycle>`.
11. **When the buffer opens.** The rule is in section 5.5. `debugger-on-error` applies it. `debugger-last-error` is the `M-x` command that opens the latest command report.

Checks for Phase 1. Each one is a test.
1. An error three calls deep, in functions of a module file: the buffer lists three rows, the nearest first. Each row has a file and a line, and the arguments.
2. `(+ 1 "x")` inside a function: the buffer opens, and the latest diagnostic is set.
3. An error in a function that `mapcar` calls: the row of that function is there, and the error in the buffer is the original one, with its code and its message.
4. An error inside a `when` form: the row of the function that failed is there, with its line.
5. A recursion of 400 calls: the report has the newest 256 frames and the number of the others.
6. A tail call, on both paths (section 8, question 3).
7. The same error inside `condition-case`: no buffer.
8. A key that fails, pressed ten times: the buffer opens once and says "seen 10 times". The cursor stays where it is. After `q`, the status line shows the error with the count. A different error opens the buffer again.
9. `Enter` on a row of a module function: the file opens at the line. `Enter` on a builtin row, on a function defined in a string, and on a row of an error without a position: the status line says that there is no source.
10. An error in a function that the editor calls (a hook): the editor frames are folded, and `Tab` shows them.
11. A read error, a macro error and a run error: the first line says read, macro or run, with a position.
12. Two frames on one daemon: the error in the first opens the buffer there. The current buffer of the second frame does not change.
13. `tmax -e '(undefined-fn)'` returns the error with the stack. `tmax --backtrace` prints that stack.
14. An error in `tmax -e` after an error in a key command: `--backtrace` shows the error of `tmax -e`, and `debugger-last-error` still shows the error of the key command.
15. An error in a callback: no buffer opens, and `*Messages*` has the error.
16. An error in a hook function: it makes a report. Today it is written with `console.error` only (`src/editor/api/hook-ops.ts:50-58`).

### 7.5 Phase 2: stop and look

Built, in TypeScript:
1. **One evaluator on the key path.** This comes first, and it ends with the full test suite on its own.
   - The forms that evaluate a form of the program and fall to the sync evaluator today get handlers on the async path, as `if`, `let`, `cond`, `progn` and `while` have them (`evaluator.ts:768-780`). They are `when`, `unless`, `and`, `or`, `condition-case`, `dolist`, `setq` and `set!`, `defvar`, `return-from`, `assert-type` and `assert-error`. The handlers evaluate their sub-forms with the async evaluator, in the same evaluation context.
   - `funcall`, `apply`, `mapcar`, `filter`, `sort` and `stable-sort` call the function through the traced async call boundary (`stdlib.ts:479-524`).
   - `run-hooks` runs each hook function through the same boundary (`src/editor/api/hook-ops.ts:157`).
   - A macro call is expanded on the async path. The macro function gets an async form, as a lambda has one (`createMacro`, `evaluator.ts:1677`). Today the expansion is a sync call on both paths (`src/tlisp/evaluator/function-calls.ts:76`).
   - What stays sync, on purpose: the entry point `execute`, and the loading of a module, which uses it (`src/tlisp/module-loader.ts:108`). A module's top-level forms are definitions. An error there makes a report of Phase 1. No stop is taken while a module loads.
   - The entry point `execute` does not change. It never pauses.
2. **The stop points, the pause function and the pause record** (section 5.3).
3. **The evaluation context** holds the stack, the variable of 5.2, the count of open `condition-case` bodies, the origin and the owner frame (sections 5.4 and 5.5).
4. **The scheduler, the slices, and the one answer of a request** (section 5.4). Publish at the pause, for the daemon and for the single-process editor.
5. **The return signal** `DebuggerReturn` (section 5.4, step 9).
6. **Primitives for the debugger commands:** read the pause record (frames, arguments, local variables, the error); evaluate an expression in a frame; continue with a value; return a value from a frame; leave to the top level.
7. **The emergency-abort primitive** (section 5.3).

Built, in T-Lisp:
8. **The debugger mode.** The stack buffer gets two more lines. The keys are `1`, `2`, `3`, `q`, `Enter`, `Tab`, `j` and `k`.
9. **Numbered choices (R3).** The last line of the buffer:

   `1 continue   2 return a value from frame N   3 go back to the top level`

   | Choice | At an error | At a breakpoint |
   |---|---|---|
   | 1 continue | The stopped form returns the last value shown under the eval line, and the program goes on. With no value there, the line first evaluates what is typed on it. With an empty line nothing happens, and the line says "Type an expression first". | The program goes on. |
   | 2 return a value from frame N | The frame under the cursor returns that value to its caller now. The forms left in that frame and in the frames inside it do not run. The value is the last one under the eval line, or the line is evaluated first. | The same. |
   | 3 go back to the top level | The program is left with its error. The buffer closes. | The program is left. The buffer closes. |

   `q` does what 3 does.
10. **The eval line (R2).** The line above the choices: `Eval in frame N (function): _`. `Enter` on the line evaluates the expression in the environment of frame N and shows the result under the line. The user can read and change any variable of the frame, and can call functions. Changes stay. A new `(defun …)` on the line takes effect for the calls that come after it.
11. **Local variables.** Under the row of the selected frame: its parameters and its local variables, with their values, in the short form.
12. **`debugger-command-failed`.** The rule for a failed command: the count of two, then the emergency abort (section 5.3).

Checks for Phase 2, step 1 (one evaluator on the key path). Each one is a test.
1. For each of `when`, `unless`, `and`, `or`, `condition-case` and `dolist`: a function called inside the form, and every form of the function, passes the async evaluator. This is the measurement of section 2.2 with the opposite result.
2. The same through `funcall`, `apply`, `mapcar`, `filter`, `sort`, `run-hooks` and a macro body.
3. `(make-promise (lambda () 7))` inside `when` and inside a function that `mapcar` calls returns 7 (section 2.2).
4. `return-from` inside `when` leaves the function with its value.
5. The full test suite passes.

Checks for Phase 2, the pause. Each one is a test.
6. A key command fails on line L: the client shows the stack buffer within one second. The program is paused: a variable that is set after line L is not set yet.
7. The rows show the frames with their arguments. The selected frame shows its local variables.
8. Type `(+ n 1)` on the line: the result shows, and the program is still paused.
9. Choice 1 with an empty line: the pause stays, and the line says why.
10. Choice 1 with a value: the stopped form returns it, and the program ends with that value.
11. Choice 2 on the second frame: the caller of that frame receives the value. The forms left in that frame are not done, and the frames that the signal passed are off the stack.
12. Choice 2 on a frame above a `mapcar` call: `mapcar` returns the value, and it has no frame left on the stack.
13. Choice 2 on a frame that is not alive: refused, and the pause stays.
14. Choice 3, and `q`: the program is left. The status line shows the error. The mode and the buffer are as before the pause.
15. Stay paused for 40 seconds: the client shows no error line, and `Continue` works.
16. Each request has exactly one answer. After `Continue`, no late copy of a state overwrites the published state.
17. Two keys sent in one piece of data during a pause: both are handled, in order.
18. The key of the paused command, pressed again during the pause: the command does not run again. The key is a key of the debugger.
19. Two clients (R9). Pause in A. In B: type text, switch buffer, and run a command that fails. The buffer of B shows the frames of B only. The buffer of A does not change. In B, set a global variable. In A: type an expression and choose 1. The program of A ends with the expected result, and it sees the new value of the variable. The buffer of B is as B left it.
20. Two clients, both paused. Each buffer shows its own frames. Continue in A: B is still paused. Disconnect B: the buffer and the record of B are gone, and the layout of A is as it was. Continue in A: it works.
21. After `Continue`, the program waits for a process. While it waits, another tab edits a buffer. When the wait ends, the program runs under its own frame, with the state that the other tab published. The frame of the other tab is not changed by it.
22. `tmax -e` with an error, with no frame: the error returns to the caller. No pause. The daemon answers the next request.
23. The client disconnects during a pause: another client keeps working, and the pause record is gone.
24. Failures, one test for each:
   - One debugger command fails: the error shows, and the pause stays.
   - Two commands fail in a row: the pause ends, the frame is as before, and `*Messages*` has the error and the two failures.
   - A command fails, then a command succeeds, then a command fails: the pause stays.
   - A typed expression fails: the error shows under the line, and the pause stays.
   - A breakpoint condition fails: the program stops, and the buffer shows the error.
   - A log mark fails: one line in `*Messages*`, and the program goes on.
   - `debugger-enter` fails: the pause ends at once, and the status line shows the original error.
   - `debugger-command-failed` fails: TypeScript ends the pause once, and `*Messages*` has the failure.
25. An error inside `condition-case`, caught: no pause. Not caught by any clause: the program stops at the `condition-case` form.
26. An error inside a `when` form, and an error inside a function that `mapcar` calls: the program stops at the form that failed. That frame is alive and accepts typed code.
27. An error in a macro body: the program stops inside the macro, the phase is macro, and the arguments of the macro call are in the buffer.
28. An error in a callback: no pause. It makes a report.
29. The single-process editor: the buffer is drawn at the pause, and each debugger key is drawn.
30. `execute` never pauses.

### 7.6 Phase 3: stop where you choose

Built, in TypeScript:
1. **The stop mark (R7).** One check at the entry of the async list-form evaluator (`evaluator.ts:733`). With no stop armed, the check is one test of a flag. With a stop armed, the check compares the file and the line of the form, and the name of the function, with the armed stops. Nothing is written into a function, and no definition changes. So the program runs as it is, and nothing stays instrumented after debugging. Here the design does not follow edebug (section 3.2), which reads the function again and changes it.
2. **The function-entry stop.** A breakpoint on a function name stops after the arguments are bound and before the first form of the body runs (`evaluator.ts:1120`, `:1155`).
3. **Armed stops as a fact.** T-Lisp keeps the breakpoints. It gives the armed stops to TypeScript with one primitive: a function name, or a file and a line, with a condition or a log expression.
4. **Step marks.** Three kinds, each armed for one step: into, over and out.
5. **The gutter.** The gutter that shows line numbers today (`renderGutterLine`, `src/frontend/render/gutter.ts:21`) takes one more fact from the editor state: the lines that carry a mark.

Built, in T-Lisp:
6. **Breakpoints (R5).** Commands to set and to clear a breakpoint on a function name, and on the line under the cursor. A marker in the gutter. An optional condition. Breakpoints last as long as the daemon. They are not saved to a file.
7. **A condition.** A T-Lisp expression, evaluated in the environment of the stopped frame with the variable of 5.2 set. Nil: the program goes on, and nothing shows. True: the program stops. An error: the program stops at that breakpoint, and the buffer shows the error (section 5.3).
8. **A log mark (R6).** Set on the line under the cursor, with an expression. The file is not changed. When the interpreter reaches the line, it evaluates the expression in the frame and writes `file:line: value` to `*Messages*`. Then the program goes on. A log mark lasts as long as the daemon.
9. **Stepping (R7).** The step commands run only while the program is stopped.

   | Step | Stops at the next form |
   |---|---|
   | into | anywhere, also inside a called function, a special form, a higher-order builtin or a macro |
   | over | in the same frame, or in a frame above it |
   | out | in a frame above the selected frame |

   Forms on the line of the last stop are passed, so one line is one stop. After a tail call the caller is still a frame on the key path (section 8, question 3). So "above" is the caller there too.
10. **Forms made by a macro.** Such a form has no line of its own. A step stops at the macro call, on its line in the source, and does not stop inside the expansion. The buffer does not show expanded code.

No stop is taken while a module loads (section 7.5, step 1). A breakpoint in the top-level forms of a module is not taken, and the status line says so when the program ends.

Checks for Phase 3. Each one is a test.
1. A breakpoint on a function name: the program stops before the first form of the body. The row shows the arguments. Choice 1 goes on. The result of the program is the same as without the breakpoint.
2. A breakpoint on a line: the program stops there. After it is cleared, it does not stop. The marker shows in the gutter, and it goes when the breakpoint is cleared.
3. A condition that is nil three times and true the fourth time: the program stops at the fourth call. A condition that fails: the program stops, and the buffer shows the error of the condition.
4. A condition that calls a function with a breakpoint: the program does not stop in that function (5.2).
5. Step into, over and out, on a program with two levels of calls: each stops on the line listed in the test.
6. A stepped function writes a file and sets a variable: the file and the variable are as in the run without stepping. The function value is the same object after the steps as before.
7. A macro call: a step stops at the call, and not inside the expansion. A breakpoint on a line of the macro body: the program stops there.
8. The time of one key press with no stop armed, before and after Phase 3: the difference is at most 5 percent.
9. A log mark on a line that runs three times: three lines in `*Messages*`, and no stop. A log mark that fails: one line, and the program goes on.
10. A breakpoint and each step, each time inside `when`, inside `and`, inside `condition-case`, inside `dolist`, and inside a function that `mapcar` calls: the program stops on the line listed in the test, the local variables are shown, and the result and the side effects equal the run without the stop.
11. A breakpoint in the top-level forms of a module: not taken, and the status line says so.
12. Stop, then the client disconnects: as in Phase 2.

### 7.7 Phase 4, later: go back

Run an earlier frame again. The work that the program has done is not undone. R9 holds for every phase and is tested with two tabs.

## 8. Open questions

Questions 1 to 5 are answered from the source and from measurements in review round 1. Question 6 is decided in review round 2 and is put to the user for confirmation. Question 7 needs the user.

1. **Where the stack buffer lives in the TUI. Answered.** A buffer, `*Backtrace*`, in a window of the tab that ran the command. It is shown the way `*Help*` is shown today (`describe-to-help`, `src/tlisp/core/commands/describe.tlisp:24`). It is not a window over the code. That would need a new kind of window in the client. A buffer needs nothing new.

2. **How a condition is written. Answered.** A T-Lisp expression, evaluated in the environment of the stopped frame with the variable of 5.2 set (section 7.6). A condition that fails does not open a second debugger. The program stops at the breakpoint, and the buffer shows the error.

3. **What a tail call shows. Answered from the code.** It depends on the path. The buffer shows the frames that the path keeps. It does not guess.
   - Sync path (the CLI, and the forms of section 2.2 until Phase 2, step 1). The frame of the caller is popped before the next call runs (`evaluator.ts:334-336`; `function-calls.ts:143`). The caller is gone. Measured: a tail call of three levels leaves 0 frames. The buffer shows no frame for the caller, because no frame is there.
   - Async path (every key press). There is no tail call. Each call has its own frame (`evaluator.ts:1810-1859`). Measured: the same program leaves 4 frames, the top-level call and one for each of the three calls. The buffer shows the caller, because the caller is really on the stack.
   - So R4 holds on both paths. On the sync path a frame was replaced, and the buffer does not show it. On the async path no frame was replaced, and there is nothing to hide. The tracker's test must name the path (section 7.2).
   - For stepping, on the key path "the frame above" is the caller, also after a tail call (section 7.6).
   - A deep tail recursion on the key path makes one frame for each call. Rule 3 of Phase 1 keeps the frames nearest to the error.

4. **How much a value is shortened. Decided.** One line of at most 80 characters. Two levels deep. At most 10 elements of a list, then "…". A value that contains itself shows `<cycle>`. One key shows one more level, and the same limits hold for what it shows.

5. **Remote debugging.** Not designed here. The daemon already serves more than one client, so the debugger needs nothing new for a client on another machine. The transport does. A second daemon is not the fallback of R8. The fallback is in section 5.3, and it needs T-Lisp for its rule and TypeScript for its last step.

6. **One evaluator on the key path. Decided in review round 2. The user is asked to confirm it.**
   - *The problem.* 5.1 says that the interpreter calls a function and the program waits. That needs the async evaluator. Today much code on the key path runs on the sync evaluator (section 2.2), which cannot wait. There the program cannot stop where a form fails, and a breakpoint is not taken.
   - *The evidence.* The default branch of `evalListAsync` calls the sync evaluator (`evaluator.ts:781-782`). The higher-order helper is sync and gives no frame (`stdlib.ts:322-336`). Hooks and macro bodies run sync (`src/editor/api/hook-ops.ts:55-56`; `src/tlisp/evaluator/function-calls.ts:76`). Measured: an async builtin fails inside `when` and inside `mapcar` even under `async-let`. A text search counts 1,214 of these forms in the editor's own T-Lisp.
   - *The decision.* Phase 2 begins with the change in section 7.5, step 1: async handlers for the forms, the async call boundary for the higher-order builtins and for hooks, and the async expansion of a macro. Then R2, R3, R5 and R7 hold in every form of a program, with no exception for the user to remember.
   - *The cost.* The change touches how a large part of the editor's code runs. It ends with the full test suite on its own, before any pause is built. It adds handlers to the existing evaluator. It is not a special evaluator, and it is not a second interpreter, so 5.1 holds.
   - *The other way, not taken.* Keep the sync part. The program then stops only at the edge of that part, the user cannot type code in the frame that failed, and breakpoints and steps are not taken in 1,214 forms of the editor's own code. The requirements R2, R3, R5 and R7 would hold only in part.
   - Round 1 marked this question NEEDS THE USER. Round 2 makes it a decision of the design, because the approved requirements cannot be met in the other way. Nothing is built until the user has seen this RFC.

7. **NEEDS THE USER. Two readings of 5.1 in section 5.3.** Section 5.3 keeps the text of 5.1 and reads it in two ways that the text does not settle. The user is asked to confirm both. Neither one blocks Phase 1.
   - *Reading a.* "The paused program waits on the call stack" means that the program waits as a suspended call inside the async evaluator, and the event loop stays free. A wait on the stack of JavaScript itself would stop the daemon, and then no key could reach the nested loop.
   - *Reading b.* The daemon answers the key press that caused the pause as soon as the pause begins, and the program waits on in the background, owned by the daemon. If the answer waited for the program, the TUI client would drop the request after 30 s (`src/editor/remote-editor.ts:7`) and would not show the stack buffer (section 2.4). The single-process editor needs the same: one draw at the pause.
   - The coach of round 1 proposed this mechanism and called it a change to 5.1. This RFC does not change 5.1.

## 9. Out of scope

Time travel debugging, native code debugging, a debugger for TypeScript code, and watchpoints that stop when any value changes (a later addition after R5). Also: moving the execution point by hand, saving breakpoints to a file, a second daemon as a fallback debugger, and a change to tail calls on the async path.

## 10. Sources

All read or found on 2026-11-27, for later use.

### 10.1 Read from source on this machine

- Emacs 30.1: `lisp/emacs-lisp/debug.el`, `edebug.el`, `backtrace.el`, `debug-early.el`, `trace.el`; `lisp/progmodes/gud.el`. In `/Applications/Emacs.app/Contents/Resources/lisp/`.
- Clojure 1.12.4: `clojure/main.clj`, `clojure/stacktrace.clj`. In `~/.m2/repository/org/clojure/clojure/1.12.4/clojure-1.12.4.jar`.
- Not available on this machine: `clojure.tools.trace` and the CIDER debugger source.

### 10.2 Emacs

- [Debugging Errors in Emacs, Emacs Redux, 2025](https://emacsredux.com/blog/2025/03/01/debugging-errors-in-emacs)
- [Using Edebug, Emacs manual](https://emacsdocs.org/docs/elisp/Using-Edebug)
- [Edebug, GNU Emacs Lisp Reference Manual](http://www.gnu.org/software//emacs/manual/html_node/elisp/Edebug.html)
- [Debugger Commands, GNU Emacs Lisp Reference Manual](https://www.gnu.org/manual/html_node/elisp/Debugger-Commands.html)
- [Debugging Lisp Programs, GNU Emacs Lisp Reference Manual (mirror)](https://www.math.utah.edu/docs/info/elisp_16.html)
- [pp-debug.el by Felipe Ochoa, 2017 (pretty-print debugger frames)](https://gist.github.com/alphapapa/2e487303bcdcd7a930278d523bac31af)
- [Debugging Elisp Part 1, Endless Parentheses](https://endlessparentheses.com/debugging-elisp-part-1-earn-your-independence.html)
- [Debugging Emacs Issues, metalevel.at](https://www.metalevel.at/ei) (no debugger criticism on the page)
- [Learning To Use the Emacs Debugger, System Crafters Live (video)](https://www.youtube.com/watch?v=LfwSc-lfFxM)
- [Edebug, Mastering Emacs notes](https://pinecone-forest.com/mastering_emacs-v0.0.199/Edebug.html)
- [edebug.el source, emacs-mirror on GitHub](https://github.com/emacs-mirror/emacs/blob/master/lisp/emacs-lisp/edebug.el)
- Found in search but not readable: [How to navigate stack frames in Emacs debugger](https://emacs.stackexchange.com/questions/50917/how-to-navigate-stack-frames-in-emacs-debugger), [Break on all errors in edebug](https://emacs.stackexchange.com/questions/21280/break-on-all-errors-in-edebug), [How to use edebug on a function](https://emacs.stackexchange.com/questions/51967/how-to-use-edebug-on-a-function), [Debugging an emacs package with edebug, Reddit](https://www.reddit.com/r/emacs/comments/y7kw44/debugging_an_emacs_package_with_edebug)

### 10.3 Clojure

- [Debugging in Clojure, Hacker News](https://news.ycombinator.com/item?id=27751128)
- [Want to become better at debugging?, Clojureverse](https://clojureverse.org/t/want-to-become-better-at-debugging/4101)
- [CIDER caveats](https://docs.cider.mx/cider/caveats.html)
- [Debugger improvements in CIDER 0.10.0, Endless Parentheses](https://endlessparentheses.com/debugger-improvements-in-cider-0-10-0.html)
- [Clojure from the ground up: debugging, aphyr](https://aphyr.com/posts/319-clojure-from-the-ground-up-debugging)
- [Debugging Clojure using the REPL, valer.dev](https://valer.dev/posts/clojure-debugging)
- [Using the CIDER debugger with Integrant, Stack Overflow](https://stackoverflow.com/questions/52929132/using-the-cider-debugger-with-integrant)

### 10.4 Smalltalk and Pharo

- [Pharo 12 released, Hacker News](https://news.ycombinator.com/item?id=40167742)
- [Coding in the debugger, Hacker News](https://news.ycombinator.com/item?id=26955344)
- [Smalltalk debugger, Hacker News](https://news.ycombinator.com/item?id=16754872)
- [Gdb and Smalltalk debuggers, Hacker News](https://news.ycombinator.com/item?id=26925570)
- [Edit and continue discussion, Hacker News](https://news.ycombinator.com/item?id=21644866)
- [Lisp and Smalltalk, Hacker News](https://news.ycombinator.com/item?id=29202021)
- [Smalltalk development environment, Hacker News](https://news.ycombinator.com/item?id=15712701)
- [Coding in the debugger, comments by Kent Beck](https://newsletter.kentbeck.com/p/coding-in-the-debugger/comments)
- [Your new emergency debugger, Steven Costiou, thepharo.dev](https://thepharo.dev/2020/05/13/ed-your-new-emergency-debugger)
- [Pharo issue 20173: fast step through changes program behaviour](https://github.com/pharo-project/pharo/issues/20173)
- [Pharo issue 17250: debugger shows stale exception state](https://github.com/pharo-project/pharo/issues/17250)
- [Pharo issue 5427: stepping a dead process hangs the image](https://github.com/pharo-project/pharo/issues/5427)
- [Squeak issue 148: restart and ensure](https://github.com/squeak-smalltalk/squeak-object-memory/issues/148)
- [DebugSession.class.st, Pharo 13](https://github.com/pharo-project/pharo/blob/Pharo13/src/Debugger-Model/DebugSession.class.st)
- [Squeak wiki: the debugger](https://wiki.squeak.org/squeak/2131)
- [Pharo features](https://pharo.org/features)
- [Learn Programming with Smalltalk, chapter 21: the debugger](https://github.com/cloudstreet-dev/Learn-Programming-with-Smalltalk/blob/main/chapters/chapter-21-debugger.md)
- [SeekerDebugger (time travel add-on)](https://github.com/maxwills/SeekerDebugger)
- [How the Pharo debugger opens, pharo-dev mailing list](https://lists.pharo.org/hyperkitty/list/pharo-dev@lists.pharo.org/message/4F67NDTMQCEJXSCXFQN56BJ5LIXCKS7M)
- [Smalltalk, Wikipedia](https://en.wikipedia.org/wiki/Smalltalk)
- [Revisiting edit and continue, Coding Horror](https://blog.codinghorror.com/revisiting-edit-and-continue)

### 10.5 Common Lisp

- [Practical Common Lisp, chapter 2](https://gigamonkeys.com/book/lather-rinse-repeat-a-tour-of-the-repl)
- [SBCL manual](https://www.sbcl.org/manual/index.html) (Debugger chapter, section 5.1)
- [Debugging Lisp, part 4: restarts, malisper.me](https://malisper.me/debugging-lisp-part-4-restarts)
- [RESTART-CASE, Common Lisp HyperSpec](https://www.lispworks.com/documentation/HyperSpec/Body/m_rst_ca.htm)
- [INVOKE-DEBUGGER, Common Lisp HyperSpec](https://www.lispworks.com/documentation/HyperSpec/Body/f_invoke.htm)
- [SLIME issue 581: a REPL in the context of a frame](https://github.com/slime/slime/issues/581)
- [Sly](https://github.com/joaotavora/sly)
- [Debugging in Clojure and Lisp, Hacker News](https://news.ycombinator.com/item?id=17852194)
- [Debugging in Lisp, Hacker News](https://news.ycombinator.com/item?id=25661701)
- [Lisp and debugging, Hacker News](https://news.ycombinator.com/item?id=41709121)
- [A REPL in a frame, Hacker News](https://news.ycombinator.com/item?id=34252796)
- [Stepping in Lisp, Hacker News](https://news.ycombinator.com/item?id=43811461)
- [Breakpoints and watchpoints in Lisp, Hacker News](https://news.ycombinator.com/item?id=40928974)

### 10.6 OCaml

- [The OCaml debugger, OCaml manual](https://ocaml.org/manual/debugger.html)
- [Debugging native code, OCaml manual](https://ocaml.org/manual/5.4/native-debugger.html)
- [Debug OCaml code, discuss.ocaml.org](https://discuss.ocaml.org/t/debug-ocaml-code/10867)
- [Bytecode debugging in OCaml 5.3, discuss.ocaml.org](https://discuss.ocaml.org/t/bytecode-debugging-in-ocaml-5-3/16177)
- [Earlybird 1.2.0, a revival of a debugger, discuss.ocaml.org](https://discuss.ocaml.org/t/ann-earlybird-1-2-0-revival-of-a-debugger/12741)
- [Earlybird (OCaml debug adapter)](https://github.com/hackwaly/ocamlearlybird)
- [OCaml debugging with Emacs, lambdafoo](https://lambdafoo.com/posts/2024-03-25-ocaml-debugging-with-emacs.html)
- [OCaml with LLDB, lambdafoo](https://lambdafoo.com/posts/2024-08-03-lldb-ocaml.html)
- [Easy debugging for OCaml with LLDB, Tarides](https://www.tarides.com/blog/2024-09-05-easy-debugging-for-ocaml-with-lldb)
- [OCaml Platform roadmap](https://raw.githubusercontent.com/tarides/ocaml-platform-roadmap/main/roadmap.md)

### 10.7 Java, JavaScript, C#, Python

- [What a good debugger can do, Hacker News](https://news.ycombinator.com/item?id=35092998)
- [Developers still debug using print(), Hacker News](https://news.ycombinator.com/item?id=31611389)
- [Debugging tricks in the browser, Hacker News](https://news.ycombinator.com/item?id=38226743)
- [Restart a stack frame, Hacker News](https://news.ycombinator.com/item?id=20714190)
- [I use C# for its debugger, Hacker News](https://news.ycombinator.com/item?id=12563361)
- [Coming from C# to Go, Hacker News](https://news.ycombinator.com/item?id=22115267)
- [Guide to Python debugging, Hacker News](https://news.ycombinator.com/item?id=23386537)
- [PyCharm's debugger is awesome, Hacker News](https://news.ycombinator.com/item?id=9618574)
- [PyCharm vs VS Code, Hacker News](https://news.ycombinator.com/item?id=35386396)
- [Debugpy and VS Code, Hacker News](https://news.ycombinator.com/item?id=41072242)
- [Python remote debugging, Hacker News](https://news.ycombinator.com/item?id=44657433)
- [DevTools in VS Code, Hacker News](https://news.ycombinator.com/item?id=24653911)
- [Flowstorm, Hacker News](https://news.ycombinator.com/item?id=48237012)
- [Favourite developer tools, Lobsters](https://lobste.rs/s/2jdvxa/what_are_some_your_favourite_developer)
- [Debugging tricks for IntelliJ, Andrea Bergia](https://andreabergia.com/blog/2025/06/debugging-tricks-for-intellij)
- [IntelliJ: alter the program's execution flow](https://www.jetbrains.com/help/idea/altering-the-program-s-execution-flow.html)
- [IntelliJ: breakpoints](https://www.jetbrains.com/help/idea/using-breakpoints.html)
- [IntelliJ: remote debug](https://www.jetbrains.com/help/idea/tutorial-remote-debug.html)
- [Rider: debugging](https://www.jetbrains.com/help/rider/Debugging_Code.html)
- [Visual Studio vs Rider, Codingsight](https://codingsight.com/visual-studio-vs-jetbrains-rider-a-detailed-comparison)
- [PyCharm: debugging](https://www.jetbrains.com/help/pycharm/debugging-code.html)
- [Python time travel debugging, Undo](https://undo.io/resources/how-i-debug-python-code-with-a-time-travel-debugger)
- [The Python debugger pdb, Python docs](https://docs.python.org/3/library/pdb.html)
- [Chrome DevTools: breakpoints](https://developer.chrome.com/docs/devtools/javascript/breakpoints)
- [Chrome DevTools: reference](https://developer.chrome.com/docs/devtools/javascript/reference)
- [VS Code: debugging](https://code.visualstudio.com/docs/debugtest/debugging)
- [VS Code issue 102042](https://github.com/microsoft/vscode/issues/102042)
- [Visual Studio: feature tour](https://learn.microsoft.com/en-us/visualstudio/debugger/debugger-feature-tour?view=visualstudio)
- [Visual Studio: tips and tricks](https://learn.microsoft.com/en-us/visualstudio/debugger/debugger-tips-and-tricks?view=visualstudio)
- [Visual Studio: breakpoints](https://learn.microsoft.com/en-us/visualstudio/debugger/using-breakpoints?view=visualstudio)
- [Visual Studio: Time Travel Debugging](https://devblogs.microsoft.com/visualstudio/introducing-time-travel-debugging-for-visual-studio-enterprise-2019)

### 10.8 Rust, Go, C and C++, Xcode

- [Rust debugging survey 2026 results, Rust blog](https://blog.rust-lang.org/2026/09/07/rust-debugging-survey-2026-results)
- [Rust debugging survey 2026 announcement, Rust blog](https://blog.rust-lang.org/2026/02/23/rust-debugging-survey-2026/)
- [Rust debugging survey 2026, Lobsters](https://lobste.rs/s/aqtdow/rust_debugging_survey_2026)
- [Rust Should Own Its Debugger Experience, Yoshua Wuyts](https://blog.yoshuawuyts.com/rust-should-own-its-debugger-experience)
- [How do you guys do debugging in Rust?, users.rust-lang.org](https://users.rust-lang.org/t/how-do-you-guys-do-debugging-in-rust/124498)
- [Rust, LLVM, and LLDB, LLVM Discourse](https://discourse.llvm.org/t/rust-llvm-and-lldb/87120)
- [Debugging support in the Rust compiler, rustc dev guide](https://rustc-dev-guide.rust-lang.org/debugging-support-in-rustc.html)
- [rust-lang/rust issue 34457](https://github.com/rust-lang/rust/issues/34457)
- [Rust Foundation interop issue 55](https://github.com/rustfoundation/interop-initiative/issues/55)
- [Rust debugging progress report, walnut356](https://walnut356.github.io/posts/rust-debugging-progress-report-1)
- [BugStalker, Hacker News](https://news.ycombinator.com/item?id=43793627)
- [Debugging Rust, Ferrous Systems](https://rust-training.ferrous-systems.com/latest/book/debugging-rust)
- [Rust Project Primer: debugger](https://rustprojectprimer.com/tools/debugger.html)
- [Go: debugging with GDB](https://go.dev/doc/gdb)
- [Go blog: debugging what you deploy in Go 1.12](https://go.dev/blog/debug-opt)
- [go-delve/delve](https://github.com/go-delve/delve)
- [Delve issue 1554: edit and continue](https://github.com/go-delve/delve/issues/1554)
- [Go's tooling, Hacker News](https://news.ycombinator.com/item?id=22113827)
- [Comparing Go debugging tools, LogRocket](https://blog.logrocket.com/comparing-go-debugging-tools)
- [Go with Delve, Earthly](https://earthly.dev/blog/golang-dlv)
- [Debugging goroutines, Victor Timofei](https://vtimothy.com/posts/debugging-goroutines)
- [Unreliable Delve output, golangbridge](https://forum.golangbridge.org/t/has-anyone-noticed-unreliable-delve-debugger-output-or-is-there-a-problem-between-keyboard-and-chair/10325)
- [The state of Linux debuggers, Lobsters](https://lobste.rs/s/g7ohej/state_linux_debuggers)
- [GDB front ends, Lobsters](https://lobste.rs/s/76tcpe/what_gdb_frontend_do_you_prefer_linux)
- [Ask HN: Do You Use a Debugger?](https://news.ycombinator.com/item?id=28251896)
- [Uscope: gdb and lldb, Hacker News](https://news.ycombinator.com/item?id=42890575)
- [GDB complaints, Hacker News](https://news.ycombinator.com/item?id=42608063)
- [DDD was a great debugger, Hacker News](https://news.ycombinator.com/item?id=46759387)
- [Print debugging should go away, Hacker News](https://news.ycombinator.com/item?id=26955344)
- [CodeLLDB](https://github.com/vadimcn/codelldb)
- [CodeLLDB on the VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=vadimcn.vscode-lldb)
- [Debugging C, C++ and Rust with CodeLLDB, Learn C Games](https://learncgames.com/debugging-c-c-and-rust-with-codelldb)
- [LLVM RFC: libc++ data formatters out of LLDB](https://discourse.llvm.org/t/rfc-lldb-moving-libc-data-formatters-out-of-lldb/89591)
- [Xcode vs Visual Studio for C++, Hacker News](https://news.ycombinator.com/item?id=46875964)
- [Nothing as good as Visual Studio, Hacker News](https://news.ycombinator.com/item?id=41412618)
- [Xcode stability, Hacker News](https://news.ycombinator.com/item?id=39202261)
- [The memory leak: an Xcode detective story, Emerge Tools](https://www.emergetools.com/blog/posts/the-memory-leak-an-xcode-detective-story)
- [Apple Developer Forums: printing values in async Swift code](https://developer.apple.com/forums/thread/709927)

### 10.9 Not readable with the tools available

Reddit, Emacs Stack Exchange, Stack Overflow, Medium, the JetBrains blog and SauceLabs refused automated readers. They were not read.

## 11. Review record

Codex grades the RFC from 1 to 10. Then codex writes a coach document for the round. The RFC is changed as the coach says, and each new fact is checked against the source before it is written.

| Round | Grade before the change | Commit |
|---|---|---|
| 1 | 3/10 | `docs(rfc): RFC-043 — review round 1` |
| 2 | 4/10 | `docs(rfc): RFC-043 — review round 2` |

### Round 1

The coach named one gap behind most findings. The document described the interpreter, and not the path from a key press through the daemon to the client. The changes:

- Section 2 is rewritten, with file and line for each claim and with measurements. Reason: the old table said that a stack and a last error exist. Most errors save neither (273 error objects are made without `makeError`), and `--backtrace` shows nothing after an error.
- Section 2.2 is new: the two evaluators on the key path. Reason: the async evaluator hands `when`, `and`, `condition-case`, `dolist` and the calls through `mapcar` to the sync evaluator, which cannot wait. The old document did not know this, and it decides where a program can stop.
- Sections 2.4 to 2.6 are new: how the daemon, the client and the single-process editor handle a key, and what the client flags do. Reason: a pause changes what the daemon must answer, and when.
- Section 5.3 is new: how 5.1 works in tmax, with the pause record, the rules for two tabs (R9), the variable of 5.2, how a pause ends, and the fallback (R8). Reason: 5.1 was one paragraph with an analogy, and a reader could not tell whether it can work here.
- Section 5.4 is new: which errors open the debugger, and the rule for a key that fails on every press. Reason: Phase 1 did not say when the buffer opens or how it closes.
- Section 5.5 is new: the line between TypeScript and T-Lisp. Reason: the architecture rule of the project was not addressed.
- Section 5.6 is new: each complaint of section 4 and the answer in this design. Reason: the document did not say which lessons it uses.
- Section 7: each requirement has a phase and a check. Each phase says what is built, in TypeScript and in T-Lisp, and lists its tests. The mapping to the tracker (#367) is new. Reason: the phases were four sentences, and no requirement had a test.
- Section 7.6: stepping uses a stop mark in the interpreter and does not rewrite functions. Reason: section 4.2 names instrumented code as a complaint, and R7 asks for the real interpreter.
- Section 8: questions 1 to 5 are answered from the source. Question 6 and question 7 are marked NEEDS THE USER. Reason: the coach asked to replace 5.1. 5.1 is approved and stays. The problem and its evidence are written down for the user.
- Section 9 has four more items. Reason: to keep the scope exact.
- Not changed: sections 5.1, 5.2 and 6. The user approved them.

### Round 2

The coach named one gap again: the document described the pieces (the interpreter, the buffer), and not how control, state and ownership pass from one to the other. The sections after 5.2 are renumbered: 5.4 is the lifecycle, 5.5 the errors, 5.6 the line between TypeScript and T-Lisp, 5.7 the lessons. The changes:

- Section 2.2: three more rows, two measurements and the reason for the lost frame of `mapcar`. Reason: `sort`, macro bodies and hooks also run on the sync evaluator. The helper `call` gives no frame and replaces the error (`stdlib.ts:327-331`). An async builtin fails inside `when`, also under `async-let`.
- Phase 2, step 1 (section 7.5): one evaluator on the key path. The sync part is removed with async handlers for the forms, the async call boundary for the higher-order builtins and for hooks, and the async expansion of a macro. Reason: the coach asked to make the path suspendable. The requirements R2, R3, R5 and R7 cannot be met in the editor's own code in the other way.
- Section 8, question 6: from NEEDS THE USER to a decision of the design, put to the user for confirmation. Reason: the step above needs no change to 5.1 or 5.2, and nothing is built before the user has seen the RFC.
- Section 5.4 is new: the execution and pause lifecycle, ten steps from the key press to the end of the pause, an ownership table, the scheduler and the slices. Reason: the pause must say who owns the active frame, the editor and the suspended evaluation at each moment, or a resumed program runs under the wrong frame.
- Section 5.3: the request that paused is finished at the pause, with one answer and no later copy of the state. Reason: a late copy would overwrite the state that `Continue` publishes.
- Section 5.3 and section 5.6: the rule for a failed debugger command is T-Lisp (`debugger-command-failed`). TypeScript has only the emergency-abort primitive, and calls it itself when that T-Lisp cannot run. Reason: the architecture rule of the project. Round 1 had put the whole rule in TypeScript.
- Section 5.4, step 9: choice 2 is a return signal that names the frame, made like `return-from`. Reason: every boundary must pass the signal on, and each frame it passes must leave the stack.
- Section 5.5: one reporting function for the command boundary, the `eval` request and a callback, with the origin and the owner frame. Reason: the three handle an error in three ways today, and a callback went through the command boundary.
- Section 5.5: `condition-case` counts its open bodies on the evaluation context. Reason: the debugger stops before a handler can run, so it must know that a handler is there.
- Phase 1 (section 7.4): a function called by a higher-order builtin gets a frame, and its error is passed on unchanged. Reason: coach item 2.
- Phase 3 (section 7.6): the limit of the sync part is gone. Breakpoints and steps are tested through `when`, `and`, `condition-case`, `dolist` and `mapcar`. What stays sync is named with its reason: the entry point `execute` and the loading of a module.
- Section 7.1: the checks of R4, R5, R7, R8 and R9 are made exact. Four clarifications of the requirements are added below the table. Reason: coach item 10. Section 6 itself is not changed.
- Section 7.2: five corrections that the tracker (#367) needs. Reason: the tracker says that every call has a hook, that `describe-function` jumps to a line, and that a tail call never has a frame. The issue text was not changed in this review.
- Not changed: sections 5.1, 5.2 and 6.
