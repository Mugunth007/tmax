# SPEC-DBG-SCHEDULER-DESIGN: the scheduler and the cooperative wait (RFC-043, phase 1, item 2)

**Status:** A design, written 2026-11-29 and 2026-11-30 for the user to read. Every file and line was checked against the code of main at `2667461b` (the landing of phase 1), except where the text says otherwise, and again against main at `9acb53ec` on 2026-11-30: no line moved (the 266 references in 40 files name the same lines; no file under `src/`, `test/`, `bench/` or `scripts/` changed between the two commits). Main moved to `972d04ef` on 2026-11-30 with RFC-044 and its benchmarks: no file under `src/` changed, so no line moved there either. **The design was graded 10/10 by codex at round 10 of ten (2026-11-30).** Nothing of it is built at this commit: it is built in the nine steps and the watchdog of part 4.2, one landing for each. The twelve questions of part 9 were decided by the user on 2026-11-30. The decisions are in the section under the title, and part 9 states each beside its question. The changes made to this document after the grade are listed in part 11.

**Why this document exists.** The user decided on 2026-11-29, through a question with options: "The scheduler (phase 1, item 2) is designed first: the design is written and reviewed, the user reads it, and only then the code is built." This is that design.

**Related.** [RFC-043](../../rfcs/RFC-043-tlisp-debugger.md) (the debugger: sections 5.4, 5.5, 5.6, 5.7, 5.12, 5.14 and 6.4 item 2 are what this design makes exact), [RFC-042](../../rfcs/RFC-042-agent-aware-workspaces.md) (layout tabs: decided, not built), [RFC-047](../../rfcs/RFC-047-daemon-as-agent-control-surface.md) §4.9 (the window policy: decided), issue #367.

**How to read it.** Part 1 is the audit of the blocking native calls. It is a requirement of phase 1 on its own, and it is placed here. Parts 2 and 3 are the design. Part 4 says what changes and in which order. Parts 5 to 8 say how it meets two other RFCs, what fails, how it is tested and what it costs. **Part 9 holds the twelve questions, each with the decision of the user of 2026-11-30 beside it.**

A statement with a file and a line was read in the code on 2026-11-29. A statement that says "measured" was run. Everything else is a proposal of this design and is marked as one.

---

## Decisions of the user

This section says what the user decided about this design. It is written from the order of the lead of 2026-11-30 and from the comment on #367 of that day, and from nothing else. Each decision was made on 2026-11-30, through a question with options, and each is final. No other part of this document may call something a decision of the user. The other parts say "decision N" for the N of this list.

The words of the user (2026-11-30, quoted): "lets move on with its development we'll up date with bench marks later. I want to get the building on the road"

**The first fifteen (about 11:00 to 11:30).** Each is written as the order of the lead gives it; the name of the option is in its quotes.

1. What is built first: THE SCHEDULER, from the design.
2. The runtime change (design A): "Build and land, measure later": it is built and it lands when its grade is 9 and its checks are clean; the benchmarks come later, and if a later measurement breaks a limit, a fix follows. The sentence of 2026-11-29 ("the performance limits must hold before the runtime change lands") no longer holds. The runtime change is not built in this order.
3. Question 1, the order of the queue: "Human keys first": the keys of a human are taken before the work an agent queued, in the same daemon; then one queue in the order of arrival. Each job carries who queued it.
4. Question 2: "Answer at the first wait": the key is answered when its command begins to wait, as RFC-043 section 5.6 says. The command goes on under the daemon, and the window shows what follows by its poll.
5. Question 3, a wait that never ends: "A time limit": after ONE HOUR the waiting job is dropped and `*Messages*` says so.
6. Question 4, a slice that never ends: "Accept it, plus a watchdog": a loop with no wait blocks every window in this phase and the manual says so; and the launcher warns when the daemon does not answer a ping for a number of seconds. (The number is decision 16.)
7. Question 5, how far the audit goes: "The three subprocess calls": only `shell-command`, `shell-exec` and `shell-exec-argv` are made to release the editor while they wait, in this phase.
8. Question 6, the windows before the tabs: "Windows to the frame now": the windows of a layout move to the frame, as the one layout of its one tab; when RFC-042 lands its tabs, the layout goes under the tab.
9. Question 7, the view of a callback: "Workspace, buffer, cursor": a callback runs with the workspace, the current buffer and the cursor as they were when the process, the request or the timer started.
10. Question 8a, a message of a callback: "Write each, with a count": every message is written, and a count says how many times it came in a row. This REPLACES the rule of today, which wrote the same message once in a row: it changes the limit (e) of RFC-043 section 6.4.
11. Question 8b, the report buffer by itself: "Keep the rule": it opens by itself only for an error in code that is not the editor's own.
12. Question 9, the single-process editor: "The scheduler there too": the editor without a daemon gets the scheduler in this phase, with its local owner.
13. Question 10, the helper `awaitIfPromise`: "Decide with the runtime change": it stays as it is here.
14. Question 11, the copies into every frame: "Only the purposeful case": the copy stays only for a request that names another workspace on purpose; the second case (a request that names no frame while no window is attached) is removed.
15. Question 12, the limits of RFC-044 section 7: "Approved, they gate a fix": the limits are approved; by decision 2 they gate a fix after a later measurement, not a landing.

**Three more (about 11:40).** The lead wrote them into the order after the tab had started.

16. The watchdog: **10 seconds**. The launcher warns when the daemon has not answered a ping for 10 seconds.
17. How the daemon tells a human from an agent (decision 3): **"Each connection declares"**: every connection says what it is when it connects. The TUI client says human; a one-shot command (`tmax -e`, a key by the socket) says agent; a flag can override it. The daemon stores the mark on the frame. No such mark exists today (the lead found none in server.ts, the router or the frame handlers): step 1 adds it. The flag is `--as human` or `--as agent`. A connection that declares nothing counts as an agent: a wrong "agent" only costs a place in the queue, while a wrong "human" costs the human its place. The order of the lead records both as decisions of the user of 2026-11-30. The name of the field on the frame is a proposal of the spec of step 1, and the lead brings it to the user.
18. The runtime change (design A) starts in a tab of its own after steps 1 and 2 of the scheduler are on main. It is not built in this order. The branch of the scheduler may meet it on main after step 2.

**What is a proposal and not a decision.** Only one thing of decision 17: the name of the field on the frame. It is in the spec of step 1 of part 4.2, marked as a proposal.

**How the order of the lead reads decision 2 for the steps of this design.** A step lands without the number of its cost (T20 of part 7): the cost is measured later, as the benchmarks are.

---

## 0. The design in twelve statements

1. Today the daemon has one editor state. A request that works on a window copies the view of that window's frame into it, works, and copies the result back into that frame. A request that names another workspace copies no view in, and copies its result into every frame of that workspace. A request that waits lets the next request in, and the two overwrite each other's state (part 2).
2. The scheduler makes that copy-in and copy-back one operation with a rule: **one slice at a time**. A slice is the time during which one piece of work holds the editor (part 3).
3. Every request passes through **one door**. The router sorts 25 methods there. The handshake (`connect-frame`) is not one of them: its protocol is handled as today, and the part of it that changes the editor is a job like any other. A request that changes the editor for a frame, a request that works on a workspace, and every callback run as a **slice** for an **owner**: a frame with its workspace and its layout tab, or a workspace with its layout tab when no frame is the owner. A request that only reads a state that was published takes no slice. Every callback passes through a second door (part 3).
4. A slice **loads** the view of its owner when it begins, when it has one, and **publishes** it when it ends, to that owner. A request that names another workspace, a request that ends in a quit, and a request without a window copy the state into every frame of the workspace, as today (part 3). Decided on 2026-11-30 (decision 14): the copy stays for a request that names another workspace and for a quit. The case of a request without a window is removed. Today's two copies are those two steps. The scheduler adds no promise and no turn of the event loop to a key that does not wait (part 3, part 8).
5. A key that arrives for another window while a slice runs **waits in a queue** and runs when the slice ends or releases the editor (part 3).
6. A piece of work that waits for something outside (a file, a process, a promise) **releases the editor before it waits and takes a new slice after**. That is the cooperative wait (part 3).
7. The key whose command began to wait is **answered at that moment**, once, as RFC-043 says. Today its request stays pending, up to the 30 seconds after which the client drops it. Whether the RFC or today's way holds was a question for the user (Question 2, part 9). Decided on 2026-11-30 (decision 4): "Answer at the first wait", as RFC-043 says. It is built with step 4 of part 4.2.
8. A paused program (phase 2) is a program that waits. It holds no slice, so the other windows keep working (part 3).
9. Each frame gets **its own windows**. Today the workspace owns them, so two frames cannot have two layouts (part 4, step 3).
10. A callback runs in **the view of the moment its process started**, not in whatever window was loaded last (part 4, step 6).
11. A piece of work that never waits and never returns **blocks everything**, here as today. The scheduler cannot stop it. Only the yield point of phase 2 can (part 1, part 6). Decided on 2026-11-30 (decision 6): this is accepted for the phase, the manual says so, and a watchdog in the launcher warns (step 2b of part 4.2).
12. The audit finds three subprocess builtins that stop the whole daemon for up to 30 seconds, a project search that reads every file of a project in one go, and twenty-six places where a file is read or written synchronously (part 1). Decided on 2026-11-30 (decision 7): in this phase only the three subprocess builtins are made to release the editor while they wait.

---

## 1. What blocks today: the audit of the blocking native calls

### 1.1 How the audit was made, and what it does not cover

I searched `src/` for every call of a function of Node or Bun that returns only when the system has answered: `spawnSync`, `execSync`, `execFileSync`, `readFileSync`, `writeFileSync`, `appendFileSync`, `statSync`, `lstatSync`, `existsSync`, `readdirSync`, `mkdirSync`, `unlinkSync`, `renameSync`, `copyFileSync`, `rmSync`, `realpathSync`. I read each hit with the builtin or the function around it. I also looked for `Atomics.wait` and for a synchronous sleep: there is none.

**What it does not cover.** `src/cli/` (the launcher, the stop sequence, the sweep): these run before or after an editor answers, not on a path a command takes. The client. The adw pipeline. The trt framework. And I measured no duration: the durations below are what the code allows, not what a stopwatch showed. Part 10 says what a measurement should establish first.

**What "blocks" means here.** The daemon is one thread. While a synchronous call runs, nothing else runs: no key of any window, no request of any client, no timer, no output of a process. The call returns, and only then does the next thing start.

### 1.2 Subprocesses that run to their end

These stop everything for the whole time of the subprocess.

| Builtin | Where | What blocks | How an evaluation reaches it | The limit of today |
|---|---|---|---|---|
| `shell-command` | `src/editor/tlisp-api.ts:1502` | `Bun.spawnSync(['sh', '-c', …])` | any command, `eval` request or callback: it is a synchronous builtin | 30 s (its own timeout) |
| `shell-exec-argv` | `src/editor/tlisp-api.ts:1541` | `Bun.spawnSync(argv)` | the same | 30 s |
| `shell-exec` | `src/editor/tlisp-api.ts:1568` | `Bun.spawnSync(['sh', '-c', …])` | the same | 30 s |
| `clipboard-set` | `src/editor/api/clipboard-ops.ts:116` | `Bun.spawnSync` of the copy tool of the platform (`pbcopy` on a Mac) | a yank or a copy command, `eval` | none |
| `clipboard-get` | `src/editor/api/clipboard-ops.ts:100` | `Bun.spawnSync` of the paste tool (`pbpaste`) | a paste command, `eval` | none |
| the manual | `src/editor/man/man-backend.ts:48` | `Bun.spawnSync` of `man` for one page | the command that opens a manual | none |
| `shell-command` of the standalone interpreter | `src/tlisp/sys-ops.ts:82` | `execSync` | the standalone profile only (`bun run src/tlisp/cli.ts`): not the editor | none |

