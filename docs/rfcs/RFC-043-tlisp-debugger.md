# RFC-043: A T-Lisp debugger inside tmax

**Status:** Proposed 2026-11-27. The two design decisions in §5.1 and §5.2 are approved by the user. The requirements list in §4.1 is approved by the user (2026-11-27). The base of the debugger is design A, decided on 2026-11-29. Phase 1 is partly built; what is built is in section 6.4. Implementation is tracked in #367. Findings and directions from a later study: §7. Review record: §11.

**Related:** #367 (the issue), [RFC-042](RFC-042-agent-aware-workspaces.md) (agent-aware workspaces: a pause in one tab must not stop the others), `src/tlisp/evaluator.ts` (`debugState`, the trace hooks), `src/tlisp/interpreter.ts`, `src/tlisp/core/commands/describe.tlisp` (source links), `docs/learnings.md`, `src/tlisp/CLAUDE.md`

---

## Decisions of the user

This section says what the user decided, and what is still open. It is written from the comments on #367 and from nothing else. No other part of this document may call something a decision of the user.

**Decided on 2026-11-27.** The two design decisions of 5.1 and 5.2. The requirements R1 to R10 (section 4.1) and the four phases. Both readings of 5.1 (section 8, question 7). That phase 1 waits until everything is decided. The last one is replaced by the decision of 2026-11-29 on phase 1.

**Decided on 2026-11-29.** Each through a question with options. Quoted:

1. "The base of the debugger is design A: every T-Lisp form on the key path returns a promise. The debugger keeps the approved design of the nested command loop. The performance limits must hold before the runtime change lands; if they do not hold, a stack-machine proof is built on the same workloads."
2. "The phase 1 work that a tab built on the local branch `rfc043-phase1` is reviewed, graded to 9 or more, and phase 1 continues from there."
3. "The scheduler (phase 1, item 2) is designed first: the design is written and reviewed, the user reads it, and only then the code is built."

In this document: decision 1 is 7.9, decision 1 and section 8, question 6. Decision 2 is 7.9, decision 5. Decision 3 is 7.9, decision 8.

**Still open.** The user decided none of these. Each is in section 7.9 with its options, and section 5.15 says what waits for it:

- Tail calls on the converted key path (7.9, decision 2).
- The loading of a module on the sync evaluator: a documented exception, or suspendable (7.9, decision 3).
- When the runtime change lands (7.9, decision 4).
- The revisions of R4 and R9 (7.9, decision 6, and section 4.1.1).
- The exception for promise values, which is a change of the language (7.9, decision 7, and section 5.13).

**A correction of 2026-11-29.** Until that day this document said that the user decided the five open questions on 2026-11-28, and that phase 1 starts at once. A tab wrote that, in the commit "docs(rfc): RFC-043 — decisions of the user, 2026-11-28". The user decided none of it on that day. Every such sentence is corrected here: the three decisions above are dated 2026-11-29, and each other claim is an open question again. Section 11 has the record.

## 1. Summary

**What it is.** A debugger for T-Lisp inside tmax: a stack buffer that opens on an error, a pause with the program alive, a line to type code in the frame under the cursor, breakpoints, and stepping. This document is the design. The code of phase 1 that is built is listed in section 6.4.

**What is approved.** The two decisions of section 5: the pause is a nested command loop (5.1), and a variable switches stops off inside the debugger (5.2). The ten requirements of section 4.1, R1 to R10.

**What each phase builds (section 6).**

- Phase 1, see the stack: a stack for each evaluation, a report for each owner, navigation to the source.
- Phase 2, stop and look: one evaluator on the key path, the pause, the eval line, the three choices, the stop that a client asks for.
- Phase 3, stop where you choose: breakpoints on a function and on a line, conditions, stepping, log marks, the stop key.
- Phase 4, later: go back and run a frame again.

**What was decided in review.** The user confirmed on 2026-11-27 both readings of 5.1 (section 8, question 7). The first grading loop ended at 7 out of 10 after ten rounds, and the regrade after the restructure at 7 out of 10 after eight rounds (section 11).

**The decisions (the section "Decisions of the user" at the top, and section 7.9).** Three were decided by the user on 2026-11-29, each through a question with options:
1. The base of the debugger is design A: every form on the key path returns a promise. The debugger keeps the approved design of the nested command loop. The performance limits must hold before the runtime change lands; if they do not hold, a stack-machine proof is built on the same workloads.
2. The phase 1 work built on the branch `rfc043-phase1` is reviewed, graded to 9 or more, and phase 1 continues from there.
3. The scheduler (phase 1, item 2) is designed first: the design is written and reviewed, the user reads it, and only then the code is built.

Still open, each with its options in section 7.9: tail calls on the converted key path, the loading of a module on the sync evaluator, when the runtime change lands, the revisions of R4 and R9 (section 4.1.1), and the exception for promise values (section 5.13).

## 2. Problem

This section says why tmax needs a debugger for T-Lisp.

tmax has no way to stop a T-Lisp program and look at it. Most of the editor's own logic is T-Lisp, and the plan is to move development work into tmax, where the loops that run the work will also be T-Lisp. Today, when a T-Lisp function fails, the user gets an error and must find the cause by reading code or by adding print statements.

## 3. What exists today (checked against the source and measured 2026-11-27)

This section holds what the source has today and what is missing, with a file and a line for each claim.

The measurements come from `/Users/mekael/.bun/bin/bun run src/tlisp/cli.ts -e '…'` and from small scripts that call `executeAsync` on a new interpreter.

### 3.1 The interpreter

| Piece | Where | What is there | What is missing |
|---|---|---|---|
| Debug stack | `DebugState`, `src/tlisp/debug-state.ts:23`. One per evaluator, `src/tlisp/evaluator.ts:159`. | A frame has a function name and, sometimes, the position of the call (`debug-state.ts:31`; the type is `src/tlisp/diagnostics.ts:29-34`). The first frame is the outermost. | The arguments, the local variables and the environment of the frame. A function that is not a symbol is named `<anonymous>` (`src/tlisp/evaluator/function-calls.ts:115`). |
| Size limit | `debug-state.ts:11`, `:30` | At most 256 frames. | A frame past the limit is dropped without a count. The pop that ends that call is still made (`debug-state.ts:34-36`), so one more frame is lost. Measured: a recursion of 401 calls stores 255 frames, the outermost ones. The frames next to the error are lost. |
| Hooks | `traceEnter` and `traceExit`, `function-calls.ts:110`, `:137`. Called at `evaluator.ts:334-336`, `:1739-1741` and `:1855-1857`. | They push and pop the frame around each call, on the sync and the async path. They write a trace line for functions named in `(trace …)` only (`function-calls.ts:117-126`). | They cannot stop the program. |
| Last error | One slot, declared at `debug-state.ts:27`. `makeError` fills it, through `setLastDiagnostic` (`debug-state.ts:46`, `evaluator.ts:211-242`, `:234`), and copies the stack into the diagnostic (`:232`). | `makeError` saves the current stack. It has a failure position only when the caller passes one (`primarySpan`, optional at `evaluator.ts:220`, copied at `:230`). A frame of the stack can have a call position of its own. | Not every error is made with it. A text search finds 25 occurrences of `makeError(` and 273 error objects written out by hand in `src/tlisp`. Those have no line, no stack and nothing in the slot. Examples: `+` (`evaluator.ts:2627-2631`) and the T-Lisp `(error …)` (`src/tlisp/stdlib.ts:758-765`). Measured: after `(+ 1 "x")`, after `(car 1)` and after `(error "boom")`, `(tlisp-last-error)` returns nil. |
| Access | `getDebugState()`, `src/tlisp/interpreter.ts:56`. The T-Lisp functions `trace`, `untrace`, `trace-list`, `tlisp-last-error`, `tlisp-last-error-json` and `tlisp-backtrace` (`interpreter.ts:63-120`). | `tlisp-backtrace` shows the live stack. | After an ordinary error the live stack is empty. Measured: the depth is 0 after an error in a call, after a `return-from` in a body, and after a `return-from` inside a `dolist`. But the live stack can hold a stale frame after a nonlocal exit. Measured: `(defun f (&optional (x (return-from f 1))) (list x))`, called from another function, ends with the error "return-from: 'f' has no enclosing function", and the frame of `f` stays on the live stack. The reason: the default of an optional parameter is evaluated before the body (`evaluator.ts:1080`), the handler of `FunctionReturn` wraps the body only (`:1094`), and `traceExit` follows the call without a `finally` (`:1739`). Only a stack saved in a diagnostic lasts, and most errors have none. |
| Tail calls | Only the sync evaluator makes them (`createTailCall`, `evaluator.ts:1714`; the trampoline is `:309-346`). The async call does not (`:1810-1859`). | | Measured: three tail calls leave 0 frames on the sync path and 4 on the async path (section 8, question 3). |

### 3.2 The two evaluators on the key path

A key press can start T-Lisp on either evaluator. `handleKey` (`src/editor/editor.ts:2632`) passes the key to a mode handler. Which evaluator runs depends on the handler.

| A key press starts T-Lisp on | Where this happens | The path |
|---|---|---|
| the async evaluator | the bindings of normal mode: twelve starts. Insert mode: seven starts (`insert-handler.ts:52`, `:89`, `:99`, `:108`, `:150`, `:180`, `:213`) | normal mode through the helper at `src/editor/handlers/normal-handler.ts:379-381`, then `executeCommandAsync` (`src/editor/editor.ts:2496-2499`), then `executeAsync`. Insert mode through `executeCommandAsync` directly |
| the sync evaluator | insert mode: 18 synchronous call sites. 14 are calls to `executeCommand`, among them the insertion of a character (`src/editor/handlers/insert-handler.ts:86`), the newline and its hook (`:96-97`) and the Tab (`:141`). Four are direct calls to `interp.execute`: the lookup of the prefix of the keymap and the lookup of the command (`:40`, `:45`, `:171`, `:176`). Replace mode: six starts (`src/editor/handlers/replace-handler.ts:33`). Visual mode (`visual-handler.ts:30`, `:66`). The command line (`src/editor/handlers/command-handler.ts:65`, `:147`) | `executeCommand` (`editor.ts:2444-2447`) or a direct `interpreter.execute`. Both call the sync `execute` |
| the sync evaluator | code of the editor that calls back into T-Lisp: the activate hook of a major mode (`src/editor/api/major-mode-ops.ts:275`, through the sync `evalTlisp` at `editor.ts:557-559`); `editor-eval-tlisp` (`src/editor/api/eval-ops.ts:77`); the syntax highlighting of a line (`editor.ts:4179`) | `interpreter.execute` |

A callback is not started by a key press. A process filter and a sentinel call the sync `evalTlisp` (`src/editor/tlisp-api.ts:1812`, `:1895`). That binding calls the sync `execute` (`editor.ts:557-559`).

And the async evaluator hands most special forms to the sync evaluator.

| On a path that is already async, a form is run by | The forms | Where |
|---|---|---|
| the async evaluator | function calls, and `if`, `let`, `let*`, `cond`, `progn`, `while`, `async-let` | `evalListAsync`, `evaluator.ts:733`, the switch at `:768-780` |
| the sync evaluator | everything inside `when`, `unless`, `and`, `or`, `condition-case`, `dolist`, and the other forms of the table at `src/tlisp/evaluator/special-form-dispatch.ts:64-104` | the default branch at `evaluator.ts:781-782` calls the sync `evalList` (`:622`) for the whole form, body included |
| the sync evaluator | every function called through `funcall`, `apply`, `mapcar`, `filter`, `sort`, `stable-sort` | the sync helper `call`, `src/tlisp/stdlib.ts:322-336`, used at `:479-503` and `:511-524` |
| the sync evaluator | the body of a macro, while a macro call is expanded | `tryMacroExpansion`, `src/tlisp/evaluator/function-calls.ts:59-80`, a sync call at `:75`. The async path uses it at `evaluator.ts:1826` |
| the sync evaluator | the functions that `run-hooks` runs | `src/editor/api/hook-ops.ts:55-56` for a function, `:49-50` for a name. `run-hooks` is at `:157` |

Measured. For `(when t (f 1))`, `(and t (f 2))`, `(condition-case e (f 3) …)` and `(dolist (i (list 4)) (f i))` the async evaluator sees only the first word of the form. `f` and its body run on the sync evaluator. For `(f 5)` and `(let ((a 1)) (f a))` every form runs on the async evaluator. With `mapcar`, the async evaluator sees `mapcar` only. Measured also: an error in a function that `mapcar` calls is reported as a general runtime error with the stack `outer, mapcar`. The function itself has no frame.

Measured also: not every expression on the async path passes `evalAsync` (`evaluator.ts:348`). For `(if t 'a 'b) (cond (nil 'x) (t 'y)) (progn 'p 'q)` it is called 6 times, and `evalInternalAsync` (`:409`) is called 10 times. The chosen branch of an `if` (`:868`), the clause of a `cond` (`:1335`, `:1344`), a macro expansion (`:1831`) and the body of a `progn` (`:2580`) go straight to the internal one.

Two reasons for that last measurement. The helper `call` does not go through `traceEnter`, so the function it calls gets no frame. And the helper replaces the error of that function by a new `Error` that has only the message (`stdlib.ts:327-331`), so the code and the diagnostic of the error are lost.

Measured also: an async builtin does not work inside the sync forms. Inside `async-let`, `(make-promise (lambda () 7))` returns 7 in the body of `if`, `let`, `progn` and `cond`. Inside `when`, and inside a function that `mapcar` calls, it fails with "make-promise requires async evaluation; use async-let". The sync part runs without the evaluation context.

Counted with a text search in the 156 `.tlisp` files of `src/tlisp/core`: `and` 537, `or` 360, `condition-case` 181, `dolist` 91, `when` 36, `unless` 9. In all 1,214 forms. (corrected in section 7.2)

Why this matters. The async evaluator can wait for a promise: it waits for the result of an async builtin (`evaluator.ts:1877-1878`). The sync evaluator cannot wait without stopping the event loop of the daemon, and then no key can arrive. So a program can stop only where the async evaluator is. Phase 2 begins by making every start of T-Lisp on a key press async (section 6.5, step 1). How that was decided is in section 8, question 6. (corrected in section 7.2)

### 3.3 Source positions

- A source position is a line, a column and an offset (`src/tlisp/source.ts:6-10`). A form does not know its file. A module is loaded without a file name (`src/tlisp/module-loader.ts:107`), although the parser takes one (`src/tlisp/parser.ts:84-86`). The module registry keeps the path of each module (`module-loader.ts:110`). An editor module has the path `<embedded:name>` (`:126`).
- `help-source-location` (`src/editor/editor.ts:1640-1668`) searches every loaded module file for `(def… NAME`. It returns the file, the line and six lines of text, or nil. `describe-function` prints it (`src/tlisp/core/commands/describe.tlisp:50-57`, `:83`).
- `help-follow` (`describe.tlisp:349-356`) describes the word at point. It does not open a file. Two commands do open a file at a line: `helpgrep-jump` (`describe.tlisp:434`) and `grep-ret` (`src/tlisp/core/commands/grep.tlisp:417`). The debugger must connect its own locations to that navigation.

### 3.4 Daemon and client

- The daemon has no single request loop. Each connection has its own handler (`src/server/server.ts:1157`). Each piece of data that arrives starts a new pass of that handler. A request that waits holds only its own pass (the `await` at `server.ts:1252`). Other connections are not held. Two requests that arrive in one piece of data are handled one after the other (the loop at `server.ts:1161`).
- The TUI client sends each key as one `keypress` request and waits for the answer (`src/editor/remote-editor.ts:95-102`, `src/client/tui-client.ts:298`). It drops a request after 30 s (`remote-editor.ts:7`, `:193-196`) and shows an error line (`tui-client.ts:314-315`).
- The daemon answers a key press when `handleKey` ends. Only then does it copy the editor state to the frame (`src/server/rpc/handlers/editing.ts:241-253`). `render-state` reads the frame and nothing else (`src/server/rpc/handlers/frames.ts:9`, `:73-76`). The client repaints from that every 200 ms (`tui-client.ts:261-269`). So the client shows nothing of what happens inside a request until the request ends.
- `handleKey` has no lock (`editor.ts:2632-2703`). A second call runs while the first one waits.
- A `keypress` request without a frame goes to the active frame (`editing.ts:231`). Every `eval` request counts as "headless" (`server.ts:147`). An `eval` request can name a frame (`editing.ts:144-147`).
- There is one `Editor` per daemon (`server.ts:217`) and one interpreter per editor (`editor.ts:341`). Workspaces share the interpreter, the key bindings and the message log (`editor.ts:2755-2756`, the comment on `applyWorkspace`). A frame has its own mode and its own current buffer (`src/core/contracts/workspace.ts:178-205`). The frames of one workspace share its buffers, which are kept by name (`workspace.ts:84`, `:176`).
- The debug stack is shared by all evaluations, because there is one interpreter. An async call keeps its frame on the stack across a wait (`evaluator.ts:1855-1857`). Measured: while one evaluation waits inside a call with two frames on the stack, a second evaluation on the same interpreter reports an error with the stack `a-fn, slow-promise, b-fn`. The first two frames belong to the other evaluation.
- Waits are not in one place. The evaluator waits for a native async function directly (`evaluator.ts:1877-1878`), and the wait is inside that function: `promise-value` waits in the builtin (`src/tlisp/stdlib.ts:380-392`), and the workspace builtins wait in their handlers (`server.ts:1032-1075`). A builtin can also return a T-Lisp promise from a function that has no `await` in it: the file builtins do (`src/editor/api/file-ops.ts:98`, `:174`). The evaluator opens a promise at eight boundaries of its own today (`evaluator.ts:369`, `:1009`, `:1846`, `evaluator.ts:1895`, `:1902`, `:2466`, `:2589`, `:2602`; the table is in section 5.6).
- The client of `eval` has a request timeout of its own: `sendRequest(method, params, timeoutMs)`, 30 s by default (`src/client/rpc-client.ts:87`, `:107-112`).
- When a client disconnects, the daemon deletes its frame (`server.ts:1285-1293`).

### 3.5 The single-process editor

`tmax` without a daemon runs the same `handleKey` with another frontend (`src/main.ts:235-243`). Its key handler draws after `handleKey` returns (`src/steep/assam.ts:122-126`). It can also draw while `handleKey` runs: each update of the model of the editor calls the listeners of the state change (`src/editor/editor.ts:3362-3366`), the listener that `main.ts` installs asks the frontend to read the state and to draw it (`src/main.ts:240`, `src/steep/assam.ts:20-21`, `:86-89`), and it draws by itself in terminal mode (`assam.ts:111-120`). Each key starts a new pass of its key handler (`assam.ts:122`).

### 3.6 Client flags

`--last-error`, `--backtrace` and `--diagnostics` (`src/cli/launcher.ts:239-241`). `--backtrace` starts a later evaluation of `(tlisp-backtrace)`, over the socket (`src/client/cli.ts:591`). That call pushes its own frame before the builtin reads the live stack (`evaluator.ts:1855`, `interpreter.ts:109`). So the flag prints one frame, `tlisp-backtrace`, and it does not recover the stack of the evaluation that failed. Measured: after an error, `(tlisp-backtrace)` returns one frame, `0: tlisp-backtrace:1:1`.

### 3.7 Missing

Stepping, breakpoints, a stack buffer and debugger commands. Arguments, local variables and an environment for each frame. A stack for most errors. A file name on a frame.

## 4. Requirements (approved by the user, 2026-11-27)

This section holds the list that the user approved, and the two studies that the list came from.

### 4.1 The list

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

**Two revisions of R4 and R9 are proposed.** They are in section 4.1.1. The user has not decided on them (open: 7.9, decision 6). The rows above are the requirement as it was approved on 2026-11-27. Until the user decides, the tests use the limits of section 4.1.1, and they do not show that R4 and R9 as approved are met.
#### 4.1.1 Guarantees, limits, and acceptance

Each promise of the debugger has a scope, a limit that can be seen, and the test that checks it. This is the one place where the three are stated together. The phases test them (section 6), and the tracker copy summarizes them.

| Guarantee | Scope | The limit that can be seen | The test of the phase | Decision |
|---|---|---|---|---|
| Values are shown well (R1) | the first display of a value: one line of at most 80 characters, two levels deep, and ten elements of a list, with a marker for a cycle and a marker for a cut | to unfold shows one more level of the data that the immutable snapshot holds. It never recovers a node or text that the shared budget of the capture left out. The display says what was left out, and which limit was reached | 6.4, check 55 | none |
| The debugger does not break itself (R8) | the failures that are guarded, as 5.3 lists them: the entry of the debugger and its commands, the typed expressions, the conditions of the breakpoints, the log marks, the handler of a failure, the construction of a report, and its publication | a recovery from a damaged interpreter or from a damaged editor is outside this scope | 6.5, the checks of the failures | none |
| The report lists the stack | the frames that were retained, in the order of the calls, with file and line where they are known. The functions of the user come first, and the frames of the editor are folded | at most 256 frames for each error, the newest. A frame, a binding or a value that the limits leave out is marked, with the limit that was reached. One budget of text and of nodes for all the frames. A tail call that replaced its caller has no frame of the caller | 6.4, checks 5 and 45 to 47 | open: the revision of R4 below is proposed, and the user has not decided on it (7.9, decision 6) |
| A pause does not stop the other tabs | a paused evaluation does not by itself keep the other tabs from working. The target of one second for a stop holds while the execution is at a boundary of an expression or of a native call that can be suspended | a native operation that blocks the event loop is documented. While it runs, it blocks all the tabs and the input of the debugger, until it returns. The audit of 5.6 names each operation of that kind with its consequence | 6.4, checks 38 and 42. 6.5, the checks of the tabs and of the interrupt | open: the revision of R9 below is proposed, and the user has not decided on it (7.9, decision 6) |
| Tail calls | what a tail call shows follows the evaluator path that runs it | today the trampoline of the sync path removes the frame of the caller before it runs the next call (`evaluator.ts:334`). A call on the async path keeps its caller across the call that is awaited (`:1855`). A key command can reach either path, also through a special form that the async evaluator hands to the sync one (`:781`) | 6.4, check 6 | open (7.9, decision 2): whether constant-space tail calls are kept on the converted key path. If they are kept, a tail call replaces its caller there, as on the sync path |
| The cost of the conversion of the runtime | the keys of five modes, hooks, and T-Lisp that is heavy on callbacks, before and after the conversion | the median at most 5 percent slower in each workload, in two paired runs. The baselines agree within 3 percent | 6.3 and 5.13 | a failure needs an investigation and an explicit decision. The limits must hold before the runtime change lands (decided on 2026-11-29) |
| The cost of the completed debugger | the debugger on and no stop armed, against the baseline after the conversion and before the instrumentation: the keys of five modes, hooks, and T-Lisp that is heavy on callbacks | the same thresholds. The change from the original baseline, before the conversion, is reported too | 6.6, check 13 | a failure needs an investigation and an explicit decision |

**Two revisions of the requirements, proposed to the user.** The text of 4.1 is the text that was approved on 2026-11-27. Review showed two requirements that promise more than the limits above can hold. The proposed revised wording is below. It is the requirement only if the user accepts it, and the user has not decided (7.9, decision 6). The options are there.
- **R4, revised:** "Show the retained frames in call order, with file and line where known. Put the user's functions first and fold editor-internal frames. When capture limits omit frames, bindings, or values, visibly identify the truncation and its limit. A tail call that replaces its caller has no caller frame."
- **R9, revised:** "A paused evaluation does not itself prevent other tabs from working. Responsiveness and the one-second stop target apply while execution is at suspendable expression or native boundaries. A documented native operation that blocks the event loop temporarily blocks all tabs and debugger input until it returns."

**Why the revisions were needed.** The checks of the capture within its limits (6.4, checks 45 to 47) and of the native calls that block (6.4, check 50, and 6.5, check 10) test the revised R4 and R9. A capture within limits gives a limit of resources that can be measured, and it shows what was left out. A native call that is synchronous cannot yield to another tab: `shell-command` uses `Bun.spawnSync` (`src/editor/tlisp-api.ts:1492`), and the path of a file read in sync mode uses `readFileSync` (`src/editor/api/file-ops.ts:188`).


### 4.2 How other debuggers work

Read from source on this machine: Emacs 30.1 `debug.el`, `edebug.el`, `backtrace.el`; Clojure 1.12.4 `main.clj`, `stacktrace.clj`.

#### 4.2.1 Emacs: the pause is a nested command loop

The interpreter does not stop. On an error or a breakpoint the interpreter calls `debug` (`debug.el`). That function opens the `*Backtrace*` buffer and starts a second command loop inside the first one. The paused program waits on the call stack. `debugger-continue` calls `exit-recursive-edit`, `debug` returns, and the interpreter goes on or unwinds the error. Emacs calls this a recursive edit.

#### 4.2.2 Emacs: stepping by changing the program

edebug reads the function's source again and inserts a call before and after every form. Every marked form goes through one wrapper, `edebug-enter`. The wrapper decides whether to stop. A step is a stop that lasts once. Source positions are kept in a list next to the program tree, not inside it.

#### 4.2.3 Emacs: four small rules

- Do not enter the debugger twice for one error (`debugger--duplicate-p`).
- Do not enter the debugger during a redraw (`inhibit-redisplay` check in `debug`).
- Do not trace while the debugger's own code runs (`inhibit-trace`, bound in `debug`).
- The stack is a buffer with its own mode, and some frames can be hidden (`backtrace.el`).

#### 4.2.4 Clojure: no pause

The REPL catches the error, prints a stack trace from the Java runtime, and asks for the next input (`repl-caught`, `main.clj`). It follows the chain of causes to the root cause (`root-cause`). It reports which phase failed: reading, compiling, expanding a macro, or running (`ex-triage`). Stepping is done by tools outside the language.

#### 4.2.5 Smalltalk and Common Lisp

| | Emacs | Smalltalk | Common Lisp |
|---|---|---|---|
| What waits | the whole program, on the call stack | one process, suspended | the program, in a nested read-eval-print loop |
| What runs the debugger | a second command loop in the same process | a separate process | the debugger loop |
| Go back and run a frame again | no | yes | yes |
| Fix the code and go on | change the function, continue | compile the new method, restart the frame | change the function, continue |
| Offers numbered choices | no | no | yes (restarts: retry, use value, store value, abort) |

Smalltalk's stack is made of ordinary objects, so the debugger can read it, change it and go back in it.

### 4.3 What users say about other debuggers

Collected 2026-11-27 from web pages. Two limits on the evidence: the tool that reads pages cuts long quotations at about 125 characters, so some quotes are fragments. Reddit and Emacs Stack Exchange refuse automated readers and were not read.

#### 4.3.1 What users love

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

#### 4.3.2 What users dislike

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

#### 4.3.3 Which debugger is called the best

