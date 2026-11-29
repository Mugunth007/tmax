# RFC-042: Agent-aware workspaces — the herdr-style layer (pre-fikra)

**Status:** Proposed 2026-11-27. §3 was DECIDED by the user the same day (the two comments on #363 of 2026-11-27). Brought up to date with main at `51be0464` on 2026-11-30, on the words of the user: "update the herdr-like rfcs and issues according to the current codebase. add a 'herdr' tag to the related issues." No code of it is on main. No design decision of this RFC was taken on 2026-11-30; the decision of that day is on the order of the work (§9). §10 has the record.

Every line number is from the worktree at `51be0464`. Paths are relative to its root. A file named by its name alone was named with its folder earlier in the same row or paragraph.

**Related:** [RFC-014](RFC-014-workspace-system.md) (the workspace system), [RFC-014A](RFC-014A-shell-mode.md) (shell mode), [RFC-014B](RFC-014B-project-mode.md) (project mode), [RFC-047](RFC-047-daemon-as-agent-control-surface.md) (the daemon as a control surface; its §4.9 is the window policy), [RFC-049](RFC-049-adw-mode-in-tmax.md) (the adw mode: a later user of this layer, phase 5), [RFC-050](RFC-050-adw-mode-open-parts.md) (the open parts of RFC-049), [RFC-045](RFC-045-fikra-ollama-backend-tabled.md) (the ollama backend of fikra is tabled), [RFC-013](RFC-013-fikra-ai-harness.md) and [RFC-027](RFC-027-fikra-agent-completion.md) (fikra), [SPEC-097](../specs/SPEC-097-workspace-shell-project.md), [BUG-84](../specs/BUG-84-shell-mode-unusable.md), [ADR-0067](../adrs/ADR-0067-daemon-tmux-observability.md), [ADR-0093](../adrs/ADR-0093-daemon-event-buffer.md), [ADR-0096](../adrs/ADR-0096-unified-observability-daemon-buffer.md), [ADR-0195](../adrs/ADR-0195-workspace-shell-project.md), #351, #362, #363, #364, #365, #366, #389

Each document named here exists on main at `51be0464`, under the path its link gives. BUG-84 is a document, `docs/specs/BUG-84-shell-mode-unusable.md`; its issue is #201, closed. The issues are open (read on 2026-11-30); §9 has the state of #351 and of the five issues of the arc. RFC-045 tables the ollama backend of fikra. No part of this RFC uses that backend, so the tabling changes no part of the plan; what it changes is the word *pre-fikra* in the title (§1).

---

## 1. Problem

tmax can already host agent TUIs (claude, codex) in a terminal. That was verified live on 2026-08-19 (`docs/specs/BUG-84-shell-mode-unusable.md:30-32`, `:33-34`). A fact corrected on 2026-11-30: that terminal is not a window among others. It takes the whole frame, under the status line (`src/client/tui-client.ts:75-86`).

What tmax cannot do is *supervise* them. There is no herdr-style surface where tabs are agent-aware (a state among idle, working, blocked, done and unknown at a glance). There is no call of the daemon for pane control: from outside the window, text reaches a terminal and its screen is read only through `eval` and the primitives of §2. And the workspace/tab hierarchy does not yet model "one tab = one agent session". This arc builds that oversight layer.

It was scoped as the step **before** the full fikra package: everything here (panes, status detection, control verbs) is fikra's substrate, without fikra's hard parts (threads, approvals, backends, streaming).

**What *pre-fikra* means today.** Fikra is on main: the folder `src/tlisp/core/fikra/` holds `backend-claude.tlisp`, `backend-codex.tlisp`, `backend-ollama.tlisp` and `thread.tlisp`, among others. Only its ollama backend is tabled (RFC-045). So this layer is no longer before fikra; it is beside it. Two things of the old sentence stay true: nothing of fikra is needed or changed here (§8), and no part of this RFC uses the backend that RFC-045 tables. Whether fikra will use this layer is not decided.

## 2. What exists (verified 2026-11-30, at `51be0464`)

| Piece | Where | State |
|---|---|---|
| The pseudo-terminal | `src/core/pty.ts:75-89`: `spawn` uses `Bun.spawn({ terminal })`; the handle has `write`, `resize`, `kill`, `onOutput`, `onExit`, `pid` (`:14-29`) | Built |
| The terminal manager, one per editor | `src/core/terminal-manager.ts:14-21` (a terminal is an id, its PTY, its screen, its scrollback, its parser and an `alive` flag); created at `src/editor/tlisp-api.ts:2358` | Built |
| What a user can do in a terminal | `SPC !` or `M-x shell-start` starts one (`src/tlisp/core/commands/shell.tlisp:12-20`, `:41`). Only `$SHELL` is spawned, in a folder given or that of the editor (`src/editor/api/shell-ops.ts:29-40`, `src/core/terminal-manager.ts:57-63`). Text and every key the handler knows, `C-\` excepted, go to the child as bytes (`src/editor/handlers/terminal-handler.ts:13-57`, `:86-91`); a key it does not know is dropped. `PageUp` and `PageDown` go to the child too (`:26-27`). `C-\` returns to the normal mode (`:67-71`; `shell.tlisp:22-27`) and the process goes on running. The PTY follows the size of the editor (`src/editor/editor.ts:3771-3774`) | Built. One terminal is active at a time (`shell.tlisp:8-10`); `SPC !` again starts a new one (`shell.tlisp:16`), and nothing in `src/tlisp` sets `*active-terminal*` again to one left before |
| Where a terminal is drawn | The screen of the active terminal replaces the buffer area of the whole frame (`src/editor/editor.ts:3555-3564`; `src/client/tui-client.ts:75-86`; `src/render/capture-frame.ts:24-30`) | Built. A terminal is not a window: the fields `isTerminal` and `terminalId` of a window exist and nothing sets them (`src/core/contracts/editor.ts:162-163`) |
| The primitives over a terminal | `shell`, `shell-send`, `shell-resize`, `shell-kill`, `shell-get-lines`, `shell-alive-p`, `shell-list` (`src/editor/api/shell-ops.ts:29-140`). `eval` reaches them (`src/server/rpc/router.ts:258`) | Built. `shell-get-lines` returns the visible rows as plain text (`src/editor/api/shell-ops.ts:106-116`); no primitive returns the scrollback |
| The scrollback | The manager keeps a ring of 50,000 lines, fed with the raw output cut at newlines (`src/core/terminal-manager.ts:40`, `:75-82`); the screen keeps its own (`src/core/screen-buffer.ts:130`, `:214-217`). `getScrollbackLines` exists (`src/core/terminal-manager.ts:154-158`) and nothing under `src/` calls it; the screen has a method of the same name (`src/core/screen-buffer.ts:399`), which nothing calls either | Kept, never shown |
| The tab type and the bar | A tab is one buffer: `Tab { id, label, buffer, bufferName? }` (`src/core/contracts/editor.ts:200-206`). The model starts with no tab (`src/editor/functional/model.ts:193`). The bar is drawn only when there is more than one tab (`src/frontend/render/tab-bar.ts:10`; `src/client/tui-client.ts:89-90`, `:134-136`; `src/render/capture-frame.ts:32-33`, `:64-65`) and shows the label of each tab (`tab-bar.ts:16`) | Built as a bar of buffer tabs. No layout tab: a tab holds a buffer, not a window tree |
| The tab primitives and keys | `tab-new`, `tab-close`, `tab-next`, `tab-prev`, `tab-switch`, `tab-list`, `tab-count` (`src/editor/api/tab-ops.ts:20-92`). `gt` and `gT` are bound to `tab-next` and `tab-prev` (`src/tlisp/core/commands/tabs.tlisp:8-9`; `src/tlisp/core/commands/motions.tlisp:498-499`) | Built for the buffer tab. `gt` of today cycles buffer tabs and takes no count (`src/editor/api/tab-ops.ts:50-57`). There is no `:tabnew`, `:tabclose` or `:tabonly`: the command line has no command of that name (`src/tlisp/core/commands/command-line.tlisp:119-128` are its only lines on tabs) |
| Windows | The split tree `LayoutNode` (`src/core/contracts/editor.ts:175-187`), restored with a workspace (`src/editor/editor.ts:2916-2923`; `src/core/window-layout.ts:152`); the chords `C-w s v w W q o r h j k l + - > < =` (`src/tlisp/core/commands/windows.tlisp:82-97`). Issues #260 and #261 are closed | Built |
| Named workspaces | `WorkspaceManager` (`src/core/workspace.ts:100`): create `:189`, list `:400`, load `:454`, save `:747`, delete `:867`, rename `:906`; the files under `~/.config/tmax/workspaces/` (`:42`). The calls `workspace-list`, `-new`, `-switch`, `-save`, `-kill`, `-rename`, `-load`, `-move-window` (`src/server/rpc/router.ts:273-280`; `src/server/rpc/handlers/workspaces.ts:45-53`) | Built. The server holds several workspaces and one is active (`src/server/server.ts:169`, `:368-386`, `:394-399`). `getLoaded`, `isLoaded`, `unload` and `getLoadedNames` of the manager have no caller under `src/` (`src/core/workspace.ts:971`, `:988`, `:995`, `:1011`) |
| The restore of a workspace | Windows, the split tree and tabs are put in place by one function (`src/editor/editor.ts:2915-2926`) | Built |
| The daemon | `connect-frame` is handled before the router (`src/server/server.ts:1234-1279`): it makes a frame for a workspace (`:1273`) and answers `{clientId, frameId, protocolVersion}` (`:1279`). 25 calls go through the router (`src/server/rpc/router.ts:335-341`); the protocol version is 2 (`src/server/rpc/types.ts:49`) | Built. What RFC-047 maps, by its own sections: the launcher §2.2, the server §2.3, the router §2.4, the sweep §2.5, the clients §2.6, the calls §2.8 |
| The commands that start an editor by themselves | `tmax -e EXPR` (`src/cli/launcher.ts:328-336`), `--test` (`:325`, with `ensureDaemon` at `:249`), `--workspaces` and `--workspace-kill` (`:339-348`), `-w NAME` (`:368-384`). The diagnostic flags start nothing (`:240-243`, `:298-303`). With no file and no editor, `tmax` is the one-process editor (`:404`) | As RFC-047 §2.2 maps it. RFC-047 counts its lines at `1c15f4d5`; some moved since: `connect-frame` is `server.ts:1187-1239` there and `:1234-1279` here |
| Process primitives | `make-process` with `:cwd` and `:env`, a filter and a sentinel (`src/editor/tlisp-api.ts:1698`, `:1729-1747`); the exit code reaches the sentinel (`:1906-1907`, `:1915`). `comint.tlisp` runs a REPL in an ordinary buffer (`src/tlisp/core/commands/comint.tlisp:9-21`) | Built |
| Agent-status detection | A search of `src/` for `agent-status`, `agentState`, `processState`, `process-state` and `agent-state` prints nothing | **Nothing** of the engine of §4. What exists is below |
| The exit status of a child of a terminal | `onExit` gives the `code` of Bun's callback (`src/core/pty.ts:85-87`, `:26`). A probe on this worktree on 2026-11-30, `process.exit(N)` through `spawn()`, gives 0 for N = 0, 1, 3 and 7. The file did not change since 2026-08-19 (commit `8b8e1e47`) | Not delivered: #351 is open and true |

**What shows the state of a process or an editor today, and why none of it is the engine of §4.**

| What | Where | Why it is not the engine of §4 |
|---|---|---|
| `shell-alive-p`: the `alive` flag of a terminal, set to false by the exit callback whatever the code | `src/core/terminal-manager.ts:84-86`, `:161-164`; `src/editor/api/shell-ops.ts:122-131` | It tells alive from ended. It does not tell how the process ended, and nothing looks at the output |
| A child of `make-process` reaches its sentinel with its exit code | `src/editor/tlisp-api.ts:1906-1915` | It is about a process started by T-Lisp, not about a terminal in front of a user |
| A fikra thread has a status `idle`, `running`, `error` or `interrupted`; the client shows a spinner row while the thread runs | `src/tlisp/core/fikra/thread.tlisp:212`, `:726`, `:733`, `:750`; `src/client/tui-client.ts:150-155` | It is the state of a thread of fikra, about processes fikra started itself. It names neither a terminal nor the program in front of one |
| The `*daemon*` buffer: connections and disconnections of clients (SPEC-047, ADR-0093, ADR-0096) | `src/editor/runtime/logging-runtime.ts:53-59` | It is a log of connections. #389 asks for more in it: this editor's identity, its windows, the other editors |
| `status`, `clients`, `frames`, `server-identity`: the state of the editor, its connections and its frames, `{mode, pid}` (ADR-0067) | `src/server/server.ts:784-815`, `:743-768`; `src/server/rpc/handlers/lifecycle.ts:28-31` | They describe the editor and its frames. They do not describe the process in a terminal |

None of these looks at the output of a terminal, names the program in front of one, or has the states *working* and *blocked*.

## 3. The workspace/tab layer — DECIDED 2026-11-27

herdr's hierarchy is workspace (project context) → tab (subcontext) → pane (terminal). On 2026-11-27 tmax's hierarchy was workspace (persisted session) → buffer-tab → window, and it still is (§2).

**The four options that were weighed.** They are kept as the record of what was weighed.

| Option | In short | Pros | Cons |
|---|---|---|---|
| A. Grow `Tab` into a layout-tab | A tab owns a window tree and its terminals, over the shared buffer set; switching tabs swaps the layout | Reuses the restore of a workspace and the rendered bar; one editor, one T-Lisp session | Model surgery on a deeply-wired type; all tabs share one buffer list; per-tab terminal ownership is new |
| B. Workspaces are the herdr tabs | Several workspaces loaded at once, the bar drawn over them, each with its own terminals | `WorkspaceManager` already persists, names and hashes; isolation per tab; `-w` exists | Heavier than a throwaway tab; two concepts named "tab"; the cost of a switch |
| C. Daemon-level sessions, one Editor per herdr tab | N editors in one daemon, the client attaches to one | Exact herdr semantics; per-tab agent state | The biggest step; multi-editor daemons are the buggiest area; a cost per tab |
| D. Hybrid, staged | A herdr-tab is a layout-tab (A) inside a named workspace, and can later be promoted to its own workspace or editor (B, C) | The smallest first step, with an upgrade path per tab; persistence untouched | Two concepts must stay honestly named (buffer-tab and session-tab) |

**The decision of the user (2026-11-27).** Tabs are vim tab pages: the layout-tab model, which is option A's runtime shape. Each tab owns its own window tree; windows hold buffers or terminals; switching tabs swaps the whole arrangement; buffers stay shared across tabs. The hierarchy is workspace > layout tab > window. One editor is shared per workspace for now; the promotion of a tab to its own editor is kept as the later stage. Source: the first comment on #363.

| Sub-decision | What was decided |
|---|---|
| 1. The buffer-tab bar | **Removed.** One bar, one meaning: the bar shows layout tabs. Buffers are switched with `SPC b` and the buffer list |
| 2. The keys | **The vim set.** `gt`, `gT` and `{N}gt` switch; `:tabnew`, `:tabclose` and `:tabonly` in command mode |
| 3. The state of a tab | **A working folder, and the memory of its terminals.** Each tab carries a working folder (vim's `:tcd`), used by terminal starts and by find-file. A saved workspace records each tab's terminal commands and working folder; they are restored as stopped terminals. No agent is started again by itself |
| 4. Closing a tab | **A confirmation when the agent is not idle.** A tab whose agent status (the detection of #362) is working or blocked asks before it closes. An idle tab and a tab without a terminal close at once |

Source: the second comment on #363.

**The code of it is not started.** What the code has today, at the places the decision changes:

- The tab type holds a buffer (`src/core/contracts/editor.ts:200-206`); it has no window tree and no working folder.
- `tab-next` and `tab-prev` cycle buffer tabs and read no count (`src/editor/api/tab-ops.ts:50-66`); `tab-new` makes a new buffer (`:25`).
- The bar draws one label per tab (`src/frontend/render/tab-bar.ts:16`).
- The manager spawns `$SHELL` only and takes no command (`src/core/terminal-manager.ts:32-34`, `:57-63`). A saved workspace records no terminal: the word occurs once in `src/core/workspace.ts` and `src/core/contracts/workspace.ts`, in a comment (`src/core/contracts/workspace.ts:21`).

## 4. Agent-status detection (the engine that is new)

The design stands as proposed on 2026-11-27. Per terminal: (1) identify the program in front on PTY spawn (`claude`, `codex`, `zsh`…); (2) classify the output into idle / working / blocked / done / unknown: a spinner or a "Working…" line → working; a permission dialog ("Allow…? ❯ 1. Yes") → blocked; a prompt at rest → idle; the end of the child → done; (3) optionally parse the statusline row of the agent itself (model, `ctx:%`) for the label of the tab. It is tested from recorded output fixtures, as the fikra suite does.

**What is known today that it must respect.**

- **The frames and the window policy of RFC-047 §4.9.** RFC-047 records that the user decided the policy on 2026-11-29 (`docs/rfcs/RFC-047-daemon-as-agent-control-surface.md:3`). A frame belongs to its client (part 1). Typing into the window of a human needs the permission of that human (part 3). Reading the frame of another client stays allowed (part 1). The detection reads the output of a terminal, so it types into no window. The code of §4.9 is not on main: `request-frame` and `client-drop`, the two new calls it names (`docs/rfcs/RFC-047-daemon-as-agent-control-surface.md:686`, `:765`), are in no file under `src/`.
- **The names of the states.** This section and #362 name five: idle, working, blocked, done, unknown. The text above gives a rule for four of them. When a terminal is `unknown` is not written; that rule belongs to #362. The code has another set of names for a fikra thread (§2); this RFC keeps its five and decides nothing for fikra.
- **What the manager keeps per terminal.** The id, the PTY, the screen, the scrollback, the parser and the `alive` flag (`src/core/terminal-manager.ts:14-21`). All the output of a terminal passes through one function per terminal (`:75-82`), which is where a classifier can read it. The exit callback only sets `alive` to false (`:84-86`). The instance keeps no name of a program (`:14-21`). The pid is on the handle (`src/core/pty.ts:28`, `:92`).
- **Whether #351 is still its prerequisite.** Yes, for `done` with its status. The manager can already tell alive from ended through `alive`; it cannot tell an exit from a signal, nor which status, and that is what #351 is for (`src/core/pty.ts:85-87`; §2). By the decision of the user on 2026-11-30, #351 goes to the burn-down as a bug before the arc (§9).

## 5. Status chrome

**One bar with one meaning.** The buffer-tab bar is removed by sub-decision 1 of §3: the bar shows layout tabs.

What the bar and the status line are today:

- **The bar** is the first row, only when there is more than one tab (`src/client/tui-client.ts:89-90`, `:134-136`). It shows the label of each tab, cut at 16 cells; the active tab is in reverse video and the others are dim (`src/frontend/render/tab-bar.ts:16-30`).
- **The status line** is the last row, in every frame (`src/client/tui-client.ts:158`; in a terminal frame `:82`). It shows the mode at the left, the name of the file or of the buffer in the middle, and `L`, `C`, the major mode and the lighters at the right (`src/frontend/render/status-line.ts:25-39`).

The design stands as proposed: the label of a tab gains a status glyph or color and the name of the process (the model and `ctx:%` when they are parsed); the status line gains a segment for the focused terminal. The sidebar of herdr (its agent section) stays out of this arc.

## 6. Control surface (the calls for automation)

**The first group: what the daemon offers today, as RFC-047 maps it.**

- Frames. `connect-frame` makes a frame for a workspace (`src/server/server.ts:1234-1279`); `frames` lists them and `render-state` gives the state of one (`src/server/rpc/handlers/frames.ts:181-182`, `:73`); `capture` takes a `frameId` (`:95`).
- Keys into a frame. `keypress` takes a `frameId` (`src/server/rpc/handlers/editing.ts:229-251`). `tmaxclient` has `--frame` for `--key`, `--keys`, `--insert`, `--eval`, `--command` and `--save` (`src/client/cli.ts:226-229`); the frame is passed to the daemon at `:449`, `:468`, `:476`, `:488`, `:512`, `:534` and `:616`.
- `eval` runs T-Lisp (`src/server/rpc/router.ts:258`). Through it, text reaches a terminal with `shell-send` and its visible rows are read with `shell-get-lines` today (`src/editor/api/shell-ops.ts:46-60`, `:106-116`).
- The workspace calls, eight (`src/server/rpc/router.ts:273-280`).

RFC-047 §4.4 names what is missing: the call `wait`, a code per kind of failure, and more; §4.7 asks for a read-only connection. RFC-047 counts its lines at `1c15f4d5` (§2).

**The second group: what this arc adds.** None of it is on main as a call: the list of the calls the router handles has none of these names (`src/server/rpc/router.ts:335-341`).

- Tab calls: create, close, rename, list, focus. The primitives `tab-*` of today are those of the buffer tab (`src/editor/api/tab-ops.ts:20-92`).
- Pane calls: send text, send keys, read. Part is there as primitives of T-Lisp (`shell-send`, `shell-get-lines`). Missing: a call by that name, keys as keys (the table from a key to bytes is in the path of a key pressed in the window only: `src/editor/handlers/terminal-handler.ts:13-57`), and a read of the scrollback (§2).
- Waits: `wait output`, `wait agent-status`. Nothing of either exists.

**The third group: the rules that bind both.**

- The window policy of RFC-047 §4.9: a frame belongs to its client; typing into the window of a human needs the permission of that human; reading stays allowed (§4).
- A pipeline run never uses the default socket. It is the standing rule of every test command (`docs/learnings.md:312`). The pipeline does not apply it in its own code today: no file under `adws/` contains `TMAX_SOCKET`, and RFC-049 §3.5 records that its test stage sets no private socket (`docs/rfcs/RFC-049-adw-mode-in-tmax.md:209`). RFC-048 records that the wrapper of the tests refuses a private socket that names the default one, and asks the same for the pipeline (`docs/rfcs/RFC-048-the-pipeline-as-a-program.md:449`).

This is what lets a lead tab drive worker tabs inside tmax — the workflow herdr hosts today.

## 7. Terminal normal mode

RFC-014A designed a `C-\` normal mode over the scrollback of a terminal (`docs/rfcs/RFC-014A-shell-mode.md:130`, `:139-142`). Three things were to exist in it. None exists today.

| Thing | Today |
|---|---|
| Scroll | **Not built.** `PageUp` and `PageDown` go to the child (`src/editor/handlers/terminal-handler.ts:26-27`). No code shows the scrollback (§2) |
| Search (`/`, `?`, `n`, `N`) | **Not built.** The handler of the terminal mode has no key for it: it handles `C-\` itself, sends the other keys it knows to the child, and drops a key it does not know (`src/editor/handlers/terminal-handler.ts:63-92`) |
| Yank (`y y`) | **Not built.** Same handler; nothing copies from a terminal |

`C-\` exists and does something else: it leaves the terminal mode and returns to the normal mode of the editor (`src/editor/handlers/terminal-handler.ts:67-71`; `src/tlisp/core/commands/shell.tlisp:22-27`). It does not enter a mode over the scrollback.

What BUG-84 put in place and still stands: the entry (`src/tlisp/core/commands/shell.tlisp:12-20`), keys to the PTY (`src/editor/handlers/terminal-handler.ts:86-91`), `C-\` back, the status line in a terminal frame (`src/client/tui-client.ts:82`). The acceptance criterion of SPEC-097 that names this mode is unchecked (`docs/specs/SPEC-097-workspace-shell-project.md:170`).

This is the capability to read a busy pane. #366 finishes it.

## 8. Dependencies and out of scope

**Dependencies.**

- **#351**, the exit status of a child of a terminal (§4, §2). By the decision of the user on 2026-11-30 it goes to the burn-down as a bug, before this arc (§9). It is a dependency of the detection engine (§4) and of the control verbs (§6); RFC-047 §3.4 reads the second so (`docs/rfcs/RFC-047-daemon-as-agent-control-surface.md:313`).
- **The code of the window policy of RFC-047 §4.9**, for a pane call that types. RFC-047 records the policy as decided (`docs/rfcs/RFC-047-daemon-as-agent-control-surface.md:3`); its code is not on main (§4).

**Users of this layer.**

- **RFC-049**, the adw mode. It would be a user in phase 5: "The agents inside tmax", where an agent works in a terminal of tmax next to the buffer of the mode. That phase waits for its Question 6, on this RFC (#362 to #366), on #351 and on the window policy of RFC-047 §4.9 (`docs/rfcs/RFC-049-adw-mode-in-tmax.md:541`). RFC-049 does not depend on this RFC (`:507`).
- **#389**, the `*daemon*` buffer: this editor's identity, its windows, the other editors on the machine. It carries the label `herdr`.

**Out of scope.** Everything fikra (threads, turns, approvals, backends, streaming, checkpoints): its modules are on main (§1), and this RFC changes none of them. External openers, file previews, theming.

## 9. Decomposition

| Issue | Unit | State on the board on 2026-11-30 | What it waits for |
|---|---|---|---|
| #351 | The exit status of a child of a terminal: `onExit` gives 0 for each of the four statuses tried (0, 1, 3, 7) | Open. `bug`, `test`, `theme:tui-client`, `herdr`. It has no `blocked` label | Its turn in the burn-down |
| #362 | Agent-status detection (§4) | Open, `blocked`, `herdr` | #351, for `done` with its status; and the working tab of the arc |
| #363 | Layout tabs (§3) | Open, `blocked`, `herdr` | The working tab of the arc. The decision is taken |
| #364 | Status chrome (§5) | Open, `blocked`, `herdr` | #363 and #362, as its body says |
| #365 | Control verbs (§6) | Open, `blocked`, `herdr` | #363 for the tab calls and #362 for `wait agent-status`. Its body says that send and read on the single terminal of today could land earlier |
| #366 | Terminal normal mode (§7) | Open, `blocked`, `herdr` | The working tab of the arc. It depends on no other issue |

All five issues of the arc carry the label `blocked`, and #389 carries `herdr`.

**The decision of the user on 2026-11-30: #351 now, the arc later.** The comment on #351 that records it, quoted:

> **Decision of the user (2026-11-30):** this issue leaves the `blocked` label. The burn-down tab takes it up as a bug, in the order of the burn-down (no priority label, so after the labelled groups, lowest number first). The other five issues of the herdr-style layer (#362 agent-status detection, #363 layout tabs, #364 status chrome, #365 control verbs, #366 terminal normal mode) stay blocked and get their own working tab as one spec-arc when the burn-down ends. The label `herdr` marks the layer (RFC-042, brought up to date with the code today).
>
> If this turns out to be a limit of Bun's terminal exit callback and not a defect in tmax, do not work around it silently: say so with the evidence, label it `blocked` with a comment, and go on.

**The order that follows from the dependencies, as this RFC sees it.** #351 comes first, in the burn-down. Then #362 and #366, which need no other issue of the arc (#362 needs #351). Then #363. Then #364 and #365. The order is the lead's to set. No issue was taken up on 2026-11-30.

## 10. The record

- **2026-11-27.** Proposed. §3 decided by the user the same day: layout tabs as vim tab pages, with the four sub-decisions (the comments on #363).
- **2026-11-30.** Brought up to date with main at `51be0464`, on the words of the user quoted in the status line. Every row of §2 was read again in the code. The label `herdr` is on #351, #362 to #366 and #389. By the decision of the user, #351 leaves `blocked` and goes to the burn-down; #362 to #366 stay blocked (§9). No code.