Two more run once and are cached or run at startup: `command -v man` (`man-backend.ts:18`, the result is kept) and `which` for the clipboard tool (`clipboard-ops.ts:86`, at the load of the module).

### 1.3 Files, read and written synchronously

**Small calls.** Each stops everything for the time of one file-system operation: a fraction of a millisecond on a local disk; longer on a disk that is not local.

| Builtin or path | Where |
|---|---|
| `write-file-content`, `append-file`, `read-file-content` in synchronous mode | `src/editor/api/file-ops.ts:112`, `:153`, `:193` |
| `file-exists-p`, `file-modtime`, `file-stat` | `file-ops.ts:227`, `:250`, `:288` |
| `file-copy`, `make-backup-file`, `file-remove` | `file-ops.ts:322`, `:353`, `:399-401` |
| `file-symlink-p`, `file-entry-id` | `file-ops.ts:436`, `:466` |
| `file-realpath`, `file-canonical-path`, `file-mkdir` | `file-ops.ts:539`, `:570`, `:601` |
| `file-rename` | `src/editor/tlisp-api.ts:1615` |
| `cache-save`, `cache-load` | `tlisp-api.ts:1659-1660`, `:1669-1670` |
| `tmax-mcp-bridge-path` | `tlisp-api.ts:219-223` |
| `require-module` (a check and a read for each place it looks) | `src/tlisp/module-loader.ts:148-183` |
| `load-file` | `src/editor/api/load-ops.ts:32-59` |
| the loading of a mode | `src/editor/mode-loader.ts:13-38` |
| `snippet-lookup` and the loading of snippets | `src/editor/api/snippet-ops.ts:126-149`, `:289-290` |
| the lock file of the daemon, the folder of the socket | `src/server/server.ts:101-124`, `:1139` |
| each line of the log, when a log file is set | `src/editor/log-persist.ts:40-53`, queued at `src/editor/runtime/logging-runtime.ts:48`, `:57`, `:65` |

**Walks over a folder.** These stop everything for the time of the walk, which grows with the folder.

| Builtin | Where | What it does |
|---|---|---|
| `read-dir` | `src/editor/api/file-ops.ts:649-655` | reads the folder, then one `statSync` for each entry |
| `markdown-vault-notes` | `file-ops.ts:693` | reads a folder tree |
| `dired-refresh` | `src/editor/api/dired-ops.ts:596-607` | reads the folder, then one `statSync` for each entry |
| `project-detect-root` | `src/editor/api/project-ops.ts:45-51` | one `statSync`, then one check for each parent folder |
| `project-files-walk` | `project-ops.ts:74` | reads the tree of a project, up to 20 levels |
| `project-search` | `project-ops.ts:105-118` | walks the project, then **reads every file** and scans it: a search over a whole project is one synchronous call |
| `browse-url`, `browse-doc-reference`, `browse-git-github-remote` | `src/editor/api/browse-url-ops.ts:220-235`, `:281`, `:352-363`, `:672-730`, `:770-829` | resolve the path, read a folder, read `.git` files and a config file |

**The standalone interpreter.** `read-line`, `read-file`, `write-file`, `file-exists?` and `directory-files` are synchronous there (`src/tlisp/io-ops.ts:67`, `:81`, `:96`, `:109`, `:119-122`). They are not in the editor.

### 1.4 The evaluation itself, and the synchronous work of the editor

A T-Lisp loop with no wait in it never gives the event loop a turn. So do the builtins that work on a large value in one call: a `sort` of a long list, `mapcar` over one, the reading of a large JSON string. Nothing can stop them from inside, because they run on the one thread.

The editor has synchronous work of its own on the path of a key:

| Work | Where |
|---|---|
| the highlights of the visible lines: one evaluation of T-Lisp for each line | `src/editor/editor.ts:4251-4290`, the evaluation at `:4276` |
| the tree of a file that opens | `src/editor/editor.ts:3207` |
| the state that a `keypress` answers with | `src/server/server.ts:962-1008` and the serialization |

These grow with what is visible, not with what the user typed. They are the cost of a key, not a wait.

### 1.5 What does not block: the waits that exist today

An evaluation that waits for a promise gives the event loop a turn. These are the places where an evaluation waits today:

- the async builtins of the workspaces: `workspace-list`, `-new`, `-switch`, `-save`, `-load`, `-kill`, `-rename`, `-move-window` (`src/server/server.ts:1100-1125`). Each one calls a handler of `src/server/rpc/handlers/workspaces.ts`, which awaits the reading or the writing of a workspace file and reads or changes state before and after that wait. They differ one from the other: `workspace-list` copies the state of the editor into the workspace before it waits (`workspaces.ts:57`), then awaits the list on the disk (`:58`), then reads the workspaces (`:60-69`). `workspace-save` copies before its wait (`:103`) and returns after it (`:104-105`). `workspace-switch` copies, saves and loads, and only then changes the active workspace and applies it (`:86-91`). `workspace-kill` loads, deletes the file, and then moves every frame of that workspace (`:114-131`). `workspace-new`, `-rename`, `-load` and `-move-window` change the workspaces around their own wait (`:75-79`, `:141-150`, `:160-162`, `:199-284`).
- the file builtins in asynchronous mode: `file-ops.ts:94`, `:144`, `:178`, `:221`, `:243`.
- the `open` request: it awaits the reading of the file (`src/server/rpc/handlers/editing.ts:96`), then it makes the buffer and activates the mode (`:106-127`).
- `http-request` (`src/editor/tlisp-api.ts:2056`), `make-process`: they return at once and call back later.
- the saving and the loading of macros: they await the file system (`src/editor/api/macro-persistence.ts:56`, `:99`).
- a promise of T-Lisp.

These do not block. They are the places where **the state gets mixed** (part 2): the evaluation gives the editor up without telling anyone.

### 1.6 What the audit decides for each one

The rule of RFC-043 section 5.6: for an evaluation that the scheduler manages, the operations on subprocesses and on files are made suspendable. Each one keeps its return, its error, its timeout and its meaning for a promise of the language. One that stays a boundary is listed with its limit of responsiveness.

**Proposed for this phase, and decided on 2026-11-30 (decision 7, "The three subprocess calls"): only the first row is built in this phase.** The other rows that propose to make a call suspendable are not built: the clipboard, the manual, the walks and the project search stay boundaries in this phase, with the limit the table gives them. The table is kept as it was proposed, so that the decision can be read against it:

| Class | The proposal | The limit while it is a boundary |
|---|---|---|
| the three subprocess builtins of the editor | made suspendable in an evaluation that the scheduler manages: they start the process, release the editor, wait, take a slice again, and return what they return today, with their error and their timeout. On the sync evaluator they stay as they are | 30 s each |
| the clipboard and the manual | made suspendable in the same way | the time of the tool; a fraction of a second for the clipboard, up to a few seconds for a manual page |
| the walks and the project search | made suspendable: they read in pieces and release the editor between two pieces | the time of the walk: seconds for a large project |
| the small file calls | they stay boundaries: to make each one suspendable costs more than the fraction of a millisecond it blocks | a fraction of a millisecond on a local disk |
| the evaluation without a wait | it stays a boundary until the yield point of phase 2 | none: it blocks until it returns |
| the synchronous work of the editor on a key | it is measured with the keys (part 8) | the time of a key |

A test pins each row to the code. For each builtin of the first three rows, T11 of part 7: another owner's key is answered while it waits, with a fulfillment and with a rejection, and the builtin keeps its return, its error and its timeout. For each boundary, T19 of part 7: it is still a boundary, so that a change cannot make it block without the table changing. This is check 50 of section 6.4. Under decision 7, T11 covers the first row only, and T19 lists the clipboard, the manual, the walks and the project search among the boundaries.

---

## 2. The state of the daemon today

### 2.1 Who owns what

| State | Who holds it | Where |
|---|---|---|
| the editor: one model with the current buffer, the cursor, the mode, the command line, the minibuffer | one per daemon | `src/server/server.ts:155` |
| the interpreter, with every global variable, every key binding and `*Messages*` | one per editor | `src/editor/editor.ts:358` |
| the workspaces: their buffers by name, the metadata of each buffer, **the windows and the split tree**, the cursor and the viewport of the workspace | one map per daemon; one is active | `server.ts:168`, `src/core/contracts/workspace.ts:84-94` |
| a frame: its cursor, its viewport, its mode, its command line, its minibuffer, the name of its current buffer, its workspace | one for each window that a client has. Each successful handshake (`connect-frame`) makes a frame, and the connection holds the id of the last one it made. A handshake repeated on one connection makes another frame and leaves the earlier one in the map of the frames, with no connection that owns it | `src/core/contracts/workspace.ts:178-200`, `server.ts:1186`, `:1234`, `:1273-1274`, `:295` |
| which frame is active, which workspace is active | one of each per daemon | `server.ts:169-174` |
| the visual selection | one for the whole editor | `src/editor/api/visual-ops.ts:60`, `:102` |
| the history of undo | one for the whole editor | `src/editor/api/undo-redo-ops.ts:43-44` |
| an evaluation: its context, with its stack (since phase 1) | one per `executeAsync` | `src/tlisp/evaluator.ts:293` |

**What is shared by every frame:** the editor, the interpreter, the buffers of the workspace, the selection, the history of undo, the processes. **What is for each frame:** the cursor, the viewport, the mode, the command line, the minibuffer and the name of the current buffer.

**What a frame does not have:** windows. The workspace owns the window list and the split tree (`src/core/contracts/workspace.ts:87`, `:90`), and `frameToEditorState` gives every frame the windows of the workspace and one index of the current window for all (`server.ts:1007-1008`). The tabs of a workspace are "reserved for future use" (`src/core/contracts/workspace.ts:91`). RFC-042 decided layout tabs on 2026-11-27; none is built.

### 2.2 What happens today when two requests overlap

The daemon has no request loop of its own. Each connection has its handler (`server.ts:1184`), and each piece of data that arrives starts a new pass of it (`:1204`). Inside one pass the requests are awaited one after the other (`:1299`). Two passes can overlap at their waits.

A key press does this (`src/server/rpc/handlers/editing.ts:239-270`):

1. it makes its frame the active one and activates the workspace that the request names, or the one of its frame (`editing.ts:246-247`);
2. unless the request names another workspace than the one of its frame (`server.ts:562-565`), it copies the view of the frame into the editor (`editing.ts:248`, `server.ts:612-650`);
3. it awaits `handleKey` (`editing.ts:251`);
4. it copies the state of the editor into the workspace and into the frame (`editing.ts:252`, `:262`, `server.ts:655-677`). When the request names another workspace, the state is copied into every frame of the active workspace instead (`editing.ts:258-261`, `server.ts:682-701`). A key press for which no frame is resolved copies into every frame as well (`editing.ts:269-271`), and so does a key press or an `eval` request that ends in a quit (`editing.ts:279`, `:166`).

Step 3 can wait. While it waits, the editor holds the view of that frame, with the work half done. The next request of any client loads its own view into the same editor and works. When the first one goes on, **the editor holds the state of the second**: the first command writes into the buffer that is current now, moves the cursor of the other window, and at its step 4 copies that state into its own frame. I read this in the code. I did not open two windows to see it.

Four more facts of today:

- A request that names no frame goes to the frame that was active (`server.ts:603-607`). Its state is copied into that window.
- `syncEditorToAllFrames` (`server.ts:682-701`) copies the state of the editor into every frame of the active workspace. For a frame that has a minibuffer open it then puts back its own mode, its line of M-x (`mxCommand`), its focus and its minibuffer (`server.ts:685-698`). Its command line (`commandLine`, the line of `:`) is not put back: it takes the one of the editor (`server.ts:661`). Seven handlers call it, in eleven places: `save-file`, `open`, `insert` and the end of an `eval` request, when the request names another workspace or no frame is resolved (`src/server/rpc/handlers/editing.ts:57`, `:132`, `:182`, `:219`); `eval` and the key press when they end in a quit (`:166`, `:279`); the key press when the request names another workspace or no frame is resolved (`:259`, `:271`); the commands `kill-buffer` and `save-buffer` (`:315`, `:330`); and `workspace-move-window` (`src/server/rpc/handlers/workspaces.ts:284`).
- The client drops a request after 30 s (`src/editor/remote-editor.ts:7`) and shows an error line. The client repaints from a poll every 200 ms (`src/client/tui-client.ts:403`).
- A callback (the filter of a process, the answer of an HTTP request, the tick of a timer) runs in whatever view was loaded last. A filter that inserts into "the current buffer" inserts into the buffer of the window that typed last.

