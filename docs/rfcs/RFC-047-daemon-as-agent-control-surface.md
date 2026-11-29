# RFC-047: The daemon as a surface for an agent to control tmax

**Status:** Proposed 2026-11-29. Decided by the user on 2026-11-29: the window policy and its goal (§4.9), and its eight rules (Question 14 to Question 21). Not approved: §4.1 to §4.8 and Question 1 to Question 13, except Question 5, which the decision on Question 21 covers. No implementation before the user decides the rest. The user asked for an RFC and for a review by codex, and later for three gaps to be added to it.

**Related:** `src/cli/launcher.ts`, `src/cli/stop-sequence.ts`, `src/server/server.ts`, `src/server/rpc/router.ts`, `src/server/sweep.ts`, `src/server/lock-file.ts`, `src/core/socket-path.ts`, `src/client/cli.ts`, `src/client/rpc-client.ts`, `src/main.ts`, `tmax-use/`, #380 (the socket file of the running editor; branch `issue-380`, not landed), #365 (control verbs), #351 (exit status of a terminal), #389 (the `*daemon*` buffer), SPEC-001, ADR-0067, SPEC-043, SPEC-047, RFC-042

Every line number is from this worktree, at `1c15f4d5`. The lines of the branch `issue-380` are given with the name of the branch. Paths without a directory are under `src/`.

## Decisions of the user

First, the user decided one thing: to ask for this RFC and for its review by codex. The lead's words: "create an rfc for these daemon update and run it by codex". The design in §4 is a proposal. §6.4 lists the questions that are open; §6.4b holds the questions that are decided.

On 2026-11-29 the user asked for three gaps to be added to the RFC: cancel and a time budget (§4.6), a read-only connection (§4.7), and a defined context for every call (§4.8). These are requests for the RFC. They are not decisions about the design: the questions under each stay questions. A fourth gap, an agent getting a frame of its own by default, is not in this RFC: the user has not decided it.

Later on 2026-11-29 the user decided the window policy: yes. And the user gave the goal it must serve, in these words: "the goal is that agent(s) and human(s) can work simultaneously in the same buffer together". The design of the window policy is §4.9.

Also on 2026-11-29 the user answered its eight rules, Question 14 to Question 21, each through a question with options. The letter is the option the user chose:

| Question | Subject | Decided | The rule |
|---|---|---|---|
| 14 | Undo | (a) | One history for the buffer, as today: an undo by one side undoes the last edit, whoever made it. |
| 15 | A region being edited | (a) | One visual selection for each frame: the selection of an agent is not the selection of the human. |
| 16 | Taking the window back | (c) | Both: a command in the window, `agent-revoke`, and any key the human presses in that window takes the permission back at once. |
| 17 | What the human sees | (b) | The status line says that an agent is active in the buffer, and the lines of the last edit of the agent are marked for a moment. A second cursor is not decided: it stays out. `AGENT` in a window an agent types in is not in the decision: it is part (3) of the design |
| 18 | How many agents in one buffer | (a) | No limit. |
| 19 | Stopping an agent | (b) | The human takes the permission back, and can also close the connection of the agent, with a call from a window the human owns. |
| 20 | A save by one side | (b) | The save writes the text of both sides at that moment, and every other window on the buffer is told that it was saved. |
| 21 | The one-process mode | (a) | The window of the human becomes the local frame of step 8, so that agents can work with the human on the same buffer in that mode too. |

Two words of the table need the code beside them. Question 14 says "for the buffer, as today": the code keeps one history for the whole editor, not one for each buffer (`src/editor/api/undo-redo-ops.ts:48-56`). For two sides in one buffer that is the rule the user chose. Question 17: `AGENT` in a window that an agent types in is part (3) of the design, not part of the decision.

Question 5 of §6.4 asks whether the first window of the one-process editor gets a frame marked `local`. That is the frame of Question 21. The decision on Question 21 covers Question 5. The user did not answer Question 5 on its own.

What is not decided: §4.1 to §4.8, and Question 1 to Question 13 other than Question 5.

## 0. Summary

An agent controls tmax through a Unix socket: it starts or finds an editor, sends calls, reads the answers. Eight things make that unreliable today. The first four are the lead's; the next three are the gaps the user asked to add; the last one follows from the goal the user set: agents and humans working in one buffer at the same time.

| # | The problem | The mechanism, in one line | The design, in one line |
|---|---|---|---|
| 1 | A command reaches the wrong editor without saying so | A one-shot command that nobody answers starts an editor; a start takes a socket file from an editor that answers too slowly (§3.1) | No one-shot command starts an editor. `--stop` names what it stopped (§4.1) |
| 2 | No identity | The lock file has four fields; no answer, no list and no window shows which editor answers (§3.2) | One identity record per editor, in every answer and in one list command (§4.2) |
| 3 | The socket is fragile | Five places in the daemon's own lifecycle remove a socket file; #380 closes three of them and has its own review to finish (§3.3) | Land #380; build on it; three decisions stay open (§4.3) |
| 4 | Too few control calls, one exit code | No call waits; `--capture` ignores `--frame`; the client flattens every error to one string and exit code 1 (§3.4) | A `wait` call, a receipt, a code per kind of failure (§4.4) |
| 5 | No cancel and no time budget | A long evaluation holds the only thread of the process; nothing stops a call (§4.6) | A budget a client can count on, then a budget in the evaluator and `cancel` (§4.6) |
| 6 | No way to watch without being able to change | No call checks a right; every connection can do everything (§4.7) | A read-only connection (§4.7) |
| 7 | No defined context for a call | A call that names no frame acts on the window that was active (§4.8) | A context for every call; a scratch context for a headless call (§4.8) |
| 8 | No window policy | Any client can type into any frame; a window shows an edit made elsewhere only after it types (§4.9) | A frame belongs to its client; typing into the window of a human needs the permission of that human; two frames in one buffer see each other's edits at once (§4.9) |

The lead's assessment is right on the whole. It is wrong on one point: frames can be listed today, and keys can be sent to a chosen frame (§3.5). Rows 5 to 7 of the table are the three gaps the user asked to add on 2026-11-29 (§4.6 to §4.8). Row 8 is the window policy the user decided the same day, with its eight rules (§4.9). The other seven rows are proposals.

## 1. Who uses it, and for what

Four kinds of user reach the daemon through the same socket.

| User | What it does | Works today? | How |
|---|---|---|---|
| A human in a terminal | `tmax file` opens the file in an editor and a window | yes | The launcher attaches the window to the editor that answers, or runs the editor and the window in one process (`launcher.ts:386-403`) |
| An agent in another tab | evaluates, types, reads the screen, stops an editor | partly | `tmax -e`, `tmaxclient --key`, `--capture`, `tmax --stop` (`cli.ts:26-83`). It can reach the wrong editor (§3.1) and it has no identity to check against (§3.2) |
| A script | the same calls from a shell | partly | the same commands. On a failure every one of them exits with 1 and one line of text (`rpc-client.ts:228-235`, `cli.ts:497-505`) |
| A test harness: tmax-use | starts its own editor on its own socket, plays a script of keys and evaluations, compares the screen | yes, on a private socket | `TmaxInstance.launch` starts a server with `TMAX_SOCKET` set (`tmax-use/src/instance.ts:60-77`); the runner makes a private socket when the caller gives none (`tmax-use/test/runner.ts:134-138`) |

The evidence for the last row is the set of playbooks: 57 files under `tmax-use/playbooks/`. Their steps use four verbs.

| Verb in a playbook step | Steps | What the runner does |
|---|---|---|
| `eval` | 833 | `tmaxclient --eval` (`tmax-use/src/frame.ts:7-8`, `:110-115`) |
| `key` | 184 | one JSON-RPC `keypress` call per key, with no frame (`tmax-use/src/frame.ts:101-106`; `tmax-use/src/client.ts:243-253`) |
| `wait` | 48 | sleeps a number of milliseconds. It is not a wait for a condition (`tmax-use/test/playbook.ts:23`, `:59`) |
| `expect` | 936 | compares the answer or the captured screen with the expectation |

Two steps opt into a real terminal (`headed`), the rest run without one. The control library has polling waits of its own, in the client: `waitForMode`, `waitForTextContains` and `waitForRender` ask the daemon every 100 ms (`frame.ts:184-205`). The daemon has no call that waits.

What works today, then: evaluate, type keys, read the screen of the editor's own state, on a private socket, from a harness that starts its own editor. What does not: the same from a tab that shares the machine with the user's editor, with a way to know which editor answers; a wait that the daemon performs; an error an agent can act on.

## 2. What exists today

### 2.1 The socket and the lock

- The socket path is `TMAX_SOCKET` when it is set, else `/tmp/tmax-<uid>/server`. `<uid>` is `SUDO_UID` when it is set (`core/socket-path.ts:16-18`, `:24-26`).
- The launcher builds the default path by itself, with `userInfo().uid` and without `SUDO_UID` (`cli/launcher.ts:29`). Under `sudo` the launcher and the client can compute two different paths.
- The lock file is the socket path with `.lock` (`server/lock-file.ts:15-17`). It is a JSON record with four fields: `pid`, `socketPath`, `startedAt`, `cwd` (`server/server.ts:82-88`). The server writes it when it takes the socket (`:875-885`), with an exclusive create (`:110-119`). It removes it at shutdown when it still names this process (`:1759-1767`).

### 2.2 The launcher

`runLauncher` decides what a command does (`cli/launcher.ts:295-404`).

| Command | An editor answers on the socket | No editor answers |
|---|---|---|
| `tmax file` | the file goes through the editor and a window attaches (`:397-399`) | the editor and the window run in one process (`:401-403`; `main.ts:208-228`). That process tries to bind the socket. If that fails, the editor goes on without one and says nothing (`main.ts:221-228`) |
| `tmax` with no file | a window attaches to the last workspace, when the file of the last workspace holds a name (`:386-393`). Without such a name a second one-process editor starts, although an editor answers (`:401-403`). Its start probes the socket: when the first editor answers, the second goes on without a socket and says nothing (`server.ts:867-869`; `main.ts:221-228`); when it does not answer in 500 ms, the second takes the socket file (`server.ts:870-873`) | the editor and the window run in one process, as above |
| `tmax -e EXPR` | the expression is evaluated there | a daemon is started, and the answer comes from it: a new editor with an empty buffer (`:327-335`, `:108-131`; `server.ts:211-216`) |
| `tmax --capture`, `--capture-html` | the frame is captured | an error that does not name the socket (`client/cli.ts:373-379`). Nothing is started: the two flags are diagnostic flags (`:239-242`, `:296-302`) |
| `tmax --test` | the suite runs there | a daemon is started (`:247-249`) |
| `tmax --workspaces`, `--workspace-kill` | the list, the removal | a daemon is started (`:338-347`) |
| `tmax -w NAME` | a window attaches to the workspace | a daemon is started (`:367-384`) |
| `tmax --daemon` | "Daemon already running", exit 1 (`:358-362`) | the daemon runs in this process (`main.ts:262-270`) |
| `tmax --ping`, `--status`, `--frames`, `--clients`, `--messages`, `--diagnostics`, `--server-info` | the answer | an error. Nothing is started (`:236-242`, `:296-302`) |
| `tmax --stop` | the stop sequence (below) | "Daemon not running", exit 0 (`stop-sequence.ts:78-79`) |
| `tmax --sweep` | the list | the list |

- "Answers" means: a connection opens and a `ping` is answered. Any other outcome counts as "no editor": a refused connection, a timeout of three seconds on the connect or on the ping (`launcher.ts:70-80`; `client/rpc-client.ts:67-70`, `:264-273`).
- `ensureDaemon` spawns a daemon detached, with `TMAX_SOCKET` in its environment, and waits up to five seconds (`launcher.ts:108-136`). While it waits it removes a lock file whose pid is dead (`:97-100`).
- `tmax -e` is the one verb that does not pass the socket to the client: it calls `runTmaxClient(['--eval', …])` (`:330`, `:332`), where the others pass `-s SOCKET` (`:340`, `:345`, `:352`). The client then computes the path by the rule of §2.1.

**`--stop`** (`cli/stop-sequence.ts:72-163`, with the effects of `stop-sequence-deps.ts`):

| Step | Looks at | Result |
|---|---|---|
| 0 | the socket file | absent: "Daemon not running" (`:78-79`) |
| 1 | a connection and `server-identity` | two refusals in a row: the socket file is removed, "Stale socket removed". When the removal fails: "socket owner changed or pid reused — not signaling" (`:86-108`) |
| 3 | the mode in the identity | `embedded`: "embedded tmax session running (not stopped)", exit 1 (`:121-124`) |
| 4 | the `shutdown` call, then one second | the socket file is gone: "Daemon stopped" (`:127-132`) |
| 5 | identity again, `lsof`, the command line of the pid | all agree: `SIGTERM`, then "Daemon stopped (SIGTERM)" (`:137-162`) |

The sequence does not read the result of the `shutdown` call (`stop-sequence-deps.ts:56-60`). "Daemon stopped" means: the socket file disappeared within one second.

### 2.3 The server

**What it accepts.** 25 calls go through the router (`server/rpc/router.ts:335-341`). One more is handled before the router: `connect-frame` (`server.ts:1187-1239`). §2.8 has the table.

**In which order.** The request lines of one chunk of data are handled one after the other. A line that arrives in a later chunk is handled while an earlier line still waits: each chunk starts the handler of the connection again (`server.ts:1157`, `:1252`).

**How a client becomes a frame.** Every connection is a client, of type `cli` until it says otherwise (`server.ts:1141-1149`). A client that sends `connect-frame` gets a frame: the server records its type and name, its working folder, and its workspace, makes a frame, and answers `{clientId, frameId, protocolVersion}` (`:1187-1235`). The terminal client does this when it starts (`editor/remote-editor.ts:53-59`). From then on the server adds the frame's id to the `keypress`, `render-state` and `client-event` calls of that connection (`server.ts:1245-1250`). The first window of the one-process mode never connects, so it has no frame.

**When a client goes away.** The connection closes: its frame is deleted, the next most recent frame becomes the active one, and the client is forgotten (`server.ts:1284-1292`, `:817-833`). An error on the connection does the same (`:1294-1301`). The buffers stay in the editor.

