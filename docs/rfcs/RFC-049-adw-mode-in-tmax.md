# RFC-049: The Agent Development Workflow as a mode inside tmax

**Status:** Proposed 2026-11-29. Not approved. No implementation before the user decides. The user asked for this RFC and said that its "big thing" is more observability in a light and dynamic TUI. Nothing else is decided. The questions in §8.4 are open.

**Related:** RFC-048 (the pipeline as a program: proposed and not approved; on `main`), [RFC-050](RFC-050-adw-mode-open-parts.md) (the parts taken out of this RFC on 2026-11-30), [RFC-047](RFC-047-daemon-as-agent-control-surface.md) (§4.9, the window policy; its calls), [RFC-042](RFC-042-agent-aware-workspaces.md) (layout tabs: decided, not built), [RFC-046](RFC-046-fikra-shared-machinery-modules.md), [RFC-020](RFC-020-adw-observability.md) (observability of the pipeline in tmux), [RFC-017](RFC-017-agent-activity-log.md), `adws/README.md`, #329 (a file-watching primitive: open, blocked), #365 (control verbs), #351 (exit status of a terminal), ADR-0094, ADR-0106

Every line number is from this worktree, at `b501b897`. Paths without a directory are under `src/`. A path under `tmax.wt-*` is a sibling worktree, read only.

## Words of the user

Three things, all of 2026-11-29, as the order gives them.

1. "so technically, the adw could later be a mode/workflow in tmax if there are adws for other projects". adw means Agent Development Workflow.
2. "create the tmax adw rfc now. The big thing is something like that would give more observability in a light and dynamic TUI".
3. Standing decisions that hold: tmax stays without dependencies; PureScript is for the adws only (RFC-048); all editor logic lives in T-Lisp and TypeScript provides primitives only (`src/editor/CLAUDE.md`, `src/tlisp/CLAUDE.md`).

"Light" and "dynamic" are the words of the user. §5 says what each can mean and asks which is the goal. This RFC does not say that the user chose a reading.

## 0. Summary

Today the user watches the work of several agents through messages. The state of a run is in files, in a different folder per tab, and in no one place that updates itself (§2.2).

The proposal is one editor mode. It reads what the pipeline program writes and shows it: the runs, the steps of one run, every grading round, the coach document, the events, the things that wait for the user. It never computes a verdict. The program stays outside tmax.

| # | The problem | The design, in one line |
|---|---|---|
| 1 | The state of a run is in files with different names and places | One mode reads the files of a run folder, each through one reader (§6.1, §6.2) |
| 2 | Nothing updates itself | A slow poll while follow is on and a buffer of the mode is open, and only then (§6.3) |
| 3 | The user reads messages to steer | Some keys on the buffers of the mode call the commands of the program, started outside the editor (§6.5) |
| 4 | Reports name issues by number | A row uses a title from a file or from the board when one exists. While a title from the board is pending: the earlier sources, else the number, else the run id (§6.2) |

## 2. Who uses it, and for what

The user, at the keyboard. They watch and steer agent runs across projects, without reading a stream of messages.

### 2.1 The problem, as the order states it

The lead's words, quoted from the order. No file can show them, so they are not checked here.

> On 2026-11-29 the user asked several times "what is the fixes tab working on", "what landed", "why is the grading hanging at 5", and each answer needed a lookup by the lead. The state of a run exists in files (the adw state file, the events log, the grade and coach files of the tabs) and in no one place that updates itself. The lead's reports named issues by number, and the user had to ask what each one was.

### 2.2 Where the state of a run lives today

| What | Where it lives | Who writes it | Fixed name? |
|---|---|---|---|
| The state of an adw pipeline run | `agents/{id}/adw-state.json` | the orchestrator, with `writeState` (`adws/adws-modules/dispatcher-runtime.ts:108-120`) | yes. `agents/*` is not committed (`.gitignore:91-92`) |
| The events of the run | `agents/{id}/orchestrator/events.jsonl` | `appendEvent` (`dispatcher-runtime.ts:80-90`); the start and resume events (`adws-modules/pipeline.ts:213-228`); `stage-error` (`pipeline.ts:372`); `stage-complete` (`pipeline.ts:389`); `loop-retry` (`adws/adw-plan-review-build-patch.ts:1526`) | yes |
| The result of the test stage | `agents/{id}/tester/results.json` | the test stage (`adws-modules/tester.ts:877-892`) | yes |
| The verdict of the patch review | `agents/{id}/patch-reviewer/verdict.json` | the patch review stage | yes. `adws/README.md:150` lists it |
| A grading round of a working tab | `GRADE/<name>.grade`, in the worktree of the tab | a shell script of the tab that runs codex | **no.** The names differ per tab |
| The coach document of a round | `GRADE/COACH-<r>.md` | a shell script of the tab | no. Some issues have none |
| The state of an issue | the GitHub board | GitHub | a number |

Three folders show the last two rows (read on 2026-11-29; the folders are live and other tabs add to them). In each folder I listed the files that end in `.grade` and those whose name starts with `COACH` or `coach`, and searched for the lines that start with `GRADE:`. I read no verdict:

| Folder | Verdict files | Where the `GRADE:` line sits | Coach documents |
|---|---|---|---|
| `tmax.wt-render/GRADE` | `round-1.grade` to `round-7.grade`, `g376-round-1.grade`, `g376-round-2.grade`, `h2-round-1.grade` to `h2-round-3.grade` | line 16 (`round-1.grade`), line 5 (`round-5.grade`), line 1 (`g376-round-2.grade`) | `COACH-1.md` to `COACH-5.md` |
| `tmax.wt-rundown/GRADE/380` | `round-1.grade` to `round-8.grade` | line 1 (`round-8.grade`: `GRADE: 9/10`) | `COACH-1.md` to `COACH-3.md` |
| `tmax.wt-rundown/GRADE/341` | `round-1.grade` to `round-8.grade` | line 1 (`round-1.grade`: `GRADE: 7/10`; `round-8.grade`: `GRADE: 10/10`), line 3 (`round-4.grade`: `GRADE: 8/10`; `round-5.grade`: `GRADE: 8/10`) | none: the folder holds no file whose name starts with `COACH` or `coach` |

So a reader of today's files has to know, per tab, the name of the verdict file and where its grade line is. RFC-048 replaces this with one record per run, with a required shape for each result (RFC-048 §4.1.3, §4.6). RFC-048 is proposed and not approved, and may change: it ended its own review on 2026-11-29 at the cap of ten rounds, with 8/10 by its own record.

### 2.3 What the words of an issue are, today

The board has them. On 2026-11-29 `gh issue list --state open` answered 57 open issues, 46 of them with the label `blocked`. A title is a sentence, for example #388: ":w on a read-only buffer refuses and names :w!; :w! writes (today :w writes a read-only buffer)".

The run file has a description, not a title: `description` is the free text or the path of the spec that started the run (`pipeline.ts:253`, `:290`, `:293`). The events of a run carry no title (`pipeline.ts:219-226`, `:349-355`, `:372`).

## 3. What exists today

### 3.1 A special buffer with its own keys, in T-Lisp

Six buffers do what the mode has to do. Each is made by T-Lisp from the same primitives.