### 2.3 What an evaluation owns today

An evaluation owns its context: its stack and its ID (phase 1), and since phase 1 its scope, which says where it started (a command, an `eval` request, a callback) and which frame made it (`src/tlisp/evaluation-scope.ts`). It owns no view (the word is defined in part 3.1). After a wait it goes on with the state that is in the editor at that moment.

---

## 3. The scheduler

### 3.1 The words

- **Owner.** One of three kinds. (1) A frame, the workspace of that frame and its layout tab. (2) A workspace and its layout tab, with no frame in the owner. There are two ways to get there (part 3.4 says which owner a request has): the request names a workspace that is not the one of its frame, so its frame is not its owner; or no frame is found for the request. Its layout is the one layout of the workspace: the window list and the split tree that the workspace holds today (`src/core/contracts/workspace.ts:87`, `:90`). They stay on the workspace for this owner when step 3 of part 4 moves them to the frames. When tabs exist, the tab of this owner is the one that is active in that workspace. (3) The local owner of the single-process editor: a frame that no client made, with the workspace and its tab. An owner of the first and the third kind loads and publishes the view of its frame. An owner of the second kind has no view of a frame to load: it works on the state of the editor, which is then the state of the workspace itself, and the workspace is captured at the end of its slice as for any slice.
- **Job.** One piece of work that must hold the editor. It carries its entry identity (part 3.4): a request that changes the editor (a key press, an `eval`, an `open`, an `insert`, a save, an operation on a workspace), a callback that starts on its own, or the continuation of an evaluation after a wait.
- **Slice.** The time during which one job holds the editor. It begins when the job loads the view of its owner, or, for an owner of the second kind, when it makes the workspace of its owner active. It ends when the job publishes that view, or, for the second kind, when it captures that workspace.
- **View.** What a slice loads and publishes: the cursor, the viewport, the mode, the command line, the minibuffer, the current buffer (by name), the windows and the split tree (step 3 of part 4).
- **Park.** To hold the jobs of one owner back while that owner is paused (phase 2).

### 3.2 The rule

1. **One slice runs at a time.** A job that arrives while a slice runs waits in one queue, in the order in which it arrived.
2. **A slice loads the view of its owner when it begins, when its owner has a view** (the kinds of part 3.1). If the workspace of the owner is not the active one, the slice makes it active first, as the key press of today does. A request that names another workspace loads no view of a frame: it makes that workspace active, and the editor keeps the state of that workspace (part 3.1).
3. **A slice publishes the view of its owner when it ends.** It publishes to that owner. The copy into every frame of the active workspace exists today in three cases, and this design keeps the three (decided on 2026-11-30, decision 14: two of the three; see below the list). This rule is the one account of them: the other parts of this design point here. In each case the state of the editor is copied into every frame of the active workspace (`server.ts:682-701`), and what such a frame keeps is what it keeps today (part 2.2): a frame that has a minibuffer open keeps its own mode, its line of M-x, its focus and its minibuffer; its command line takes the one of the editor.
   - (a) A request that names another workspace than the one of its frame. Its result goes into every frame of that workspace (`editing.ts:258-261`).
   - (b) A request that names no frame while no window is attached (`editing.ts:269-271`). There is no frame to reach, as a rule: the case exists in the code and is empty in practice.
   - (c) A request that ends in a quit: an `eval` request or a key press that quits the editor copies into every frame, so that every window learns that the editor quits (`editing.ts:165-168`, `:277-281`).

   The scheduler makes each of these copies inside the slice, before the slice is released. Whether (b) should stay is RFC-047's question (its step 12, a proposal): it was Question 11 in part 9.

   **Decided on 2026-11-30 (decision 14, "Only the purposeful case"):** the copy stays for case (a), a request that names another workspace on purpose. Case (b) is removed: a key press for which no frame is found copies its state into no frame. It is a request of the second kind of owner (part 3.1): the workspace is captured at the end of its slice, as for any slice. Case (c), a quit, was not in the question, and it stays: every window has to learn that the editor quits. So the scheduler makes that copy in two cases. The code of today still has the third (`editing.ts:269-271`); it goes when the scheduler takes the copies over from the handlers (step 2 of part 4.2).

   **A limit of this design, in case (a).** A request that names another workspace copies its result into every frame of that workspace. For a frame of that workspace the copy does what it does today (`server.ts:655-660`): the cursor and the mode of the frame take those of the editor, unless the frame has its minibuffer open (`:685-698`). RFC-043 asks, in its check 42, that after such an `open` request "the cursor, the mode and the layout of B are as B left them", also with a workspace override. **The two cannot both hold when B is a frame of the workspace that the request names.** This design keeps the copy of today and does not reconcile the two. Under rule 3 as it stands, check 42 holds for a frame B that is not in that workspace. It holds for every B only if the copy of case (a) ends, which is option (c) of Question 11. The choice was the user's. Decided on 2026-11-30 (decision 14): case (a) stays, so the limit stands. Check 42 holds for a frame B that is not in the workspace the request names.
4. **A slice never holds the editor while it waits.** Before a wait it publishes and releases. After the wait it takes a new slice and loads the current view of its owner. It is the same owner as before the wait, so it is the same load (part 3.1): what another slice published in between, if that was the same frame, and never a copy from before the wait.
5. **A request that changes the editor is answered exactly once.** The answer carries the state that was published last. A request of the two other classes is answered as today.

Rules 1 to 3 are what the key press of today already does for a request that does not name another workspace. For one that does, today is the exception of rule 3. Rule 4 is new, and it is what stops the mixing of part 2; it comes with step 4 of part 4, and before that step a job holds its slice across a wait, as today. Rule 5 follows from rule 4.

### 3.3 What a slice loads and publishes

| Step | What it does | Today's name |
|---|---|---|
| load | makes the workspace of the owner active; copies the view of the frame into the editor: the current buffer by name, the cursor, the viewport, the mode, the command line, the minibuffer, the focus; the windows and the split tree of the frame (step 3). For an owner without a frame there is no view to load: the editor keeps the state of the workspace, whose layout is the one the workspace holds (part 3.1). A request that names another workspace is of that kind: it makes that workspace active and copies no view in (part 3.1) | `activateFrameWorkspace`, `syncFrameToEditor` (`server.ts:558`, `:612-650`) |
| publish | copies the state of the editor into the workspace (the buffers by name) and into the frame; makes the answer for the frame from the frame and the workspace. For an owner without a frame there is no frame to publish to: the workspace is captured. Then, in the cases of rule 3 of part 3.2, the state is copied into every frame of the workspace | `captureActiveWorkspace`, `syncEditorToFrame`, `frameToEditorState` (`server.ts:402`, `:655-677`, `:962`) |

**What the load of today copies that it need not.** `syncFrameToEditor` and `syncEditorToFrame` copy the minibuffer with `cloneJsonValue` and `structuredClone` each time (`server.ts:645-646`, `:672-673`). A callback needs none of that (part 3.8). Part 8 says what must be measured.

**A draw reads the published state.** `frameToEditorState` reads the buffers and the windows from the editor as it is now (`server.ts:963`). After step 3 of part 4 it reads them from the workspace and from the frame, so that a `render-state` request needs no slice and never shows the state of another frame.

### 3.4 Where the switches are

There are two doors. Every request passes through the first: the router sorts the 25 methods there, and the handshake, which is not one of them, is a job there too. The jobs of the first two classes take a slice; a request of the other two classes goes on without one. Every callback passes through the second.

**The handshake is not one of the 25 methods, and it changes the editor.** `connect-frame` (`server.ts:1234`) is handled before `processRequest` and before the router. Its protocol stays there, as today: the version is checked and the answer is written. But the handshake activates a workspace (`:1257`): that captures the active workspace, awaits the loading of another one, and applies it to the editor (`server.ts:394-400`). Then it makes the frame (`:1273`). So the part of the handshake that changes the editor and the workspaces is a job of the second class, and it takes a slice. The capture of the workspace runs in the slice. The loading of the workspace is a wait: from step 4 of part 4 on, the slice is released before it and taken again after it. The frame is made and the answer is sent in the slice.

**The cleanup of a connection that goes away changes the editor too.** The handlers of `close` and `error` (`server.ts:1332-1348`) run outside `processRequest`, and they call `deleteFrame` (`:820`), which runs one form of T-Lisp (`:828`) and kills a buffer (`:829`). The rule: the connection is forgotten at once, as today. The part of the cleanup that changes the editor is a job, and it waits for its turn. A job of the owner that is gone is dropped from the queue and is not run.

**The door of the requests.** Every request of a client goes through `processRequest` (`server.ts:1496`) to the router (`:1505`, `src/server/rpc/router.ts:354`). The scheduler wraps the router there. It sorts the methods into four classes, with the inventory of the router (`server.ts:1388-1414`, 25 methods):

| Class | The methods | What the scheduler does |
|---|---|---|
| changes the editor for a frame | `keypress`, `eval`, `command`, `query`, `insert`, `open`, `save-file` | a slice for the owner of the request |
| an operation on a workspace | `workspace-list`, `-new`, `-switch`, `-save`, `-load`, `-kill`, `-rename`, `-move-window` | a slice for the owner of the request. Each one awaits a workspace file inside it and reads or changes state before and after the wait (part 1.5); step 5 of part 4 is where each is split around its wait |
| reads a state that was published, or records a fact about a frame | `render-state`, `capture`, `status`, `frames`, `clients`, `client-event` (the client tells the size of its terminal) | no slice |
| no editor | `ping`, `server-identity`, `shutdown`, `confirmation/mediate` | no slice |

The two entries that are not methods, the handshake and the cleanup of a connection, are not in the table: each is a job of the second class (below). A `render-state` that names no frame answers with the state of the editor itself (`src/server/rpc/handlers/frames.ts:89-91`): the state of the owner that has no frame.

**The identity of each entry.** A job carries its origin and, for a request, the name of its method, and it keeps them across its waits (RFC-043 sections 5.6 and 6.4, item 2). A key press has the origin `command`. An `eval` request has the origin `eval`. `insert`, `open`, `save-file`, the commands that change state (`kill-buffer`, `save-buffer`), the operations on a workspace, and the two entries that are not methods (the handshake, the cleanup) have the origin `rpc`, with the name of the method. A frame says whose state is owned; it does not make a request an interactive command. The identity travels with the work that is nested in the request: the hooks of the mode that `open` activates inherit the context of the `open` request. The evaluation scope of phase 1 has the origins `command`, `eval` and `callback` (`src/tlisp/evaluation-scope.ts:10-16`); `rpc` and the name of the method are added to it in step 1 of part 4.

**The owner of a request.** It is chosen in this order. This is the one place that says which owner a request has; part 3.1 says what each kind of owner is.

1. **The frame of the request.** The frame it names, or the frame of its connection. The frame of a connection is the last one it made with `connect-frame`; the server gives it to a request of that connection for `keypress`, `render-state` and `client-event` (`server.ts:1291-1296`). A request that names no frame, and whose connection gives none, goes to the frame that is active, when there is one (`server.ts:603-606`).
2. **A request that names another workspace.** If the request names a workspace that is not the one of that frame, its owner is of the second kind: that workspace with its layout tab. The frame is not the owner (`server.ts:562-565`). What such a request loads and publishes is in the paragraph after this list.
3. **A request for which no frame is found in step 1.** Its owner is of the second kind too: the workspace the request names, with its layout tab, or the active workspace when it names none. Today a key press for which no frame is found activates the workspace the request names, or the active one (`editing.ts:269-270`). There the scheduler loads no view of a frame and publishes to no frame; the workspace is captured at the end of the slice.
4. **Every other request.** Its owner is the frame of step 1, with its workspace and its layout tab.