**When it removes a socket file.** In two places, and a lock file in one more.

| Where | When |
|---|---|
| `acquireSocket`, at every start (`server.ts:861-873`) | the socket file exists and a `ping` on it gets no byte back in 500 ms, or the connection fails (`:845-856`) |
| `acquireSocket`, the lock (`:899-909`) | a lock file is there and its holder does not answer: the lock is removed and the start goes on |
| `shutdown` (`:1754-1758`) | this process owns the socket |

The first row is the one that takes a socket from an editor that is alive. The same code runs for the one-process editor (`main.ts:221`), and a failure there is written to the start log only: nothing on the screen says that this editor has no socket (`main.ts:221-228`).

**What it prints.** The server prints to its own standard output and error: a line when it listens (`server.ts:1109`), errors (`:1258`, `:1296`), "Shutting down tmax server..." (`:1705`). In the one-process mode that output is the terminal of the window.

### 2.4 The router

- Each call has a guard on its parameters (`router.ts:120-255`, the table at `:256-282`). The guards check types: that `code` is a string, that `frameId` is a string, and so on.
- No call checks who calls. The server adds the `clientId` of the connection to every request after `connect-frame` (`server.ts:1235-1243`) and records it with errors (`router.ts:519-527`). One call needs a secret in its parameters: `confirmation/mediate` takes a `source` and a `token` (`router.ts:247-254`).
- A protocol version is declared by the client and checked by the server: 2 today, and a missing version is tolerated (`rpc/types.ts:49`, `:57`; `router.ts:400-413`).

The codes on the wire:

| Code | When | Where |
|---|---|---|
| `-32700` | a line that is not JSON | `server.ts:1172-1179` |
| `-32600` | not JSON-RPC 2.0; a protocol version that differs | `router.ts:460-462`, `:373-392` |
| `-32601` | a call the server does not know | `router.ts:472-474` |
| `-32602` | a parameter of the wrong type | `router.ts:95-99`, `:479-488` |
| `-32010` | anything a handler throws: a T-Lisp error, an unknown command, a missing file name. An error of the router's own type keeps its code | `router.ts:499-530`, the own code at `:503-506` |
| `-32603` | an error outside the router | `server.ts:1256-1281` |

### 2.5 The sweep

`tmax --sweep` looks at the process table and at the lock files (`server/sweep.ts:195-263`). It puts every editor and every lock file in one of five classes (`:34-39`).

| Class | Rule | With `--apply` |
|---|---|---|
| `canonical-live` | the process holds the default socket, by `lsof` (`:375-390`) | kept, unless `--force` |
| `owned` | its command line says tmax, and its parent is alive (`:100`, `:178-181`) | kept |
| `orphan` | its command line says tmax, and its parent is gone | stopped, then its socket and lock files are removed (`:269-309`, `:323-333`) |
| `stale-dead` | a lock file whose pid is not alive (`:185-189`) | its socket and lock files are removed |
| `stale-recycled` | a lock file whose pid is alive, but is not one of the processes above | its socket and lock files are removed; the process is not signalled (`:323-333`) |

Four things decide whether a live editor is recognised:

- its command line must match one regular expression (`sweep.ts:100`): a `bun` command with `src/server/server.ts`, `src/main.ts` or `bin/tmax` in it, or a path that ends in `dist/tmax`;
- or `lsof` must name it as the holder of `/tmp/tmax-<uid>/server` (`:375-390`). Without `lsof`, the set is empty (`:383`);
- `<uid>` is `userInfo().uid`, without `SUDO_UID` (`:452`, `:106-108`);
- the default socket only, for the class `canonical-live` (`:106-108`, `:375-390`).

The lock files of private sockets are found only when they lie in the scanned tree: under a name of `/tmp` that begins with `tmax`, three folders deep (`:114-162`). An editor on a private socket is a live candidate when its command line matches the expression (`:228-235`). Only when its command line does not match does its lock file make it a candidate in a stale class (`:247-260`).

The lock files are found under `/tmp`: in every name that begins with `tmax`, three folders deep, every file that ends in `.lock` (`:114-162`).

### 2.6 The clients

- `tmaxclient` (`client/cli.ts`): evaluates, sends keys and text, saves, lists, captures. `--frame ID` targets a frame for `--key`, `--keys`, `--command`, `--insert`, `--save` and `--eval` (`:225-233`, `:448-449`, `:468`, `:488`, `:512`, `:534`, `:616`). `--capture` does not use it (`:604-613`).
- The client library (`client/rpc-client.ts`): one request at a time on a connection, with the time as the request id (`:96`), 30 seconds per request (`:87-112`). An error answer becomes one string: `"<code>: <message>"` (`:123-124`). The `data` of the error, with the T-Lisp diagnostic, is dropped there.
- The terminal client (`client/tui-client.ts`): attaches as a frame through `RemoteEditor` (`editor/remote-editor.ts:53-65`, `:96`). It exits with the status of its own code paths (`tui-client.ts:212-215`, `:296-332`).
- `tmax file` with an editor answering runs the terminal client as a child process and exits with the status of that child (`client/cli.ts:327-336`).

### 2.7 The related specs and decisions

| Document | What it says | State today |
|---|---|---|
| SPEC-001, ADR-0067 (accepted 2026-06-02) | A harness must be able to ask the daemon whether a client connected and a frame rendered, through `status`, `clients`, `frames` | built (`server.ts:742-766`, `:768-810`) |
| SPEC-043 | Named daemons: a socket per name, `tmax ls`, a `*daemons*` buffer | not built. #389 records that it was replaced by one buffer |
| SPEC-047 | The `*daemon*` buffer: connections and disconnections | built (`editor/runtime/logging-runtime.ts:54-60`) |
| RFC-042 §6 | The control verbs of #365: tab, workspace and pane calls; wait for output; wait for agent status. §8 names #351 as a dependency | open |

### 2.8 The calls

"Any" means: any process that can open the socket. "Error" means the code `-32010`, with the diagnostic in `data` when one exists (`router.ts:515-517`, `:529`). Before any handler runs, a parameter of the wrong type gets `-32602` for every call (§2.4).

| Call | What it does | Who may call it | What it returns on failure |
|---|---|---|---|
| `open` | makes a buffer for a file path; an unreadable file gives an empty buffer | any | error |
| `eval` | runs T-Lisp | any | error, with the diagnostic |
| `command` | `list-buffers`, `kill-buffer`, `save-buffer`, `server-info`, `describe-function`, `describe-variable`, `apropos-command`, `find-usages` (`handlers/editing.ts:288-356`) | any | an unknown command: error. A buffer not found: a normal answer `{success: false, error}` (`:308`) |
| `query` | `buffers`, `variables`, `keybindings`, `full-state`, `functions`, `messages`, `log`, `function-documentation` (`:374-439`) | any | error |
| `insert` | inserts text at the cursor | any | error |
| `keypress` | handles one key, in the frame named or the active frame; in the editor directly when there is none (`:221-276`) | any | error. The quit signal is a normal answer with `quitSignal` (`:268-273`) |
| `render-state` | the state of a frame, for rendering (`handlers/frames.ts:73-93`) | any | error |
| `client-event` | what a client reports about itself: size, readiness, a render (`frames.ts:144-176`) | any | `-32602` without `event`; error |
| `save-file` | saves the buffer to a file | any | error |
| `capture` | the screen as lines or as HTML; takes a `frameId` (`frames.ts:95-140`) | any | `-32602` for a width or a height that is not a number (`router.ts:193-194`); error for one that is not a positive whole number |
| `ping` | `{status, server, frames}` (`handlers/lifecycle.ts:20-24`) | any | none |
| `server-identity` | `{mode, pid}` (`lifecycle.ts:28-31`) | any | none |
| `status` | counts, socket path, start time, uptime, the editor's mode and buffer, every client, every frame, the recent errors (`server.ts:783-810`) | any | none |
| `clients` | the connections (`frames.ts:179-180`) | any | none |
| `frames` | the frames (`frames.ts:181-182`) | any | none |
| `shutdown` | a daemon: `{ok: true}`, then it stops after 50 ms. The one-process editor: `{ok: false, reason: "embedded"}` (`lifecycle.ts:32-46`) | any | none. The refusal is a normal answer |
| `workspace-list`, `-new`, `-switch`, `-save`, `-kill`, `-rename`, `-load`, `-move-window` | the workspaces (`handlers/workspaces.ts:45-53`) | any | error |
| `confirmation/mediate` | a permission request; it waits for the answer | a caller with the token of a live turn | `-32602` without its four fields; a dead scope is answered `reject` (`fikra/approvals.tlisp:474-480`) |
| `connect-frame` | makes the connection a frame (`server.ts:1187-1239`) | any | `-32600` on a protocol version that differs (`:1188-1196`) |

A call that stops an editor from outside has one guard: `shutdown` refuses the one-process editor. An evaluation of `(editor-quit)` has no such guard: it stops any editor (`handlers/editing.ts:160-164`; `server.ts:1436-1438`). Nor has a key that quits, sent by `keypress` (`handlers/editing.ts:267-273`).

## 3. The incidents

### 3.5 First: where the lead's assessment is wrong or incomplete

| The lead wrote | The code |
|---|---|
| There is no way to list frames | Wrong. `frames` lists them (`frames.ts:181-182`) and `tmax --frames` prints them (`client/cli.ts:411-417`, `:689-698`). `tmaxclient --frame ID --key` sends a key to a chosen frame (`:485-505`) |
| No way to send text to a chosen window and know it arrived | Partly. `--frame ID --insert TEXT` and `--frame ID --key` exist (`client/cli.ts:465-479`, `:485-505`). `--key` prints the state after the key. `--capture` ignores `--frame` (`:604-613`). No call waits |
| The server accepts open, eval, command, query, insert, keypress, render-state, client-event, save-file, server-identity and the workspace calls | Incomplete. Also `capture`, `ping`, `status`, `clients`, `frames`, `shutdown`, `confirmation/mediate` and `connect-frame`: 26 in all (`router.ts:335-341`; `server.ts:1187`) |
| No identity | Partly. A lock file holds `pid`, `socketPath`, `startedAt` and `cwd` (`server.ts:82-88`); `server-identity` answers the mode and the pid (`lifecycle.ts:28-31`). What is missing: the build, a list, the window, the answers and the errors |
| A failed evaluation comes back as a string with one code for every kind of failure | Right for the client: one string, exit 1 (`rpc-client.ts:123-124`, `:228-235`). On the wire there are six codes (§2.4) |
| (f) Is there anything like `timeoutMs` in the router, and what is it for | There is one, on `confirmation/mediate`. It is the time a permission request waits for the answer of the user. It is not a budget for a call (`rpc/types.ts:466`; `router.ts:253`; `editor/api/confirmation-service.ts:152-171`) |
| (g) The server relies on the same user only | The code says so (`server.ts:128-130`). It rests on the modes the system gives to the folder and the file: the code sets none (`server.ts:1092`). No call checks a right (`router.ts:66-255`) |
| (h) What a command-line call gets today | The window that was active, when a window is attached; else the editor's own state (§4.8) |
| `--capture` starts an editor when none answers | Wrong. `--capture` and `--capture-html` are diagnostic flags: the launcher passes them to the client and never starts an editor (`launcher.ts:239-242`, `:296-302`). Four commands start one: `-e`, `--test`, `--workspaces`, `--workspace-kill` |
| The server removed a socket file when a ping was slow | The mechanism is in the code (`server.ts:845-856`, `:867-873`). SPEC-339, on the branch `issue-380`, says a test shows it. I found no record that it caused one of the two removals of 2026-11-28 |

### 3.1 A command reaches the wrong editor without saying so

**What happens.** An agent runs `tmax -e` and gets an answer from an editor that is not the one it meant: an empty one, or a second one on the same socket path.

**Mechanisms in the code.**

| # | The path | Lines |
|---|---|---|
| M1 | No editor answers: `-e`, `--test`, `--workspaces` and `--workspace-kill` start a daemon. The answer comes from that daemon, a new editor with an empty buffer | `launcher.ts:108-109`, `:328`, `:248`, `:339`, `:344`; `server.ts:210-216` |
| M2 | "No editor answers" is a broad test: the editor is busy for more than three seconds, or it refuses the connection, and it counts as absent | `launcher.ts:70-80`; `rpc-client.ts:67-70`, `:264-273` |
| M3 | The editor that starts next takes the socket file of the live one: a `ping` with no byte back in 500 ms makes the file "stale", and it is removed | `server.ts:845-856`, `:867-873` |
| M4 | The one-process editor runs the same code, and says nothing when its own socket could not start | `main.ts:208`, `:221-228` |
| M5 | Under `sudo`, `tmax -e` probes one socket and the client computes another | `launcher.ts:29`, `:330-332`; `socket-path.ts:16-18` |
| M6 | With an editor answering, a bare `tmax` attaches a window only when the file of the last workspace holds a name. Without one it starts a second editor. When the first answers the probe, the second goes on without a socket, and says nothing. When the first does not answer in 500 ms, the second takes its socket file (M3) | `launcher.ts:386-393`, `:401-403`; `main.ts:221-228`; `server.ts:867-873` |

**What an agent does today to avoid it.** It uses a socket of its own: it sets `TMAX_SOCKET` to a private path for every command, starts its own editor, and never works on the default socket. That is what the runner of tmax-use does (`tmax-use/test/runner.ts:134-138`; `tmax-use/src/embedded-instance.ts:14-21`). On the default socket there is no way to avoid M3.

### 3.2 No identity

**What happens.** `tmax --sweep` has listed a live editor as `stale-recycled`. Nothing tells an agent which editor a command will reach.

**Mechanisms in the code.** An editor is recognised by its command line or by `lsof` (§2.5). A live editor whose command line does not match the expression, and that `lsof` does not name, is not in the list of live editors. `lsof` names the holders of the default socket only (`:375-390`); where `lsof` is not on the machine it names nobody (`:383`). The lock file of such an editor is then classified by the pid alone: alive and not in the list means `stale-recycled` (`sweep.ts:228-245`, `:247-260`, `:185-189`). With `--apply` its socket file is removed (`:331-332`). An editor on a private socket cannot be `canonical-live`, because that class is decided on the default socket only (`:106-108`). So an editor whose command line does not match and that `lsof` does not name, when its lock file lies in the scanned tree, is listed in a stale class (`:114-134`, `:247-260`).

