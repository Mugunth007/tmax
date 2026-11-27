# RFC-043: A T-Lisp debugger inside tmax

**Status:** Proposed 2026-11-27. The two design decisions in §5 are approved by the user. The requirements list in §6 is approved by the user (2026-11-27). Implementation is tracked in #367.

**Related:** #367 (the issue), [RFC-042](RFC-042-agent-aware-workspaces.md) (agent-aware workspaces: a pause in one tab must not stop the others), `src/tlisp/evaluator.ts` (`debugState`, the trace hooks), `src/tlisp/interpreter.ts`, `src/tlisp/core/commands/describe.tlisp` (source links), `docs/learnings.md`, `src/tlisp/CLAUDE.md`

---

## 1. Problem

tmax has no way to stop a T-Lisp program and look at it. Most of the editor's own logic is T-Lisp, and the plan is to move development work into tmax, where the loops that run the work will also be T-Lisp. Today, when a T-Lisp function fails, the user gets an error and must find the cause by reading code or by adding print statements.

## 2. What exists today (checked 2026-11-27)

| Piece | Where | State |
|---|---|---|
| Call stack kept on every function call | `src/tlisp/evaluator.ts`, `debugState` (line 159), `getStack()` | exists |
| A hook at every function call and return, including tail calls | `traceEnter` / `traceExit` (lines 334, 1739, 1855) | exists |
| The last error, with its location | `debugState.setLastDiagnostic()` | exists |
| Access from the interpreter | `getDebugState()`, `src/tlisp/interpreter.ts:56` | exists |
| Client flags `--backtrace`, `--last-error`, `--diagnostics` | `src/cli/launcher.ts:235` | exist |
| A function's source line | `help-source-location`, `describe-function` | exists |
| Stepping, breakpoints, a stack buffer, debugger commands | none | missing |

The hook points exist. Missing are a way to stop at them, a way to look around, and a way to continue.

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

**Phase 1: see the stack.** On an error, a buffer lists each frame in order with file and line (R4). `Enter` on a frame moves to its source line. R1 for the values shown, R10 for the error message. This needs no pause and no instrumentation.

**Phase 2: stop and look.** The nested command loop (5.1) with the variable (5.2). Numbered choices (R3). A visible line to type code in the frame under the cursor (R2). R8: the fallback debugger.

**Phase 3: stop where you choose.** Instrument a function: a mark before and after each form, and one wrapper that decides whether to stop. Breakpoints by function name, then by line, with a condition (R5). Step into, step over, step out (R7). A mark that prints and goes on (R6).

**Phase 4, later: go back.** Run an earlier frame again.

R9 holds for every phase and is tested with two tabs.

## 8. Open questions

1. **Where the stack buffer lives in the TUI.** A window that opens over the code, or a buffer the user switches to.
2. **How a condition is written.** T-Lisp evaluated in the frame, which can itself fail and open the debugger. The variable in 5.2 must cover this case.
3. **What a tail call shows.** A tail call replaces the caller's frame. The buffer must say so, and must not show a frame that is no longer there.
4. **How much a value is shortened.** A length limit per value, and a depth limit.
5. **Remote debugging.** The daemon can already be started on a private socket. A second daemon may be the fallback debugger of R8.

## 9. Out of scope

Time travel debugging, native code debugging, a debugger for TypeScript code, and watchpoints that stop when any value changes (a later addition after R5).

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