Whether a request that names no frame should keep reaching the window that is active is the question of RFC-047 step 12, which is a proposal; the scheduler records which owner each request had, so that step can use it.

**A request that names another workspace.** A request can name a workspace that is not the one of its frame (`server.ts:562-565`). Such a request is a request of the workspace it names. Its owner is of the second kind for that workspace: the workspace, and no view of the frame. Today the handlers do that in part. `open`, `eval`, `insert` and `command` activate the workspace the request names (`editing.ts:77`), and so does a key press (`:247`, and `:269` without a frame); a key press copies no view of the frame into the editor (`:248`). `save-file` does not: it saves from the workspace that is active (`:44-57`). `query` does not: it is read-only, and reads the workspace of the frame or the state of the editor (`:374-382`). The operations on a workspace do not read the field as a frame target; most of them take it as the name of the workspace they act on when they give no other name: six through one resolver or its like (`src/server/rpc/handlers/workspaces.ts:34-42`, `:139-140`, `:166-169`), while `workspace-save` takes `name` or the active workspace and `workspace-list` takes none. So the owner the function gives such a request is not always the workspace a handler of today works on (the spec of step 1 pins which). The load of the scheduler (step 2) makes the workspace of the owner active, and that is what makes the rule hold for every request of the first two classes. When the request ends they put back the workspace and the frame that were active before (`:80`, `server.ts:568-574`). The scheduler does the same, and a continuation after a wait keeps that owner. What such a request publishes is in rule 3 of part 3.2, case (a).

Whether a request that names no frame should keep reaching the window that is active is the question of RFC-047 step 12, which is a proposal; the scheduler records which owner each request had, so that step can use it.

**The door of the callbacks.** A callback that starts on its own makes a job and enters the queue with the view of its process (part 3.8), through one function next to `reportCallbackResult` of phase 1 (`src/editor/error-report.ts:22`): `enterCallback(view, run)`. The contract of each entry, which is that of RFC-043 section 5.6:

- it is a new evaluation, with its own ID and its own stack (phase 1 gives a stack to each evaluation: `src/tlisp/evaluator.ts:293`);
- a returned error and a rejected error are each reported once, to the latest diagnostic and to `*Messages*` (`src/editor/error-report.ts:14-25`, `:66-75`); no buffer opens and nothing pauses;
- it keeps the session and the workspace of the editor that started it;
- the next filter waits until the one before it has settled, and the sentinel runs after the last filter.

**Where T-Lisp starts on its own, from an event.** There are nine places today: `src/editor/tlisp-api.ts:184` (the tick of the transient timer), `:1826` and `:1829` (a process filter that returns an error, and one that rejects), `:1916` (a sentinel), `:2073`, `:2081` and `:2090` (the filter and the two completions of an HTTP request), `:2391` (the append of a line of a comint command); `src/editor/api/confirmation-ops.ts:43` (a confirmation handler); and `server.ts:828` (the form that runs when a client disconnects; it goes through `interpreter.execute` and not through `evalTlisp`). The first eight report through `reportCallbackResult` since phase 1. The ninth does not: its result is dropped today.

**Where T-Lisp starts outside a key and outside a request: the whole search.** The search `grep -rn "evalTlisp" src --include="*.ts" | grep -v "/handlers/"` gives 65 lines. This table sorts all of them into seven groups. The first is the group of the callbacks; the others say where their slice comes from.

| Group | The lines | What they are |
|---|---|---|
| T-Lisp that starts on its own, from an event | 8 lines: `src/editor/tlisp-api.ts:184`, `:1822`, `:1915`, `:2073`, `:2081`, `:2090` and `:2391` and `src/editor/api/confirmation-ops.ts:43`. The ninth place of that kind, the disconnect, goes through `interpreter.execute` and is not in the search | the callbacks: through the second door (step 6) |
| a form that a builtin evaluates while it runs, whether the builtin returns, reads or drops the result | 13 lines: the builtin that starts the transient timer loads a module first and drops the result (`src/editor/tlisp-api.ts:182`); five places in the factories of the builtins that evaluate a form and return what it gives (`:678`, `:686`, `:750`, `:787`, `:833`); the builtin of a comint command makes its buffer, and drops the result (`:2381`); queries of the name of the buffer and of the mode, given to the comint and the snippet operations (`:2397`, `:2414`, `:2418`); `editor-eval-tlisp`, where a failure becomes a hashmap (`src/editor/api/eval-ops.ts:93`); a liveness query inside a builtin (`src/editor/api/confirmation-ops.ts:102`); the marks (`src/editor/api/bindings-ops.ts:130`) | inside a command or a request; its slice is that of the command or of the request |
| a hook of a mode | 5 lines, each one `run-hooks`: `src/editor/api/major-mode-ops.ts:94`, `:275`, `:578`; `src/editor/api/minor-mode-ops.ts:144`, `:153` | inside a command or a request; checks 22 and 40 of RFC-043 are about these five places, and step 7 builds them |
| the work of a major mode outside its hooks | 4 lines: the syntax of the mode (`src/editor/api/major-mode-ops.ts:82`, `:256`); a message when a mode is not registered (`:108`); the registration of a hook (`:558`) | inside a command or a request; its slice is that of the command or of the request |
| the functional runtime | `src/editor/functional/cmd.ts:69`, `:77` | a failure becomes a message |
| the loading of a file or of a mode, on a command or at the startup | `src/editor/api/load-ops.ts:60`; `src/editor/mode-loader.ts:39` | inside a command or a request, or before any slice exists |
| the rest, which evaluates nothing | the other 31 lines: the definitions that bind `evalTlisp` in the editor (`src/editor/editor.ts:583`, `:3499`, `:3506`); the binding passed on to another module (`src/editor/tlisp-api.ts:435`, `:2125`, `:2297`); the guards that test that the binding exists; the declarations of types; comments | no evaluation |

### 3.5 A key that arrives for another window while a slice runs

It waits in the queue. It runs when the running slice ends, or when that slice releases the editor at a wait.

For the user of the second window:

- while the first command runs without waiting, the second key waits as long as the first command lasts. That is so today too: the daemon is one thread.
- when the first command begins to wait (a file, a process, a promise), the second key runs at once. Today it runs too, but the first command then goes on in the state of the second window (part 2).
- if the first command runs for more than 30 s without any wait, the client of the second window drops its request and shows its error line, as today (`src/editor/remote-editor.ts:7`).

**What the client of the first window sees when its command begins to wait.** Its key is answered at that moment, with the state as it is (statement 7 of part 0). The command goes on under the daemon. What it changes later appears through the poll of the client (every 200 ms, `src/client/tui-client.ts:403`). The client needs no change for that: it already draws what the poll brings. **This changes what the client sees today**, and it is Question 2 in part 9. Decided on 2026-11-30 (decision 4): "Answer at the first wait". It is built with step 4 of part 4.2.

**The order of the queue.** One queue, in the order of arrival, is the proposal. Keys of a human before the queued work of agents is an option: Question 1. Decided on 2026-11-30 (decision 3): "Human keys first". The keys of a human are taken before the work an agent queued, in the same daemon; then one queue in the order of arrival. Each job carries who queued it. How the daemon tells a human from an agent is decided too (decision 17): every connection declares what it is, and the daemon keeps the mark on the frame. Step 1 of part 4.2 adds the mark. The order itself is built with step 2, with the queue.

### 3.6 How a wait yields: the cooperative wait

A job that is about to wait for something outside does three things:

1. it publishes the view of its owner (rule 3 of part 3.2) and releases the editor;
2. it waits;
3. it takes a new slice and loads the current view of its owner (the same owner as before the wait: part 3.1).

Only after the third step does it go on and change the interpreter, the editor, the frame or the workspace. A rejection keeps the error of the operation, as today.

**Where an evaluation can wait.** An evaluation waits for something outside in nine places, and nowhere else. This is the inventory; the other parts of this design point at it.

- **Eight openings of a promise of T-Lisp** in the async evaluator. Each goes through `awaitIfPromise` (`src/tlisp/async.ts:40`): the final result of the evaluation (`src/tlisp/evaluator.ts:549`), the value of a binding of a `let` (`:1210`), an argument of a call (`:2077`), the result of a builtin inside `Either.right` (`:2128`), the direct result of a builtin (`:2135`), the test of a `while` (`:2699`), an expression of a `progn` that is not the last (`:2822`) and the last expression of a `progn` (`:2835`). These are the eight boundaries of RFC-043 section 5.6, and its rule for each of them stands: what is retained before the opening, and what is captured on a rejection.
- **The call of an async builtin** (`evaluator.ts:2111`).

The async path has seventeen other `await`s (`grep -n "await " src/tlisp/evaluator.ts` lists twenty-six lines in all): for example `evaluator.ts:2813` awaits the evaluation of an expression of a `progn`. They await a part of the same evaluation. They add no wait of their own: when that part waits for something outside, it does so at one of the nine places above. The nine places are those of the cooperative wait: the eight openings with step 4 of part 4, and the call of an async builtin with step 5, when the builtins that await inside themselves are split. Until step 5 a builtin that awaits directly keeps its slice (below). T11 and T12 of part 7 check each of the nine, with a fulfillment and with a rejection.

**No promise more on the path of a key: a target of the design, not a fact of today.** Today `awaitIfPromise` is an `async` function (`src/tlisp/async.ts:40-45`). When the value is not a promise it waits for nothing, but it returns a promise, and the evaluator awaits it (`evaluator.ts:549`). So each of the eight openings costs a turn of the microtasks today, promise or not. The proposal is this: the cooperative wait looks at the value before the `await`, with a test that allocates nothing (`isPromise`, `src/tlisp/async.ts:41`).

- The value is not a promise: nothing is released and nothing is taken again. The path is the one of today, and the scheduler adds nothing to it.
- The value is a promise: the slice is released before the wait and taken again after it. When no other job waits, releasing and taking again changes two fields, and adds no promise and no turn.

**What this does not do.** It does not remove the promise that `awaitIfPromise` returns today for a value that is not one. That is a change of the helper on its own; part 8.2 names it as a proposal and gives its test. Decided on 2026-11-30 (decision 13): the helper stays as it is here. The conversion of the runtime (design A: a promise from every form) is not part of this design and is not started by it. Step 9 of part 4 can make single builtins wait (part 1.6); that is not the conversion, and a builtin made suspendable stays as it is on the sync evaluator.

**Where a builtin waits.** An async builtin can await inside itself. The workspace builtins do (`server.ts:1100-1125`): their handlers await a workspace file and read or change state before and after the wait (part 1.5). The rule of RFC-043 section 5.6 gives the split of each one: the part that reads or changes state before the wait stays in the slice; the wait releases the slice; the part that changes state after the wait runs in the slice that is taken again. So an async builtin that awaits outside work does it through the evaluation context: `await context.wait(() => the external part)`, and what changes the state comes after. A builtin that awaits directly, without the door, keeps its slice across its wait. That blocks the other windows for that time: it is today's behavior, and it is safe. T11 of part 7 is a table test: for each async builtin, with a fulfillment and with a rejection, another owner's key is answered while it waits, and the state changes only after the slice was taken again.

**A report is written in a slice.** An error is reported in the slice of the evaluation that failed: at the end of a command, in the slice of its request; after a wait, in the slice that the continuation took. A request that has ended never copies a state again.

**A continuation enters through a scheduled call.** The code that runs after a wait is a new job: it takes its number in the queue. A promise that rejects gives the error of today, in the slice that the continuation took.