Which case produced the line the lead saw, I did not find. The code gives two ways there. The command line of the editor does not match the expression (`:100`). And nothing else names it: `lsof` is not on the machine (`:383`), or the editor is on another socket than the default one, the only one `lsof` is asked about (`:375-390`).

**What an agent does today.** It asks `server-identity` for the pid before it works, and asks again before it stops something. It cannot learn the build, the working folder or the list of editors.

### 3.3 The socket is fragile

**What happened.** The socket file of the user's running editor, `/tmp/tmax-501/server`, was removed twice on 2026-11-28 while a full unit suite ran with a private `TMAX_SOCKET` (#380). The running editor kept serving the windows it had. `tmax <file>` could not reach it and started a second editor. `tmax --stop` reached nothing.

**The cause was not found.** #380 says "Cause: Not found". SPEC-339 says that each of the 359 top-level unit test files was run alone against a stand-in and that none touched the default socket, except `server-sweep.test.ts` with a uid of its own.

**What removes a socket file in the code on this branch.** The table lists the places of the daemon's own lifecycle. It does not list the general file operations, which remove any file a caller names: `(file-remove …)` in T-Lisp (`editor/api/file-ops.ts:382-401`) and any shell command.

| # | Where | Condition |
|---|---|---|
| R1 | a server that starts (`server.ts:867-873`) | the file exists and the `ping` gets no answer in 500 ms |
| R2 | `tmax --stop` (`stop-sequence.ts:104-108`) | two refusals in a row, and the removal succeeds |
| R3 | `tmax --sweep --apply` (`sweep.ts:323-333`) | an orphan, a stale lock, or a lock marked `stale-recycled` |
| R4 | `TmaxInstance.launch` (`tmax-use/src/instance.ts:80-108`, `:145-152`) | always, for the socket path it was given, which is the default one when none is given (`:125`) |
| R5 | a server that stops, for its own file (`server.ts:1754-1758`) | it owns the socket |

All but R5 can hit a live editor: R3 does when a live editor falls in a stale class (§3.2). A live daemon whose queue of connections is full refuses the next connection; SPEC-339 measured that on macOS at 128 waiting connections.

**The fix on the kept branch.** #380, branch `issue-380`: 17 commits on `4e73b8a8`, head `db3141e0`, not landed. Five grades of 7 of 10. Its comment says that the cap on its grading rounds was raised from five to ten on 2026-11-29. §4.3 says what it changes.

**What an agent does today.** The same as for §3.1: a private socket, always.

### 3.4 Too few control calls, one exit code

**What an agent needs, and what is there.**

| Need | Today | Lines |
|---|---|---|
| List the editors | `tmax --sweep` lists some of them, with the classes of §2.5. A live editor can be missing from the list, or listed as stale (§3.2) | `sweep.ts:228-232`, `:416-439` |
| List the frames | `frames`, `tmax --frames` | `frames.ts:181-182`; `client/cli.ts:411-417` |
| Send keys to a chosen frame | `keypress` with `frameId`; `--frame ID --key`, `--keys` | `editing.ts:231-241`; `client/cli.ts:485-530` |
| Send text to a chosen frame | `--frame ID --insert TEXT`: the text goes into the buffer, it is not typed | `client/cli.ts:465-479` |
| Know that it arrived | `--key` answers with the state after the key; each key of `--keys` is one request, answered after the key is handled; then "Sent N keys" | `editing.ts:241`, `:250-253`; `client/cli.ts:510-530` |
| Read the screen of a chosen frame | `capture` takes a `frameId`; the client does not pass it | `frames.ts:118`; `client/cli.ts:606` |
| Wait for a state or for text | nothing in the daemon. tmax-use polls every 100 ms | `tmax-use/src/frame.ts:184-205` |
| Wait for the output of a command in a terminal window | nothing | #365 |
| Stop an editor | `--stop` stops a daemon and refuses the one-process editor; `(editor-quit)` by `eval` stops both, and so does a key that quits | `lifecycle.ts:38-40`; `editing.ts:160-164`, `:267-273` |
| Tell one failure from another | one string and exit 1 | `rpc-client.ts:123-124`, `:228-235` |

**Two mechanisms behind the last row.**

- The client makes one string of the code and the message and drops `data` (`rpc-client.ts:123-124`). The diagnostic of a T-Lisp error reaches an agent only through `tmaxclient --diagnostics`, `--last-error` or `--backtrace`, which ask the server again (`client/cli.ts:552-603`).
- The request id is the time in milliseconds (`rpc-client.ts:96`). Two requests in the same millisecond on one connection have the same id.

**The exit status of a terminal.** #351: the helper that drives a terminal passes on whatever Bun's callback gives it (`core/pty.ts:85-86`), and that is 0 for a child that exits with 1, 3 or 7. An agent that runs a command in a terminal window cannot read its status. RFC-042 §8 names #351 a dependency of the control verbs.

**What an agent does today.** It polls `status`, `frames` or `capture` until a predicate holds, as tmax-use does. It reads the exit status of a command from the screen, with the trick #351 records. It reads a diagnostic through `--last-error` or `--backtrace` (`client/cli.ts:574-603`).

### 3.6 Three things the lead also named

- **Two modes, chosen silently.** Right. The launcher picks the one-process mode when no editor answers and the client mode when one does (`launcher.ts:386-403`). The mode is in `server-identity` only (`lifecycle.ts:28-31`). `status` carries the mode of the editor, not the mode of the server (`server.ts:783-810`).
- **Each `tmax -e` may see its own session.** Not chased, by the lead or by me. The code has two states that an answer can come from: the editor's own state, and the state of a frame (`server.ts:592-606`, `:915-935`). A call copies a frame into the editor first and the editor's state back into that frame after it: the frame named, or else the window that was active (`server.ts:602-606`; `editing.ts:70-79`, `:146-148`, `:174`). A call that names another workspace than the frame's copies nothing in and writes back to every frame. With no window attached there is no frame to copy, and the evaluation reads the editor's own state, which is what the frames last sent it. Which of the two a given `tmax -e` got depends on whether a window was attached at that moment. That is a candidate for what the lead saw in the `*daemon*` buffer. #389 records the same observation.
- **`--stop` said "Daemon stopped" when it stopped nothing.** The row means that the socket file disappeared within one second (`stop-sequence.ts:127-132`). The file can disappear because something else removed it (§3.3). The sequence does not check the pid.

## 4. The design

The parts (a) to (e) are in the lead's order of value. Parts (f) to (h) are the three gaps the user added. Part (i) is the window policy, which the user decided. The code does not change the order: an identity is worth little while a start can take the socket, and nothing can be told apart while a command starts an editor by accident.

### 4.1 No editor is started by accident

**The rule.** A one-shot command does not start an editor. When no editor answers, it exits with one message that names the socket it tried. Starting is a flag or a command of its own.

Four one-shot commands start an editor today: `-e`, `--test`, `--workspaces` and `--workspace-kill`. The diagnostic flags, among them `--capture`, `--ping` and `--frames`, never did (`launcher.ts:236-242`, `:296-302`). The lead's list named `--capture`: it is in the second group. Its error today says only "Make sure the server is running with: tmax --daemon" and does not name the socket (`client/cli.ts:373-379`).

| Command | Today, when no editor answers | Proposed |
|---|---|---|
| `tmax -e` | a daemon is started | exit 2: `tmax: no editor answers on <socket path>. Start one with 'tmax' in a terminal, or pass --start` |
| `tmax --capture`, `--capture-html` | an error that does not name the socket. Nothing is started | the message and the exit code 2 of this table. Nothing else changes |
| `tmax --test`, `--workspaces`, `--workspace-kill` | a daemon is started | the same |
| the same commands with `--start` | — | a daemon is started, and one line on the error output says which: `tmax: started editor pid <N> on <socket path>` |
| `tmax`, `tmax file`, `tmax -w NAME`, `tmax -w new:NAME`, `tmax --daemon` | as §2.2 | unchanged. These are the commands that open a window or start a daemon on purpose |
| `tmax --stop` | §2.2 | `tmax: stopped daemon pid <N> on <socket path>` only when that pid no longer runs a daemon. Each other row names the pid and the socket too |

The row of `--stop` is the change #380 makes on its branch: "Daemon stopped" only when no daemon runs under the identified pid. RFC-047 adds the identity to the row and takes nothing else from it.

A start never takes a socket from an editor that is alive. That is the server change of #380 (§4.3).

**For a user who types `tmax file`.** Nothing changes (`launcher.ts:386-403`). One thing changes for a user who types `tmax -e` with no editor running: today the command starts an editor; after this part it fails and says why. `--start` gives the old behaviour. Question 1 asks the user about this. `tmax -w NAME` keeps its start of today (`launcher.ts:367-368`): it opens a window, like `tmax file`.

**For a script.** A script that relied on `tmax -e` or `tmax --test` starting an editor adds `--start`. Three places in the repository use the command today: the manual shows `tmax -e '(eval-init-file)'` (`docs/tmax/tmax.texinfo:1529`, `:2003`), `bin/trt` calls `tmax --test` (`bin/trt:3`), and `scripts/verify-socket-lifecycle.sh` works on `TMAX_SOCKET` when it is set and on the default socket otherwise (`:20`), and runs `tmax --stop` (`:69`).

**For the tests.** The tests of the launcher pin what starts a daemon: `test/unit/cli-launcher.test.ts` and `cli-launcher-daemon-dir.test.ts`. The second drives `ensureDaemon` directly (`:49-77`) and does not change. The first is read when the step is written, and each test of it that pins the old start is changed with the step. The tests of the stop sequence, `stop-sequence.test.ts` and `stop-sequence-deps.test.ts`, change with the rows.

### 4.2 Every editor has an identity

**The record.** Every editor computes one record when it starts and keeps it:

```json
{ "pid": 4242, "socketPath": "/tmp/tmax-501/server",
  "startedAt": "2026-11-29T09:12:03.000Z", "mode": "embedded",
  "cwd": "/Users/me/proj",
  "build": { "version": "0.2.0", "commit": "1c15f4d5", "dirty": false, "kind": "binary" },
  "protocolVersion": 2 }
```

| Field | Today | Where it comes from |
|---|---|---|
| `pid`, `mode` | in `server-identity` | `lifecycle.ts:28-31` |
| `socketPath`, `startedAt` | in the lock file; `startedAt` and `socketPath` also in `status` | `server.ts:82-88`, `:793-794` |
| `cwd` | in the lock file | `server.ts:88` |
| `build` | nowhere. `tmax --version` prints the version of `package.json`, 0.2.0. Question 8 asks what goes into `build` | `main.ts:58-60` |

`build` is new. The build writes the commit into the binary; a binary built from a tree with changes says `dirty: true`. An editor that runs from a source tree reads the commit of that tree when it starts, and answers `"unknown"` when it cannot.

**Where it shows.**