- **Most features:** Visual Studio (C# and C++). "Visual Studio's debugger is the undisputed king." IntelliJ for Java is described as equal or close.
- **Changes how people work:** Smalltalk and Common Lisp. "My best debugging experience is still smalltalk from decades ago."

No survey that ranks debuggers was found.

**What the survey praises, and what the first phases do not give.** The first phases do not give watchpoints, and they do not give a restart of a frame. Phase 4 considers a restart, with no rollback of the side effects. To redefine a function changes the calls that come after it. A call that is already running keeps its function object. So to edit the code and continue does not replace the code of the frame that is active (section 5.13). These are limits that were chosen, next to the workflows that the survey praises.

## 5. Design decisions (approved by the user, 2026-11-27)

This section holds the two decisions that the user approved (5.1 and 5.2), and then how they work in tmax (5.3 to 5.15).

**5.1 The pause is a nested command loop.** As in Emacs. On an error or a breakpoint the interpreter calls a function that opens the stack buffer and starts a second command loop. The paused program waits on the call stack. Continue ends the second loop and the interpreter goes on. No special evaluator and no second interpreter.

**5.2 A variable switches tracing off inside the debugger.** The debugger's own commands are T-Lisp and run inside the nested loop. A variable turns tracing and breakpoints off while the debugger's own code runs, as Emacs binds `inhibit-trace`. The debugger can never stop inside its own breakpoint.

The two decisions above are not changed by review. Sections 5.3 to 5.15 say what they mean in this codebase. The user confirmed the two readings of 5.1 on 2026-11-27 (section 8, question 7). The decision that 5.1 needs was made by the user on 2026-11-29 (question 6): design A.

### 5.3 How 5.1 works in tmax

**One evaluator on the key path.** Phase 2 begins with one change: every start of T-Lisp on a key press goes to the async evaluator, and every form that it reaches runs there (section 6.5, step 1). After that change a stop can be taken anywhere in a program. (corrected in section 7.2)

**The pause is a wait inside the async evaluator.** The stop points are in the async evaluator: the boundary of an expression visit (`evalInternalAsync`, `evaluator.ts:409`) and the entry of a function (section 6.6). When a form must stop (an error, a breakpoint, a step), the evaluator does not return from that form. It waits for a promise. On this path the evaluator already waits for promises (`evaluator.ts:1877-1878`). The program stays alive: its frames and their environments exist as long as the wait lasts. The event loop of the daemon stays free, so keys keep being served. This is "the paused program waits on the call stack" of 5.1.

**The interpreter calls a function, and that function starts the second loop.** At the stop point the evaluator calls the pause function. The pause function gets the facts: the form, the environment of the form, the stack and the error. It runs the T-Lisp function `debugger-enter`, with the variable of 5.2 set. That T-Lisp opens the stack buffer, sets the debugger mode and binds the debugger keys. Then the pause function waits until a debugger command ends the pause.

**The second command loop.** tmax has no T-Lisp loop that reads keys. Its command loop is the key loop of the client plus the key handler of the daemon: the client sends a key, the daemon runs `handleKey`, the client shows the state. The second loop is this loop, run again, for the debugger mode:

1. A key press stops a command. The request of that key press gets one answer: the debugger state. The daemon copies the state to the frame, and the client shows the stack buffer. The program stays paused.
2. Each next key from that client is a normal `keypress` request. The daemon handles it while the paused evaluation waits (section 3.4: there is no single request loop). The handler loads the state of the frame into the editor (`editing.ts:240`). The mode is now the debugger mode, so `handleKey` sends the key to the debugger's bindings. Those bindings are T-Lisp. After the key, the daemon copies the state back to the frame (`editing.ts:252`), and the client shows it.
3. `Continue` is a T-Lisp command. It does not wait for the program that it resumes. Its request answers once, when the change is made, and the resumed evaluation is put at the end of the queue. Section 5.5 has the five steps. Today the end of a key request runs after `handleKey` (`editing.ts:241-255`). That end is replaced for `Continue`. Section 5.4 has the whole sequence, and section 5.6 says how each request ends.

**The request that paused is finished at the pause.** The request of item 1 waits for the first of two things: the end of `handleKey`, or a pause in that frame. At a pause it copies the editor state to the frame, answers once, and ends. It has no later part: no second answer, no later copy to the frame, no later restore of the active frame. Today all of that runs after `await handleKey` (`editing.ts:241-255`). A late copy would overwrite the state that `Continue` publishes. From the pause on, the suspended evaluation belongs to the daemon and to no request.

**Publish at the pause.** Today the daemon copies the state to the frame, and answers the key, only when `handleKey` ends (`editing.ts:241-253`). Without a change, a pause would be invisible to the TUI client: it would not show the stack buffer, and after 30 s it would drop the key and show an error line (`remote-editor.ts:7`, `tui-client.ts:314-315`). The single-process editor is different. Its frontend can draw while `handleKey` runs, because each update of the editor calls the listeners of the state change (section 3.5, `assam.ts:122-126`). So the pause function announces the new state once, with the call that `handleKey` makes at its end (`notifyStateChange`, `editor.ts:2702`). Then:

- In the daemon, the `keypress` handler answers at that moment (item 1).
- In the single-process editor, the local owner takes the place of a frame. The frontend listens for the announcement (`src/main.ts:240`) and draws. Keys keep arriving (`assam.ts:122`). There is no request and no timeout here.

**No key behind a paused request.** Two requests that arrive in one piece of data are handled one after the other (the loop at `server.ts:1161-1281`). A paused request ends when it is answered. So a later request never waits for a paused one.

**No owner, no stop.** A stop needs an owner that can send keys: a frame of the daemon, or the local owner of the single-process editor. An evaluation without an owner does not stop. This is `tmax -e`, a tool that sends `eval`, and a callback that starts on its own (a process filter, a sentinel). Section 5.6 has the contract of each. An error there makes a report (section 5.8). A breakpoint there is not taken, and the status line says so when the program ends.

**The pause record.** The debugger never reads the live stack or the last-error slot while it is open. The pause function makes one record when the program stops. It has an ID. It holds the frames (name, kind, position of the call, arguments, and the active environment of each frame), the error with its line and its phase, the form that stopped, and the frame that owns the pause. The reason: other tabs can run code between two debugger keys, and the interpreter is shared (section 3.4).

**The variable of 5.2.** TypeScript sets the variable and clears it. The debugger's own T-Lisp does not have to remember it, so a mistake in that T-Lisp cannot let the debugger stop inside itself. The variable is set while: (a) a command of the debugger mode runs during a pause; (b) the interpreter evaluates a typed expression, a breakpoint condition or a log mark; (c) a report is built, and when it is published. Section 5.7 has the policy. The stop point looks at the variable first.

| What fails while the variable is set | What happens |
|---|---|
| A command of the debugger | The error is shown in the stack buffer and in `*Messages*`. The pause stays. Two in a row end the pause. |
| A typed expression | The error is shown under the eval line. The pause stays. |
| A breakpoint condition | The program stops at that breakpoint. The buffer shows the error of the condition. |
| A log mark | One line in `*Messages*` says that the mark failed and why. The program goes on. |
| The building of a report, or its publication | The inhibition is active (section 5.7). There is no second report and no pause. |

**How a pause ends.**

| The pause ends when | The program | The user sees |
|---|---|---|
| The user chooses 1 (continue) | The stopped expression gets the value. The resumed evaluation is put at the end of the queue and runs in slices of its own (section 5.5) | The buffer and the mode of before the pause |
| The user chooses 2 (return a value from the frame) | The frame under the cursor returns the value to its caller. The forms left in that frame and in the frames inside it do not run | The same |
| The user chooses 3 or presses `q` (top level) | The program is left with its error | The error on the status line, as without a debugger |
| The debugger gives up (two failed commands in a row) | The program is left with its error | The editor as it was before the pause. The error and the two failures in `*Messages*` |
| The debugger cannot run | The program gets its error back | The error on the status line |
| The client disconnects | The program is left with the error "left: the client disconnected". The pause record is dropped | Nothing. The frame is gone (`server.ts:1285-1293`) |

**The three guards of R8.**
1. The variable (5.2) keeps the debugger from stopping inside its own code.
2. The rule for a failed command is T-Lisp. When a command of the debugger mode fails, TypeScript calls `debugger-command-failed`. That T-Lisp shows the error in the stack buffer and counts the failures in a row. After two it calls the emergency-abort primitive. A command that succeeds starts the count again. A typed expression that fails is not counted, because a typing mistake must not end the program.
3. The emergency-abort primitive is TypeScript. It ends the pause, drops the pause record, puts the owner frame back to the mode and the buffer it had before the pause, and gives the program its error back. A second call does nothing. TypeScript also calls it itself when the T-Lisp of the debugger cannot run: when `debugger-enter` fails, or when `debugger-command-failed` fails. Then it writes the failure to `*Messages*`.

R8 covers these failures and no others: the entry of the debugger, a command of the debugger, a typed expression, a breakpoint condition, a log mark, the failure handler itself, the building of a report, and its publication (section 5.7). It does not promise a recovery from a damaged interpreter or a damaged editor.

In every case the work that the program has done stays done. T-Lisp has no cleanup form: the special-form table has no `unwind-protect`, and `return-from` is the only early exit (`src/tlisp/evaluator/special-form-dispatch.ts:64-104`, `:92`).

### 5.4 Evaluation and report lifecycle across clients

One sequence shows who owns each piece of state. Client A starts an insertion command, the command enters a mode hook, the hook waits, it goes on, and it fails inside a shadowing `let`. Its report is published while client B works. Then a client asks a running program to stop. How each way of starting an evaluation begins and ends is in section 5.6.

**The terms.**

- *Owner.* A frame, a workspace and a layout tab. Section 5.5 has the whole definition. In the daemon a frame is made during the handshake of a client (`server.ts:1226`).
- *Evaluation.* One run of `executeAsync`. It has an ID. It owns an evaluation context: its stack, the variable of 5.2, the `condition-case` clauses that are open, the origin, the owner and its interrupt flag.
- *Frame of a call.* One call of a function in an evaluation. It has an ID inside its evaluation. It sits on the stack of its evaluation. It has its arguments and its *active environment*: the environment of the expression that runs in it now. A `let` makes a child environment and runs its body in it (`evaluator.ts:970`, `:1017`). When an expression of the frame enters the `let`, the active environment of the frame becomes the child. When the expression leaves it, also on an error and also on a nonlocal return, the frame takes back the environment it had before. When a frame waits for a call, the frame keeps its own active environment.
- *Lexical snapshot.* Data for display, captured when an error first leaves an expression. It holds no live object (section 5.11). It holds the stack of the evaluation and, for each frame, the bindings of its active environment at that moment. It is taken before any `let` gives back its earlier environment. For a name that several nested scopes bind, it holds the value of the innermost scope, and enough of the scope structure to show the other local variables. It does not change afterwards, and the report reads only the snapshot.
- *Location.* Three kinds, each with its own source identity (module, origin of the load, text). The *call location* is the call expression that entered a frame: `traceEnter` reads it from the expression that named the function (`src/tlisp/evaluator/function-calls.ts:110-116`). The *definition location* is where the function was defined. The *failure location* is the expression that failed. A position from one source is never shown with the identity of another.
- *Slice.* The time in which one evaluation has the editor. One slice runs at a time.
- *Request.* One JSON-RPC request of a client. It has exactly one answer.
- *Callback identity.* A callback that belongs to an evaluation (the thunk of `make-promise`, the continuation of `promise-then`) runs under the ID of that evaluation and on its stack. A callback that starts on its own is a new evaluation, with a new ID and a new stack (section 5.6).
- *Report and report buffer.* Each owner has one open report, and one buffer for it, named `*Backtrace:<owner-id>*`. The ID names the owner of section 5.5: a frame, a workspace and a layout tab. When a report opens, the layout of the owner is saved in the debugger record of the owner.

**The sequence.**
1. **Client A presses a key in insert mode.** Today the handler inserts the character on the sync evaluator (`src/editor/handlers/insert-handler.ts:86`). After Phase 2, step 1, it starts an evaluation E1 on the async evaluator, in the request of the key. E1 gets an ID. Its owner is the frame of A. The daemon loads that frame into the editor. This is a slice.
2. **The command enters a mode hook.** The inserted text turns on a major mode. The mode runs its activate hook. Today that hook runs on the sync evaluator (`src/editor/api/major-mode-ops.ts:275`). After step 1 it runs in E1, and each call of the hook is a frame on the stack of E1.
3. **The hook waits for a file.** A native builtin has an external part. Before the wait, the builtin publishes the state of the owner and releases the editor (the cooperative wait, section 5.6). The request of step 1 answers now, once, and ends. E1 is from now on owned by the daemon. It belongs to no request. Its frames stay on its own stack.
4. **Client B works during the wait.** Its requests are slices. Each one loads its own frame, runs, publishes and releases. It does not touch the stack of E1, and it does not touch the layout of the frame of A.
5. **The wait ends.** E1 takes a new slice when its turn comes. It loads the current state of its owner. That is what another slice published in the meantime, if that was the same frame, and never an older copy. Then the builtin does the part that changes state.
6. **The hook fails inside a shadowing `let`.** A parameter is shadowed by a nested `let`, and the body of the inner `let` is a name that is not defined. The error first leaves that expression. In that moment the evaluator makes the lexical snapshot of E1: the stack, and the bindings of each frame as they are now, with the inner value of the shadowed name. The frames then give back their earlier environments, as they always do. The report will read the snapshot, not the frames. The snapshot also records the call location of each frame, in the module of the hook, and the failure location, which can be in another module.
7. **The report is published (Phase 1).** The error reaches a boundary that reports it (section 5.8). The reporting runs inside a slice of E1, under the owner of E1. It writes the report of the frame of A into `*Backtrace:<frame-A>*` and publishes the frame. The slice ends. The frame of B is not changed. In Phase 2 the program stops here instead, at the failing expression, with the frames alive (the pause of section 5.3), and the same buffer shows the pause.
8. **The request is finished.** The request of step 1 ended at step 3. No later copy of a state is made for it. If the command had not waited, the request would answer once here, with the report.
9. **Client A disconnects.** If E1 still runs or is paused, it is left. Its pause record and its report are dropped. `*Backtrace:<frame-A>*` is closed and deleted. The frame of B is not changed. In the single-process editor the same happens when the editor shuts down, for the local owner.

**The sequence goes on: a client asks a running program to stop.**
10. **A long computation.** Client A starts a program that computes for a long time and has no external wait. It is an evaluation E3, owned by the frame of A. Its request has ended (step 3), and the program goes on in slices of its own.
11. **The stop key.** "Stop" in the TUI client means: pause the program that runs for this owner. It does not mean: end the program. The key is a request of A. The scheduler gives it a slice between two slices of E3. Its command is T-Lisp, `debugger-interrupt`. The command sends an interrupt request that names E3. If no evaluation runs for the owner, the command says so. If several run, the user chooses one. The request never names an evaluation of another owner.
12. **The interrupt is served.** E3 reaches its next yield point. It publishes the state of its owner, releases the editor, and gives the event loop one turn. Then it takes a slice again, loads the owner's state, and sees its interrupt flag. The program pauses at the next executable location, through the normal lifecycle of a pause. The flag is cleared when an evaluation ends or its owner goes away, so an interrupt never reaches a later evaluation.

Section 5.12 has the table that says who owns each piece of state, how long, and when it is loaded, published and put back.

Shared by all tabs: global T-Lisp variables and the buffers of a workspace, which are kept by name (`src/core/contracts/workspace.ts:84`, `:176`). A change that one tab makes is seen by the other tabs, in the order of the slices. Nothing is rolled back. For that reason a report buffer has the ID of its owner in its name. Two owners never write into one buffer.

**The scheduler.** Today requests overlap. A request changes the active frame, waits, and restores it (`editing.ts:238-255`), and two requests can interleave at their waits. That is not enough. A report must be written under the owner that caused the error, and a resumed program must run under its own owner at every moment.
The scheduler is a queue of slices. One slice runs at a time. A slice that begins an external wait or reaches a yield point publishes the state of its owner, releases the editor, and goes to the back of the queue. When it runs again, it loads the current state of its owner.

The single-process editor uses the same scheduler with its local owner: every local `handleKey` (`src/steep/assam.ts:122`) enters it as a slice. The scheduler comes in Phase 1 (section 6.4). Phase 2 uses it for the pauses.

**Selected-frame return.** Choice 2 makes one frame return a value before its time. Each live call has an ID inside its evaluation. The command does four things:
1. It evaluates the value in the active environment of the frame under the cursor.
2. It refuses the request if that frame is no longer live. Then the pause stays.
3. It resumes the suspended evaluator by throwing a signal that is not `FunctionReturn`: `DebuggerReturn`. The signal carries the ID of the evaluation, the ID of the selected call and the value. It is a signal of its own, because each function body consumes any `FunctionReturn` it sees (`evaluator.ts:1097`, `:1157`), and the native-call boundaries turn other exceptions into runtime errors (`:1782`, `:1886`).
4. Every boundary between the pause and the selected frame passes the signal on unchanged. Each frame that it passes gives back its active environment and leaves the stack in a `finally` before the signal goes on. The expressions left in those frames do not run. Only the boundary whose ID matches consumes the signal and returns the value as the result of that call.

**The windows of a frame.** Each frame owns its window list, its split tree and its current-window index. Section 5.12 has the rule, and today's facts (`src/core/contracts/workspace.ts:87`, `:178`, `src/server/server.ts:960-962`): so two frames in one workspace cannot have two layouts.

**Tabs (R9).** A pause is a waiting promise, not a blocked thread. Two owners can be paused at the same time, each with its own stack buffer. The owner of a pause, and what a pause parks, are in section 5.5. Section 5.12 gives the rule for each shared thing. Closing one debugger puts back the layout of its owner only.

**Several evaluations of one owner.** One owner can have several evaluations that wait for a file or a process. Section 5.7 says which work runs while one of them is paused.

### 5.5 Interactive owner and scheduler transitions

**The owner.** A frame identifies one attachment of a client (`src/core/contracts/workspace.ts:175-176`). A workspace owns the buffers that are shared. A layout tab identifies the context of the execution and of the debugger inside that workspace. An interactive owner is the tuple `(frame-id, workspace-id, layout-tab-id)`. The single-process editor puts its stable local attachment ID in the place of `frame-id`. The single-process editor has no frame. Its startup makes one stable local attachment, which belongs to the current workspace. That attachment can do what a frame can do: it owns evaluations, pauses and reports. It is never found through the active frame of the daemon.

- Each owner has its own live tab view: its windows, its split tree, its current window, its editing state, its saved debugger layout, its report and its pause record. The report buffer is named `*Backtrace:<owner-id>*`, and the ID names the tuple.
- An evaluation captures its owner when it is admitted, and it keeps that owner across waits, yields and switches of tab. Each slice loads the state of that owner and publishes to it. A publication to a tab that is not active changes the stored view of that tab. It does not select that tab.
- A pause parks the ordinary work that targets that owner only. A switch of tab, rendering and the cleanup of a life cycle stay admissible. A switch to another tab sends the later editing commands to that tab. A return to the paused tab shows its debugger. Global T-Lisp variables and the buffers of the workspace stay shared.
- The closing of a tab cleans up its owners. The disconnect of a frame cleans up every owner attached through that frame.
- **What exists and what is planned.** The frame for each client exists today. Layout tabs do not exist yet: a workspace has `tabs` with the note "reserved for future use" (`workspace.ts:91`). RFC-042 decides layout tabs inside a workspace (`docs/rfcs/RFC-042-agent-aware-workspaces.md:3`, `:32`, `:41`). That model is a prerequisite of the checks with tabs of one client (section 6.5). Until it exists, the tab of an owner is the one layout of its frame, and the checks with two clients stand in for it.

**The transitions.** One slice runs at a time. No execution holds a slice while it waits for queued work.

| Event | Slice held before | State published | Work made runnable | Slice held after | End of the request |
|---|---|---|---|---|---|
| A pause | the slice of the evaluation | the view of the owner, with the debugger | none of that owner: its ordinary work is parked. The work of other owners goes on | no. The slice is released | the request that ran the command answers once, with the state of the debugger |
| A switch of tab | the slice of the request of the switch | the view of the tab that is left | none. A paused tab stays paused, and its parked work stays parked | no | the request of the switch answers with the new tab |
| A yield, also under the inhibition of the debugger | the slice of the evaluation | the current state of the owner | the evaluation goes to the back of the queue | no | when the evaluation still ran inside a request, that request answers once here |
| `Continue` | the slice of the request of the `Continue` key | the view of the owner, with its saved layout put back | the parked work of the owner, in its order; then the resumed evaluation, at the end of the queue | no | the request of `Continue` answers once, with that state. It does not wait for the resumed evaluation |
| A cancellation or a disconnect | the slice of the evaluation that is cancelled, when it holds one | nothing new. The state stays as it is | none. The evaluations of the owner are left. Its parked work is dropped | no | no answer. A request that was pending gets none |

**`Continue`.** `Continue` does not wait for the program that it resumes.
1. Its primitive checks the ID of the pause and records one pending resume action. The command returns, and the paused evaluation keeps its wait.
2. When the command of the debugger has ended without an error, its slice makes the change. It puts back the saved view of the owner. It closes the pause. It makes the parked work of that owner runnable, in its order. It puts the resumed evaluation at the end of the queue. It publishes the state and releases the slice.
3. The request of the `Continue` key answers once, with that state. Today the handler of a key waits for `handleKey`, and then copies, publishes and restores (`src/server/rpc/handlers/editing.ts:241-255`). That end of the request is replaced for `Continue`. It does not run again when the resumed program has finished.
4. Only when the resumed evaluation gets a slice does the scheduler load the current state of its owner and end the wait of the pause with the recorded action. The evaluation runs under its own ID and its own owner. Its later pauses, yields, waits and its end are published by its own slices. They never answer the request of `Continue`, and they never finish it.
5. When the command of the debugger fails before the change is made, the pause stays open.

**Yield under the inhibition of the debugger.** The count of the yield budget and the check of a cancellation run on every visit of an expression, also while the inhibition is set. The reason: a loop of T-Lisp awaits its expressions (`evaluator.ts:2464`, `:2471`), and those awaits do not give the event loop a turn by themselves. Section 5.11 has the two steps of a visit: the scheduling runs always, and only the stops of the debugger wait for the variable of 5.2.

A typed expression runs as work of the debugger, attached to the pause that exists, with a token of cancellation of its own. When it is cancelled, that expression unwinds, and the original program stays paused. The cancellation of a disconnect and the emergency abort work also under the inhibition. An interrupt that aims at the original program does not stop the typed expression. A condition of a breakpoint and an expression of a log mark follow the same rules of yield and cancellation. Their state survives a yield.

**The interface of the scheduler (a proposal under design A).** Added in the regrade, round 5. This is a proposal to validate, and not an interface that exists today.
- `admit(owner, origin, operation)` makes an ID of the evaluation and a context that belongs to that evaluation, and it queues the first slice.
- One slice owns the shared editor at a time.
- Before a slice waits or yields, `publishAndRelease(context, reason)` saves the changes of the view and of the workspace of the owner, releases the ownership of the editor, and gives the control back to the scheduler.
- `resume(context)` queues the continuation. When it is admitted, it loads the latest state of its owner.
- A completion publishes once and resolves its request once.
- A pause publishes its view of the debugger and resolves the request that triggered it with that state. The evaluation stays owned by the scheduler. A continuation after that point cannot publish through the request that is completed.
- A cancellation or a disconnect removes the work that is queued and the records of that owner only.
- Every bridge that can wait uses this protocol: the requests that change state and the callbacks too. An ordinary `await` does not release and restore the ownership of the editor by itself.
- Today the handler of `eval` waits for the end of the evaluation (`src/server/rpc/handlers/editing.ts:152`), the handler of a key press restores the frame at its end (`:240`), the debug state owns one stack (`src/tlisp/debug-state.ts:23`), and the daemon handles the lines of one piece of data in a loop that takes them one after the other (`src/server/server.ts:1157`).

### 5.6 Entry points and completion contract

This section holds one contract for each way to start an evaluation. The phases in section 6 refer to this table and do not redefine it. A request has the origin `rpc` with its method name. It is not an interactive command, also when it names a frame. A target frame says whose state is owned. It does not by itself allow an interactive pause.

| Entry | Origin and target | Into the scheduler | Completion | Result or error | May pause | When the client goes away |
|---|---|---|---|---|---|---|
| A key press with a frame, in the daemon | `command`. The frame of the request and its workspace | a slice at the start of the request | first: at the first of these: the end of the command, a pause, an external wait, a yield point. Final: the end of the evaluation | one answer, with the state of the owner, published before the answer. A later result or error goes the normal way: the status line, the report, or the state of the owner. Never a second answer | yes | the frame is deleted. Its evaluation is left, and its pause record, its report and its buffer are dropped |
| A key press in the single-process editor | `command`. The local owner and the current workspace | the same scheduler, with the local owner | first and final: the same as above | no request. Each publication changes the local editor and calls its state-change notification. The frontend draws from that notification | yes | at shutdown: the suspended evaluations are aborted, and the pause, the report and the buffer are dropped |
| An `eval` request | `eval`. The frame it names, or none. Never interactive | a slice. The request stays pending through waits and yields | first and final: the end of the evaluation | its value or its error, exactly once | no | the evaluation is cancelled, or its delivery is abandoned. No later answer is sent |
| `insert` | `rpc`, with the method. The frame and the workspace it names, or a workspace that is not interactive | a slice, before any activation or synchronization of a frame | first and final: one final answer, and no early answer | a T-Lisp error keeps its diagnostic, updates the latest diagnostic, and goes back to the caller. No report buffer opens | no | by the general rule below |
| `open` | `rpc`, with the method. The same targets | a slice. The editor is released during the read of the file | first and final: one final answer | the answer of the method. After the read, the handler takes a slice again and loads the current state of the target. Only then does it make the buffer and activate the mode. The hooks of the mode inherit this execution context | no | by the general rule below |
| Another method that changes state: `save-file`, the commands that change state (`kill-buffer`, `save-buffer`), the workspace operations, the life cycle of a frame | `rpc`, with the method. The frame or the workspace it names | the state is read and changed inside slices. An external wait releases the editor, and the continuation takes a slice again | first and final: the answer of the method | the answer of that method, with its shape unchanged | no | by the general rule below |
| An independent callback: a process filter, a sentinel, or another one that the audit finds | `callback`. No interactive owner. The session and the workspace of the editor that started it | a scheduled callback entry. It makes a new evaluation, with a new ID and a new stack | first and final: the end of the callback | an error that is returned and an error that is rejected are each reported once: the latest diagnostic and `*Messages*`. No buffer, no pause | no | each callback ends by itself. The next filter waits until the one before it has settled |

**How a request ends, by origin.**

- The first completion of a key press comes at the first of four moments (the table). The fourth moment, the yield point, comes in Phase 2, when the yield is introduced. Until then there are three.
- **Time limits.** The TUI client drops a request after 30 s (`src/editor/remote-editor.ts:7`). That is right for a key press, because the key answers at its first pause, wait or yield. The client of `eval` has a timeout of its own (`sendRequest(…, timeoutMs)`, 30 s by default, `src/client/rpc-client.ts:87`, `:107-112`). Phase 2 sets it apart, so that a long evaluation is not dropped. Today the `eval` handler waits for the value before it answers (`editing.ts:152`).
- **Dispatch.** A pending `eval` request must not hold back the requests that come after it in the same piece of data. The daemon starts each request on its own and sends one answer for each request ID. The slices of the scheduler still give the editor to one evaluation at a time.

**The cooperative wait.** The waits are not in one place (section 3.4). The evaluator waits for a native async function directly (`evaluator.ts:1877-1878`). A builtin can wait inside itself (`src/tlisp/stdlib.ts:380-392`, `server.ts:1032-1075`), or return a T-Lisp promise without an `await`. The evaluator opens a promise at its own boundaries (`evaluator.ts:1895`, `:1902`, and six more: the table below). A gate in one place is not enough.
The contract: every native operation that starts external work puts the cooperative wait of the evaluation context around that work.

The wait does three things.

   - It publishes the state of the owner and releases the editor.
   - It waits.
   - It takes a slice and loads the current state of the owner.

Only after that does the implementation go on and change the interpreter, the editor, the frame or the workspace. The same holds when the promise is opened at a boundary of the evaluator: both when the promise is fulfilled and when it is rejected, the evaluation takes its slice again before anything is read or changed.

A rejection keeps the error that the operation has today. A continuation of a promise enters through a scheduled invocation, under the ID of its evaluation. The cooperative wait comes in Phase 1.

**Publication.** To load an owner, to build a view of the debugger, and to put back another owner are three steps of one transaction of publication. The notifications of the state change are held during the transaction. When the complete state of the owner is installed, one notification is sent, for the owner that is meant to be visible. A request to draw, the timer of the terminal mode included, reads the last state that was published, and never the model of the editor in between. So the state that is published is a copy, and a draw reads that copy. When an error occurs, the guard on the notifications is released, and the state that was restored, which is consistent, is published.

**The yield point.** A program without an external wait never gives the event loop a turn. Its awaits are on promises that are already resolved, and those do not let a request of another client in. So the evaluation yields by itself. After each 1,000 evaluated expressions it publishes the state of its owner, releases the editor, and gives the event loop one turn. Then it takes a slice, loads the owner's state, and checks its interrupt flag. The number 1,000 is the first value. It can be changed inside the tests. The time of one key press is measured with it (section 6.6). The yield point comes in Phase 2. Code that runs sync, and the loading of a module, cannot be interrupted until it returns.

**The audit.** The audit has three parts. First, every native operation that starts external work. The search must find the functions with an `await` and the functions that return a T-Lisp promise. Second, every boundary of the evaluator that opens a promise on its own. Today the search finds these:

| Native operation | Where | External part | Part that changes state |
|---|---|---|---|
| `promise-value` | `stdlib.ts:380-392` | the promise (`:391`) | none. The value goes back to the evaluator |
| `workspace-list`, `workspace-save` | `server.ts:1053`, `:1060` | read or write of the workspace file | the value that goes back. No change of the editor |
| `workspace-new`, `-switch`, `-load`, `-kill`, `-rename`, `-move-window` | `server.ts:1054-1075` | read or write of the workspace file | what the handler changes in the workspaces |
| `read-dir` | `src/editor/api/file-ops.ts:540-567` | the attributes of each entry (`:564`, `:567`) | the list of entries. No change of the editor |
| `write-file-content` | `file-ops.ts:98` | the write of the file. The function returns a T-Lisp promise in async mode and has no `await` | nil. A failure is an error (`:99`) |
| `append-file` | `file-ops.ts:140` | the append to the file. A T-Lisp promise in async mode | nil, or an error (`:141`) |
| `read-file-content` | `file-ops.ts:174` | the read of the file. A T-Lisp promise in async mode | the text, or nil (`:184`) |
| `file-exists-p`, `file-modtime` | `file-ops.ts:217`, `:239` | the check of the file. A T-Lisp promise in async mode | the value. `file-modtime` gives nil when the file is not there (`:241`) |

| Opening | Where |
|---|---|
| the final result of `evalAsync` | `evaluator.ts:369` |
| the value of a binding of `let` | `evaluator.ts:1009` |
| an argument of a function | `evaluator.ts:1846` |
| the result of a builtin inside `Either.right` | `evaluator.ts:1895` |
| the direct result of a builtin | `evaluator.ts:1902` |
| the test of a `while` | `evaluator.ts:2466` |
| an expression of `progn` that is not the last | `evaluator.ts:2589` |
| the last expression of `progn` | `evaluator.ts:2602` |

**What every opening does.** The rule holds for each of the eight, and for each one that the conversion adds. Before a promise of T-Lisp is opened, four things are retained: the expression that made the promise, its location in the source, its active lexical environment, and the ID of the evaluation. The slice is released while the opening waits. When the promise is fulfilled or rejected, the slice of the evaluation is taken again, and its owner is loaded, before anything looks at or changes the interpreter or the editor. On a rejection, the location of the expression that was retained is attached to the error, and its active bindings are captured before the unwinding. The policy for a caught error and for a pause of the debugger is applied there. The original rejection is kept. When the error already has a location of the failure that is more specific, that one is kept, and it is not replaced by the location of the expression around it. The case of `progn` shows why the opening must be instrumented, and not only the visit: the visit of an expression inside `progn` returns at `evaluator.ts:2580`, and the promise can reject only when it is opened at `:2589` or at `:2602`.

Two rules of today stay as they are. A read that fails returns nil (`file-ops.ts:184`, `:195`, `:197`). A write that fails is an error. The search also finds `src/editor/api/macro-persistence.ts` (`:56`, `:99`), which saves and loads macros, and the process that `comint-run` starts, which runs on after the builtin returns and waits there (`src/editor/api/comint-ops.ts:85-86`, `:183`). Its callbacks are new evaluations. The audit decides for each native operation that it finds whether an evaluation can wait for it, and a test pins each one to this table.

**Blocking native calls.** The third part of the audit is every native call that blocks the event loop while it runs: a subprocess that waits, a file operation, and any other call of the kind that an evaluation can reach. For each one the audit records whether an evaluation can reach it, its replacement or its boundary, its semantics and its test. Today the search finds these:

| Native call | Where | What blocks | The path of each mode |
|---|---|---|---|
| `shell-command` of the editor | `src/editor/tlisp-api.ts:1492` | a subprocess that runs to its end, with a timeout of 30 s | sync: it waits where it is called |
| `shell-exec-argv` of the editor | `tlisp-api.ts:1531` | a subprocess that runs to its end, with a timeout of 30 s | sync |
| `shell-command` of the standalone interpreter | `src/tlisp/sys-ops.ts:82` | a subprocess that runs to its end | sync |
| `read-file-content` | `src/editor/api/file-ops.ts:188` | the read of the file | in sync mode it blocks (`:188`). In async mode it returns a promise (`:173`) and does not block |

- A call that blocks stops all the work of the event loop until it returns: no key of the debugger, no request of another client. The yields of expressions cannot interrupt it.
- For an evaluation that the scheduler manages, the operations on subprocesses and on files are made suspendable. Each one keeps its return, its error, its timeout and its semantics for a promise of the language.
- A call that stays a boundary is listed with its limit of responsiveness. Section 5.14 has the contract at that boundary, and 7.4 names the limit in the claim of coverage.

**The audit of the callbacks.** The callbacks that start on their own do not go through the async evaluator today. A process filter calls the sync `evalTlisp` (`src/editor/tlisp-api.ts:1812`), and so does a sentinel (`:1895`). That binding calls the sync `execute` (`editor.ts:557-559`). Phase 1 gives each of them a scheduled callback entry, as the table says. The functional runtime of the editor is on the list too: it starts T-Lisp in both ways: sync through its `EvalTlisp` command (`src/editor/functional/cmd.ts:68-69`, `editor.ts:3402-3404`) and async through `EvalTlispAsync` (`cmd.ts:75-77`, `editor.ts:3409-3411`). A callback that returns an error and a callback that rejects are each reported once. A callback does not open a buffer and does not pause. The view that a callback works in is in section 5.14. The order of the filters is kept: the next filter waits until the one before it has settled.

**The unwinding rule of a selected-frame return.** Section 5.4 has the rule. It belongs with the contracts of this section too: the signal `DebuggerReturn` is passed on by every boundary, and only the call whose ID it carries consumes it.

### 5.7 Execution admission and boundary policy

This section says what may enter the scheduler, what waits while a pause is open, and what happens to an error at a boundary. Sections 5.4, 5.8, 5.11, 5.12 and 7 use these tables and do not restate them.

**Entry admission.** Section 5.6 has the one table of the entries. These rules hold for all of them. The handlers of the RPC methods that change the state of the editor, of a frame or of a workspace also enter the scheduler, whether or not they evaluate T-Lisp.

- A workspace override targets that workspace. It does not borrow the interactive ownership of another frame.
- After a wait, an execution loads the current state of its target. It does not put back a copy that was taken before the wait.
- When the target frame goes away, the rest of its changes is cancelled, and nothing is delivered to a requester that has gone.
- The list of the methods to cover is the inventory of the router (`src/server/rpc/router.ts:335`). The classes of synchronization there are not guarantees of the scheduler.
- `open` keeps its behavior of today for a file that cannot be read: the buffer gets empty content (`src/server/rpc/handlers/editing.ts:95-97`).
- Today `insert` calls the sync `execute` directly (`editing.ts:204`). `open` waits for the file (`:94`), changes the editor (`:106`) and activates a mode (`:125`), whose hook runs T-Lisp (`src/editor/api/major-mode-ops.ts:275`).

**Owner admission.** Several evaluations of one owner can be outstanding across external waits. The owner has one pause record and one saved layout. So, while a pause of that owner is open:

| Work | While a pause of the owner is open |
|---|---|
| An ordinary slice of that owner: a new command, a request that changes state, the continuation of an evaluation whose wait has ended | parked, in the order of the scheduler |
| A debugger command, a typed expression, the inspection of a frame, rendering, the cleanup of a life cycle | runs. It uses the debugger context explicitly, and it does not wait behind the evaluation it controls |
| Work of another owner | runs as usual |

- The first pause saves the layout of the owner once. A parked continuation cannot enter a second pause, and it cannot change the windows of the debugger.
- When the pause ends, the saved layout is put back, and the parked work is released in the order of the scheduler. A resumed evaluation takes its place in that order.
- When another evaluation pauses later, it saves the layout of the execution as it is then, and never the layout of the debugger that closed.
- There is at most one active pause for each owner. The evaluations keep their continuations. The owner is the tuple of section 5.5, and section 5.5 has the transitions.

**Boundary policy.** An error that reaches a boundary meets one of these policies. Control outcomes are apart: quit, a cancellation and `DebuggerReturn` pass through every boundary with the normal cleanup, and no boundary turns them into a warning, into a report or into a value.

| Boundary | Policy | What happens |
|---|---|---|
| `condition-case`, for an error that one of its clauses matches | consumed | the handler runs. No pause, no report |
| `assert-error`, for an error of its operand | consumed | true. No pause, no report |
| `editor-eval-tlisp`, for an error of the code it evaluates | consumed as data | the builtin returns a hashmap with `ok` false and the message, as today (`src/editor/api/eval-ops.ts:121-132`; a thrown value is converted at `:107-118`). The latest diagnostic is updated. No report buffer opens by itself. A breakpoint, a step and an interrupt still work on that code |
| One invocation of a hook in `run-hooks` | reported, then consumed | the failure is reported once at the boundary of the hook. Then the next hook runs, and `run-hooks` keeps its successful result, as today (`src/editor/api/hook-ops.ts:50-69`, `:172-182`). An automatic pause is taken only when the origin is interactive and no nearer boundary consumes the error |
| Any other error that reaches a boundary that reports | goes on to the report | a report. In Phase 2 a pause, when no boundary consumes the error |
| Everything inside the debugger: a command of the debugger, a typed expression, a condition, a log mark, the building of a report, its publication | debugger-inhibited | no second report, no pause, no replacement of the original diagnostic, no recursive call of the reporting hook |

- The boundaries are looked at in propagation order. A hook boundary reports the failure of its hook before an outer `condition-case` can receive it. A handler inside the hook consumes the error first, and then there is no report.
- Nested evaluation through a hook or through `editor-eval-tlisp` inherits the origin, the owner and the execution context of the current evaluation. It does not start an unrelated evaluation of the top level.
- Every native consumer tells an error from a control outcome before it logs, converts or catches.

**Debugger inhibition.** The inhibition covers the building of a report, `debugger-on-error`, `debugger-enter`, the changes of the report buffer, the publication of a frame, and the listeners of the state change that this publication calls. TypeScript sets it before it calls T-Lisp, and puts it back in a `finally`. It holds for the current reporting or publication, and never for other evaluations.

   - While it holds, a failure cannot open another report or a pause, cannot replace the original diagnostic, and cannot call the reporting hook again.
   - When the building of a report or the publication of a frame fails and a pause is open, the emergency abort ends the pause. Without a pause, the saved layout is put back. The original error and the failure of the debugger go to a guarded path: the log and the status line.
   - A listener of a frontend stays isolated as today. Its exception is caught (`src/editor/editor.ts:3320-3323`), and it neither ends the pause nor starts another debugger. That catch does not keep a listener from starting T-Lisp that reports an error again. For that reason the inhibition covers the listener too.

The cleanup and the end of a request do not depend on a successful notification.

### 5.8 Which errors open the debugger

**An error that T-Lisp handles never opens it.** T-Lisp handles an error when a `condition-case` catches it. The rule of the interpreter stays what it is today: only the condition names `error` and `t` match, and they match every error (`evaluator.ts:2359`). The debugger does not change that rule.

**A control outcome never opens it.** Quit, a nonlocal return, `DebuggerReturn`, the abort of the debugger and a cancellation are not errors (section 5.11). With debugging on, `q` quits the editor as it does without a debugger. No report opens and nothing pauses.

**Phase 1: after the error.** `condition-case` runs on the sync evaluator today (section 3.2). It tries its handler after the body has returned an error (`evaluator.ts:2311`, `:2317`). A caught error does not arrive at a boundary as an error, so it makes no report.

**Phase 2: at the error.** The debugger stops before any frame is gone, at the failing expression, when no open boundary consumes the error. It cannot wait for the handler of a `condition-case`, because by then the frames are gone. So from Phase 2 on, the body of a `condition-case` runs on the async evaluator, and the evaluation context holds its open clauses. A clause that does not match does not keep the debugger away. `assert-error` consumes the error of its operand (`evaluator.ts:2256-2268`). Section 5.11 has the rule for all the boundaries that consume an error, and section 5.7 has the policy of each boundary.

**One reporting function.** Three kinds of place in TypeScript receive an uncaught error today, and each one handles it in its own way:

- the command boundary, `reportCommandError` (`editor.ts:2554-2562`): the status line and `*Messages*`;
- the `eval` request of the daemon (`editing.ts:157-169`): the diagnostic goes back to the caller;
- a callback. A process filter and a sentinel call the sync `evalTlisp` and look at its result themselves (`tlisp-api.ts:1812-1822`, `:1895`). A rejected filter is written to the program log.

Phase 1 gives the three kinds of place one function. It receives the error, the lexical snapshot, the origin (`command`, `eval` or `callback`) and the owner when there is one. The evaluation context carries the origin and the owner from the start of the evaluation, so a callback is not taken for a command. Each place calls the function once, after its own handling. A returned error and a rejected error are both reported, each once. The native boundaries that consume an error have a policy of their own: the hooks of `run-hooks`, and `editor-eval-tlisp`. Section 5.7 has the table.

| Origin | The latest diagnostic, for `--backtrace` | The report of the owner | `debugger-on-error` |
|---|---|---|---|
| A command, with an owner | updated | updated | called. It opens the buffer |
| A callback | updated | not replaced | not called. The error goes to `*Messages*` |
| An `eval` request | updated | not replaced | not called. The diagnostic goes back to the caller |

**Who owns the rule of the report.** TypeScript passes the diagnostic, the snapshot and the owner to `debugger-on-error`, and it keeps the facts that the rule needs. T-Lisp owns the rule: the identity of a report, the comparison with the last report, the count of repeats, the suppression, and whether the buffer opens. `debugger-on-error` is a T-Lisp hook. The hook is not run as a command. An error in the hook is caught where the hook is called. It is written to `*Messages*`, and the hook is not called again for that error.

**One report for one error, in one owner.** Each owner has one open report, with its own count of repeats, and one buffer for it: `*Backtrace:<owner-id>*`. Two owners never share a report or a buffer, although they share the buffers of their workspace. The buffer is made at the first report of the owner. Phase 2 uses the same buffer for a pause. A report has an identity with three parts: the error code, the message, and the failure location. An error without a failure location has the part "no position". It is a part of its own: two errors without a position are the same error only when code and message are equal. The rule for a key that fails on every press:

- The first time, the buffer opens in a window of the owner that ran the command.
- The same error again, while that window is open: the buffer stays as it is and the cursor does not move. The first line counts: "seen 12 times".
- `q` closes the window and puts back the layout that the owner had before. The report and the buffer stay.
- After `q`, the same error shows the status line only, with the count. A different error puts its report in the same buffer and opens the window again.
- `M-x debugger-last-error` opens the latest report of the owner in that buffer.
- When the owner goes away, its report and its buffer are deleted with it. In the single-process editor that is the shutdown.

**Which errors open the buffer by itself (section 6.4, limit (f)).** The first bullet above holds for an error in code that is not the editor's own: a user frame or an unknown frame on the stack, or a failure in a user root or in an evaluated string. The errors of the editor's own code, its refusals and the defects of its modules, do not open the buffer by themselves. The report is kept for `debugger-last-error`. This rule was added when the code was reviewed, and the user has not decided on it.

### 5.9 TypeScript and T-Lisp: who does what

The rule of the project: TypeScript provides facts and primitives, and T-Lisp owns the editor logic (`src/editor/CLAUDE.md:7`, `src/tlisp/CLAUDE.md:5`).

| TypeScript provides: facts and primitives | T-Lisp owns: decisions |
|---|---|
| A stack for each evaluation. The saved stack for every error, with arguments, active environments and positions (Phase 1) | The stack buffer: its name, its mode, its rows, their order, what is folded |
| The reporting function and the call of the hook | When the buffer opens. The rule for a repeated error. `q`. The text of the status line |
| The async handlers of the forms and of the higher-order builtins (Phase 2, step 1) | |
| The stop points, the pause function, the pause record and the resume primitives (Phase 2) | The debugger mode and its keys. The numbered choices and what each one does. The eval line |
| The variable of 5.2. The emergency-abort primitive | The rule for a failed command: the count of two |
| The scheduler, the slices, the cooperative wait, the one answer of a request (Phase 1). The yield point and the interrupt flag (Phase 2) | |
| The source identity of each location. Two facts for each function: its definition location and whether it is a native builtin (Phase 1) | The classification of the rows: user, editor, builtin or unknown. Which frames are open and which are folded |
| The stop mark and the list of armed stops (Phase 3) | Breakpoints, conditions and log marks: the table and the commands. The step policy |
| The lines that carry a mark in the gutter (a display fact) | Which lines carry a mark |

Nothing in the TypeScript column decides what the user sees. Nothing in the T-Lisp column touches the socket or the control flow of the evaluator.

### 5.10 The lessons of section 4.3 in this design

| Section 4.3 says | The design |
|---|---|
| Values are hard to read (Rust, OCaml, Emacs) | R1: a short form for every value, one key for one more level |
| The stack is hard to read (Emacs: one long line per frame) | One row for each frame, with a fixed number of short columns |
| It does not stop when a crash happens (Clojure) | Phase 2 opens on the error, and the program is alive |
| Typing code at the pause is hard to find (SLIME) | R2: a visible eval line in the stack buffer |
| Breakpoints are weak or absent (Common Lisp, OCaml) | Phase 3: breakpoints on a name and on a line, with a condition |
| Stepping is awkward, or shows expanded code. Code stays instrumented (Emacs) | R7: the stop mark is in the interpreter. No function is rewritten. A step stops at a macro call and not in its implementation (section 5.13) |
| Fix the code and go on is limited (IntelliJ, Delve) | A redefine command of the debugger replaces a named function for the calls that come after it. A frame that is already running keeps its old function (section 5.13) |
| Going back does not undo side effects | Phase 4 keeps the warning of section 4.1: no tool undoes side effects |
| It is hard to set up (JavaScript, OCaml) | Nothing to set up. The buffer opens on an error |
| It slows the program | With no stop armed, the stop mark is one test per form. Phase 3 has a test for the time of one key press |
| The debugger breaks itself (Smalltalk) | R8: the variable, the T-Lisp rule for a failed command, the emergency abort, and the inhibition of the building and the publication of a report |

### 5.11 Expression visit and error propagation contract

One visit of one expression has one contract. Sections 5.4, 5.8 and 7 use it and do not redefine it.

**Where a visit begins.** Not every expression passes `evalAsync` (`evaluator.ts:348`). The chosen branch of an `if` (`:868`), the clause of a `cond` (`:1335`, `:1344`), a macro expansion (`:1831`) and the body of a `progn` (`:2580`) go straight to the internal expression evaluator. Measured: `(if t 'a 'b) (cond (nil 'x) (t 'y)) (progn 'p 'q)` makes 6 calls of `evalAsync` and 10 of `evalInternalAsync`. So the boundary of a visit is the internal one: `evalInternalAsync` (`evaluator.ts:409`) on the async path, and `evalInternal` (`:383`) on the sync path. Every visit enters it once, with its environment and its tail-position flag. A wrapper and the trampoline make no second visit for one expression, and they do not resolve a tail call only to run the instrumentation.

**One visit.**
1. **Enter.** The visit gets the expression, its environment and the tail flag. It also gets a *provenance*: whether it comes from a macro expansion, and from which macro call.
2. **Update the frame.** When the expression opens a scope, the active environment of the frame becomes the child environment while the body runs.
3. **Schedule and check the cancellation.** On the async path, on every visit, also while the inhibition of the debugger is set: count the yield budget, and look for a cancellation. At the limit of the budget, the evaluation yields (the yield point of section 5.6). A yield makes no pause and closes no pause.
4. **Check the stops of the debugger.** On the async path only, and only when the variable of 5.2 is not set: is a breakpoint armed for this location, is a step waiting, is the interrupt flag set. When one of them says yes, the program pauses here (section 5.3), and the pause holds the visit open. The inhibition suppresses the stops of the debugger. It does not suppress the scheduling and the cancellation.
5. **Evaluate.** An atom gives its value. A `quasiquote` runs its async traversal (section 6.5, step 1). A macro call is expanded on the async path, and the expansion is evaluated under the provenance of the macro call (below). A call enters a new frame.
6. **An error is made.** At the first boundary that sees the error, the failure snapshot is taken (Phase 1). It is immutable, it is captured up to the limits of section 6.4, and it is taken before any environment is given back and before any frame leaves the stack. The rule is in section 6.4. Then the error is compared with the boundaries that consume errors (below). One of them will consume it: the error goes on, and nothing stops. None will: the program pauses at this expression (Phase 2).
7. **Exit, on every path.** A visit gives back any active environment it changed, and it ends. It never pops the frame of a call because an expression ended. A call boundary pushes one frame after its arguments are evaluated, and pops that same frame exactly once when the call returns, fails or unwinds. A nested visit can end while the frame of the call around it is still live. A pause that is abandoned takes the same exit.

**Control outcomes are not failures.** Quit, a normal nonlocal return, `DebuggerReturn`, the abort of the debugger and a cancellation are control outcomes. They pass through the boundaries of expressions and calls with the normal cleanup. They do not make or replace a failure snapshot, a diagnostic or a report, and nothing pauses on them. Quit becomes a typed control outcome in the evaluator and at the command boundary. Today it is an error whose message is `EDITOR_QUIT_SIGNAL`: `editor-quit` returns it (`src/editor/api/bindings-ops.ts:59`), the `q` of the command line returns it (`:77`), and the command boundary knows it by its message after the evaluation (`src/editor/editor.ts:2534`, `:2540`). Phase 1 changes the producers and the consumers to the typed outcome. An ordinary error of the user whose text is `EDITOR_QUIT_SIGNAL` stays an error.

**Errors that a form consumes.** A `condition-case` registers its matching clauses while its body runs. `assert-error` consumes the error of its operand and returns true. When the operand succeeds, it makes a new error of its own (`evaluator.ts:2256-2268`).
So the evaluation context holds *active boundaries that consume errors*, not only clauses. While the operand of `assert-error` runs, a boundary is registered that consumes any error of the operand.

Before a pause, the stop point checks the active boundaries in propagation order. It suppresses the pause when one of them will consume the error. A boundary is removed before its handler runs, and before it makes its own error.

So an error from a handler, and the error of an `assert-error` whose operand succeeded, are checked against the boundaries outside them, and can pause. Phase 2 audits every other form that consumes an error on purpose, and registers it (section 6.5, step 1). A boundary that consumes errors does not consume a control outcome.

**The provenance of a macro expansion.** A quote returns the expression itself (`evaluator.ts:822`), and an expansion returns what the macro made (`src/tlisp/evaluator/function-calls.ts:79`). Syntax from the definition of the macro can keep a position in the file of that definition. That position must not become a place where the program stops. So the execution keeps a provenance apart from the source positions:

- The evaluation of an expansion is marked as coming from its macro call, also for a nested expansion.
- A line breakpoint and a step do not stop in the machinery of an expansion or in syntax that the expansion made. The macro call is the place where a step stops.
- The original positions and source identities stay on the syntax, for the diagnostics. A failure inside the expansion keeps its real failure location.
- Syntax of an argument that the macro carries into the expansion keeps the provenance of the call site.
- When the expansion calls an ordinary function, a step may stop in the body of that function.
- No shared syntax object is changed to mark an expansion.

**The snapshot is data.** The lexical snapshot is made for display. It holds no live object, because a live value can change after the capture: `keymap-mutable-set!` changes a hashmap in place (`src/tlisp/stdlib.ts:1250`). At the capture, the arguments and the bound values become an immutable representation that cannot be evaluated:

- A scalar is copied. A list and a hashmap are captured recursively.
- A value that is reached twice, and a cycle, gets an ID inside the snapshot and a back-reference to it.
- A function, a promise and another opaque value are represented by their type and by a description made at the capture. No live object is kept to be shown later.
- The scope structure and the shadowing are preserved.

The report renders only this representation. The eval line of Phase 2 uses the live environment of the paused frame. That is a different thing.

**Read errors are before any visit.** An error of the reader is made before there is an expression to visit. It is a requirement of Phase 1 on its own (section 6.4, item 8).

**A promise that rejects.** The visit of an expression is not the only place where the snapshot is taken. A promise of T-Lisp is opened at the boundaries of section 5.6, and a promise can reject only there. So, at each opening: the expression that made the promise, its location, its active environment and the ID of the evaluation are retained before the opening. On a rejection, the location and the active bindings are captured before the unwinding. A location of the failure that is more specific is kept. The rule is in section 5.6. The case of `progn` shows why the opening must be instrumented, and not only the visit.

### 5.12 Ownership and execution boundaries

Two tables hold who owns each piece of state, and how each boundary ends. The phases in section 6 use them and do not infer them again.

**State ownership.**

| State | Owner | Life | Loaded | Published | Put back, or discarded |
|---|---|---|---|---|---|
| Evaluation context: the stack, the variable of 5.2, the open `condition-case` clauses, the origin, the owner, the interrupt flag | one evaluation, with an ID | made by each `executeAsync` call (`src/tlisp/interpreter.ts:248`; the type is `src/tlisp/types.ts:86-89`). Dropped when the evaluation ends | nothing. It is made with the evaluation | nothing | nothing |
| The call stack and the visits of an evaluation. Each frame of a call has its arguments and its active environment | the evaluation, with its ID | from the call to the return of the function. A frame is live, and it changes while the frame runs. All is gone when the evaluation ends | by each call | never to another evaluation | each frame leaves the stack once, when its call returns, fails or unwinds |
| The failure snapshot, the lexical snapshot | the error | made at the first boundary that sees the failure, when the error first leaves an expression. It does not change. Dropped with the error | at that boundary | to the report, once | never changed |
| The locations: call, definition, failure. Each has its own source identity | the error | kept in the snapshot and in the report | with the snapshot | with the report | with the error |
| The pause record: the frames, the active environments, the error, the expression, the owner. There is at most one active pause for each owner | one pause, with an ID | made at the pause. Dropped when the pause ends or the owner goes away | at the pause | with each slice of the owner | when the pause ends |
| The debugger record of an owner: the saved layout, the report and its count of repeats | the owner | from the error to the moment another error of that owner replaces it, or the owner goes away | made when a report opens or a pause begins | with each slice of the owner | the layout is put back when the report closes. All of it is discarded when the owner goes away |
| The report buffer `*Backtrace:<owner-id>*` | the owner | made at the first report of that owner. Deleted when the owner goes away | at the first report | with each change of the report | deleted when the owner goes away |
| The windows of a frame: the window list, the split tree, the current window | the frame. For the single-process editor: the local owner | as long as the owner exists | when a frame attaches to the workspace, its windows start from the saved layout of that workspace. Each slice loads them from the frame | each slice publishes them to the frame | put back when the window of a report closes, from the debugger record of the owner. Discarded when the owner goes away |
| The rest of the state of a frame: mode, current buffer, cursor | the frame | as long as the frame exists | each slice loads it at its start | each slice publishes it at its end | nothing |
| The active frame and its workspace | the slice that runs | the length of the slice. Never held across a wait | taken when a slice starts | with the slice | released when the slice ends, waits or yields |
| The saved layout of a workspace | the workspace | as long as the workspace exists | when a frame attaches to the workspace, the windows of the frame start from this layout | when the workspace is saved: one snapshot of a layout | never put over the live windows of another frame |
| The buffers of a workspace | the workspace. Its frames share them (`src/core/contracts/workspace.ts:84`) | as long as the workspace exists | with the workspace | at the end of each slice that changed them | kept. The report buffer of an owner is deleted when the owner goes away |
| A suspended evaluation | the daemon, or the single-process editor | from the pause or the external wait to the end of the evaluation. It belongs to no request | nothing | by its own slices | nothing |

**The windows of a frame.** Today the workspace owns the window list and the split tree (`workspace.ts:87`), and a frame owns neither (`:178`). The state that a client gets takes the windows of the workspace and one current-window index for all frames (`src/server/server.ts:960-962`). That is not enough for two reports in one workspace.

   - The decision: each frame owns its window list, its split tree and its current-window index.
   - When a frame attaches to a workspace, they start from the saved layout of that workspace.
   - The buffer objects stay shared by the workspace.
   - A slice loads the windows of its owner into the editor and publishes the changes back to that owner.
   - Rendering and the synchronization of a frame read the windows of that frame, also for the local owner.
   - The saving of a workspace records a snapshot of a layout.
   - It does not replace the layout of another frame that is live.
   - When a report opens, the layout of the owner is saved in the debugger record of the owner, and the report opens in the windows of that owner.
   - When the report closes, that layout is put back for that owner only.
   - When the owner goes away, its saved layout and its debugger state are discarded.

This comes in Phase 1. The table above says "frame" where it means the tab view of an owner of section 5.5: a frame, a workspace and a layout tab.

**Boundary outcomes.**

| Boundary | Begins | Ends | Can pause | A success | A failure | A control outcome |
|---|---|---|---|---|---|---|
| An expression visit | at the internal expression evaluator of its path (section 5.11) | when the expression has its value. It gives back the active environment it changed. It never pops the frame of a call | yes (Phase 2) | the value goes to the expression around it | the failure snapshot first, then the error goes on, or the program pauses | it passes with the normal cleanup. No snapshot |
| A function call | one frame is pushed, after the arguments are evaluated | that frame is popped exactly once | yes, at its entry (Phase 3) and in its body | the value goes to the caller | the snapshot is taken before the frame is popped, then the error goes on, or the program pauses | it passes. The frame is popped once |
| An inline `defmodule` that an async evaluation reaches | when the form is evaluated on the async path | after its last body form | yes. Breakpoints, steps and error pauses work in its body forms | as today: registration, exports and order are kept | a report or a pause, as in any other form | it passes |
| The load of a module through the sync loader (`src/tlisp/module-loader.ts:107`) | at the sync `execute` | when the module is loaded | no | as today | a report of Phase 1 | it passes. The load cannot be interrupted until it returns. Whether it stays a boundary is open (7.9, decision 3) |

### 5.13 Execution and debugger compatibility contracts

Four contracts say what stays the same for the program and for the editor while the debugger works. Section 6 tests them. Sections 5.10 and 8 refer to them.

**The eval line: the lexical context and the context of the editor.** An expression typed on the eval line runs in two contexts.
- The lexical context is the active environment of the selected frame (section 5.4).
- The context of the editor is captured when the pause begins: the current buffer of the owner, its cursor, its mode, its selected window and its layout tab. Each expression of the eval line starts in that paused context. The reason: the builtins of the editor read the buffer that is current, as `buffer-text` does (`src/editor/api/buffer-ops.ts:63`, `:173`), and during a pause the buffer that is current is the report buffer.
- A change that the expression makes on purpose stays in the paused context of the owner.
- The view of the debugger stays apart. After the expression has ended, has failed, or has reached a cooperative yield, the view of the debugger is put back for input and rendering. Before the expression goes on, its updated evaluation context is put back.
- Neither context is installed globally over the work of another owner.
- When the captured buffer or window does not exist any more, the error is reported on the eval line, and the pause stays.

**Redefinition and the resolution of a name.** Today `defun` defines the function in the environment it is given (`evaluator.ts:1284`). `define` writes into that environment only (`src/tlisp/environment.ts:48`). A function closes over the environment of its definition (`evaluator.ts:1062`). So:
- An ordinary `defun` on the eval line defines in the selected lexical environment. It does not replace a named function for the calls that come later.
- To replace a named function for the lookups of that name that come later, the debugger has an explicit redefine command. The command names its target: a module, or the environment of the top level. It replaces that binding. It also invalidates the index of the exports of the modules and the caches that depend on the generation of that index. The index caches the values (`src/tlisp/module-registry.ts:68`).
- A call that is already running keeps its function object. A function value that was saved, and an alias of it, keep the old object too.

**Promise values and the conversion of the runtime.** This is a contract of compatibility for the conversion of the runtime (section 6.5, step 1). It is a proposal. It is not a claim that the paths of today agree. Today the evaluator of the sync path returns a promise unchanged, also as a literal (`evaluator.ts:383`, and the case of the promise at `evaluator.ts:389`). The evaluator of the async path opens a promise result (`:369`), a promise argument (`:1846`), and the promise result of a builtin (`:1895`). `promise-resolved-p` needs the object, and `promise-value` has an error of its own on the sync path (`src/tlisp/stdlib.ts:366`).
- **The semantics of the sync origin.** To evaluate, return, assign or pass a promise of T-Lisp keeps the object of the promise. A test uses the ordinary truth of the object. `promise-resolved-p` receives the promise. The consumers that are async only keep their error of the sync path. The runtime may suspend inside, for the scheduling of the debugger. That suspension is apart from a promise of T-Lisp, and it does not open the promise.
- **The semantics of the async origin.** The boundaries where the evaluator of the async path opens a promise stay as they are: the result of an expression, an argument, and the result of a builtin. A rejection goes on as the error of today. The arguments are evaluated from the left to the right, and the order of the side effects stays.
- **The mode travels with the evaluation.** The mode of the origin goes through the forms that are nested, through the callbacks and through the bridges that are converted. A wait of the debugger does not change it. A change of either mode is a decision about the language, on its own.
- **Each operand keeps its rule of today.** An origin that is async does not make every operand that is nested behave as if it had always been evaluated on the async path. Today `setq` hands its operand to the evaluator of the sync path (`evaluator.ts:782`, `:2112`). So, with a promise `p` that is bound and not resolved, `(setq saved p)` stores the object of the promise in `saved`. The evaluation of the async origin around it opens its own returned value afterwards (`:369`). Measured: `saved` is the object of the promise before and after `p` is resolved, and the outer result is the resolved value. On a rejection, `saved` is still the object of the promise, and the outer result is the error. When the operand is made suspendable, that stored identity is kept. A suspension of the runtime is apart from the opening of a promise of T-Lisp (5.14). The other boundaries of the sync path that are converted are audited for the same distinction. A change of the language that is intended is proposed on its own, for approval.
- **The fixtures.** The differential fixtures run the same programs on the path before the conversion and on the path after it. They assert this contract: a promise as a literal and a promise that a function returns, in an assignment, as an argument and in a consumer of promises; in a test for truth; at each boundary of an `async-let` that exists; on a rejection; and for the order of the side effects. Each difference that is intended is recorded for approval.
- **The gate.** The conversion has a gate of its own before any instrumentation of the debugger: paired benchmarks before and after, for the keys of normal, insert, replace, visual and command-line mode, for representative hooks, and for T-Lisp that is heavy on callbacks. The threshold is that of the cost of Phase 3 (section 6.6, check 13): the median at most 5 percent slower in each workload, in two paired runs, with the same rule of 3 percent for the stability of the baseline. A failure needs an investigation and an explicit decision before the work goes on. The gate of Phase 3 stays a measurement of its own, against the baseline after the conversion. The implementation of this contract is a gate for the runtime that is chosen.
- **A proposed exception, as a change of the language. It is open (7.9, decision 7).** In an origin that is async, the bodies of `when` that are converted and the callbacks of the higher-order builtins inherit the context of the evaluation that is async. So a builtin that is async only, reached there, can succeed where it reports an error of async evaluation today. Today that behavior comes from three places: the special forms of the sync path that the async evaluator falls back to (`evaluator.ts:781-782`), the callback of the higher-order builtins that has no context (`src/tlisp/stdlib.ts:322-327`), and the error of the sync path in `make-promise` (`stdlib.ts:440-445`). This exception does not change the rules that keep the object of a promise for an origin that is sync, nor the rules of the other operands that are converted. The gate of the conversion verifies two kinds of fixtures on its own: the fixtures of what is preserved, and the fixtures of the change that is proposed.
- **The gate of the completed debugger.** With the debugger on and no stop armed, paired benchmarks run against the baseline after the conversion and before the instrumentation. The workloads are the same, with the same fixtures and the same environment. For each workload, the median may be at most 5 percent slower in each of two paired runs, and the baselines must agree within 3 percent. A failure needs an investigation and an explicit decision before the gate is declared passed. The gate of the conversion stays on its own, and the change from the original baseline, before the conversion, is reported. Section 4.1.1 has both gates side by side.

**The implementation of a macro and the code it generates.** A step stops at the macro call. A breakpoint and an ordinary step do not stop in the implementation of the macro or in the syntax it generated. An eligible error in either one still pauses the program, and it reports its real location. An ordinary function that the generated syntax calls can still be stepped into. The provenance of section 5.11 is the mechanism.

### 5.14 Execution boundary contract

One table says what crosses each boundary of an execution, and what another evaluation sees of it. Sections 5.6 and 5.13 refer to it. The audit of 5.6 and the comparison in 7.3.1 make no claim about responsiveness or compatibility that this table does not hold.

| Boundary | The values of the language | Can the event loop run? | The view and the state that are loaded | Publication and cleanup | The test |
|---|---|---|---|---|---|
| The operand of a special form that is converted (`when`, `and`, `setq`, and the others of 6.5, step 1) | The mode of the origin travels with the evaluation, and each operand keeps its rule of today (5.13). So `(setq saved p)` stores the object of the promise, and the outer result is the resolved value | yes, when the operand waits | the context of the evaluation of the owner | the state of the owner is published at each wait | 6.5, check 9 |
| A native call | Its return, its error, its timeout and its semantics for a promise stay as they are (5.13) | only when the call is suspendable. A call that blocks stops all the work of the event loop until it returns (5.6) | the context of the evaluation | a suspendable call publishes the state before its wait and loads the current state after it | 6.5, check 10. The audit: 6.4, check 50 |
| An external wait, the cooperative wait (5.6) | a rejection keeps the error of the operation | yes | the current state of the owner is loaded again after the wait | published before the wait | 6.4, check 25 and check 42 |
| An independent callback: a process filter, a sentinel | its errors are each reported once (5.7) | yes | the view of the callback: the session of the editor that started it, its workspace, and a view of its own with the current buffer, the window, the cursor and the state of the context. It never inherits the report buffer because the debugger is visible. At each scheduled slice the view of the callback is loaded. Its changes are published to that view before a yield or before the end. Then the view of the debugger of the owner is put back. When the callback goes on, the latest view that it published is loaded again | the contents of the buffers stay shared by the rules of the workspace. The selection of the view and the state of the cursor are apart. When the captured buffer or window was deleted, the policy of the editor for a target that is not valid applies | 6.5, check 66 |

### 5.15 Decision gates and execution contract

The experience of the debugger is approved. The machinery that delivers it was decided by the user on 2026-11-29: design A, the async evaluator. The scheduler is designed first, and the user reads its design, before its code is built. The interface of the scheduler in 5.5 is still a proposal to validate. This section links each decision to the checks that depend on it, so that no check claims more than its decision allows. Section 6 and the tracker copy refer to it.

| The decision | Who decides | What waits for it | What a phase may claim until then |
|---|---|---|---|
| The base of the runtime (7.9, decision 1) | the user, decided on 2026-11-29: A, the async evaluator | the performance limits must hold before the runtime change lands. If they do not hold, a stack-machine proof is built on the same workloads | phases 2 and 3, as they are written |
| Tail calls on the converted path (7.9, decision 2) | the user. Open | the driver of the async path that carries the next call as a raw result (6.5, step 1), and the two checks of phase 3 that depend on it | nothing about a tail call on the converted key path. The paths of today are in section 8, question 3 |
| The loading of a module (7.9, decision 3) | the user. Open | whether the load of a module is a boundary that is documented, or is made suspendable (5.6, 5.12, 6.5 step 1) | the load of a module is a boundary today (5.12). That is a fact of the code, not a decision |
| When the runtime change lands (7.9, decision 4) | the user. Open | its place in the order of the phases | the conversion has a gate of its own before any instrumentation of the debugger (5.13, 6.3). When it lands is not decided |
| Phase 1 (7.9, decision 5) | the user, decided on 2026-11-29: the phase 1 work built on the branch is reviewed, graded to 9 or more, and phase 1 continues from there | nothing more | phase 1 can be built, and is partly built (section 6.4) |
| The revisions of R4 and R9 (4.1.1) | the user. Open (7.9, decision 6) | whether R4 and R9 are read with the limits of 4.1.1 | the checks 5 and 45 to 47, and the checks 38, 42 and 50, test the proposed revisions. They do not show that R4 and R9 as approved are met |
| The interface of the scheduler (5.5) | decided on 2026-11-29: the scheduler is designed first. Its design is written and reviewed, the user reads it, and only then the code is built. The interface itself is a proposal to validate | the checks 51 to 54 of phase 1, and the check 66 of phase 2 | nothing. The interface does not exist today |
| The contract for promise values (5.13) | a proposal; a change of the language needs its own approval. The exception below is open (7.9, decision 7) | the fixtures of 6.5, check 11 | the behavior of the paths of today |
| The exception for promise values (5.13): in an origin that is async, a converted `when` body and a callback of a higher-order builtin inherit the context that is async | the user. Open (7.9, decision 7) | the check 3 of the step 1 tests in 6.5, and the gate of the conversion | nothing. The behavior of the paths of today stands until the exception is approved |

**The interface of the scheduler, and the tests of it.** The three operations of 5.5 (`admit`, `publishAndRelease`, `resume`) are tested with the daemon, with a client, and with the single-process editor:
- Two owners that overlap: 6.4, check 51.
- A wait and then a new entry: 6.4, check 52.
- An error during the publication: 6.4, check 53.
- One answer, and no late overwrite of a state: 6.4, check 54, and 6.4, check 42.
- A pause that is published and a `Continue`, while another owner works: 6.5, check 67.

**What the chosen runtime can do, and what it needs first.** The capabilities of each design are in 7.4 (the table, the four capabilities of a frame, and the row of E) and in 7.3.1 (the designs under the same assumptions, and one current statement for each candidate). What codex requires before it approves A or C1 is in 7.8. A phase may not claim a capability that the chosen design does not have.

## 6. Phases (each one usable on its own)

This section says what each phase builds, and how each requirement is checked. Phases 2 and 3 are written under design A, the async evaluator, because the first ten rounds were written before the comparison existed. The user chose design A on 2026-11-29 (section 7.9).

The phases use the contract of sections 5.4, 5.6, 5.7, 5.11 and 5.12 and do not redefine it.

### 6.1 Each requirement has a phase and a check

| Requirement | Phase | How it is checked |
|---|---|---|
| R1 Show values well | 1 | A list of 50 numbers and a hashmap three levels deep each show one short line. One key shows one more level. |
| R2 Type code at the pause | 2 | Type `(+ n 1)` on the eval line with the cursor on the frame that has `n`. The result shows under the line. Also in a frame paused inside a nested `let`, with a shadowed name. |
| R3 Open on an error, numbered choices | 2 | Choices 1, 2 and 3 each do what section 6.5 says. |
| R4 Name every frame | 1 | Each row shows the call location of its frame when the source has it, and opens it. Checked with a call in module A to a function defined in module B, and with a builtin and a function defined in a string. User frames are open, editor frames are folded. A tail call is shown as section 8, question 3 says. |
| R5 Breakpoints with a condition | 3 | A breakpoint on a function name and one on a line, each with and without a condition. Also inside `when`, inside `condition-case` and inside `mapcar`, and on a line that runs several times. |
| R6 A mark that prints and goes on | 3 | A log mark on a line that runs three times prints three lines and does not stop. |
| R7 Stepping in the real interpreter | 3 | Step into, over and out stop on the lines listed in the test, with lines that are visited several times, with a body that is one symbol, and with a caller whose body is one call. The result and the side effects of the program do not change. |
| R8 The debugger must not break itself | 2 | Each covered failure has one test (section 6.5). A failed command leaves the pause. Two in a row end it, and the editor is as before. |
| R9 A pause does not stop the other tabs | 1 for the slices and the reports, 2 for the pause and the interrupt, and again in 3 | Tabs of one client: A pauses, the user works in B, and A is intact on return. Two pauses, an independent continue, a closed tab. Two clients: the isolation of two attachments, a shared variable, a disconnect. The layout tab of RFC-042 is a prerequisite of the checks with tabs. |
| R10 Say which phase failed | 1 | A read error, a macro error and a run error each show their phase and their position. |

**Clarifications of the requirements.** The text of section 4.1 is the text the user approved, and it is not changed. Review showed five places where it needs one more sentence:

- R4 and R10: a row navigates to the call location that was captured, whatever the kind and the origin of the called function. A builtin, and a function defined in a string, can have a call location that opens. "No source for this frame" means that the row has no captured call location. A captured location whose text is not available reports that the source is not available. The first line makes the same distinction for the failure location. The reason: `traceEnter` reads the position from the expression of the call (`src/tlisp/evaluator/function-calls.ts:115-116`, `:127`) and does not look at the definition of the called function.
- R3: "continue" at an error gives the expression that failed a value, because an error in T-Lisp is a returned value and not a signal (section 6.5).
- R8 covers the failures of section 5.3 and no others. It does not promise a recovery from a damaged interpreter.
- R9: the contract of section 5.5 says what a tab may hold while another tab is paused, waits or runs.
- The tracker asks for "stop" from the TUI client. It means a pause that the user asks for while the program runs (section 5.4, steps 10 to 12). It does not mean the end of the program.

### 6.2 How this maps to the tracker (#367)

The tracker has three phases.

- **Phase 1, see the stack:** a stack for each evaluation, and a report for each owner, with the arguments, the local variables of the snapshot, and navigation to the source.
- **Phase 2, stop and look:** the async key path, the pauses, the live local variables of the selected frame, evaluation in a frame, and the three choices.
- **Phase 3, stop where you choose:** breakpoints on a function and on a line, conditions, stepping, log marks, and the continue and stop keys of the TUI client. The scheduler and the yield of Phase 2 carry the stop key of Phase 3.

The issue had its phases in another order: its Phase 2 had the breakpoints, and its Phase 3 the use in the TUI. The local copy of the tracker now follows the three bullets above. It asks for the local variables of the snapshot in Phase 1, and for the breakpoints and the stepping in Phase 3.

The tracker names design points to settle first. Three are designed here: the pause in section 5.3, keys during a pause in section 5.3, and the line between TypeScript and T-Lisp in section 5.9. The fourth, the base of the runtime, was decided on 2026-11-29: design A (section 7.9). What a tail call shows is described in section 8, question 3. Whether constant-space tail calls are kept on the converted path is open (7.9, decision 2). The test rule names the path.

**The tracker was corrected in review rounds 3 to 5.** The local copy `ISSUE-367.md` matches this RFC. The GitHub issue is not changed by this review. The corrections:
1. "A hook at every function call." A function that the higher-order helper calls has no frame today (`src/tlisp/stdlib.ts:322-336`, section 3.2). The copy names that exception.
2. "`Enter` on a frame jumps to its source line, the way `describe-function` does." `describe-function` shows a file and a line (`src/tlisp/core/commands/describe.tlisp:50-57`). `help-follow` describes the word at point (`describe.tlisp:349-356`). Two commands do open a file at a line: `helpgrep-jump` (`describe.tlisp:434`) and `grep-ret` (`src/tlisp/core/commands/grep.tlisp:417`). The copy says that the debugger connects its own locations to that navigation.
3. "A tail call shows no frame for the function that made the call." That is true on the sync path only. On the async path the caller has a frame (section 8, question 3). A key command can reach either path today. The test in the copy names the path. What a tail call does on the converted key path depends on the decision on tail calls, which is open (section 4.1.1, and 7.9, decision 2).
4. "The interpreter is synchronous." Some key handlers start on the async evaluator and some on the sync one (section 3.2). Phase 2, step 1 makes them all async.
5. The two other ways to pause (return a special value and continue later; a second interpreter). Section 5.1 replaces them.
6. "Stop" from the TUI client. The copy says that it is a pause that the user asks for.

### 6.3 Test method for every phase

- Unit tests go through the editor fixture (`createStartedEditor`, `test/helpers/editor-fixture.ts:292`).
- The client path is tested with an in-process daemon on a private socket and with real TUI clients on pseudo-terminals (`src/core/pty.ts`).
- Every new test runs first against the previous commit and must fail there (`docs/learnings.md`).
- Every phase ends with the type checks and the full test suite. Phase 2, step 1 changes how a large part of the editor's code runs, so that step ends with the full test suite on its own.
- The conversion of the runtime has a gate of its own before any instrumentation of the debugger (section 5.13): paired benchmarks before and after it, for the keys of five modes, for hooks and for T-Lisp that is heavy on callbacks. Its threshold is that of the cost of Phase 3.

### 6.4 Phase 1: see the stack

No pause. The control flow of the evaluator does not change. The request handling of the daemon changes: the scheduler and the cooperative wait of section 5.6 come in this phase. The single-process editor uses the same scheduler with its local owner.

**What is built (2026-11-29).** This was checked against the code that lands with this document, item by item, and not against the titles of the commits. Items 1 and 3 to 12 are built. Item 2 is not built: by decision of the user its design is written and reviewed first, and the user reads it. The third part of the audit (the native calls that block) is written with that design.

| Item | State | Where |
|---|---|---|
| 1. A stack for each evaluation | built | `EvaluationRecord` and `beginEvaluation` (`src/tlisp/debug-state.ts`); `evaluationOf` (`src/tlisp/evaluator.ts`) |
| 2. The scheduler and the cooperative wait | not built | The design is `docs/specs/SPEC-DBG-SCHEDULER-DESIGN.md`, for the user to read. The audit of the native calls that block is its first part |
| 3. The failure snapshot | built | `captureFailure` (`debug-state.ts`), `captureFailureSnapshot` (`src/tlisp/debug-snapshot.ts`). The snapshot is taken at the visit of the expression that fails: `captureAtSyncVisit` at the eight places that call `evalInternal` directly, and `captureAtVisit` at the five places that call `evalInternalAsync` directly (`evaluator.ts`). No wrapper around either: one call or one promise for each expression visited costs on the key path |
| 4. The arguments and the active environment of a frame | built | `args`, `env` and `activeEnv` on `DebugFrameRecord`, `setTopFrameEnv` and `setCallerActiveEnv` (`debug-state.ts`) |
| 5. The newest frames are kept | built | `FrameRing` (`debug-state.ts`). The count of the frames left out is the number of the live calls below the retained ones |
| 6. Three locations, each with its source identity | built | `SourceIdentity` and `SourceRevision` (`src/tlisp/source-identity.ts`); `definitionLocation` on a function (`src/tlisp/types.ts`); the revision of a module (`ModuleRecord.revision`, `src/tlisp/module-registry.ts`). A revision is released when no report names it (`recordOwnerReport`, `forgetOwner`) |
| 7. Two facts for the classification of a frame | built | `native` and `definition` on a frame (`debug-state.ts`) |
| 8. The phase of an error | built | `DebugPhase` and `withPhase` (`debug-state.ts`); `readError` (`src/tlisp/interpreter.ts`); the positions of a failure of the reader (`src/tlisp/parser.ts`, `src/tlisp/tokenizer.ts`) |
| 9. The reporting function | built | `ErrorReporter` (`src/editor/error-report.ts`); `EvaluationScope` (`src/tlisp/evaluation-scope.ts`); `reportError` and `handleKey` (`src/editor/editor.ts`); the handler of `eval` and the handler of a key press (`src/server/rpc/handlers/editing.ts`). Every callback that starts T-Lisp on its own reports through one door, `reportCallbackResult`: a process filter, a sentinel, the filter and the completions of an HTTP request, a confirmation handler, the tick of the transient timer, the append of a line of output of a comint command (`src/editor/tlisp-api.ts`, `src/editor/api/confirmation-ops.ts`) |
| 10. `--backtrace` | built | `tlisp-backtrace` (`interpreter.ts`) reads the snapshot of the latest error |
| 11. The report buffer | built, with the limits (a) to (c) below | `src/tlisp/core/commands/debugger.tlisp` |
| 12. When the buffer opens | built, with the limit (f) below | the same module (`debugger-on-error`, `debugger-user-code-p`) |

Two rules of section 5.3 and 5.7 hold in the code:

- A key press is a command of an owner. The daemon gives it the scope of its frame. A key that reaches the editor with no scope (the single-process editor, a key press without a frame) gets the single owner `editor`.
- An evaluation that TypeScript starts on its own has no owner: the highlighting of a line, a command of the startup, a hook that a mode runs outside a command. It is not taken for a command. The hook `debugger-on-error` is not called for it, and no report opens.

The limits of what is built:

- (a) The report opens in the window that is current when the error is reported. Windows belong to the workspace today (5.12), so that is not always a window of the frame that ran the command. A window of each frame waits for item 2.
- (b) `q` puts back the buffer and the point of that window, and not a layout.
- (c) TypeScript looks the hook `debugger-on-error` up in the global environment. The module binds it there with a string that it evaluates at its end.
- (d) Checks that are not built, beyond those of item 2:
  - 22 and 40, an error in a hook makes a report. A hook runs in the middle of a command or of a request, and the report must be written in a slice of its owner (item 2). Today the failure of a hook is written with `console.error` only (`src/editor/api/hook-ops.ts`).
  - 39, quit as a typed control outcome (5.11). Today the command boundary knows quit by its message.
  - 27 to 29, a scheduled entry for each callback.
- (e) A rule that is not in this document, and that the user has not decided: the same message of a callback in a row is written to `*Messages*` once (`ErrorReporter.report`). A filter runs for each piece of output and a timer for each tick. Without the rule, one failing callback fills `*Messages*`.
- (f) A rule that is not in this document, and that the user has not decided: the report buffer opens by itself only for an error that was made in code that is not the editor's own. A user frame or an unknown frame is on the stack, or the failure location is in a user root or in a string that was evaluated. For the other errors, the refusals of the editor (`Buffer is read-only`) and the defects of its modules, nothing opens and the status line is the one the command set. `M-x debugger-last-error` opens their report. Without the rule, `x` in a read-only buffer opened the report in the place of the buffer the user read. The full test suite found it (`test/unit/info-keyboard.test.ts`). The rule is `debugger-user-code-p`, in the module.

The tests are `test/unit/debugger-*.test.ts` and `test/unit/debug-snapshot.test.ts`. A test that stands for one of the checks below names that check. `test/unit/debugger-sites.test.ts` runs the reporting function at the places that call it: a daemon in-process on a private socket (the handler of `eval`, the handler of a key press, a frame that goes away), a process filter, a sentinel, an HTTP request, a confirmation handler. This list does not say that a check is passed: each check has its own test or has none.

Built, in TypeScript:
1. **A stack for each evaluation.** This comes first. Each top-level evaluation gets its own stack and an ID.

   - Today the stack is one array on the evaluator (`evaluator.ts:159`), and an async call keeps its frame on it across a wait (`evaluator.ts:1855-1857`). Measured: while one evaluation waits with two frames on the stack, a second evaluation reports an error with the stack `a-fn, slow-promise, b-fn`. The first two frames belong to the other evaluation.
   - After the change, a push, a pop and the capture of a stack always use the stack of their own evaluation. The async evaluator sets the current evaluation before it hands a form to the sync evaluator (`evaluator.ts:782`) and restores it after. The sync code runs inside that call, so its frames land on the right stack.
   - A traced higher-order call passes the ID on, and a callback follows the callback identity of section 5.4.
2. **The scheduler and the cooperative wait** (section 5.6), for every path of a command, of an `eval` request and of a callback that can wait. A slice loads the owner and its workspace, runs alone, publishes its changes, and releases the editor before an external wait.

   - Each frame owns its window list, its split tree and its current-window index, with the rule of section 5.12 (today the workspace owns the window list and the split tree, `src/core/contracts/workspace.ts:87`, the frame owns neither, `:178`, and all frames share one current-window index, `src/server/server.ts:960-962`).
   - The handlers of the RPC methods that change state enter the scheduler too, with the origin `rpc` and their method name. Section 5.7 has their contract (today `insert` calls the sync `execute` directly, `src/server/rpc/handlers/editing.ts:204`; `open` waits, changes and activates at `:94`, `:106`, `:125`; the inventory of the router is `src/server/rpc/router.ts:335`). The other handlers of today: `save-file` at `:42-55`, `kill-buffer` at `:295-305` and `save-buffer` at `:313-320`.
   - An evaluation that goes on after a wait takes a slice again and loads the current state of its owner. The reporting of an error runs and publishes inside a slice of its owner. A request that has ended never makes a later copy of a state.
   - The audit has a third part: the native calls that block the event loop (section 5.6). Each one is named with its reachability, its replacement or its boundary, its semantics and its test.
3. **The failure snapshot.** One rule. At the first boundary that sees a failure, the immutable snapshot is taken, captured up to the limits below, before any environment is given back and before a frame leaves the stack.

   - A failure first made by an expression (a name that is not defined, a literal that cannot be used): the snapshot is taken there, before its scope is left. That is at the boundary of an expression visit on each path, `evalInternalAsync` (`evaluator.ts:409`) and `evalInternal` (`:383`) (section 5.11).
   - A failure returned by a builtin, as `(+ 1 "x")`: the boundary is inside the call, before the call ends. Today the call ends with `traceExit` before the error goes back to the caller (`evaluator.ts:1739-1741`, `:1855-1857`), and `traceExit` pops the frame (`src/tlisp/evaluator/function-calls.ts:143`). The snapshot is taken before that. It has the frame of the builtin, the arguments as they were evaluated, the bindings of the active environment of the caller, and the failure location.
   - The snapshot holds the stack of the evaluation, the call location of each frame, the values of the active environment of each frame, and the failure location. For a name that several nested scopes bind, it holds the innermost value (section 5.4).
   - The snapshot is attached to the error. A boundary outside leaves it unchanged, so the first snapshot is the one that lasts. The stack of a diagnostic comes from the same snapshot.
   - A function called by a higher-order builtin goes through one traced invocation boundary, on both paths. Today the helper `call` calls the function without a frame, and replaces its error by a new `Error` that has only the message (`stdlib.ts:322-336`). The boundary pushes the frame of the called function, takes the snapshot before it pops, and passes the original error, its snapshot and its diagnostic on unchanged.
   - An error that passes a call boundary without a snapshot gets one there. The three places that end a call (`evaluator.ts:336`, `:1741`, `:1857`) take it before they pop the frame. They also write the error to the latest diagnostic.
   - The snapshot is data for display, in the immutable representation of section 5.11. It holds no live object.
   - **The limits of the capture.** The capture is iterative, with a work queue and a table of identity. For each error it captures at most 256 frames, 10,000 nodes of value or of scope, 1 MiB of copied text, and 32 levels of nesting in a value. A description of an opaque value is bounded by the same budget of text. When a limit is reached, the traversal stops, and a marker of truncation that names the limit is put in. The back-references of the cycles and of the shared values that were captured are kept. A binding that is not available, and a frame that is left out, are marked as such. They are not shown as if they were complete.
   - **One budget.** The budget is one for all the frames and the environments of an error, so that 256 frames cannot each use the whole allowance. The cap of 256 frames of today bounds the entries of the stack only (`debug-state.ts:11`). The limit of the display (80 characters for a value) does not bound the capture.
   - **A capture that fails.** When the capture itself fails, the partial capture is dropped. A minimal report is made instead, within the limits. It has the original error and each location that is known already. The original error is never replaced by the failure of the capture.
4. **Each frame keeps its arguments and its active environment.** `traceEnter` has the arguments (`function-calls.ts:110-114`). The environment is made when a function is called (`evaluator.ts:1120`, `:1062`). It is attached to the frame that was just pushed. Nothing can run between the push (`evaluator.ts:1855`) and the creation (`:1120`). Then the frame tracks the environment of the expression that runs in it: when the expression enters a `let`, the child environment (`evaluator.ts:970`) becomes the active environment of the frame; when the expression leaves, the frame takes back the one it had. The snapshot reads the active environment. Phase 1 does not evaluate anything in a frame.
5. **The frames nearest the error are kept.** The limit stays 256. The stack keeps the newest frames and counts the others. A push and its pop stay in step.
6. **Three locations, each with its own source identity.** A position today is a line, a column and an offset (`src/tlisp/source.ts:6-10`). A source identity has three parts: the module name, the origin of the load, and the text to open. The origins are the embedded text of the editor (`<embedded:name>`, `src/tlisp/module-loader.ts:126`), a core path on disk (`:134`), a user root (`:145-152`), or a string that was evaluated. A module is parsed with its identity as its source name. The parser takes one (`src/tlisp/parser.ts:84-86`); today none is passed (`module-loader.ts:107`). The embedded text is kept by module name (`module-loader.ts:94`). A source identity also has a revision: the exact text that was parsed when the source was loaded. That text is kept as long as a function, a diagnostic or a report refers to the revision. Today the loader reads the text from disk when it loads (`module-loader.ts:134`, `:152`), and it keeps the path only. The snapshot records the call location of each frame, the definition location of each function, and the failure location. When an expression returns an error that has no position, the failure location is the position of that expression.
7. **Two facts for the classification of a frame.** TypeScript gives each function its definition location (the module and the origin, or none), and whether it is a native builtin. T-Lisp classifies the rows (item 12). A frame gets the origin from the module of its definition, and not from a path prefix, because one editor module can come from the embedded text or from the core path.
8. **The phase of an error (R10).** Each error gets one of three values.

   - The value comes from the execution context at the moment of the first failure capture.
   - A failure of the reader or of the tokenizer is `read` (`interpreter.ts:239-241`).
   - Before the evaluator calls the implementation of a macro, the context becomes `macro`. Everything that is evaluated to compute that expansion inherits the value, also a call of an ordinary helper. The earlier value is put back in a `finally`: on success, on failure and on a control outcome.
   - Today the body of the macro runs before the result of the expansion is known (`evaluator.ts:1673`), and `tryMacroExpansion` sees a failure only afterwards (`src/tlisp/evaluator/function-calls.ts:75-77`).
   - After a successful expansion, the generated syntax runs under the value that was put back, which is normally `run`. The provenance of a macro controls where a step stops (section 5.11). It does not make a failure of generated code into a `macro` failure. When an expansion is computed inside the expansion of an outer macro, the value that is put back stays `macro`. An error keeps its value while it goes on. A failure of the reader stays `read`, also when it is met while a macro runs. The value lives in the evaluation context, so overlapping evaluations do not affect each other. The rule goes for the sync expansion of today and for the async expansion of Phase 2.
   - A read error gets a position and a source identity.
   - Today some errors of the parser have a line inside their message (`src/tlisp/parser.ts:71`, `:148`), and two have none: the unexpected end of the input (`:139`, `:226`) and the list that is not closed (`:212`). The interpreter keeps only the message (`interpreter.ts:240`). And a module is loaded without a source name (`src/tlisp/module-loader.ts:107`).
   - Phase 1 changes that in four places.
   - (a) The identity of the source goes into the tokenizer and the parser, and it stays in the read error.
   - (b) An unexpected closing delimiter has the span of that token.
   - (c) A list that is not closed has the opening delimiter as its position, and the end of the input as a second position.
   - (d) An unexpected end of the input has a zero-width position at the end of the input.
   - An error of the tokenizer gets the span of its token, or the end of the input. Today the tokenizer puts a line and a column into the message of an unterminated string (`src/tlisp/tokenizer.ts:189`). The interpreter passes these on, and the report shows them as `read` errors.
9. **The reporting function** of section 5.8, with the origin and the owner. For a command with an owner it passes the diagnostic, the snapshot and the owner to `debugger-on-error`. It keeps the facts that the rule needs: the latest report of each owner and its count. T-Lisp owns the rule (section 5.8). The latest diagnostic for `--backtrace` is kept apart.
10. **`--backtrace`** shows the stack of the latest diagnostic, whatever its origin.

Built, in T-Lisp:
11. **The report buffer.** One for each owner frame: `*Backtrace:<owner-id>*`. It is made at the first report of that frame and used again for each later report of that frame. It is read-only. It has its own major mode, `backtrace-mode`, made the way `*Help*` is (`describe-to-help`, `src/tlisp/core/commands/describe.tlisp:24`). It opens in a window of its own frame, and in that frame only.

    - First line: the error, its phase, the failure location (`file:line`) or "no source", and the count.
    - Then one row for each frame, the frame nearest the error first. A row has a number, the function, its call location, and the arguments in the short form. `Enter` on the row opens the call location. A row without a location shows "no source". The definition location of each function is kept with the report and is not shown in the row.
    - The classification of the rows. A function defined in an embedded module or on a core path is an editor frame. A function defined under a user root is a user frame. A native builtin is a builtin frame. A function with no definition location, or one defined in a string, is an unknown frame. An anonymous function is classed by the module where it was written. User frames and unknown frames are open. Editor frames and builtin frames are folded into one row, "… K editor frames …".
    - Keys: `j` and `k` move. `Enter` on the first line opens the failure location. `Enter` on a row opens the call location of that frame, in a second window, and leaves the report buffer open. On a row without a location, the status line says "No source for this frame". `Tab` on a row shows its arguments one per line, its local variables from the snapshot, and one more level of a short value. `Tab` on the folded row shows the editor frames. `q` closes the window and puts back the layout that the frame had before. The report and the buffer stay, for `debugger-last-error`.
    - **Opening a location.** A location opens the revision of its source that was retained, in a read-only buffer, at the captured line. The buffer is labelled with the module, its origin and the revision. This holds for a source on disk, for an embedded source and for a string that was evaluated. The current file on disk is not put in its place without a word. The debugger uses the navigation that `helpgrep-jump` and `grep-ret` use, with its own locations. When the retained revision is not available any more, the status line names the module and says that its source is not available, and the report buffer stays open.
    - The short form (R1, section 8 question 4): one line of at most 80 characters. Two levels deep. At most 10 elements of a list, then "…". A value that contains itself shows `<cycle>`.
12. **When the buffer opens.** The rule is in section 5.8. `debugger-on-error` applies it, and classifies the rows with the two facts of item 7. `debugger-last-error` is the `M-x` command that opens the latest report of the frame.

Checks for Phase 1. Each one is a test.
1. An error three calls deep, in functions of a module file: the buffer lists three rows, the nearest first. Each row has its call location, and the arguments.
2. `(+ 1 "x")` inside a function: the buffer opens, and the latest diagnostic is set.
3. An error in a function that `mapcar` calls: the row of that function is there, and the error in the buffer is the original one, with its code and its message.
4. An error inside a `when` form: the row of the function that failed is there, with its location.
5. A recursion of 400 calls: the report has the newest 256 frames and the number of the others.
6. A tail call, on both paths of today (section 8, question 3): the sync path leaves no frame of the caller, and the async path keeps it. What a tail call does on the converted key path depends on the decision on tail calls, which is open (section 4.1.1, and 7.9, decision 2).
7. The same error inside `condition-case`: no buffer.
8. A parameter is shadowed by two nested `let` forms, and the body of the inner `let` is a name that is not defined. No function is called inside the `let` forms. The report holds the inner value of the shadowed name, and the other local variables of the frame. On the sync path and on the async path.
9. Module A calls a function that is defined in module B, on another line, and the failure is inside that function. `Enter` on the row opens A at the call. `Enter` on the first line opens B at the failure. The same with A from the embedded text and B from a user root, and with both from disk.
10. A key that fails, pressed ten times: the buffer opens once and says "seen 10 times". The cursor stays where it is. After `q`, the status line shows the error with the count. `debugger-last-error` opens the same report again. A different error opens the buffer with the new report.
11. Two evaluations on one interpreter: the first waits inside a call, the second runs to an error, then the first runs to an error. Each stack holds the frames of its own evaluation only. This is the measurement of item 1 with the opposite result.
12. Two frames, each with a failing key, and both reports shown at the same time in their windows: each has its own buffer and its own count. `q` in one closes its window only.
13. Client A starts a command that waits. Client B edits a buffer. A goes on and fails. The report of A is in the buffer of A, and the layout of A is as it was. The buffer, the cursor and the layout of B are as B left them. Neither request overwrites the state of the other later. The same with the other order: B finishes first. The same with a disconnect of A during the wait: nothing of A is left, and B is as it was.
14. A module from a user root, a module from a core path, and a module from the embedded text: `Enter` opens the revision of the source that was retained, in a read-only buffer that is labelled, at the captured line. For each origin on disk, the check runs once with the file as it was, and once after a change on disk. Both show the text that was loaded, and not the text that was changed. The report stays open. When the revision that was retained is not available, the status line names the module and says that its source is not available.
15. A module that contains `(+ 1 "x")`: unfold the row of the builtin and press `Enter`. The module opens at the call of `+`. A module calls a function that was defined through an evaluated string: `Enter` opens the calling module. A row without a captured call location reports "No source for this frame". These outcomes do not depend on whether the called function has a definition location.
16. A module file is deleted after it was loaded. `Enter` opens the retained revision that gave the reported location, at that location. When that revision was never captured, or is really not available, the status line names the module and says that the revision of its source is not available. The report stays open.
17. An error in a function that the editor calls (a hook): the editor frames are folded, and `Tab` shows them. Checked with a module from the embedded text and with one from the core path. An anonymous function written in a user module is a user frame.
18. The phase of an error. `(defmacro expansion-fails () (error "expansion"))` and `(expansion-fails)`: `macro`. `(defmacro generated-code-fails () '(error "generated"))` and `(generated-code-fails)`: `run`. A helper that fails while the body of a macro calls it: `macro`. An expansion that is computed inside the expansion of an outer macro: `macro`. A read error that is met while a macro runs: `read`. Each with its position.
19. `tmax -e '(undefined-fn)'` returns the error with the stack. `tmax --backtrace` prints that stack.
20. An error in `tmax -e` after an error in a key command: `--backtrace` shows the error of `tmax -e`, and `debugger-last-error` still shows the error of the key command.
21. An error in a callback: no buffer opens, and `*Messages*` has the error.
22. An error in a hook function: it makes a report. Today it is written with `console.error` only (`src/editor/api/hook-ops.ts:50-58`).
23. When a client disconnects, its report buffer is closed and deleted, and its report is dropped. The buffer and the layout of another frame are not changed.
24. Each native operation of the table in section 5.6 and each boundary that opens a promise has a test that pins its split: the external wait goes through the cooperative wait, and the state changes under the slice the evaluation gets back. Each one with a fulfillment and with a rejection. A read that fails gives nil, and a write that fails gives an error, as today.
25. A delayed file operation: owner A runs `read-file-content` on a large file. While it waits, owner B edits a buffer and publishes. When the read ends, the evaluation of A takes its own slice and loads the state of A before it goes on. B is as B left it.
26. The single-process editor: an uncaught error makes a report in `*Backtrace:<local-owner-id>*` and opens its window. The count of repeats works there.
27. Each independent callback entry (a process filter, a sentinel, and each one that the audit finds) starts a new evaluation, with its own ID and its own stack. An error that is returned and an error that is rejected are each reported once, to the latest diagnostic and to `*Messages*`. No buffer opens and nothing pauses.
28. A callback keeps the editor session and the workspace of the editor that started it.
29. Two process filters in a row: the second waits until the first has settled. The sentinel runs after the last filter.
30. Two owners with the same failing key: each count is its own. `q` in one report does not change the count of the other.
31. After the capture, another owner changes a hashmap that the snapshot had seen. The report does not change.
32. A cyclic value and an opaque value (a function and a promise) in the report: the short form ends, and the report does not change.
33. A branch of `if` that is one symbol, a branch of `cond` that is one literal, and a body of `progn` that is one symbol: an error in that expression has a snapshot with the failure location of that expression, on both paths.
34. A named module with a list that is not closed: the report says `read`, has the module as its source, has the opening delimiter as its position and the end of the file as its second position. `Enter` on the first line opens the module at that position.
35. The same for a module with an unexpected closing parenthesis, with a quoted form that is not complete at the end of the file, and with a string that is not closed.
36. `(+ 1 "x")` inside two nested `let` forms that shadow one name, on both paths: the snapshot has the frame of `+`, its arguments, the innermost value of the shadowed name, and the failure location. It is the same after the frames are gone.
37. A function whose body is one symbol and returns: while the symbol is evaluated, the frame of the call is on the stack. It leaves the stack once, when the call returns.
38. Two clients in one workspace, each with another split. Both reports are open. `q` in A: the split of A is back, and the report and the split of B are as they were. Checked in the stored state and in the rendered state.
39. Quit with debugging on, in the daemon with the TUI client and in the single-process editor: the editor quits as it does without a debugger. No report opens and nothing pauses. An error of the user whose text is `EDITOR_QUIT_SIGNAL` makes a report.
40. Hooks. A hook that fails and a hook that runs after it: one report, and the second hook runs. `run-hooks` still returns its successful result, as today (`src/editor/api/hook-ops.ts:172-182`). A hook whose error is caught inside the hook: no report.
41. `editor-eval-tlisp` with code that fails: it returns the hashmap with `ok` false, as today (`src/editor/api/eval-ops.ts:121-132`). The latest diagnostic is updated. No report buffer opens.
42. The `open` request of A waits for a large file. B edits and publishes while A waits. The read of A ends, and the mode of the buffer is activated. A publishes to its target only. The cursor, the mode and the layout of B are as B left them. The same with a read that fails (the buffer gets empty content, `editing.ts:95-97`), with a workspace override, and with an A that disconnects before the read ends. Each request that is still connected gets exactly one answer.
43. `insert`: a T-Lisp error keeps its diagnostic and goes back to the caller. No report buffer opens.
44. A failure put into the formatting of a report, a failure put into the publication of a frame, and a listener of the state change that evaluates T-Lisp which fails: there is no second debugger, the original error is not replaced, the layout is put back, and no evaluation and no request is left stranded.
45. The limits of the capture (item 3). A very large list and a very large hashmap, a nesting deeper than the limit of recursion of the host, a cycle, and a value that is reached twice: the output is bounded, each cut is a marker that names the limit, and the back-references of the cycles and of the shared values that were captured are kept.
46. The budget of text and the budget of nodes are used up: the capture stops, the marker names the limit, and one budget covers all the frames and the environments.
47. A capture that is made to fail: the partial capture is dropped. The report is minimal and bounded. It has the original error and the location that is known, and the original error is not replaced.
48. The live stack after a nonlocal exit. `(defun f (&optional (x (return-from f 1))) (list x))`, called from another function, ends with the error that `return-from` has no enclosing function. Today the frame of `f` stays on the live stack (`evaluator.ts:1080`, `:1094`). After the change, a later report holds no stale frame of `f`. The cleanup also runs on an ordinary error, on a `return-from` in a body, and on a `return-from` inside a `dolist`. In those three the stack is clean today (section 3.1).
49. The revision of the source (item 6). A module is loaded, its file is edited, and a report navigates to it: the buffer shows the revision that was loaded. The file is deleted, and a report navigates again: the same. A second revision is loaded while a report of the first is open: each report shows the revision of its own location.
50. The audit of the native calls that block (section 5.6). Each one is named with its reachability from an evaluation, its replacement or its boundary, its semantics and its test. A call that stays a boundary is listed with its limit of responsiveness.
51. The scheduler with two owners that overlap (section 5.5). Each slice owns the editor alone. Before a slice waits, it publishes and releases. The other owner then gets its slice. Neither overwrites the state of the other.
52. A wait and then a new entry (section 5.5). After the wait, the continuation is queued. When it is admitted, it loads the latest state of its owner, and not a copy from before the wait.
53. An error during the publication (section 5.5). The error is reported, the ownership of the editor is released, and no slice stays stuck with the editor.
54. Exactly one answer for each request (section 5.5), and no late overwrite of a state after a pause or after the end of the request.
55. The scope of R1 (section 4.1.1). The first display of a value is one line of at most 80 characters, two levels deep, and ten elements of a list. A long list, a structure that is nested, a cycle, and a value that the budget of the capture has cut: each is checked before and after an unfold. To unfold shows one more level of what the snapshot holds, and it does not recover what the capture left out. The display says what was left out, and which limit was reached.

**What these checks are.** The checks 5, 45, 46 and 47 test R4 with the proposed revision of section 4.1.1. The checks 38, 42 and 50 test R9 with its proposed revision. The user has not decided on the revisions (7.9, decision 6). The requirements as they were approved on 2026-11-27, without those limits, are not tested: a report cannot show a frame that was not retained. If the user does not accept a revision, its checks must be read again.

### 6.5 Phase 2: stop and look

Built, in TypeScript:
1. **One evaluator on the key path.** This comes first, and it ends with the full test suite on its own. The rule: every evaluation of T-Lisp that is reachable from a key press goes through the async evaluator, in one evaluation context.

   - **Every entry point.** Today the handlers start T-Lisp in two ways (section 3.2), and the audit lists each start, with the four direct calls of `interp.execute` in the insert handler (`insert-handler.ts:40`, `:45`, `:171`, `:176`). The normal-mode bindings use the async evaluator. The insert handler uses both. The replace, visual and command-line handlers, and some native code, use the sync one. Each handler that starts T-Lisp and each native call back into T-Lisp waits for the async evaluator and passes the evaluation context on. The async result goes back through the callers. No handler starts an evaluation and leaves it alone.
   - **The forms that evaluate an expression of the program** get handlers on the async path, as `if`, `let`, `cond`, `progn` and `while` have them (`evaluator.ts:768-780`): `when`, `unless`, `and`, `or`, `condition-case`, `dolist`, `setq` and `set!`, `defvar`, `return-from`, `assert-type` and `assert-error`. And `unquote` and `unquote-splicing`, which today call the sync one (`evaluator.ts:1439`, `:1507`).
   - **The higher-order builtins.** `funcall`, `apply`, `mapcar`, `filter`, `sort` and `stable-sort` call the function through the traced async call boundary (`stdlib.ts:479-524`). The thunk of `make-promise` and the continuation of `promise-then` do the same, under the ID of their evaluation. Today they call the function directly (`stdlib.ts:419-423`, `:462-467`). `run-hooks` runs each hook function through the same boundary (`src/editor/api/hook-ops.ts:157`).
   - **Macros.** A macro call is expanded on the async path. The macro function gets an async form, as a lambda has one (`createMacro`, `evaluator.ts:1677`). Today the expansion is a sync call on both paths (`src/tlisp/evaluator/function-calls.ts:75`).
   - **Tail calls.** Whether constant-space tail calls are kept on the converted path is open (7.9, decision 2). Codex favors an async driver that carries the next call as a raw result, as the trampoline of the sync path does (7.8, item 3). If they are kept, a recursion that is deep and in tail position keeps a stack of one frame, as on the sync path. This is a check of step 1.
   - **An inline `defmodule`.** A `defmodule` that an async evaluation reaches evaluates its body forms in order through the boundary of an expression visit, in the environment of the module and in the evaluation context that is current. What it can do is in the boundary table of section 5.12. The registration of the module, its exports, its failure state and the order are kept. Today its body forms are evaluated with the sync `evalForm` (`src/tlisp/evaluator/module-forms.ts:265`).
   - **What stays sync.** Two kinds, each with its reason and its test. (a) The entry point `execute` itself, for callers that are not an editor command: the CLI, the tests, and the load of a module through the sync loader, which uses it (`src/tlisp/module-loader.ts:107`). The body of a loaded module can hold any form, and those forms run sync. The outcomes are in the boundary table of section 5.12. (b) A native call into T-Lisp that cannot run the code of the user. The audit of the entry points names each one before step 1 is built. A start of T-Lisp that is not on that list is a defect of step 1. Whether the load of a module stays such a boundary is open (7.9, decision 3).
   - **Quasiquote.** On the async path, `quasiquote` gets an async traversal. Today it returns sync results and evaluates its unquotes sync (`evaluator.ts:1439`, `:1507`). The traversal keeps the nesting depth. It evaluates each active `unquote` and `unquote-splicing` through the boundary of an expression visit, in order. A nested unquote that is not active stays data. The sync path keeps its sync traversal.
   - **Errors that a form consumes.** Each form that consumes an error on purpose registers a boundary while it runs, as section 5.11 says. The audit of step 1 finds every other form of that kind, and registers it.
   - The forms that still use the sync list evaluator at run time are the ones that only define: `quote`, `defmacro`, `lambda`, `defun`, `current-module`, `provide`, `featurep`, and the two forms that load, `require` and `require-module`. Whether the two forms that load stay there is open (7.9, decision 3).
2. **The evaluation context** holds the stack, the variable of 5.2, the open `condition-case` clauses, the origin, the owner and the interrupt flag (section 5.4). The stack and the ID are already there from Phase 1.
3. **The stop points, the pause function and the pause record** (section 5.3). Each live frame gives the pause record its active environment.
4. **The yield point and the interrupt flag** (section 5.6). The scheduler and the cooperative wait are already there from Phase 1.

   - **How a request ends, by origin** (section 5.6): the four moments at which a key press answers, and the one answer of an `eval` request.
5. **Selected-frame return** (section 5.4): the signal `DebuggerReturn`, with the ID of the evaluation and of the selected call.
6. **Primitives for the debugger commands:** read the pause record (frames, arguments, local variables, the error); evaluate an expression in the active environment of a frame; continue with a value; return a value from a frame; leave to the top level; send an interrupt request for an evaluation.
7. **The emergency-abort primitive** (section 5.3).

Built, in T-Lisp:
8. **The debugger mode.** The report buffer of the frame gets two more lines. The keys are `1`, `2`, `3`, `q`, `Enter`, `Tab`, `j` and `k`.
9. **Numbered choices (R3).** The last line of the buffer:

   `1 continue   2 return a value from frame N   3 go back to the top level`

   | Choice | At an error | At a breakpoint |
   |---|---|---|
   | 1 continue | The stopped expression returns the last value shown under the eval line, and the program goes on. With no value there, the line first evaluates what is typed on it. With an empty line nothing happens, and the line says "Type an expression first". | The program goes on. |
   | 2 return a value from frame N | The frame under the cursor returns that value to its caller now. The expressions left in that frame and in the frames inside it do not run. The value is the last one under the eval line, or the line is evaluated first. | The same. |
   | 3 go back to the top level | The program is left with its error. The window of the buffer closes. | The program is left. The window of the buffer closes. |

   `q` does what 3 does.
10. **The eval line (R2).** The line above the choices: `Eval in frame N (function): _`. `Enter` on the line evaluates the expression in the active environment of frame N and shows the result under the line. Shadowing is respected: a name that a `let` of that frame binds has the value of the innermost `let` that is open in the frame. The user can read and change any variable of the frame, and can call functions. Changes stay. The expression starts in the paused context of the editor of the owner (section 5.13). A new `(defun …)` on the line defines in the selected lexical environment. To replace a named function for the calls that come later, the debugger has a redefine command that names its target (section 5.13).
11. **Local variables.** Under the row of the selected frame: its parameters and the local variables of its active environment, with their values, in the short form.
12. **`debugger-command-failed`.** The rule for a failed command: the count of two, then the emergency abort (section 5.3).
13. **`debugger-interrupt`.** The stop command. It sends an interrupt request for an evaluation of its own owner (section 5.4, steps 10 to 12). In this phase it is an `M-x` command. The stop key of the TUI client is bound to it in Phase 3.

Checks for Phase 2, step 1 (one evaluator on the key path). Each one is a test.
1. The audit: a list of every start of T-Lisp that a key press can reach, with the kind of each one. The forms that still use the sync evaluator are the ones that only define. Every other form goes through the async evaluator, in each of `when`, `unless`, `and`, `or`, `condition-case`, `dolist`, `setq`, `defvar` and `return-from`. This is the measurement of section 3.2 with the opposite result.
2. The same through `funcall`, `apply`, `mapcar`, `filter`, `sort`, `run-hooks`, a macro body, `unquote`, `unquote-splicing`, the thunk of `make-promise` and the continuation of `promise-then`.
3. Under `async-let`, a thunk of `make-promise` that gives 7, reached inside `when` and inside a function that `mapcar` calls, gives 7 after the opening of the promise that is async (section 3.2 and 5.13). Before the conversion, both fixtures give "make-promise requires async evaluation; use async-let". After the conversion, both succeed if the proposed exception of section 5.13 is approved (7.9, decision 7). The fixtures have one expected result for each version, and they are not in a group that asserts the same behavior before and after.
4. `return-from` inside `when` leaves the function with its value.
5. The full test suite passes.
6. `quasiquote` on the async path: a pause and a resume inside an `unquote` and inside an `unquote-splicing`; a quasiquote two levels deep, where only the inner unquote is active; the order of two splices; an error inside an unquote. The result and the side effects equal those of the sync traversal.
7. `assert-error`: an operand that fails as expected gives true, and the debugger does not stop. An operand that succeeds makes the error of `assert-error`, and the debugger can stop there.
8. The insert handler on the async path: the lookup of the prefix of the keymap and the selection of the command, the four direct calls of `interp.execute` (`insert-handler.ts:40`, `:45`, `:171`, `:176`), keep their result and their order.
9. A promise that is assigned. `p` is bound to a promise that is not resolved. `(setq saved p)` runs through the async entry. Then `p` is resolved. `saved` is the object of the promise, and the outer result is the resolved value. Measured: that is what happens today (`evaluator.ts:2112`, `:369`). The same with a rejection: `saved` is the object of the promise, and the outer result is the error.
10. A subprocess that is slow, and a file operation that is slow, with another owner that edits and a debugger that receives a key: the event loop keeps running while they wait. The timeout and the error of each operation are as today (`shell-command`: a timeout of 30 s, `src/editor/tlisp-api.ts:1492`; `shell-exec-argv` at `:1531`).
11. Differential fixtures for promises. They assert the contract of section 5.13: a promise as a literal and a promise that a function returns, in an assignment, as an argument and in a consumer of promises; in a test for truth; at each boundary of an `async-let` that exists; on a rejection; and for the order of the side effects. Each runs on the path before the conversion and on the path after it. Each difference that is intended is recorded for approval.

Checks for Phase 2, the entry points. Each one is a test.
12. **Error pauses.** An uncaught error that is eligible for a pause, reached through the insertion of a character, through the newline and its hook, or through the activation of a mode, pauses in the owner that started it. The eval line works there, and choice 1 gives the value of the recovery.
13. **Explicit stops.** The three paths of check 12, and the code evaluated by `editor-eval-tlisp`, support a pause and a resume through a breakpoint, a step and an interrupt, as those features come.
14. **A failure that is consumed.** Valid input of `editor-eval-tlisp` whose code fails returns the hashmap of today, with `ok` false and the message (`src/editor/api/eval-ops.ts:121-132`). The latest diagnostic is updated. No report opens and no pause is made. An argument that is not valid fails at the boundary of the primitive, as today (`:78-86`). That is a different failure.
15. Nested execution keeps the ID and the owner of the evaluation that started it. Results, side effects and reports follow the policy of each boundary (section 5.7).

Checks for Phase 2, the pause. Each one is a test.
16. A key command fails on line L: the client shows the stack buffer within one second. The program is paused: a variable that is set after line L is not set yet.
17. The rows show the frames with their arguments. The selected frame shows the local variables of its active environment.
18. The program stops inside a `let` that is nested in another `let`, and one name is bound in both. With the cursor on the inner frame, the eval line gives the inner value of that name. With the cursor on the outer frame, it gives the outer value. Change the name in the inner frame and in the outer frame, choose 1, and the program ends with the changed values. The same when the outer frame is a suspended caller.
19. Type `(+ n 1)` on the line: the result shows, and the program is still paused.
20. Choice 1 with an empty line: the pause stays, and the line says why.
21. Choice 1 with a value: the stopped expression returns it, and the program ends with that value.
22. Choice 2 on the second frame: the caller of that frame receives the value. The expressions left in that frame are not done, the frames that the signal passed are off the stack, and their environments are released.
23. Choice 2 on a frame above a `mapcar` call: `mapcar` returns the value, and it has no frame left on the stack.
24. Choice 2 on a frame that is not alive: refused, and the pause stays.
25. Choice 3, and `q`: the program is left. The status line shows the error. The mode, the buffer and the layout are as before the pause.
26. Handlers. The rule of the interpreter does not change: today only `error` and `t` match (`evaluator.ts:2359`).

    - An error under a clause that matches: no stop. The handler runs.
    - An error under a clause that does not match: the program stops inside the failing function. Its local variables can be read and changed on the eval line, and choice 2 is offered for that frame.
    - A clause in an outer frame matches: no stop.
    - A clause does not match and a clause further out matches: no stop.
    - An error inside a handler body: the same rule, with the boundaries that are still active at that point.
    - `assert-error` around the failing expression: no stop, and it returns true.
    - `assert-error` around an expression that succeeds: the program can stop at the error that `assert-error` makes.
    - Two forms that consume errors, one inside the other: the inner one consumes the error, and the outer one is not reached.
27. Stay paused for 40 seconds: the client shows no error line, and `Continue` works.
28. E2 is paused. E1, of the same owner, is parked after an external wait. Another owner, B, has work that can run. `Continue` in E2: its key request answers once, and it does not wait for either evaluation. The saved layout is put back before ordinary work of the owner runs. E1, B and E2 then get slices in the order of the queue. No execution holds a slice while it waits for queued work. No late end of a request overwrites a state. Each request gets one answer.
29. Two keys sent in one piece of data during a pause: both are handled, in order.
30. The key of the paused command, pressed again during the pause: the command does not run again. The key is a key of the debugger.
31. An error in an `unquote`, in an `unquote-splicing`, in the thunk of `make-promise` and in the continuation of `promise-then`: the program stops at the failing expression, on the stack of its own evaluation, and the error in the buffer is the original one.
32. An external wait longer than the time limit of the client (30 s): the request of the key press answers once at the start of the wait. The client shows no error line. While the evaluation waits, another tab edits a buffer. When the wait ends, the evaluation changes a buffer under its own frame. The frame of the other tab is not changed by it. `workspace-switch` is the operation of the test.
33. After `Continue`, the resumed evaluation begins an external wait. The request of `Continue` has answered already. The evaluation ends later under its own owner, and nothing is written to that request.
34. Two clients (R9). Pause in A. In B: type text, switch buffer, and run a command that fails. The buffer of B shows the frames of B only. The buffer of A does not change. In B, set a global variable. In A: type an expression and choose 1. The program of A ends with the expected result, and it sees the new value of the variable. The buffer of B is as B left it.
35. Two clients, both paused. Each buffer shows its own frames. Continue in A: B is still paused. Disconnect B: the buffer and the record of B are gone, and the layout of A is as it was. Continue in A: it works.
36. `tmax -e` with an error, with no frame: the error returns to the caller. No pause. The daemon answers the next request.
37. The client disconnects during a pause: another client keeps working, and the pause record is gone.
38. Failures, one test for each:

   - One debugger command fails: the error shows, and the pause stays.
   - Two commands fail in a row: the pause ends, the frame is as before, and `*Messages*` has the error and the two failures.
   - A command fails, then a command succeeds, then a command fails: the pause stays.
   - A typed expression fails: the error shows under the line, and the pause stays.
   - A breakpoint condition fails: the program stops, and the buffer shows the error.
   - A log mark fails: one line in `*Messages*`, and the program goes on.
   - `debugger-enter` fails: the pause ends at once, and the status line shows the original error.
   - `debugger-command-failed` fails: TypeScript ends the pause once, and `*Messages*` has the failure.
39. An error inside a `when` form, and an error inside a function that `mapcar` calls: the program stops at the expression that failed. That frame is alive and accepts typed code.
40. An error in a macro body: the program stops inside the macro, the phase is macro, and the arguments of the macro call are in the buffer.
41. An error in a callback: no pause. It makes a report.
42. The single-process editor: the buffer is drawn at the pause, and each debugger key is drawn.
43. `execute` never pauses.

Checks for the interrupt and for the end of a request, with real TUI clients. Each one is a test. In this phase the interrupt is asked for with `M-x debugger-interrupt`. The stop key comes in Phase 3.
44. Client A starts a program that computes for a long time and has no external wait. The user runs `M-x debugger-interrupt` in A. The stack buffer of A shows the pause within one second. The buffer names the evaluation that was stopped, E3, and its frame. Choice 1 goes on, and the program ends with the result of the run without a stop.
45. While E3 runs, a key of client B is answered within one second, and the buffer of B is not changed by E3. The command in B, with no evaluation of B running, says that nothing runs for that owner. The command in B never stops E3.
46. An interrupt that arrives after its evaluation has ended does nothing, and it does not reach the next evaluation of that frame.
47. A program that is loading a module cannot be interrupted until the module is loaded.
48. A key command that computes for a long time and has no external wait answers once at its first yield, before 30 seconds. The client shows no error line. The evaluation goes on under its owner and ends with its result.
49. A key that arrives in the same piece of data as a request that waits: the key is handled at once.
50. A long `eval` returns its value, exactly once, after more than 30 seconds. A long `eval` that fails returns its error, exactly once.
51. The client disconnects during a pending `eval`: no answer is sent later, and the daemon answers the next request of another client.
52. The single-process editor: an error pauses the program, the buffer is drawn, a debugger key runs, and `Continue` goes on. At shutdown, a suspended evaluation is aborted, and the pause, the report and its buffer are gone.
53. Choice 2 on an outer frame, through two nested calls and a native call (`mapcar`): the chosen frame returns the value, the calls that the signal passed are off the stack with their environments released, and the expressions that were left do not run.
54. An inline `defmodule` that an async evaluation reaches, with a side effect and a function call in its body: a breakpoint stops in the body, choice 1 goes on, and the order and the result are as without the stop.
55. A module loaded through the sync loader: a breakpoint on a top-level form of that module is not taken while it loads, and the status line says so.
56. Quit during a pause, in the daemon with the TUI client and in the single-process editor: the editor quits, and the paused evaluation is left. No report opens.
57. Two evaluations of one owner. E1 waits for a file. E2 pauses. The wait of E1 ends. E1 stays parked, and it does not replace the pause or the layout of E2. `Continue` in E2: E1 and E2 get slices in the order of the queue. Then E1 fails and pauses. Each evaluation can end on its own, and each closing of the debugger puts back the layout of the execution. The same with E2 abandoned, and with a disconnect of the owner.
58. A hook that fails: the program pauses. The pause is abandoned: the next hook runs, as without a debugger.
59. A selected-frame return and a quit pass through the boundary of a hook and through `editor-eval-tlisp` without being converted: not into a warning of a hook, and not into a hashmap with `ok` false.
60. Tabs of one client (R9), in one real TUI client. Tabs A and B in one workspace. A pauses. The user switches to B, inserts text, switches buffer and runs a command. Back in A: the evaluation and the debugger of A are as they were.
61. Two tabs of one client, both paused. `Continue` in A without resuming B. Tab B is closed: the layout and the evaluation of A are not changed.
62. While A is paused, a finite expression typed on its eval line crosses several yield budgets. Before it ends, an editing request of another client is answered within one second. Another tab of the client of A stays usable. The expression shows its result, and no second debugger opens.
63. The typed expression is cancelled at a yield. The original pause, the selected frame and the live environments are still there.
64. The eval line and the context of the editor (section 5.13). `(buffer-text)`, the cursor and the mode give the captured context of the owner, and a change of them stays in that context. A switch of buffer from the eval line, an expression that yields, an expression that fails, and another owner that works during the yield: the context of the program and the view of the debugger are both right. A captured buffer that was deleted: the error is on the eval line, and the pause stays.
65. Redefinition (section 5.13). A `(defun …)` on the eval line defines in the selected lexical environment. After the redefine command, a caller that already exists resolves the replaced name to the new function. A qualified and an unqualified module export are replaced after the index was populated. A function value that was saved keeps the old object. A frame that is already running keeps its old function.
66. An independent callback and its view (section 5.14). The owner is paused, and two reports are open. A filter reads its current buffer, switches buffer, edits and yields, then goes on. Its reads and its edits follow the view of the callback. The two windows of the debugger and their cursors are as they were. The program that goes on receives its own saved view. The same with a captured buffer that was deleted.
67. With a real client (section 5.5 and 5.15): a pause is published, and its request is answered with the state of the debugger. `Continue` answers once and does not wait for the program that it resumes. While the pause is open, another owner works. The saved layout is put back before ordinary work of the paused owner runs.
68. A promise that rejects (section 5.6 and 5.11). A symbol that is bound to a promise that rejects is an expression of a `progn` that is not the last, and then the last one. It is inside a `let` that shadows a binding of a `let` around it. The report holds the location of the symbol, the inner binding, the original error, and the right owner. One pause. The same rejection inside `condition-case`: no pause.
69. Publication in the single-process editor (section 5.6), on the real path from the change of the state to the draw. The owner is switched, and a view of the debugger is built with several updates. No state in between, and no state of another owner, is drawn. The complete view is drawn before the key handler of the paused key returns. The same after a failure in the construction: the state that is restored is consistent, and it is drawn.

### 6.6 Phase 3: stop where you choose

Built, in TypeScript:
1. **The stop mark (R7).** One check at the boundary of an expression visit on the async path (`evalInternalAsync`, `evaluator.ts:409`). Every visit of an expression enters there once (section 5.11), atoms included. With no stop armed, the check is one test of a flag. With a stop armed, the check compares the source identity, the line and the kind of the expression with the armed stops. Nothing is written into a function, and no definition changes. So the program runs as it is, and nothing stays instrumented after debugging. Here the design does not follow edebug (section 4.2.2), which reads the function again and changes it.
2. **The function-entry stop.** A breakpoint on a function name stops after the arguments are bound and before the first expression of the body runs (`evaluator.ts:1120`, `:1155`).
3. **Armed stops as a fact.** T-Lisp keeps the breakpoints. It gives the armed stops to TypeScript with one primitive: a function name, or a source identity and a line, with a condition or a log expression.
4. **Step marks.** Three kinds, each armed for one step: into, over and out.
5. **The gutter.** The gutter that shows line numbers today (`renderGutterLine`, `src/frontend/render/gutter.ts:21`) takes one more fact from the editor state: the lines that carry a mark.

**Where a program can stop.**

- An *executable location* is an expression that has a source identity and a line, and that the async evaluator evaluates. A symbol and a literal are executable locations when the program evaluates them: a body that is one symbol, or one number. The stop mark does not stop at the syntax of a form: the word `if`, the head of a call, the parameter list of a `let`, the clause heads. Nor at quoted data.
- A *visit* is one evaluation of one expression. Each visit is a new entry into the expression.
- A *line encounter* starts at the first eligible expression that is reached on the line of a breakpoint. The expressions nested in that expression on the same line are passed, until the root expression of the encounter returns. A sibling expression on that line, and a later call, start a new encounter.
- `while` is a special case. The entry of the `while` form and its test do not start an encounter for a breakpoint on the line of the `while`. Each entry into its body starts a new encounter, also when the body is on the same line. The last test, which is false, causes no stop.
- A resume suppresses the stop event that is being resumed. It does not suppress a later encounter.
- An expression of a macro expansion is not a place where a line breakpoint or a step stops. The provenance of section 5.11 is the rule. The buffer does not show expanded code.

Built, in T-Lisp:
6. **Breakpoints (R5).** Commands to set and to clear a breakpoint on a function name, and on the line under the cursor. A marker in the gutter. An optional condition. Breakpoints last as long as the daemon. They are not saved to a file.
7. **A condition.** A T-Lisp expression, evaluated in the active environment of the stopped frame with the variable of 5.2 set. Nil: the program goes on, and nothing shows. True: the program stops. An error: the program stops at that breakpoint, and the buffer shows the error (section 5.3).
8. **A log mark (R6).** Set on the line under the cursor, with an expression. The file is not changed. When the interpreter reaches the line, it evaluates the expression in the frame and writes `file:line: value` to `*Messages*`. Then the program goes on. A log mark lasts as long as the daemon.
9. **Stepping (R7).** The step commands run only while the program is stopped. The target of a step is named from the stopped visit and from the depth of its call.

   **Eligibility.** A step works on source lines inside dynamic calls. When a step is armed, it records, for each call frame, the source line of the encounter that is current there. The visits left on that line are skipped: a nested argument expression, and a sibling form on the same line. The arguments of a call are evaluated before the called function is entered (`evaluator.ts:1840-1855`), and those visits can be on the line of the caller. A different source line is eligible. A new encounter of the body of a loop is eligible, although its number is the same. `over` also passes the calls that are deeper. `out` passes the selected call and the calls inside it, and skips the rest of the encounters that were active in the calls above it when the step was armed. `into` may enter an ordinary function that is called on another line. Call IDs tell recursive calls apart. The source identity is part of every comparison of lines. These are rules for steps. A line breakpoint keeps its own rule of sibling encounters.

   | Step | Stops at |
   |---|---|
   | into | the next eligible expression on another source line, also inside a called function |
   | over | the next eligible line in the selected call or in a call above it, skipping the calls that are deeper and the visits left on the same line (above) |
   | out | the next eligible expression in a frame above the selected frame. The selected frame and the frames below it are passed |

   When the stopped line is reached again in a new encounter of the body of a loop, it is eligible, although its number is the same. A step that reaches the end of the program ends without a stop. A step out aims at the nearest caller that was retained. When a tail call has replaced the selected frame, the step out goes on until the control reaches the nearest caller that was retained, or until the end of the evaluation. It does not make the frame that was replaced again (section 8, question 3). Whether a tail call replaces its caller on the converted key path depends on the decision on tail calls, which is open (section 4.1.1, and 7.9, decision 2).

   For the fixture below: the argument `i` inside `(child i)` is skipped, and the second entry into the body of the loop is the next stop of `over`. From `child`, `out` skips the rest of the encounter of line 5 in the caller.

**The lines of the tests.** The tests of the line breakpoint and of the steps use this program, with these line numbers in the fixture:

   ```lisp

   1 (defun child (x)

   2   (+ x 1))

   3 (defun run ()

   4   (let ((i 0))

   5     (while (< i 3) (setq i (child i)))

   6     i))

   ```

- A breakpoint on line 5, and `Continue` after each stop: the stops are on line 5, line 5, line 5, and then the program returns 3. There is no stop at the entry of the `while` and none at the last, false test.
- From the first stop on line 5, a step into stops on line 2. From the first stop on line 5, a step over stops on line 5, at the second entry into the body.
- From a stop on line 2, a step out stops on line 5, at the next entry into the body.
- A second program has a caller of several lines with an expression after the call. A step over and a step out land on that following line.
- The result and the side effects equal the run without a stop.
- Each test of a breakpoint and of a step starts with a fresh run, so that its sequence of stops does not depend on the commands of an earlier test.


Checks for Phase 3. Each one is a test.
1. A breakpoint on a function name: the program stops before the first expression of the body. The row shows the arguments. Choice 1 goes on. The result of the program is the same as without the breakpoint.
2. A breakpoint on a line: the program stops there. After it is cleared, it does not stop. The marker shows in the gutter, and it goes when the breakpoint is cleared.
3. A condition that is nil three times and true the fourth time: the program stops at the fourth call. A condition that fails: the program stops, and the buffer shows the error of the condition.
4. A condition that calls a function with a breakpoint: the program does not stop in that function (5.2).
5. Step into, over and out, with the stop sequences of the fixture program (check 17).
6. A body that is one symbol, and a body that is one number: a breakpoint on that line stops there, and a step into stops there.
7. A step out of a function whose caller has one call as its body: the step goes on to the frame above and stops on its next eligible expression. When there is none, the program ends and nothing stops.
8. A `while` on one line that runs three times, the line 5 of the fixture. A breakpoint on that line: three stops, one for each entry into the body, and none inside the nested expressions of one entry. No stop at the entry of the `while` and none at the last, false test.
9. A stepped function writes a file and sets a variable: the file and the variable are as in the run without stepping. The function value is the same object after the steps as before.
10. The implementation of a macro and the code it generates (section 5.13). A breakpoint on a line of the definition of the macro does not stop while the macro runs, so not during the expansion. A breakpoint on a line of the syntax that the macro generated does not stop while that syntax runs, also when that syntax keeps a position in the definition of the macro. A step stops at the call, and not in the expansion. An error in the implementation of the macro, and an error in the generated syntax: each stops the program there, with the real failure location.
11. Four macros: one that returns syntax quoted in its own definition, one that splices an argument from the call site into a call, one whose expansion is another macro call, and one whose expansion calls an ordinary function. In each: a step stops at the macro call; it stops in the body of the ordinary function when there is one; and it stops nowhere in the definition of the macro. An ordinary function that the generated syntax calls can be stepped into. An error during the expansion and an error in the generated code each report their real failure location.
12. A branch of `if` that is one symbol, and a branch of `cond` that is one literal: a breakpoint on that line stops there, and a step stops there.
13. **The cost of Phase 3.** The same fixed editor fixture and the same key command run before Phase 3 and after Phase 3. No breakpoint, step, log mark or interrupt is armed. The command evaluates a fixed T-Lisp loop of 10,000 iterations with a function call, a conditional and a local binding in the body. So it measures the check of each expression and the bookkeeping of the stack.

   - The same version of Bun and the same machine. Each revision is warmed up with 20 runs. Then 100 timed runs are collected for each revision, baseline and candidate alternating in batches of 10. The median and the p95 of each revision and the raw samples are reported.
   - The median of the candidate may be at most 5 percent above the median of the baseline. The whole paired run is made twice, and both must pass. When the medians of the baseline differ by more than 3 percent between the two runs, the result is inconclusive and the run is made again when the machine is quieter.
   - The benchmark command and the fixture are part of the implementation. The time of one key press is reported again with the yield interval of section 5.6, so that the cost of the yield is measured and not guessed.
   - **The gate of the completed debugger** (section 5.13, and section 4.1.1). With the debugger on and no stop armed: the same workloads and the same thresholds, against the baseline after the conversion and before the instrumentation. The change from the original baseline before the conversion is reported too. The benchmarks of today are not enough for it: the benchmark of the keys of normal mode runs `j`, `k`, `l` and `h` through `handleKey` only (`bench/micro-keynorm.ts:24`), and the benchmark of T-Lisp uses the sync `execute` (`bench/micro-tlisp.ts:53`).
14. A log mark on a line that runs three times: three lines in `*Messages*`, and no stop. A log mark that fails: one line, and the program goes on.
15. A breakpoint and each step, each time inside `when`, inside `and`, inside `condition-case`, inside `dolist`, and inside a function that `mapcar` calls: the program stops on the line listed in the test, the local variables are shown, and the result and the side effects equal the run without the stop.
16. A breakpoint on a top-level form of a module that is loaded through the sync loader: not taken while it loads, and the status line says so. The inline `defmodule` check of Phase 2 passes also with a breakpoint.
17. The fixture program above. A breakpoint on line 5 with `Continue` each time: 5, 5, 5, then 3. Step into from the first stop: 2. Step over from the first stop: 5. Step out from a stop on line 2: 5. A caller of several lines: step over and step out land on the line after the call. The result and the side effects equal the run without a stop.
18. Stop, then the client disconnects: as in Phase 2.
19. The stop key of the TUI client runs `debugger-interrupt`. The interrupt checks of Phase 2 pass again with the key.
20. Arguments on the same line as their call, two calls that are siblings on one line, an argument of several lines, and a recursive function: the stops are the lines listed in the test. Call IDs tell the recursive calls apart.
21. A condition of a breakpoint that computes for a long time, and an expression of a log mark that computes for a long time: while each one runs, a key of another client is answered within one second. Each one yields at each budget, keeps its state across the yield, and ends with its result. No debugger opens.
22. A step out with a caller that was retained: it stops on the next eligible expression of that caller.
23. A step out with a caller that a tail call replaced, on the converted key path: the step goes on until the control reaches the nearest caller that was retained, or until the end of the evaluation. It does not stop in the frame that was replaced.

### 6.7 Phase 4, later: go back

Run an earlier frame again. The work that the program has done is not undone. R9 holds for every phase and is tested with two tabs.

A restart observes the environments as they are at that moment, with their changes. It does not undo side effects, unless a later design supplies snapshots of them and puts them back (section 7.4, the four capabilities of a frame).

**The lifetime of a restart (a proposal).** To use an earlier frame again can call its continuations out of their order of allocation: the last one allocated is no longer the first one called. So a continuation cannot be assumed to live as long as an ordinary frame of a stack (`REVIEW/interpreter-suspension-research.md`, section 1). That report calls its own analysis a design that was not tested, so what follows is a proposal and not a property of tmax that was measured.
- A design of the restart keeps the entry continuation that was selected and its arguments until the pause ends, or until the frame can no longer be restarted.
- It says whether the entry can be used once or again. The recommendation is one use for each attempt of a restart, and a new entry record for an attempt that follows. That makes the owner and the cleanup testable.
- The entry is released when the program is resumed, when it is abandoned, and when the client disconnects.
- Each restart runs its cleanup exactly once, and says how the environments that can change and the side effects already made are observed. To use a frame again does not undo the side effects.

## 7. The base of the debugger: findings and directions (2026-11-27)

This part was added after the first review loop. It holds what codex and three research reports found about question 6, a correction to section 3, a comparison of the designs, and the decisions that are open. The grading loop in section 11 did not see this part. Sources are in section 10.10.

### 7.1 What question 6 asks

Section 8, question 6, asks the user to confirm one change before phase 2 is built: every T-Lisp reachable from a key press moves to the async evaluator. The user said they would read it first. On 2026-11-27 the user asked for the question to be put to codex, and for a check against other systems, "to be sure we aren't missing any options or gotchas".

### 7.2 Corrections to section 3

Codex checked section 3 against the source. Three statements were too broad.

| Section 3 said | The source shows | Evidence |
|---|---|---|
| About 1,214 forms run on the path that cannot wait | The number reproduces as a text count (1,214 by text, 1,161 as list heads outside comments and strings, in 156 files). It is a count of how common the forms are. It is not a count of places where the debugger cannot stop. It leaves out assignment, higher-order calls and macros | `REVIEW/codex-question6-review.md`, part 1 |
| Normal mode starts its command on the async evaluator | Normal mode also runs T-Lisp on the sync evaluator before the command starts: for splash clearing, pending-state queries, keymap lookup and recording. Some of these call editor logic written in T-Lisp | `src/editor/handlers/normal-handler.ts:48`, `:58`, `:65`, `:225`, `:253` |
| The debugger will stop anywhere | The proposal keeps the module loader sync. A module body can hold any form. A key press that loads a module is an exception to the rule | `src/tlisp/module-loader.ts:107`, `src/tlisp/evaluator/module-forms.ts:262–265` |

Two more facts came out of the reviews:

- **The sync tail-call trampoline is not a stack machine.** It stores the next tail call (`{ type: "tail-call", funcExpr, argExprs, env }`), and nothing else. Each pass of its loop still calls `this.eval` for the function expression, for each argument and for the body. So it is "a loop with recursion inside each pass", not a flat loop over a data stack. Evidence: `src/tlisp/evaluator.ts:312–342`, `src/tlisp/types.ts:197–202`.
- **The async path does not keep constant-space tail calls today.** An async lambda body calls `evalAsync` normally, and async application makes the call without a tail record. Evidence: `src/tlisp/evaluator.ts:1155`, `:1834–1858`.

### 7.3 What could change in T-Lisp behavior

No `.tlisp` file needs to change for either design. Behavior can still change by accident. Codex named these constructs, with the place in the code:

| Construct | What could change |
|---|---|
| Tail calls | Constant-space tail recursion is lost on a path that keeps its callers. The editor has real recursive code: Fikra collects thread rows recursively (`src/tlisp/core/fikra/thread.tlisp:542–548`) |
| `sort`, `stable-sort` | JavaScript's `Array.sort` cannot wait for a comparison. An async or a resumable sort must be written, and the order of comparisons may change |
| `funcall`, `apply`, `mapcar`, `filter` | Callback order and error information. The current helper discards error metadata (`src/tlisp/stdlib.ts:322–336`) |
| `when`, `unless`, `and`, `or` | Short-circuiting and the exact return values |
| `condition-case`, `assert-error` | They consume errors on purpose. The debugger must not stop on an error that they handle |
| `setq`, `set!`, `defvar` | A value may be a promise before it is stored |
| Promises and `async-let` | Async evaluation and async input mode are two separate switches. Moving to the async evaluator does not turn async input on (`src/tlisp/async.ts:6–17`) |
| Hooks and mode activation | Hook order, and the policy of logging a failed hook and running the next |
| Process filters and sentinels | The order of output events |
| Macros and quasiquote | The two environments (macro and caller) and the order of side effects |
| Tail position | The tail flag is not passed through `when`, `unless`, `and` and `or` today (`src/tlisp/evaluator.ts:2037`, `:2057`, `:2532`, `:2554`) |

Rule from codex: "Do not silently change these language rules as part of debugger plumbing." Each intended change gets its own stated contract and tests.

#### 7.3.1 Runtime decision: common contracts and comparison (added in the regrade, round 2)

The experience of the debugger is approved: 5.1, 5.2, the requirements, and the phases. The execution design that carries it was chosen on 2026-11-29: design A, the async evaluator. Sections 5.3 to 5.15 and phases 2 and 3 (section 6) are written under it.

**The decision.** The debugger runtime base was an open decision among A, an async evaluator; C1, an explicit stack machine; and E, an evaluator returning a value or suspension. The user chose A on 2026-11-29. Tail-call behavior, the loading of a module and the time of the runtime change are open (7.9).

**The contracts that hold for every design.** A comparison is fair only when every design is judged under the same assumptions.
- **Live records of the Lisp stack.** The frames and the environments of the Lisp stack are kept as explicit records, apart from the frames of the host. The records of the trace of today show that this is possible (`src/tlisp/debug-state.ts:23`, `src/tlisp/evaluator/function-calls.ts:110`). No design below depends on a stack trace of the host for the stack of the debugger.
- **A scheduler and yields.** No design gives R9 by itself (7.4). Each one needs the scheduler and the yield point of sections 5.5 and 5.6, so that the other owners keep working.
- **The native loops that call back.** The higher-order builtins, the hooks, the sort and the load of a module must pass a suspension on, get a replacement that can be suspended, or be documented boundaries.
- **The handlers of errors and the cleanup.** A pause and a resume keep them.
- **A restart of a frame.** No design gives it automatically. For each one it needs an entry record with the arguments, a cleanup exactly once, and a policy for the environments that can change and for the side effects (7.4, the four capabilities of a frame). For A it is possible in principle with a signal of a restart that aims at one frame. For C1 it needs transitions that are validated. For C2, D and E it was not analyzed.
- **The native calls that block.** A native call that blocks the event loop stops all the work until it returns: no key of the debugger, no request of another client. No design interrupts it with a yield of an expression. For each design, the operations on subprocesses and on files must be made suspendable, or be listed as boundaries with their limit (section 5.6).
- **The semantics of promises.** Two modes, by the origin of the evaluation (section 5.13).

**The designs under the same assumptions.**

| Design | Live records of the Lisp stack | Scheduler and yields | The native loops that call back | Handlers of errors and cleanup | Restart of a frame | A measurement in tmax |
|---|---|---|---|---|---|---|
| A | kept in the calls that are suspended | needed | converted one by one, or replaced | kept by the call that is awaited | not automatic. Possible with a signal of a restart that aims at one frame (more machinery) | none |
| C1 | the frames are plain data | needed. A tight loop of the machine still blocks the event loop (7.6) | become steps of the machine | must become steps of the machine | not automatic. Possible with transitions that are validated, an entry record and a cleanup (more machinery) | none. The proof of 7.7 is not a measurement of tmax |
| C2 | possible with explicit records. The frames of a JavaScript generator alone are opaque | needed | each one must become a generator | inside the generator | not automatic. Not analyzed | none |
| D | only what the worker reports | the event loop of the editor is free. The pause, the interrupt and the owner still need a design | a protocol across threads | inside the worker | not automatic. Not studied | none |
| E | kept in the continuations, if they keep live records of the environments | needed | must pass a suspension on, or be documented boundaries | must be kept by the continuations | not automatic. Not analyzed | none |

**Four approaches that are not a design of the runtime.** Each one is useful. None of the first three gives R3 and R7 by itself.
- **Record and browse.** The program records what it does, and the user reads it later. It is good for a post-mortem. It cannot give the live continuation of R3, and it cannot give the stepping in the real interpreter of R7.
- **Instrumentation of the source.** Marks are put into the forms, as edebug does (section 4.2.2). It can place stops in the forms that are instrumented. It needs a coverage of the macros. To satisfy R3 and R7, the execution that is active must still pause. It is also usable as a technique next to a design of the runtime.
- **Restart and skip.** The program is run again from an earlier point, and some work is skipped. A replay can repeat side effects, and it can rebuild another state. So it fails R7, and it cannot give the live continuation of R3.
- **Delimited continuations of the host.** A delimited continuation of the host could capture the computation that is pending up to a prompt that is chosen at run time, and resume it. JavaScript on Bun has no general facility to copy the stack or to take a delimited continuation (`REVIEW/interpreter-suspension-research.md`, section 2, and the comparison at its end). So it is not an option of the runtime that is directly available. To build the same control explicitly needs continuations that are transformed, as in E, or an explicit machine, as in C1. The boundaries of the prompt and the cleanup still need a design. So it is not an independent candidate at the level of the host in this comparison. Added in the regrade, round 3.
- **To unwind with the frames retained.** A throw of a suspension can give the control back to the scheduler. But to keep records of the frames that can be inspected does not keep the execution of JavaScript that is pending. A resumption needs a state of explicit continuations, or a replay. With explicit continuations, it has the same representation of the control as E or C1. A replay that skips the work before must account for the intermediate results and the side effects, and it does not preserve R7 by itself. The handlers of errors and the cleanup must tell a suspension from a real unwind, and run exactly once on a real exit. The native callbacks must pass the suspension on, or stay boundaries. The cost of the exception and of the capture must be measured in tmax: no number on this machine establishes its performance. The research attributes this approach, and the limits of a replay, to Lively Kernel (`REVIEW/interpreter-suspension-research.md`, section 8). The list of the ways to pause names it without a measurement for tmax (`REVIEW/async-runtimes-research.md`, the list at its end). Added in the regrade, round 4.

**Three readings corrected.**
- **The callback (7.6).** The gotcha says that a timer or an output of a process sees the buffer of the debugger. The policy: an independent callback captures the session of the editor that started it, its workspace, and a view of its own: its current buffer, its window, its cursor and the state of its context. It never inherits the report buffer because the debugger is visible. At each scheduled slice the view of the callback is loaded. Its changes are published to that view before a yield or before the end, and then the view of the debugger of the owner is put back. When the callback goes on, the latest view that it published is loaded again. The contents of the buffers stay shared by the rules of the workspace. The selection of the view and the state of the cursor are apart. When the captured buffer or window was deleted, the policy of the editor for a target that is not valid applies. Added in the regrade, round 3. The contract is in section 5.14.
- **Generators (C2).** The frames of a JavaScript generator are opaque. Explicit records of the frames and the environments of the Lisp stack can still give inspection and a change of bindings. They do not give a rewrite of the execution of the host that is pending, and they do not give a restart of a frame.
- **A worker (D).** To move the one interpreter into a worker does not need a second interpreter. The primitives of the editor and the callbacks need a protocol across threads. The pause, the interrupt, the owner and the state of the editor that is shared still need a design. The option d of the review is another design, a separate interpreter in a worker. That one contradicts the "no second interpreter" of 5.1. The main table in 7.4 was corrected on 2026-11-28 in review.

**One current statement for each candidate.** Added in the regrade, round 5, and made current in round 6. These statements agree with the table of the capabilities of a frame and with the readings corrected above. The main table in 7.4 and the bullet in 7.5 were corrected on 2026-11-28 in review. They agree with the statements here now.
- **A restart with A.** Not automatic. Possible with more machinery: a signal of a restart that aims at one frame, an entry record, a cleanup exactly once, and policies for the environments and for the side effects.
- **A restart with C1.** Not from frames of plain data alone. It needs an entry continuation, transitions that are validated, a cleanup, and a policy for the environments and for the side effects.
- **Inspection with C2.** The frames of a generator are opaque. Records of the frames and of the environments of the Lisp stack, kept apart, give inspection and a change of bindings.
- **D, a worker.** To move the interpreter that exists into a worker does not need a second interpreter. The primitives of the editor, the callbacks, the owner, the pause and the interrupt need a protocol across threads, and a design.
- **The coverage of A and of C1.** It is conditional on the scheduler, the yields, the boundaries of the native calls and the other machinery above. Neither design alone gives R9. A native call that blocks is an exception for each one until it is converted.
- **SqueakJS.** The report that is available holds evidence in words and evidence in numbers that do not agree. Its measurements and its comparators must be verified before a ratio is quoted. They do not measure tmax.
- **E** is in the comparison since the regrade, round 1 (the row that was added in 7.4, and the table above).
- **Performance.** No claim of performance is made for any design until it is measured in tmax.

**Where the gates are.** The conversion of the runtime has a gate of its own before any instrumentation (section 6.3 and section 5.13). What codex requires before it approves A or C1 is in 7.8.

#### 7.3.2 How to read the execution and comparison contracts (added in the regrade, round 6)

- **Sections 5.3 to 5.15 describe design A**, the async evaluator. The user chose it on 2026-11-29 (7.9, decision 1). They can be built. The performance limits must hold before the runtime change lands, and when it lands is open (7.9, decision 4).
- **What needs an approval.** Three texts of this document are proposals that wait for the user: the exception for promise values of section 5.13, a change of the language (7.9, decision 7); the revisions of R4 and R9 of section 4.1.1 (7.9, decision 6); and any other change of a rule of the language, which needs an approval on its own. Section 5.15 lists them.
- **The columns of the comparison.** A capability is "automatic" when the design gives it from what it holds. It is "possible with more machinery" when a mechanism that is not part of the design can give it. The tables say which of the two they mean. For a restart of a frame, no design is automatic.
- **The current contracts.** The table in 7.4 is the current comparison, with the summary and the matrix below it and the details in 7.3.1. It was corrected in place on 2026-11-28 in review. The tables in 7.3.1 and the sections 5.3 to 5.15 are the contracts that hold now. What a statement said before it was corrected is in the record of the regrade in section 11.
- **One sequence for a publication and for a promise that rejects.** The three parts (the evaluator, the scheduler and the two frontends) each hold their inventory in sections 3 and 5. Here they are one sequence.
  1. A promise of T-Lisp is made. The expression that made it, its location in the source, its active lexical environment and the ID of the evaluation are retained.
  2. The opening of the promise releases the slice while it waits.
  3. When the promise is fulfilled or rejected, the slice of the evaluation is taken again, and its owner is loaded. Only then is the result looked at.
  4. On a rejection, the location of the expression is attached to the error, and its active bindings are captured before the unwinding. A location of the failure that is more specific is kept. The policy for a caught error and for a pause is applied there. The original rejection is kept.
  5. A complete view is built: the owner is loaded, and the view of the debugger is made.
  6. The view is published as one transaction. The notifications are held while it is built. One notification is sent for the owner that is meant to be visible. A draw reads the last state that was published. On an error, the guard is released, and the restored state is published.

#### 7.3.3 Decision and acceptance authority (added in the regrade, round 7)

| Kind of statement | Where it has its authority |
|---|---|
| The requirements as the user approved them | 4.1. The text is not changed |
| The limits of what a requirement can mean, and the revisions that wait for an approval | 4.1.1 |
| The experience of the debugger as it is designed, under design A, chosen by the user on 2026-11-29 | sections 5.3 to 5.15 |
| The tests that can be seen | section 6, and the tracker copy, which summarizes the same tests |
| The comparison of the candidates | the table in 7.4, with the summary and the matrix below it, and the details in 7.3.1 |
| The decisions | the section "Decisions of the user" at the top, with 7.9 and 5.15. Decided on 2026-11-29: the base, phase 1, the scheduler first. Open: tail calls, the loading of a module, the time of the runtime change, the revisions of R4 and R9, the exception for promise values |
| What a statement said before it was superseded | section 11 |

### 7.4 The designs compared

Five designs can make the sync path pausable. "Frame" here means a record of work that is still pending.

| Design | How it works | Stops anywhere | Can inspect and change the stack | Can rerun a frame | Cost in tmax |
|---|---|---|---|---|---|
| **A. Every form returns a promise** | A pause is a promise that resolves on Continue | Yes, except in the loading of a module in sync, and except in a native call that blocks until it is converted | Yes, if live frames are kept | Not automatic. Possible with more machinery: a signal of a restart that aims at one frame | Extend the existing async evaluator. Each sync escape in it must be converted. Tail calls keep constant space if the async driver carries the next call as a raw result (open: 7.9, decision 2). Speed not measured. Chosen by the user on 2026-11-29 |
| **B. Stop only where the code can already wait** | Leave the interpreter as it is | No | Partly | Not automatic. Not studied | None to build. The debugger has large blind regions |
| **C1. One explicit stack machine** | `eval` becomes `step(state)`. A pause is "stop calling step" | Yes, at every step, with scheduled yields | Yes, with records of the frames and of the environments. Frames are plain data | Not automatic. It needs an entry record, transitions that are validated, a cleanup, and policies for the environments and for the side effects | A control-flow rewrite of most of the evaluator (about 50 control-flow sites, 20 to 30 frame kinds). Builtins that call Lisp become steps |
| **C2. Generators** | `eval` yields to pause | Yes | Not from the generator frames alone: they are opaque. With separate live records of the Lisp frames and environments: yes | Not automatic. Not established | A rewrite, and every builtin that calls Lisp becomes a generator |
| **D. Worker thread** | The interpreter blocks on another thread | Only where the worker polls | Only what the worker reports | Not automatic. Not studied | Editor state lives on the other thread. Bun's worker API is "still experimental". Moving the one interpreter into a worker does not need a second interpreter. The primitives of the editor, the callbacks, the owner, the pause and the interrupt need a protocol across threads |

**What a blocking native call means for the coverage of A.** While a native call that blocks the event loop runs, nothing else runs: no key of the debugger, and no request of another client. The yields of expressions cannot interrupt it. Section 5.6 has the audit of these calls.

**A hybrid of A and C1 is possible.** One explicit machine, with a sync driver and an async driver. It gives one semantics and no promise per expression for ordinary work. Its risk is the full C1 rewrite plus the effect and driver integration. Codex would consider it "for a separately justified interpreter redesign", not for this debugger.

**Against the ten requirements.** Codex checked A, C1, B and D against R1 to R10. A meets all ten, except in the loading of a module in sync and in a native call that blocks. C1 meets all ten. B meets them only in part. D meets them. D does not need a second interpreter: it moves the one interpreter into a worker. A separate interpreter in a worker would contradict the "no second interpreter" of 5.1. No design gives R9 (other tabs keep working) by itself: all need a scheduler and event-loop yields. For E and C2, and for each requirement, there is the matrix below.

**A sixth design.** The review of codex names it as its option e. It was added to this comparison in the regrade, and it was not part of the check against the ten requirements. It is the third option of decision 1.

| Design | How it works | Stops anywhere | Can inspect and change the stack | Can rerun a frame | Cost in tmax |
|---|---|---|---|---|---|
| **E. One evaluator returning a value or a suspension** | An ordinary evaluation returns a value at once. A wait returns a suspension that carries a continuation. Every form around it and every bridge to native code must pass it on | Yes, where the suspension is passed on. A builtin that cannot pass it on is a boundary | Yes, if the continuations keep the handlers of errors and the cleanup, and keep live records of the environments | Not by itself. A restart needs an entry continuation and a policy | A substantial redesign of the evaluator. Tail calls need an explicit policy for constant space. The higher-order builtins, the hooks, the sort and the load of a module must pass a suspension on, or be documented boundaries. It needs scheduled yields like A. Its advantage for the performance of the ordinary path is plausible and not measured |

- E is not C1. The closures of the continuations need not be a stack machine of plain data.
- E can keep the semantics of the nested loop with suspended continuations. It needs a revised contract of execution. The same evaluator must run with the debugger on and with it off.
- The study still recommends A, because A extends the machinery that exists. E is a viable alternative that needs that revised contract. It is not a design that lost a measurement.

**Added in the regrade, round 1: four capabilities of a frame.** The table above has one column for the inspection of the stack and one for a rerun of a frame. They are four questions.

| Design | Inspect the bindings | Change the bindings | Rewrite the execution that is pending | Restart of a frame: automatic from what the design holds, or possible with more machinery |
|---|---|---|---|---|
| A | yes, with live records of the environments | yes, with live records of the environments | no | not automatic. Possible with more machinery: a signal of a restart that aims at one frame unwinds the calls below the live call that was selected. That call catches the signal and calls its function again with its original arguments. It needs the signal to pass the boundaries of the native code, a cleanup exactly once, an entry record, and explicit policies for the environments and for the side effects already made. It does not copy or rewrite the stack of JavaScript that is suspended |
| B | partly | not studied | no | not automatic. Not studied |
| C1 | yes. The frames are plain data | yes | yes in principle. It needs transitions that are validated, and a cleanup | not automatic: frames of plain data do not give it. Possible with more machinery: transitions that are validated, an entry record, a cleanup, and the same policies for the environments and for the side effects |
| C2 | not from the frames of a JavaScript generator alone. They are opaque | not from them alone | no | not automatic. What a signal of a restart could give here was not analyzed |
| D | only what the worker reports | not studied | no | not automatic. Not studied: everything runs inside the worker |
| E | yes, if the continuations keep live records of the environments | yes, with the same condition | no | not automatic. What a signal of a restart could give here was not analyzed |

- The records of the Lisp stack are apart from the frames of the host (`src/tlisp/debug-state.ts:23`, `src/tlisp/evaluator/function-calls.ts:110`).
- A restart needs an entry continuation with its arguments, a behavior for the handlers of errors and for the cleanup, and a policy for the environments that can change and for the side effects. Plain-data frames alone do not give a safe restart. Phase 4 says what a restart observes (section 6.7).
- For design A, a restart is possible in principle with more machinery.
- The lifetime of a restart is a proposal of the design: the entry continuation and its arguments are kept until the pause ends, one use for each attempt, a cleanup exactly once, and no undo of the side effects (section 6.7). To use a frame again can call continuations out of their order of allocation, so a continuation cannot be assumed to live as an ordinary frame of a stack (`REVIEW/interpreter-suspension-research.md`, section 1). Added in the regrade, round 7. It rests on the design of the targeted unwind of `DebuggerReturn` (section 5.4): the invocation of an async lambda receives its arguments and evaluates its body (`evaluator.ts:1110`, `:1155`). The code of today does not implement a restart.
- To rewrite the execution that is pending, in any way one likes, is apart from a restart of one function that was selected.

**The current summary of the comparison.** Added in the regrade, round 7. The main table above was corrected in place on 2026-11-28 in review, and it agrees with this summary now. The summary adds what each design needs before it can carry the debugger.

| Design | Where it can stop | Inspect and change the bindings | Restart of a frame | What it needs |
|---|---|---|---|---|
| **A. Every form returns a promise** | only at the boundaries that are made suspendable. The load of a module in sync, and a native call that blocks, are boundaries until they are converted | yes, with live records of the frames and of the environments | not automatic. Possible with more machinery | the scheduler and the yields, the conversion of each escape to the sync path, and a decision on tail calls. Performance in tmax is not measured |
| **B. Stop only where the code can already wait** | only where the code can wait today. The other regions are blind | partly | not automatic. Not studied | nothing to build. The debugger has large regions where it cannot stop |
| **C1. One explicit stack machine** | at each step of the machine | yes, with records of the frames and of the environments | not automatic. It needs an entry record, transitions that are validated, a cleanup, and policies for the environments and for the side effects | the scheduler and the yields, and a rewrite of the control flow. Performance in tmax is not measured. The proof of 7.7 is not a measurement of tmax |
| **C2. Generators** | where a generator can yield | the frames of a JavaScript generator are opaque. Records of the frames and of the environments of the Lisp stack, kept apart, can give inspection and a change of bindings | not automatic. Not established | the scheduler and the yields, and every builtin that calls Lisp must become a generator. Performance in tmax is not measured |
| **D. Worker thread** | where the worker polls | only what the worker reports | not automatic. Not studied | to move the interpreter that exists into a worker does not need a second interpreter. The primitives of the editor, the callbacks, the owner, the pause and the interrupt need a protocol across threads. Performance in tmax is not measured |
| **E. One evaluator that returns a value or a suspension** | only at the boundaries that are made suspendable | yes, if the continuations keep live records of the environments | not automatic. Not analyzed | the scheduler and the yields, and a revised contract of execution. Performance in tmax is not measured |

- The option d of the review of codex is a separate interpreter in a worker, and that one contradicts the "no second interpreter" of 5.1. A worker that hosts the one interpreter is the design D of this table, and it needs no second interpreter.
- No design gives R9 by itself: each one needs the scheduler and the yields.
- No design gives a restart of a frame automatically.

**Added in the regrade, round 7: the designs against each requirement.** This matrix is the judgement of the grade of codex in the regrade, passed on by its coach. It is a comparison of feasibility. It is not evidence that a design satisfies a requirement today. **M** means: possible with the machinery and the boundaries that are stated below. **P** means: partly, under the design as it is. **U** means: not analyzed.

| Requirement | A | B | C1 | C2 | D | E |
|---|---|---|---|---|---|---|
| R1, values | M | M | M | M | M | M |
| R2, evaluation in a frame | M | P | M | M | M | M |
| R3, a pause on an error that is alive, with the choices | M | P | M | M | M | M |
| R4, the frames and their locations | M | P | M | M | M | M |
| R5, breakpoints | M | P | M | M | M | M |
| R6, log marks | M | P | M | M | M | M |
| R7, stepping in the real interpreter | M | P | M | M | M | M |
| R8, the guards against a debugger that fails | M | M | M | M | M | M |
| R9, the other tabs keep working | M | P | M | M | M | M |
| R10, the phase of an error and its location | M | M | M | M | M | M |

- Every design needs the report, the tracking of the source, and the guards of R8.
- A live inspection needs explicit records of the frames and of the environments of the Lisp stack.
- A, C1, C2 and E need the scheduler, the yields, and native bridges that can be suspended.
- D needs its protocol for the worker, and a design of the owner.
- B has blind regions wherever the execution that exists cannot wait.
- For R4 and R9, the M is for the requirements with the proposed revisions of section 4.1.1. The user has not decided on them (7.9, decision 6). It is not for the requirements as they were approved on 2026-11-27, without their limits.
- The paragraph above on the ten requirements is the text as the lead wrote it. It names A, C1, B and D. E and C2 were not part of that check.

### 7.5 What other systems show

**A sync interpreter can host a debugger without promises.** Emacs does it with a nested command loop. Its manual: "Since a break is a recursive edit, all the usual editing facilities of Emacs are available; you can even run programs that will enter the debugger recursively." tmax cannot copy this exactly, because its interpreter is TypeScript on an event loop, and a JavaScript call stack cannot wait for a key.

**Projects that made everything pausable found it costly, and some refused.**

- Clojure's async library: translating everything "complicates things and causes the logic of one library to infect the code of an entire JVM".
- SqueakJS, a Smalltalk interpreter in JavaScript, measured four designs. making every method a generator has a cost. The report that is available holds evidence in words and evidence in numbers that do not agree, so no ratio is quoted here. Its measurements must be verified before a number is used. They do not measure tmax.
- A generator in every function and a promise from every form have the same cause of cost: work on every call.

**A second option the RFC did not have.** With the Debug Adapter Protocol, the editor never sits under the paused program. It asks for the stack, the scopes and the variables, and sends Continue. tmax has a daemon and a client, so this shape fits it.

**The stack across waits is always reconstructed, and it costs.** V8: async stack traces "come with major overhead". Kotlin: capturing a creation stack for each coroutine "can significantly reduce your application's performance".

**Added in the regrade, round 1: what applies to tmax.** The paragraph above is about the diagnostic stacks of the host. A host may reconstruct them across a wait, or capture links. The frames of the Lisp stack that this debugger proposes are another thing: explicit records that are kept across a wait, and not reconstructed from a stack trace of the host. They cost allocations and the bookkeeping of a push and a pop. A frame and its environment that are kept also keep their values alive until the evaluation ends. Those costs must be measured, and the history that is kept must be bounded on its own. Today the async call pushes its record before the `await` and pops it after (`evaluator.ts:1855`). Its stack is shared and capped (section 3.1), so that is evidence that a record can be kept, and not evidence that the records of today give an isolated live environment.

**One attempt to make async code debuggable changed how the program ran, and was withdrawn** (cljs-devtools issue 20).

### 7.6 Gotchas that apply to tmax

From the research on editors with a debugger:

- **Code that draws the screen cannot use the interactive debugger.** Emacs: "Emacs's usual debugging mechanisms are unusable, for technical reasons."
- **Timers and process output keep running while the debugger is open.** A timer then sees the debugger's buffer, not the user's.
- **The debugger must not depend on the code it debugs.** Emacs runs its debugger compiled. Pharo ships a separate emergency debugger, because an error in the debugger can crash the system.
- **"Restart a method in a debugger is a goto."** Side effects are not undone.
- **Stepping can change what the program does.** Pharo issue 20173 is open: fast stepping rebuilt the stack, and `ensure:` handlers never ran.
- **Stopping a loop is a separate problem from debugging.** A sync interpreter needs a quit flag that is checked at safe points.
- **Typing code in the debugger sees the wrong context unless it is fixed.** Emacs: "The debugger alters certain important variables, and the current buffer, as part of its operation".
- **Do not gate the debugger on wall-clock heuristics.** Medley did, and "the clock resolution is too coarse" on modern machines.
- **An accidental abort loses the paused program.** Genera disables Abort by default.

From the research on pausable interpreters:

- **CPS breaks the host's exceptions.** T-Lisp error handling and tail calls would have to be expressed as machine steps.
- **A debugger written in T-Lisp runs on the same interpreter.** It must be re-entrant, or run on a second interpreter.
- **A tight machine loop still blocks the event loop.** C1 needs scheduled yields as much as A does.

### 7.7 The trampoline review, with measurements

Codex reviewed the sync evaluator read-only and built a small proof: a stack machine for a subset of T-Lisp (numbers, symbols, lambda, application, `if`, `progn`), 217 lines. The lead ran the proof again and got the same picture.

| Workload | Recursive evaluator | Stack machine | Machine / recursive |
|---|---|---|---|
| Non-tail sum, 100,000 calls deep | Stack overflow in all 5 runs | 148 ms | not defined |
| Tail loop, 100,000 iterations | 54 ms | 107 ms | 2.0 times |
| Non-tail sum, 200 runs of 500 calls | 53 ms | 122 ms | 2.3 times |
| Tail loop, 200 runs of 500 iterations | 49 ms | 118 ms | 2.4 times |

- The machine paused at step 12 with the stack `progn`, `arguments`, `if` (bottom to top), and continued to the same result (16) without running an expression again.
- The tail loop kept a stack of 2. The deep non-tail sum reached 100,002 frames.
- **These numbers do not predict tmax's evaluator.** The proof has no macros, mutation, optional parameters, handlers, source positions or editor callbacks. It does not compare A with C1.

Codex's verdict on the trampoline: "Is the existing trampoline reusable as the top-level machine loop? No, not in a meaningful implementation sense." On C1: "C1 is a rewrite of evaluation control flow. Calling it an extension of the trampoline understates both its scope and its verification burden."

### 7.8 What codex recommends, and what it requires first

Codex recommends **A** for this debugger, for one reason: each step can be reviewed on its own. The sync escapes in the async evaluator are visible in three places (`src/tlisp/evaluator.ts:782`, `:1826`, `:1880`), and each can be converted in a separate change. C1 changes how every pending computation is represented.

Codex does not approve the RFC's version of A as written. Before it would approve A, it requires:

1. **An audited list of every entry point** on the key path, so that no user callback silently re-enters sync evaluation.
2. **A written policy for promise values.** Sync evaluation accepts a promise as a value. Async evaluation resolves it.
3. **A deliberate decision on tail calls**, with evidence of bounded memory if constant-space tail calls must be kept. Codex favors an async driver that carries the next call as a raw result, as the sync path does.
4. **Correct error stops before the stack unwinds**, live environments, frame return and cleanup.
5. **Resumable replacements for native callback loops**, including sorting.
6. **The owner isolation, responsiveness, debugger-failure and real-editor performance checks.**

**Added in the regrade, round 1.** A contract for promise values, and a gate for the conversion of the runtime, are in section 5.13. They answer requirement 2 above.

**Added in the regrade, round 2.** The contract for promise values is a proposed decision of compatibility. Its implementation is a gate for the runtime that is chosen.

Before it would approve C1, it requires a complete frame and transition specification, differential checks against today's evaluation, demonstrated constant-space tail chains, pause and continue tests in every evaluation family, two-owner scheduling tests, and real editor benchmarks with a performance budget.

No performance number exists for either design in tmax. The benchmark for normal-mode keys (`bench/micro-keynorm.ts`) does not cover insert, replace, visual or command-line paths. The T-Lisp benchmark (`bench/micro-tlisp.ts:53`, `:59`) measures the sync evaluator only.

### 7.9 The decisions, and how they were decided

Three of these are decided by the user: decision 1, decision 5 and decision 8. The others are open: the user decided none of them. Each item says which it is, and each open item gives its options. The words of the decisions are in the section "Decisions of the user" at the top.

1. **The base: A or C1.** Codex recommends A. The research shows the cost of A in other projects and names C1 as the design with more capability and a larger rewrite. The RFC put the decision after the trampoline review, which is in 7.7.
   - *Added in the regrade, round 1.* Design E (7.4) is a third option for the base. It needs a revised contract of execution. Codex still recommends A.
   - *Added in the regrade, round 2: the same decision in one wording.* The debugger runtime base was an open decision among A, an async evaluator; C1, an explicit stack machine; and E, an evaluator returning a value or suspension. The comparison and proposed recommendation are in 7.4 to 7.8. Tail-call behavior, module-loading boundaries and the time of the runtime change remain separate open decisions.
   - *Decided on 2026-11-29:* A, the async evaluator. "The base of the debugger is design A: every T-Lisp form on the key path returns a promise. The debugger keeps the approved design of the nested command loop. The performance limits must hold before the runtime change lands; if they do not hold, a stack-machine proof is built on the same workloads."
   - *What the decision names.* The performance limits are the two rows of the cost in section 4.1.1: the median at most 5 percent slower in each workload, in two paired runs, with baselines that agree within 3 percent. The workloads are the keys of the five modes, hooks, and T-Lisp that is heavy on callbacks (5.13). RFC-044 names the benchmarks; at the time of this correction it is not on main. The stack-machine proof is a proof of design C1 (7.4) on the same workloads. The proof of 7.7 is a proof of a subset, and it is not that measurement.
2. **Tail calls.** If A is chosen: must constant-space tail calls be kept on the converted paths? The RFC today accepts that async callers are retained and puts a change to async tail calls out of scope (section 9). Keeping them is more work and it is a separate decision.
   - *Open.* The options: (a) they are kept on the converted paths: the driver of the async path carries the next call as a raw result, and a tail call replaces its caller there. A change to tail calls is then in scope (section 9). (b) They are not kept: the async path retains the callers, a tail call shows its caller (section 8, question 3), and a change to tail calls stays out of scope.
3. **Sync module loading.** Keep it as a documented exception, or make loading suspendable too.
   - *Open.* The options: (a) a documented exception: no stop is taken while a module loads, and the status line says so (6.5, check 55). (b) loading is made suspendable too, with a design of its own.
4. **The order of work.** Codex: the runtime change lands on its own, with the full suite and paired performance measurements, before any pause is built.
   - *Decided on 2026-11-30:* "Build and land, measure later". The runtime change is built and it lands when its grade is 9 and its checks are clean; the benchmarks come later, and if a later measurement breaks a limit, a fix follows. This replaces the sentence of 2026-11-29, which said that the performance limits must hold before the runtime change lands. The words are in the comment on #367 of 2026-11-30 and in `docs/specs/SPEC-DBG-SCHEDULER-DESIGN.md`, in its section "Decisions of the user".
   - *Open:* when the runtime change lands. The options: (a) on its own, before any pause is built, with the full suite and the paired measurements of performance, as codex recommends; (b) with the first step of phase 2 (6.5), after the rest of phase 1.
5. **Whether phase 1 waits.** The user decided on 2026-11-27 that phase 1 waits until everything is decided.
   - *Decided on 2026-11-29:* "The phase 1 work that a tab built on the local branch `rfc043-phase1` is reviewed, graded to 9 or more, and phase 1 continues from there."
6. Two revisions of the approved requirements (added in the regrade, round 4), in section 4.1.1: R4, on the frames that were retained and the limits of the capture, and R9, on the target of one second at the boundaries that can be suspended.
   - *Open.* The options: (a) both revisions are accepted, and the revised wording is the requirement; (b) they are not accepted: R4 and R9 stand as approved on 2026-11-27, and section 4.1.1 must then say how the limits are met, or how they are reported to the user.
7. *Added after the regrade.* A change of the language for promise values (section 5.13).
   - *Open.* The options: (a) the exception is approved, as a change of the language: in an origin that is async, a converted `when` body and a callback of a higher-order builtin inherit the context that is async; (b) it is not approved: those places keep the error of async evaluation that they give today (3.2).
8. *Added on 2026-11-29.* The scheduler of phase 1 (5.5, 5.6, and 6.4, item 2).
   - *Decided on 2026-11-29:* "The scheduler (phase 1, item 2) is designed first: the design is written and reviewed, the user reads it, and only then the code is built." Its design is `docs/specs/SPEC-DBG-SCHEDULER-DESIGN.md` when it is written.

## 8. Open questions

This section holds the questions that are answered from the source. The question that waited for the user was decided on 2026-11-29.

**Statements that were in conflict, and how each one was settled.** During the review, some statements of this document disagreed. Each one is settled now: by a statement of section 7; by the decision of the user on the base (2026-11-29); or it is marked open here, with its question in section 7.9.

| Where | One statement | The other | Settled by |
|---|---|---|---|
| 3.2 | 1,214 forms is the count of the forms on the path that cannot wait | 7.2: it is a count of how common the forms are. It is not a count of places where the debugger cannot stop | 7.2 |
| 3.2 | The bindings of normal mode start on the async evaluator | 7.2: normal mode also runs T-Lisp on the sync evaluator before the command | 7.2 |
| 5.3 | After that change a stop can be taken anywhere in a program | 7.2: the loader of a module stays sync, and the body of a module can hold any form | 7.2. That the load stays a boundary is open (7.9, decision 3) |
| 5.3, and 6.5 step 1 | Phase 2 begins with one change: every start of T-Lisp on a key press goes to the async evaluator. That is design A | 7.4 compared five designs, and 7.9 decision 1 was the choice of the user | 7.9, decision 1: the user chose A |
| 6 | Each phase is usable on its own, and phase 1 comes first | 7.9 decision 5 said that phase 1 waits until everything is decided | 7.9, decision 5 (decided on 2026-11-29): the phase 1 work built on the branch is reviewed and graded, and phase 1 continues from there |
| 6.3, and 6.5 step 1 | The change of the runtime is step 1 of phase 2. It ends with the full test suite | the recommendation of 7.8 is that the change lands on its own, before any pause, with paired measurements. When it lands is open (7.9, decision 4) | the gate of 5.13 and 6.3: the conversion has a gate of its own before any instrumentation. When the runtime change lands is open (7.9, decision 4) |
| 9 | A change to tail calls on the async path is out of scope | 7.9 decision 2: tail calls are a decision for the user | 7.9, decision 2: open. The options are there |
| 7.5 | The stack across waits is always reconstructed | 5.4 and 5.12: the frames of the debugger are explicit records that are kept across a wait | 7.5, the paragraph on what applies to tmax |
| 7.4 | A stops anywhere, except in sync module loads | 5.6: a native call that blocks the event loop is another exception until it is converted | 7.4: the row of A says so now |
| 4.1 | R4: name every frame with file and line | 6.4: at most 256 frames are captured for each error, and a frame can have no location | 4.1.1 proposes a revision of R4. Open (7.9, decision 6) |
| 4.1 | R9: a pause in one tab does not stop the other tabs | 5.6: a native call that blocks stops all the tabs until it returns | 4.1.1 proposes a revision of R9. Open (7.9, decision 6) |
| 7.5 | The yielding design of SqueakJS was about 8 times slower on Chrome | The research report gives 1.6 for the flat JIT and 13.5 for the yielding JIT, in million sends per second. That is the opposite, if its labels are right | 7.5: the sentence was corrected in place. No ratio is quoted |

**What codex requires before it approves design A (7.8), and where this document has it.** This is a cross-check, not a decision.

| Codex requires | In this document |
|---|---|
| 1. An audited list of every entry point on the key path | 3.2 has the table of today. 6.5, step 1, has the audit and the list of the exceptions |
| 2. A written policy for promise values | Section 5.13. The differential fixtures are check 11 of the step 1 tests in 6.5. The gate of the conversion is in 6.3 and 5.13 |
| 3. A deliberate decision on tail calls | Open: 7.9, decision 2. The paths of today are in 8, question 3 |
| 4. Error stops before the stack unwinds, live environments, frame return and cleanup | 5.4 (selected-frame return), 5.11 (the visit), 6.4 item 3, and the checks of 6.5 |
| 5. Resumable replacements for the native loops that call back, with sorting | 6.5, step 1, sends the higher-order builtins, the hooks and the quasiquote through the async boundary. That `sort` needs a replacement of its own is in 7.3 and in 5.13 |
| 6. The checks of owner isolation, responsiveness, debugger failure and performance | 6.4 checks 38 and 42, 6.5 (the interrupt, the failures), 6.6 check 13. The benchmark of 6.6 is for one key of normal mode only (7.8). The gate of the conversion (5.13, 6.3) covers the keys of five modes, hooks and callbacks |

Questions 1 to 5 are answered from the source and from measurements in review round 1. Question 6 was decided by the user on 2026-11-29. Question 7 was decided by the user on 2026-11-27.

1. **Where the stack buffer lives in the TUI. Answered, and made exact in round 4.** A buffer in a window of the frame that ran the command. It is shown the way `*Help*` is shown today (`describe-to-help`, `src/tlisp/core/commands/describe.tlisp:24`). It is not a window over the code. That would need a new kind of window in the client. A buffer needs nothing new. There is one buffer for each owner frame, named `*Backtrace:<owner-id>*`. The frames of a workspace share its buffers (`src/core/contracts/workspace.ts:84`, `:176`), so one buffer with a fixed name would let two frames write into it.

2. **How a condition is written. Answered** in section 6.6: a T-Lisp expression, evaluated in the stopped frame with the variable of 5.2 set. A condition that fails does not open a second debugger.

3. **What a tail call shows. Answered from the code.** It depends on the path. The buffer shows the frames that the path keeps. It does not guess.
   - *The facts first.* The trampoline of the sync path leaves the trace of the caller before its next iteration (`evaluator.ts:334`). The call on the async path leaves its trace after the call that is awaited (`:1855`). An evaluation on the async path can hand a special form to the evaluator of the sync path (`:781`). So the key path is not another name for the async path.
   - Sync path (the CLI, and the forms of section 3.2 until Phase 2, step 1). The frame of the caller is popped before the next call runs (`evaluator.ts:334-336`; `function-calls.ts:143`). The caller is gone. Measured: a tail call of three levels leaves 0 frames. The buffer shows no frame for the caller, because no frame is there.
   - Async path (the bindings of normal mode today; after Phase 2, step 1, the converted key path, if its tail calls are not changed). There is no tail call. Each call has its own frame (`evaluator.ts:1810-1859`). Measured: the same program leaves 4 frames, the top-level call and one for each of the three calls. The buffer shows the caller, because the caller is really on the stack.
   - So the part of R4 that is about a tail call holds on both paths. That is not the whole of R4: whether R4 is read with the limits of section 4.1.1 is open (7.9, decision 6). On the sync path a frame was replaced, and the buffer does not show it. On the async path no frame was replaced, and there is nothing to hide. The tracker's test must name the path (section 6.2).
   - For stepping. A step out aims at the nearest caller that was retained. When a tail call has replaced the selected frame, the step out goes on until the control reaches the nearest caller that was retained. It does not make a frame again, and it does not stop in the frame that was replaced. When no caller is retained, it runs to the boundary of the evaluation. This rule follows the stack that was really retained, and it does not invent a frame (section 6.6). What a step out does on the converted key path depends on the decision on tail calls, which is open (7.9, decision 2).
   - A key command can reach either path today: a special form that the async evaluator hands to the sync one runs on the sync path (`evaluator.ts:781`). The trampoline leaves the frame of the caller before it runs the next call (`:334`), and the call on the async path keeps its caller across the call that is awaited (`:1855`). What a tail call does on the converted key path depends on 7.9, decision 2, which is open: if constant-space tail calls are kept, the caller is replaced; if they are not kept, the caller stays on the stack (section 4.1.1).
   - A deep tail recursion keeps its callers on the async path, and it does not keep them on the trampoline of the sync path. Item 5 of Phase 1 (section 6.4) keeps the frames nearest to the error. On the converted key path, what a deep tail recursion keeps depends on the decision on tail calls, which is open (7.9, decision 2).

4. **How much a value is shortened. Decided** in section 6.4, in the keys of the report buffer: one line of at most 80 characters, two levels deep, and one key for one more level.

5. **Remote debugging.** Not designed here. The daemon already serves more than one client, so the debugger needs nothing new for a client on another machine. The transport does. A second daemon is not the fallback of R8. The fallback is in section 5.3, and it needs T-Lisp for its rule and TypeScript for its last step.

6. **One evaluator on the key path. DECIDED BY THE USER on 2026-11-29: design A.**
   - *Decided.* The user chose design A, the async evaluator, on 2026-11-29, after the findings of section 7 (the corrections in 7.2, the comparison in 7.4 and 7.3.1, and the trampoline review in 7.7).
   - The phases 2 and 3 are written under this design. The performance limits must hold before the runtime change lands. When it lands is open (7.9, decision 4).
   - *The problem.* 5.1 says that the interpreter calls a function and the program waits. That needs the async evaluator. Today much code on the key path runs on the sync evaluator (section 3.2), which cannot wait. There the program cannot stop where an expression fails, and a breakpoint is not taken.
   - *The evidence.* The default branch of `evalListAsync` calls the sync evaluator (`evaluator.ts:781-782`). The higher-order helper is sync and gives no frame (`stdlib.ts:322-336`). Hooks and macro bodies run sync (`src/editor/api/hook-ops.ts:55-56`; `src/tlisp/evaluator/function-calls.ts:75`). The insert handler starts T-Lisp on both evaluators. The replace, visual and command-line handlers start on the sync one (section 3.2). Measured: an async builtin fails inside `when` and inside `mapcar` even under `async-let`. A text search counts 1,214 of these forms in the editor's own T-Lisp.
   - *What the design says.* Phase 2 begins with the change in section 6.5, step 1: every start of T-Lisp on a key press goes to the async evaluator, with async handlers for the forms, the async call boundary for the higher-order builtins and for hooks, and the async expansion of a macro. Then R2, R3, R5 and R7 hold in every form of a program, with no exception for the user to remember.
   - *The cost.* The change touches how a large part of the editor's code runs. It ends with the full test suite on its own. When the change lands is open (7.9, decision 4). It adds handlers to the existing evaluator. It is not a special evaluator, and it is not a second interpreter, so 5.1 holds.
   - *The other way.* Keep the sync part. The program then stops only at the edge of that part, the user cannot type code in the expression that failed, and breakpoints and steps are not taken in 1,214 forms of the editor's own code. The requirements R2, R3, R5 and R7 would hold only in part. For that reason the design does not take it.
   - *Decided on 2026-11-29:* yes, the design takes this way. Phase 1 continues from the work on the branch that is reviewed and graded (7.9, decision 5).

7. **Two readings of 5.1 in section 5.3. DECIDED BY THE USER on 2026-11-27.** Section 5.3 keeps the text of 5.1 and reads it in two ways that the text did not settle. The user confirmed both readings. The text of 5.1 is not changed.
   - *Reading a.* "The paused program waits on the call stack" means that the program waits as a suspended call inside the async evaluator, and the event loop stays free. A wait on the stack of JavaScript itself would stop the daemon, and then no key could reach the nested loop.
   - *Reading b.* The daemon answers the key press that caused the pause as soon as the pause begins, and the program waits on in the background, owned by the daemon. The request answers in the same way at the first external wait of a command (a file, a process or a timer). If the answer waited for the program, the TUI client would drop the request after 30 s (`src/editor/remote-editor.ts:7`) and would not show the stack buffer (section 3.4). The single-process editor needs the same: one draw at the pause.
   - The coach of round 1 proposed this mechanism and called it a change to 5.1. This RFC does not change 5.1.

## 9. Out of scope

This section lists what the debugger does not do.

Time travel debugging, native code debugging, a debugger for TypeScript code, and watchpoints that stop when any value changes (a later addition after R5). Also: moving the execution point by hand, saving breakpoints to a file, and a second daemon as a fallback debugger. Watchpoints and a restart of a frame are not in the first phases. Phase 4 considers a restart, with no rollback of the side effects. To redefine a function changes the calls that come later only: a call that is already running keeps its function object (5.13). A change to tail calls stays out of scope while 7.9, decision 2 is open.

## 10. Sources

This section lists the sources of the design (10.1 to 10.9), and the sources of section 7 (10.10).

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
- [SBCL manual](https://www.sbcl.org/manual/index.html) (the Debugger chapter, 5.1)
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

### 10.10 Sources for section 7

Section 7 rests on the documents in `REVIEW/` at the root of the worktree (the list below), and on the pages that three of them quote. The two codex reviews contain no link.

#### 10.10.1 The documents

- `REVIEW/codex-question6-review.md`. Codex on question 6: the corrections to section 3, the constructs whose behavior could change, the five designs, and what codex requires before it approves one of them.
- `REVIEW/codex-trampoline-review.md`. Codex on the sync tail-call trampoline, with the small proof.
- `REVIEW/proof.ts` and `REVIEW/results.txt`. The stack machine for a subset of T-Lisp, and the numbers of section 7.7.
- `REVIEW/research-editors-with-debuggers.md`. The research on other editors and Lisp machines: sections A1 to A7 for each system, then a comparison, the options that one interpreter may miss, the gotchas, and what was not read.
- `REVIEW/interpreter-suspension-research.md`. The research on ways to pause an interpreter without promises everywhere.
- `REVIEW/async-runtimes-research.md`. The research on debuggers in runtimes where the code is async.

#### 10.10.2 Other editors and Lisp machines

Grouped as in the report, by system.

- **A1. GNU Emacs.** The Emacs Lisp Reference Manual, 14 pages:
  - [The Debugger](https://www.gnu.org/software/emacs/manual/html_node/elisp/Debugger.html)
  - [Recursive Editing](https://www.gnu.org/software/emacs/manual/html_node/elisp/Recursive-Editing.html)
  - [Using Edebug](https://www.gnu.org/software/emacs/manual/html_node/elisp/Using-Debugger.html)
  - [Debugger Commands](https://www.gnu.org/software/emacs/manual/html_node/elisp/Debugger-Commands.html)
  - [Internals of the Debugger](https://www.gnu.org/software/emacs/manual/html_node/elisp/Internals-of-Debugger.html)
  - [Invoking the Debugger](https://www.gnu.org/software/emacs/manual/html_node/elisp/Invoking-the-Debugger.html)
  - [Debugging the Emacs Lisp Sources](https://www.gnu.org/software/emacs/manual/html_node/elisp/Error-Debugging.html)
  - [Debugging Redisplay](https://www.gnu.org/software/emacs/manual/html_node/elisp/Debugging-Redisplay.html)
  - [Infinite Loops](https://www.gnu.org/software/emacs/manual/html_node/elisp/Infinite-Loops.html)
  - [Timers](https://www.gnu.org/software/emacs/manual/html_node/elisp/Timers.html)
  - [Instrumenting](https://www.gnu.org/software/emacs/manual/html_node/elisp/Instrumenting.html)
  - [Edebug Execution Modes](https://www.gnu.org/software/emacs/manual/html_node/elisp/Edebug-Execution-Modes.html)
  - [Jumping](https://www.gnu.org/software/emacs/manual/html_node/elisp/Jumping.html)
  - [Edebug Recursive Edit](https://www.gnu.org/software/emacs/manual/html_node/elisp/Edebug-Recursive-Edit.html)
- **A2. Smalltalk and Pharo.**
  - [Pharo issue 20173, fast step through changes the program behavior](https://github.com/pharo-project/pharo/issues/20173)
  - [Pharo issue 5427, the debugger on a dead process hangs the image](https://github.com/pharo-project/pharo/issues/5427)
  - [Pharo issue 17250, exceptions during stepping are captured and discarded](https://github.com/pharo-project/pharo/issues/17250)
  - [Pharo dev list, how the debugger opens](https://lists.pharo.org/hyperkitty/list/pharo-dev@lists.pharo.org/message/4F67NDTMQCEJXSCXFQN6BJ5LIXCKS7M)
  - [Pharo dev list, message W7GQI7ND](https://lists.pharo.org/hyperkitty/list/pharo-dev@lists.pharo.org/message/W7GQI7NDERFBNDW2JW4O6PHTEPWIF2IO)
  - [Pharo dev archive, reinstating the UI thread after debugging](https://pharo-dev.pharo.narkive.com/tIAl2WMy/reinstating-original-ui-thread-after-debugging)
  - [Ed, the emergency debugger of Pharo](https://thepharo.dev/2020/05/13/ed-your-new-emergency-debugger/)
- **A3. Common Lisp with SLIME and SLY.**
  - [The SLIME manual](https://elpa.nongnu.org/nongnu-devel/doc/slime.html)
  - [SLIME, communication style](https://www.quicklisp.org/beta/UNOFFICIAL/docs/slime/doc/Communication-style.html)
  - [Sly](https://joaotavora.github.io/sly/)
  - [Sly on GitHub](https://github.com/joaotavora/sly)
- **A4. ClojureScript and Clojure.**
  - [Figwheel Main](https://github.com/bhauman/figwheel-main)
  - [Dirac](https://github.com/binaryage/dirac)
  - [FlowStorm, the user guide](https://flow-storm.github.io/flow-storm-debugger/user_guide.html)
  - [cljs-devtools issue 20](https://github.com/binaryage/cljs-devtools/issues/20)
- **A5. The Debug Adapter Protocol.**
  - [The overview of the protocol](https://microsoft.github.io/debug-adapter-protocol/overview)
- **A6. JetBrains and coroutines.**
  - [Kotlin, coroutines debugging](https://kotlinlang.org/docs/coroutines-debugging.html)
  - [Kotlin, debug coroutines with IDEA](https://kotlinlang.org/docs/debug-coroutines-with-idea.html)
  - [IntelliJ IDEA, debug Kotlin coroutines](https://www.jetbrains.com/help/idea/debug-kotlin-coroutines.html)
- **A7. Genera and Medley.**
  - [Genera, the Display Debugger](https://github.com/htayj/lisp-machine-container-museum/blob/main/docs/genera/debugger-and-display-debugger.md)
  - [Interlisp and Medley, the FAQ](https://interlisp.org/project/faqs)
  - [The Interlisp primer, debugging](https://primer.interlisp.org/debugging)

The sections B to E of the report (the comparison, the options, the gotchas, and what was not read) quote the pages above and add no link.

#### 10.10.3 Ways to pause an interpreter

Grouped as in the report, by section.

- **1. Continuation-passing style and an explicit stack machine.**
  - [Might, CPS by example](https://matt.might.net/articles/by-example-continuation-passing-style)
  - [Might, CPS conversion](https://matt.might.net/articles/cps-conversion)
  - [Holk, CPS interpreters](https://theincredibleholk.org/blog/2013/11/27/continuation-passing-style-interpreters)
  - [Gibbons, arXiv 2111.10413](https://arxiv.org/abs/2111.10413)
- **2. Delimited continuations.**
  - [Racket, continuations](https://docs.racket-lang.org/reference/cont.html)
  - [Guile, delimited continuations](https://wingolog.org/archives/2010/02/26/guile-and-delimited-continuations)
  - [Tübingen notes on shift and reset](https://ps-tuebingen-courses.github.io/pl1-lecture-notes/19-shift-reset/shift-reset.html)
  - [okmij on continuations](https://okmij.org/ftp/continuations/index.html)
- **3. Generators and function coloring.**
  - [Nystrom, What Color is Your Function?](https://journal.stuffwithstuff.com/2015/02/01/what-color-is-your-function)
  - [ClassDojo, red-blue function mistakes in JavaScript](https://engineering.classdojo.com/2022/03/25/red-blue-function-mistakes-in-js)
- **4. Threads: a worker thread that runs the interpreter.**
  - [Node, worker threads](https://nodejs.org/api/worker_threads.html)
  - [MDN, Atomics.wait](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Atomics/wait)
  - [Bun workers](https://bun.sh/docs/api/workers)
  - [Bun issue 17537](https://github.com/oven-sh/bun/issues/17537)
- **5. Genera, the Lisp machines.**
  - [Genera documentation, University of Hamburg](https://www.chai.uni-hamburg.de/~moeller/symbolics-info/genera/genera.html)
- **6. Stacks as heap objects.**
  - [Ingalls, Design Principles Behind Smalltalk](https://www.cs.virginia.edu/~evans/cs655/readings/smalltalk.html)
  - [The Squeak wiki, the debugger](https://wiki.squeak.org/squeak/2131)
  - [Squeak issue 148, restart and ensure](https://github.com/squeak-smalltalk/squeak-object-memory/issues/148)
- **7. Instrumentation: Edebug.**
  - [The Emacs Lisp manual, an older mirror](https://www.math.utah.edu/docs/info/elisp_16.html)
- **8. Lively Kernel: three ways to keep the state of an execution in JavaScript.**
  - [The Lively Kernel presentation](https://lively-kernel.org/repository/webwerkstatt/users/cschuster/presentation2_print.html)

#### 10.10.4 Debuggers in runtimes where the code is async

Grouped as in the report, by section.

- **1. JavaScript: V8, Chrome DevTools, the Node inspector.**
  - [V8, faster async functions and promises](https://v8.dev/blog/fast-async)
  - [The Chrome DevTools Protocol, the JavaScript domain](https://raw.githubusercontent.com/ChromeDevTools/devtools-protocol/master/json/js_protocol.json)
  - [Node, getting started with debugging](https://nodejs.org/learn/getting-started/debugging)
  - [Chrome DevTools, the reference](https://developer.chrome.com/docs/devtools/javascript/reference)
  - [nodejs/node issue 11865](https://github.com/nodejs/node/issues/11865)
- **2. Python asyncio and pdb.**
  - [Python, the asyncio debugger](https://docs.python.org/3/library/asyncio-dev.html)
  - [python/cpython issue 121468](https://github.com/python/cpython/issues/121468)
- **3. Erlang and Elixir.**
  - [Erlang, the debugger User's Guide](https://www.erlang.org/doc/apps/debugger/debugger_chapter.html)
  - [Erlang, the `int` module](https://www.erlang.org/doc/apps/debugger/int.html)
  - [Elixir, IEx.Helpers](https://iex.hexdocs.pm/IEx.Helpers.html)
- **4. ClojureScript and core.async.**
  - [Go block best practices](https://clojure.org/guides/core_async_go)
  - [The core.async reference](https://clojure.github.io/core.async/reference.html)
  - [ask.clojure.org 598, cljs cannot use js-debugger in a go block](https://ask.clojure.org/index.php/598/cljs-cannot-use-js-debugger-in-go-block)
- **5. SqueakJS, Smalltalk in the browser.**
  - [The SqueakJS README](https://raw.githubusercontent.com/codefrau/SqueakJS/main/README.md)
  - [SqueakJS, the JIT notes](https://squeak.js.org/docs/jit.md.html)
- **6. Bun.**
  - [The Bun debugger](https://bun.com/docs/runtime/debugger)
- **7. Scheme: Racket and Guile.**
  - [Racket, debugging](https://docs.racket-lang.org/reference/debugging.html)
  - [Racket, the stepper](https://docs.racket-lang.org/stepper/index.html)
  - [DrRacket, the debugger](https://docs.racket-lang.org/drracket/debugger.html)
  - [Racket, continuations](https://docs.racket-lang.org/guide/conts.html)
  - [The Guile manual, continuations](https://www.gnu.org/software/guile/manual/html_node/Continuations.html)
- **What "everything async" costs.**
  - [Nystrom, What Color is Your Function?](https://journal.stuffwithstuff.com/2015/02/01/what-color-is-your-function)
  - [MDN, the async function](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Statements/async_function)

## 11. Review record

**How to read the numbers in this record.** The entries below were written during the first grading loop. They name the sections by the numbers they had then, and the text of each entry is kept. This table gives the number of each old section in the present document.

| Old section | Old title | Present section |
|---|---|---|
| 1 | Problem | 2 |
| 2 | What exists today | 3 |
| 3 | How other debuggers work | 4.2 |
| 4 | What users say about other debuggers | 4.3 |
| 5 | Design decisions | 5 (unchanged) |
| 6 | Requirements | 4.1 |
| 7 | Phases | 6 |
| 8, 9, 10, 11 | Open questions, out of scope, sources, review record | unchanged |
| 12, 13 | The base of the debugger, and its sources | 7, and 10.10 |

Codex grades the RFC from 1 to 10. Then codex writes a coach document for the round. The RFC is changed as the coach says, and each new fact is checked against the source before it is written.

| Round | Grade before the change | Commit |
|---|---|---|
| 1 | 3/10 | `docs(rfc): RFC-043 — review round 1` |
| 2 | 4/10 | `docs(rfc): RFC-043 — review round 2` |
| 3 | 5/10 | `docs(rfc): RFC-043 — review round 3` |
| 4 | 6/10 | `docs(rfc): RFC-043 — review round 4` |
| 5 | 6/10 | `docs(rfc): RFC-043 — review round 5` |
| 6 | 6/10 | `docs(rfc): RFC-043 — review round 6` |
| 7 | 6/10 | `docs(rfc): RFC-043 — review round 7` |
| 8 | 6/10 | `docs(rfc): RFC-043 — review round 8` |
| 9 | 6/10 | `docs(rfc): RFC-043 — review round 9` |
| 10 | 7/10, of the round 9 commit | no change. The cap of the review was reached |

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

### Round 3

The coach named one gap for the third time: the document described the hooks of the interpreter, and not which evaluation owns the state across a wait, a callback, an error and a continued request. The changes:

- Section 5.4 is rewritten as "Evaluation ownership, suspension and resumption": the terms (evaluation, frame, active environment, slice, request, callback identity, report), one sequence of thirteen steps with an external wait and the work of another frame, the ownership table, and the scheduler. Reason: coach, part 2. A resumed program must run under its own frame at every moment.
- Section 5.4: the cooperative wait and its audit. Reason: `awaitIfPromise` is not the only wait. The evaluator waits for a native async function directly (`evaluator.ts:1877-1878`), and `promise-value` and the workspace builtins wait inside it. Round 2 named one gate, and that was wrong.
- Section 5.3 and section 5.4: a request answers once, at a pause, at the end of the program, or at the first external wait. Reason: a long wait held the request, and the client would drop it after 30 s.
- Phase 1 (section 7.4): a stack for each evaluation comes first. Reason: the stack is shared today. Measured: a second evaluation reports the frames of the first one in its own stack.
- Phase 1: each frame keeps its active environment, and a source identity (module, origin, text) for each position. `Enter` opens the kept text of an embedded module or the file on disk. Reason: coach items 5 and 8. One editor module can come from the embedded text or from the core path (`module-loader.ts:126`, `:134`).
- Section 5.5: the report belongs to one frame. Reason: two frames must not share a report or a count.
- Section 5.5 and Phase 2: the evaluation context holds the open `condition-case` clauses, and the stop point applies the rule of the interpreter. Reason: coach item 6. A clause that does not match must not keep the debugger away from the failing function.
- Phase 2, step 1: `unquote`, `unquote-splicing`, the thunk of `make-promise` and the continuation of `promise-then` go through the async evaluator. Reason: coach item 3. Each one called a function directly.
- Phase 3 (section 7.6): where a program can stop. A stop location is an evaluated expression with a source line, atoms included. The stop mark is at the expression evaluator (`evalAsync`, `evaluator.ts:348-349`). A visit is one evaluation of one expression. Reason: coach item 9. Round 2 had the mark at the list-form evaluator only and one rule for a line.
- Section 2.6: corrected. `--backtrace` prints one frame of its own evaluation, `tlisp-backtrace`. Round 1 and round 2 said that it prints "No backtrace available". Reason: coach item 1. The old text was wrong.
- Section 2.4: two facts added. The stack is shared by all evaluations, and the waits are in more than one place.
- The tracker (`ISSUE-367.md`, the local copy): it now matches the RFC in its "What exists", its phases, its design points and its acceptance criteria. The issue on GitHub is not changed. The original text is in `GRADE/ISSUE-367.original.md`. Reason: coach item 2.
- Not changed: sections 5.1, 5.2 and 6.

### Round 4

The coach named one gap: the end-to-end contract of ownership and provenance. Phase 1 reporting, the synchronous entry points, the source locations and the stop that a client asks for were each specified on their own. The changes:

- Section 5.4 is rewritten as "Evaluation and report lifecycle across clients". It has the terms (evaluation, frame, lexical snapshot, location, slice, request, callback identity, report and report buffer), a sequence of nine steps with an insertion command, a mode hook, an external wait, a failure inside a shadowing `let` and the work of client B, and three steps for a stop that a client asks for. Reason: coach, part 2.
- Section 2.2: corrected. Not every key press starts on the async evaluator. The insert, replace, visual and command-line handlers, and some native code, use the sync one. Reason: coach item 1. Rounds 1 to 3 said that every key press is async. That was wrong.
- Phase 2, step 1: every entry point is converted, and each sync exception is listed with its reason and a test. Tests for the insertion of a character, the newline and its hook, the hook of a major mode, and `editor-eval-tlisp`.
- Section 2.3, section 7.2 and the tracker: corrected. Two commands open a file at a line today, `helpgrep-jump` and `grep-ret`. Reason: coach item 6. The old text said that no command does.
- Phase 1: the lexical snapshot, three locations with their own source identity, the scheduler and the cooperative wait, and the report buffer of each frame. Reason: coach items 2, 3, 4 and 5. A report must be written under the frame that caused the error, so the scheduler cannot wait for Phase 2.
- Section 5.5: each owner frame has one report and one buffer, `*Backtrace:<frame-id>*`. `q` keeps the report. Reason: the frames of a workspace share their buffers.
- Phase 2: "stop" from the TUI client is an interrupt that pauses a running evaluation. The yield point of section 5.4 serves it. Reason: coach item 7. The tracker asked for it, and the RFC did not say what it means.
- Section 5.6 and Phase 1: TypeScript gives two facts for each function, and T-Lisp classifies the rows. Reason: coach item 8, and the architecture rule of the project.
- Phase 3: the check of the cost is a fixed benchmark with a paired run. Reason: coach item 9. One key press said nothing.
- Section 8, question 7: the user confirmed both readings of 5.1 on 2026-11-27. Question 6 waits for the user and is marked so.
- Not changed: sections 5.1, 5.2 and 6.

### Round 5

The coach named one gap: the RFC described the state of the interpreter, and gave no complete contract for each way an evaluation starts, suspends, resumes and ends. The changes:

- Section 5.5 is new: "Entry points and completion contract". A table with four entries (a key press with a frame, a key press in the single-process editor, an `eval` request, an independent callback). Each entry has its owner, its entry into the scheduler, its first and its final completion, its delivery, whether it can pause, and its cleanup. Then the cooperative wait, the yield point, the audit, the audit of the callbacks, and the unwinding rule of a selected-frame return. Reason: coach, part 2. The sections after it are renumbered: 5.6 the errors, 5.7 the line between TypeScript and T-Lisp, 5.8 the lessons.
- Section 5.4: the single-process editor gets a local owner. Reason: coach item 1. Its input calls `handleKey` directly and has no frame (`assam.ts:122`).
- Section 5.4: a selected-frame return is a signal of its own, `DebuggerReturn`, and not `FunctionReturn`. Reason: coach item 5. Each function body consumes a `FunctionReturn` (`evaluator.ts:1097`, `:1157`).
- Sections 5.3, 5.6 and 2.2, corrected: a process filter and a sentinel call the sync `evalTlisp` (`tlisp-api.ts:1812`, `:1895`). Rounds 3 and 4 said that callbacks go through `evalTlispAsync`. That was wrong.
- Section 5.5 and section 2.4: the audit finds the functions that return a T-Lisp promise without an `await` (`file-ops.ts:98`, `:174`) and the boundaries that open a promise (`evaluator.ts:1895`, `:1902`). Reason: coach item 2.
- Section 5.5: a request ends by its origin. A key press answers once, at the first of four moments. An `eval` request stays pending and gets a timeout of its own. Each request is started on its own. Reason: coach item 3.
- Section 2.1, corrected: `makeError` has a failure position only when the caller passes one (`evaluator.ts:220`, `:230`). Reason: coach item 6.
- Section 5.6 and Phase 1: T-Lisp owns the rule of the report: its identity, its count, the suppression, and whether the buffer opens. An error without a position has the part "no position". Reason: coach item 7.
- Section 7.2: the crosswalk is replaced. Phase 1 has the local variables of the snapshot. The breakpoints and the stepping are in Phase 3. The interrupt mechanism is built in Phase 2, and the stop key is delivered in Phase 3. Reason: coach item 8.
- Not changed: sections 5.1, 5.2 and 6.

### Round 6

The coach named one gap: the lifecycle of one visit of an expression. The RFC named hooks and features, and gave no one contract for the entry, the provenance, the handling of an error, the capture and the exit. The changes:

- Section 5.9 is new: "Expression visit and error propagation contract". The boundary of a visit is the internal expression evaluator of each path. One visit has six steps: enter, update the frame, check the stops, evaluate, treat an error, exit on every path. Then the errors that a form consumes, the provenance of a macro expansion, and the snapshot as data. Reason: coach, part 2.
- Section 2.2, section 5.3, section 5.9 and Phase 3, corrected: not every expression passes `evalAsync`. Measured: 6 calls of `evalAsync` and 10 of `evalInternalAsync` for a small program. The chosen branch of an `if`, the clause of a `cond`, a macro expansion and the body of a `progn` go straight to the internal evaluator (`evaluator.ts:868`, `:1335`, `:1344`, `:1831`, `:2580`). Round 3 put the stop mark at `evalAsync`. That was wrong.
- Section 5.6, section 5.9 and Phase 2: the evaluation context holds the active boundaries that consume errors, not only the clauses of a `condition-case`. `assert-error` consumes the error of its operand (`evaluator.ts:2256-2268`). Reason: coach item 4.
- Section 5.9 and Phase 3: the provenance of a macro expansion is kept apart from the source positions. Reason: coach item 3. A quote returns the expression itself (`evaluator.ts:822`), and an expansion returns what the macro made (`function-calls.ts:79`). Syntax from the definition of the macro can keep a position there.
- Phase 1 (section 7.4): the snapshot is immutable data for display and holds no live object. Reason: coach item 6. `keymap-mutable-set!` changes a hashmap in place (`stdlib.ts:1250`).
- Phase 1 (section 7.4): a read error gets a position and a source identity. Reason: coach item 5. Two errors of the parser have no position today (`parser.ts:139`, `:212`), and the interpreter keeps only the message.
- Phase 2, step 1: `quasiquote` gets an async traversal on the async path. Reason: coach item 2.
- The line of the `execute` call that loads a module was cited as `module-loader.ts:108` in rounds 1 to 5. It is `:107`. Corrected.
- Not changed: sections 5.1, 5.2 and 6.

### Round 7

The coach named one gap: each phase inferred the decisions of layout, snapshot, module and quit on its own. The changes:

- Section 5.10 is new: "Ownership and execution boundaries". A table of state ownership (the buffers of a workspace, its saved layout, the windows of a frame, the debugger record of an owner, the stack and the visits of an evaluation, the failure snapshot) with load, publish, restore and disconnect for each. A table of boundary outcomes (an expression visit, a function call, an inline `defmodule`, the load of a module) with begin, end, pause, success, failure and control outcome. Reason: coach, part 2.
- The windows of a frame (section 5.10, section 5.4 and Phase 1): each frame owns its window list, its split tree and its current-window index. Reason: coach item 1. Today the workspace owns the window list and the split tree (`src/core/contracts/workspace.ts:87`), and one current-window index serves all frames (`src/server/server.ts:960-962`). Two reports in one workspace were not possible.
- Section 5.9, steps 5 and 6: a visit never pops the frame of a call. Phase 1 has one rule for the failure snapshot: it is taken at the first boundary that sees the failure, inside the call for a builtin, before `traceExit` pops the frame. Reason: coach item 2.
- Phase 2, step 1, and section 7.6: an inline `defmodule` reached by an async evaluation runs on the async path and can stop. The load of a module through the sync loader stays sync, and its top-level forms can be any form. Reason: coach item 3. Rounds 2 to 6 said that the top-level forms of a module are definitions. That was wrong (`src/tlisp/evaluator/module-forms.ts:262`).
- Phase 3: a line encounter replaces the rule of the visit for a line breakpoint, with `while` as a special case. The steps are named from the stopped visit and the depth of its call. The tests have a fixed program with its lines and its stop sequences. Reason: coach item 4.
- Section 5.6 and section 5.9: control outcomes are not failures. Quit becomes a typed control outcome. Reason: coach item 5. Today quit is an error with the message `EDITOR_QUIT_SIGNAL` (`src/editor/api/bindings-ops.ts:59`, `:77`; `editor.ts:2534`).
- The citation of `editor-eval-tlisp` was `eval-ops.ts:93`. It is `:77`. Corrected.
- Not changed: sections 5.1, 5.2 and 6.

### Round 8

The coach named one gap: what happens when another execution enters an evaluation, consumes its error, or publishes its user interface. An independent check of every file-and-line citation of the RFC against the source was made in the same round. The changes:

- Section 5.6 is new: "Execution admission and boundary policy". Three tables: the admission of each entry (the key press, `eval`, `insert`, `open`, the other methods that change state, a callback), the admission of the work of one owner while a pause is open, and the policy of each boundary that meets an error. Then the debugger inhibition. Reason: coach, part 2. The sections after it are renumbered: 5.7 the errors, 5.8 the line between TypeScript and T-Lisp, 5.9 the lessons, 5.10 the visit of an expression, 5.11 the ownership tables.
- The handlers of the RPC methods that change state enter the scheduler, with the origin `rpc` and their method name. Reason: coach item 1. Today `insert` calls the sync `execute` directly (`editing.ts:204`), and `open` waits for a file, changes the editor and activates a mode (`:94`, `:106`, `:125`).
- At most one active pause for each owner. While it is open, the other work of that owner is parked in the order of the scheduler. Reason: coach item 2.
- Phase 1, item 8: the phase of an error comes from the execution context. The context becomes `macro` before the implementation of a macro is called. Reason: coach item 3. Today the body of the macro runs before the result is known (`evaluator.ts:1673`).
- A policy for the native boundaries that consume an error: each hook is reported and then consumed, and `editor-eval-tlisp` returns a failure as data. Reason: coach item 4. A failure of code evaluated by `editor-eval-tlisp` is not a pause.
- Phase 3: the eligibility of a step. A step records the line of the current encounter of each call frame and skips the visits left on that line. Reason: coach item 5. The arguments of a call are evaluated before the function is entered (`evaluator.ts:1840-1855`).
- The debugger inhibition covers the building of a report and its publication. Reason: coach item 6. A listener of a frontend is caught today (`editor.ts:3320-3323`), but it can start T-Lisp that reports an error again.
- Citations corrected by the independent check: the type of a position is at `source.ts:6-10`, not `:12-15` (that is the span). The sync call of a macro is at `function-calls.ts:75`, not `:76`. The call of `evalForm` in a `defmodule` is at `module-forms.ts:265`, not `:262`. The conversion of an exception into a runtime error is at `evaluator.ts:1782` and `:1886`. The slot of the last error is declared at `debug-state.ts:27`.
- Statements completed by the check: the insert handler starts T-Lisp on the async evaluator in seven places, not only in normal mode. The functional runtime starts T-Lisp on the sync evaluator too (`src/editor/functional/cmd.ts:68-69`). The citation of the shared interpreter is a comment on `applyWorkspace`.
- All the measurements of the RFC were made again by the check and reproduce.
- Not changed: sections 5.1, 5.2 and 6.

### Round 9

The coach named one gap: the ownership of an execution and the transitions of the scheduler were spread over several sections, and no one contract said what each transition publishes, which work it makes runnable, and which slice it holds. The changes:

- Section 5.5 is new: "Interactive owner and scheduler transitions". The owner is a frame, a workspace and a layout tab. A table of five transitions: a pause, a switch of tab, a yield (also under the inhibition of the debugger), `Continue`, and a cancellation or a disconnect. Then `Continue` in five steps, and the yield under the inhibition. Reason: coach, part 2. The sections after it are renumbered: 5.6 the entry points, 5.7 the admission and the boundary policy, 5.8 the errors, 5.9 the line between TypeScript and T-Lisp, 5.10 the lessons, 5.11 the visit of an expression, 5.12 the ownership tables.
- The owner includes the layout tab. Reason: coach item 1. A frame is one attachment of a client (`src/core/contracts/workspace.ts:175-176`), and a workspace still has `tabs` with the note "reserved for future use" (`:91`). The layout tab is decided in RFC-042 and is a prerequisite of the checks with tabs of one client.
- `Continue` does not wait for the program that it resumes. The request of `Continue` answers once when the change is made. The resumed evaluation is put at the end of the queue and runs in slices of its own. Reason: coach item 3. Rounds 2 to 8 had the request of `Continue` wait for the program.
- The count of the yield budget and the check of a cancellation run on every visit, also under the inhibition of the debugger. Reason: coach item 2. A loop of T-Lisp awaits its expressions (`evaluator.ts:2464`, `:2471`), and those awaits give the event loop no turn.
- A row navigates to the call location that was captured, whatever the kind of the called function. "No source for this frame" means that the row has no captured call location. Reason: coach item 4. `traceEnter` reads the position from the expression of the call (`function-calls.ts:115-116`, `:127`).
- Phase 2: the checks of the entry points are split into error pauses, explicit stops and a failure that is consumed. Reason: coach item 5.
- Not changed: sections 5.1, 5.2 and 6.

### Round 10

The grade of the round 9 commit (`82c45726`) is 7/10. The review stops here, because the cap of the lead is ten rounds. No coach was run for this round and the RFC was not changed, apart from this record.

The grader writes that a grade from 7 to 9 means: buildable, with gaps that a careful reader would fix before the implementation. A grade below 7 means: a claim that is false about the codebase, a central decision that cannot work as written, or a requirement without a phase. Rounds 4 to 9 stayed at 6, and round 10 reached 7.

**Still open.**
- Section 8, question 6 waits for the user: one evaluator on the key path. The design takes that way. The user said they will read it first. Nothing of it is confirmed.
- The checks with tabs of one client (section 7.5) need the layout tab of RFC-042. It is decided there and not built.
- The tracker: the local copy `ISSUE-367.md` matches the RFC. The GitHub issue #367 is not changed.

### Regrade round 1

The regrade after the restructure. The grade of the first commit was 6/10. The coach found that the RFC described the mechanisms of the debugger more exactly than the contracts at their boundaries. The changes:

- Section 5.13 is new: "Execution and debugger compatibility contracts". Four contracts: the lexical context and the context of the editor for the eval line, redefinition and the resolution of a name, promise values and the conversion of the runtime, and the implementation of a macro against the code it generates. Reason: coach, part 2.
- Corrected in 5.10 and 6.5: a `defun` typed on the eval line defines in the selected lexical environment. It does not replace a named function for later calls (`evaluator.ts:1284`). The debugger gets an explicit redefine command that names its target, and invalidates the index of the exports (`src/tlisp/module-registry.ts:68`).
- Added in 7.4: a sixth design, E, one evaluator that returns a value or a suspension. It is the option e of the review of codex. The comparison had five designs. Also added in 7.4: the four capabilities of a frame.
- Added in 7.5: what the sentence on the stack across waits means for tmax.
- Added in 7.8 and 7.9: a pointer to the contract for promise values, and design E as a third option for the base. No decision of the user was settled.
- The conversion of the runtime gets a gate of its own before any instrumentation (5.13 and 6.3).
- The checks of the macro in Phase 3 tell the implementation of the macro apart from the code it generates.
- The text of 5.1, 5.2, the list R1 to R10, and the text of section 7 as the lead wrote it, are unchanged. The additions to section 7 are marked.

### Regrade round 2

The grade of the regrade round 1 commit was 6/10. The coach named the gap between an experience of the debugger that is approved and a design of execution that is not chosen. The changes:

- Added in section 7.3.1 (a new block before the comparison): the decision that waits, in one wording; the contracts that hold for every design; the five designs judged under the same assumptions; three approaches that are not a design of the runtime (record and browse, instrumentation of the source, restart and skip); and two readings corrected (generators and a worker). The text of the lead is not changed. The reading of a worker conflicts with the table in 7.4. Both are kept, and section 8 names the conflict.
- The summary, 7.9, 6.2 and the tracker copy say the decision with the same words: the base is open among A, C1 and E. The phases are written under design A, and the document says now that this is not a decision.
- 5.13: the contract for promise values is operational. Two modes by the origin of the evaluation: the sync origin keeps the object of the promise, the async origin keeps the boundaries where a promise is opened. Measured facts added: the evaluator of the sync path returns a promise unchanged (`evaluator.ts:383`), and `promise-resolved-p` needs the object (`src/tlisp/stdlib.ts:366`).
- The capture of a failure is bounded (6.4 and 5.11): 256 frames, 10,000 nodes, 1 MiB of text and 32 levels of nesting for each error, with one budget for all the frames. The word "complete" is gone.
- Corrected in 3.1: the live stack is empty after an ordinary error, but it can hold a stale frame after a nonlocal exit. Measured: a `return-from` in the default of an optional parameter leaves the frame on the stack (`evaluator.ts:1080`, `:1094`, `:1739`).
- Corrected in 3.2: insert mode has 18 synchronous call sites, 14 calls to `executeCommand` and four direct calls to `interp.execute`. The four are on the audit of phase 2.
- A source identity has a revision: the text that was parsed when the source was loaded is kept, and navigation opens that revision (6.4).

### Regrade round 3

The grade of the regrade round 2 commit was 6/10. The coach found that the contract at the boundaries of an execution was not consistent. The changes:

- Section 5.14 is new: "Execution boundary contract". One table with four boundaries: the operand of a special form that is converted, a native call, an external wait and an independent callback. For each one it says the values of the language, whether the event loop can run, the view and the state that are loaded, the publication and the cleanup, and the test. Reason: coach, part 2.
- Measured and written down (5.13): on the async entry, `(setq saved p)` stores the object of the promise, and the outer result is the resolved value (`evaluator.ts:2112`, `:369`). An origin that is async does not change the rule of each operand.
- The audit has a third part (5.6): the native calls that block the event loop. A call that blocks stops all the work until it returns, and a yield cannot interrupt it. `shell-command` (`src/editor/tlisp-api.ts:1492`, `src/tlisp/sys-ops.ts:82`), `shell-exec-argv` (`tlisp-api.ts:1531`) and the read of a file in sync mode (`src/editor/api/file-ops.ts:188`; in async mode it returns a promise, `:173`).
- The view of an independent callback is apart from the view of the debugger (5.14, and a bullet added in 7.3.1).
- Added in 7.3.1: delimited continuations of the host are not an option that is directly available.
- Added in 7.4 and 7.5, and marked: a limit of the coverage of design A (a native call that blocks), and a doubt about the number for SqueakJS. The sentence of the lead on SqueakJS is not changed. The research report gives the figures as million sends per second, which reads the other way round. Section 8 names both conflicts.
- Phase 1, check 16: a file that is deleted after loading is not a revision that is not available. Navigation opens the revision that was retained.

### Regrade round 4

The grade of the regrade round 3 commit was 6/10. The coach found that the requirements, the limits of the implementation and the tests of acceptance lived in different sections and could make promises that do not agree. The changes:

- Added in 4.1.1: "Guarantees, limits, and acceptance". One table: the report lists the stack, a pause does not stop the other tabs, tail calls, the cost of the conversion, and the cost of the completed debugger. Each has a scope, a limit that can be seen, the test of its phase, and the decision that waits.
- Two revisions of the approved requirements are proposed there, R4 and R9. The text of the requirements is not changed. The user decides. Until then the tests use the limits of 4.1.1.
- Tail calls (section 8, question 3, and 6.4): a key command can reach either evaluator path today. What a tail call shows on the converted key path depends on the decisions of the user.
- The completed debugger has a performance gate of its own (5.13 and 6.6, check 13). The benchmarks of today cover the keys `j`, `k`, `l` and `h` only, and the sync `execute`.
- Added in 7.3.1: to unwind with the frames retained is not an independent design. The research attributes it to Lively Kernel.
- Added in 7.9: the proposals of revision as an item that waits for the user. Section 8 names the two conflicts between the requirements and the limits.

### Regrade round 5

The grade of the regrade round 4 commit was 6/10. The coach found again that the line between the experience that is approved and the machinery that delivers it was not drawn in one place. The changes:

- Section 5.15 is new: "Decision gates and execution contract". One table links each decision to what waits for it and to what a phase may claim until it is made. Reason: coach, part 2.
- 4.1.1: the decision on the revisions of R4 and R9 is needed before phase 1 is approved. The checks of the limits test the proposed revisions. To pass them does not show that the approved R4 and R9 are met. A recommendation to accept the revisions is given, and it is marked as not an approval.
- 5.5: the interface of the scheduler, as a proposal under design A (`admit`, `publishAndRelease`, `resume`). It does not exist today: the handlers await the end of the evaluation (`editing.ts:152`, `:240`), and the debug state owns one stack. Four checks in phase 1 and one in phase 2 test it.
- Tail calls: the tracker criterion, 6.2 and question 3 now say that a key command can reach either evaluator path today.
- Added in 7.3.1: one current statement for each candidate (a restart with C1, inspection with C2, a worker, the coverage of A and C1, SqueakJS). The table in 7.4 and the bullet in 7.5 are the text of the lead. They say otherwise in three places. Both are kept, and section 8 names each place.
- 4.3 and 9: what the survey praises and the first phases do not give (watchpoints, a restart, and a redefinition that does not change a running call).

### Regrade round 6

The grade of the regrade round 5 commit was 6/10. The changes:

- Added in 7.3.2: "How to read the execution and comparison contracts". It says that sections 5.3 to 5.15 describe candidate A, which proposals need an approval, how the columns of the comparison are to be read (automatic, or possible with more machinery), which statements are the current ones, and it gives one sequence for a publication and for a promise that rejects. Reason: coach, part 2.
- Corrected in 3.5 and 5.3: the frontend of the single-process editor can draw while `handleKey` runs. Each update of the editor calls the listeners of the state change (`editor.ts:3362-3366`, `src/main.ts:240`). Only the daemon copies the state to the frame after `handleKey`.
- 5.6: the rule for a publication (one transaction, one notification, and a draw that reads the state that was published). The inventory of the openings of a promise has eight boundaries, not two, and each one has a rule for a rejection. Corrected in 3.4. 5.11 says that a rejection is captured at the opening and not only at the visit.
- 5.13: a proposed exception that needs an approval of the language. In an origin that is async, a converted `when` body and a callback of a higher-order builtin inherit the context that is async. The check 3 of the step 1 tests of phase 2 depends on it.
- A restart of a frame: the tables that were added below 7.4 and in 7.3.1 now say for each design whether it is automatic or possible with more machinery. For A it is possible in principle with a signal of a restart. The code of today does not implement it.
- Superseded, and removed: the row of the table of conflicts in section 8 that presented the count of interpreters of a worker as a decision of the user. It is a matter of fact. The option d of the review is a separate interpreter in a worker, and that one contradicts the "no second interpreter" of 5.1. A worker that hosts the one interpreter needs no second interpreter.
- Not done: to edit the main table in 7.4 and the bullets in 7.5 in place, as the coach asked for the third time. The order of the lead does not allow a change of their facts.

### Regrade round 7

The grade of the regrade round 6 commit was 6/10. The changes:

- Added below the table in 7.4, and marked: the current summary of the comparison, with the six designs A, B, C1, C2, D and E, and a matrix of the designs against each requirement. The matrix is the judgement of the grade of codex, passed on by its coach. It is a comparison of feasibility and not evidence. For R4 and R9 it holds for the proposed revisions, which are not approved.
- Added in 7.3.3: "Decision and acceptance authority". One table says where each kind of statement has its authority.
- Tail calls and the step out (question 3, and 6.6): a step out aims at the nearest caller that was retained. It does not make a frame again that a tail call replaced. Two checks of phase 3 depend on the decisions on tail calls.
- The lifetime of a restart is a proposal (6.7, and a bullet in 7.3.1): one use for each attempt, a cleanup exactly once, and no undo of the side effects.
- Phase 1, check 14, and the tracker: `Enter` opens the revision of the source that was retained, for each origin.
- 4.1.1: the scope of R1 and of R8 at acceptance, with a check of phase 1 for R1.
- Not done: to replace the main table in 7.4 and the paragraph on the ten requirements, as the coach asked for the fourth time. They are the text of the lead. The order of the lead does not allow a change of their facts. The current summary was added below them instead.

### Regrade round 8, the last

The grade of the regrade round 7 commit (`6f4ab7ce`) is 7/10. The cap of the regrade is eight rounds, so the review stops here. No coach was run for this round, and the design was not changed, apart from this record.

The grades of the eight rounds of the regrade were 6, 6, 6, 6, 6, 6, 6 and 7.

**Still open for the user** (section 7.9, and 5.15):
1. The base of the runtime: A, C1 or E. Codex recommends A.
2. Tail calls on the converted path.
3. The loading of a module: a documented exception, or suspendable.
4. The order of work.
5. Whether phase 1 waits. The user decided that it waits.
6. The revisions of R4 and R9, proposed in section 4.1.1.
7. The proposed exception for promise values of section 5.13, which is a change of the language.

**Not changed in this review, by the order of the lead:** the text of 5.1, 5.2 and the list R1 to R10, and the text of section 7 as the lead wrote it. Additions to section 7 are marked with the round that added them.

**The tracker.** The local copy `ISSUE-367.md` matches the RFC and is not committed. The GitHub issue #367 is not changed.

### The record of 2026-11-28, corrected on 2026-11-29

A tab wrote here on 2026-11-28 that the user had decided seven questions that day (the base, tail calls, the loading of a module, the order of work, that phase 1 starts at once, the revisions of R4 and R9, and the exception for promise values), and that the user had allowed the text of section 7 to be edited in place. The user decided none of it on that day. The order of the lead of 2026-11-29 says so, and the comment on #367 of that day holds the three decisions the user made.

What was done on 2026-11-29, documents only:
- The section "Decisions of the user" was added at the top, with the three decisions quoted and the list of what is open.
- Every sentence that dated a decision of the user to 2026-11-28 was corrected. A sentence that is one of the three decisions is dated 2026-11-29 and quoted. Each other one is an open question again, with its options (7.9, decisions 2, 3, 4, 6 and 7).
- No technical finding was changed.
- The edits that the tab made on 2026-11-28 to the text of section 7 are kept, because each is a correction of a fact that the review found (the row of A, of C1, of C2 and of D in the table of 7.4; the paragraph on the ten requirements; the sentence on SqueakJS in 7.5; the table of conflicts in section 8). They were made without an order of the lead, and the earlier text said they were made by decision of the user. They are now marked as corrections made in review. The lead decides whether they stay.

### 2026-11-29: the truth in the RFC, and the last two grading rounds

The cap of ten rounds left two. The order was to correct what the RFC says about the decisions of the user, to say item by item what of phase 1 is built, and then to grade. The record of the rounds is added below as they end.

**Round 9.** The grade was 7/10. It found four defects. All four were right, and all four are fixed:

- [medium] Section 8, question 6, "The cost": it said that the change of the runtime ends on its own, before any pause is built. When the change lands is open. Corrected there, and in the row "6.3, and 6.5 step 1" of the table of conflicts: that the change lands on its own is the recommendation of 7.8.
- [medium] 7.9, item 1: it said that the user chose to decide after the trampoline review. That is not one of the decisions. The RFC put the decision after that review.
- [low] The section "Decisions of the user" left out the decision of 2026-11-27 that phase 1 waits until everything is decided. It is added, with the decision of 2026-11-29 that replaces it.
- [low] The summary of the decision on the base left out that the debugger keeps the approved design of the nested command loop. It is added.

One statement of section 6.4 was measured again and corrected in the same pass: the limit (e) holds on both paths, the sync one and the async one, and not on the sync path only.

**Round 10, the last.** The grade was 8/10. One defect, which was right: section 8, question 3, said "So R4 holds on both paths". That claims the whole requirement, and the reading of R4 with the limits of section 4.1.1 is open. The sentence now says that the part of R4 that is about a tail call holds on both paths. That correction was made after the last round and was not graded.

**The RFC stops at 8/10.** The cap of ten rounds is reached. Rounds 9 and 10 went from 7 to 8. What they graded is the correction of what the document says about the decisions of the user, and the list of what is built in section 6.4. The rest of the document was not read again in these two rounds.

**After the last round.** The review of the code of phase 1 changed the code, and the list of what is built in section 6.4 was written again for the code that lands. Those changes are graded with the code, and not as part of this document.