### 3.7 How a paused program waits without stopping the other windows

This is the use that phase 2 makes of the scheduler. The design is here so that phase 2 has nothing to add to the scheduler.

- The pause is a wait (RFC-043 section 5.3). The pause function awaits the choice of the user through the cooperative wait: the slice is released at step 1 of part 3.6 and taken again only when the choice is made.
- While the pause lasts, the jobs of that owner are **parked**: they wait in the queue and are not run, except the keys of the debugger. The scheduler knows that an owner is paused and which of its jobs are the commands of the debugger. An owner without a frame is parked the same way: the jobs that have it as their owner wait.
- The work of another owner runs as usual: its keys take their slice, load their own view and publish it. The paused program holds no slice and no view.
- Two owners can be paused at once. Each has its parked jobs. `Continue` in one releases that one only.
- The report buffer of an owner is part of its view (the windows of step 3). So the debugger of one window is not in the window of another.

### 3.8 The single-process editor

`tmax` without a daemon runs the same `handleKey`, and its window is the state of the editor (`src/steep/assam.ts:124`, `src/main.ts:240`).

- It has one owner, the local one. Each key takes a slice for it, through the same scheduler.
- A callback takes a slice with the view of its process. When the callback ends, the scheduler loads the view of the local owner again, so that the window shows the buffer and the cursor of the human and not those of the callback. In the daemon this is not needed: a window reads a state that was published (part 3.3). The contract of the callbacks (part 3.4) is the same for the local owner.
- The scheduler lives in the editor, not in the server, so that both use the same one. RFC-047 §4.9 decided that the window of the human is the local frame in this mode (its Question 21). The scheduler is where that frame gets its view.

### 3.9 What TypeScript provides and what T-Lisp owns

The rule of the project (RFC-043 section 5.9): TypeScript provides facts and primitives; T-Lisp owns the logic.

| TypeScript provides | T-Lisp owns |
|---|---|
| the queue, the slices, the load and the publish, the cooperative wait, the parking of an owner | nothing of the scheduler: it has no decision that a user sees, except the answers to the questions of part 9, which are written in the manual |
| the facts for the debugger: which evaluations of an owner are parked, which is paused | what the status line says about a paused owner, which jobs are the commands of the debugger (phase 2) |

---

## 4. What changes, where, and in which order

### 4.1 The files

| File | What changes |
|---|---|
| `src/editor/runtime/scheduler.ts` (new) | the scheduler: the owner, the job, the queue, the slice, the cooperative wait, the parking |
| `src/core/contracts/workspace.ts` | a frame gets its windows, its split tree and the index of its current window; a workspace keeps them as the layout that is saved |
| `src/server/server.ts` | `processRequest` is the door of the requests (the protocol of the handshake `connect-frame` stays before the router, as today; the part of the handshake and of `deleteFrame` that changes the editor becomes a job); `syncFrameToEditor`, `syncEditorToFrame` and `activateFrameWorkspace` become the load and the publish of a slice; `frameToEditorState` reads the frame and the workspace |
| `src/server/rpc/handlers/editing.ts` | the handlers stop copying the state themselves; the copies of rule 3 (part 3.2) are made by the scheduler; `open` is split in the read of the file and the making of the buffer |
| `src/tlisp/types.ts`, `src/tlisp/async.ts` | the evaluation context gets the slice it runs in and `wait`, the cooperative wait for a builtin |
| `src/tlisp/evaluator.ts` | the eight openings of a promise (part 3.6) go through the cooperative wait; the call of an async builtin, the ninth place, does so with step 5, when the builtins are split |
| `src/editor/tlisp-api.ts`, `src/editor/api/confirmation-ops.ts` | a callback enters as a job with the view of its process |
| `src/editor/editor.ts`, `src/steep/assam.ts`, `src/main.ts` | the local owner; a key takes a slice |
| `src/cli/launcher.ts`, `docs/tmax/tmax.texinfo` | step 2b only, the watchdog: the launcher warns when the daemon has not answered a `ping` for 10 seconds (decision 16), and the manual says that a loop with no wait blocks every window in this phase |
| the client | **no change** in this design, with one exception that decision 17 asks for: the TUI client and the one-shot client say what they are when they connect (step 1; the names of the field and of the flag are in the spec of step 1, `SPEC-DBG-SCHEDULER-S1-OWNER.md`) |

### 4.2 The steps

Each step lands on its own. Each one keeps `tmax file` working for a user who types it: the client sends the same requests and gets the same answers.

| Step | What it builds | What keeps working | What proves the change |
|---|---|---|---|
| 1. The owner of each request | a pure function that gives the owner, the class and the entry identity (the origin, and the name of the method) of a request, for the 25 methods and for the two entries that are not methods: the handshake and the cleanup of a connection that goes away (part 3.4). The evaluation scope gets the origin `rpc` and the name of the method. The frame gets the mark of decision 17: a human or an agent, as its connection declared | everything that a user sees: no handler changes | T1 |
| 2. The scheduler at the door | the queue and the slice; `processRequest` runs each job of the first two classes in a slice; the part of the handshake and of the cleanup that changes the editor enters as a job; each job carries its entry identity across its waits, and who queued it (decision 3); the handlers of the first class stop copying by themselves. The copy of rule 3, case (b), is removed (decision 14). A job holds its slice across a wait in this step: nothing is released at a wait before step 4 | a key does what it did: load, work, publish | T2: two requests that overlap do not mix their state, because the second waits for the first; a handshake and a cleanup that arrive while a slice runs wait for it. T5: an error during the publication releases the slice (check 53). T6: the queue keeps its order. T8: a key that does not wait is answered in the same turn as before. T16: a slice that never ends is a boundary, which the test shows and does not hide. T20: the cost of this step |
| 2b. The watchdog | nothing in the editor. The launcher warns when the daemon has not answered a `ping` for 10 seconds. The manual says that a loop with no wait blocks every window in this phase. Both are decided (decisions 6 and 16) | everything, when the daemon answers a `ping`: the launcher starts the daemon and opens the window as it does today | the spec of this step names its tests |
| 3. The windows of a frame | the window list, the split tree and the index of the current window move from the workspace to the frame; `frameToEditorState` reads the frame and the workspace | a window shows the buffers it showed | T9: two frames in one workspace with two splits, each with its own, in the stored state and in the rendered state (check 38); the report of an error opens in the window of its frame and `q` puts back the split of that frame (checks 12 and 38). T10: `render-state` answers without a slice. T20 |
| 4. The cooperative wait | the eight openings of a promise (part 3.6) release and take a slice; the key whose command begins to wait is answered then, once (Question 2, decided on 2026-11-30: "Answer at the first wait"). A wait that never ends is dropped after one hour, and `*Messages*` says so (decision 5). A builtin that awaits inside itself keeps its slice until step 5 | a key that does not wait answers as today | T3: two owners that overlap across a wait; neither overwrites the state of the other (check 51). T4: after the wait the continuation loads the latest state of its owner (check 52). T7: one answer for each key, and no late overwrite (check 54). T8, again. T12, for the eight openings: each with a fulfillment and with a rejection (checks 24 and 25). T15: an owner that goes away during a wait. T17: a wait that never ends. T21: the whole of check 13 as one sequence. T20 |
| 5. The async builtins | each builtin that awaits outside work is split: the part before the wait stays in the slice, the wait goes through `context.wait` and releases the slice, and what changes the state comes after, in the slice taken again (part 1.5 gives the split of each workspace builtin). The identity of the request stays with its continuation, and the hooks of the mode that `open` activates inherit it | the workspaces work as today | T11: a table test of every async builtin, with a fulfillment and with a rejection (check 24); and the `open` request in every case of check 42, with the limit that T11 states for the workspace override. T12, for the call of an async builtin. T20 |
| 6. The callbacks | each callback that starts on its own is a job with the view of its process: the workspace and the current buffer at the moment of the `make-process`, of the HTTP request, of the timer (Question 7, decided on 2026-11-30: "Workspace, buffer, cursor"). Every message of a callback is written, with a count of how many times it came in a row (decision 10, Question 8a). Each entry keeps the contract of part 3.4: a new evaluation with its own ID and stack; a returned error and a rejected error each reported once, to the latest diagnostic and to `*Messages*`; no buffer and no pause; the session and the workspace of the editor that started it | the output of a process reaches its buffer as today | T13. T20 |
| 7. The hooks | a hook that fails is reported once, at the end of the command, in a slice of its owner | a command that activates a mode works as today | T14: checks 22 and 40 of section 6.4, which phase 1 left unbuilt. T20 |
| 8. The single-process editor | the local owner; a key and a callback take a slice (Question 9, decided on 2026-11-30: "The scheduler there too") | the window of `tmax file` without a daemon | T18, with the tests of RFC-047 §4.9 for the local frame. T20 |
| 9. The audit | the calls that Question 5 makes suspendable (decided on 2026-11-30, decision 7: the three subprocess builtins only) | each builtin keeps its return, its error and its timeout | T11 for each one that is made suspendable; T19: the boundaries that stay are listed (check 50). T20 |

Steps 1 and 2 change no behavior that a user sees. The watchdog (step 2b) changes nothing in the editor: it adds a warning to the launcher and a sentence to the manual. Step 4 changes one behavior: a key is answered when its command begins to wait. Steps 3 to 9 each change what the code does inside, and what the user sees is the same window with the right state in it.

**What each step does not do.** It does not convert the runtime: it does not make every form of the language return a promise (design A). It does not add a pause: that is phase 2. It does not build the tabs of RFC-042. **One step makes single builtins wait, on purpose:** step 9. The user chose it on 2026-11-30 (decision 7), for the three subprocess builtins only. A builtin that blocks the daemon today, such as `shell-command` (`src/editor/tlisp-api.ts:1488`, `:1502`), would await through the cooperative wait instead, in an evaluation that the scheduler manages, as RFC-043 section 5.6 asks. That is not the conversion: the form still returns what it returns, with its error and its timeout, and on the sync evaluator the builtin stays as it is today. The file builtins already have the two ways (part 1.5: `src/editor/api/file-ops.ts:94`, `:112`).

**The order can change in one place.** If RFC-042 lands its layout tabs before step 3, the windows go under the tab of the frame at once (part 5). If it lands after, step 3 moves them from the frame to its tab: one structure, in one file.

---

## 5. How it meets RFC-042 and the window policy of RFC-047

### 5.1 RFC-042: layout tabs

RFC-042 §3 was decided on 2026-11-27: layout tabs as vim tab pages inside a named workspace; a tab owns a window tree and its terminals, over the shared buffers; a buffer tab bar is removed; each tab has its own working folder.

- **The owner has a tab from the first line of the scheduler.** An owner is a frame, a workspace and a tab (RFC-043 section 5.5), or a workspace and a tab when no frame is its owner (part 3.1). Until a tab exists, the tab of an owner is the one layout of its frame, or of its workspace when the owner has no frame (part 3.1). So the scheduler does not change when the tabs land: a frame has one tab, then several.
- **The windows are where the tab is.** Step 3 puts the window list and the split tree on the frame, as the one layout of its one tab. RFC-042 says that a tab owns a window tree. When a tab exists, the layout is its layout: the same two fields, held by the tab instead of the frame.
- **A pause in one tab does not stop the other tabs.** The parking of part 3.7 is by owner, and the tab is part of the owner.
- **Closing a tab with a working agent confirms first.** The scheduler gives the fact: whether an evaluation of that owner is running or parked. The confirmation is T-Lisp, in RFC-042.
- **Terminals belong to a tab.** The scheduler does not move them. A terminal is a process today, with a buffer; its output is a callback, which gets the view of its process (step 6).

### 5.2 RFC-047 §4.9: the window policy

The user decided the eight rules of §4.9 on 2026-11-29. The goal, in the words of the user: agents and humans work simultaneously in the same buffer.