| Place | Proposed |
|---|---|
| `server-identity` | answers the whole record. The two fields of today stay |
| `status` | gains `pid`, `mode`, `cwd` and `build` |
| every answer of a one-shot command | one line on the error output before the output: `tmax: editor pid 4242 on /tmp/tmax-501/server (embedded, 1c15f4d5)`. A script that wants the old output sends the error output to `/dev/null` |
| every error of a one-shot command | the same line, then the error |
| `tmax --editors` | the list of the editors, one record per line, with `--json` one JSON array. Read-only: it removes nothing and stops nothing |
| the lock file | gains `mode` and `build`. The readers of today take two fields and ignore the rest (`sweep.ts:164-171`, `launcher.ts:91-96`) |
| the window | the `*daemon*` buffer shows the record of its own editor (§4.2, the meeting with #389) |

Question 2 asks whether the record should also be in every answer on the wire.

**`--editors`, made right.** The list is what `--sweep` prints today (`sweep.ts:416-439`), with four rules changed:

| Rule of `--sweep` | Rule of `--editors` |
|---|---|
| an editor is known by its command line or by `lsof` on the default socket | an editor is known by its lock file, and it is `live` when its socket answers `server-identity` with the same pid and the same start time |
| a lock file whose pid is alive and unknown is `stale-recycled` | a lock file whose pid is alive is `no answer` when nothing answers on its socket, and `stale` only when the pid is gone |
| the uid is `userInfo().uid`. `canonical-live` is decided on the default socket only. A lock file is found only in the scanned tree. An editor whose command line does not match, that `lsof` does not name as the holder of the default socket, and whose lock file is in the scanned tree falls in a stale class, though it is alive | the uid is that of `socket-path.ts`. Every socket path that has a lock file, and no stale class for an editor that answers |
| the list and the reaping are one command | `--editors` lists. `--sweep` keeps its classes for the reaping and takes the first two rules of this table |

Whether `--sweep` keeps a list of its own is Question 4.

**How it meets #389.** #389 wants the `*daemon*` buffer to show the identity of its own editor, its windows, and the other editors of the machine. RFC-047 defines the record and the function that lists the editors. #389 renders both in the buffer. Neither is built. The order of the two does not matter, and the function that lists is written once.

**For a user who types `tmax file`.** Nothing changes on the screen until #389 lands.

**For a script.** New fields and a new command. The answers of today keep their fields.

**For the tests.** New tests for the record and for `--editors`, seen to fail first. The tests of `server-sweep.test.ts` and `sweep-reap-escalation.test.ts` change when `--sweep` takes the rules of the table.

### 4.3 The socket stays where it is

The socket path does not change. #380 makes the file safe. Its design is in SPEC-339 and ADR-0329 on its branch; it is not restated here.

**What #380 changes**, from the branch and its comment on the issue:

| Change | Files on the branch |
|---|---|
| The server removes a socket file only when a witness says that nobody holds it: `lsof` first, the pid in the lock second. A slow `ping` no longer makes a file stale. One limit stays: without `lsof`, a lock that is missing or names a dead pid does not keep the file, so a daemon that lost its lock too is not seen (`socket-holders.ts` on the branch, `:17-29`) | `server/server.ts`, `server/socket-holders.ts` (new) |
| `tmax --stop` uses the same witness, removes only the file it examined, and says "Daemon stopped" only when no daemon runs under the identified pid | `cli/stop-sequence.ts`, `cli/stop-sequence-deps.ts` |
| The test wrapper gives its children a private socket, refuses one that names the default socket, and fails the run when the default socket file changed | `scripts/run-unit-tests.ts` |
| `TmaxInstance` refuses the default socket unless `TMAX_SOCKET` names it. The launcher and the sweep take the path from `socket-path.ts` | `tmax-use/src/instance.ts`, `cli/launcher.ts`, `server/sweep.ts`, `core/socket-path.ts` |

That closes R1, R2 and R4 of §3.3, and M3 and M5 of §3.1, with the limit of the table: an editor without `lsof` and without its lock can still lose its file.

**What is left to decide.** The comment on #380 names three points where the branch took the careful option:

1. Without `lsof`, a socket that refuses and whose lock names a live pid is kept: a pid that another process got later cannot be told from the daemon that wrote the lock. A start and `--stop` then fail with a message that names the pid.
2. The wrapper sets a private socket when the caller set none, instead of refusing the run.
3. `connect()` refuses the default socket too, and `--stop` has two more rows.

Question 7 asks whether #380 lands first, as its own change, or whether its open points are decided here.

**What RFC-047 adds.** The lock file gains two fields (§4.2). The step of the full suite that removed the file on 2026-11-28 was not found; after #380 such a step fails the run and names its file, which is the way to find it.

**For the three users.** For a user who types `tmax file`: nothing changes. For a script: `--stop` can answer two more rows. For the tests: the 17 test files that build a server with `new TmaxServer(undefined, …)` reach the default socket when `TMAX_SOCKET` is not set; the wrapper covers them. The three old tests of `tmax-use/instance.test.ts` that fail on `main` are named in the comment on #380 and are not part of this RFC.

### 4.4 The control calls, and the errors

**What exists, what is missing.** §3.4 has the table. Four things are missing, and the exit status of a terminal.

| Missing | Proposed shape |
|---|---|
| Wait for a state | a call `wait` (below) |
| Read the screen of a chosen frame from the command line | `tmaxclient --frame ID --capture`: the client passes the `frameId` it already has for the other verbs |
| A receipt for keys and text | the answer of `keypress` already carries `transientRevision` (`server/serialize.ts:298`). The manual names it as the receipt. The answer of `insert` gains the same field |
| A code per kind of failure | error kinds on the wire, and an exit code per kind (below) |

The verbs of panes and tabs in #365 wait for the model of tabs (#363). They are not designed here.

**The `wait` call.** One call, with the conditions a frame can be asked about:

```json
{ "jsonrpc": "2.0", "id": 7, "method": "wait", "protocolVersion": 2,
  "params": { "frameId": "frame-9", "mode": "normal", "textContains": "done", "timeoutMs": 2000 } }
```

The answer when the condition holds:

```json
{ "jsonrpc": "2.0", "id": 7, "result": { "met": true, "revision": 431, "state": { "...": "the state of the frame" } } }
```

The answer when the time passes:

```json
{ "jsonrpc": "2.0", "id": 7,
  "error": { "code": -32010, "message": "wait: 2000 ms passed without mode \"normal\"",
             "data": { "kind": "timeout", "last": { "...": "the last state seen" } } } }
```

| Parameter | Meaning |
|---|---|
| `frameId` | the frame. Without it, the context of a headless call of §4.8: the scratch context when a window is attached, the editor's own state when none is. So a headless `capture` after a headless `eval` shows the result of that call |
| `after` | a revision: the condition must hold in a state newer than this one |
| `mode`, `buffer` | the mode, the current buffer |
| `textContains` | a text that the buffer must hold |
| `timeoutMs` | 2,000 by default; 30,000 at most |

The server checks the condition when the state of the frame changes, not in a loop.

**A limit of the answer.** The daemon gives the second answer when its thread is free. While an evaluation blocks the thread (§4.6), the time can pass and the answer comes later. The budget a client can count on is its own, `--budget`. The frame's state changes when a client sends a key, an event or a render, and when a call changes the editor.

**The errors.** A kind for every failure an agent can act on:

| Kind | Meaning | Exit code of the one-shot command |
|---|---|---|
| `ok` | | 0 |
| `tlisp-error` | the evaluation or the command failed. The diagnostic is in `data.diagnostic` | 1 |
| `no-editor` | nothing answers on the socket | 2 |
| `refused` | the editor refuses the call: the one-process editor and `shutdown` | 3 |
| `no-frame` | the `frameId` names no frame | 4 |
| `timeout` | a `wait`, or a request that got no answer in time | 5 |
| `protocol-mismatch` | the versions differ | 6 |
| `invalid-params` | a parameter has the wrong type, or the request is not a JSON-RPC 2.0 request | 7 |
| `unresponsive` | the editor accepted the connection and did not answer | 8 |

On the wire, the codes of the protocol stay as they are (`-32600`, `-32601`, `-32602`, `-32700`). Every `-32010` and `-32603` gets a `data.kind`. The router makes three other answers itself: `-32602` for a wrong parameter, with `{field, expected}` and no kind (`router.ts:95-99`, `:479-483`); `-32600` for a protocol version that differs, with the kind `protocol_mismatch` already in its `data` (`:373-392`); and `-32600` for a line that is not a JSON-RPC 2.0 request, with no `data` (`:460-462`). The client reads the kind from `data` when there is one, and else from the code: `invalid-params` from `-32602` and from a `-32600` without `data`. The router writes its kind as `protocol_mismatch`, with an underscore (`router.ts:385`); the client names it `protocol-mismatch`, as in the table. It keeps the code, the kind and the `data` on the error it throws (`rpc-client.ts:123-124`), and the command maps the kind to the exit code. With `--json` an error is one object on the error output: `{ "kind": "tlisp-error", "message": "…", "editor": { "…": "the identity" } }`. Without `--json` the text of today stays, with the line of the identity before it.

`tmax --test` keeps its three codes, 0, 1 and 2 (`launcher.ts:52`). The request id becomes a counter (`rpc-client.ts:96`). Question 3 asks about the exit codes and Question 6 about the version of the wire.

**The exit status of a terminal (#351).** It is not a call of the daemon. It is named here because an agent that runs a command in a terminal window needs it. The fix is the one the issue states: find where the status is lost and make `onExit` deliver it (`core/pty.ts:85-86`). RFC-042 §8 makes it a dependency of the control verbs. It is not designed here.

**For the three users.** For a user who types `tmax file`: nothing changes. For a script: the exit code 1 of today becomes one of eight codes; a script that tests for "not 0" keeps working; one that tests for "is 1" on every failure sees a change only in the code. For the tests: `server-rpc-router.test.ts` and the tests of the client pin the codes and the text; each is changed with the step that changes what it pins.

### 4.5 The two modes

**How an agent tells them apart today.** `server-identity` answers `mode`: `daemon` or `embedded` (`lifecycle.ts:28-31`). `--stop` is the only command that prints a mode (`stop-sequence.ts:63`, `:121-124`).

**What differs between the modes today.**

| | Daemon | One process |
|---|---|---|
| A window | a client that attaches, with a frame | the first window is the process. It has no frame, so `frames` does not list it (`server.ts:786`) |
| `shutdown` | `{ok: true}` | `{ok: false, reason: "embedded"}` (`lifecycle.ts:38-40`) |
| `tmax --stop` | stops it | refuses (`stop-sequence.ts:121-124`) |
| `(editor-quit)` by `eval` | stops it | stops it too (`editing.ts:160-164`) |
| a key that quits, by `keypress` | stops it | stops it too (`editing.ts:267-273`) |
| What the server prints | its own output | the terminal of the window (`server.ts:1109`, `:1258`, `:1296`, `:1705`) |

**Whether the difference should matter.** It should matter for one thing only: whether the agent may stop the editor. A one-process editor has a person in front of it. Today the difference also matters for addressing the first window, and the guard on `shutdown` does not hold against `(editor-quit)`.

**Proposed.**

- The identity carries the mode (§4.2), and every answer says it in the identity line.
- The first window of the one-process editor gets a frame of its own, marked `local`, and `frames` lists it. An agent can then send keys to the window the person looks at. This is decided: Question 21 (a) of §6.4b, which covers Question 5.
- That window does not type through the socket: its frontend runs directly against the editor, and repaints when a call over the socket changes the editor (`main.ts:235-243`). So the local frame is a view that follows the editor, and `frames`, `capture` and a `keypress` with that `frameId` can name the window the person looks at. No key of the user is rerouted. The frame changes one thing in the way the window works, and it needs it: today the key of another frame copies the view of that frame into the editor, and the window of the human, which is the editor, shows that view (`server.ts:611-652`). After step 8, when a call of another frame ends, the server puts the view of the local frame back into the editor before the window repaints. That is what keeps the buffer and the cursor of the human where the human put them (§4.9).
- The quit signal from a headless call on a one-process editor is refused like `shutdown`, unless the call says that it means it: a parameter `force` on the call. Two paths carry the signal today: `(editor-quit)` by `eval` (`handlers/editing.ts:160-164`) and a key that quits, by `keypress` (`:267-273`). Both are guarded. A key that comes from a frame is the user in front of the window, and is not touched. This closes the gap between the ways of stopping an editor from outside.
- The server writes its lines to the log file in the one-process mode, not to the terminal.

**For the three users.** For a user who types `tmax file`: the window gets a frame id, which changes nothing on the screen. For a script: `frames` has one more row in the one-process mode. For the tests: the tests that count frames change for that mode.

### 4.6 Cancel and a time budget

**What happens today when a long evaluation runs.**

| Fact | Where |
|---|---|
| `eval` waits for the evaluation. The answer is written when it ends | `handlers/editing.ts:152-154`, `:174-177`; `server.ts:1252-1256` |
| The evaluator has no interrupt, no budget and no point at which it hands the thread back. A search of `interpreter.ts`, `evaluator.ts` and the five files of `evaluator/` for these words found nothing | `interpreter.ts:236-260` |
| `shell-command` waits for the command with `execSync` | `sys-ops.ts:76-89` |
| The request lines of one chunk of data are handled one after the other. A line that arrives in a later chunk is handled while an earlier line still waits: each chunk starts the handler again | `server.ts:1157`, `:1252` |

So, by reading: an evaluation that computes, or that waits in `shell-command`, holds the only thread of the process. Until it ends no key from any window is handled and nothing is rendered. The typing of the user waits. An evaluation that waits for a process started with `make-process` does not hold the thread. I measured neither case.

Nothing cancels a call. When the client closes its connection, the request runs to its end and its answer is dropped (`server.ts:1254-1256`).

**What exists with a time in its name.**

| Where | Value | What it is for |
|---|---|---|
| `timeoutMs` of `confirmation/mediate` | 60,000 ms by default | how long a permission request waits for the answer of the user; then it is answered `reject` (`rpc/types.ts:466`; `router.ts:253`; `editor/api/confirmation-service.ts:152-171`) |
| the client: connect | 3 s | a socket that does not accept (`client/rpc-client.ts:67-70`) |
| the client: request | 30 s | the client gives up with "Request timeout"; the daemon goes on (`rpc-client.ts:87-112`) |
| the client: ping | 3 s | the test "an editor answers" (`rpc-client.ts:264-273`) |
| the server: the probe at a start | 500 ms | decides whether a socket file is stale (§3.3) (`server.ts:845-856`) |
| `--stop`: identity, shutdown | 1 s | `cli/stop-sequence-deps.ts:40`, `:59` |

So the lead's question has one answer: there is one `timeoutMs` in the router, and it is not a budget for a call.

**One fact that shapes the design.** While the thread is blocked, the daemon can do nothing: no timer fires and no connection is read, not even the one that waits for the evaluation. A budget or a cancel that needs the daemon to act during a blocking evaluation cannot work. While an evaluation waits on something, the thread is free and a later chunk on any connection is handled (`server.ts:1157`, `:1252`). The proposal puts a cancel on a connection of its own, because a client that waits for one answer does not send a second line.

**Proposed**, in three levels. Each level is work of its own.

| Level | How it works | A budget | A cancel | What it protects |
|---|---|---|---|---|
| 1 | The client stops waiting. `tmaxclient --budget MS` ends the command when the time has passed | yes, for every call, because it needs nothing from the daemon while the call runs | no | the agent: it gets an answer in time |
| 2 | The evaluator reads the clock between two steps and at every function call. A deadline that has passed ends the evaluation with an error | yes: `budgetMs` on the call, answered by the daemon. Not inside a primitive that blocks, such as `shell-command` | only for an evaluation that waits on something: a `cancel` on another connection sets a flag, and the evaluator sees the flag when the thread is free | the window of the user, except during a primitive that blocks |
| 3 | On the asynchronous path `shell-command` becomes a child process, which the daemon can terminate | yes, also during a shell command | yes | the window of the user, also during a shell command |

Level 1 changes nothing on the wire. The client prints one line and exits with the code of `timeout`:

```text
tmax: no answer from editor pid 4242 on /tmp/tmax-501/server within 1000 ms; the work may go on
```

The client says "may go on" because it cannot know: it has no answer. From level 2 on, the daemon answers itself:

```json
{ "jsonrpc": "2.0", "id": 8, "method": "eval", "protocolVersion": 3,
  "params": { "code": "(long-work)", "budgetMs": 1000 } }
{ "jsonrpc": "2.0", "id": 8,
  "error": { "code": -32010, "message": "eval: budget of 1000 ms passed",
             "data": { "kind": "timeout", "stopped": true } } }
```

**What a budget or a cancel does not do.** It does not undo. A buffer written before the evaluation ended stays written. Question 10 asks whether that stays so.

**For the three users.** For a user who types `tmax file`: level 1 changes nothing for the user; levels 2 and 3 protect the window of the user. For a script: a budget is optional, and a command without one behaves as today. For the tests: new tests for level 1. Level 2 is a change of the evaluator, and `docs/learnings.md` asks for the broad regression of the editor with every such change.


### 4.7 A read-only connection

**What the server relies on today for access.**

| Fact | Where |
|---|---|
| No call checks a right. The guards of the router check parameters | `router.ts:66-255` |
| The folder of the socket is made with the default mode, and the socket file gets the mode the system gives. The code sets no mode | `server.ts:1092` |
| The code says who can call: "any same-uid process can write raw JSON-RPC to the socket" | `server.ts:128-130` |
| Three calls have a guard of another kind: `shutdown` refuses the one-process editor; `confirmation/mediate` needs the token of a live turn; an approval is refused to a caller that is not interactive | `lifecycle.ts:38-40`; `router.ts:247-254`; `server.ts:138-149`; `confirmation-service.ts:192` |
| `shell-command` can be switched off for one interpreter | `sys-ops.ts:14`, `:43`, `:77` |

So "the same user only" is what the code assumes. It rests on the modes the system gives to the folder and the file, not on a rule in the code.

**What a read-only connection may do, and what it may not do.**

| May | May not |
|---|---|
| `ping`, `server-identity`, `status`, `clients`, `frames` | `open`, `insert`, `keypress`, `save-file` |
| `render-state`, `capture`, `query` (every kind) | `shutdown`, `client-event` |
| the command `list-buffers`, `server-info` | `workspace-new`, `-switch`, `-save`, `-kill`, `-rename`, `-load`, `-move-window` |
| `workspace-list` | `confirmation/mediate` |
| `wait` | an evaluation that changes something |

The last row of the right column is the hard one. T-Lisp has no evaluation without side effects: `eval` runs any function, and `(buffer-insert …)`, `(write-file-content …)`, `(shell-command …)` and `(editor-quit)` are functions (`editing.ts:137-183`). Three ways exist:

| Way | What it costs |
|---|---|
| No evaluation on a read-only connection. The queries and `capture` cover the state and the screen | nothing to maintain. An agent that needs a computed answer does the computing on its own side |
| A list of functions that are allowed, by name | a list to keep. A function calls functions, so one wrong entry is a way out |
| The evaluation runs on a copy of the state, and the copy is thrown away | the copy needs an interpreter whose shell, file and process primitives are off. That is new work in the primitives |

**How the daemon tells the kinds apart.** The role is declared when the connection attaches, and the server keeps it on the record of the client (`server.ts:1141-1149`): the first line of the connection is `{"method":"hello","params":{"role":"observer"}}`. A connection that sends no `hello` is a full client, as today. The check cannot live in the router alone: `connect-frame` does not go through the router (`server.ts:1187-1190`), and it makes a frame (`:1226`). So the server makes the check where it handles each line, before the router and before `connect-frame`. A call that is not on the list of the role gets the error kind `refused` (§4.4), and an observer connection that sends `connect-frame` gets the same error: it never gets a frame.

Question 12 asks whether the role should be declared by the client or granted by the editor.

**A limit that the design must say.** The role is declared by the client. An agent that wants to change something simply does not declare it. So the declared role is a fence against accidents: a script that watches cannot damage by mistake. It is not a boundary against an agent that means to.

**For the three users.** For a user who types `tmax file`: nothing changes. For a script: `tmaxclient --observer` before the flags: the client sends the `hello` line, and a call that is not on the list is refused on the client side before it is sent. For the tests: new tests, seen to fail first: an observer connection gets `refused` for each call of the right column; a connection without `hello` is unchanged.

### 4.8 A defined context for every call

**What a call gets today when the caller names no frame.**

| Situation | What the call acts on | Where |
|---|---|---|
| The call names a frame that exists, and no other workspace | that frame. Before the call the buffer, the cursor, the mode and the minibuffer of the frame are copied into the editor; after the call the state of the editor is copied back into the frame | `server.ts:602-603`, `:611-652`, `:654-679`; `handlers/editing.ts:146-148`, `:174` |
| The call names another workspace than the frame's | nothing is copied in; after the call the state of the editor goes to every frame of that workspace, and the workspace that was active is restored | `editing.ts:71-79`, `:174`; `server.ts:567-572` |
| The call names a frame that does not exist | `render-state` and `keypress` answer the error "Frame not found". The other calls get no frame from the optional lookup, which is not the active frame: they act on the editor, and `capture` reads the editor | `handlers/frames.ts:74-75`; `handlers/editing.ts:233`, `:70`; `server.ts:602-606`; `frames.ts:131-133` |
| No frame is named, and a window is attached | the active frame: the frame that was made or used last. So the call acts on that window and writes back into it | `server.ts:602-606`; `handlers/editing.ts:70-79`, `:146-148`, `:174` |
| No frame is named, and no window is attached | the editor's own state. After the call that state is copied into every frame of the active workspace, and the minibuffer a frame has open is kept | `server.ts:681-700`; `editing.ts:174` |
| `render-state` with no frame named | the editor's own state. This call does not fall back to the active frame | `handlers/frames.ts:73-91` |
| `query` with the active frame | the editor's own state: `query` reads the state of a frame only when that frame is in another workspace than the active one | `handlers/editing.ts:365-372` |
| `keypress` without a frame | the active frame; with no window, the editor directly | `editing.ts:231`, `:258-266` |

Three facts follow from the code:

- A command-line call never becomes a frame. A search of `client/cli.ts` for `connect-frame` finds nothing, so it is a client of type `cli` (`server.ts:1146`).
- A side effect of a headless call reaches a window today. `tmax -e '(switch-to-buffer "x")'` switches the buffer of the window that was active, when a window is attached; with no window it switches the buffer of the editor, which is what the first window of the one-process mode shows.
- The active frame moves. A new frame becomes the active one (`server.ts:303`), and so does the frame of every `keypress` that names a frame (`editing.ts:238`; `server.ts:572` undoes it only after an override of the workspace). So `tmaxclient --key x --frame A` makes `A` the frame that the next headless call reaches.

One more fact, for the word "session": a process has one editor and one session. A frame is a view: the buffer shown, the cursor, the mode, the minibuffer. The buffers and their text belong to the editor and are shared by every frame and by every headless call.

**Proposed.** Every call states its context, and a headless call gets a context that is no window.

- A **scratch context**: a frame that is no window, one for each connection that has no frame. It starts as a copy of the view of the editor: the buffer shown, the cursor, the mode. A headless call (`open` except) copies the scratch context into the editor, runs, and copies the state back into the scratch context. A change of view (the buffer, the cursor, the mode, the status line) stays there.
- The call may name its context: `frameId` for a window, as today, or `context: "active-window"` for the window that was active, on purpose.
- Buffers stay shared. A headless call that writes into a buffer changes that buffer for every window that shows it.

A `frameId` that names no frame is refused with `no-frame` (§4.4) from step 3 on, for every call. Today two calls answer an error and the others act on the editor (first table).

Question 13 asks which context a headless call gets by default.

**Why `open` is the exception.** `tmax file` with an editor running opens the file on one connection, closes it, and then attaches the window on another (`client/cli.ts:290-308`, `:314-336`). The new window is made from the state that the `open` left in the editor. If a headless `open` went to a scratch context, the new window would not show the file. So `open` keeps the context it has today.

| Call | Today, with no frame named | Proposed, with no frame named |
|---|---|---|
| every call in this column | | the scratch context when a window is attached. When no window is attached, the editor's own state, as today |
| `open` | the active frame, or the editor | unchanged, on purpose (see below) |
| `eval`, `insert`, `save-file`, `command` | the active frame, or the editor | the scratch context, or the editor when no window is attached |
| `query`, `capture` | the active frame, or the editor, for `capture`. `query` names a frame but reads the editor's own state, unless the frame is in another workspace | the scratch context, or the editor when no window is attached. A headless `capture` after a headless `eval` shows the result of that call |
| `render-state` | the editor | the scratch context, or the editor when no window is attached: the same context as `capture` |
| `keypress` | the active frame, or the editor | refused with `no-frame` when a window is attached, unless the call names a frame or `context: "active-window"`. The editor directly when no window is attached, as today |
| `wait` | — | the frame named, else the context of `query` and `capture` |
| `status`, `clients`, `frames`, `ping`, `server-identity` | the server | unchanged |
| `client-event` | the frame of the connection | unchanged |
| `workspace-list`, `-new`, `-switch`, `-save`, `-kill`, `-rename`, `-load`, `-move-window` | the active workspace, or the one named | unchanged |
| `confirmation/mediate`, `connect-frame` | the call's own fields | unchanged |

**For the three users.** For a user who types `tmax file`: with an editor answering, the typing of the user is a `keypress` with a frame. In the one-process mode the window runs directly against the editor, and there is no frame (`main.ts:235-243`). Neither changes before this step. What changes is that a script's `tmax -e` no longer changes the buffer, the cursor or the mode of the window of the user. For a script: a script that sent headless keys to a window has to name the frame from now on. For tmax-use: a run without a window is unchanged, because there is no window to protect. A headed step attaches a terminal and then sends headless keys (`tmax-use/test/headed.ts:129`, `:225`); the two headed steps of the playbooks are read when the step is written. For the tests: `test/unit/server-frame-sync.test.ts` pins which calls copy what (`router.ts:12-14`). It changes with this step.

### 4.9 The window policy: agents and humans in one buffer

**The decision of the user.** The window policy: yes. The goal, in the words of the user: "the goal is that agent(s) and human(s) can work simultaneously in the same buffer together". This part designs for that goal. The user decided its eight rules on 2026-11-29; each is marked below with the letter of the option (§6.4b).

#### (1) The default: a client owns a frame of its own

**Today.** Nothing checks who a frame belongs to. `keypress` takes any `frameId` that names a frame (`handlers/editing.ts:231-233`). The server knows the owner: it keeps the id of the client with each frame, and `frames` answers it (`server.ts:742-746`).

**Proposed.** A frame belongs to the connection that made it. A `keypress` that names a frame of another connection is refused with `refused`, and the answer says whose frame it is: "frame <id> belongs to another client; ask for it with `request-frame`". The call goes on only when the human allowed it (part 3). `render-state`, `capture` and `query` on the frame of another connection stay allowed: reading is not typing.

#### (2) Sharing a buffer is the goal

**Can two frames show one buffer today, each with its own cursor?** Partly.

| Question | Today | Where |
|---|---|---|
| Can two frames be on one buffer? | yes. Each frame record has its own buffer name, cursor, viewport and mode | `server.ts:656-664` |
| Does an edit made through one frame appear at once in the other? | no, by reading the code. The edit makes a new buffer object in the editor. The other frame still holds the object it held before | the new object: `core/buffer.ts:229-257`; the frame keeps its object: `server.ts:663`, `:923-925` |
| When does the other frame see the edit? | at its next key, when its view is copied into the editor and its buffer is looked up by name. Also when a call writes the state of the editor into every frame: a call that names no frame when no frame is attached, or one that names another workspace than the frame's. A call that names no frame while a window is attached writes into the window that was active, not into every frame | `server.ts:602-606`, `:611-622`, `:681-700`; `handlers/editing.ts:146-148`, `:174` |
| What does a window draw? | the answer of `render-state` for its own frame, which it asks for in a poll | `handlers/frames.ts:73-91`; `client/tui-client.ts:263-265`; `server/serialize.ts:164` |
| In the one-process mode | no. The window of the human is the editor's own state. Each key of an attached frame copies that frame's view into the editor, so the window of the human jumps to the buffer and the cursor of that frame | `server.ts:611-652`; `main.ts:235-243` |

So in the daemon mode two windows can be in one buffer with two cursors. A window shows the other's edit only after it typed, or after a call wrote the state of the editor into every frame. I read this in the code. I did not open two windows to see it.

**What is missing, and the proposal.**

| Missing | Proposal |
|---|---|
| A frame holds an old buffer object | The server looks the buffer up by name in the editor each time it builds the state of a frame (`server.ts:915-935`). Then a window shows an edit made elsewhere at its next poll |
| The poll has no event | Nothing new: the poll exists (`client/tui-client.ts:263-265`). Its interval decides how soon an edit is seen; it is measured in the step |
| A call can write its state into every frame | Step 12: a call that names no frame goes to the scratch context when a window is attached, so the window that was active no longer receives it by accident; when no window is attached, it goes to the editor's own state, as today. A call that names another workspace than the frame's still writes into every frame of that workspace, as today |
| The one-process mode has one state for all | Decided, Question 21 (a): the window of the human becomes the local frame of step 8. Until step 8, an agent works with the human only in the daemon mode |

With these, the normal way an agent works with a human on one text is: the agent has a frame of its own on that buffer, the human keeps typing in their own window, and each sees the other's edits.

#### (3) Driving the window of the human

**Today.** No permission exists. Any client that names a frame can type into it.

**Proposed.** An agent types into the window of a human only with a permission of that human. The permission is a field of the frame. Two ways to get it, one way to lose it:

| Way | What happens |
|---|---|
| The human gives it | a command in that window: `agent-allow`. The status line then says that an agent may type here |
| The agent asks | a call `request-frame` with the `frameId` of the window. The window shows a prompt in its status line: "An agent asks to type here: y/n". The key `y` in that window gives the permission; any other key refuses, and the agent's call is answered `refused` |
| The human takes it back | at any time, in two ways, decided as Question 16 (c): any key the human presses in that window takes the permission back at once, and the command `agent-revoke` does the same. From then on a `keypress` of the agent on that frame is refused |

How the ask reaches the window and the answer reaches the agent: `request-frame` is a new call. It waits, as `confirmation/mediate` waits today: the server keeps the pending request under an id, shows the prompt in the window of that frame with the id, and the key that answers resolves that pending request (`editor/api/confirmation-service.ts:152-171`; the prompt in the window as `fikra/approvals.tlisp:470-526` shows it). The id is what ties the answer to the one call that asked.

While an agent types in a window, the status line shows it: `AGENT`. The `*daemon*` buffer gets a line when the permission is given and when it is taken back, through the event log that exists (`editor/runtime/logging-runtime.ts:54-60`).

#### (4) What the human sees

| What | Today | Proposal |
|---|---|---|
| That an agent is active in the buffer | nothing | an indicator in the status line of every window on that buffer: "agent". Decided, Question 17 (b) |
| That an agent is typing in this window | nothing | `AGENT` in the status line of that window (part 3). This is a point the user asked to have designed; it is not one of the eight decisions |
| The last edit of the agent | nothing | the lines of the last edit are marked for a moment, as the flash spans of the editor do (`server.ts:970`). Decided, Question 17 (b) |
| The cursor of the agent | nothing. Each frame has a cursor; a window shows only its own | not decided: a second cursor in the window stays out (Question 17) |
| Lines in the `*daemon*` buffer | connections and disconnections | one line for each permission given or taken back, and one for a refused `keypress` on the frame of another client |

**How the server knows an agent from a human, and who made an edit.** Today it does not. A connection begins as a client of type `cli` (`server.ts:1146`). The type and the name of a frame are what the client sends with `connect-frame`, and the terminal client sends `tui` (`server.ts:1198-1205`; `editor/remote-editor.ts:54-55`). The decided indicator and the decided marked lines both need more. Two things are new:

| Needed | Proposal |
|---|---|
| The kind of a client | the client says in `connect-frame` that it is an agent: `clientType: "agent"`, and a `clientName`. The server keeps it on the record of the client. A client that sends `tui` counts as a human. The kind is declared, as the role of §4.7 is: a fence, not a boundary. The permission to type in a window does not depend on it: that permission is given by a key in the window. |
| Who made an edit, and where | every request carries the `clientId` of its connection (`server.ts:1235-1243`). After a call that changed a buffer, the server notes on that buffer which client made the change and which lines changed, with the time. The note rides in the state of every frame on that buffer, as the flash spans do (`server.ts:970`). The lines of the last edit of an agent are the lines of that note, while the client is an agent and a moment has not passed. |

"An agent is active in the buffer" then means: a client of the kind agent has a frame on that buffer, and that frame was active a short time ago. Each frame has the time of its last activity (`server.ts:674`). How long "a moment" and "a short time" are is a number of the implementation, written in the manual.

#### (5) What can go wrong when two write at once

One fact first: the daemon has one thread, so a key of the human and a call of an agent never run at the same moment. They do not always wait for each other to end: a call that waits on something lets the next key or call start before it has ended (`server.ts:1157`, `:1252`). An edit sent with `insert` is one synchronous evaluation of the interpreter (`handlers/editing.ts:204`), so no other request runs in the middle of it. A key is one call that can wait; what it did before it waits is done when the request of the other side starts. I did not trace every command behind a key. What can still go wrong is below.

| Subject | What the code does today | What the design proposes |
|---|---|---|
| Undo | one history for the whole editor, not one for each buffer (`editor/api/undo-redo-ops.ts:48-56`). An undo by one side undoes the last edit, whoever made it | decided as Question 14 (a): one history, and an undo undoes the last edit, whoever made it. The option says "for the buffer". For two sides in one buffer that is what the code does: both share the history of the editor. A history for each buffer would be a change of the editor. The decision does not ask for it, and this RFC does not propose it |
| The cursor of each side | each frame has its own cursor (`server.ts:656`). Three things move the cursor of a window today. (1) A call that names another workspace than the frame's puts the cursor of the editor into every frame of that workspace; a frame with a minibuffer open keeps its mode and its focus (`:681-697`). (2) A call that names no frame, while a window is attached, copies the state of the editor back into the window that was active, cursor and mode included (`:602-606`; `handlers/editing.ts:146-148`, `:174`). (3) In the one-process mode the window of the human takes the buffer and the cursor of the frame that typed last: the key of that frame copies its view into the editor, and the window is the editor (`:611-652`; `main.ts:235-243`) | (1) stays as today: such a call is made on purpose (§4.8). Step 12 ends (2). The local frame of step 8 ends (3), with one more rule: when a call of another frame ends, the server puts the view of the local frame back into the editor. Then the cursor of the human stays where the human put it |
| The mode of each frame | each frame has its own mode (`server.ts:659`), with the same three limits as the cursor | the same as for the cursor |
| A save by one side while the other types | `save-file` writes the buffer as it is at that moment: the text of both sides (`handlers/editing.ts:42-58`) | the same, decided as Question 20 (b). A save never loses a finished edit. The status line of every other window on the buffer says that the buffer was saved |
| A region being edited by an agent | one visual selection for the whole editor (`editor/api/visual-ops.ts:101-104`). A selection of the agent is the selection of the human | one selection per frame, decided as Question 15 (a) |

#### (6) Limits

| Limit | Today | Proposal |
|---|---|---|
| How many agents may work in one buffer | no limit | no limit, decided as Question 18 (a). Each agent has a frame of its own |
| Can the human stop an agent from a window | no | decided as Question 19 (b): the human takes back the permission, and can also close the connection of the agent. That is a new call `client-drop` with the id of the client, allowed only from a frame that the caller owns |

**For the three users.** For a user who types `tmax file`: nothing changes until an agent asks to type in the window; then one prompt appears. For a script: a `keypress` on the frame of another client is refused, where today it goes through. tmax-use sends its keys as one `keypress` call per key, with no frame, to daemons that have no window (`tmax-use/src/frame.ts:101-106`; `tmax-use/src/client.ts:243-253`), which step 12 leaves as they are. For the tests: new tests for each rule of this part; `test/unit/server-frame-sync.test.ts` changes with step 14.


## 5. The migration, in steps that keep today's behaviour for a human

A human keeps `tmax`, `tmax file`, `tmax -w NAME` and `tmax --daemon` as they are in every step. The steps that change what a command prints or returns name it.

**How an agent is told about a change in the calls.** Three ways, for every step that changes a call:

1. A version of the calls. `protocolVersion` is in `status` and in the answer of `connect-frame` (`server.ts:791`, `:1232`). A new call and a new field do not change the version: an old editor answers `-32601` for a call it does not know, and an old client ignores a field. The version goes from 2 to 3 when the error kinds land, and `server-identity` carries it too. A client that gets an answer with another version says so.
2. A line in the manual. `docs/tmax/tmax.texinfo` has a node on the daemon and the client (`:275`) and a list of the commands (`:318-369`). The list has no `--frames`, no `--key`, no `--capture` and no `--json` today. Each step adds its command and its exit codes there.
3. The playbooks of tmax-use. `tmax-use/README.md` and `tmax-use/playbooks/README.md` say which verbs and which exit codes the harness can count on.

| Step | What changes | Proof that nothing changed for a user | Proof for the change | How an agent is told |
|---|---|---|---|---|
| 1. The identity | The record (§4.2). `server-identity` and `status` gain fields. The lock file gains `mode` and `build`. The build writes the commit | `cli-launcher.test.ts` and `server-daemon.test.ts` pass unchanged. `stop-sequence-deps.test.ts` passes: the stop sequence reads two fields and ignores the rest (`stop-sequence.ts:171-176`) | new tests, seen to fail first: the record in `server-identity`, in `status`, in the lock file; `build` is `unknown` when the commit cannot be read | the manual: the answer of `server-identity`. No version change |
| 2. `--editors` | The list command (§4.2). Read-only | `server-sweep.test.ts` and `sweep-reap-escalation.test.ts` pass unchanged: `--sweep` does not change in this step | new tests, seen to fail first: a second editor started by the test is listed and marked; a stand-in socket that refuses is `no answer`; nothing is removed | the manual: the command. `tmax --help`. No version change |
| 3. The errors | The kinds on the wire, the exit codes, the identity line, the request id as a counter (§4.4). `protocolVersion` 3 | `tmax file` is untouched: the terminal client has its own exit paths | `server-rpc-router.test.ts` and the tests of the client, changed with the step; each pins a kind and a code | the version, the manual (a table of exit codes), the two READMEs of tmax-use |
| 4. No start by accident | `-e`, `--test`, `--workspaces`, `--workspace-kill` do not start an editor; `--start` does. The two capture flags get the message and the code (§4.1) | the tests of the launcher for `tmax`, `tmax file`, `-w` and `--daemon` pass unchanged | new tests: each command with no editor exits 2 and names the socket; with `--start` it starts one and prints the line | the manual: the commands. The message itself says what to do. No version change |
| 5. The rows of `--stop` | Each row names the pid and the socket (§4.1). After #380 | the terminal user has no `--stop` path that changes: the rows are the same with the identity added | `stop-sequence.test.ts` and `stop-sequence-deps.test.ts`, changed with the step | the manual. No version change |
| 6. The rules of `--sweep` | `--sweep` takes the first two rules of the `--editors` table (§4.2). After #380: a sweep never removes a socket file that a holder has | a dry run lists the same editors, with other classes where the old class was wrong | `server-sweep.test.ts` and `sweep-reap-escalation.test.ts`, changed with the step | the manual: the classes |
| 7. `wait`, `--capture --frame`, the receipt | The call `wait`; `--frame` honoured by `--capture`; `transientRevision` in the answer of `insert` (§4.4) | the calls of today keep their answers when they name no frame, with one exception on purpose: the answer of `insert` gains one field, which the client prints (`client/cli.ts:465-471`). `--capture --frame ID` is a new form of the command, and its answer is that of the frame named | new tests for `wait`: met at once, met after a key, not met in time; `--frame ID --capture` gives the frame's size | the manual: the call and the commands. No version change: the call is new |
| 8. The local frame, and the gap in stopping | The first window gets a frame marked `local`. The quit signal from a headless call, by `eval` or by `keypress`, is refused on a one-process editor without `force` (§4.5). Decided: Question 21 (a) | `tmax file` opens the same window, and its keys still go directly to the editor (`main.ts:235-243`). After a call of another frame, the window shows the buffer and the cursor of the human, where today it shows those of that frame. The tests that count the frames of the one-process mode change, on purpose | new tests, seen to fail first: a headless `(editor-quit)` and a headless key that quits are both refused on a one-process editor without `force`; a key from a frame still quits; the local frame shows the buffer and the cursor of the window; after a `keypress` of another frame, the state of the editor holds the view of the local frame | the version, when the refusal lands: an old script that stopped a one-process editor with `(editor-quit)` or with a key gets an error |
| 9. The buffer | The `*daemon*` buffer shows the record and the list (§4.2). This is #389 | the window has one more buffer | the tests #389 names | the manual: the buffer |
| 10. The budget, level 1 | `tmaxclient --budget MS`: the client stops waiting and exits with the code of `timeout` (§4.6). Nothing changes on the wire | `tmax file` is untouched: the terminal client has no budget | new tests, seen to fail first: a slow evaluation with a budget ends the command in time, with the line and the exit code 5 | the manual, the two READMEs of tmax-use. No version change |
| 11. The observer role | The `hello` line with a role; the server refuses, before the router and before `connect-frame`, a call that is not on the list of the role (§4.7); `tmaxclient --observer` | a connection without `hello` is a full client, as today | new tests, seen to fail first: every call of the "may not" column is refused, `connect-frame` included; a connection without `hello` behaves as before | the manual: the role. No version change |
| 12. The scratch context | A headless call gets the scratch context, except `open`. `context: "active-window"` names the window on purpose. A headless `keypress` is refused when a window is attached (§4.8) | the typing of the user is not touched: with an editor answering it is a `keypress` with a frame; in the one-process mode it goes directly to the editor (`main.ts:235-243`). `tmax file` with an editor running still opens the file in the new window | `server-frame-sync.test.ts` changes with the step. New tests, seen to fail first: `tmax file` with an editor running opens the file in the new window; a headless evaluation that switches the buffer leaves the buffer of the window; a call with `context: "active-window"` reaches the window; with no window attached, a headless key goes to the editor as before | the manual: the table of §4.8. The version: the refusal of the headless `keypress` |

| 13. The frame belongs to its client | A `keypress` on the frame of another connection is refused with `refused`, unless the human gave the permission (§4.9) | a human types in a window: a `keypress` on a frame of its own connection. Nothing changes for it. A script that typed into the window of a human gets `refused` from now on | new tests, seen to fail first: a second connection's `keypress` on the frame is refused; the owner's is not; `render-state` and `capture` on the frame of another connection still answer | the version: a call that went through is refused. The manual: the rule |
| 14. Two frames in one buffer see each other's edits | The server looks the buffer of a frame up by name each time it builds the state of the frame (§4.9) | nothing changes for a human: the window shows the buffer it is on | new tests, seen to fail first: an edit through one frame is in the state of a second frame on the same buffer, before the second frame types. The time between an edit and its appearance in the other window is measured and recorded | the manual |
| 15. The permission, and what the human sees | `agent-allow` and `agent-revoke` in the window; `request-frame` for the agent, a pending request with an id; `AGENT` in the status line; the indicator "agent" in every window on the buffer; the lines of the last edit marked; the message after a save in the other windows; one selection per frame; `client-drop`; the kind of a client in `connect-frame`; the note of the last edit on each buffer; the lines in the `*daemon*` buffer (§4.9) | nothing changes for a human until an agent asks: then one prompt is in the status line | new tests, seen to fail first: the prompt appears in the window asked for and in no other, and the answer resolves that one call; `y` gives the permission and a `keypress` goes through; any key of the human takes the permission back at once, and so does `agent-revoke`; the status line of a second window on the buffer says that an agent is active and, after a save, that the buffer was saved; the lines of the last edit of an agent are marked for a moment in a window that shows the buffer; a client that says in `connect-frame` that it is an agent makes the indicator appear in the other windows on the buffer when it edits, and a client that does not say so makes neither appear; a selection in one frame is not the selection of another; `client-drop` from a frame the caller owns closes the connection of the agent, and from another frame is refused; the `*daemon*` buffer has the lines | the version (the calls are new), the manual |

Steps 1 and 2 come first because every other step uses the record. Steps 5 and 6 wait for #380. Step 4 is the one that changes what a command does for a human too: Question 1. Steps 10 to 12 come from the three gaps the user added. Steps 13 to 15 come from the window policy (§4.9).

Three pieces are named in §4.6 and §4.7 and are not steps: level 2 and level 3 of the budget, and an evaluation without side effects on a copy of the state. Each is work of its own, and each waits for its question: Question 9 and Question 11.

## 6. Risks, measures of done, questions, out of scope, not checked

### 6.1 Risks

| # | What can break | The check that catches it |
|---|---|---|
| 1 | A user who runs `tmax -e` with no editor gets an error where an editor used to start | Question 1. The message names `--start` |
| 2 | A script that reads the error output as its output gets the line of the identity in it | The line is on the error output only. The tests of each command check the standard output alone |
| 3 | `protocolVersion` 3 refuses an old client | The check is off today (`rpc/types.ts:57`) and stays off until the old clients are gone. A test with a client of version 2 and an editor of version 3 |
| 4 | `wait` holds a connection of the server | One timer per `wait`, removed when the connection closes (`server.ts:1284-1292`). A test that closes a connection during a `wait` |
| 4b | The answer of a `wait` that ran out of time comes late, because the thread was blocked | Said in §4.4. The client's `--budget` is the limit an agent can count on |
| 5 | The sweep keeps a socket file that is stale | The classes of #380. A test with a lock file whose pid is gone |
| 6 | The local frame breaks the first window of the one-process mode | The tests of the embedded editor (`tmax-use/src/embedded-instance.ts`) and the tests of `main.ts` |
| 7 | A test run touches the default socket again | The guards of #380 |
| 7b | A script that typed into the window of a human is refused at step 13 | The refusal names `request-frame`. The headed steps of the playbooks are run before and after |
| 7c | Step 14 makes a window show an edit of another side at its next poll, and a poll costs | The time of a poll is measured in the step. The repaint stays on a change (`client/tui-client.ts:263-269`) |
| 8 | A script that sent headless keys to a window gets `no-frame` at step 12 | The refusal names `context: "active-window"`. The two headed steps of the playbooks are run before and after |
| 9 | Level 2 of the budget is a change of the evaluator | The broad regression of the editor that `docs/learnings.md` asks for with every change of the evaluator |
| 10 | An agent counts the observer role as a boundary | It is not one (§4.7). Question 12 |
| 10c | An agent asks again and again for the window of a human, and the prompt comes back each time (§4.9) | Every ask is a line in the `*daemon*` buffer, and the prompt says who asks. A rule for the number of asks is not decided; it is not in this RFC |
| 10b | The check of the role is put in the router only, and `connect-frame` slips past it | §4.7 puts the check where each line is handled. The test of step 11 sends `connect-frame` on an observer connection |
| 11 | The build writes a wrong commit | `tmax --version` prints the commit; a test compares it with `git` in a source tree |

### 6.2 Measures of done

| # | Measure |
|---|---|
| 1 | No one-shot command starts an editor without `--start`. A search of `cli/launcher.ts` finds `ensureDaemon` called from two paths only: `--start`, and `-w NAME`, which keeps its start of today (§4.1) |
| 2 | Every error of a one-shot command names the socket and the pid, or says that none answers |
| 3 | `tmax --editors --json` lists every editor that has a lock file, with the record of §4.2 |
| 4 | A `wait` call exists, with tests for met at once, met later, and not met |
| 5 | Nine exit codes for the one-shot commands, 0 to 8, in a table of the manual |
| 6 | The `data.kind` is on every `-32010` and `-32603` answer; the client gives `invalid-params` to every `-32602` answer and to a `-32600` answer without `data` |
| 7 | The manual lists `--frames`, `--key`, `--keys`, `--capture`, `--json`, `--editors` and `wait` |
| 8 | #380 is landed, with its grade |
| 9 | `tmaxclient --budget` exists, with a test. `budgetMs` on the wire and `cancel` exist when levels 2 and 3 land (Question 9) |
| 10 | An observer connection gets `refused` for every call of the "may not" column of §4.7, with a test per call |
| 11 | The table of contexts of §4.8 is in the manual, with a test per row |
| 12 | A `keypress` on the frame of another connection is refused, with a test |
| 13 | Two frames on one buffer: an edit through one is in the state of the other before the other types, with a test |
| 14 | The permission to type in a window of a human: given, asked, taken back, each with a test |
| 15 | Any key of the human in the window takes the permission back at once, with a test |
| 16 | One visual selection for each frame, with a test |
| 17 | After a save, the status line of every other window on the buffer says that the buffer was saved, with a test |
| 18 | In the one-process mode, after a `keypress` of another frame, the window of the human shows its own buffer and cursor, with a test |
| 19 | The tests of §5 pass, and the full unit suite has the failures known on `main` and no other |

### 6.3 Out of scope

- The verbs of panes and tabs (#365): they wait for the model of tabs (#363).
- The fix of the exit status of a terminal (#351): it has its own issue.
- Named daemons (SPEC-043). #389 records that one buffer replaced the `*daemons*` buffer.
- The three old tests of `tmax-use/instance.test.ts` that fail on `main`.
- The three decisions #380 leaves open (§4.3). They belong to #380.
- Level 2 and level 3 of the budget (§4.6): a change of the evaluator and of `shell-command`.
- An evaluation without side effects on a copy of the state (§4.7).
- An agent getting a frame of its own by default, as a feature of its own. The user has not decided that. §4.9 gives a frame an owner; it does not make a frame for a client that has none.
- The sockets of other users and the permissions of the socket file. I did not read how the file is protected.

### 6.4 Questions for the user

Question 1 to Question 13 are open, except Question 5, which the decision on Question 21 covers. Question 14 to Question 21 are decided: §6.4b.

**Question 1. `tmax -e`, `--test`, `--workspaces`, `--workspace-kill` with no editor running.** (`--capture` already fails there; for it only the message changes.)

- (a) They fail with the message of §4.1, and `--start` starts an editor.
- (b) They keep starting an editor, and print one line that names the editor they started.
- (c) They fail, and there is no `--start`: an editor is started by `tmax`, `tmax --daemon` or `tmax file` only.

**Question 2. Where the identity shows in an answer.**

- (a) In `server-identity`, `status`, `--editors`, the error messages and one line on the error output of every one-shot command.
- (b) The same, and a `server` field in every answer on the wire.
- (c) In `server-identity`, `status` and `--editors` only.

**Question 3. The exit codes.**

- (a) The nine of §4.4, for every one-shot command. `tmax --test` keeps its three.
- (b) The codes 0 and 1 of today, and the kind in `--json` only.

**Question 4. `--sweep` and `--editors`.**

- (a) Both stay. `--editors` lists; `--sweep` lists and reaps, with the rules of §4.2.
- (b) `--sweep` reaps only and prints a summary; `--editors` is the list.

**Question 5. The first window of the one-process editor.** Covered by the decision on Question 21 (§6.4b): it is no longer open.

- (a) It gets a frame marked `local`, and `frames` lists it.
- (b) It stays without a frame. An agent sends keys without a `frameId` to reach it.

**Question 6. The version of the wire.**

- (a) `protocolVersion` goes from 2 to 3 when the error kinds land, and the check stays off.
- (b) The version stays 2: every change is additive, and a client tells the kinds by their presence.

**Question 7. #380.**

- (a) #380 lands first, as its own change after one more grading round. RFC-047 builds on it.
- (b) The undecided points of #380 are decided here, and the two are implemented together.

**Question 8. The build in the identity.**

- (a) The commit and a `dirty` flag, written into the binary by the build.
- (b) The version of `package.json` only.

**Question 9. The time budget.**

- (a) Level 1 lands as step 10: the client's `--budget`. Levels 2 and 3, which bring `budgetMs` on the wire and `cancel`, are work of their own.
- (b) Nothing lands before level 2 exists, so that a budget always means that the evaluation was stopped.
- (c) As (a), and a call from a connection without a frame has a budget by default, of 30 seconds.

**Question 10. What a cancel leaves behind.**

- (a) Nothing is undone: what the call wrote before the cancel stays written.
- (b) Later: a call with a budget takes a checkpoint first, and a cancel offers to revert to it.

**Question 11. Evaluation on a read-only connection.**

- (a) None. The queries and `capture` cover the state and the screen.
- (b) A list of functions that are allowed, by name.
- (c) The evaluation runs on a copy of the state, and the copy is thrown away.

**Question 12. How the daemon knows a read-only connection.**

- (a) The client declares the role when it attaches. A fence against accidents.
- (b) The editor grants the role with a token, as it grants a permission request.
- (c) A second socket with other permissions, for read-only connections.

**Question 13. The context of a call that names no frame.**

- (a) The scratch context when a window is attached; the editor's own state when no window is attached.
- (b) Today's rule stays: the window that was active. The scratch context is an option.
- (c) Always the scratch context.

### 6.4b Decisions on Questions 14 to 21

The user answered these eight questions on 2026-11-29, each through a question with options. The options are kept, so that the letter of the decision can be read. They are also in "Decisions of the user" at the top.

**Question 14. Undo when two sides write in one buffer.** Decided: (a).

- (a) One history for the buffer, as today: an undo by one side undoes the last edit, whoever made it.
- (b) One history for each side: an undo by the human undoes only the edits of the human.
- (c) One history, and the status line says whose edit was undone.

**Question 15. A region being edited by an agent.** Decided: (a).

- (a) One visual selection for each frame: the selection of the agent is not the selection of the human.
- (b) One selection for the editor, as today.

**Question 16. How the human takes the window back.** Decided: (c).

- (a) A command in the window, `agent-revoke`.
- (b) Any key of the human in that window takes the permission back.
- (c) Both.

**Question 17. How the human sees the agent in the buffer.** Decided: (b), for its two points: the status line says that an agent is active in the buffer, and the lines of the last edit are marked. `AGENT`, which option (a) adds for the window an agent types in, is part (3) of the design and not part of the decision.

- (a) The status line says that an agent is active in the buffer, and `AGENT` when it types in this window.
- (b) As (a), and the lines of the last edit of the agent are marked for a moment.
- (c) As (b), and a second cursor in the window, drawn weaker. This is new work in the rendering. Not decided; it stays out.

**Question 18. How many agents may work in one buffer.** Decided: (a).

- (a) No limit.
- (b) One agent for each buffer.
- (c) A number the human sets.

**Question 19. Stopping an agent from a window.** Decided: (b).

- (a) The human takes the permission back, and nothing more.
- (b) The human can also close the connection of the agent, with a call from a frame the human owns.

**Question 20. A save by one side while the other types.** Decided: (b).

- (a) As today: the save writes the text of both sides at that moment, and the other window is not told.
- (b) As (a), and the status line of every other window on the buffer says that the buffer was saved.

**Question 21. The one-process mode.** Decided: (a). It also covers Question 5.

- (a) The window of the human becomes the local frame of step 8, so that an agent can work with the human there too.
- (b) Agents and humans work together in the daemon mode only; in the one-process mode an agent has no frame on the buffer of the human.

### 6.5 What I did not check

- I ran no test, no editor and no command of the launcher. Every incident in §3 is read from the code and from the issues, not reproduced.
- I did not measure what a long evaluation does to the typing of a user (§4.6). It comes from reading the evaluator and `shell-command`.
- I did not trace where the interpreter of the editor switches `shell-command` on (§4.7).
- I did not read the two headed steps of the playbooks (§4.8).
- I did not open two windows on one buffer to see whether an edit made in one appears in the other (§4.9). What §4.9 says of it comes from reading the server, the buffer and the client.
- I did not read how the terminal client draws a marked line (§4.9). A second cursor is not decided and stays out.
- §4.9 and its steps had three review rounds of their own after the tenth round (§7). The decisions on Question 14 to 21 were in the text for the last two of the three.
- I did not find which path removed the default socket on 2026-11-28. Neither did #380.
- I did not find which case made `--sweep` list a live editor as `stale-recycled`. The code gives two ways there (§3.2).
- I did not read the branch `issue-380` beyond its list of commits, the files it changes, SPEC-339 and the comment on the issue. I did not read its ADR.
- I did not chase the observation that each `tmax -e` may see its own session. §3.6 gives a candidate from the code.
- I did not read how the socket file is protected, or who else on the machine can open it.
- I did not read the handlers of the workspaces, line by line. Their row in §2.8 rests on the guards of the router.
- I did not read `test/unit/cli-launcher.test.ts`. The order says which tests change with step 4; the file decides.
- I did not read `tmax-use/src/client.ts` and `capture.ts` line by line. What I say of tmax-use comes from `instance.ts`, `frame.ts`, `runner.ts`, `playbook.ts`, `embedded-instance.ts` and a count over the playbooks.
- The lines of `main.ts` come from the ranges I read: `:40-70`, `:200-232`, `:258-275`.

## 7. Review record

2026-11-29

Reviewed by: codex (`codex exec --sandbox read-only`, round 1, on commit `c1f67378`)

The prompt gave a reading plan of 62 numbered claims, each with its file and its lines. The reviewer fully checked 57 of them. It did not check four (C13, C14, D2, F6) and checked one in part (C11). It searched for a call or a flag the RFC missed, for a place where the design breaks the start of the editor, and for a claim about the branch of #380 that the diff contradicts. It ran no test.

Grade of round 1: 6/10.

| # | Finding of round 1 | Severity | What changed |
|---|---|---|---|
| 1 | The first measure of done would end the automatic start of `tmax -w NAME`, which §4.1 promises to keep. | high | Fixed. The measure names the two paths that may start an editor: `--start` and `-w NAME`. |
| 2 | The RFC overstated #380: without `lsof`, a lock that is missing or names a dead pid does not keep the file. | high | Fixed in §4.3, with the limit of the branch. |
| 3 | The RFC said `--capture` starts an editor when none answers. It is a diagnostic flag and never starts one. | medium | Fixed in §2.2, §3.1, §3.5 and §4.1. Four commands start an editor, not five. The lead's list named `--capture` too. |
| 4 | The candidate for "each `tmax -e` sees its own session" said that a call without a `frameId` copies nothing. It copies the active frame. | medium | Fixed in §3.6. |
| 5 | Five claims were not checked, and one only in part. | — | They are the first claims of the plan of round 2, which checked all of them. |

Changed in the same revision, from the reviewer's notes on claims it marked as confirmed with a qualification: `status` has the mode of the editor and not the mode of the server; a `frameId` that names no frame gives no frame; a call with a workspace override writes back to every frame; the sweep collects the files that end in `.lock`.

Reviewed by: codex (round 2, on commit `6cc2def9`)

The plan had 74 numbered claims: the 62 of round 1 and 12 on the text that changed. The reviewer reported every claim as checked. It said that some of its batched file output was truncated, so that its confirmations of the claims of round 1 also rest on the record of round 1. It ran no test.

Grade of round 2: 7/10.

| # | Finding of round 2 | Severity | What changed |
|---|---|---|---|
| 1 | Level 1 of the budget promised an answer from the daemon while the thread is blocked. No timer fires and no message is read then. The design could not work. | high | Fixed with another design in §4.6. Level 1 is the client's own `--budget`: it needs nothing from the daemon. A budget answered by the daemon and a cancel come with level 2, and each says what it cannot do. |
| 2 | The record above counted the claims of round 1 wrong. | low | Fixed: 62 claims, 57 fully checked. |

Also changed: the list of the ways an agent reads a diagnostic names `--backtrace`.

Reviewed by: codex (round 3, on commit `90fb7b7a`)

The plan had 35 claims on §4.6, §4.8, the text that changed after round 2, the claims rounds 1 and 2 marked wrong or confirmed with a qualification, and the counts of the RFC. The reviewer checked all of them. It reread in separate commands one combined output that was truncated. It ran no test.

Grade of round 3: 6/10.

| # | Finding of round 3 | Severity | What changed |
|---|---|---|---|
| 1 | The scratch context would break `tmax file` with an editor running: the file is opened on one connection and the window attaches on another. | high | Fixed. `open` is the exception and keeps its context of today, with the reason (§4.8). Step 12 has a test for `tmax file`. |
| 2 | A check of the role in the router alone would miss `connect-frame`, which does not go through the router and makes a frame. | high | Fixed. The check is made where each line is handled (§4.7). Step 11 tests `connect-frame`. |
| 3 | The RFC said the requests of one connection always run one after the other. A later chunk is handled while an earlier line waits. | medium | Fixed in §2.3, §4.6 and the levels of the budget. |
| 4 | §4.8 said too much: `render-state` with no frame reads the editor and does not fall back to the active frame; a workspace override changes what is copied. | medium | Fixed in §3.6 and §4.8, with two more rows. |
| 5 | The answer of a `wait` that ran out of time can come late when the thread is blocked, and §4.4 did not say so. | medium | Fixed in §4.4 and in the risks. |

Reviewed by: codex (round 4, on commit `546f906f`)

The plan had 23 claims on the code and on the text that changed after round 3. The reviewer confirmed 22. The one it marked wrong was a count in the plan itself: the plan said 12 rows of risks, and the RFC has 13, which the RFC never states. The reviewer did not read three ranges of the RFC in full in this round (lines 118 to 290, 326 to 402, and 704 to 720). It ran no test.

Grade of round 4: 7/10.

| # | Finding of round 4 | Severity | What changed |
|---|---|---|---|
| 1 | The guard on `(editor-quit)` by `eval` left another way of stopping from outside: a key that quits, sent by `keypress`. | high | Fixed. The guard covers the quit signal from both headless paths (§4.5, step 8). A key from a frame is not touched. |
| 2 | The table of contexts said `query` reads the active frame. It reads the editor's own state unless the frame is in another workspace. | medium | Fixed in §4.8, with a row for it. |
| 3 | A count in the plan of the round was wrong. | low | Not a defect of the RFC. Recorded here. |

Reviewed by: codex (round 5, on commit `9b9066f6`)

The plan had 51 claims on the text that changed after round 4, on §2.4 to §3, on §4.1 to §4.3, and on §6. The reviewer confirmed 49, marked one wrong (a wording of the plan, not of the RFC) and one as not checked: it did not read the whole RFC in one pass, so it could not say that no sentence attributes a decision to the user. It ran no test.

Grade of round 5: 7/10.

| # | Finding of round 5 | Severity | What changed |
|---|---|---|---|
| 1 | The RFC said the sweep looks at the default socket only. The class `canonical-live` does; the scan of the lock files also finds the locks of private sockets. | medium | Fixed in §2.5, §3.2 and the table of `--editors`. |
| 2 | The table of the places that remove a socket file did not say that it leaves out the general file operations. | medium | Fixed in §3.3 and in the summary: the table is about the lifecycle of the daemon. |
| 3 | The RFC said the script of the socket lifecycle starts its daemon on a socket of its own. It uses the default socket when `TMAX_SOCKET` is not set. | low | Fixed in §4.1. |
| 4 | Two proposals did not name their question: the list of `--sweep` and `--editors`, and `build`. | low | Fixed: both name their question. |

Reviewed by: codex (round 6, on commit `fbbbd6bd`)

This round read the whole RFC in chunks that were not truncated, and made three searches in it: a sentence that credits the user with a decision, the reference to each question from the body, and a contradiction between two statements. It then checked nine claims on the text that changed after round 5. It ran no test.

Grade of round 6: 7/10.

| # | Finding of round 6 | Severity | What changed |
|---|---|---|---|
| 1 | The correction of round 5 went too far: a lock file is found only in the scanned tree, and an editor on a private socket whose command line matches is a live candidate. | medium | Fixed in §2.5, §3.2 and the table of `--editors`. |
| 2 | A width that is not a number gets `-32602` from the router, not the error of the handler. | low | Fixed in the table of the calls. |
| 3 | Question 12 was not referred to from the body. | low | Fixed in §4.7. |
| 4 | Four counts did not agree: the summary said four problems and the table has seven; the summary said two open decisions of #380 and §4.3 has three; the exit codes were called six, eight and nine in three places. | low | All four are one number now: seven problems, three decisions, nine codes of which eight are failures. |

Reviewed by: codex (round 7, on commit `db78ae9b`)

This round read the whole RFC in chunks that were not truncated and made the three searches. It checked eight claims on the text that changed after round 6.

Grade of round 7: 7/10.

| # | Finding of round 7 | Severity | What changed |
|---|---|---|---|
| 1 | Two places still said that an editor whose command line does not match falls in a stale class, without the two conditions. | medium | Fixed in §3.2 and the table of `--editors`: it must also not hold the default socket, and its lock file must be in the scanned tree. |
| 2 | The table of the launcher said that `tmax` and `tmax file` behave the same when an editor answers. A bare `tmax` attaches a window only when the file of the last workspace holds a name; without one it starts a second one-process editor. | medium | Fixed: two rows. The second case is also a sixth mechanism of §3.1: a second editor that does not get the socket and says nothing. |
| 3 | Step 8 said that the typing of the user is a `keypress` with a frame. In the one-process mode the window runs directly against the editor. | medium | Fixed in §4.5, §4.8 and steps 8 and 12. The local frame is a view that follows the editor; no key of the user is rerouted. |
| 4 | §3.4 said `--sweep` lists the editors. It lists some of them. | low | Fixed. |
| 5 | The status line said the user asked for nothing more, and a later paragraph names a second request. | low | Fixed: the status line names both requests. |
| 6 | §6.5 said three cases where §3.2 says two ways. | low | Fixed. |

Reviewed by: codex (round 8, on commit `1976d548`)

This round read the whole RFC in chunks that were not truncated, made the three searches, checked ten claims on the text that changed after round 7, and read the code of twelve claims of earlier rounds again.

Grade of round 8: 6/10.

| # | Finding of round 8 | Severity | What changed |
|---|---|---|---|
| 1 | The error kinds promised an exit code for a wrong parameter, but the rule put a kind only on two codes. The router makes the answer of a wrong parameter itself. | medium | Fixed in §4.4 and measure 6: the client reads two kinds from the code, `invalid-params` and `protocol-mismatch`. |
| 2 | The RFC said the one-process editor binds the socket, and that a second editor never gets it. The first can go on without a socket, and the second takes the socket file when the first does not answer in 500 ms. | medium | Fixed in §2.2 and M6. |
| 3 | The sweep does not ask who holds the default socket: it asks `lsof`. Where `lsof` is missing, a holder is not named. | medium | Fixed in §3.2 and the table of `--editors`. |
| 4 | `wait` had two default contexts: the editor's state in §4.4, the scratch context in §4.8. | medium | Fixed: §4.4 refers to §4.8. |
| 5 | The list of places that can hit a live editor left out the sweep, which §3.2 says can. | low | Fixed. |
| 6 | One sentence on a private socket read as unconditional. | low | Fixed. |
| 7 | The table of the calls did not say that a wrong parameter gets `-32602` first. | low | Fixed, and the `-32010` row names the exception of the router's own error type. |

Reviewed by: codex (round 9, on commit `074d4e80`)

This round read the whole RFC in chunks that were not truncated, made the three searches, checked twelve claims on the text that changed after round 8, and read the code of eight claims of earlier rounds again. It counted the rows of every table that the RFC sums up with a number, and found each count right.

Grade of round 9: 6/10.

| # | Finding of round 9 | Severity | What changed |
|---|---|---|---|
| 1 | `wait` and the reads still had two default contexts. | medium | Fixed: §4.8 says for each of `query`, `capture`, `render-state` and `wait` that the context is the scratch one when a window is attached and the editor's own state when none is. |
| 2 | The error mapping made every `-32600` a mismatch of the protocol version, and said that these answers carry no kind. The router already writes the kind for a mismatch, and uses `-32600` also for a request that is not JSON-RPC 2.0. | medium | Fixed in §4.4 and measure 6. |
| 3 | One sentence on the stale class left out the condition that `lsof` does not name the editor. | medium | Fixed in §3.2. |
| 4 | The row R2 did not say that the removal can fail. | low | Fixed. |
| 5 | §2.3 said three places remove a socket file; one of them removes a lock file. | low | Fixed. |
| 6 | Step 7 said that the calls of today keep their answers, and gave `--capture` a frame. | low | Fixed: the claim holds for a call that names no frame. |

Reviewed by: codex (round 10, on commit `ae5bdd9f`)

This round read the whole RFC in chunks that were not truncated, made the three searches, checked twelve claims on the text that changed after round 9, and read the code of eight claims of earlier rounds again.

Grade of round 10: 6/10.

| # | Finding of round 10 | Severity | What changed |
|---|---|---|---|
| 1 | The proposed contexts were still not one rule: an edit had the scratch context and a read had the editor's state when no window was attached. | medium | Fixed: the second table of §4.8 states one rule for the whole proposed column. |
| 2 | The kind of a mismatch is written `protocol_mismatch` on the wire, and the RFC names it with a hyphen, without saying how one becomes the other. | medium | Fixed in §4.4. |
| 3 | The RFC said a `frameId` that names no frame acts as if none were named. Two calls answer an error; the others act on the editor, which is not the active frame. | medium | Fixed in both tables of §4.8. |
| 4 | The `render-state` row had no context for the case without a window. | low | Fixed. |
| 5 | Step 7 adds a field to the answer of `insert`, which the client prints. | low | Fixed: the exception is named. |
| 6 | `connect-frame` does not get the `clientId` of the connection. | low | Fixed in §2.4. |

Ten rounds were allowed. The grade did not reach 9. After round 10 the RFC received one more part, §4.9, and its steps and questions. The user then allowed three more rounds on that part alone. They follow.

### The three rounds on §4.9, steps 13 to 15 and Question 14 to 21

2026-11-29

Reviewed by: codex (round 11, on commit `55e18de8`)

The plan was for this part alone: 43 claims, each with its file and its lines, and three open searches. It ran no test.

Grade of round 11: 7/10.

| # | Finding of round 11 | Severity | What changed |
|---|---|---|---|
| 1 | The RFC said a headless call writes its state into every frame. With a window attached, a call that names no frame writes into the window that was active. | medium | Fixed in §4.9, in three places. |
| 2 | The local frame was described as a view that follows the editor, and relied on to keep the cursor of the human apart. A view alone cannot do that. | medium | Fixed in §4.5, §4.9 and step 8: when a call of another frame ends, the server puts the view of the local frame back into the editor. |
| 3 | The ask of an agent (`request-frame`) had no described path from the prompt in the window to the call that asked. | medium | Fixed in §4.9 and step 15: the call waits, as `confirmation/mediate` waits, under an id that the answer resolves. |
| 4 | The RFC said tmax-use sends its keys through `tmaxclient --keys`. It sends one `keypress` call per key. | low | Fixed in §1 and §4.9. |
| 5 | One line citation of the plan was wrong; the RFC does not carry it. | — | Nothing to change. |

The reviewer did not check the claim that one edit is one step: it did not trace every edit path. The RFC now says only what the code shows for `insert`, and says so in §6.5.

After round 11, the user answered Question 14 to Question 21. The answers are in the text from the next commit on, and rounds 12 and 13 reviewed them.

Reviewed by: codex (round 12, on commit `9129a0e1`)

The plan was for this part alone, with the decisions in the text: 46 claims and three open searches. A decision of the user cannot be checked against the code; the plan checked that each decision is written the same way in every place, and that what the RFC says of the code is right. It ran no test.

Grade of round 12: 6/10.

| # | Finding of round 12 | Severity | What changed |
|---|---|---|---|
| 1 | The RFC wrote "one history for the buffer, as today". The code keeps one history for the whole editor, not for each buffer. | medium | Fixed in the table of decisions and in §4.9 (5): the rule is the one the user chose; the difference in the words is said; a history for each buffer is not proposed. |
| 2 | Two rows disagreed on a call that names another workspace: one kept its effect on every frame, the other said step 12 ends it. | medium | Fixed: the effect on every frame stays as today. Step 12 ends the other effect, a call that names no frame writing into the window that was active. The row of the cursor now lists three effects and says which step ends which. |
| 3 | The decision on Question 17 was written as including `AGENT` in a window an agent types in. That is not in what the user decided. | medium | Fixed in the table of decisions, in §6.4b and in §4.9 (4): `AGENT` is part (3) of the design, not part of the decision. |
| 4 | One row left out the case without a window. | low | Fixed. |
| 5 | Step 15 named the marked lines and had no test for them. | low | Fixed. |
| 6 | A count in the plan was wrong; the RFC states no such count. | — | Nothing to change. |

Reviewed by: codex (round 13, on commit `9e48a3f0`)

The plan was the same as that of round 12, on the corrected text. The reviewer confirmed all 46 claims. Its three open searches found two defects. It ran no test.

Grade of round 13: 8/10.

| # | Finding of round 13 | Severity | What changed |
|---|---|---|---|
| 1 | The decided indicator and the decided marked lines need a way to know that a client is an agent and who made an edit. The RFC named the outcomes and not the path. | medium | Fixed in §4.9 (4) and step 15: a client declares its kind in `connect-frame`; the server notes on each buffer which client changed which lines. Both are named as new. |
| 2 | One sentence said a window shows another's edit only after it typed, and left out the case of a call that writes into every frame. | low | Fixed. |

The three grades of these rounds are 7, 6 and 8 of 10. The grade did not reach 9. The two defects of round 13 were fixed after it and were not reviewed again.