| Buffer | Made | Read-only | Keys | Refreshed by | How it leaves |
|---|---|---|---|---|---|
| `*Dired*` | `buffer-create`, `buffer-switch`, then the lines (`commands/dired.tlisp:182-186`) | `buffer-set-read-only t` (`:188`) | a buffer-local keymap: j, k, l, Enter, o, h, q, +, d, u, x, R, C, g (`:706-727`) | `g`: `dired-refresh` reads the folder again and keeps the cursor on the same entry (`:663-695`) | `q`: back to the buffer remembered at the open, then `buffer-kill` (`:154-155`, `:244-254`) |
| `*Help*` | created when absent, cleared, filled (`commands/describe.tlisp:51-59`) | nil, then t, around the write (`:54`, `:60`) | bindings of the major mode `help`: Enter, Tab, S-Tab, l, r, q, Escape (`:442-453`) | each page is drawn again; no key refreshes | q or Escape: `bury-buffer-and-switch`, with the id and the cursor of the buffer shown before (`:46-48`, `:438`) |
| `*Info*` | created when absent, cleared, filled (`describe.tlisp:523-537`) | nil, then t (`:530`, `:538`) | bindings of the major mode `info` (`:878-891`) | the same | q or Escape: the same (`:652`) |
| `*Man*` | created when absent, cleared, filled (`commands/man.tlisp:77-89`) | nil, then t (`:85`, `:90`) | bindings of the major mode `man`: }, {, Enter, s, q, Escape (`:182-190`) | the same | q or Escape (`:172-179`) |
| `*grep*` | created when absent (`commands/grep.tlisp:305-310`) | nil, then t, around each write (`:313-316`, `:330-337`) | a buffer-local keymap: Enter, n, p, g, q (`:564-575`) | `g` runs the search again; hits arrive through a filter and are appended (`:324-338`) | `q` |
| `*Stagehand*` (git status) | created when absent (`stagehand/status.tlisp:647-654`) | nil, then t (`:599`, `:613`) | a buffer-local keymap: Tab, n, p, g, q, Enter, d, c, C, R, s, u, D, S, U, l, Z (`:689-715`) | `g`: `git status` again; the row of the cursor is kept (`:453-460`) | `q`: `buffer-kill` (`:448-451`) |

Paths in this table are under `src/tlisp/core/`.

Four facts hold for all six.

1. **Two ways to bind a key.** A buffer-local keymap (`editor/keymaps/buffer-set-keymap`, `keymaps.tlisp:36-38`), or a binding of the major mode (`(key-bind KEY COMMAND "normal" MODE)`, `editor/editor.ts:640-643`). Both run before the vim key of the same name. The normal handler asks the inner levels first (the buffer-local keymap, then the minor modes; `handlers/normal-handler.ts:289-293`), then the major mode (`:299-301`), and runs what it finds (`:312`). The rule is written in `keymaps.tlisp:15-26`. Dired keeps a comment on why it uses the buffer-local tier (`dired.tlisp:698-704`).
2. **Read-only is a flag the writer lifts.** Help, Info, Man, grep and stagehand set the flag to nil, write, and set it back (`describe.tlisp:54-60`; `grep.tlisp:330-337`; `status.tlisp:599-613`). Dired makes the buffer again and sets the flag after its lines (`dired.tlisp:182-188`). The fikra chat saves the flag, appends, and restores it (`fikra/event.tlisp:631-635`).
3. **Refresh keeps the cursor.** Dired finds the same entry by name (`dired.tlisp:668-695`). Stagehand remembers the row before it draws again (`status.tlisp:456-459`). Grep never moves the cursor and restores the buffer of the user after an append (`grep.tlisp:324-338`).
4. **Leave returns to where the user was.** Two patterns. Dired remembers the name of the buffer (`dired.tlisp:154-155`). Help, Info and Man remember the identity of the buffer and the cursor, and give both to `bury-buffer-and-switch` (`commands/buffers.tlisp:311-333`), which shows `*scratch*` when the buffer is gone (`:326`).

`*Occur*` is the counter-example: it is not read-only, its `RET` is a global binding that checks the current buffer before it acts (`commands/occur.tlisp:99-104`, `:191-196`).

The fikra chat is a seventh buffer, with more parts. It is opened by `fikra-chat-open` (`fikra/chat.tlisp:20-51`): the buffer is created read-only (`fikra/thread.tlisp:379-383`), the major mode `markdown` is set (`chat.tlisp:38`), the minor mode `auto-fill` is set (`:44`), and a buffer-local keymap takes Enter, C-g, a, r, A, y, n and Tab (`:203-227`). Enter follows a file path on the line (`:231-237`).

### 3.2 How a buffer updates itself while the user watches

**What the fikra chat does when an event arrives.** The backends call `fikra-event-emit-batch-for` (`fikra/backend-claude.tlisp:666`; `fikra/backend-ollama.tlisp:1030`). The primitive that starts a backend process is `make-process` (`editor/tlisp-api.ts:1688`). The function `fikra-event-emit-batch-for` (`fikra/event.tlisp:595-674`) does four things, in this order.

| Step | What | Where |
|---|---|---|
| 1 | appends the events to the log of the thread, one JSON line each | `event.tlisp:603-605` |
| 2 | renders the batch to text. When the buffer of the thread is current, it lifts the flag and appends. When another buffer is current, it switches to the buffer of the thread, appends, and switches back | `:619-644` |
| 3 | calls the refresh hook, which is the lighter of the mode line | `:652`; the hook at `:95-105`; `chat.tlisp:115-146` |
| 4 | at the end of a turn, draws the whole buffer again from the log | `:667-673`, `:825` |

Step 2 changes a buffer. That is all: nothing pushes to the screen. The comment at `:569-571` says so: "buffer mutation bumps the revision the TUI poll consumes".

**Timers in T-Lisp.** There is one, and it is not general.

| Primitive | What it does | Where |
|---|---|---|
| `editor-transient-timer-start` | starts one interval of 200 ms per editor. Each tick evaluates one fixed expression: the transient tick of fikra | `tlisp-api.ts:155-177`; the expression at `:170`, the interval at `:175` |
| `editor-transient-timer-stop` | stops that interval | `:180-186` |
| `editor-time-now` | the clock, in ms | `:178-179` |

No primitive lets a mode say "call this function every second". Fikra starts and stops the interval from T-Lisp (`fikra/transient.tlisp:89-105`). Its comment records that a guarded stop once leaked the interval for ever (`:100-102`).

**Can a file be watched?** Not on `main`. #329 is open with the labels `enhancement` and `blocked`. Its one comment says: blocked at the five-round cap, with a pushed branch `issue-329` that holds an implementation with 14 real-file-system tests, and two known defects left (a watcher made after a stop; a callback that resets the cursor of the current buffer). `git branch -a --contains f8996be0` lists `issue-329` and `origin/issue-329` only. So the tip is not in this worktree.

What exists for a file: `file-modtime` (a string, `api/file-ops.ts:230-255`), `file-stat` (`:257`), `read-file-content` (one argument: the whole file; `:162-204`). No primitive reads the end of a file or a range of lines of a file: of the primitives whose name starts with `read` or `file`, the ones that return what a file or a folder holds are `read-dir` and `read-file-content` (a search of `editor.ts`, `api/*.ts` and `tlisp-api.ts` for the names).

**What the server offers.** No call that calls back. Its timers are its own: the interval that saves dirty workspaces (the comment says every 30 s, `server/server.ts:1037-1040`), a debounced save of a dirty workspace (`:190`, `:529`), the wait of 500 ms for a ping (`:861`), the delay before a shutdown (`:1476`) and a wait of 2 s (`:1790`).

**How the TUI client repaints.**

| Step | What | Where |
|---|---|---|
| 1 | every 200 ms, one `render-state` call for the frame of the client | `client/tui-client.ts:368-375`, `:403`, `:387` |
| 2 | the server builds the state of the frame and sends only the rows the terminal can show | `server/rpc/handlers/frames.ts:73-88`; `server/serialize.ts:87-90` ("O(viewport) per response") |
| 3 | the client compares ten fields. A change in one means a render | `client/repaint-decision.ts:12-30`, `:51-69` |
| 4 | the render: the spans of the viewport, the rows, a clear of the screen, one write per row | `tui-client.ts:107-116`, `:131-137` |

One fact of step 3, by reading the code. The first field is `bufferRevision`, and on the wire it is `Date.now()` of each answer (`serialize.ts:294`). The client stores what each answer brought (`editor/remote-editor.ts:184-185`). So the first comparison is true whenever two polls fall in different milliseconds, and the client renders at each poll. The comment of `test/unit/repaint-decision.test.ts:9-10` says the same. The type of the wire calls it a "monotonic counter" (`server/rpc/types.ts:197`). I did not measure this.

So a buffer that T-Lisp changed is on screen at the poll after the change. The polls come every 200 ms. Between a change and its appearance there are also the answer of the daemon to the call of the poll (`:387`) and the render. A daemon slow to answer delays it. While the client reconnects, the poll returns without asking (`:386`), so nothing new is shown until the client is back.

**What a refresh costs.** The only numbers are the baselines of `bench/README.md`. I ran no benchmark.

| Benchmark | What it measures | Baseline | Per frame or per key |
|---|---|---|---|
| `render` | `captureFrame`: spans, viewport, status line, tab bar, minibuffer, which-key | about 150 ms for 500 frames at 80 by 24, small fixture (`bench/README.md:19`, `:39`) | about 0.3 ms a frame |
| `startup` | the load of every core T-Lisp file and the registration of the primitives | about 1,490 ms (`:20`, `:40`) | once |
| `keynorm` | one key in the editor, with no socket | about 22 ms a key (`:21`, `:41`) | — |

The README says the harness is deterministic to about 5 % on one machine (`:110`).

### 3.3 What a major mode may do today, and what it may not

A major mode is a record in a registry.

| It may | Where |
|---|---|
| carry a name, file extensions, a syntax language and indent rules | `major-mode-register` (`api/major-mode-ops.ts:153-225`) |
| be the mode of one buffer, not of the editor | `editor.ts:3250-3264` |
| have keys, bound with the name of the mode as the fourth argument of `key-bind` | `editor.ts:673-679`; `describe.tlisp:446-453` |
| run a hook when it is set | `major-mode-ops.ts:275` |
| have a line of documentation | `major-mode-doc` (`:302`) |

| It may not | The consequence |
|---|---|
| hold keys in its own record. The keys live in the table of the editor (`editor.ts:681-693`) and are kept out of the T-Lisp keymaps (`:695-704`) | the key rule of §3.1 is in the normal handler, not in the mode |
| load itself when it is first used | a module is loaded by the file that requires it. §6.4 says where that line goes for this mode |
| be more than a display mode without T-Lisp code | everything the mode does is a T-Lisp function that calls primitives (`src/editor/CLAUDE.md`) |

**The window policy of RFC-047 §4.9.** The user decided it for RFC-047; it is not built. Three rules matter here.

| Rule | Meaning for this mode |
|---|---|
| A frame belongs to its client (§4.9 part 1) | the mode runs in the editor of the user. It is not a client, so the rule does not constrain it |
| Typing into the window of a human needs the permission of that human (part 3) | a pipeline program that would send keys into the window of the user needs `request-frame`, which does not exist on `main`. This RFC uses no such call |
| Two frames in one buffer see the edits of each other (part 2) | a buffer of the mode shown in two windows shows the same rows in both |

The steps 13 to 15 of RFC-047 are not on `main`. Their calls (`request-frame`, `client-drop`, `agent-allow`, `agent-revoke`) are names in a proposal.

### 3.4 The layout of the screen today

The terminal client draws a frame from its top to its bottom, in this order (`client/tui-client.ts`).

| Row | What | When | Where |
|---|---|---|---|
| 1 | the tab bar | only when there is more than one tab | `:89-90`, `:134-136` |
| 2 | the buffer, as many rows as the frame has | always | `:97`, `:131`, `:137` |
| 3 | the message row: the minibuffer, or the command line, or the status message, or the spinner | one of the four | `:139-155` |
| 4 | the status line (the mode line) | always, the last row | `:158`; `frontend/render/status-line.ts:25` |
| — | the which-key overlay, over the bottom of the buffer | while a prefix waits for its next key | `:160-165` |
| — | a banner, the row above the status line | while the client reconnects, or after it gave up | `:169` |

In the terminal mode the frame is the screen of the PTY and the status line (`:73-87`).

A tab today is one buffer: `Tab { id, label, buffer, bufferName }` (`core/contracts/editor.ts:201-206`). Windows can be split (`api/window-ops.ts:123`, `:529-541`).

The layout tabs of RFC-042 are decided and not built. RFC-042 §3 chose vim tab pages, each with its own window tree. Its issue is #363.

### 3.5 The adw pipeline

| Fact | Where |
|---|---|
| Five stages: plan, review, build, test, patch-review | `adws/README.md:24-30` |
| The launcher runs a pipeline in a window of tmux | `README.md:52`; `adws/adw-launch.ts:57-59` |
| The state file: id, description, status, the stages that completed, the path of the spec, the worktree, the branch, the pid of the orchestrator | `dispatcher-runtime.ts:397-419` |
| `status` is one of `running`, `completed`, `failed`, `planned`, `setup` | `:400` |
| A child gets the environment of its parent unless one is given | `:169`; the stages at `:352-356` |
| The test stage starts `bun test` directly | `adws-modules/tester.ts:386` |
| The watchdog is off by default | `README.md:112`; `adw-launch.ts:118-121` |

RFC-048 §1.5 reads the two rows "A child gets the environment of its parent" and "The test stage starts `bun test` directly" as the reason the test stage sets no private socket, temp folder or home. That is the class of the lost socket of 2026-11-28 and 29 (`docs/learnings.md:307-321`).

### 3.6 A terminal inside tmax

| Fact | Where |
|---|---|
| `SPC !` starts a PTY and sets the editor mode `terminal` | `commands/shell.tlisp:12-20`, `:41` |
| One terminal is active at a time: one id in `*active-terminal*` | `:8-10` |
| A key goes to the PTY | `handlers/terminal-handler.ts:63-91` |
| `C-\` returns to the editor | `shell.tlisp:22-27`; `terminal-handler.ts:67-71` |
| The client draws the screen of the PTY | `client/tui-client.ts:73-87` |
| The `-t` flag of `tmax` is accepted and does nothing: the comment says "open terminal frame", which is the usual window | `cli/launcher.ts:204` |

RFC-042 §1 says that claude and codex run in a terminal, verified live, and (since 2026-11-30) that the terminal is not a window among others: it takes the whole frame. Its §2 was brought up to date on 2026-11-30 and says there is no detection of the state of an agent.

## 4. What "observability" means here

A list of things the user can see. "Today" is where it can be seen now.

| # | The thing seen | Its source | Today |
|---|---|---|---|
| 1 | The runs, and the state of each, across worktrees | every `agents/*/adw-state.json` under a project root; `status`, `failed_stage`, `worktree_path` (`dispatcher-runtime.ts:400-408`) | by reading the files |
| 2 | The recent stages of one run, with their times and retries | `orchestrator/events.jsonl`: the `ts` of each line (`dispatcher-runtime.ts:88`), `stage-complete`, `stage-error`, `loop-retry` | by reading the file |
| 3 | Each grading round: its grade and its findings | the verdict file the engine writes (RFC-048 §4.1.3, §4.3.2) | a `GRADE` folder, with a different name per tab (§2.2) |
| 4 | The coach document of a round | `COACH-<r>.md` (RFC-048 §4.1.3) | the same |
| 5 | The recent events of an open run | the event log of the run (RFC-048 §4.6) | by reading the file again |
| 6 | The diff that is under grade | the commit the round graded: the head in the verdict file; `git diff` in that worktree | by hand |
| 7 | The live output of one step | `raw-output.jsonl` of the stage (`adws/README.md:131`, `:134`, `:139`, `:142`, `:148`) | the window of tmux |
| 8 | The state of the machine, not shown in the mode: the load, and who holds the lock of a heavy run | the record of the door (RFC-048 §4.5.6, proposed); the load from `uptime` | by hand. No lock exists on `main`. The swap is not shown: no command for it was found that works on every system of the user |
| 9 | The checkpoints that wait for the user | a run in a stopped state (RFC-048 §4.1.1); a run with `status: "planned"` (`dispatcher-runtime.ts:400`); a heavy run whose line in the record of the door has no end, which stops every later heavy run until a person runs `recover` (RFC-048 §4.5.6); an approval that waits in fikra (`fikra/approvals.tlisp:137`) | by a message |
| 10 | Which issue or RFC each row is, in words | the title in `run.json`; the first heading of the spec the run names (`spec_path`, `dispatcher-runtime.ts:404`); then the title on the board | the board, by number |

Row 8 has no file today. Row 10 has three sources and the mode reads the files first (§6.2).

## 5. What "light" can mean, and what "dynamic" can mean

### 5.1 "Light": five readings

| Letter | The reading | What it costs to get it | What it costs when it is missed |
|---|---|---|---|
| L1 | No cost while the mode is not in use: the module is loaded when the mode is first opened | one line in a key binding, the pattern of fikra (`fikra/mode.tlisp:113`; the reason at `:46-48`) | the start of the editor pays for every user |
| L2 | Little work for each event | one small read for each changed file; a row is redrawn from the file, never from a growing list in memory | a long run gets slower as it goes |
| L3 | No poll while nothing happens | a tick of one second that compares the modification time of each watched file (§6.3), and reads nothing when none changed. The tick itself is not zero: one `stat` call per watched file per second | a timer that runs for a session |
| L4 | A small amount of code | nothing but discipline | more code to keep, in a language with sharp edges (`docs/learnings.md:31-43`) |
| L5 | A plain text buffer, not heavy widgets | nothing: the rows are text with the colors the buffer already has | a new kind of rendering, in TypeScript |

### 5.2 "Dynamic": three readings

| Letter | The reading | What it needs | What it costs |
|---|---|---|---|
| D1 | The view changes as events arrive | a way to learn of a change (§6.3) | a timer while follow is on and a buffer of the mode is open, even a buffer that is hidden |
| D2 | The user can act from the view | the commands of the program (RFC-048 §4.9) | the rules of §6.5, so that an action cannot harm the editor |
| D3 | The view follows a run as it moves through its stages | D1 and a row that says where the run is | nothing more |

## 6. The design

### 6.1 The line: the program decides, the mode shows

The pipeline program of RFC-048 stays outside tmax. It holds the state machine, and it writes the verdict of each round. The mode reads what the program writes. It never computes a grade, never compares a class, and never says that a run is done. The one sentence of RFC-048 holds for this RFC too: "The engine, not codex, writes the file that the state machine trusts" (RFC-048 §4.3.2).

tmax stays without dependencies. The mode is T-Lisp over primitives that exist, plus at most the primitives named in §6.3 and §6.4.

```
   the program (outside tmax, RFC-048)                 tmax: the mode (T-Lisp)
   ───────────────────────────────────                 ─────────────────────────

   agents/<run>/                              reads    *ADW*  the runs, one row each
     run.json          ┐                      (never      │ Enter
     loop/events.jsonl │ files with a          writes)     ▼
     grade-<r>.verdict.json  fixed shape   ─────────►  *ADW-<run>*  the steps and rounds
     COACH-<r>.md      │                                   │ Enter follows the row:
     final.json        ┘                                   ├─► the coach document (read-only buffer)
                                                          ├─► a finding, at its file and line
   commands: start · next · status · resume · stop        └─► the live output of a step (a process)
              ▲
              │ started outside the editor, in tmux       a timer of one second while a buffer
                                                           of the mode is open with follow on
```

**What the mode needs from the program.**

| Need | Why | Status |
|---|---|---|
| Named files in the run folder | one reader per file | proposed by RFC-048 §4.1.3 and §4.6: `gate.json`, the verdict of each round, `COACH-<r>.md`, `final.json`, the event log. RFC-048 may change the names and the fields |
| A fixed shape for each file | a reader either reads the shape or says "no record" | the same sections of RFC-048 |
| One file that RFC-048 does not have: `run.json`, written at `start` | the rows need a title in words, the project root, the worktree, the reference (an issue or an RFC) | **new in this RFC.** A question for the author of RFC-048 (Q10) |
| One machine-readable answer of `status <run>` | the mode shows the state the engine computed, not its own idea of it | RFC-048 §4.9 defines `status` as lines for a human. A `--json` form is **new in this RFC** (Q10) |
| The commands `start`, `next`, `resume`, `stop` | the actions of §6.5 | RFC-048 §4.9 |
| A file that says "this run waits for the user" | the checkpoints of row 9 of §4 | RFC-048 has the stopped states. The mode reads the state from `status` |

Until RFC-048 lands, the mode can read the four files that exist on `main` (§2.2). It cannot show a round or a coach document, because those have no fixed name.

### 6.2 The mode

**A major mode, `adw`**, registered as help and man are (`describe.tlisp:442-443`). Its buffers:

| Buffer | What it shows | Read-only |
|---|---|---|
| `*ADW*` | one row per run: the state, the run id, the title in words, the project, where the run is (the step and the round), the grade of the last round, the time since the last event | yes |
| `*ADW-<run>*` | the run. A header (the title, the project, the worktree, the state, the round and the cap). Then one block per subject: the recent steps with their times; the rounds with the grade and the number of findings; the coach document of each round; what waits for the user; the last events | yes |
| `*ADW-<run>-coach-<r>*` | the coach document of one round | yes |
| `*ADW-<run>-output*` | the live output of one step | yes |

A refreshed buffer but the output buffer is drawn again from the files, as the status buffer of stagehand is (`stagehand/status.tlisp:591-618`). The output buffer takes its text from its `tail` (§6.5), so `g` does nothing there. When the same reference (a run id, a round number, a step name) is still present after a refresh, the cursor stays on its row, as dired keeps the same entry (`dired.tlisp:668-695`).

A reference at the end of a row has a fixed form: `@run <id>`, `@round <r>`, `@coach <r>`, `@file <path>:<line>`, `@step <name>`. Enter reads the reference of the row under the cursor, and does nothing on a row without one. The form is what fikra does with a path on a line (`chat.tlisp:231-237`), made one rule for the rows of the list and of a run.

**Example of `*ADW*`** (the rows are invented; the shape is the proposal; the references at the end of the rows are left out here):

```
ADW runs                                2 run, 2 wait for you, 1 done    follow: on

 ● run    #388  :w on a read-only buffer refuses and names :w!      tmax    fix, round 4    6/10   2 min
 ▲ wait   #382  suite: start only when the machine is quiet         tmax    waits: coach     —      9 h
 ▲ wait   RFC-047  the daemon as a surface for an agent            tmax    waits: you       —      1 d
 ■ done   #380  the default socket belongs to the user's editor     tmax    done            9/10   2 d
 ● run    01KX9QZ7TL                                            other   build           —      5 min

 Enter open · g refresh · r follow on/off · q leave
```

**Keys.** Proposed. The table says what a key does in each buffer.

| Key | In `*ADW*` | In `*ADW-<run>*` | In a detail buffer |
|---|---|---|---|
| `j`, `k` | one row down, one row up | the same | the same |
| `Enter` | open the run | follow the reference of the row: a round, its coach document, a file and line, the output of a step | nothing: a row there has no reference |
| `g` | read the files again, now | the same | read the coach document again; nothing in the output buffer |
| `r` | follow on or off (live updates, §6.3) | the same | — |
| `n`, `p` | — | the next finding, the previous finding | — |
| `c` | — | the coach document of the round under the cursor | — |
| `o` | — | the live output of the step under the cursor | stop the output in the output buffer; — in the coach buffer |
| `b` | — | back to `*ADW*` | back to the run |
| `q`, `Escape` | leave | back to `*ADW*`; leave when the run was opened directly | back one buffer |
| `s`, `t` (phase 3) | — | `s` stop the run, after a question in the minibuffer. `t` resume the run (`t` for "take it up again") | — |

Three rules of today hold.

| Rule | Where it holds today |
|---|---|
| A key of the mode runs before the vim key of the same key | `handlers/normal-handler.ts:289-312` |
| `q` and `Escape` leave | help, man and info bind both (`describe.tlisp:450-452`, `:884`, `:891`; `man.tlisp:188-190`) |
| `Enter` follows a reference | help, info, man, dired, grep and stagehand (`describe.tlisp:446`, `:885`; `man.tlisp:186`; `dired.tlisp:715`; `grep.tlisp:569`; `status.tlisp:702`) |

**What a row says, in words.** A row names its subject in words. The words come in this order, and the first that exists is used.

| Order | Source | How it is read |
|---|---|---|
| 1 | the title in `run.json` (§6.1) | a file |
| 2 | the first heading of the spec that the run names (`spec_path`, `dispatcher-runtime.ts:404`) | a file |
| 3 | the title of the issue on the board | `gh issue view <n> --json title`, through `make-process`. It needs the network, so it arrives later. Until it arrives, a row shows what the sources before gave, else the number, else the run id |
| 4 | the id of the run | — |

**A key of the mode against a vim key.** `r`, `n`, `p`, `c`, `o`, `b`, `s` and `t` may also be bound in normal mode. Each is bound in the mode, and the first rule of the table before runs the binding of the mode first.

**How it is opened.** `M-x adw` opens `*ADW*`. A key is a question (Q9).

**How it returns to the previous buffer.** At the open, the mode records the identity of the buffer shown and the cursor, as help does (`describe.tlisp:46-48`).

**How it is closed.** `q` and `Escape` act by where they are.

| Where | What `q` and `Escape` do |
|---|---|
| in a detail buffer | go back one buffer, to the run |
| in `*ADW-<run>*` opened from `*ADW*` | go back to `*ADW*` |
| in `*ADW*`, or in a run opened directly | **leave the mode.** Give the identity and the cursor recorded at the open to `bury-buffer-and-switch` (`commands/buffers.tlisp:311-333`), so the buffer of before is shown where it was. Then kill every buffer of the mode and stop the timer of §6.3 |

The buffers show data from files.

**What leaving does not cover.** A buffer of the mode that the user leaves another way, by a switch of buffer without `q`, stays open. If follow is on, its timer goes on (§8.1, risk 4). Turning follow off (`r`) stops the timer, without closing the buffer.

**A finding, opened.** Enter on a finding opens the file of the worktree of the run at its line, with the two calls that `occur-jump` uses (`commands/occur.tlisp:158-159`). The file opens writable, as any file does. #385 records that `find-file-read-only` has a defect, so this RFC does not use it.

### 6.3 How it learns of a change

Four ways.

| Way | How it works | What it costs | What it needs that does not exist | A risk for the editor of the user |
|---|---|---|---|---|
| A. By key only | `g` reads the files | nothing when no key is typed | nothing | none |
| B. A slow poll while follow is on and a buffer of the mode is open | a timer of one second compares the modification time of each file it watches: the state file of every run in the list, and the event log of the run that is open. A changed time triggers a refresh | one `stat` call per watched file per tick, with the buffer shown or hidden. No timer when no buffer of the mode exists, and none while follow is off | a timer primitive for a mode. The one that exists runs a fixed expression of fikra (`tlisp-api.ts:166-177`) | a leak of the timer (§8.1, risk 2); a callback that moves the window (risk 3) |
| C. A file-watch primitive. **Usable only after its two known defects are fixed** | the system tells the editor that a file changed | nothing while nothing happens | the primitive of #329: open, blocked, two known defects | the two defects of #329: a watcher made after a stop; a callback that resets the cursor |
| D. The program writes into the socket of the daemon. **Refused until two things exist** (below) | the program calls `eval` on the editor of the user | nothing in the editor between two events | a rule for which editor, and a call that reaches a buffer without touching the window. RFC-047 §2.2 shows that a one-shot `tmax -e` with no editor starts one | the program can start an editor. A call that names no frame writes into the window that was active, when a window is attached (RFC-047 §4.9, part 2). The program would have to know the socket of the user |

**Recommendation: B, with A always there.** Three reasons.

1. B stops completely when no buffer of the mode is open, and while follow is off. That is L3, as far as a poll can hold it: the tick itself is not zero (§5.1).
2. B needs one small primitive, and nothing from a blocked issue.
3. D couples the program to the editor of the user, and gives it the power to start an editor and to write into a window. RFC-048 §4.8 asks the opposite: the pipeline imports no tmax code. A socket is not an import, but it is the same dependence.

**What B cannot do, said plainly.** T-Lisp cannot ask which buffer a window shows: no primitive lists the frames (§8.1, risk 4). So the rule of B is "open with follow on", not "shown". A buffer of the mode left open and hidden, with follow on, keeps its timer: one `stat` call per watched file per second. Question 12 decides whether that is worth a primitive.

**The two things D needs before it may be used.** Neither exists on `main`.

| Needed | Where it is proposed |
|---|---|
| the program can name one editor that already runs, and is refused when none does | RFC-047 §4.1 (no editor is started by accident) |
| a call can reach one buffer without writing into the window that was active | RFC-047 §4.8 (a defined context for every call: the scratch context) |

C replaces B when #329 lands **and** its two known defects are fixed. The reader and the buffers do not change: only the thing that calls them.

### 6.4 How it stays light

| Reading | The rule | How it is shown |
|---|---|---|
| L1 | The module is loaded by the key binding that opens the mode, as fikra loads its chat (`fikra/mode.tlisp:113`). No file loaded at the start requires it. Today `normal.tlisp` requires dired, fikra, stagehand and grep at the start (`bindings/normal.tlisp:87`, `:112`, `:114-126`) | a search of the four files of the start (`editor/runtime/binding-runtime.ts:44-48`) and of what they require |
| L2 | A refresh reads the files it needs for the runs shown. The list reads the state file of each run: small. A run reads its event log from its end, through `tail` started with `make-process`, never with `read-file-content`, which reads a whole file (`api/file-ops.ts:162-204`) | a test that watches what the mode reads: the bytes returned to the mode by one refresh of a fixture of 20 state files of known size |
| L3 | The timer runs while follow is on and a buffer of the mode is open. It stops when follow is turned off, and when `q` kills the last buffer of the mode. It does not stop when a buffer of the mode is left open and hidden: T-Lisp cannot know that (§8.1, risk 4). Its tick makes one `stat` call per watched file and reads nothing when no time changed | a test that watches the starts and stops of the timer of the mode: after `q` kills the last buffer, and after `r` turns follow off, no timer of the mode runs. It watches the starts and stops themselves, not a variable of the mode: a variable can say "stopped" while an interval leaked (the lesson of `fikra/transient.tlisp:100-102`) |
| L4 | The module is one file per buffer, and one file for the readers. A reader is the only code that knows the shape of a file | a line count (§8.2, M8) |
| L5 | The rows are text in a buffer. The state is a character in the first column and a word. No widget | — |

**What one refresh costs, in the terms of the render pipeline.**

1. T-Lisp rewrites the buffer: the read-only flag to nil, a delete, an insert, the flag back (four primitives, as `describe.tlisp:54-60` does).
2. The next poll of the client. The polls come every 200 ms (`client/tui-client.ts:403`). Each asks the daemon for the state and waits for the answer (`:387`), which carries only the viewport (`server/serialize.ts:87-90`). A slow answer delays the new rows. No poll asks while the client reconnects (`:386`).
3. The client renders: the spans of the viewport and the rows (`tui-client.ts:107-137`). The decision to render is already yes at each poll (§3.2), so the mode adds no render.

The nearest measure of step 3 is the `render` benchmark: about 0.3 ms a frame (`bench/README.md:39`). That benchmark measures `captureFrame`, the render of Steep, not the `render` of the terminal client. The README calls that cost "shared by Steep + TUI" (`:19`). So the number is an order of size, not a measure of the client.

The mode adds no call on the wire: the client polls as it does today.

**The idle cost.** Before the mode is first opened: no timer of the mode, no read of the mode, no code of the mode loaded. With every buffer of the mode closed: no timer of the mode. The timer of fikra is not the timer of the mode, and can run on its own (`tlisp-api.ts:155-177`). The module stays loaded after the first open. The client polls as it does today.

### 6.5 Actions

| Action | First version or later | What it uses | How it cannot harm the editor of the user |
|---|---|---|---|---|
| Read the coach document | phase 1 | Enter on a coach reference: a read-only buffer | it reads one file |
| Open a finding at its file and line | phase 1 | `find-file-open`, `jump-to-line` | it opens a buffer; it writes nothing |
| Refresh now | phase 1 | `g` | — |
| Stop a run | phase 3 | `stop <run> --reason "<text>"` (RFC-048 §4.9) | the command runs outside the editor (below) |
| Resume a run | phase 3 | `resume <run>` (RFC-048 §4.9) | the same |
| Allow a landing | phase 3 | a decision of the lead, recorded by the program: `resume <run> --accept "<reason>"` after a stop by rule, and not after a stop for a line of another suite or sweep in the record of the door (RFC-048 §4.9). The mode makes no git operation | the same |
| Start a run | phase 4 | `start --task <file> --worktree <path>`, then `next <run>` (RFC-048 §4.9), through the launcher of the pipeline in tmux (`adws/adw-launch.ts:57-59`) | the same, and the rules below |
| Take back the window an agent types in | not in this RFC | `agent-revoke` in the window, and `client-drop` (RFC-047 §4.9, steps 13 and 15) | both are proposals. The window policy of RFC-047 builds them |

Four rules for every action that starts a process of the pipeline.

| Rule | Why | Evidence |
|---|---|---|
| 1. Never a child of the editor | a child of the pipeline gets the environment of its parent, and the test stage starts `bun test` directly. Started from inside the editor of the user, a run would give the tests the socket of that editor | `adws-modules/dispatcher-runtime.ts:169`, `:352-356`; `tester.ts:386`; the incident in `docs/learnings.md:307-321` |
| 2. Never the default socket | `/tmp/tmax-<uid>/server` is the socket of the editor the user runs | `docs/learnings.md:307-312`; RFC-048 §4.5.4 |
| 3. One heavy run at a time | the suite and the sweep are heavy | RFC-048 §4.5.2, the door. Not on `main` |
| 4. No process of the pipeline is started before RFC-048 step 1 | the door and the private environment are step 1 of RFC-048 | RFC-048 §5 |

So the first version has no action that starts a process of the pipeline. `o` starts one process of the mode's own: `tail -n 200 -f <file>`, with its arguments as a list. The mode ends that process when its buffer is closed.

Two more rules for every command the mode starts.

| Rule | Why | Evidence |
|---|---|---|
| `make-process`, never `shell-exec` | `shell-exec` stops the editor until the command ends, for up to 30 s | `tlisp-api.ts:1552-1581`: `Bun.spawnSync` at `:1558` |
| The command is a list, never a string through `/bin/sh` | a string runs through the shell. A path from a file an agent wrote could carry a quote | `tlisp-api.ts:1710-1717`. The lesson of stagehand is at `stagehand/status.tlisp:554-559` |

### 6.6 One set of workflows per project

| What is data today | Where it lives |
|---|---|
| The commands of an agent: prompts | `.claude/commands/*.md` of a project. This worktree has `.claude/commands/issue-burn-down.md` |
| The skills of fikra | `<root>/.fikra/skills/<name>/SKILL.md` (`fikra/skills.tlisp:7-23`) |
| The spec skills the plan stage calls (`/feature`, `/bug`, `/chore`) | the skill folders of the agent. The plan stage dispatches to them (`adws/README.md:26`) |
| The answer keys | proposed by RFC-040. RFC-048 §5 says the rows are three untracked files in `tmax.wt-key/evals/` |
| The gates, as rows | proposed by RFC-048 §4.7.4 |
| The pipeline code | `adws/`, at the root of this project |

No one list holds them. tmax reads only the second row (the skills of fikra).

**The proposal.**

| Point | Proposal |
|---|---|
| A project folder | one folder in the project, read by the mode. Its name is a question (Q11) |
| What it holds | data only: the list of the workflows of the project, each with a name in words and the file of its task head |
| What reads it | the mode, when a run of that project is opened. The program, when it builds a prompt (RFC-048 §4.3.3) |
| What is not in it | code. A T-Lisp file in a project is code that runs in the editor; whether the mode may load one is a question (Q11) |
| How tmax finds the project of a run | the run folder is under `agents/` of one checkout. `run.json` names the root of the project (§6.1). A run without `run.json` is shown under the name of the folder that holds `agents/` |
| Other projects | a list of roots, set by the user: `adw-project-roots`. Phase 1 reads one root, the one the editor was started from. The launch folder of the client is a primitive (`client-launch-dir`, `tlisp-api.ts:187-190`) |

### 6.7 What it replaces and what it does not

| It replaces | It does not replace |
|---|---|
| The status lines of the lead: "what is the fixes tab working on", "what landed" (the words of the order, §2.1) are rows of `*ADW*` | the sessions in which the agents work. An agent keeps its own session (a tab of herdr today, in the words of the order) |
| The lookup by hand of a grade or a coach document | the grading. The grade comes from the program |
| Reading the end of the output of a stage in the window of tmux: `o` shows its last 200 lines | tmux for the pipeline: the launcher runs the pipeline there (`adws/adw-launch.ts:57-59`) |

**Can an agent work inside a terminal frame of tmax?** Yes, by hand, today. `SPC !` starts a shell in the editor, and an agent command can be typed in it: RFC-042 §1 says it was verified live with claude and codex. The `-t` flag does not open such a terminal (`cli/launcher.ts:204`).

What it would change, if the mode started the sessions:

| Today | What a session inside tmax would need |
|---|---|
| one terminal active at a time (`commands/shell.tlisp:8-10`) | one terminal for each agent, and a way to move between them |
| the terminal takes the frame, with the status line (`client/tui-client.ts:73-87`) | the terminal and the buffer of the mode in two windows |
| no detection of the state of an agent (RFC-042 §2) | the detection engine of #362 |
| the exit status of a terminal is not reliable (#351, RFC-042 §8) | #351 |
| no verb to read or to type into a pane from outside (#365) | the control verbs of #365 |

That is the arc of RFC-042 (#362 to #366). This RFC does not depend on it. Whether the sessions move inside tmax is a question (Q6).

### 6.8 How it relates to fikra

The facts.

| Subject | Fikra | An adw run |
|---|---|---|
| What it is | a minor mode (`fikra/mode.tlisp:7`) with its keys under `SPC a` (`:113-157`) | a record written by a program outside tmax |
| Units | threads; one buffer for each: `*Fikra-<id>*` (`fikra/thread.tlisp:334-336`); a list buffer `*Fikra-Threads*` (`fikra/threads.tlisp:18-22`) | runs; one buffer for each |
| Events | a JSON-lines log per thread (`.tmax/fikra/threads/<id>/events.jsonl`, `fikra/event.tlisp:603`), written by the editor | an event log per run, written by the program (RFC-048 §4.6) |
| A permission | an approval that waits; answered with a, r, A, y, n (`fikra/chat.tlisp:217-221`; `fikra/approvals.tlisp:137`, `:602`) | a stop of the state machine: `stopped-by-rule`, `stopped-by-lead`, `stopped-no-verdict` (RFC-048 §4.1.1) |
| A checkpoint | a git ref: `refs/fikra/<thread>/<turn>` (`fikra/checkpoint.tlisp:21`, `:192`) | a commit that the engine checks (RFC-048 §4.1.2) |

What the mode would share with fikra: the primitives. The buffer-local keymap, the read-only flag, `make-process` and its filter, the timer.

Three relations are possible. The question is Q7.

| Option | What it means |
|---|---|
| (a) A separate mode that shares the primitives | the mode reads the records of the program. Fikra reads its own. No record is shared |
| (b) A view of the same records | the program writes its events in the form of fikra, and a run is a thread. The chat of fikra shows a run |
| (c) A separate mode, and one shared thing: the row "waits for the user" | the mode reads the records of the program. One registry says what waits: a stopped run, a run that is `planned`, a heavy run that waits for `recover`, an approval of fikra. `*ADW*` shows all four |

## 7. The phases

Each phase adds something usable.

| Phase | What the user can do | What it needs from RFC-048 | How it is checked |
|---|---|---|---|
| 1. A read-only view | open `*ADW*`; see the runs and their state; open a run and see its recent steps and events from the files of `main`; press `g`; leave and come back to the same buffer and cursor. A round, a coach document and a finding are shown when the run has the files of RFC-048 | nothing for the files of `main`. The rounds and the coach documents need its steps 2 and 3 | unit tests on a folder of fixture runs, one test per file shape, each with a well-formed and a malformed file; the measures M1 to M5 and M8 of §8.2; a playbook of tmax-use that opens, presses Enter, presses `q`, and expects the buffer and the cursor of the start |
| 2. Live updates | `r` turns follow on. A change in a watched state file, or in the event log of the open run, is read without a key. `o` shows the tail of the output of a step | nothing | no timer of the mode runs after `q` leaves the mode, and none after `r` turned follow off (M6); the time from an event to its row on screen is measured as M9 says, against its target of 2 s; the tick makes no read when no file changed (M7); the benchmark `render` stays within its floor; no timer of the mode runs after a reload of the module |
| 3. Actions | stop a run, resume a run, record a decision of the lead. Stop asks a question in the minibuffer first | its commands `stop`, `resume`, `resume --accept`, `status` (steps 2 and 3); step 1 | each action writes one line in `*Messages*` with the command it started; a test that no process of the pipeline is a child of the editor; the file of the default socket is the same before and after a run that a test starts from the mode; the three paths of the private environment are in the environment of the process (RFC-048 §4.5.4) |
| 4. A run per project, and other projects | start a run from a task head of the project; see the runs of each root of `adw-project-roots` | `start`, `next` (steps 2 and 3); the door and the private environment (step 1); `run.json` | a second project with a fixture folder; the rules 1 to 4 of §6.5, each with a test |
| 5. The agents inside tmax | an agent works in a terminal window of tmax, next to the buffer of the mode | nothing | waits for Q6, RFC-042 (#362 to #366), #351, and the window policy of RFC-047 §4.9 (steps 13 to 15): no agent types in a window without the permission of its human. Not planned here |

Phase 3 waits for RFC-048. Phase 2 does not. So the order can be 1, 2, 3, 4, or 1, 3, 2, 4, by what lands first.

## 8. Risks, measures of done, questions, out of scope, not checked

### 8.1 Risks

| # | What can break | The check that catches it |
|---|---|---|
| 1 | A refresh stops the typing of the user: a command through `shell-exec` | a test that searches the module for `shell-exec` and finds nothing (M5) |
| 2 | The timer runs for the whole session: a reload of the module, or a buffer left open | `q` leaving the mode kills the buffers; the stop of the timer does not depend on a variable (the lesson of `fikra/transient.tlisp:100-105`); M6 |
| 3 | A refresh in a callback moves the window of the user. Fikra switches to its buffer and back for each batch (`fikra/event.tlisp:636-643`), and a probe that switched buffers moved the live frame (`docs/learnings.md:268-270`) | the first test of phase 1 goes through the frame of a client: the buffer and the cursor of the window are the same before and after a refresh made while another buffer is shown |
| 4 | T-Lisp cannot ask which buffer a frame shows. No primitive lists the frames (a search of `tlisp-api.ts` and of `api/*.ts` for a name with `frame` finds none). So "shown" is not known in the daemon, and the timer of a buffer left open with follow on goes on | the tick costs one `stat` call per watched file. If that matters, phase 2 adds one read-only primitive that lists the buffers shown by the frames. Q12 |
| 5 | The shapes of RFC-048 change while it is written | one reader per file, and no other code reads a file |
| 6 | The mode shows a grade that it read from somewhere else than the verdict file | a test that a grade on screen equals the grade of the verdict file, and that a run with no verdict file shows no grade |
| 7 | A run started from the mode gives the tests the socket of the user | the rules 1 to 4 of §6.5, each with a test (phase 4) |
| 8 | A path from a file that an agent wrote breaks out of its quotes | a list for every command; the lesson of stagehand (`stagehand/status.tlisp:554-559`) |
| 9 | A read of a long file stops the editor: `read-file-content` reads the whole file (`api/file-ops.ts:162-204`) | the module never reads an event log or a raw output with it; M5 |
| 10 | The titles of the board need the network and `gh` | they come through `make-process`; a row uses the earlier sources, else the number, else the run id, until a board title arrives |
| 11 | A row grows out of date | while follow is on and a buffer of the mode is open, the mode checks the watched files every second. A read, a slow answer of the daemon or a reconnection makes a row older than that. `g` refreshes the list or the run now |
| 12 | Two windows show one buffer of the mode | both show the same rows. The cursor of each window is its own (RFC-047 §4.9 part 2) |

### 8.2 Measures of done

The numbers are proposals. The user decides them with Q1 and Q2.

"Light":

| # | Measure |
|---|---|
| M1 | The module is not loaded until the mode is opened. A search of the files of the start finds no `require-module` of the mode |
| M2 | The benchmark `startup` does not rise by more than 5 % (the determinism of the harness, `bench/README.md:110`) |
| M3 | With no buffer of the mode open, no timer of the mode runs. It is watched at the starts and stops of that timer, as the row L3 of §6.4 says |
| M4 | One refresh of the list reads the state file of each run, and the file sources of its title that exist. On a fixture of 20 state files of about 1 KB and nothing else to read, the mode reads about 20 KB in that refresh, counted as the bytes returned to the mode |
| M5 | A refresh uses no `shell-exec` and no `read-file-content` on a file that grows |
| M8 | The module of phases 1 to 3 has at most 1,500 lines of T-Lisp |

"Dynamic":

| # | Measure |
|---|---|
| M6 | The timer runs while follow is on and a buffer of the mode is open. It stops when follow is turned off, and when `q` kills the last buffer. No timer of the mode runs then, watched as M3 says |
| M7 | A tick with no change makes one `stat` call per watched file and no read. The calls are counted at the calls the tick itself makes |
| M9 | A target, not a bound. From a recent event written to the log of the open run to its row on screen: at most 2 s, measured in a test with the client connected and a daemon that answers at once. The time counts the tick (one tick of 1 s), the reads, the poll (200 ms), the answer of the daemon and the render. A slow daemon or a reconnection makes it longer |
| M10 | After a refresh, the cursor is on the row with its former reference, when that reference is still present |
| M11 | With follow off, the list and run rows get no automatic refresh until `g` or another key of the mode. A refresh that had begun before follow was turned off may still land |

### 8.3 Out of scope

- The state machine, the verdict, the class rule and the record: RFC-048.
- The window policy and its calls: RFC-047 §4.9.
- The layout tabs and the detection of the state of an agent: RFC-042.
- A file-watch primitive: #329.
- The door for heavy runs and the private environment of a test run: RFC-048 §4.5.
- The behaviour of the terminal client that renders at each poll (§3.2). This RFC names it and does not touch it.
- A second cursor, a graph of the run, colors per grade.

### 8.4 Questions for the user

Each question gives its options. The recommendation is marked "proposed". None is answered.

**Question 1. What "light" means.**

- (a) All five readings of §5.1, each with a number (M1 to M5, M8). Proposed.
- (b) The cost while the mode is not in use only: L1 and L3.
- (c) The size of the code only: L4.

**Question 2. What "dynamic" means.**

- (a) D1: the view changes as events arrive.
- (b) D1 and D2: the user can act from the view.
- (c) D1, D2 and D3: the view also follows a run as it moves through its stages. Proposed.

**Question 3. Where the mode lives on the screen.**

- (a) One buffer in the window that is current, as dired does. Proposed.
- (b) A window of its own on the side, that stays (`split-window-right`, `api/window-ops.ts:541`).
- (c) A segment in the status line that says how many runs wait, and the buffer on demand.
- (d) A layout tab of RFC-042. Not built.

**Question 4. How the mode learns of a change.**

- (a) B: a slow poll of one second while follow is on and a buffer of the mode is open. Proposed.
- (b) C: the file-watch primitive, when #329 lands and its two known defects are fixed.
- (c) D: the program writes into the socket of the daemon. Only after RFC-047 §4.1 and §4.8 exist: no editor started by accident, and a defined context for every call.
- (d) A: by key only.

**Question 5. The view first, or the actions from the start.**

- (a) The view in phases 1 and 2. The actions in phase 3, after the commands of RFC-048 exist. Proposed.
- (b) Stop and resume in phase 1. The four rules of §6.5 hold from the first action, so nothing is started before RFC-048 step 1 in either case.

**Question 6. Do the agents work inside tmax?**

- (a) Not in this RFC. The sessions stay where they are. Proposed.
- (b) Later, as phase 5, after RFC-042 and after the window policy of RFC-047 §4.9 is built: no agent types in a window without the permission of its human.
- (c) From phase 1, with the same condition: the window policy first.

**Question 7. The relation to fikra.**

- (a) A separate mode that shares the primitives.
- (b) A view of the same records: a run is a thread of fikra.
- (c) A separate mode, and one shared row "waits for the user". Proposed.

**Question 8. Other projects from the first version.**

- (a) tmax alone in phase 1. The list of roots comes in phase 4. Proposed.
- (b) Any project from phase 1.

**Question 9. The key that opens the mode.**

- (a) `SPC w` opens `*ADW*`. No binding under `src/tlisp/core` begins with `SPC w` today (a search on 2026-11-29: `rg -o "SPC [a-zA-Z]" src/tlisp/core` lists the prefixes a, d, e, f, g, h, p, r, s, v, x). Proposed.
- (b) `SPC a d`, under the prefix of fikra.
- (c) `M-x adw` only.

**Question 10. The two things the mode needs and RFC-048 does not have.** For the author of RFC-048.

- (a) RFC-048 adds `run.json` at `start` and a `--json` answer of `status`. Proposed.
- (b) The mode reads the task head of RFC-048 for the title, and parses the lines of `status` as a human reads them. A reader of lines written for a human breaks when the words of `status` change.
- (c) RFC-048 is not changed. The mode shows the run id where it has no title.

**Question 11. The folder of the workflows of a project.**

- (a) One folder of data in the project, read by the mode and by the program. Its name is chosen with the author of RFC-048. Proposed.
- (b) No folder: the workflows stay where they are (§6.6), and the mode lists the task heads it finds.
- (c) As (a), and the folder may hold a T-Lisp file that adds keys to the run buffer of that project. This is code that runs in the editor of the user, so it loads only after the user gave that project its consent, once, in the minibuffer. A project without consent loads no T-Lisp.

**Question 12. A primitive that lists the buffers shown by the frames.**

- (a) Phase 2 adds it if the tick of a hidden buffer costs measurably. Proposed.
- (b) Phase 2 adds it in every case.
- (c) Never: a buffer left open with follow on keeps its timer until `q`.

### 8.5 What I did not check

- I ran no test, no benchmark and no editor. Every number of §3.2 is the baseline of `bench/README.md`, not a measurement of mine.
- The questions the user asked on 2026-11-29 are the words of the order (§2.1). No file shows them.
- I did not measure that the client renders at each poll (§3.2). It comes from four lines of code and one comment in a test.
- I did not list every folder of `tmax.wt-rundown/GRADE`. Of the three folders of §2.2 I listed the verdict files and the coach files, and I read the lines that start with `GRADE:`. I read no verdict and no coach document.
- I did not read the branch `issue-329`. What §3.2 says of it is the comment on the issue and the output of `git branch -a --contains`.
- I did not read `fikra/thread.tlisp`, `fikra/approvals.tlisp` and `fikra/checkpoint.tlisp` beyond the lines cited.
- I did not read how the client draws several windows. §3.4 describes the rows the client writes and the split primitives.
- I did not check that `buffer-append-to` and the other primitives that write into a buffer that is not the current one work from a callback in a daemon with a window attached. Risk 3 and its test are the first work of phase 1.
- I did not read RFC-048 §6 (its risks and its questions). RFC-048 was read to the end of its §5, on 2026-11-29, in its worktree. It changed while this RFC was written: a second read of its §4.1.3, §4.5 and §4.9 was made before the first review, and a third read of its §4.5.4 and §4.9 before the fourth review. Its section numbers held. Its last commit when this line was written is `8b31e65b`, on the branch `rfc048-pipeline-as-program`: the end of its own review. It is proposed and not approved: its names and shapes may change.
- I did not read RFC-020 and RFC-017 beyond their lines in `docs/rfcs/index.md`.
- I did not reproduce the check of RFC-042 that claude and codex run in a terminal of tmax.
- I did not check which keys the configuration of the user binds. Question 9 rests on a search of `src/tlisp/core`.
- The count of the issues of the board (§2.3) is true at the moment of the query.
- I did not check that `.claude/skills` exists in a checkout of this project. The worktree has `.claude/commands/` and `.claude/workflows/`.

## 9. Review record

2026-11-29

Reviewed by: codex (`codex exec --sandbox read-only`, round 1, on commit `22a6fd18`)

The prompt gave a reading plan of 42 numbered claims: 26 on the code, 5 on the files outside this worktree and 11 on the design. The reviewer read the whole RFC. It checked one claim on the code (T11), one line of one claim on the files (I2) and the eleven on the design. It stopped there: it used 52,678 tokens, much of that on whole files. So the 30 claims on the code and on the files that it did not check are the plan of the next rounds. It ran no test. Its verdict has a `GRADE:` line. It marked one claim of the design wrong (D8). That was an error of the plan, not of the RFC: the plan said that §4 ends with the sentence on row 8, and §4 ends with two sentences.

The coach ran between the grader and the fix (CODEX/COACH-1.md, read-only). For each finding it named the class and the other members.

Grade of round 1: 7/10.

| # | Finding of round 1 | Severity | The class (the coach) | What changed |
|---|---|---|---|---|
| 1 | §6.3 said the poll runs while a buffer of the mode is shown; §6.4 stopped the timer when `q` kills the last buffer. A buffer left open and hidden kept its timer | medium | a rule of life and death stated stronger than the mechanism holds | One rule in every place: the timer runs while follow is on and a buffer of the mode is open. It stops when follow is turned off and when `q` kills the last buffer. A buffer left open another way keeps its timer, and §6.3 says so in a paragraph of its own. Changed: §0, §5.1 (L3), §5.2 (D1), the diagram of §6.1, §6.2 (how the mode is closed, and what leaving does not cover), §6.3, §6.4 (L3 and the idle cost), M6, Question 4, the check of phase 2. The idle cost no longer says that the code unloads |
| 2 | §2.2 gave `10/10` for `round-1.grade` of the folder `341`; its first line says `7/10` | low | a number given to the wrong item | Each file has its own grade in that row. A second member, found by the coach: the header of the example of §6.2 counted three runs and four done above five rows that show two and one. The header now counts the rows |
| 3 | §6.3 offered the way D, by which the program can start an editor or write into the window that was active | low | an alternative that can harm the editor, offered without its condition | D is refused until RFC-047 §4.1 and §4.8 exist, and the two are named. Other members of the class, found by the coach: C is usable only after the two defects of #329 are fixed (§6.3 and Question 4); Question 5 (b) keeps the four rules of §6.5; Question 6 (b) and (c) and phase 5 need the window policy of RFC-047 first; Question 11 (c) loads the T-Lisp of a project only with the consent of the user; Question 10 (b) says why its reader is fragile |

Reviewed by: codex (round 2, on commit `73497728`)

The plan of this round was smaller: 20 claims, each with line ranges, and the rule to read no whole file. It had 10 claims on the text that changed after round 1 (C1 to C10), 8 on the code (T1 to T8 of round 1: the special buffers and the fikra chat) and 2 on the files outside this worktree (I1, I2). The reviewer used 36,074 tokens. It confirmed 17 claims. It marked 3 wrong (C7, C8, C9): each was an error of the wording of the plan, not of the RFC. The plan said "the last sentence" where the RFC has one more sentence (C7, C9), and "names" where the option refers to a section that names the thing (C8). It did not check T1 (the ranges of the plan stopped before the end of the keymap) and T5 (an output was truncated). It ran no test.

Grade of round 2: 9/10.

| # | Finding of round 2 | Severity | What changed |
|---|---|---|---|
| 1 | The plan called a sentence the last of §6.3; one more follows | low | Nothing in the RFC. The finding is on the plan |
| 2 | The plan said Question 4 (b) names the two defects; the option refers to them and §6.3 names them | low | Nothing in the RFC. The finding is on the plan |
| 3 | The plan said §6.4 ends with the idle cost; one sentence on the client follows | low | Nothing in the RFC. The finding is on the plan |

**What this grade covers.** Round 2 checked one third of the claims on the code. The claims on the timer, the files, the server, the terminal client, the major modes and the pipeline (T9 to T26 of round 1) and three on the files outside this worktree (I3 to I5) were not checked by anyone at this point. So rounds 3 and 4 were run on purpose, to check them. The grade of the last round stands with the record of what each round checked.

Reviewed by: codex (round 3, on commit `dac91733`)

The plan had 13 claims: one on the record of round 2 (C11), the two that round 2 left unchecked (T1, T5), and ten on the code (T9 to T18 of round 1: the timer, the files, the server, the terminal client, the major modes, the loader). The reviewer used 28,533 tokens. It confirmed 10. It did not fully check T1 and T9 (the ranges of the plan stopped before one line of each), it did not check T16 (an output was truncated), and it could not run its third search (the section to compare with was outside the ranges of the plan). Those are errors of the plan. It ran no test.

The coach ran between the grader and the fix (CODEX/COACH-3.md, read-only).

Grade of round 3: 8/10.

| # | Finding of round 3 | Severity | The class (the coach) | What changed |
|---|---|---|---|---|
| 1 | §6.4 asked for a test that counts the timers of the editor after `q`: zero. The timer of fikra can run on its own, so that count is not the mode's to make | medium | a check that counts more than its subject, or that names no place where it is observed | Every check and measure says what it counts and where: the timer of the mode, watched at its starts and stops (the row L3 of §6.4, M3, M6, phase 2). The idle cost says "of the mode". Other members, found by the coach: the bytes of a refresh (the row L2, M4), the reads of a tick (M7), and M11, which now speaks of the rows of the mode and of a refresh that had begun |
| 2 | §3.2 said a changed buffer is on screen "at most 200 ms later". The poll waits for the answer of the daemon, and does not ask while the client reconnects | low | a time stated as a bound where one step has no fixed time | The 200 ms is a rate of polling, not a bound (§3.2, §6.4). M9 is a target, measured with the client connected and a daemon that answers at once, and it counts the whole time. Other members, found by the coach: the check of phase 2 and risk 11 |

The rounds 4 to 10 were run on texts that grew after round 4. Most of what they changed was taken out of the design on 2026-11-30, by a decision of the user; the end of this section says what was kept and what was not.

Reviewed by: codex (round 4, on commit `7221a854`)

The plan had 16 claims: two on the text that changed after round 3 and on the record (C12, C13), the three that round 3 left unchecked (T1, T9, T16), eight on the code (T19 to T26 of round 1: the buffers, the terminal, the layout, the pipeline, fikra, seven searches, #329, the folders of the project) and three on the files outside this worktree (I3 to I5). The reviewer used 50,549 tokens. It confirmed 13. It checked one in part (T22: the ranges of the plan did not show the arguments that the test stage hands to `bun`). It could not check two, because GitHub was not reachable from its sandbox: the state and the comment of #329 (T25), and the title of #388 (I3). The author had read both with `gh` on 2026-11-29, before the first review; that is the author's reading, not the reviewer's. It ran no test.

Grade of round 4: 10/10. No finding.

| What round 4 left | Where it goes |
|---|---|
| the arguments of `bun` in the test stage (one line of T22) | the plan of round 5 |
| #329 and #388, which the reviewer cannot reach | named in §8.5. The author's reading stands alone |

Reviewed by: codex (round 5, on commit `34d796a4`)

This round read the whole RFC as a document, in seven parts, and no code but one line. The plan had 17 claims: the line left over by round 4 (T22) and 16 on the document checked against itself (D1 to D16), and seven searches on the whole RFC (a thing the mode cannot show; slow when not in use; the editor of the user; the line between the program and the mode; two statements that disagree; a decision; a number without a source). The reviewer used 31,374 tokens. It confirmed 16 claims. It did not fully check one (D10, the row of the index): the limit of characters a line that the plan set hid the end of the row. Of the seven searches, six found nothing and one found a finding.

Grade of round 5: 9/10.

| # | Finding of round 5 | Severity | The class | What changed |
|---|---|---|---|---|
| 1 | §6.2 said "The same key means the same thing in every buffer of the mode". Its table gives `o` two actions: it opens the live output in a run and stops it where the output is shown | low | a general rule stated above a table that has exceptions | The sentence is replaced by a table of three groups of keys: those the same in every buffer (`j`, `k`, `g`); those with one meaning that act by the buffer they are in (`Enter`, `b`, `q`, `Escape`, `o`); and those that act in some buffers only (`r`, `n`, `p`, `c`, `s`, `t`). The round is at the bar, so no coach ran; the class was still looked for by the author. A second member: §6.5 said "Four rules for every action that starts something", and `o` starts a process of the mode's own as a child of the editor. The sentence now names the rules of the processes of the pipeline, and says that `o` is not one |

No coach ran for round 5: the order asks for a coach in a round below 9.

Reviewed by: codex (round 6, on commit `439fc704`)

This round read the whole RFC again and ran the seven searches of round 5 a second time, on the text after the fix of round 5. The plan had 6 claims (C14 to C16 on the text that changed, D10, D12, D13) and the seven searches. The reviewer used 34,084 tokens. It confirmed 5 claims. It marked one wrong (D13): the plan had listed the paragraphs of §6.2 in an order that is not the order of the RFC. That is an error of the plan. The second run of the search for two statements that disagree found three that the first run had not.

The coach ran between the grader and the fix (CODEX/COACH-6.md, read-only). It found five other pairs that disagree, beyond the three of the reviewer.

Grade of round 6: 7/10.

| # | Finding of round 6 | Severity | The class (the coach) | What changed |
|---|---|---|---|---|
| 1 | The plan listed the paragraphs of §6.2 in another order than the RFC | low | an error of the plan | Nothing in the RFC |
| 2 | §6.2 said that a row names its subject "in words before its number". Its example put `#388` and the other numbers first | low | an example that does not follow the rule stated for it | The example puts the words first and the number after. Other members, found by the coach: the rows of the example carried none of the `@run` reference that §6.2 requires at the end of a row (they carry it now); the rule had no case for a row without words (it has one now); and risk 10 described the case of a missing title in other words than §6.2 (both say the same now) |
| 3 | M4 said a refresh of the list reads the state file of each run "and nothing else". §6.2 takes the title of a row from `run.json` and from the spec | medium | a measure or a rule on what a refresh reads that leaves out a source the view needs | §6.2 has a table of what a refresh reads and of what it never does, and says what the mode keeps in memory (two small tables). The row L2 of §6.4 and M4 say the same as that table. Other members, found by the coach: the rule that each buffer "is drawn again from the files at each refresh" against a poll that reads only after a change (§6.2 now says: the tick decides whether a refresh starts; a refresh always reads what the view needs) |
| 4 | The check of phase 2 said "no timer of the mode runs after `q`". In a run opened from the list, `q` goes back to the list, and a buffer of the mode stays open | medium | a rule of life and death that names a key where it should name the event | The event is named: the timer stops when the last buffer of the mode closes. Changed: the check of phase 2, the row L3 of §6.4, risk 2, M6 and Question 12 (c) |
| 5 | Found by the coach, not by the reviewer: the promise of phase 2 covered every change of a run, and the poll watched two files only | medium | a promise wider than what the design detects | §6.3 has a table of what the tick watches (the state file and the folder of each run, the event log of the open run, the root of the runs) and says what it does not watch (the spec). The promise of phase 2 speaks of a watched file. The count is given: 42 files for 20 runs and one open |

Reviewed by: codex (round 7, on commit `5d839af7`)

This round read the whole RFC again and ran the seven searches a third time, pointed at the text that changed after round 6. The plan had 9 claims (C17 to C23 on the text that changed, D12 and D13). The reviewer used 44,508 tokens. It confirmed 8 claims. It marked one wrong (C21): the plan said that a search prints two lines of §9, and it prints three. That is an error of the plan. No claim was left unchecked. The search for two statements that disagree found three, where round 6 had found three and the coach five.

The coach ran between the grader and the fix (CODEX/COACH-7.md, read-only). It found eleven more rules said of a whole set where one member behaves otherwise, and five cases described in two places.

Grade of round 7: 8/10.

| # | Finding of round 7 | Severity | The class (the coach) | What changed |
|---|---|---|---|---|
| 1 | The process `gh issue view`, that gives a title, had no rule saying it stops when the last buffer of the mode closes. The `tail` process had one | medium | something the mode starts that has no rule for its end | §6.2 has one rule: the mode owns its timer, its `tail` processes and its `gh` processes; when the last buffer closes, all stop and what they were going to deliver is dropped. The commands of the program are not owned by the mode: they run in tmux and go on. The idle cost, M3 and the check of phase 2 say that no process of the mode runs then. `o` stops the `tail` and keeps the buffer; the closing of that buffer ends the process too. A title that arrives after the last buffer closed is dropped (risk 10) |
| 2 | "Each buffer is drawn again from the files at each refresh", and the table of what a refresh reads had no row for the output buffer | medium | a rule said of a whole set, where one member behaves otherwise and the exception is not named | The list, the run and the coach buffers are drawn again; the output buffer is fed by its `tail`. The table has a row for it. Other members, found by the coach: `g` in the output buffer (it does nothing there); `Enter` in a coach buffer and in the output buffer (the rows have no reference, so it does nothing); `n` and `p` (in a run only); `o` (the output buffer only); the cursor after a refresh (the nearest row when its row is gone: M10); `run.json` and the spec (read when they exist: a field whose file is absent is shown as absent); the table of what the tick watches (it names its one exception); the two rules of §6.5 (for the processes the mode itself starts); "each phase is usable on its own" (the planned phases 1 to 4); the summary of §0 (a row says what its run is in words when a source gives them) |
| 3 | The board-title row said that a row shows "the number alone until the title arrives". The rule above it puts the heading of the spec before the board | low | one case described in two places, with two results | The row agrees with the rule: a row shows what the sources before give, else the number, else the id. Other members, found by the coach: a run without `run.json` or without a spec (§6.2 says what is shown); what "where a run is" means (§6.2 has a table that names the record behind each word of the example); and "B stops completely" while follow is off (the poll stops and no new refresh starts; a refresh that had begun may land, as M11 says) |
| 4 | The plan said that a search prints two lines of §9; it prints three | low | an error of the plan | Nothing in the RFC |

Changed in the same revision: RFC-048 ended its own review on 2026-11-29, at the cap of ten rounds, with 8/10 by its own record (its commit `8b31e65b`). RFC-049 cites it as proposed and not approved. Its states were read again: it has no state `fixing`, and the table "Where a run is" names its states as they are now.

Changed after the coach, from the author's own read of §6.2, before the next review: `g` is said to act in every buffer but the output buffer (it was "at any time"); `q` and `Escape` are said to leave the mode also in a run opened directly; the table "Where a run is" has a column for the mark of the example, and says that a state the mode does not know is shown by its name; a refresh that had begun ends without writing when the last buffer closes; the header of the example counts "2 wait", since one of the two waits for a call of `next` and not for the user.

Reviewed by: codex (round 8, on commit `5e9ad5a6`)

This round read the whole RFC again and ran the seven searches a fourth time. The plan had 9 claims (C24 to C30 on the text that changed, D12 and D13). The reviewer used 37,205 tokens and confirmed all nine. The search for two statements that disagree found one, and the search for a thing the mode cannot show found one. Both are of one class that no round had reached: a source the RFC names for a thing shown, that nothing in the design obtains, or a promise that the read it names cannot always keep.

The coach ran between the grader and the fix (CODEX/COACH-8.md, read-only). For each of the ten rows of §4 it said what read stands behind the promise, and it found six more members of the class.

Grade of round 8: 7/10.

| # | Finding of round 8 | Severity | The class (the coach) | What changed |
|---|---|---|---|---|
| 1 | §4 promised the stages of one run with their times and retries, and §6.2 read only the last 200 lines of the event log. A long log pushes the first stages out of that window | medium | a promise that the read it names cannot always keep | The run buffer reads its log of steps whole. That log has a line for a step and not for a piece of the output of a model, so it stays short (`adws/README.md:128`; `adws/adw-plan.ts:193-248`; `adws/adw-build.ts:511-567`). Only the raw output of a stage and the logs of a resolve are read from their end. The block "the last events" is gone: the lines of the log are the events. The row L2 of §6.4, the risk 9 and M5 say the same |
| 2 | §6.2 and §6.1 said that where a run is comes from "the answer of `status`", and the table of what a refresh reads had no call that obtains it | medium | a source named for a thing shown, that no read or call obtains | A refresh of the list, or of a run of RFC-048, asks the program: one process for every run of the list at once, through `make-process`. A row says "state: asking", then the state, or "state: no answer". The need is in §6.1 and in Question 10. The tick watches the log of each run of RFC-048, so that a change makes the mode ask again. The process of the question is owned by the mode |

Each row of §4 now has three more cells: how the mode gets the thing and from which phase, and what is shown when the source is absent. Other members of the class, found by the coach, and what became of them: the diff under grade (row 6) has its call, `git diff` through `make-process`, in phase 3, and needs from RFC-048 the commit a run started from; the load and who holds the heavy run (row 8) are read in phase 4, and the swap is not shown, because no command for it was found that works on every system; the third source of a wait (the record of the door) is read in phase 4 with row 8; an approval that waits in fikra is not shown unless Question 7 is answered (c), which needs a registry that does not exist; the option (c) of §6.8 says so; a round without a coach document has no row for one. The count of the watched files is 41 for 20 runs (two a run, and one for the root).

Reviewed by: codex (round 9, on commit `c89dd8a8`)

This round read the whole RFC again and ran the seven searches a fifth time. The plan had 10 claims (C31 to C36 on the text that changed, T31 on four lines of code, D12 and D13). The reviewer used 40,278 tokens. It confirmed 9 claims. It marked one wrong (C31): the plan said that the table of §4 has four columns, and it has five. That is an error of the plan. No claim was left unchecked. The grade fell, and the reason is plain: the fix of round 8 added reads and processes, and each list of the RFC that enumerates such things was not carried to all of them.

The coach ran between the grader and the fix (CODEX/COACH-9.md, read-only). For every process the mode starts and every file a refresh reads it made a table, and it found twenty more members of the class.

Grade of round 9: 6/10.

| # | Finding of round 9 | Severity | The class (the coach) | What changed |
|---|---|---|---|---|
| 1 | §4 promised the events of a run as they happen, and the tick watched the log of steps of a run of RFC-048 only. A change in the log of a run of today was not seen | medium | a thing named in one place and not carried to the others | The watch list is one rule: the tick watches the root, the folder of every run in the list, and every file that an open view reads at each refresh. The exceptions are named in a table of their own: the spec, the raw output of a step, and the result files of RFC-048. The counts are given for two fixtures |
| 2 | The `git diff` and `uptime` processes were started by the mode and were not in the list of what stops when the last buffer closes | medium | the same class | The ownership is one rule, for every phase: the mode owns its timer and every process it starts. The processes are in one table, "What a refresh starts", and the rule names that table and no list of its own |
| 3 | §6.2 said that the mode computes none of the state, and showed "build" for a run of today, which no file holds | medium | a claim that the mode computes nothing, against a word it would have to derive | The row shows a state by its name, as the file or the answer gives it, and the round as the answer gives it. The invented words are gone from the design ("build", "fix", "waits: coach", "waits: you"). The mark of a row is one lookup, printed whole: run, next, wait, done, the state itself when the RFC does not know it. The example shows states by their names |
| 4 | The risk 9 described the files read whole as those with a line for a step, a round or a run. A spec and a coach document are read whole too | low | a description of a set of reads that leaves members out | One rule in four places (§4, §6.2, §6.4, the risk 9 and M5): a stream is read from its end, and every other file is read whole. The mode reads one kind of stream, the raw output of a stage |
| 5 | The plan said that the table of §4 has four columns; it has five | low | an error of the plan | Nothing in the RFC |

Other members, found by the coach and closed in the same revision: the reads and the calls of phases 3 and 4 are in the tables of §6.2 (the buffer of a diff; the load and the record of the door in the header line of the list); the question to the program is one for every run of a root, and a run view asks the same question; the phases of §7 name what they need from RFC-048 (`run.json` for a title and for the diff, the record of the door, a way to see a change in the result files); M4 says that "reads" names the files and counts the processes apart; the resolve logs of a test are no longer said to be read by the mode, since no view shows them. One wrong line was found by the author: the raw output of a stage was cited at `adws/README.md:144`, which is a resolve log. The files are at lines 131, 134, 139, 142 and 148.

Reviewed by: codex (round 10, the last, on commit `a0f49ae8`)

This round read the whole RFC again and ran the seven searches a sixth time. The plan had 8 claims (C37 to C42 on the text that changed, D12 and D13). The reviewer used 39,977 tokens and confirmed all eight. No claim was left unchecked. Of the seven searches, five found nothing: a thing the mode cannot show with the primitives that exist; a process or a timer that runs when no buffer of the mode is open; a path to the socket, the window or the thread of the user; a place where the mode decides; a number without a source. The search for two statements that disagree found two, of the class of round 9.

Grade of round 10: 8/10. The cap of ten rounds is reached with it.

| # | Finding of round 10 | Severity | The class | What changed |
|---|---|---|---|---|
| 1 | The sentence before the table of what a refresh starts says that the buffer is drawn again when an answer arrives. The row of `gh` said that a title shows at the next refresh. Two times for one thing | low | one thing described in two places | The title of the board follows the general rule: when it has arrived, the list is drawn again, if the list is open. Else the row shows it at the next refresh. Changed in the table of §6.2 and in the table of what a row says |
| 2 | §6.6 says that the mode reads the file of the workflows of a project when a run of that project is opened. That read was in neither the table of what a refresh reads nor the rule of what the tick watches | medium | a thing named in one place and not carried to the others (the class of round 9, in a section that the coach of round 9 was not asked to read) | The read is a row of the table of what a refresh reads, in phase 4, and it is named in the rule of what the tick watches. The row of phase 4 in §7 says that the user sees the workflows of the project |

**The end of the review.** No coach ran for round 10 and no grade followed it: the order allows ten rounds. The two findings of round 10 were fixed by the author after the last grade, and nobody graded that fix. So two things are true at once: the last grade on a whole text is 8/10, and the final text differs from the graded one by the two fixes above.

**The grades, and what each one covered.**

| Round | Grade | What the reviewer checked in that round |
|---|---|---|
| 1 | 7/10 | the whole document against itself (11 claims); 2 of 31 claims on the code and on the files |
| 2 | 9/10 | the text that changed and the special buffers (20 claims) |
| 3 | 8/10 | the timer, the files, the server, the terminal client, the major modes, the loader (13 claims) |
| 4 | 10/10 | the rest of the code and the files outside this worktree (16 claims), but not #329 and #388, which the reviewer could not reach |
| 5 | 9/10 | the whole document, with seven searches |
| 6 | 7/10 | the whole document, with the seven searches a second time |
| 7 | 8/10 | the whole document, a third time |
| 8 | 7/10 | the whole document, a fourth time |
| 9 | 6/10 | the whole document, a fifth time |
| 10 | 8/10 | the whole document, a sixth time |

The grades of 9 and 10 were given on parts of the plan (rounds 2 and 4) and on a whole text (round 5) that the later whole-text rounds showed to hold statements that disagreed with each other. No round on the final text reached 9. The claims on the code were checked in rounds 2 to 5 and were not the cause of any finding after round 4: every finding from round 5 on is a statement of the design that disagreed with another statement. The coaches of rounds 1, 3, 6, 7, 8 and 9 ran (CODEX/COACH-1.md, COACH-3.md, COACH-6.md, COACH-7.md, COACH-8.md, COACH-9.md), and each found more members of the class than the grader had named. The records of those rounds say what was found and changed.

**The decision of the user, 2026-11-30: the text is cut back to round 4.**

The first review went on for ten rounds. It reached 9 in round 2 and 10 in round 4, and the grade then fell to between 6 and 8 as the document grew: from round 5 on, every finding was one design statement that disagreed with another. The user decided to cut the document back to what it was in round 4, when codex gave it 10: what the mode shows, its keys, and how it updates. The words of the lead, with the decision: "cut the document back to what it was in round 4, when codex gave it 10: what the mode shows, its keys, and how it updates", and "From the later text keep only what makes the round-4 text true and complete: a correction of a fact that round 4 got wrong, and the decisions and words of the user. Do not keep sentences that add a rule or a limit beyond round 4."

**What was done.**

- The design is the text of commit `7221a854` again.
- Kept from the later text: only the corrections of the table below. Each is the smallest wording that makes a sentence of the round-4 text true. No rule, limit, table, phase or measure was added.
- Everything else that the rounds 5 to 10 had added is out of this RFC. It is listed in [RFC-050](RFC-050-adw-mode-open-parts.md), each part with what it would decide. Every part waits for this RFC.
- The records of the ten rounds above are kept as they were written. Their column "What changed" speaks of texts that are no longer the design.

| # | Where, in the round-4 text | What was false | Shown by | The correction |
|---|---|---|---|---|
| 1 | §6.2, the keys | "The same key means the same thing in every buffer of the mode". The table gives `o`, `Enter`, `b` and `q` an action by buffer | round 5, finding 1 | "A key has one meaning in the mode. The table says in which buffers a key acts, and what it does there." |
| 2 | §6.2, what a row says | "in words before its number". The example puts the number first | round 6, finding 2 | "A row names its subject in words." |
| 3 | §6.2, the third source of a title | "a row shows the number alone until the title arrives". The two sources before it can give words | round 7, finding 3 | Until the title arrives, a row shows what the sources before gave, else the number |
| 4 | §6.2, the reference of a row | "one rule for every row". The example shows no reference, and a row of the output buffer has none | the coaches of rounds 6 and 7 | The rule is for the rows of the list and of a run. Enter does nothing on a row without a reference. The example says that it leaves the references out |
| 5 | §6.2, the refresh | "Each buffer is drawn again from the files at each refresh". The output buffer takes its text from its `tail` | round 7, finding 2 | Each buffer but the output buffer. `g` does nothing in the output buffer |
| 6 | §7, the check of phase 2 | "no timer of the mode runs after `q`". In a run opened from the list, `q` goes back to the list, and a buffer of the mode stays open | round 6, finding 4 | After `q` leaves the mode |
| 7 | §8.2, the measure M4 | "the state file of each run and nothing else". A refresh also reads what gives a row its title | round 6, finding 3 | The sentence says so. The fixture says "and nothing else to read" |
| 8 | §4, row 7 | `adws/README.md:144` was cited for the raw output of a stage. That line is a resolve log | found by the author in round 9 | The lines 131, 134, 139, 142 and 148 |
| 9 | The Related line, §2.2 and §8.5 | RFC-048 was "in writing", at `3ec5f109` | A fact that changed | RFC-048 is proposed and not approved, at `8b31e65b`, the end of its own review |

**The second review.** The order for it: one round on the cut-back text, a coach document before any fix, and a stop at the first round that gives 9 or more. At most two rounds.

Reviewed by: codex (the second review, round 1, on commit `d76cb663`)

The plan had 27 claims: 5 on the cut (C43 to C47), 7 on the design against itself (D1 to D7), 8 on the code (T1 to T8), and seven searches on the design only. The reviewer used 70,799 tokens. It confirmed 26 claims. It did not finish one (C47): the range of the plan for the index stopped before the heading of the table. That is an error of the plan. All eight claims on the code were confirmed again. Of the seven searches, four found nothing: a statement the code contradicts; a path to the socket, the window or the thread of the user; a place where the mode decides; a number without a source.

The coach ran between the grader and the fix (CODEX/COACH-11.md, read-only). It found about twenty more members of the five classes. The constraint of the decision was given to it: a fix is the smallest wording that makes a sentence of the round-4 text true, and it may add no rule, limit, table, phase or measure. Every change below narrows a promise or corrects a wording. None widens the design.

Grade of the second review, round 1: 7/10.

| # | Finding | Severity | The class (the coach) | What changed |
|---|---|---|---|---|
| 1 | Phase 2 promised that a change in a run followed is on screen without a key. The poll watches the state file of each run and the log of the open run only | medium | a promise wider than what the poll detects | The promise names the watched files. The same class, found by the coach: row 5 of §4 (the recent events of an open run), the risk 11, the measure M9, and the fourth row of the summary |
| 2 | §4 promised the stages of one run, and §6.4 reads the log from its end, which can omit the first stages | medium | a promise of a whole history on a read of its end | The promise is narrowed to the recent stages: row 2 of §4, the run buffer of §6.2, and phase 1. The rule of round 4 stays: a log is read from its end. The other way, to read the log of steps whole, would change a rule of round 4. It is the second part of RFC-050 |
| 3 | "Four rules for every action that starts something" include "nothing before RFC-048 step 1", and `o` starts a `tail` in phase 2 | medium | rules said of more than they hold | The four rules are for an action that starts a process of the pipeline. The same class, found by the coach: "each buffer but the output buffer is drawn again at each refresh" (a refreshed buffer is); the cursor after a refresh (it stays when the same reference is still present); "a row carries a reference" (a reference has a fixed form); the row L2 of §6.4 (a refresh reads the files it needs); the idle cost (the claim that no read of the mode runs after the last buffer closed is gone, since a read that had begun can end); "each phase is usable on its own" (each phase adds something usable); "each asks a question" (stop asks); phase 3 needs step 1 of RFC-048; M10; M11 (the list and run rows); "nothing is lost when the buffers are killed" (the buffers show data from files); and the poll, which read a file only after its time changed (a changed time triggers a refresh) |
| 4 | The key table gave `g` "the same" in a detail buffer, and §6.2 says that `g` does nothing in the output buffer | low | a table cell that gives an action to a buffer that cannot do it | The cells of `Enter`, `g` and `n`, `p` for a detail buffer say what happens in a coach buffer and in the output buffer. The sentence on the keys says only that the table says what a key does in each buffer |
| 5 | §3.3 said of the window policy of RFC-047 "Decided by the user", which reads as a decision about this RFC | low | an attribution that does not name its subject | "The user decided it for RFC-047; it is not built." Nothing was added to "Words of the user" |

Three of the nine corrections of the table above were worded again in this round, by the same rule: the first (the keys), the fourth (a reference has a fixed form) and the fifth (a refreshed buffer). The row of the index that said "each usable on its own" says "each adding something usable".

Reviewed by: codex (the second review, round 2, the last allowed, on commit `61ceee03`)

The plan had 19 claims (C48 to C51 on the text, D1 to D7 on the design against itself, T1 to T8 on the code) and the seven searches on the design. The reviewer used 55,280 tokens and confirmed all nineteen claims. No claim was left unchecked. Of the seven searches, five found nothing: a statement the code contradicts; a path to the socket, the window or the thread of the user; a place where the mode decides; a decision of the user about this RFC; a number without a source.

Grade of the second review, round 2: 8/10.

| # | Finding | Severity | What it is | What was done |
|---|---|---|---|---|
| 1 | The table of what a row says gives "the number" as what a row shows while the title of the board is pending. The fourth row of the summary and the risk 10 say "the run id" | low | Two fallbacks for one case. The two sentences were worded again in the round before, from the coach, and the table was not brought to agree | Nothing. The order allows two rounds, and both were used. The table is the fuller statement: the number while the title is pending, and the run id when no source gives words |
| 2 | §4, row 8, promises the load, the swap, and who holds the heavy run. The load and the holder have a source. The swap has none | medium | A promise without a read, in the text of round 4. The coach of round 8 of the first review found it, and the text of that time said that the swap is not shown | Nothing, for the same reason |

**The end of the second review.** The order allowed one round, and a second only if the first was below 9. The first gave 7/10 and the second 8/10. So the bar of 9 was not met on the cut-back text either. The two findings of the last round stand in the design as it was graded: nothing in the design was changed after that grade. This record is the only change after it.

**The decision of the user, 2026-11-30 (the second): fix the two sentences, one review round, then land.** The user decided to fix the two findings that the second review left, to run one review round (with a coach document before any fix, as before), and then to land the RFC on `main` as a proposal, with RFC-050 beside it. The two were fixed in `8c4b14b7`: row 8 of §4 says that the swap is not shown, and a title from the board that is pending shows the number, else the run id. One fact was corrected in the same commit: RFC-048 is on `main` as a proposal.

Reviewed by: codex (the third review, round 1, on commit `8c4b14b7`)

The plan had 26 claims (C52 to C56 on the text, D1 to D7 on the design against itself, T1 to T8 on the code) and the seven searches on the design. The reviewer used 44,657 tokens. It confirmed 25 claims and did not finish one (C55): the cut of the plan hid the end of the row of the index. That is an error of the plan. All eight claims on the code were confirmed again. Of the seven searches, five found nothing.

The coach ran between the grader and the fix (CODEX/COACH-13.md, read-only), under the constraint of the decision of the user.

Grade of the third review, round 1: 8/10.

| # | Finding | Severity | The class (the coach) | What changed |
|---|---|---|---|---|
| 1 | The summary said that a pending title from the board shows "the number, else the run id". §6.2 first shows what the sources before gave | low | a shorter statement of a rule, which gives another result in a case | The summary says: the earlier sources, else the number, else the run id. The same class, found by the coach: row 10 of §4 names the title in `run.json`, and the paragraph under the table counts three sources; the third row of the summary says "some keys"; the risk 2 says "`q` leaving the mode"; the risk 9 cites M5; the risk 11 names the open buffer; M4 names the file sources of a title; row 8 of §4 says that the state of the machine is not shown in the mode; the example no longer gives a missing `run.json` as the reason for an id; "How it is closed" no longer counts two things; follow turned off stops the timer without closing the buffer; the row L3 says that the timer runs while follow is on and a buffer is open; the coach document is opened by Enter on a coach reference |
| 2 | The key table said that `o` in a detail buffer stops the output. The coach buffer is a detail buffer and has no output to stop | low | one cell for two buffers, where the action holds for one | The cell says: stop the output in the output buffer; nothing in the coach buffer |

**The hashes of this record.** A rebase gives every commit of a branch a new hash. The commits named above, from `22a6fd18` on, are those of the branch before it was rebased onto `main`. After the rebase they are not on `main`. The record keeps their old hashes.

Reviewed by: codex (the third review, round 2, on commit `bebdbcce`)

The plan had 20 claims (C57 to C60 on the text, D1 to D8 on the design against itself, T1 to T8 on the code) and the seven searches on the design. The reviewer used 57,492 tokens and confirmed all twenty claims. No claim was left unchecked. All eight claims on the code were confirmed again. Of the seven searches, five found nothing.

Grade of the third review, round 2: 8/10.

| # | Finding | Severity | What it is | What was done |
|---|---|---|---|---|
| 1 | §5.1, the reading L2, says "one small read for each changed file", and §6.4 says that the list reads the state file of each run. A refresh that one changed file started reads every state file | low | A shorter statement of a rule, which gives another result in a case. In the text of round 4 | Nothing: the two rounds that the order allows were used. The smaller wording is "one small read for each file the view needs" |
| 2 | §4, row 6, promises the diff that is under grade, and no buffer and no action of §6.2 and §6.5 shows it | medium | A promise without a read. In the text of round 4. The later text had a buffer of a diff, in phase 3: it is the ninth part of RFC-050 | Nothing, for the same reason |

**The end of the third review.** The order allowed one round, and a second only after a coach if the first was below 9. The two gave 8 and 8. The user decided that the RFC is landed on `main` as a proposal, with RFC-050 beside it, whatever the grade. The two findings above stand in the design as it was graded.

**The grades of the three reviews.**

| Review | Rounds | Grades |
|---|---|---|
| The first, on the text that grew | 10 | 7, 9, 8, 10, 9, 7, 8, 7, 6, 8 |
| The second, on the cut-back text | 2 | 7, 8 |
| The third, after the two fixes | 2 | 8, 8 |