| The rule | How the scheduler meets it |
|---|---|
| a frame belongs to its client; a `keypress` on the frame of another connection is refused | the scheduler does not decide that. It gives the fact that RFC-047 step 13 needs: the owner of a request is the frame of its connection or a frame it names, except when the request names another workspace (part 3.4) |
| sharing a buffer is the goal: the agent has a frame of its own on that buffer, with its own cursor | the cursor, the viewport and the mode are in the view of a frame. Two frames on one buffer each load their own view and publish their own. **This holds across a wait with the scheduler; today it holds only until one of them waits** (part 2) |
| an edit made through one frame appears in the other | the buffers are in the workspace, by name. A slice publishes the buffer objects of the editor into the workspace at its end. After step 3, `frameToEditorState` looks a buffer up by name in the workspace each time it builds the state of a frame: that is step 14 of RFC-047, and the scheduler is where it goes |
| undo is one history for the buffer (Question 14) | the history stays in the editor and is shared by every frame, as the decision says. Nothing moves |
| one visual selection for each frame (Question 15) | the selection is in the editor today (`src/editor/api/visual-ops.ts:60`). It becomes a field of the view, loaded and published with the cursor. Step 15 of RFC-047 owns the rule; the load and the publish of a slice each have one place where it goes |
| any key of the human takes the permission back (Question 16) | when the permission is taken back, the scheduler drops the jobs that the agent queued for that frame: one function, `dropQueued(owner, client)`. A slice of the agent that runs at that moment ends first: the daemon is one thread |
| a save tells every other window on the buffer (Question 20) | at the end of the slice of a save, the scheduler publishes the view of the owner as always, and the note of RFC-047 step 15 rides in the state of each frame on that buffer at its next `render-state` |
| the window of the human is the local frame in the one-process mode (Question 21) | part 3.8 |
| `request-frame` waits under an id | `request-frame` is a call that RFC-047 proposes (its part 3, `docs/rfcs/RFC-047-daemon-as-agent-control-surface.md:721-725`). It is not in the inventory of today. When it exists, it waits for a key of another frame and takes no slice while it waits: it belongs to the fourth class of part 3.4 |
| an agent is active in the buffer: the status line of every window on the buffer says so, and the lines of the last edit of an agent are marked for a moment (Question 17) | the scheduler gives two facts and owns no rule: which owners have a frame on a buffer, and when each of them was last active. The time is on the frame today (`src/core/contracts/workspace.ts:194`, `server.ts:675`). What the window shows is RFC-047's rule (its part 4) |
| no limit on the agents that work in one buffer (Question 18) | the scheduler counts nothing: each agent is an owner with a frame of its own, and the queue holds any number |
| the human can close the connection of an agent (Question 19) | to close the connection is a disconnect: `deleteFrame` (`server.ts:820`) drops the owner, its jobs in the queue, its report and its buffer. The call `client-drop` is RFC-047's (its step 15) |

**One fact that the scheduler adds to §4.9 (5).** RFC-047 says: a key and a call never run at the same moment, and a call that waits lets the next one start. With the scheduler the second half changes: a call that waits releases the editor **and takes it back with its own view**. So "what can go wrong when two write at once" loses the case of the state that is mixed at a wait.

---

## 6. The failure cases, and what the user sees

| The case | What happens | What the user sees |
|---|---|---|
| **A slice that never ends: a loop with no wait.** `(while t nil)`, a `sort` of a huge list | the daemon is one thread. Nothing else runs until the loop returns. The scheduler cannot see it: it runs on the same thread | every window stops answering. After 30 s each client shows its error line (`src/editor/remote-editor.ts:7`). The exits are the key that interrupts the process, and `tmax --stop`. **This is so today, and the scheduler does not change it.** The yield point of phase 2 (every 1,000 expressions, RFC-043 section 5.6) is what turns the loop into a series of slices that the stop key can reach. Decided on 2026-11-30 (decision 6): accepted for this phase. The manual says so, and the watchdog of the launcher warns after 10 seconds (step 2b of part 4.2) |
| **A wait that never ends: a command that waits for a promise that nobody resolves** | the slice was released at the wait. The job stays in the list of the waiting jobs of its owner. The other windows work | the window of that owner shows no error: its key was answered at the wait. The command never ends. The waiting job goes when its owner goes away. A limit of time is Question 3. Decided on 2026-11-30 (decision 5): after one hour the waiting job is dropped, and `*Messages*` says so |
| **A pause in one window while another closes** | each owner has its pause and its parked jobs. The closing of window B drops the owner B: its pause, its parked jobs, its report and its buffer. The pause of A is not touched | the window of A still shows its debugger; `Continue` works there |
| **A client that goes away during a pause, or during a wait** | the connection is forgotten at once. The part of `deleteFrame` (`server.ts:820`) that changes the editor waits for its turn as a job (part 3.4), and drops the owner. A continuation that was waiting for that owner is not run: when its wait ends, the scheduler finds no owner and drops it, and writes a line to `*daemon*`. In phase 2 the paused program is left with the error "left: the client disconnected" (RFC-043 section 5.3) | nothing: the client is gone. Another client keeps working |
| **Two pauses at once** | two owners are parked. The work of each is held for its owner. The work of a third owner runs | `Continue` in A goes on in A only |
| **A daemon restart** | everything in memory is lost: the paused programs, the waiting jobs, the reports and the buffers `*Backtrace:*`. The workspaces are saved as they are today, so the buffers and the windows of each workspace come back. The window of a frame comes back only if the workspace was saved with it | the client reconnects as it does today (#301) and gets a new frame. `--backtrace` shows nothing of before the restart. A paused program does not come back: its error is in `*Messages*` only if it was written before the restart |
| **An error while a slice publishes its view** | the slice is released in a `finally`. The state that was restored, which is consistent, is published (RFC-043 section 5.6). No job stays with the editor | the error on the status line of that window. The other windows answer |
| **A key queued behind a slice, and its client goes away** | the job is dropped with the owner. Nothing is sent to a connection that is gone | nothing |

---

## 7. The tests

Each test is named with what it proves. The ones that need a real client under a pseudo-terminal say so. The technique is the one of `test/unit/reconnect-tui.test.ts` and `src/core/pty.ts`: the real TUI client, an in-process daemon on a private socket.

| # | The step | The test | What it proves | A real client |
|---|---|---|---|---|
| T1 | 1 | The table of the 25 methods, and of the two entries that are not methods | each method has one owner, one class and one entry identity: `command` for a key press, `eval` for an `eval` request, `rpc` with the name of the method for the others of the first two classes. The handshake and the cleanup have their class and their identity, and are not counted as methods | no |
| T2 | 2 | Two requests that overlap | A's command awaits inside its slice. B's key, which arrives meanwhile, is answered only after A's command ended. When it runs, the editor holds the view of B. No state is mixed: before step 4 a second slice never starts while the first holds the editor. The same with a handshake and with the cleanup of a connection that arrive while a slice runs: each waits for the slice, and the handshake's loading of the workspace changes the editor only in its own slice | no |
| T3 | 4 | Two owners that overlap across a wait (check 51) | A's `eval` waits for something outside: its slice is published and released. B's key is answered meanwhile. When A goes on, it has taken a slice again and the editor holds the view of A. Neither overwrites the state of the other. Neither request names another workspace, so rule 3 of part 3.2 copies into one owner only | no |
| T4 | 4 | A wait and then a new entry (check 52) | after the wait the continuation loads the latest state of its owner: what B published in between, and not a copy from before the wait | no |
| T5 | 2 | An error during the publication (check 53) | the error is reported, the slice is released, and no job stays with the editor | no |
| T6 | 2 | The queue | three keys of two owners that arrive while a slice runs run in their order; a job waits no longer than the slice before it. A key of a human is taken before the work that an agent queued (decision 3) | no |
| T7 | 4 | One answer for each key (check 54) | a key whose command begins to wait is answered once, at the wait; nothing is written to that request later; the state that follows comes by the poll | **yes**: the client shows no error line, and the later state appears |
| T8 | 2, and again at 4 | A key that does not wait | at step 2: it is answered in the same turn of the event loop as before the scheduler, so the scheduler added no promise and no turn on its path. At step 4: the same for a command that reaches the nine places of part 3.6 with a value that is not a promise | no |
| T9 | 3 | The windows of a frame (checks 12 and 38) | two frames of one workspace, each with another split; both reports are open; `q` in A puts back the split of A and leaves B as it was; in the stored state and in the rendered state | **yes**: for the rendered state |
| T10 | 3 | `render-state` needs no slice | it answers while a slice runs, from the published state of its frame, and it shows no buffer and no window of another frame | no |
| T11 | 5, and 9 for each call made suspendable | The table of the async builtins (checks 24 and 42) | for each async builtin, with a fulfillment and with a rejection: another owner's key is answered while it waits; the state changes only after the slice was taken again; it keeps its return, its error and its timeout. A read that fails gives nil and a write that fails is an error, as today. The `open` request of A waits for a large file. B edits and publishes while A waits. The read of A ends, and the mode of the buffer is activated. A publishes to its own frame. The cursor, the mode and the layout of B are as B left them. The continuation of `open` keeps the identity of its request, and the hooks of the mode it activates inherit it. **The same with a read that fails:** the buffer gets empty content, and the mode is activated for it (`editing.ts:95-100`, `:115-127`). **The same with an A that disconnects before the read ends:** B's cursor, mode and layout are as B left them. Each request that is still connected gets exactly one answer. **The workspace override, said exactly.** A's `open` names another workspace than the one of its frame. A loads no view of a frame (part 3.1). Its result goes into every frame of the workspace it names (rule 3, case a). A frame B that is not in that workspace is as B left it. A frame B that is in that workspace takes the cursor and the mode of the editor, unless its minibuffer is open (`server.ts:655-660`, `:685-698`): that is the behavior of today, which this design keeps. **So this test does not prove check 42 whole:** it proves it for a B outside the workspace, and it proves today's behavior for a B inside it. The limit is stated in rule 3 of part 3.2. The choice was Question 11 in part 9; decided on 2026-11-30 (decision 14): the first case stays, so the limit stands | no |
| T12 | 4 for the eight openings; 5 for the call of an async builtin | The nine places where an evaluation can wait (checks 24 and 25) | at each of the eight openings of a promise (step 4), and at the call of an async builtin whose wait was split (step 5), with a fulfillment and with a rejection: the slice is released before the wait, and taken again before anything is read or changed; a rejection keeps the error of the operation. A value that is not a promise releases nothing. Check 25: a delayed file operation; owner B edits and publishes meanwhile; when it ends, the evaluation of A takes its own slice and loads the state of A | no |
| T13 | 6 | The callbacks (checks 27, 28 and 29) | each entry is a new evaluation with its own ID and its own stack. A returned error and a rejected error are each reported once, to the latest diagnostic and to `*Messages*`; no buffer opens and nothing pauses. A filter runs in the view of its process: it does not see the buffer of the debugger, it does not change the current buffer of a window. A callback keeps the session and the workspace of the editor that started it. Two filters in a row run one after the other; the sentinel runs after the last filter. Each of the nine places of part 3.4 is in the table, and the ninth (the disconnect) reports as the others do | no |
| T14 | 7 | The hooks (checks 22 and 40) | a hook that fails makes one report, at the end of the command; the next hook runs; `run-hooks` keeps its result | no |
| T15 | 4 | An owner that goes away during a wait | the continuation of that owner is not run when its wait ends; nothing of it is left; another owner is not touched. The case of a pause belongs to phase 2 | no |
| T16 | 2 | A slice that never ends | with a loop that is bounded (300 ms): the key of another owner waits for it, and is answered after it. The test says that the boundary is real; it does not hide it | no |
| T17 | 4 | A wait that never ends | the other owner keeps working; the waiting job is dropped when its owner goes away, and after one hour it is dropped and `*Messages*` says so (decision 5) | no |
| T18 | 8 | The single-process editor | a key takes a slice for the local owner; a callback takes a slice with its view, keeps the contract of the callbacks (part 3.4) as in the daemon, and the window shows the view of the human afterwards | **yes** |
| T19 | 9 | The boundaries of the audit (check 50) | each call that stays a boundary is still one: the table of part 1.6 is read by the test, and a call that becomes suspendable must leave the table and be in T11 | no |
| T21 | 4 | The whole of check 13, as one sequence | A starts a command that waits. B edits a buffer. A goes on and fails. The report of A is in the buffer of A, and the layout of A is as it was. The buffer, the cursor and the layout of B are as B left them. Neither request overwrites the state of the other later. Neither names another workspace (rule 3 of part 3.2). The same with the other order: B finishes first. The same with a disconnect of A during the wait: nothing of A is left, and B is as it was | no |
| T20 | every step | The cost of that step | part 8: the keys of the five modes (B1) before and after the step, against the limit of part 8.2; at step 4 and later, the programs of B3 that have no promise | no |

The tests that exist and change: `test/unit/server-frame-sync.test.ts` pins which calls copy what. It changes with steps 2 and 3.

---

## 8. The cost

### 8.1 The measurements and the change of the runtime

The user decided on 2026-11-29: "The performance limits must hold before the runtime change lands; if they do not hold, a stack-machine proof is built on the same workloads." **That sentence no longer holds.** On 2026-11-30 the user decided (decision 2, in the section under the title): "Build and land, measure later". The runtime change is built and it lands when its grade is 9 and its checks are clean. The benchmarks come later, and if a later measurement breaks a limit, a fix follows. So the measurements of this part gate a fix after a later measurement, and not a landing.

The measurements are those of RFC-044 (`docs/rfcs/RFC-044-debugger-and-runtime-benchmarks.md`). RFC-044 was on the branch `rfc044-benchmarks` when this design was written; it is on main since 2026-11-30 (`972d04ef`). It says that it was accepted on 2026-11-29 by two decisions of the user: that the limits of its section 7 are approved as proposed, and that the base of the debugger is design A, with the benchmarks of that RFC as its before-numbers. Decided on 2026-11-30 (decision 15): the limits of RFC-044 section 7 are approved. By decision 2 they gate a fix after a later measurement, and not a landing.

**What this design stands on.** The decisions of the user are in the section under the title. Three of them are about this part. Decision 2: the runtime change lands on its grade and its checks, and the measurements gate a fix after a later measurement, not a landing. Decision 15: the limits of RFC-044 section 7 are approved. Decision 18: the runtime change starts in a tab of its own after steps 1 and 2 of the scheduler are on main. Until 2026-11-30 this paragraph said that the approval of the limits was not among the decisions and that the question was open (Question 12 in part 9). The user decided it that day.

The baseline was recorded on 2026-11-29 at commit `3d8e0d72` of that branch, which contains the landing of phase 1. So it is the cost of the key path as it is today, with the frames and the revisions of phase 1 on it. Phase 1 has no switch: "the debugger is off" means here that no report opened. The records were taken with three warm-up runs and five measured runs, under a load of 6 to 7 at the start. In the table every time is a median of the five runs, rounded to one decimal place above 10 ms and to two below. Copies of the three records are under `docs/specs/evidence/dbg-scheduler-design/` on the local branch `dbg-scheduler-design` (`e9fb1af2`), as the bench tab wrote them. They are not on main: this design was brought to main as the one file, and the folder was not brought with it.

| Measurement (RFC-044) | The baseline | What it says |
|---|---|---|
| M1, B3: the same programs on the sync evaluator and on the async one, 10,000 operations | small calls: sync 44.1 ms, async 265.3 ms (6.0 times); a tail loop: 25.9 ms and 240.5 ms (6.8 times); arithmetic: 40.9 ms and 80.5 ms (1.9 times); `mapcar`: 12.7 ms and 14.4 ms (0.9 times); `filter`: 25.1 ms and 14.7 ms (0.5 times). Each time is a median. Each "times" is the median of the ratios of the five paired runs, which the record gives as `async_over_sync`; it is not the quotient of the two medians beside it | a form that returns a promise costs about six times its sync form where there are many calls, and about the same where there are few. `mapcar` and `filter` call their function on the sync evaluator today, which is why they do not move |
| M2, B1: a key in each mode, 1,000 keys | normal 0.59 ms a key, insert 0.14, replace 0.06, visual 0.08, command line 0.03 | the budget of a key in each mode |
| M3, B2: heavy commands | Enter with its hook 0.20 ms, the completion build 15.3 ms, opening a file 1.77 ms. Tab with a snippet did not run on that commit | the commands that run many forms |
| the limits of RFC-044 section 7 | at most 5 percent slower for a key in any mode, for a heavy command and for the startup; the memory of a tail loop does not grow; the full suite at most 10 percent slower | the limits. They are approved (decision 15). By decision 2 they gate a fix after a later measurement, and not a landing |

**What follows from the table.** M1 is a baseline: it says what the async evaluator costs today against the sync one, on these programs, under that load. It does not say whether the performance limits hold: the change of the runtime is not built, so nothing has been measured against them. The rule of RFC-044 §4 is, in other words: if M1 shows a large cost, the proof of C1 is built as a second proof, on the same workloads.

**What gates a landing.** Nothing in this part does. The decision of 2026-11-29 was that the performance limits must hold before the runtime change lands. Decision 2 of 2026-11-30 replaced it: the runtime change is built and it lands when its grade is 9 and its checks are clean, the benchmarks come later, and if a later measurement breaks a limit, a fix follows. The limits are approved (decision 15). Whether they hold is not known today. The runtime change is not part of this design, and it is not built in the order that builds this design (decision 18).

### 8.2 Where this design adds work on the path of a key

The scheduler must not cost what the conversion costs. It adds no promise and no turn of the event loop to a key that does not wait (T8). What it adds is synchronous work, and it must be measured with B1 before and after each step.

| What a key does | Today | With the scheduler | What is added |
|---|---|---|---|
| resolve the owner and the class | the handler finds the frame | the same, in one function before the router | one lookup in a table |
| take a slice | nothing | a check that no other slice runs: when none does, two fields change | a compare and two assignments |
| load the view | `activateFrameWorkspace` and `syncFrameToEditor`, unless the request names another workspace: then no view is copied in (part 2.2) | the same two, in the scheduler, under the same condition (part 3.1) | nothing. With step 3: the copy of the window list and of the split tree: a few small objects |
| run the command | `handleKey` | the same | nothing |
| publish the view | `captureActiveWorkspace`, `syncEditorToFrame`, `frameToEditorState` | the same three | nothing |
| release the slice | nothing | two fields change, and the next job of the queue starts if there is one | a compare |

**The proposed limit of the scheduler itself:** at most 1 percent on the median of a key in each of the five modes (B1), in two paired runs with a quiet machine. A step that costs more is looked at before the next one.

**The two places where the scheduler can cost more than that:**

1. **A callback.** Each callback takes a slice: a load and a publish. A filter runs for each piece of output of its process. The load of today copies the minibuffer with `cloneJsonValue` and `structuredClone` (`server.ts:645-646`, `:672-673`). A callback has no minibuffer to load: its view is its workspace, its current buffer and its cursor. The scheduler must have a lighter load for a callback. **Proposed limit:** at most 50 microseconds a callback, measured with a process that writes a thousand pieces of output.
2. **A wait that is not one.** The cooperative wait looks at the value at each of the nine places of part 3.6. When the value is not a promise, that look must return before anything is allocated: it is a proposed test on the value, and T8 measures that it adds nothing. **Today the path is not free there:** `awaitIfPromise` is an `async` function, so each of the eight openings costs a turn of the microtasks, promise or not (`src/tlisp/async.ts:40-45`). **A proposal on its own:** to give `awaitIfPromise` a synchronous return for a value that is not a promise. It is not part of the scheduler, it changes no rule of the language, and it is measured with B3 on the programs that have no promise, before and after. Whether it is built was a question for the user (Question 10 in part 9). Decided on 2026-11-30 (decision 13): "Decide with the runtime change". The helper stays as it is here.

**What the scheduler changes in the two copies.** `syncEditorToAllFrames` (`server.ts:682-701`) copies the state of the editor into every frame of the workspace. What it keeps and what it overwrites for a frame that has a minibuffer open is in part 2.2. Today seven handlers choose between that copy and the copy into one frame, in eleven places (part 2.2). With the scheduler a handler no longer copies anything itself. The scheduler publishes to the owner of the request. It makes the copy into every frame of the workspace in the three cases of rule 3 (part 3.2): a request that names another workspace; a request without a window; and the paths of a quit, where every window must learn that the editor quits. Decided on 2026-11-30 (decision 14): the case of a request without a window is removed, so the copy is made in two cases. Each of those copies is made inside the slice, before the slice is released. What the scheduler removes is the choice made by each handler: there is one place that copies. What the user sees stays as today, with the limit that rule 3 of part 3.2 states for a request that names another workspace.

---

## 9. Questions for the user

The user decided each of these twelve questions on 2026-11-30, through a question with options. Each decision is stated beside its question, under the word "Decided". The options are kept, so that the decision can be read against them. The list of the decisions is in the section under the title.

**Question 1. The order of the queue.** A key arrives for another window while a slice runs, and other work waits too.
- (a) One queue, in the order of arrival. Simple, and what part 3.5 describes.
- (b) The keys of a human before the work that an agent queued, in the same daemon.
- (c) One queue for each owner, and the scheduler takes one job of each in turn.

**Decided on 2026-11-30 (decision 3): "Human keys first".** That is option (b): the keys of a human are taken before the work an agent queued, in the same daemon; then one queue in the order of arrival. Each job carries who queued it. How the daemon tells a human from an agent is decided too (decision 17): every connection declares what it is when it connects. The TUI client says human; a one-shot command says agent; a flag can override it. The daemon keeps the mark on the frame. Step 1 of part 4.2 adds the mark.

**Question 2. The answer to a key whose command begins to wait.** RFC-043 section 5.6 says: the request answers once at the first wait. Today the request stays pending until the command ends, and the client drops it after 30 seconds.
- (a) As the RFC says: the key is answered when its command begins to wait. The command goes on under the daemon, and the window shows what follows by its poll.
- (b) As today: the request waits for the command. Then a command that waits longer than 30 seconds is dropped by the client, and the scheduler releases the editor but cannot answer the key.

**Decided on 2026-11-30 (decision 4): "Answer at the first wait".** That is option (a). It is built with step 4 of part 4.2, and T7 of part 7 proves it with a real client.

**Question 3. A wait that never ends.** A command waits for a promise that nobody resolves. Its slice was released, so the other windows work.
- (a) The waiting job stays until its owner goes away.
- (b) A limit of time, after which the job is dropped and `*Messages*` says so. Which time is a second question.
- (c) A limit on how many jobs one owner may have waiting.

**Decided on 2026-11-30 (decision 5): "A time limit".** That is option (b), and its second question is answered: after ONE HOUR the waiting job is dropped, and `*Messages*` says so. It is built with step 4 of part 4.2 (T17 of part 7).

**Question 4. A slice that never ends.** A loop with no wait blocks every window, today and with the scheduler. Phase 2's yield point is what makes it interruptible.
- (a) Accept it for this phase, and write it in the manual.
- (b) Accept it, and add a watchdog outside the daemon: the launcher warns when the daemon does not answer `ping` for a number of seconds.
- (c) Build the yield point of phase 2 before the scheduler.

**Decided on 2026-11-30 (decisions 6 and 16): "Accept it, plus a watchdog", and the watchdog warns after 10 seconds.** That is option (b). A loop with no wait blocks every window in this phase, and the manual says so. The launcher warns when the daemon has not answered a `ping` for 10 seconds. It is step 2b of part 4.2.

**Question 5. How far the audit goes in this phase.** Part 1.6 proposes three classes made suspendable.
- (a) The three subprocess builtins only (`shell-command`, `shell-exec`, `shell-exec-argv`): up to 30 seconds each.
- (b) (a), and the walks and the project search.
- (c) (b), and the clipboard and the manual.
- (d) None in this phase: every call is listed as a boundary with its limit, and the user reads the list.

**Decided on 2026-11-30 (decision 7): "The three subprocess calls".** That is option (a): only `shell-command`, `shell-exec` and `shell-exec-argv` are made to release the editor while they wait, in this phase. Part 1.6 says what that leaves as a boundary.

**Question 6. The windows of a frame before the tabs of RFC-042.** RFC-043 section 5.12 wants each frame to own its windows. RFC-042 wants each tab to own a window tree. No tab is built.
- (a) The windows move to the frame now, as the one layout of its one tab. When RFC-042 lands, the layout goes under the tab.
- (b) The scheduler waits for the tabs of RFC-042.
- (c) RFC-042 lands first, and the scheduler uses its tabs from the start.

**Decided on 2026-11-30 (decision 8): "Windows to the frame now".** That is option (a): the windows of a layout move to the frame, as the one layout of its one tab. When RFC-042 lands its tabs, the layout goes under the tab.

**Question 7. The view of a callback.** RFC-043 section 5.14 says that a callback runs in a view of its own. Today it runs in whatever window was loaded last.
- (a) As the RFC says: the workspace, the current buffer and the cursor at the moment the process, the request or the timer started.
- (b) The workspace and the current buffer, without the cursor.
- (c) As today.

**Decided on 2026-11-30 (decision 9): "Workspace, buffer, cursor".** That is option (a): a callback runs with the workspace, the current buffer and the cursor as they were when the process, the request or the timer started.

**Question 8. The two rules that the review of the code of phase 1 added.** They are the limits (e) and (f) of RFC-043 section 6.4. Each decides what the user sees. The question has two parts.

**8a. A message of a callback.** Today the same message of a callback is written to `*Messages*` once in a row.
- (a) Keep the rule.
- (b) Write each message.
- (c) Write each message, and keep a count.

**Decided on 2026-11-30 (decision 10): "Write each, with a count".** That is option (c): every message is written, and a count says how many times it came in a row. It replaces the rule of today, the limit (e) of RFC-043 section 6.4.

**8b. When the report buffer opens by itself.** Today it opens by itself only for an error in code that is not the editor's own.
- (a) Keep the rule.
- (b) Open it for every error, as the RFC said first.
- (c) Open nothing by itself: the status line says that there is a report, and `M-x debugger-last-error` opens it.

**Decided on 2026-11-30 (decision 11): "Keep the rule".** That is option (a): the report buffer opens by itself only for an error in code that is not the editor's own. That is the limit (f) of RFC-043 section 6.4, and it stays.

**Question 9. The single-process editor.** `tmax` without a daemon.
- (a) It gets the scheduler in this phase, with its local owner (step 8).
- (b) Only the local owner in this phase: the scheduler itself waits until a callback or a pause needs it there.

**Decided on 2026-11-30 (decision 12): "The scheduler there too".** That is option (a): the editor without a daemon gets the scheduler in this phase, with its local owner (step 8 of part 4.2).

**Question 10. The helper `awaitIfPromise`.** Today it is an `async` function, so each of the eight openings of a promise costs a turn of the microtasks even when the value is not a promise (part 3.6, part 8.2).
- (a) Leave it as it is: the scheduler adds nothing to that path and does not remove what is there.
- (b) Give it a synchronous return for a value that is not a promise, measured with B3 before and after. It changes no rule of the language.
- (c) Decide it with the change of the runtime, since that change makes every form return a promise.

**Decided on 2026-11-30 (decision 13): "Decide with the runtime change".** That is option (c). The helper stays as it is here.

**Question 11. The copy into every frame of a workspace.** Today, in three cases, the state of the editor is copied into every frame of the active workspace (`server.ts:682-701`; the callers are listed in part 2.2; the rule is in part 3.2): a request that names another workspace than the one of its frame; a request that names no frame while no window is attached; and a request that ends in a quit, where every window has to learn that the editor quits. The third case is not in question here. The first two are. In the second there is no frame to reach, as a rule. RFC-047 proposes to end the second case for a headless call (its step 12); that is a proposal.
- (a) The first two cases stay as they are today; the scheduler makes that copy inside the slice.
- (b) Only the first case stays: a request that names another workspace on purpose. The second, which is empty in practice, is removed.
- (c) Neither of the two: every publication other than a quit goes to one owner. Then check 42 of RFC-043 holds for every B (the limit in rule 3 of part 3.2).

**Decided on 2026-11-30 (decision 14): "Only the purposeful case".** That is option (b): only the first case stays, a request that names another workspace on purpose. The second case, which is empty in practice, is removed. The third case, a quit, was not in the question, and it stays. So the limit of rule 3 of part 3.2 stands for a frame B that is in the workspace the request names.

**Question 12. The limits of the measurements.** RFC-044, on the branch `rfc044-benchmarks`, says that you approved the limits of its section 7 on 2026-11-29. This design did not see that decision, and does not stand on it.
- (a) Yes, the limits of section 7 of RFC-044 are approved, and they are the gate of the change of the runtime.
- (b) They are approved, with a change: say which.
- (c) They are not approved yet.

**Decided on 2026-11-30 (decision 15): "Approved, they gate a fix".** That is option (a): the limits of section 7 of RFC-044 are approved. By decision 2 they gate a fix after a later measurement, and not a landing (part 8.1).

---

## 10. What was not checked

- **No window was opened.** The mixing of the state at a wait (part 2.2) was read in the code, in the order of the steps of the key press and of the `eval` request. A test with two clients reproduces it before step 4 is built (T3, seen to fail first).
- **No duration was measured for the audit.** The limits of part 1.6 are what the code allows. A measurement of each class on this machine comes with step 9.
- **The load of a view was not measured.** Part 8.2 proposes limits; the numbers come with step 2.
- **RFC-047 steps 12 to 15 are proposals.** The scheduler meets them as they are written today (part 5.2). If one changes, the row that names it changes.
- **The client was read in two places only**: its timeout and its poll. Whether the terminal client draws a state that arrives after its key was answered (Question 2) is to be seen with a real client (T7). Question 2 is decided (decision 4): the key is answered at the first wait.
- **The one-process mode with a socket.** `src/main.ts:235-239` says that a `tmaxclient --keys` can reach an editor that has no daemon. I did not trace what that does to the window of the human. That is RFC-047 §4.9 (the one-process mode) and its step 8.

---

## 11. Review record

**How the review ran.** Codex reviewed this document read-only, against a plan of 40 items: 21 facts about the code of today (part F of the plan), 14 on the design's own structure, and 5 searches. Between the reviewer and the fix of every round below the grade 9, codex ran a second time, as the coach: it put the findings into classes, named the one door of each class, and named the members of the class that the reviewer had not reported. The fix closed each class at its door, in one commit. The records of the reviewer and the nine coach documents are in the worktree `tmax.wt-p1`, under `DESIGN-REVIEW/`. They are not in this branch.

| Round | The grade | Defects | What they were | The commit |
|---|---|---|---|---|
| 1 | 4/10, provisional: 30 items were not checked | 7 | the inventory of the waits (seven for nine, in five parts); a helper of today described as it was meant to be; the summary against the table of the requests; a test assigned to a step before the step that builds it; a call that RFC-047 proposes shown as one of today; the proof of a wait without its rejection; tests without a step | "review round 1: seven classes closed" |
| 2 | 0/10, provisional | 9 | a frame said to be single for a connection; the workspace builtins described all alike; the handshake outside the door; an owner without a frame, undefined; a builtin's wait released before the step that splits it; a decision quoted without its condition; a promise said to be added nowhere; one RFC-043 check (13) not covered whole; a publication rule against its own exception | "review round 2: nine classes closed" |
| 3 | 6/10, provisional | 3 | the handshake changes the editor outside the scheduler; the layout of an owner without a frame; the contract of the callbacks, half covered | "review round 3: three classes closed" |
| 4 | 5/10, provisional | 3 | a copy that is conditional; "four handlers" for seven and eleven places; the identity of each entry | "review round 4: three classes closed; the baseline is the one that exists" |
| 5 | 7/10, provisional | 3 | what the copy into every frame keeps; two call sites swapped; a rounding and a statistic without a name | "review round 5: three classes closed" |
| 6 | 7/10 | 2 | a row of the table of the search named "a hook" | "review round 6: two classes closed" |
| 7 | 5/10 | 5 | a decision RFC-044 records, written as the user's; the quit paths outside rule 3; the cases of check 42; lines of the search in a row that "evaluates nothing" | "review round 7: four classes closed" |
| 8 | 5/10 | 4 | the owner and the load of a request that names another workspace; the limit against check 42, not stated; a row named by a result two lines drop; a question with two lists | "review round 8: four classes closed" |
| 9 | 9/10 | 1 | two conditions for an owner without a frame, in conflict | "review round 9: one class closed" |
| 10 | **10/10** | none | every item verified on the text as it stands | none |

**What the thirty-seven defects were, in kind.** Most were in what the document said about the code of today: counts taken from a search that was cut short; a helper described as it was meant to be; fields a copy was said to keep. The rest were in the design's own structure: a test assigned to the step before the one that builds it; a rule with an exception that other parts did not repeat; a decision attributed to the user that the user had not made where the design could see it, or quoted without its condition.

**What the last grade rests on.** Round 9 verified every item of the plan and found one defect. Round 10 verified the places that changed after round 9 and carried the rest forward. Every item is verified on the text as it stands, with one exception: this record and the sentence on the grade in the status, which were written after round 10 and were not reviewed.

**What the review does not settle.** The twelve questions of part 9: they are the user's. And one limit of the design, which the review found and rule 3 of part 3.2 now states: with rule 3 as it stands, check 42 of RFC-043 holds only for a frame that is not in the workspace that a request names. Option (c) of Question 11 would make it hold for every frame. The user decided the twelve questions on 2026-11-30, after the grade (the section under the title). For Question 11 the choice was option (b), so the limit stands.

**The changes made after the grade (2026-11-30).** These were not graded by the review of the design. Each is a decision of the user or a correction of a reference, and each is marked in the text with the day:

- The section "Decisions of the user" under the title, with the eighteen decisions.
- The decision stated beside each question of part 9, and beside each place that cited a question.
- Part 1.6: only the three subprocess builtins are made to release the editor in this phase (decision 7).
- Part 3.2, rule 3: the copy into every frame is made in two cases; the case of a request without a window is removed (decision 14).
- Part 4.1 and part 4.2: step 2b, the watchdog (decisions 6 and 16); the mark of a human or an agent on the frame, in step 1 (decision 17), and the row of the client in part 4.1, which said that the client does not change; the limit of one hour on a wait (decision 5); the message of a callback written each time (decision 10).
- Part 8.1: the measurements gate a fix after a later measurement, and not a landing (decisions 2, 15 and 18). The copies of the three records are said to be on the local branch, because they are not on main.
- The status: the references were checked again against main at `9acb53ec` and, after RFC-044 landed, against `972d04ef`; no line moved.
- Part 8.1: RFC-044 is on main.
- Part 10: the test of the real client is T7, not T6.
- The decision 17: the flag is `--as human` or `--as agent`, and a connection that declares nothing counts as an agent. The order of the lead records both as decisions of the user. Only the name of the field is a proposal now.
- Under decision 2: how the order of the lead reads it for the steps of this design. A step lands without the number of its cost.
- Step 1 lands in two pieces, each graded on its own and landed on its own (the order of the lead of 2026-11-30: a part too large for one reading is landed in pieces that each mean something on their own). Piece A is the owner of each request (`SPEC-DBG-SCHEDULER-S1-OWNER.md`). Piece B is the mark of a human or an agent on the frame, with the clients and the flag that declare it (`SPEC-DBG-SCHEDULER-S1-MARK.md`, which lands with piece B).
