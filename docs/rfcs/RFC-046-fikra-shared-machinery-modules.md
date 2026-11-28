# RFC-046: Agent shared machinery — modules under `core/agent/` for what every backend does for an action

**Status:** Accepted as the plan by the user on 2026-11-29; not implemented; the implementation starts after the small-issue burn-down.

**Related:** `src/tlisp/core/fikra/backend-ollama.tlisp`, `src/tlisp/core/fikra/checkpoint.tlisp`, `src/tlisp/core/fikra/revert.tlisp`, `src/tlisp/core/fikra/diff.tlisp`, `src/tlisp/core/fikra/adapter.tlisp`, `src/tlisp/core/fikra/approvals.tlisp`, `src/tlisp/core/fikra/mode.tlisp`, `src/tlisp/module-loader.ts`, `bin/tmax-mcp-confirmation.ts`, `test/unit/fikra-backend-ollama.test.ts`, RFC-045 (in preparation: it tables the ollama backend and moves that test out of the default run), RFC-029 §8.1 (the native loop), RFC-027 §D6 (checkpoints), #217, #218, #305, #306

Every line number in this RFC is from the tree at `c0517dd6`. A later change to one of these files moves them. Short names: a name written `revert-latest-action` is `fikra-ollama-revert-latest-action`; `backend-start-turn` is `fikra-backend-ollama-start-turn`. Paths without a directory are under `src/tlisp/core/fikra/`.

---

## Decisions of the user, 2026-11-29

The user read the plan of 2026-11-28 and decided five points. Each quote is the text the lead gave. The line under each quote says where this RFC carries it out.

1. > The shared modules live in a NEW top folder named core/agent/. The RFC grows by the one change this needs in the TypeScript module loader (it knows four prefixes today); describe that change as part of the plan, and check what else assumes a module lives under one of the four prefixes.

   §3.2 and §3.3: six modules under `src/tlisp/core/agent/`, named `agent/<name>`. §3.4: the change in the loader, and the list of what else depends on a prefix. Migration step 0.

2. > The Claude and codex backends share, in two steps. Step one: the viewer's turn revert (SPC a R) and the revert of the latest action (SPC a C-r) go through the shared modules for all three backends. Step two: the Claude and codex backends also record an action for each edit, write and shell command, so that every mutating action has a checkpoint, as ollama has today; step two first answers the open question of section 3.6 (is the Claude stream early enough to record before the command runs), and says what is done if it is not.

   §3.8 and migration step 8: the turn revert goes through the shared restore. §3.9 and migration step 9: the answer on the stream, and the record of an action for each call. For codex the answer is that it cannot be done on the surface the backend uses today (§3.9).

3. > The key SPC a C-r stops loading the ollama backend and runs the revert from the shared module; the plan must include a test that the backend switcher still loads the ollama backend when the user selects it.

   §3.7 and migration step 5, with the test `test/unit/fikra-backend-switcher.test.ts`.

4. > The tabled test uses the new names for its 99 calls; no old-name aliases stay in the backend.

   §4.1 (e).

5. > All seven steps.

   §4.3: steps 1 to 7 move the code. Steps 8 and 9 come from decision 2.

**My choices inside the decisions.** These are mine. The user did not decide them.

- The functions of the new modules are named `agent-…`, as `stagehand-…` names the functions of `stagehand/` (`stagehand/status.tlisp:549`). The four functions that go into `checkpoint.tlisp` keep the prefix `fikra-checkpoint-`.
- The new modules require three fikra modules: `fikra/thread`, `fikra/event` and `fikra/checkpoint` (§3.5).
- The backend switcher loads the ollama backend when the switcher is first used, not when fikra starts (§3.7).
- In step 8 the viewer keeps its own per-path guard. The all-or-nothing guard of the action revert does not come to the turn revert.
- In step 9 the Claude backend records an action only for a call that passes the gate.

## 0. Summary

`backend-ollama.tlisp` holds two kinds of code.

- The ollama backend. It talks to the ollama server, reads its stream, runs the adapter contract and the tool loop. 109 of its 208 definitions.
- Code that is not the ollama protocol. It wraps a shell command and records what the command changed. It reports what a checkpoint cannot hold. It keeps the list of recorded actions and reverts the latest one. It checks that a path stays inside the working directory. It builds the history that is sent to the model. 99 definitions, 1,794 of the 3,632 lines.

The plan moves the second kind out of the backend:

- Five shared modules and one extension of `checkpoint.tlisp`. They name no backend, no model and no transport in their code.
- One more module for the history builder. It has one user today, the ollama backend.
- After the move `backend-ollama.tlisp` has about 1,850 lines. The largest new module, `agent/actions`, has about 605.

Then the two sharing steps of decision 2:

- Step 8. The viewer's turn revert (`SPC a R`, and `r` in the viewer) uses the shared restore. From then on no revert of fikra writes the git index.
- Step 9. The Claude backend records an action for each call that passes the gate. The codex backend cannot do it yet, because it has no gate and no start event for a file change.

The migration has ten steps. Each step that moves code has a test file written before the move and a line-by-line check of the moved code.

## 1. How I read the request

The user wrote on 2026-11-28: "refactor the ollama into proper, smaller, modules. Especially, the modules used by other packages." On 2026-11-29 the user decided the five points above.

- **"The ollama"**: `backend-ollama.tlisp`.
- **"Other packages"**: the other backends (`backend-claude.tlisp`, `backend-codex.tlisp`); the rest of fikra (`diff.tlisp`, `worktree.tlisp`, the viewer and the thread modules); and `stagehand/`. The decisions settle where the modules live and which packages use them first.
- **"Used by other packages"**: a module whose code names no backend, no model and no transport, and that another package can call after one `require-module`.
- **RFC-045** tables the ollama backend. This RFC is about the shape of the code. The two do not depend on each other. Decision 3 keeps the backend selectable.


## 2. The file today

### 2.1 Measurements

| Measure | Value | Where |
|---|---|---|
| Lines | 3,632 | `backend-ollama.tlisp` |
| Bytes | 194,570 (190 KiB) | same |
| Definitions | 208: 170 `defun`, 38 `defvar` | Appendix A lists all 208 |
| Lines that are only a comment | 1,165 | same |
| Section headings | 2, at lines 253 and 418 | same |
| Exported names | 33 | `backend-ollama.tlisp:2-21` |
| Commits that touch the file | 100, all between 2026-11-21 and 2026-11-24 (25, 50, 17, 8 per day) | `git log -- src/tlisp/core/fikra/backend-ollama.tlisp` |
| Lines that contain "checkpoint", "revert", "snapshot" | 68, 77, 24 | same |
| Same three words in `backend-claude.tlisp` | 1, 0, 0 | `backend-claude.tlisp:671` |
| Same three words in `backend-codex.tlisp` | 0, 0, 0 | |
| Size of the other two backends | 779 and 320 lines | `wc -l` |

The five largest functions. The count in brackets includes the comment block above the function.

| Function | Lines | With comments |
|---|---|---|
| `bash-sentinel` | 149 (1463–1611) | 157 |
| `backend-decide-inner` | 130 (3,304–3,433) | 138 |
| `revert-latest-action` | 120 (2,202–2,321) | 122 |
| `report-outside-checkpoint` | 117 (1158–1274) | 124 |
| `snapshot-wrap` | 80 (770–849) | 88 |

All numbers the lead gave are right. The function sizes in the order count the comment block, so both counts are in the table.

### 2.2 Ten responsibilities

I read the whole file and put every definition in one of ten groups. Appendix A has the full table: every function and variable, its lines, the variables it reads and writes, who calls it, and where it goes.

| Group | What it does | Forms | Lines of code | Goes to |
|---|---|---|---|---|
| A. Transport | The `/api/chat` request, the request records, the NDJSON stream, the reply. | 47 | 456 | stays |
| B. Adapter and turn state | Start, abort, park, decide, resume, the test seeds. | 33 | 430 | stays |
| C. Tool loop | The messages accumulator, the rounds, the dispatch to bash, edit and read. | 13 | 298 | stays |
| D. Async command | The spawn, the per-process records, the filter, the sentinel, the resume. | 9 | 276 | stays, except the output contract |
| E. Snapshot wrap and scan files | The shell text around a command; the readers of its files; the output contract. | 21 | 262 | `agent/action-snapshot` (18 forms); 3 forms go to `fikra/checkpoint` and `agent/action-checkpoint` |
| F. Action checkpoint and coverage report | One action's captures; the seal of a snapshot pair; what the trees cannot hold. | 12 | 271 | `fikra/checkpoint`, `agent/action-coverage`, `agent/action-checkpoint` |
| G. Action ledger and action revert | The recorded pairs, their file, the revert, the end-of-turn guidance, the pre ref of the approved command in flight. | 34 | 473 | `agent/actions` |
| H. Path guard, edit preview, small helpers | The containment check; the `- old` / `+ new` preview; `alist-get`. | 10 | 88 | `agent/path-guard` (3 forms); the rest stays |
| I. Tool-exchange store | The per-round tool fragments and their file. | 7 | 70 | `agent/history` |
| J. History builder | The thread's log as the messages sent to the model. | 22 | 236 | `agent/history` |
| Total | | 208 | 2,858 | 99 forms move, 109 stay |

Two facts about the map:

- The file is in no order. `bash-body` is at line 673, `json-string` at 2,818, `alist-get` at 3,266. The action code sits between the tool code: lines 659–1439 and 1884–2,403.
- The comment blocks name 52 rounds (`r106` to `r162`). The code of one round is spread over several groups.

### 2.3 What loads the file, and who uses its names

Three things load `fikra/backend-ollama`:

| Who | Where |
|---|---|
| The key `SPC a C-r` | `mode.tlisp:148` |
| The test | `test/unit/fikra-backend-ollama.test.ts:106` |
| The live script | `scripts/fikra-ollama-chat-live.sh:77` |

`fikra-start` loads `backend-claude` and `backend-codex` only (`mode.tlisp:56-57`). So a normal session never loads the ollama backend until the user presses `SPC a C-r`.

The file's top level registers two things (`backend-ollama.tlisp:45-46`, `:3629`): the `fikra-http-owners` keymap, if it is not there yet, and the backend name `ollama`. The second is a side effect of the key: after `SPC a C-r`, the ollama backend is a registered backend.

Outside the file, its names are used in four places:

| User | Names | Count |
|---|---|---|
| `mode.tlisp:148` | `revert-latest-action` | 1 |
| The test | 20 names | 347 lines |
| The live script | `backend-model-get`, `backend-set-model` | 2 |
| Every other file under `src/` | none | 0 |

14 of the 33 exported names move. The test calls 11 of them directly, 99 calls on 97 lines. The other three (`path-contained-p`, `record-action-pair`, `last-action-stash-get`) are called by the backend only:

| Name | Calls in the test |
|---|---|
| `revert-latest-action` | 52 |
| `scan-paths` | 9 (3,951–3,961, 4,009, 4,012) |
| `action-state-reset` | 6 |
| `report-outside-checkpoint` | 5 (4,104–4,260) |
| `outside-scan` | 5 (4,027–4,048) |
| `action-checkpoint` | 5 (2,903–2,921, 3,054, 3,059) |
| `action-posts-get` | 3 |
| `list-hash` | 2 (4,027, 4,038) |
| `history-messages` | 8 (369, 419, 999, 1000, 1810, 1834, 1848, 1913) |
| `exchanges-file-get` | 2 |
| `tool-exchanges-reset` | 2 |

### 2.4 How the adapter reaches the backend

The adapter builds a function name from the backend name and calls it with `funcall`. There is no table of functions.

| Contract function | Called from |
|---|---|
| `fikra-backend-<name>-available-p` | `adapter.tlisp:39-45` |
| `fikra-backend-<name>-capabilities` | `adapter.tlisp:50-56` |
| `fikra-backend-<name>-start-turn` | `adapter.tlisp:130-139` |
| `fikra-backend-<name>-abort` | `adapter.tlisp:141-147` |
| `fikra-backend-<name>-pending-p` | `adapter.tlisp:152-160` |
| `fikra-backend-<name>-decide` | `adapter.tlisp:162-182` |

The other exported names are not part of the contract. `backend-http-filter` is named in the `http-request` call (`backend-ollama.tlisp:350-354`). `backend-complete` is routed through the `fikra-http-owners` keymap (`backend-ollama.tlisp:367-369`; the dispatcher is `event.tlisp:1820-1827`). `backend-seed` and the `-get` names are seams for the test (`backend-ollama.tlisp:224-247`, `:3,606-3,621`). `backend-seed-unused` (`:3,623-3,626`) is defined and not exported, and nothing calls it.

None of the six contract functions moves.

### 2.5 The shared modules that exist, and how the ollama code relates to each

The ollama code does all three: it calls `checkpoint.tlisp`, `thread.tlisp`, `event.tlisp` and `approvals.tlisp`; it has extended `checkpoint.tlisp`; and it holds a second implementation of "revert" next to two older ones.

#### checkpoint.tlisp — the ollama code calls it and has extended it

460 lines. It exports 17 names (`checkpoint.tlisp:2-10`). It makes a checkpoint ref from a working tree: `git add -A` into a temporary index, `write-tree`, `commit-tree`, `update-ref` (`checkpoint.tlisp:109-121`).

| User | Where | What |
|---|---|---|
| `thread.tlisp` | `:810`, `:966` | the turn's baseline and completion ref, for every backend |
| `worktree.tlisp` | `:152`, `:193` | a completion ref |
| `revert.tlisp` | `:26` | requires it, calls nothing in it |
| `backend-ollama.tlisp` | 17 lines, 8 names | see the table below |

| What the ollama code calls | Lines in `backend-ollama.tlisp` |
|---|---|
| `fikra-checkpoint-set-emit-act` | 1006, 1016, 1531, 1534 |
| `fikra-checkpoint-set-emit-stage` | 1007, 1015 |
| `fikra-checkpoint-set-emit-owner` | 1005, 1017, 1115, 1117, 1124 |
| `fikra-checkpoint-capture` | 1009 |
| `fikra-checkpoint-last-ref-name-get` | 1010, 2,024 |
| `fikra-checkpoint-emit-act-get` | 1105 |
| `fikra-checkpoint-disable-p` | 1096 |
| `fikra-checkpoint-pair-trees` | 1116 |

`checkpoint.tlisp` was extended for the ollama action path. Its own comments name the same rounds as the ollama file:

| In `checkpoint.tlisp` | Lines | Why it exists |
|---|---|---|
| `fikra-checkpoint-emit-act`, `set-emit-act`, `emit-act-get` | `:48-54`, `:125-131` | the action's id on a capture event (r157, r158) |
| `fikra-checkpoint-emit-stage`, `set-emit-stage`, `stamp-fields` | `:133-146` | "pre" or "post" on the event (r161) |
| `set-emit-owner`, `fikra-checkpoint-emit-owner` | `:148-152`, `:157-160` | the event goes to the owner thread from a callback (r134e) |
| `fikra-checkpoint-last-ref-name`, `last-ref-name-get` | `:154-156`, `:456-457` | the name a caller pairs (r142, r146) |
| `fikra-checkpoint-ref-tree` | `:274-284` | a ref from a tree that already exists (r155) |
| `fikra-checkpoint-pair-trees` | `:300-327` | the pre and post refs of one action from two trees (r155) |
| the `action` kind | `:197`, `:358` | the ref suffix `-a<N>` (r134) |

A second layer sits in the ollama file, on top of these. It is generic and it does not name ollama:

| In `backend-ollama.tlisp` | Lines | What |
|---|---|---|
| `action-capture` | 1003–1018 | one throw-safe capture: sets owner, act and stage, captures, clears all three |
| `capture-threw` | 1020–1032 | the `checkpoint-error` event when a capture throws |
| `checkpoint-failed` | 1039–1048 | the `checkpoint-error` event and the status for a failed action checkpoint |
| `hex40-p`, `hex40-scan` | 977–986 | a tree name is 40 hex digits before it reaches a shell command. `fikra-checkpoint-hex40-scan` (`checkpoint.tlisp:286-290`) is the same function |

#### revert.tlisp — a first revert, used by nothing under src/

192 lines. It exports `fikra-revert`, `fikra-revert-paths`, `fikra-diff-command`, `fikra-diff-stat`, `fikra-revertable-p` (`revert.tlisp:2-3`). No file under `src/` requires it and no file calls its names. The only user is `test/unit/fikra-revert.test.ts`.

It reverts one turn. It does not call the ollama code, and the ollama code does not call it. Both restore files from a ref, with different rules:

| | `revert.tlisp` | the ollama action revert |
|---|---|---|
| Unit | one turn (`fikra-revert`, `:128-180`) | one action (`revert-latest-action`, `backend-ollama.tlisp:2,202-2,321`) |
| Restore command | `git checkout <ref> -- <path>` (`:164`) | `git restore --source=<ref> --worktree -- <path>` (`backend-ollama.tlisp:2,367`) |
| Writes the index | yes (`checkout` writes it) | no (`:2,348-2,353`) |
| Divergence check | against the completion ref (`:96-112`) | against the pre ref or the post ref, and the index (`:2,167-2,182`) |
| Paths | from `git diff --name-status` (`:28-31`) | from `git diff --name-only -z`; an edit restores only its own file (`:2,227-2,245`) |

#### diff.tlisp — the turn revert that the keys use

868 lines. The keys `SPC a d`, `SPC a R` and `SPC a n` load it (`mode.tlisp:140`, `:143`, `:152`). It has the third implementation of a revert: `fikra-diff-revert-turn` (`diff.tlisp:516`), `fikra-diff-revert-completed-exec` (`:560-605`), `fikra-diff-restore-one` (`:612-665`), `fikra-diff-restore-live-one` (`:727-764`). It restores with `git checkout <ref> -- <path>` (`:644`, `:657`, `:742`), so it writes the index. It does not call the ollama code.

So fikra has three restores today: `revert.tlisp` (unused), `diff.tlisp` (the turn), and the ollama action revert (an action). They share no function.

#### approvals.tlisp, modes.tlisp, adapter.tlisp — the ollama code calls them

| Module | What the ollama code calls | Line in `backend-ollama.tlisp` |
|---|---|---|
| `approvals.tlisp` | `fikra-approval-risk` (`:412`) | 625 |
| | `fikra-approval-target` (`:192`) | 640 |
| | `fikra-approval-baseline-ref` (`:125`) | 648 |
| | `fikra-approval-resolve-guard` (`:64`) | 3,286 |
| | `fikra-approval-abort-pending` (`:530`) | 3,597 |
| `modes.tlisp` | `fikra-effective-mode` | 646 |
| `adapter.tlisp` | `fikra-register-backend` (`:33-37`) | 3,629 |

`approvals.tlisp` calls back into the backend. The answer path goes `fikra-approval-answer` (`approvals.tlisp:550-564`) → `fikra-backend-decide` (`adapter.tlisp:162-182`) → `backend-decide` (`backend-ollama.tlisp:3,281-3,288`). The parked call itself is the ollama backend's own state: `parked-call`, `parked-rest`, `parked-acc`, `parked-thread`, `batch-calls`, `last-parked-calls` (`backend-ollama.tlisp:100-149`). It is not a copy of something in `approvals.tlisp`; `approvals.tlisp` holds a different pending thing, a mediate from the MCP bridge.

#### thread.tlisp and event.tlisp — called everywhere

| Module | From `backend-ollama.tlisp` |
|---|---|
| `thread.tlisp` (987 lines) | 13 functions: `current`, `focus`, `status`, `status-set`, `turn-begin`, `turn-end`, `turn-count`, `working-dir`, `working-dir-of`, `field`, `field-root-of`, `dirname`, `shq` |
| `event.tlisp` (1,827 lines) | 9 functions: `emit`, `emit-batch-for`, `emit-held-for`, `flush-undelivered`, `events-of`, `get`, `get-str`, `in-range-p`, `tombstone-ranges` |

`thread.tlisp` owns the turn checkpoint for every backend: the baseline ref at turn begin (`thread.tlisp:808-811`) and the completion ref at turn end (`:962-966`).

#### modules with no relation to the ollama code

`worktree.tlisp`, `workflow.tlisp`, `chat.tlisp`, `plan.tlisp`, `skills.tlisp`, `capture.tlisp`, `threads.tlisp`, `thought.tlisp`, `transient.tlisp`, `context.tlisp`, `backend-pausing.tlisp`, `backend-replay.tlisp`, `ghost.tlisp`, `diff-face.tlisp`: no call in either direction. `stagehand/` (six modules, 3,022 lines): no call in either direction. Both `stagehand/status.tlisp` and `thread.tlisp` define a shell-quoting helper (`stagehand/status.tlisp:549-560`, `thread.tlisp:103-111`). I did not compare the two.

### 2.6 Three ways to snapshot a working tree

| Way | Where | Command | Result |
|---|---|---|---|
| A checkpoint ref | `checkpoint.tlisp:109-121` | `git add -A` into a temporary index, `write-tree`, `commit-tree`, `update-ref` | a ref under `refs/fikra/` |
| The turn baseline tree | `thread.tlisp:848-850` | `git stash create` | a commit sha, or `HEAD` |
| The snapshot wrap | `backend-ollama.tlisp:695-697`, `:770-849` | `git add -A` into a persistent index, `write-tree`, in the child, before and after the command | two tree names in a file; `fikra-checkpoint-pair-trees` seals them later (`:1116`) |

The third way is the generic machinery that this RFC moves.

### 2.7 What the other two backends have, and what they do not have

| Subject | `backend-claude.tlisp` | `backend-codex.tlisp` | `backend-ollama.tlisp` |
|---|---|---|---|
| One checkpoint for a turn | yes, through `thread.tlisp:810`, `:966` | same | same |
| One checkpoint for each mutating action | no | no | yes (`action-capture`, `action-checkpoint`) |
| Revert of an action | no | no | yes (`revert-latest-action`) |
| Revert of a turn | through the viewer, `diff.tlisp:516` | same | same |
| Check that a path stays in the working directory | no | no | yes (`path-contained-p`, `:1705-1733`) |
| Report of what a checkpoint cannot hold | no | no | yes (`report-outside-checkpoint`) |
| The tool itself runs in T-Lisp | no, the CLI runs it | no | yes (`run-bash`, `run-edit`, `run-read`) |
| Edit preview | `fikra-tool-preview`, `:481-492` | no | `diff-preview`, `:1742-1750` |
| Approval | through the MCP bridge (`approvals.tlisp`) | through the CLI | `park`, `backend-decide` (`:631-652`, `:3,281-3,433`) |

The two CLI backends have no action checkpoint and no containment check because they do not run the tools. Their sentinel ends the turn (`backend-claude.tlisp:669-708`), and `thread.tlisp` captures the turn's completion ref.

### 2.8 Things I noticed and do not change

- `resume-rest-for` (`backend-ollama.tlisp:3,442-3,449`) has no caller. `backend-decide-inner` calls `continue-home` (`:3,333`, `:3,433`).
- `round-text` (`:69-70`) is written at `:450` and read nowhere.
- `backend-seed-unused` (`:3,623-3,626`) is defined, not exported and called by nothing.
- The event `checkpoint-reverted` is emitted by `revert.tlisp` only (`:168-173`). The viewer's revert emits none, so a turn reverted with `SPC a R` stays in the history of the next request (§3.8).
- The action stack loses the other threads' entries in memory on every revert. `revert-latest-action` replaces the list by the entries of the focused thread (`:2,211-2,212`), and it reloads the file only when the list is empty (`:2,205-2,207`). So after a revert in thread A, the first `SPC a C-r` in thread B says "no action to revert in this thread" while A still has entries, and the second press works. I read this in the code. I did not reproduce it.
- `docs/learnings.md` says that `loadCoreBindings` swallows module-load errors. The code makes such a failure fatal now (`src/editor/runtime/binding-runtime.ts:141-150`, `:165-172`). The learning is out of date on that point.


## 3. The design

### 3.1 The rule for the split

- A shared module lives under `src/tlisp/core/agent/` and is named `agent/<name>`.
- A shared module names no backend, no model and no transport in its code. The check is one search: `rg -n "ollama|http-|fikra-http|/api/|backend-" <file>` prints nothing, comments included. Checked for this RFC on the code that moves: the five tokens are on 323 lines, and on every one of them they are part of a name that moves. No line of moved code says `model`. Nine moved comments do ("the model's own git runs", `:682`), and they stay as they are.
- A shared module does not `require-module` a backend. The check is one search over the new files.
- Code moves. It is not rewritten. A moved function keeps its body; only names change. Section 4.1 gives the check.
- A module variable moves together with every function that sets it or reads it. The reason is in §4.2.
- What remains in `backend-ollama.tlisp` is the ollama protocol, the adapter and the tool loop that drives both.

### 3.2 The modules

| Module | Path | Responsibility in one sentence | New exports | Module variables | Depends on | Lines |
|---|---|---|---|---|---|---|
| `agent/path-guard` | `agent/path-guard.tlisp` (new) | Says whether a relative path stays inside a directory after symbolic links are resolved. | 1 | none | `fikra/thread` | ≈ 60 |
| `agent/action-snapshot` | `agent/action-snapshot.tlisp` (new) | Builds the shell text that runs one command under an output contract and records what it changed, and reads those records back. | 10 | none | `fikra/thread` | ≈ 375 |
| `fikra/checkpoint` | `fikra/checkpoint.tlisp` (existing) | As today, plus one throw-safe capture for an action. | 4 | 1 (new) | `fikra/event`, `fikra/thread` | 460 → ≈ 550 |
| `agent/action-coverage` | `agent/action-coverage.tlisp` (new) | Names every change between two checkpoint trees that the trees cannot hold, and every limit the scan hit. | 3 | 1 | `fikra/event`, `fikra/thread`, `agent/action-snapshot` | ≈ 220 |
| `agent/actions` | `agent/actions.tlisp` (new) | Records each mutating action as a pair of refs, keeps the record in a file, and reverts the latest action of the focused thread. | 11 | 6 | `fikra/checkpoint`, `fikra/event`, `fikra/thread`, `agent/action-snapshot` | ≈ 605 |
| `agent/action-checkpoint` | `agent/action-checkpoint.tlisp` (new) | Turns the trees that a command wrote into a sealed and recorded action. | 1 | none | `fikra/checkpoint`, `agent/action-snapshot`, `agent/action-coverage`, `agent/actions`, `fikra/event`, `fikra/thread` | ≈ 100 |
| `agent/history` | `agent/history.tlisp` (new) | Builds the messages sent to the model from the thread's log. | 6 | 3 | `fikra/event`, `fikra/thread` | ≈ 425 |
| `fikra/backend-ollama` | `fikra/backend-ollama.tlisp` | The ollama protocol, the adapter, the tool loop. | 19 of today's 33 | 27 of today's 38 | `fikra/event`, `fikra/thread`, `fikra/adapter` and the six above | 3,632 → ≈ 1,850 |

Paths in the second column are under `src/tlisp/core/`. The six new files sit in a new folder, `src/tlisp/core/agent/`.

Appendix B lists all 99 moved forms, the new name of each and whether it is exported. The 36 exported new names are: 1 + 10 + 4 + 3 + 11 + 1 + 6. Step 8 adds one export to `agent/actions` (§3.8). Step 9 adds two to `agent/action-snapshot` (§3.9).

### 3.3 Each module

#### `agent/path-guard` — new, ≈ 60 lines

- **Comes from** `has-dotdot-p` (1694), `dotdot-scan` (1697–1703), `path-contained-p` (1705–1733).
- **Exports** `agent-path-contained-p (dir path)`.
- **State** none.
- **Depends on** `fikra-thread-shq` (`thread.tlisp:103`).
- **Kept as it is.** An empty path, an absolute path, and any two adjacent dots anywhere refuse (so `a..b` refuses too, 1697–1703). The deepest existing ancestor is resolved with `realpath`, with a `readlink` step for a dangling link (1719–1723).

#### `agent/action-snapshot` — new, ≈ 375 lines

- **Comes from** 18 forms: the six shell builders (695–768), `snapshot-wrap` (770–849), `scan-wrap` (858–901), the four readers (1348–1439), and the output contract: `bash-body` (673–674), `has-exit-p`, `exit-code`, `strip-exit`, `join-lines` (1658–1683).
- **Exports** `agent-snapshot-output-body`, `agent-snapshot-output-has-exit-p`, `agent-snapshot-output-exit-code`, `agent-snapshot-output-strip-exit`, `agent-snapshot-wrap`, `agent-scan-wrap`, `agent-scan-read`, `agent-scan-paths`, `agent-split-paths`, `agent-join-take`.
- **State** no module variable. Its state is files under `<working dir>/.tmax/fikra/`, named `ckpt-<kind>-<thread id>` (771–790). `agent-scan-read` reads them and removes them (1411–1416).
- **Depends on** `fikra-thread-current`, `fikra-thread-working-dir`, `fikra-thread-shq`.
- **Kept as it is.** The output contract: 30 lines, a `TRUNCATED:n` line, an `EXIT:N` line (673–674). The caps: 60,000 bytes, 100 inodes, 100 lines (817, 757, 766). GNU `stat` and BSD `stat` (727–732). `.tmax` left out at any depth (696, 842).
- **Two wraps.** `agent-snapshot-wrap` is for a command that is not approved through the gate: it writes the before and after trees. `agent-scan-wrap` is for an approved command: it writes the changed entries only, because the captures around it make the refs (851–857).

#### `fikra/checkpoint` — existing, 460 → ≈ 550 lines

Four new exports and one new variable. The extension stays in `fikra/checkpoint`, because the capture and the ref names are fikra's.

| New name | Comes from | What |
|---|---|---|
| `fikra-checkpoint-capture-action (owner act stage)` | `action-capture`, 1003–1018 | one throw-safe capture: sets owner, act and stage, captures, clears all three, returns the ref's name or nil |
| `fikra-checkpoint-report-failed (reason)` | `checkpoint-failed`, 1039–1048 | the `checkpoint-error` event and the status for a failed action checkpoint |
| `fikra-checkpoint-act-mint ()` | `act-mint`, 110–118 | the action's id, `"<turn>-<n>"` |
| `fikra-checkpoint-hex40-p (s)` | `hex40-p`, 977–980 | a tree name is 40 hex digits |
| `fikra-checkpoint-capture-threw` (not exported) | `capture-threw`, 1020–1032 | the event when a capture throws |
| `fikra-checkpoint-act-seq` (variable) | `act-seq`, 109 | the counter behind the id |

`hex40-scan` (1982–1986) is not moved: it is dropped. `fikra-checkpoint-hex40-p` calls `fikra-checkpoint-hex40-scan`, the same function that is already in `checkpoint.tlisp` (`:286-290`).

Why here: `checkpoint.tlisp` already owns the action identity and the stage of a capture (`:48-54`, `:133-146`), and the moved functions use nothing but `checkpoint.tlisp`, `event.tlisp` and `thread.tlisp`, which the module already requires (`:29-30`).

#### `agent/action-coverage` — new, ≈ 220 lines

- **Comes from** `report-outside-checkpoint` (1158–1274), `mode-changed-paths` (1282–1291), `nonempty` (1295–1301), `list-hash` (1304–1308), `examine-cap` (1316), `outside-scan` (1325–1341).
- **Exports** `agent-coverage-report (changed meta ignored pre post act truncated meta-capped ignored-capped)`, `agent-coverage-list-hash`, `agent-coverage-outside-scan`.
- **State** `agent-coverage-examine-cap`, 4,000. Nothing sets it.
- **Depends on** `fikra-event-emit-batch-for`; `fikra-thread-current`, `fikra-thread-working-dir`, `fikra-thread-shq`; `agent-split-paths`, `agent-join-take`.
- **Kept as it is.** Three passes with three membership hashes and one `seen` set (1205–1220). One event with a `qual` field: "not held" when a path is named, "coverage not established" when only a limit is known (1248–1266). No git command runs when nothing was scanned (1164–1165).

#### `agent/actions` — new, ≈ 605 lines

- **Comes from** the 34 forms of Group G: `count-posts-prefix` and `turn-guidance` (312–329), `last-pre-name` (659–664), and lines 1885–2403.
- **Exports** `agent-action-record (pre &optional own)`, `agent-action-load ()`, `agent-action-reset ()`, `agent-action-posts-get ()`, `agent-action-last-stash-get ()`, `agent-action-git-rel-path (path)`, `agent-action-turn-guidance ()`, `agent-action-revert-latest ()`, `agent-action-restore-paths (root ref post paths fails)`, `agent-action-last-pre-get ()`, `agent-action-last-pre-set (name)`.
- **State** `agent-action-pairs`, `agent-action-own-paths`, `agent-action-posts`, `agent-action-last-stash`, `agent-action-revert-preserved-count`, `agent-action-last-pre`. The first three are the ledger. The next two belong to the revert. The last one is the pre ref of the approved command in flight.
- **File** `<root>/.tmax/fikra/threads/<thread>/actions.jsonl` (1903–1906). A line is `<post> <pre>` or `<post> <pre> <own-hex>` (2039–2042). A tombstone is `<post> REVERTED` (1961–1963).
- **Depends on** `fikra-checkpoint-last-ref-name-get` (2024); `fikra-event-emit`, `fikra-event-emit-batch-for`; six `thread.tlisp` functions; `agent-split-paths`, `agent-join-take`.
- **One module, not two.** The revert changes all three ledger variables (2211–2212, 2251–2253, 2293–2295). A module cannot change the variable of another module (§4.2), so two modules would need four setter functions that have one caller. The file gets two headings: "record" and "revert".
- **`last-pre-name` moves too, with a getter and a setter.** Three functions use it today. `backend-decide-inner` sets it before an approved command runs (3378) and reads it twice (3387, 3388). The sentinel reads it when it records the pair (1572) and clears it (1585). `action-checkpoint` sets it, then records the pair (1120–1121). Inside the module the last write stays where it is, before the record. The two functions that stay in the backend reach the variable through `agent-action-last-pre-set` and `agent-action-last-pre-get`. With that, the order of every write and of every event is the order of today.
- **`agent-action-turn-guidance` moves too.** It is the only reader of `action-posts` outside the group (1321). With it, no function outside the module reads a variable of the module.
- **`agent-action-restore-paths` is exported** because it is the piece another package uses alone: restore paths from a ref into the working tree only, remove what the ref lacks, verify each step, count what stays staged (2340–2403). Step 8 uses it for the turn revert (§3.8).

#### `agent/action-checkpoint` — new, ≈ 100 lines

- **Comes from** `action-checkpoint` (1063–1127) and `marker-tokens` (1130–1136).
- **Exports** `agent-action-checkpoint-snapshots ()`. It has no argument today and keeps none: the old test calls it with none (2903–2921).
- **State** none.
- **Depends on** `fikra/checkpoint`, `agent/action-snapshot` (`agent-scan-read`), `agent/action-coverage` (`agent-coverage-report`), `agent/actions` (`agent-action-record`), `fikra/event`, `fikra/thread`.
- **No change in any body, beyond names and one line.** The function writes `last-pre-name` at 1120 and records the pair at 1121. After step 5 that variable is `agent-action-last-pre`, a variable of `agent/actions`, so the write at 1120 becomes a call of `agent-action-last-pre-set`, at the same place, before the record.
- **Why its own module.** It records the pair, so it cannot be in `checkpoint.tlisp`: `agent/actions` requires `checkpoint.tlisp` for the last ref name, and a cycle at load is refused (§4.2).

#### `agent/history` — new, ≈ 425 lines

- **Comes from** the 29 forms of Groups I and J: `tool-exchanges` (line 94), the exchange store (2414–2485), and the builder (2487–2809).
- **Exports** `agent-history-messages (max-rounds)`, `agent-history-remember (round fragment)`, `agent-history-reset ()`, `agent-history-exchanges-file-get ()`, `agent-history-merge-deltas (events)`, `agent-history-completed-events (events)`.
- **State** `agent-history-exchanges`, `agent-history-budget` (6,000), `agent-history-window` (49,152).
- **Depends on** `fikra/event`, `fikra/thread`. Nothing else.
- **Changes in nine bodies, all because the module cannot read the backend's variables.** `agent-history-remember` takes the round as its first argument (today it reads the backend's `round` at 2422). `agent-history-messages` takes the round cap as its argument. Seven forms pass the cap down or read it: `agent-history-start`, `turn-costs`, `turn-size`, `rounds-size`, `history-scan`, `rounds-rest`, `rounds-count` (today they read `max-rounds` at 2710, 2799, 2806). `history-scan` calls the builtin `json-encode` where it called the backend's `json-string` (2785; that function is one call of `json-encode`, 2818–2819). In each of the nine, the diff shows a parameter list or a call.
- **Not generic today.** Its only caller is the ollama backend. It moves because it is one responsibility with its own state, and it is the largest piece left with a clean boundary.

### 3.4 The change in the module loader, and what else assumes a prefix

**The change.** `src/tlisp/module-loader.ts` decides which module names are looked up under the core directory. Today a name is looked up there when it begins with `fikra/` or `stagehand/` (kept as the path, `:59-63`), or with `editor/` or `std/` (the prefix is dropped, `:64-70`). The change is one condition: `agent/` joins the first group.

```ts
// src/tlisp/module-loader.ts:59, today
if (moduleName.startsWith("fikra/") || moduleName.startsWith("stagehand/")) {
// after the change
if (moduleName.startsWith("fikra/") || moduleName.startsWith("stagehand/") || moduleName.startsWith("agent/")) {
```

The comment above it (`:52-58`) names the new prefix. With that, `agent/<name>` loads `src/tlisp/core/agent/<name>.tlisp` through the code that already loads the two other prefixes (`:60-62`, `:129-143`). One line of code and one comment. Migration step 0 makes the change and adds its test.

**What else assumes that a module lives under one of the four prefixes.**

| Place | What it does today | Change for `agent/` |
|---|---|---|
| `src/tlisp/module-loader.ts:59-70` | The one list of prefixes, for the editor profile. | Yes: the line above. |
| `src/tlisp/module-loader-standalone.ts:46-109` | The standalone profile has no list of prefixes. It does not look under the core directory at all: a module is found under the working directory or on `TLISP_PATH`. | None. `agent/…` behaves there as `fikra/…` does today. |
| `package.json:30` (`build:tmax`) | Embeds the whole directory `src/tlisp/core` (`--asset ./src/tlisp/core`). | None. The new folder is embedded with the rest. |
| `src/editor/editor.ts:116-124` | `coreRoot` is that directory, in the source tree or in the embedded copy. | None. |
| `src/tlisp/evaluator/module-forms.ts:206-412`, `src/tlisp/module-registry.ts` | The module system works on names. It knows no prefix. | None. |
| `src/editor/api/module-ops.ts:22-52` | `module-loaded?`, `module-exports`, `module-list` and `module-lookup` take a name. | None. |
| `test/unit/module-system.test.ts`, `evaluator-module-boundaries.test.ts`, `markdown-module-boundaries.test.ts`, `mode-loader.test.ts`, `tlisp-standalone-module-loader.test.ts` | The five test files on the module system. Three of them use a module name with the prefix `editor/` or `std/` in an assertion (`module-system.test.ts:147`, `mode-loader.test.ts:22`, `tlisp-standalone-module-loader.test.ts:10`). None of them tests which prefixes are looked up under the core directory. | None. One new test pins the new prefix (step 0). |
| `test/unit/bundled-asset-roots.test.ts:16-20` | Checks that the core directory holds `keymaps.tlisp` and `bindings`. | None. |
| `src/tlisp/trt/bootstrap.ts:34-38` | The test framework has its own directory under `core/`. | None. |
| `docs/rfcs/RFC-018-tlisp-scripting-primitives.md:402`, `docs/specs/CHORE-31-tlisp-fp-foundations.md:12` | Record that `std/` was added to the same list. | None in those. This RFC records this addition. |

I searched `src`, `scripts`, `bin`, `test`, `adws`, `bench`, `tmax-use` and `.github` for the four prefixes and for `tlisp/core`. The table lists every hit that is about where a module is found. The other hits are comments that give the path of a file.

### 3.5 What requires what

An arrow means "requires at load".

```
thread            → event (at the top level, thread.tlisp:26); checkpoint (inside two functions, :809, :965)
event             → thread (inside four functions, event.tlisp:596, :683, :826, :1453)
checkpoint        → event, thread (at the top level, checkpoint.tlisp:29-30)
agent/path-guard        → thread
agent/action-snapshot   → thread
agent/action-coverage   → event, thread, agent/action-snapshot
agent/actions           → checkpoint, event, thread, agent/action-snapshot
agent/history           → event, thread
agent/action-checkpoint → checkpoint, agent/action-snapshot, agent/action-coverage, agent/actions, event, thread
fikra/backend-ollama    → event, thread, adapter, and the six above
```

- No module under `agent/` requires a backend.
- The modules under `agent/` require three fikra modules: `fikra/thread`, `fikra/event` and `fikra/checkpoint`. A shared action needs the thread (its working directory and its id), the thread's event log, and the ref names of a checkpoint. The direction is one way: nothing in `thread.tlisp`, `event.tlisp` or `checkpoint.tlisp` requires a module under `agent/`. So there is no cycle, and a session that never presses `SPC a C-r`, never uses the ollama backend and never reverts a turn loads none of the new modules.
- After step 8, `diff.tlisp` requires `agent/actions` too.

### 3.6 Where the state lives

27 variables stay in `backend-ollama.tlisp`. Eleven move:

| Variable today | Line | Goes to | Who sets it | Who reads it |
|---|---|---|---|---|
| `act-seq` | 109 | `fikra/checkpoint` | `act-mint` | `act-mint` |
| `examine-cap` | 1316 | `agent/action-coverage` | nothing | `outside-scan`, `report-outside-checkpoint` |
| `action-pairs` | 150 | `agent/actions` | `action-state-reset`, `load-action-lines`, `record-action-pair`, `revert-latest-action` | `load-action-lines`, `record-action-pair`, `revert-latest-action` |
| `action-own` | 155 | `agent/actions` | same four | `load-action-lines`, `record-action-pair`, `revert-latest-action` |
| `action-posts` | 172 | `agent/actions` | same four | `action-posts-get`, `load-action-lines`, `turn-guidance` |
| `last-action-stash` | 163 | `agent/actions` | `revert-latest-action` | `last-action-stash-get`, `revert-latest-action` |
| `revert-preserved-count` | 166 | `agent/actions` | `revert-latest-action`, `restore-paths` | `restore-paths`, `revert-latest-action` |
| `last-pre-name` | 659 | `agent/actions` | `action-checkpoint`, `backend-decide-inner`, `bash-sentinel` | `action-checkpoint`, `bash-sentinel`, `backend-decide-inner` |
| `tool-exchanges` | 94 | `agent/history` | `tool-exchanges-reset` | `load-exchange-lines`, `remember-exchange`, `round-frag` |
| `history-budget` | 2645 | `agent/history` | nothing | `budget-scan` |
| `history-window` | 2652 | `agent/history` | nothing | `history-messages` |

Every function in the last two columns moves with its variable, with one exception: `last-pre-name`. `backend-decide-inner` and `bash-sentinel` stay in the backend and reach it through the getter and the setter (§3.3). The three hashmaps that are changed by mutation (`action-pairs`, `action-own`, `tool-exchanges`) move with the functions that mutate them.

Four backend variables are the hand-off between the approval and the sentinel. They stay in the backend: `last-pre-sha` (662), `next-mediated` (665), `pre-failed` (1037) and `turn-home` (174), which `run-bash-now-1` reads next to `epoch` (130).

**A limit that the move does not lift.** `agent/actions`, `agent/action-checkpoint` and the wraps and readers of `agent/action-snapshot` work for the current fikra thread. The refs are named `refs/fikra/<thread>/<turn>` (`checkpoint.tlisp:185-198`), the record file is under `.tmax/fikra/threads/<thread>/` (1903–1906), and the scan files carry the thread id (771–1790). A package without a fikra thread, `stagehand` for example, can use `agent/path-guard` and the four output functions as they are. It cannot use the other three before they take the thread id as an argument. The folder is shared; these three modules are not ready for a package without a thread.

### 3.7 The two keys: `SPC a C-r`, and the backend switcher

**`SPC a C-r`.** Today (`mode.tlisp:148`):

```lisp
(key-bind "SPC a C-r" "(progn (require-module fikra/backend-ollama) (fikra/backend-ollama/fikra-ollama-revert-latest-action))" "normal")
```

After step 5:

```lisp
(key-bind "SPC a C-r" "(progn (require-module agent/actions) (agent/actions/agent-action-revert-latest))" "normal")
```

The comment above it (`mode.tlisp:144-147`) names the new module.

| Situation | Today | After |
|---|---|---|
| The focused thread has a recorded action | reverts it | the same function, the same statuses |
| The focused thread has no action | status "Fikra: no action to revert in this thread" (2214) | same |
| The key loads | the whole backend, 3,632 lines | `agent/actions` and four small modules |
| The key registers the backend `ollama` | yes, a side effect of the load (`backend-ollama.tlisp:3629`) | no |

**The backend switcher.** The last row has a consequence that decision 3 closes. A backend is in the picker when its module is loaded: the module registers its name when it loads (`backend-ollama.tlisp:3629`), the picker lists the names that are registered (`adapter.tlisp:117-118`, `:120-126`), and `SPC a b` opens the picker (`mode.tlisp:121`). `fikra-start` loads the Claude and codex backends (`mode.tlisp:56-57`). After step 5 nothing loads the ollama backend in a session, so it would not be in the picker.

The plan: the switcher loads it. In `adapter.tlisp`, `fikra-backend-available-p` (`:39-45`) is the one door through which the picker, `fikra-set-backend` (`:69-89`) and the list of available backends reach a backend. The door loads the module of the backend first:

| In `adapter.tlisp` | Today | After step 5 |
|---|---|---|
| names of the backends that have a module | none: the registry fills when a module loads | a variable `fikra-known-backends` with `claude`, `codex`, `ollama` |
| `fikra-backend-available-p` (`:39-45`) | calls `fikra-backend-<name>-available-p` | for a name in that list, loads `fikra/backend-<name>` first, then calls as today |

So the ollama backend is loaded the first time the picker is opened, the first time a backend is chosen by name, and not before. `fikra-start` does not load it. The cost at the first use: the load of the module (about 1,850 lines after step 7; the time is not measured) and the probe of the backend, a `curl` with a limit of two seconds (`backend-ollama.tlisp:200-205`).

The alternative was one line in `fikra-start` (`mode.tlisp:56-57`): simpler, but it loads the tabled backend in every session.

**The test of decision 3.** A new file, `test/unit/fikra-backend-switcher.test.ts`:

1. In a fresh editor, after `fikra-start`, `(module-loaded? "fikra/backend-ollama")` is nil.
2. `SPC a C-r`, run in a session with a thread and no recorded action, leaves it nil.
3. `fikra-list-available-backends` loads the module: `(module-loaded? "fikra/backend-ollama")` is `t` after the call.
4. With a stub server that answers `/api/tags` (the stub of the old suite, `fikra-backend-ollama.test.ts:141-246`), the list contains `ollama`. Without a server the list does not contain it, and the module is loaded all the same.
5. With `fikra-set-backend-forced "ollama"`, a dead URL and a pinned model, `fikra-backend-start-turn` returns `pending`. So the adapter reached the ollama backend (`adapter.tlisp:130-139`).

### 3.8 Sharing, step one: the turn revert goes through the shared restore

**Today.** The viewer has two reverts, and both write the git index.

| Path | Entry | What runs the restore | The git commands |
|---|---|---|---|
| A completed turn, seen in the viewer (`SPC a R`, or `r`) | `fikra-diff-revert-turn` (`diff.tlisp:516-524`) → `fikra-diff-revert-completed` (`:538-546`) → `fikra-diff-revert-completed-exec` (`:560-605`) | `fikra-diff-restore-one` (`:612-665`) | `git checkout <baseline ref> -- <path>` (`:644`, `:656`), `rm -f` (`:663`) |
| The turn that runs, seen in the viewer | `fikra-diff-revert-turn` → `fikra-diff-revert-live` (`:688-705`) → `fikra-revert-confirm-accept` (`:849-866`) → `fikra-diff-restore-turn` (`:766-775`) | `fikra-diff-restore-live-one` (`:727-764`) | `git checkout <baseline tree> -- <path>` then `git restore --staged` (`:740-748`); for a file the turn made, `git restore --staged` and `rm -f` (`:758-764`) |

`git checkout <ref> -- <path>` writes the index and the working tree. So today a turn revert replaces the user's staged version of a path by the baseline version (first row). On the live path it also resets the index entry of every reverted path to `HEAD` (second row).

**After step 8.** Both paths keep everything they do today, except the restore itself. The restore of each path goes through `agent-action-restore-paths (root ref post paths fails)` (`backend-ollama.tlisp:2340-2403`), which restores the working tree only:

| Path | The call that replaces the git commands |
|---|---|
| A completed turn | In `fikra-diff-restore-one`, after its guard (`diff.tlisp:621-635`): `(agent/actions/agent-action-restore-paths root base completion (list p) (list))` replaces lines 641–664. |
| The turn that runs | In `fikra-diff-restore-live-one`, after its classification (`diff.tlisp:728-729`): `(agent-action-restore-paths dir tree nil (list p) (list))` replaces lines 735–764. |

For the second row the shared function must accept `post` = nil. Today `post` is read in two places: in the condition of the repair of the executable bit (`backend-ollama.tlisp:2358-2360`; the repair itself is at `:2377-2380`) and in the count of staged entries (`:2395-2401`). With nil, the function does neither. That is new code in `agent/actions`, with its own test. One more export is new code: `agent-action-revert-preserved-count-get`, because the viewer is another module and needs the count for its status.

**What changes for the user.**

| | Today | After step 8 |
|---|---|---|
| The index after a revert of a completed turn | The reverted paths have the baseline version in the index too (`checkout` writes it). | The index is not written. A staged entry that still holds the turn's content stays, and the status says how many. |
| A file the turn made and the agent added to the index, on the live path | The staged entry is removed (#305, gate round 2: `diff.tlisp:749-764`). | The staged entry stays and is announced. This is the rule of the action revert (`backend-ollama.tlisp:2348-2353`, `:2381-2401`). It reverses the rule of #305 for that case. |
| A version the user staged before the turn, on the live path | Lost: the index entry is reset to `HEAD` (`diff.tlisp:746-748`). | Kept. |
| A removal | `rm -f`, not checked (`:663`, `:764`). | `rm -f`, then checked (`backend-ollama.tlisp:2373-2376`). |
| The executable bit, in a repository with `core.fileMode=false` | Written by `checkout`. | Put back when the turn did not change it (`backend-ollama.tlisp:2358-2360`, `:2377-2380`). Only on the path of a completed turn. |
| The confirmation, the per-path refusal of a path that changed after the turn, the stash patch, the lists of paths | | The same as today. |

The two index rules come from decision 2, step one: one restore for both reverts, and the shared restore never writes the index.

**What does not come to the turn revert.** The action revert refuses the whole revert when one path diverged (`backend-ollama.tlisp:2076-2200`). The viewer refuses path by path. The viewer keeps its own rule, and its tests keep it (`test/unit/fikra-diff-nav.test.ts:82-172`).

**It works for all three backends without a change in a backend.** Both paths read what the thread keeps for every backend: the baseline and completion refs (`thread.tlisp:808-811`, `:962-966`) and the baseline tree of the running turn (`thread.tlisp:782-786`).

**A finding on the way, not changed by step 8.** The event `checkpoint-reverted` hides a reverted turn in the replay and keeps it out of the history (`backend-ollama.tlisp:2573-2578`, `:2617-2624`; `event.tlisp:509`, `:741`, `:1612`, `:1693`). Only `revert.tlisp` emits it (`revert.tlisp:168-173`), and nothing under `src/` calls that function (§2.5). The viewer's revert emits no tombstone. So today a turn reverted with `SPC a R` stays in the history of the next request. Step 8 does not add the tombstone: that changes what the model sees, and it is not part of decision 2. It is recorded here for its own issue.

### 3.9 Sharing, step two: is the Claude stream early enough to record before the command runs?

**The answer is no, not as a guarantee.** The stream is early enough only for a call that passes the gate. Four facts from the code:

1. The CLI reports a tool call in an `assistant` message, in a block of type `tool_use`. The filter of the backend turns the block into a `tool-call` event (`backend-claude.tlisp:410-411`, `:464-479`). That message is output. The CLI writes it and then runs the tool. Nothing makes the CLI wait for the editor: the stream goes one way.
2. The capture is a synchronous git snapshot (`checkpoint.tlisp:109-121`, `:238`). It blocks the editor. It does not block the CLI.
3. The one barrier between the tool call and the tool is the permission prompt. When L2 is armed, the CLI asks through the bridge: the backend passes `--permission-prompt-tool mcp__tmax-confirmation__permission` (`backend-claude.tlisp:167-176`). The bridge makes the RPC `confirmation/mediate` and waits for the answer (`bin/tmax-mcp-confirmation.ts:40-75`). The daemon runs `fikra-approval-enqueue` (`approvals.tlisp:470-526`, registered at `:32`). The live branch of `fikra-approval-enqueue` (`:481-526`) runs before the tool.
4. The prompt comes only for a tool that is not allowed. The mode `approval-required`, the default (`modes.tlisp:185`), passes `--permission-mode default` (`:148-149`), which asks. `acceptEdits`, `auto` and `bypassPermissions` ask less or not at all (`:150-157`). A tool class the user trusts is passed in `--allowedTools` (`backend-claude.tlisp:110-116`, `:164-166`). Without the hook in the CLI there is no L2 (`:60-64`, `:167`).

I read this in the code. I did not measure a live session.

**What is done, in migration step 9.**

*The Claude backend, for a call that passes the gate.*

| When | What | Where |
|---|---|---|
| The mediate arrives, at the start of the live branch of `fikra-approval-enqueue` | a pre-capture of the working tree, kept with the id of the mediate; for a file tool, the path from the tool input (the detail carries the tool input as JSON, `approvals.tlisp:150-152`); a stamp file for the scan | `fikra-approval-enqueue` (`approvals.tlisp:470-526`) calls `fikra-checkpoint-capture-action` and `fikra-checkpoint-act-mint` |
| The `tool_result` of the call arrives, after the tool ran | the scan of what changed, run by the daemon; a post-capture; the pair is recorded with its own paths for a file tool; the coverage report | the place that makes `tool-result` events (`backend-claude.tlisp:431-459`) calls `agent-scan-read`'s counterpart, `fikra-checkpoint-capture-action`, `agent-action-record`, `agent-coverage-report` |

The scan is the second half of the wrap, run by the daemon instead of the child: the stamp is touched at the mediate, and the find, the join and the listing of ignored entries run when the result arrives. The shell builders are those of `agent/action-snapshot` (`backend-ollama.tlisp:704-768`). The call of a CLI tool cannot use the wrap itself, because the CLI runs the command.

*The Claude backend, for a call that skips the gate.* No action is recorded, because no state can be guaranteed to be the state before the call. The row at the end of the turn (`agent-action-turn-guidance`) says how many mutating calls had no action checkpoint and why. Nothing claims a checkpoint that it does not have. A way to record these calls too would be a gate that every mutating call passes with an automatic allow. That changes what the modes `acceptEdits`, `auto` and `bypassPermissions` do, so it is not in this plan.

*The codex backend.* It cannot do step two on the surface it uses today:

- It runs `codex exec --json` (`backend-codex.tlisp:70-72`). Its approvals are automatic: `--approve-for-me` (`:59-62`; `modes.tlisp:178-180`). There is no gate.
- Its capability says so: `interactive-approvals` is nil, with the note "Codex L2 needs the app-server protocol, deferred" (`backend-codex.tlisp:33-34`, `:54`).
- A file change arrives as `item.completed` only. The backend makes a `tool-call` event from `item.started` for a command execution alone (`:113-114`, `:118-124`). For a file change there is no event before the change.

So no pre-state can be guaranteed to come before the change. The codex backend keeps its two turn refs, as today, and its row at the end of the turn says that it records no action checkpoints. Step two for codex waits for the codex app-server protocol, which is work of its own and has its own RFC. This is the one point of decision 2 that this plan does not carry out.

**What step 9 needs before any code.** Three measurements in a live session with the real Claude CLI, recorded in the ledger of the implementation:

1. In the mode `approval-required`, with L2 armed, does every `Edit`, `Write` and `Bash` call arrive as a mediate before it runs?
2. When one `assistant` message holds several tool calls, do the mediates come one after another, so that each result can be paired with the mediate before it? The mediate has no tool id; the result has one (`backend-claude.tlisp:440-459`).
3. How long does the pre-capture add to the wait at the gate?

If the answer to 1 is no for a tool, that tool is named in the list of calls without a record. If the answer to 2 is no, a turn with several calls in one message records no action, and the row says so.

### 3.10 How another backend or package calls the shared modules

The names are the proposed names. None of them exists today.

```lisp
;; agent/path-guard — before the backend's own tool writes or reads a file
(if (agent/path-guard/agent-path-contained-p (fikra/thread/fikra-thread-working-dir) path) ...)

;; fikra/checkpoint — the state before an action and the state after it
(setq pre  (fikra/checkpoint/fikra-checkpoint-capture-action nil act "pre"))
(setq post (fikra/checkpoint/fikra-checkpoint-capture-action nil act "post"))

;; agent/action-coverage — what the two trees cannot hold
(agent/action-coverage/agent-coverage-report changed meta ignored pre-sha post-sha act 0 0 0)

;; agent/actions — record the action, tell the user at turn end, undo it
(agent/actions/agent-action-record pre (list (agent/actions/agent-action-git-rel-path path)))
(agent/actions/agent-action-turn-guidance)
(agent/actions/agent-action-revert-latest)

;; agent/action-snapshot — the shell text of a command that records what it changes
:command (list "sh" "-c"
               (concat "cd " (fikra/thread/fikra-thread-shq dir) " && "
                       (agent/action-snapshot/agent-snapshot-wrap cmd dir)))

;; agent/action-checkpoint — after that command: seal the pair and record it
(agent/action-checkpoint/agent-action-checkpoint-snapshots)

;; agent/history — the messages for the next request
(concat (agent/history/agent-history-messages 4) "{\"role\":\"user\",...},")
```

### 3.11 What I choose not to split

| What stays in `backend-ollama.tlisp` | Lines today | Why |
|---|---|---|
| The async command: spawn, the records, the filter, the sentinel, the resume | 9 forms, ≈ 270 | The sentinel resumes the tool round and asks the model again (1588–1593). A runner for every backend needs a contract for that step. That is a design, not a move. The seam is named: the two checkpoint blocks of the sentinel (1527–1535 and 1546–1587) can become two calls into `agent/action-checkpoint` in a later RFC. |
| The park and the decision: `park`, `backend-decide`, `backend-decide-inner`, `settle-home`, `continue`, `resume-rest`, 6 variables | ≈ 310 | This is the adapter contract of this backend. It holds the model's tool call in the ollama JSON shape. |
| The tool loop and the three tools | 13 forms, 298 | The arguments arrive in the ollama shape (1565–1575); the results are `{"role":"tool",…}` fragments (1604, 1609). |
| The edit preview and `alist-get` | 7 forms, 66 | One caller each. The Claude backend's preview prints the first three lines of each side, 72 characters at most (`backend-claude.tlisp:494-508`); this one prints the lines that changed (1738–1750). One builder for both would change one transcript. |
| The `{"role":…}` shape inside `agent/history` | about half of 425 | It is the OpenAI chat shape, which ollama uses. I do not cut the builder in two. |

I do not split the rest of the file into a stream module and a tools module. The stream, the tool loop and the adapter share ten variables (`messages`, `round`, `pending-message`, `epoch`, `parked-call`, `parked-rest`, `parked-acc`, `round-text`, `batch-calls`, `last-parked-calls`). A module cannot set the variable of another module, so such a split adds one setter for each shared variable and changes every line that sets it. The result would be more code and more risk, and not one line that another package can use.

### 3.12 Alternatives considered

| Alternative | Why not |
|---|---|
| One module for all the shared code (≈ 1,200 lines) | Six responsibilities in one file. It would be the third largest file under `core/`. |
| The modules under `fikra/`, as the plan of 2026-11-28 proposed | The user decided on `core/agent/` (decision 1). |
| The ledger and the revert as two modules | The revert changes all three ledger variables (§3.3). Two modules need four setter functions for one caller. |
| `agent/action-checkpoint` inside `checkpoint.tlisp` | It records the pair. `checkpoint.tlisp` would require `agent/actions`, which requires `checkpoint.tlisp`. A cycle at load is refused (§4.2). |
| The history builder stays in the backend | The user decided on all seven steps (decision 5). |
| `fikra-start` loads the ollama backend | One line, but it loads the tabled backend in every session. The switcher loads it at the first use (§3.7). |
| Move the code and rewrite it at the same time | The old test does not finish (RFC-045), so there is no full oracle. A move can be checked line by line (§4.1). A rewrite cannot. |
| The turn revert takes the all-or-nothing guard of the action revert | It changes which reverts are refused. Decision 2 asks for the shared restore. The guard is a rule of its own. |
| A gate with an automatic allow, so that every mutating call of the Claude backend is recorded | It changes what the modes `acceptEdits`, `auto` and `bypassPermissions` do (§3.9). Not in this plan. |

## 4. The migration, in steps

### 4.1 The oracle

The old test has at least 158 tests, and it does not finish inside the time cap (RFC-045). So it cannot be the proof of a step. Every step has these proofs instead.

**(a) The form check: the code did not change.** For each moved form, the code in the new module is compared with the code at `c0517dd6`, after every old name is replaced by its new name. The result must be an empty diff. The forms are cut out by line (`sed -n 'A,Bp'` on both revisions) and compared with `diff`, by hand or with a throwaway script outside the repository. Appendix A gives the line of every form and Appendix B gives every new name. Eleven forms are exceptions, and each is named in its step: `hex40-p` in step 3, whose call of the scan gets a name that exists today; `action-checkpoint` in step 6, where one `setq` becomes a call of a setter; and nine forms in step 7. Comment lines are not part of the check; the comments that name a moved function are updated in the same step. The form check covers steps 1 to 7. Steps 8 and 9 are new code, and their proof is (f).

**(b) The behaviour check: a test file per module, written first.** Seven new test files. Each one calls the functions of its module directly, with real git and real files. None starts a turn and none needs the stub server of the old suite. The fixture is that of `test/unit/fikra-checkpoint.test.ts`: a temporary git repository with one commit as the working directory (`:13-40`), a started editor, and `fikra-thread-init` (`:46-48`). The old suite uses `fikra-chat-open` for the same purpose (`fikra-backend-ollama.test.ts:100-105`).

Each step that moves code has two commits:

| Commit | Holds | Must show |
|---|---|---|
| `<step>-a` | the new test file, the names that the module will export added to the export list of `backend-ollama.tlisp` (`:2-21`), and one line in the test file that loads `fikra/backend-ollama`, because today's names live in that module | the file passes on the code that is not changed yet. It calls today's names: `fikra/backend-ollama/fikra-ollama-…`. |
| `<step>-b` | the move: the new file, the deletions, the renamed call sites, the renamed call lines in the new test file and in the old test | the same file passes, and it no longer loads `fikra/backend-ollama`. Its diff against `<step>-a` contains qualified names on call lines and the dropped load, and nothing else, with two exceptions that are named under the table. |

A test that still needs the backend module after its move is not a test of the shared module. So each test exists before its move, each test is seen to pass on both sides of the move, and each test runs without the backend after the move. Two things differ beyond names, and only these two: in step 7 the calls of `remember-exchange` and `history-messages` gain an argument; in step 5 the getter and the setter of `last-pre-name` do not exist today, so their tests are added in `5-b`. The 20 names added to the export list over steps 2 to 7 are names that the new modules export anyway. To add a name to an export list changes what other modules can see, not what the module does.

Each new test file must pass alone, under a cap: `perl -e 'alarm shift; exec @ARGV' 150 bun test <file> --timeout 20000`. The environment is private: `TMAX_SOCKET`, `HOME` and `TMPDIR` name empty directories of the test run (RFC-039 §5, AC3). The time of each file is written into the commit message.

**(c) The boundary checks.** A new file, `test/unit/agent-module-boundaries.test.ts`, holds the list of shared files. For each file in the list it checks four things:

1. The search of §3.1 prints nothing: no `ollama`, no `http-`, no `fikra-http`, no `/api/`, no `backend-`, in code and in comments.
2. The file does not contain `require-module fikra/backend-`.
3. The file is parsed with the project's parser. The number of `defun` forms inside the `defmodule` equals the number of lines in the source that start with `(defun`. This is the check for a form that is one paren short (§4.2, fact 10).
4. Every name in the file's `export` form is defined in the same file.

Step 0 adds this file with `checkpoint.tlisp` as its only entry; that file passes the search today. Each step adds its file to the list.

**(d) The load check.** After each step, a fresh editor runs `(require-module <module>)` for the new module and for `fikra/backend-ollama`, and the two calls must return without an error. This is the check of §4.2, fact 5 (a cycle) and fact 8 (a module that is loaded twice). From step 1 on, the new modules are loaded by their new names, `agent/<name>`. That is also the check of the loader line.

**(e) The old test, as far as it runs.** Decision 4: the tabled test uses the new names for its 99 calls, on 97 lines, of the eleven names; no function with an old name stays in the backend. The names are replaced in `<step>-b`. Then the blocks of the old test that cover the step are run one by one, by name filter (`bun test test/unit/fikra-backend-ollama.test.ts -t "<block title>"`), each under a cap of 300 seconds. A block that passes is recorded in the commit message. A block that does not finish is recorded as "not run". It is not counted as a pass. I did not try this in the RFC, so I do not know which blocks finish.

**(f) New code: the test fails first.** Steps 8 and 9 add code. For them the rule of `docs/learnings.md` holds: a test is written first and is seen to fail on the code of the day; then the code is written and the test passes. The failing run and the passing run go into the commit message.

**(g) At the end.** One run of the full unit suite with the private environment (RFC-039 §5, AC3), `bun run typecheck`, `bun run typecheck:src` and `bun run typecheck:test`. The failures of the full run are compared with the failures known on `main` at that time. No other failure is accepted.

### 4.2 The T-Lisp facts the migration depends on

Each fact was read in the code at `c0517dd6`. None was executed: this order runs no test.

1. **How a module exports names.** An `(export …)` form is a direct child of the `defmodule` form. Its symbols are the exports (`src/tlisp/evaluator/module-forms.ts:240-247`). The form in use is `checkpoint.tlisp:2-10`. Inside a module every name works. From another module only an exported name works. `<module>/<name>` for a name that is not exported does not resolve: the public lookup finds nothing (`src/tlisp/module-registry.ts:208-224`). The error depends on how the caller required the module: "not exported from module" through an import alias (`src/tlisp/evaluator.ts:487-491`), or "Module 'fikra' not loaded (referenced as 'fikra')" (`:480-484`) when the caller has no import under that alias.
2. **A new name must not equal an exported name elsewhere.** A bare name that a module does not define is looked up among all loaded modules. Exactly one export of that name is used. Two are the error "Ambiguous module export" (`evaluator.ts:539-546`). The 97 new names match no name under `src/`, `test/` and `scripts/` today.
3. **How a name from another module is called.** `(fikra/<module>/<name> args)`. The evaluator finds the loaded module by the full path (`src/tlisp/module-registry.ts:208-224`, `evaluator.ts:449-454`). `require-module` loads a module that is not loaded and registers the import (`module-forms.ts:343-412`). A module that is not loaded gives the error "Module 'fikra' not loaded (referenced as 'fikra')" (`evaluator.ts:480-484`). The message names the first segment, not the module.
4. **When `require-module` runs.** The `require-module` forms at the top level of a module run before its body, in order (`module-forms.ts:250-257`). A `require-module` inside a `defun` runs when the `defun` runs (`backend-ollama.tlisp:1004`, `:1065`, `:1548`, `:2203`). Both work on the synchronous and on the asynchronous path: the two forms are `sync-only`, which means the asynchronous path uses the synchronous handler (`src/tlisp/evaluator/special-form-dispatch.ts:28-30`, `:97-98`).
5. **A cycle at load is refused.** A `require-module` for a module that is still loading is the error "Circular module dependency detected" (`module-forms.ts:334-341`). This is why `adapter.tlisp` requires `approvals` inside a function (`adapter.tlisp:184-188`). The graph in §3.4 has no cycle.
6. **A module variable can be changed only by its own module.** `defvar` defines the name in the environment that evaluates it (`evaluator.ts:1984-2020`), which at the top level of a module is the module environment (`module-forms.ts:212`). `setq` is `set!` (`special-form-dispatch.ts:85`). It calls `set`, which looks in the environment and in its parents and throws `Undefined variable` at the top (`src/tlisp/environment.ts:58-70`). The evaluator reports "set!: variable '<name>' is not defined" (`evaluator.ts:2116-2129`). The parent of a module environment is the builtins environment, not another module (`module-forms.ts:212`). The way around it is a setter that the owner exports (`checkpoint.tlisp:125-126`, `:138-139`, `:148-152`) or a hashmap changed with `keymap-mutable-set!` (`backend-ollama.tlisp:367-377`). The comments in the backend call it a silent failure (`backend-ollama.tlisp:197`, `:224-225`). The code throws an error; a `condition-case` around the call makes it silent.
7. **A `defvar` that is evaluated again resets the variable.** It defines the name again with the new value (`evaluator.ts:2018`). A `defvar` stays at the top level of its module.
8. **`require-module` for a module that is loaded does nothing to the module.** It registers the import and does not evaluate the body again (`module-forms.ts:344-349`). `defmodule` for a name that is registered returns at once (`module-forms.ts:206-209`). So the top level of a module runs once per interpreter.
9. **A module name is a path.** `fikra/<name>` loads `src/tlisp/core/fikra/<name>.tlisp` (`src/tlisp/module-loader.ts:59-63`, `:129-143`). Today only the prefixes `fikra/`, `stagehand/`, `editor/` and `std/` are looked up under the core directory (`module-loader.ts:51-70`). A name with another prefix is not found there. The new folder `agent/` needs the change of §3.4: after it, `agent/` is looked up as `fikra/` is. The compiled binary embeds the whole `src/tlisp/core` directory (`package.json:30`, `--asset ./src/tlisp/core`), so a new file under `fikra/` is in the binary without a change to the build.
10. **Two facts from `docs/learnings.md`, not from code that I read.** A `defun` whose name has two dashes in a row is not defined after `require-module` ("`defmodule` rejects `--`"). A `defun` that is one paren short makes the parser close the module early, and every later `defun` is dropped without an error ("Skills 8.7 RESOLVED"). The evaluator warns only when no exported name is bound (`module-forms.ts:277-291`). The 97 new names have single dashes. Check (c) 3 of §4.1 covers the second.

### 4.3 The steps

Sizes are estimates from Appendix A: the lines of the forms with the comments above them.

| Step | What it does | `backend-ollama.tlisp` after | Other files after |
|---|---|---|---|
| 0 | The loader line, its test, the boundary test | 3,632 | `module-loader.ts` +1 line; `module-system.test.ts`; `agent-module-boundaries.test.ts` |
| 1 | The path guard | ≈ 3,580 | `agent/path-guard.tlisp` ≈ 60 |
| 2 | The snapshot wrap, the scan readers, the output contract | ≈ 3,220 | `agent/action-snapshot.tlisp` ≈ 375 |
| 3 | The action capture layer | ≈ 3,135 | `checkpoint.tlisp` ≈ 550 |
| 4 | The coverage report | ≈ 2,930 | `agent/action-coverage.tlisp` ≈ 220 |
| 5 | The action record and revert, the key, the switcher | ≈ 2,340 | `agent/actions.tlisp` ≈ 605; `adapter.tlisp` +≈ 12; `mode.tlisp` |
| 6 | The seal of a snapshot pair | ≈ 2,250 | `agent/action-checkpoint.tlisp` ≈ 100 |
| 7 | The history builder and the exchange store | ≈ 1,850 | `agent/history.tlisp` ≈ 425 |
| 8 | The turn revert goes through the shared restore | ≈ 1,850 | `diff.tlisp` 868 → ≈ 840; `agent/actions.tlisp` ≈ 625 |
| 9 | The Claude backend records an action for a call that passes the gate | ≈ 1,850 | `approvals.tlisp` 626 → ≈ 670; `backend-claude.tlisp` 779 → ≈ 870; `agent/action-snapshot.tlisp` ≈ 415 |

Steps 1 to 7 are the seven steps of decision 5. Steps 8 and 9 come from decision 2.

**How to undo a step.** `git revert` the commits of the step. For steps 1 to 7: `git revert <step>-b`. The test file of the step then calls the old names again and passes. Steps are reverted in reverse order, because a later step renames call sites inside forms that an earlier step did not move. `<step>-a` holds tests and one export line only; it can stay.

#### Step 0 — the loader line, and two tests

- **The change.** One condition in `src/tlisp/module-loader.ts:59` and the comment above it (§3.4).
- **The loader test.** One test in `test/unit/module-system.test.ts`. It builds a module loader whose `coreRoot` is a temporary directory that holds `agent/probe.tlisp` and `zz/probe.tlisp`. `(require-module agent/probe)` loads. `(require-module zz/probe)` is not found. The first assertion is seen to fail on the loader of today.
- **The boundary test.** `test/unit/agent-module-boundaries.test.ts` with `checkpoint.tlisp` in its list. The four checks of §4.1 (c) pass for that file. It is the proof for steps 1 to 7.
- **Undo.** Revert the commit.

#### Step 1 — `agent/path-guard`

- **What moves.** `has-dotdot-p` (1694–1695), `dotdot-scan` (1697–1703), `path-contained-p` (1705–1733) to `src/tlisp/core/agent/path-guard.tlisp`.
- **Call sites.** `run-read` (592), `run-edit` (1803).
- **The test.** `test/unit/agent-path-guard.test.ts`. `path-contained-p` is exported today (`:12`), so step 1 needs no export line. The cases, each one call with a real directory:
  - an empty path and an absolute path give nil (1706–1707);
  - `../x`, `a/../x` and `a..b` give nil (1697–1708);
  - a file that exists and a file that does not exist yet, both inside, give `t` (1724–1733);
  - a link inside that points outside gives nil, for a target that exists and for a target that does not exist (1719–1723, 1729).
- **What it must show.** The same nine results before and after the move. The form check is empty for three forms. The module loads under its new name.
- **Old test.** The block "ollama gate pattern gaps (r133)" (`:710`): the tests at `:695` and `:740` are the two containment cases.

#### Step 2 — `agent/action-snapshot`

- **What moves.** 18 forms (Appendix B, module `agent/action-snapshot`) to `src/tlisp/core/agent/action-snapshot.tlisp`: the output contract (`bash-body` 673–674, the parsers 1658–1683), the six shell builders (695–768), the two wraps (770–901) and the readers (1348–1439).
- **Export line in step 2-a.** Nine names: `bash-body`, `has-exit-p`, `exit-code`, `strip-exit`, `snapshot-wrap`, `scan-wrap`, `take-scan-files`, `split-paths`, `join-take`. `scan-paths` is exported today (`:18`).
- **Call sites in functions that stay.** `run-bash-now-1` (940–942), `bash-sentinel` (1509, 1514, 1518, 1553). Call sites in functions that move later are renamed with their function: `action-checkpoint` (1082), `report-outside-checkpoint` (1181, 1190, 1194, 1230, 1257), `load-action-lines` (1997), `record-action-pair` (2036), `revert-latest-action` (2227).
- **The test.** `test/unit/agent-action-snapshot.test.ts`.
  - The output contract, run for real with `sh -c`: a command with 40 lines of output ends with `TRUNCATED:10` and `EXIT:0`; a command that fails ends with `EXIT:<its code>`; the three parsers read the code and strip the line.
  - `scan-paths`: the assertions of the old tests at `:3947` (a name cut at the cap is dropped and the flag says so) and `:4005` (the cap counts bytes).
  - The snapshot wrap, run for real in the repository: after a command that changes a file, the trees file holds two names of 40 hex digits that differ; after a command that changes nothing, one name twice; a write to an ignored path is in the ignored list; `agent-scan-read` returns six elements and the files are gone.
  - The scan wrap: the same without the trees file.
- **What it must show.** The same results before and after. The form check is empty for 18 forms.
- **Old test.** The block "ollama ordinary-bash checkpoints (r155)" (`:2783`). Its lines for this module are in the table of §4.4.

#### Step 3 — the action capture layer in `fikra/checkpoint`

- **What moves.** Into the existing `checkpoint.tlisp`: `act-seq` (109), `act-mint` (110–118), `hex40-p` (977–980), `action-capture` (1003–1018), `capture-threw` (1020–1032), `checkpoint-failed` (1039–1048). `hex40-scan` (982–986) is not moved: it is dropped.
- **Export line in step 3-a.** Four names: `act-mint`, `hex40-p`, `action-capture`, `checkpoint-failed`.
- **Call sites.** `run-bash-now` (907), `run-edit` (1826, 1832, 1858), `backend-decide-inner` (3379), `bash-sentinel` (1566). Call sites in functions that move later: `action-checkpoint` (1075, 1097, 1122, 1125, 1127).
- **The test.** `test/unit/fikra-checkpoint-action.test.ts`. It does not change `test/unit/fikra-checkpoint.test.ts`.
  - `capture-action` returns a ref's name, and the event `checkpoint-ready` carries the `act` and the `stage` that were given;
  - a capture that fails returns nil and emits `checkpoint-error` with the `act` and the `stage`. The failure is a stub `git` first on the `PATH`, one that fails on `write-tree` (the trick of `test/unit/fikra-checkpoint.test.ts:110-115`), with the `PATH` of the test process changed around the call;
  - a capture that throws returns nil and emits the `checkpoint-error` of `capture-threw`;
  - the three carriers are nil again after each of the three paths. They are observed through the next capture, because `checkpoint.tlisp` has a getter for `act` only (`:127-131`): after each path, a second `capture-action` with nil for the three gives an event without `act` and without `stage`, in the log of the current thread. The first call of each path gives an owner, so a leaked owner would send the second event to another thread;
  - `report-failed` emits `checkpoint-error` to the current thread and sets the status that begins "Fikra: action checkpoint FAILED";
  - `act-mint` gives `"1-1"`, then `"1-2"`, in a thread with turn count 1;
  - `hex40-p` takes 40 lowercase hex digits and nothing else.
- **What it must show.** The same results before and after. The form check is empty for five forms. In `hex40-p` it shows one name: the call of the scan. The text of the dropped `hex40-scan` equals the text of `fikra-checkpoint-hex40-scan` (`checkpoint.tlisp:286-290`), name apart.
- **Old test.** `:3788` (each edit has its own post ref), `:3867`.

#### Step 4 — `agent/action-coverage`

- **What moves.** `report-outside-checkpoint` (1158–1274), `mode-changed-paths` (1282–1291), `nonempty` (1295–1301), `list-hash` (1304–1308), `examine-cap` (1316), `outside-scan` (1325–1341) to `src/tlisp/core/agent/action-coverage.tlisp`.
- **Export line.** None. The three names the test calls are exported today (`:20-21`).
- **Call sites.** `action-checkpoint` (1104–1106), `bash-sentinel` (1580–1584).
- **The test.** `test/unit/agent-action-coverage.test.ts`. It builds two trees in the repository with `git add -A` and `git write-tree`, and calls the report with them.
  - nothing scanned: no event, and no git command (the report returns before any);
  - one changed path that is in neither tree: one `checkpoint-error`, with `qual` "not held", and the reason begins "1 path(s) the checkpoint cannot hold changed";
  - the same with an `act`: the event carries the `act`;
  - the truncate flag set and no path: one event with `qual` "coverage not established", and no status;
  - equal trees and one path: the status is set;
  - the same path in two lists: reported once;
  - `outside-scan` and `list-hash`: the assertions of the old tests at `:4027–4048`.
- **What it must show.** The same results before and after. The form check is empty for six forms.
- **Old test.** The direct calls at `:4104–4260`, and the tests of §4.4.

#### Step 5 — `agent/actions`, the key, and the switcher

- **What moves.** The 34 forms of Appendix B, module `agent/actions`, to `src/tlisp/core/agent/actions.tlisp`: `count-posts-prefix` and `turn-guidance` (312–329), `last-pre-name` (659–664), and lines 1885–2403. Two functions are new code: `agent-action-last-pre-get` and `agent-action-last-pre-set`.
- **Export line in step 5-a.** Four names: `load-action-pairs`, `git-rel-path`, `restore-paths`, `turn-guidance`.
- **Call sites.** `run-edit` (1865, 1866), `action-checkpoint` (1120, 1121), `bash-sentinel` (1572, 1585), `backend-decide-inner` (3378, 3387, 3388), `tool-round` (480), `resume-from` (1649), `handle-reply` (3229), `continue` (3479). And `mode.tlisp:148`, with its comment at `:144-147` (§3.7). The five lines that read or set `last-pre-name` in a function that stays (1572, 1585, 3378, 3387, 3388) become the getter and the setter.
- **The key.** `mode.tlisp:148` requires `agent/actions` and calls `agent-action-revert-latest` (§3.7).
- **The switcher.** Decision 3: the new variable and the one change in `fikra-backend-available-p` (`adapter.tlisp:39-45`), described in §3.7.
- **The tests.** `test/unit/agent-actions.test.ts` makes refs with `fikra-checkpoint-capture` (`checkpoint.tlisp:212`) and calls the module directly. The cases are the behaviours of the old tests at the lines of §4.4 for this module: record and reload, tombstone, the scope of the focused thread, the revert of content, of an added file, of a symlink, the index left alone, the staged note, each refusal, the partial restore, the own paths of an edit, the guidance event, and the getter and the setter of `last-pre-name`.
  `test/unit/fikra-backend-switcher.test.ts` is new code, with the five assertions of §3.7. Its first assertion, that the picker brings `ollama` into the list, is seen to fail before the change in the adapter.
- **What it must show.** The same results before and after. The form check is empty for 34 forms. In a fresh session, where the ollama backend was not loaded before, with a focused thread and no recorded action, `SPC a C-r` shows "Fikra: no action to revert in this thread" as before (2214), and `fikra-list-backends` does not list `ollama` until the switcher is used. In a session that loaded the backend before, the name stays registered: nothing removes a name from the registry (`adapter.tlisp:33-37`).
- **Old test.** The blocks at `:565`, `:829`, the probes at `:1431–1566`, and `:2797–3425`.

#### Step 6 — `agent/action-checkpoint`

- **What moves.** `action-checkpoint` (1063–1127) and `marker-tokens` (1130–1136) to `src/tlisp/core/agent/action-checkpoint.tlisp`.
- **Export line.** None. `action-checkpoint` is exported today (`:16`).
- **Call site.** `bash-sentinel` (1533). The call gets the new name. The two lines around it do not change.
- **One line of the body changed in step 5.** The `setq` of `last-pre-name` at 1120 became a call of `agent-action-last-pre-set` in step 5, at the same place, before the record at 1121. Step 6 changes nothing in the body beyond names.
- **The test.** `test/unit/agent-action-checkpoint.test.ts`.
  - a trees file with two different trees and a list of changed entries: the two refs `refs/fikra/<thread>/<turn>-a<N>` and `-a<N+1>` exist, a `checkpoint-ready` event carries the `act`, and `actions.jsonl` has one line;
  - one tree twice: no ref, no line;
  - a file whose text is not two tree names (`0; touch PWNED deadbeef`): nothing is sealed, no file `PWNED` appears, the status says "action checkpoint FAILED", a `checkpoint-error` is in the log, and the file is removed (the old test at `:2898`);
  - two names of 40 hex digits that name no object: the same (the same test);
  - no file: the same status (the test `usable` at 1075);
  - a directory that is not a git repository: no event (1096).
- **What it must show.** The same events, the same refs and the same order before and after. The form check is empty for `marker-tokens` and shows that one line in `action-checkpoint`. The old test's five calls (2903–2921, 3054, 3059) use the new name.
- **Old test.** 2898, 2930, 3049, 3703; the direct calls at 2903–2921.

#### Step 7 — `agent/history`, the last of the seven

- **What moves.** The 29 forms of Groups I and J to `src/tlisp/core/agent/history.tlisp`: `tool-exchanges` (94), the store (2414–2485), the builder (2487–2809).
- **Export line in step 7-a.** Three names: `remember-exchange`, `merge-deltas`, `completed-events`.
- **Call sites.** `backend-start-turn` (298), `tool-round` (468), `resume-from` (1637), `resume-rest` (3506, 3519).
- **The changes in nine bodies**, all named in §3.3: `agent-history-remember` takes the round; `agent-history-messages` takes the cap; `agent-history-start`, `turn-costs`, `turn-size`, `rounds-size`, `history-scan`, `rounds-rest` and `rounds-count` pass the cap down or read it, also in the calls by which each of the three `rounds-` functions calls itself (2713, 2803, 2809). `history-scan` calls `json-encode` for `json-string`. The callers pass `fikra-ollama-round` and `fikra-ollama-max-rounds`.
- **The test.** `test/unit/agent-history.test.ts`.
  - `merge-deltas`: adjacent text of one speaker is one message; a tool event ends a message; a marker event does not;
  - `completed-events`: a turn without an end is left out; a turn in a reverted range is left out; an ending of an earlier turn does not close the open turn; a question without a turn does not join the next question;
  - the budget: the newest whole turns within 6,000 characters; a turn bigger than the window gives no history;
  - the store: a remembered fragment is one hex line in the file; after `agent-history-reset` the file reloads; a value in memory wins over the file; an append that fails sets the status;
  - the message array: the order of the old test at `:1010`.
- **What it must show.** The same results before and after. The form check shows exactly the changes named. The eight calls of `history-messages` in the old test gain the argument `4`, the value of `max-rounds` (189).
- **Old test.** `:358`, `:409`, `:959–1181`, `:1550`, and `:1799–2043`.
- **Left over.** After step 7 the export list of `backend-ollama.tlisp` has 19 names, none of a function that moved (§3.2). The header comment of the file (`:23-36`) says what the file is now. After step 7, `git diff --stat` shows, under `src/tlisp/core/`, changes in `agent/` and `fikra/` only; outside it, the one line of the loader and the tests.

#### Step 8 — the turn revert goes through the shared restore (decision 2, step one)

This step adds code and changes `diff.tlisp`. It moves nothing out of the backend.

- **New code first**, in `agent/actions`, with tests in `test/unit/agent-actions.test.ts` that are seen to fail before it:
  - `agent-action-restore-paths` accepts `post` = nil. With nil: a path is restored from `ref` into the working tree only; a path that `ref` lacks is removed, and the removal is checked; the executable bit is not repaired; nothing is counted; no status is set.
  - `agent-action-revert-preserved-count-get ()`, exported: the number of staged entries that the last restore left in place.
- **Before any change in the viewer**, the tests that pin the revert of today are run, and their result is recorded: `test/unit/fikra-diff-nav.test.ts` (`:82-172`), `test/unit/untracked-newfile-patches.test.ts` (`:138-171`), `test/unit/fikra-thread-context.test.ts` (`:328-329`), `test/unit/diff-face.test.ts` (`:168`). A failure that exists before this step is recorded as known. It is not counted against the step.
- **The change in `diff.tlisp`:**
  - `(require-module agent/actions)` at the top of the module, next to the one that is there (`:18`);
  - `fikra-diff-restore-one` (`:612-665`): the guard stays (`:621-635`). Lines 641–664 become one call: `(agent/actions/agent-action-restore-paths root base completion (list p) (list))`. The function still answers "ok", "DIV:<path>" or the failing path.
  - `fikra-diff-restore-live-one` (`:727-764`): the classification stays (`:728-729`). Lines 735–764 become one call: `(agent-action-restore-paths dir tree nil (list p) (list))`.
  - `fikra-diff-revert-completed-exec` (`:560-605`) and `fikra-revert-confirm-accept` (`:849-866`) add the note on staged entries to their status, with the count of the getter.
- **What it must show.**
  - The four test files pass after the step, with one assertion changed on purpose: `test/unit/untracked-newfile-patches.test.ts:164-165`, the end of the case that begins at `:158`. Today the staged entry of a file the turn made is gone after the revert. After the step it stays, and the status says so. The assertion at `:152-153` does not change: before the turn the file was not staged, and after the revert it is not staged either.
  - The two rules of the index are those of the table in §3.8.
  - `rg -n '" checkout |" restore ' src/tlisp/core/fikra/diff.tlisp` prints nothing: no git command of a revert is left in the viewer.
- **A live check at the end**, recorded in the ledger: one turn with the Claude backend that edits a file; `SPC a R`, then `r`; the file is back and the index is as it was.
- **Undo.** Revert the commits of the step.

#### Step 9 — the Claude backend records an action (decision 2, step two)

This step adds code. It moves nothing. It starts with the three measurements of §3.9; their results go into the ledger before any code.

- **New code first**, with a new test file, `test/unit/fikra-claude-actions.test.ts`, and no real CLI:
  - the handler is called as the daemon calls it, `fikra/approvals/fikra-approval-enqueue` with a live scope (`approvals.tlisp:470`), for `Write` with a path. The pre ref exists, the pending id is set, and the scan stamp is there;
  - a `user` line with one `tool_result` is fed through `fikra-backend-claude-line-events-for` (`backend-claude.tlisp:547`). The post ref exists, `actions.jsonl` has one line with the path as the own path, the tool-result row carries the checkpoint marker, and the pending id is cleared;
  - the same with a `Bash` mediate and its result: a pair is recorded, and the row carries the coverage report of the scan;
  - a rejected mediate: no post ref, no line;
  - a `tool_use` and a `tool_result` with no mediate before them: no line in `actions.jsonl`, and the row at the end of the turn names one mutating call without an action checkpoint;
  - `agent-action-revert-latest` undoes the recorded edit.
  Every assertion is seen to fail before the code.
- **The code:**
  - `approvals.tlisp`: at the start of the live branch of `fikra-approval-enqueue` (`:481`), the pre-capture, the action id and the scan stamp, for a kind that mutates; kept with the id of the mediate.
  - `backend-claude.tlisp`: where `tool-result` events are made (`:431-459`), the scan, the post-capture, the record and the coverage report; the count of mutating calls without a record for the row at the end of the turn.
  - `agent/action-snapshot.tlisp`: two functions that run the scan from the daemon, `agent-scan-mark ()` and `agent-scan-run ()`, built from the shell builders that are already there (`:704-768`).
  - `backend-codex.tlisp`: no record. Its turn end (`:280-283`) adds one row: codex records no action checkpoints.
- **What it must show.** The new file passes. The three test files of the gate and of the Claude backend pass unchanged: `test/unit/fikra-backend-claude.test.ts`, `test/unit/fikra-approvals.test.ts`, `test/unit/fikra-gate-keys.test.ts`. One live check at the end, with the real CLI, in the mode `approval-required`: a turn with one edit and one shell command; each is reverted with `SPC a C-r`; recorded in the ledger.
- **Not in this step.** The codex backend (§3.9). A call that skips the gate (§3.9).
- **Undo.** Revert the commits of the step.

### 4.4 What the old test gives: the list of behaviours

The old test is the list for steps 1 to 7. Each new test file takes its cases from these lines.

| Module | Lines in `test/unit/fikra-backend-ollama.test.ts` |
|---|---|
| `agent/path-guard` | 695 (`..` refuses), 740 (a link that points outside refuses) |
| `agent/action-snapshot` | 1217 (the truncation notice), 453 (the exit status of a failing command), 3947, 4005 (the byte cap), 3311 (`.tmax` never in a snapshot), 3220, 3291 (ignored entries), 3639, 3659, 3681 (names with a space, a newline, a leading dash), 3703 (a marker the command plants), 3719, 3744 (hard links) |
| `fikra/checkpoint` (extension) | 3788 (each edit has its own ref), 1133 (the refs before and after an approved command) |
| `agent/action-coverage` | 3181 (an ignored path), 3449 (a nested repository), 3484–3620 (`chmod`), 3533 (a new file with an old time is not reported), 3561 (a retargeted link), 3766 (a copy over an identical file), 3867, 3906, 3947, 4005; the direct calls at 4027–4048 and 4104–4260 |
| `agent/actions` | 1161, 1237 (the two refusals), 1321 (a no-change action), 1347, 1364 (byte-exact compare), 1388, 1407 (after a restart), 1444–1535 (staged entries, another thread, a partial restore), 2797–3173 (the ordinary command and its revert), 3241–3425 (the staged note), 3822, 3846 (the guidance) |
| `agent/action-checkpoint` | 2898 (a bogus marker), 2930 (a snapshot that cannot run is a visible failure), 3049, 3703; the direct calls at 2903–2921 |
| `agent/history` | 358, 409, 959, 1010, 1070, 1107, 1181, 1262, 1291, 1550, 1799–2043 |

## 5. Risks, measures of done, what is left open

### 5.1 Risks

| # | What can break | How it shows | The check that catches it |
|---|---|---|---|
| 1 | A variable stays in the backend while a function that sets it moves, or the other way round | The error "set!: variable … is not defined". Inside a `condition-case` it shows nothing. | The table in §3.6: every setter and every reader of the first ten variables is in the list of moved forms; the eleventh, `last-pre-name`, is reached from the backend through the getter and the setter. Each new test calls every moved function that sets a variable. |
| 2 | A name is not exported in the new module | The name does not resolve. The sentinel's checkpoint blocks run inside a `condition-case` (`backend-ollama.tlisp:1507`, `:1547`), so there it shows nothing: the action is not recorded. | Boundary check 4 (§4.1 c). A search that every `agent/<module>/<name>` and every `fikra/checkpoint/<name>` under `src/` is in the export form of that module. Each new test calls every export. |
| 3 | A form in a new file is one paren short | The `defun` forms after it are not defined. The load gives no error. | Boundary check 3, and the rule of `docs/learnings.md`: after a change to a `.tlisp` file, evaluate the file and require the module in an editor. |
| 4 | A cycle among the modules | "Circular module dependency detected". The module does not load. | The graph of §3.5 has no cycle. The load check (§4.1 d) after every step. |
| 5 | A new name equals an exported name of another module | "Ambiguous module export" in a module that calls that name without a module. | A search of the 98 new names and of every `export` form. Done for this RFC: no match. Repeated at every step, also for the 20 names of the export lines. |
| 6 | The loader line is missing or wrong when the first module moves | "Module 'agent/path-guard' not found". The load check fails at step 1. | Step 0 comes first, with its own test. |
| 7 | The switcher does not load the ollama backend | The backend is missing from the picker, and a choice of it by name answers "not available". | `test/unit/fikra-backend-switcher.test.ts` (step 5). |
| 8 | The first use of the switcher is slow, because it loads the backend and probes it | A pause of up to about two seconds when the picker opens and no ollama server runs. | The time of the load is measured at step 5 and written into the ledger. If it is too long, the alternative is to load the backend in `fikra-start`. |
| 9 | Step 8 changes what a revert does to the index | A staged entry stays after a revert of a turn. The user did not expect it. | On purpose (§3.8). The status says how many entries stay. The tests of the viewer are changed in one place, which is named. |
| 10 | Step 9 pairs a result with the wrong mediate | A revert restores the wrong state. | The measurement 2 of §3.9 before any code. When the pairing is not certain for a turn, the turn records no action. |
| 11 | Step 9 makes the gate wait longer | A slower answer at the gate. | The measurement 3 of §3.9 before any code. |
| 12 | A function that runs in a callback context (a filter or a sentinel) behaves differently after the move | A result row or a checkpoint event does not arrive. | The five functions keep their callers: `record`, `report`, the seal, the scan reader and the parsers. The same-session contract is pinned by `test/unit/zz-callback-context-state.test.ts` (`src/tlisp/CLAUDE.md`). The blocks of the old test for the async command (`:2433–2782`) run by name filter, when they finish (§4.1 e). |
| 13 | RFC-045 lands first and moves the old test or cuts it | The line numbers of §4.4 are wrong. | Each step names the blocks of the old test by title. |
| 14 | A test run touches the socket of the user's running editor | The editor loses its daemon. | Every run with a private `TMAX_SOCKET`, `HOME` and `TMPDIR` (RFC-039 §5, AC3). |
| 15 | A call to `module/name` costs more than a call inside a module | A slower tool round. | Not measured: this order runs no benchmark. The moved functions run once per tool call, not once per stream chunk. Measure before and after step 7, in the implementation. |

Risk 12 has a limit that the move does not change. In a daemon with several editor sessions, a callback reads a module variable of another session as its first value, by the evidence of one incident; no fixture proves it (`src/tlisp/CLAUDE.md`, "Cross session"). The ledger and the exchange store are module variables, before and after the move.

### 5.2 Measures of done

| # | Measure | Number |
|---|---|---|
| 1 | `backend-ollama.tlisp` | at most 1,900 lines, from 3,632 |
| 2 | `agent/path-guard.tlisp` | at most 70 lines |
| 3 | `agent/action-snapshot.tlisp` | at most 400 lines after step 2, at most 450 after step 9 |
| 4 | `agent/action-coverage.tlisp` | at most 240 lines |
| 5 | `agent/actions.tlisp` | at most 640 lines after step 5, at most 670 after step 8 |
| 6 | `agent/action-checkpoint.tlisp` | at most 120 lines |
| 7 | `agent/history.tlisp` | at most 450 lines |
| 8 | `checkpoint.tlisp` | at most 580 lines, from 460 |
| 9 | The loader | one condition changed in `src/tlisp/module-loader.ts`; one test in `test/unit/module-system.test.ts` loads `agent/probe` from a temporary core directory and is seen to fail before the change |
| 10 | Forms moved | 99 leave the backend: 98 under a new name, and `hex40-scan` dropped because the same function is in `checkpoint.tlisp`. New code that is not a move: the getter and the setter of `last-pre-name` (step 5); the getter of the staged count and the nil form of `post` (step 8); `agent-scan-mark` and `agent-scan-run` (step 9) |
| 11 | The form check | empty for 87 of the 98 forms that move; one line differs in `hex40-p` and one in `action-checkpoint`; only the named lines differ in the nine forms of step 7 |
| 12 | Test files | seven new files for steps 1 to 7, one per module, the extension of `checkpoint.tlisp` included. Each passes alone under the 150 s cap, before its move and after it. Three more for steps 0, 5 and 9: the boundary test, the switcher test, `fikra-claude-actions.test.ts` |
| 13 | The boundary test | passes for the six new files |
| 14 | The search of §3.1 | prints nothing for the six new files and for `checkpoint.tlisp` |
| 15 | Dependencies | no module under `agent/` requires a backend; no module under `agent/` is required by `thread.tlisp`, `event.tlisp` or `checkpoint.tlisp` |
| 16 | Old names | one search finds no `fikra-ollama-` name outside `backend-ollama.tlisp` and its test. No function with an old name is left in the backend (decision 4) |
| 17 | The old test | its 99 calls, on 97 lines, of the eleven names use the new names. Each block that was run is recorded as passed, or as "not run" |
| 18 | The switcher | `test/unit/fikra-backend-switcher.test.ts` passes: the key does not load the backend, the switcher does, and the adapter reaches it |
| 19 | The turn revert | `rg -n '" checkout |" restore ' src/tlisp/core/fikra/diff.tlisp` prints nothing. The four test files of the viewer pass, with one assertion changed on purpose |
| 20 | The action record of the Claude backend | `test/unit/fikra-claude-actions.test.ts` passes, each assertion seen to fail first. The three live measurements and the live check are in the ledger |
| 21 | The codex backend | its row at the end of the turn says that it records no action checkpoints |
| 22 | The whole suite | one full run. Its failures are the failures known on `main` at that time and no other. `typecheck`, `typecheck:src` and `typecheck:test` are clean. |
| 23 | The keys | in a fresh live editor, `SPC a C-r` reverts a recorded action of the focused thread and says "no action to revert in this thread" when there is none; the picker lists the ollama backend; `SPC a R` reverts a turn and leaves the index as it was |

### 5.3 What is left open for the implementation

The five decisions are settled. These points are not questions for the user. They are work, or a limit, that the implementation meets.

- **Codex, step two.** The codex backend cannot record an action on `codex exec --json` (§3.9). It needs the codex app-server protocol. That is an RFC of its own.
- **Three live measurements** before the code of step 9 (§3.9).
- **The calls that skip the gate** in the Claude backend get no action record (§3.9). A gate with an automatic allow would record them, and it changes what three runtime modes do.
- **The tombstone event.** Nothing emits `checkpoint-reverted` in production (§3.8). It needs an issue of its own.
- **Three modules work for the current thread only** (§3.6). They take the thread id as an argument when a package without a thread needs them.
- **The things noticed in §2.8:** the action stack of another thread after a revert, `resume-rest-for` and `backend-seed-unused` with no caller, `round-text` with no reader, the learning that is out of date.
- **The viewer's guard and the action revert's guard** are two rules (§3.8).

### 5.4 Out of scope

- To un-table the ollama backend, and to make its old test finish (RFC-045).
- To remove `revert.tlisp`. It is used by nothing under `src/` (§2.5). After step 8 it is the only revert that writes the index, and nothing calls it.
- A runner for async commands that every backend uses. Four parts of fikra have a process table, a filter and a sentinel today: `checkpoint.tlisp:361-453`, `backend-ollama.tlisp:925-972` and `:1441-1611`, `backend-claude.tlisp:29-50` and `:635-708`, `backend-codex.tlisp:40-44` and `:200-291`.
- The park and the decision of the backend.
- The twins. An alist getter is defined in other fikra modules (`ghost.tlisp:312`, `backend-codex.tlisp:161`, `plan.tlisp:122`, `backend-pausing.tlisp:72`, `backend-claude.tlisp:526`, `thread.tlisp:251`, `workflow.tlisp:61`) and in the ollama file (`:3266`). A shell-quoting helper is defined in `worktree.tlisp:528`, `backend-claude.tlisp:263`, `thread.tlisp:103`, `checkpoint.tlisp:98`, `revert.tlisp:114`, `stagehand/status.tlisp:549` and `commands/markdown/links.tlisp:15`. The edit preview is defined in two backends.
- The standalone profile of T-Lisp: it does not look under the core directory, for no prefix (§3.4).
- The documents that name the old names and describe the past: RFC-013, RFC-029, SPEC-042, SPEC-046, `docs/learnings.md`.

### 5.5 What I did not check

- I ran no test and no benchmark. So I do not know how long a new test file takes, I do not know which blocks of the old test finish by name filter, I do not know whether the four test files of the viewer pass today, and the form check is a recipe that I did not see run.
- The T-Lisp facts of §4.2 are read in the code. I executed none of them.
- Step 9 rests on a reading of the Claude backend, the bridge and the approvals module. I did not run the real CLI, so I did not see when a mediate arrives, in which order several mediates arrive, or whether every mutating tool asks in the default mode. §3.9 names the three measurements.
- I did not read `test/unit/fikra-backend-claude.test.ts`, `fikra-approvals.test.ts` and `fikra-gate-keys.test.ts`, the three files that step 9 must leave unchanged.
- I did not open RFC-045. What I say about it comes from the orders for this RFC.
- I did not follow how the compiled binary finds the core directory, beyond three lines (`src/editor/editor.ts:116-124`).
- I did not compare `stagehand-shq` with `fikra-thread-shq`, and I did not read the six `stagehand` modules beyond their function names.
- I did not press `SPC a C-r` or `SPC a R` in a live editor. §3.7 and §3.8 come from the code.
- The defect candidate of §2.8 comes from the code. I did not reproduce it.
- The cost of a `module/name` call is not measured. The time to load the ollama backend at the first use of the switcher is not measured.
- The line numbers of the old test are those of the file at `c0517dd6`.
- I listed the titles of the tests that the old file declares with `tt(`. I did not read the lines 4020 to 4830 of that file test by test.
- For §3.4 I searched for the four prefixes and for `tlisp/core`. I did not read every file under `src/` for another kind of dependency on the place of a module.

## 6. Review record

Rounds 1 to 3 reviewed the plan of 2026-11-28, before the decisions of the user. Their findings are kept, because they shaped the map and the steps. Round 4 reviewed this version, with the decisions.

2026-11-28

Reviewed by: codex (`codex exec --sandbox read-only`, round 1, on commit `a37f2abb`)

Checked, by the reviewer's own account: the RFC with both appendices; the main claims about the migration and the evaluator; the line count and the byte count of the backend; 98 rows of Appendix B and its 34 exported rows; the proposed names against `src/`, `test/` and `scripts/`. Not checked by the reviewer: every claim about the code, a sample of 30 rows of Appendix A, every user of a shared module. The reviewer ran no test.

Grade of round 1: 4/10.

| # | Finding of round 1 | Severity | What changed |
|---|---|---|---|
| 1 | The old test calls 14 names that move, not 8: also `history-messages`, `exchanges-file-get` and `tool-exchanges-reset`. The calls of `history-messages` also need a new argument. | high | Fixed. §2.3, §4.1, step 7, Question 4 and measure 16 now say 14 names, 99 calls on 97 lines, and name the new argument. |
| 2 | Step 6 moved the write of `last-pre-name` to after the record. Today the write comes first (1120, then 1121). | high | Fixed with another design. The variable moves to `fikra/actions`, with a getter and a setter (§3.3, §3.5). The write stays at 1120, before the record. Step 6 changes no body beyond names and that one line, which step 5 makes. |
| 3 | The recipe said that a new test runs before its move "without the backend", but before the move the names live in the backend. Step 7 also changes the number of arguments of two functions. | high | Fixed in §4.1. The commit `<step>-a` loads the backend module. After `<step>-b` the test must not load it. The two differences beyond names are named. |
| 4 | Ten variables move, not nine. The table had ten rows. | medium | Fixed in round 2: the count is made again after `last-pre-name` was added. 27 stay and 11 move, in §3.2 and §3.5. |
| 5 | `hex40-p` calls a scan that had no new name, so the form check could not be empty. | medium | Fixed. The scan maps to `fikra-checkpoint-hex40-scan`, and `hex40-p` is named as an exception (§4.1, step 3, Appendix B). |
| 6 | Six line ranges had a wrong thousands separator. | medium | Fixed: 695–768, 770–901, 110–118, 977–980, 312–329. |
| 7 | Appendix A left out a variable that a function reads and sets (`act-seq` in `act-mint`, `action-posts` in `record-action-pair`), and listed `action-posts` as used by the test. The test uses `action-posts-get`. | medium | Fixed. The table was made again. "Reads" lists every variable a function reads. A use outside the file must match the whole name. |
| 8 | "The key no longer registers the backend" holds in a fresh session only. Nothing removes a name from the registry. | medium | Fixed in step 5 and in risk 6. |
| 9 | The error for a qualified name that is not exported depends on how the caller required the module. | low | Fixed in §4.2, fact 1. |
| 10 | The review itself was not complete. | low | Not a defect of the RFC. Recorded here. |

Changed in the same revision, from my own reading: the test of step 3 (how a capture is made to fail), the test of step 6 (the marker cases, taken from the old test at `:2898`), and the description of the fixture.

Reviewed by: codex (round 2, on commit `e57d83e7`)

Checked, by the reviewer's own account: the RFC with both appendices; the line count, the byte count and the two definition counts of the backend; the 99 rows of Appendix B and its 34 exported rows; every use of `last-pre-name`; the table of the test calls. The reviewer did not verify the rest, among it the sample of Appendix A and the T-Lisp facts. The reviewer ran no test.

Grade of round 2: 4/10.

| # | Finding of round 2 | Severity | What changed |
|---|---|---|---|
| 1 | Step 5 did not list line 3,387, which reads `last-pre-name` to set `last-pre-sha`. | high | Fixed. Five lines of the backend become the getter and the setter: 1572, 1585, 3,378, 3,387, 3,388 (§3.3, step 5). The reviewer confirmed that the write at 1120 stays before the record at 1121. |
| 2 | Eleven variables move, not ten, after `last-pre-name` was added. | medium | Fixed. 27 stay and 11 move. |
| 3 | "Fourteen names" was used for the eleven names the test calls. The fourteen are the exported names that move. | medium | Fixed. §2.3 says both numbers and names the three that the test does not call. §4.1, Question 4 and measure 16 say eleven. |
| 4 | Four line citations of the snapshot module were said to point to other code, and `bash-body` was given as line 1,673. | medium | Partly fixed. `bash-body` is at 673 (§3.3, step 2). The other citations were right (771–790, 757, 766, 817, 727–732, 696, 842), checked against the file; the thousands separator is dropped there too, because all are below 1000. |

Changed in the same revision, from my own reading: every line citation of the prose sections was compared with the list of line numbers that has a thousands separator.

Reviewed by: codex (round 3, on commit `56a83509`)

Checked, by the reviewer's own account: the RFC with both appendices and the two earlier reviews; the line count, the byte count, the two definition counts and the comment-only lines of the backend; the key that loads the module, the adapter contract and the call sites of the history builder; some relations of the existing modules; the six uses of `last-pre-name`, with the write at 1,120 before the record at 1,121; the evaluator and the registry code for module environments, assignment across modules, a module that is loaded twice, qualified names and cycles; some rows of both appendices, some steps, the export lists and the table of the history calls. Not checked by the reviewer: every claim about the code, every user and export of the existing modules, all the rows named for sampling, every proposed name against the code, every count and size, and whether an existing module already does what a proposed module does. The reviewer ran no test.

Grade of round 3: 5/10.

| # | Finding of round 3 | Severity | What changed |
|---|---|---|---|
| 1 | The test of step 3 wants to see that owner, act and stage are nil again, but `checkpoint.tlisp` has a getter for `act` only. | medium | Fixed. The test observes the three through the next capture (step 3). |
| 2 | Appendix A does not list a function as its own caller. `rounds-size` calls itself, and step 7 must pass the cap in that call too. | medium | Fixed. The legend of Appendix A says so. Step 7 names the three calls by which the `rounds-` functions call themselves. |
| 3 | `backend-seed-unused` was called a seam for the test. It is not exported. | low | Fixed. §2.4 and §2.8 say that it is defined, not exported and called by nothing. |
| 4 | Two line citations kept the thousands separator. | low | Fixed. No line number below 2,000 in the prose has a separator now. |

Three rounds were allowed on 2026-11-28. The grade did not reach 9. The changes after round 3 were reviewed in round 4, below.

2026-11-29

Reviewed by: codex (round 4, on this version, before the landing commit)

The prompt of this round was narrow: it named 34 claims and the file and the line of each (the loader, the keys and the switcher, the turn revert of the viewer, the Claude stream and the gate, twelve rows of each appendix, and the counts). The reviewer reported every item as checked and none as not checked.

Grade of round 4: 9/10.

| # | Finding of round 4 | Severity | What changed |
|---|---|---|---|
| 1 | Three of the five test files on the module system do use a module name with a prefix (`editor/`, `std/`). The RFC said that none names a prefix. | low | Fixed in §3.4. None of them tests which prefixes are looked up under the core directory, so none needs a change. |
| 2 | `fikra-list-available-backends` begins at line 120, not 121. | low | Fixed in §3.7. |
| 3 | The second `checkout` of the viewer's restore is at `diff.tlisp:656`, not 657. | low | Fixed in §3.8. |
| 4 | The repair of the executable bit runs at lines 2377–2380. Lines 2358–2360 hold its condition. | low | Fixed in §3.8. |
| 5 | One row of Appendix B (`hex40-scan`) has no new name of its own. | low | Not a defect. The RFC says in that row that the function is not moved and names the function that is already in `checkpoint.tlisp`. |

The reviewer also confirmed that the RFC says the user decided the five quoted points and nothing more.

## Appendix A. Every function and variable of `backend-ollama.tlisp`, by responsibility

Short names: `fikra-ollama-` is dropped (`bash-sentinel` is `fikra-ollama-bash-sentinel`); a name that begins with `backend-` is `fikra-backend-ollama-…`.

- **Lines** is the line of the form, or its first and last line. The comment block above a form is not counted.
- **Reads**, for a function: the module variables it reads, also the ones it sets. A hashmap variable is changed by mutation and is listed as read. For a variable: the functions that read it.
- **Writes with `setq`**, for a function: the variables it sets. For a variable: the functions that set it.
- **Called by, in this file**: the functions of the file that call it. A function that calls itself is not listed as its own caller. `backend-http-filter`, `bash-filter`, `bash-sentinel` and `backend-complete` are callbacks, named as strings (`:354`, `:944-945`, `:369`), and have no caller in the file.
- **Used outside the file**: T is `test/unit/fikra-backend-ollama.test.ts`, M is `mode.tlisp`, S is `scripts/fikra-ollama-chat-live.sh`. The whole name must match: `action-posts-get` in the test is not a use of `action-posts`.
- **Goes to**: the module of §3.2.

**Group A — Transport: HTTP request, NDJSON stream, reply handling.** 47 forms, 456 lines of code, 612 lines with the comments above them.

| Lines | Name | Reads | Writes with `setq` | Called by, in this file | Used outside the file | Goes to |
|---|---|---|---|---|---|---|
| 48 | var `url` | `backend-available-p`, `backend-seed`, `backend-set-url`, `chat`, `resolve-model` | `backend-seed`, `backend-set-url` | — | — | stays |
| 53 | var `bodies` | `backend-complete`, `backend-http-filter`, `forget-request` | — | — | — | stays |
| 55 | var `requests` | `backend-complete`, `cancel-requests`, `deliver`, `forget-request`, `request-live-p`, `stamp-request` | — | — | — | stays |
| 81 | var `streaming` | `backend-capabilities`, `backend-complete`, `backend-http-filter`, `chat`, `set-streaming` | `set-streaming` | — | — | stays |
| 83 | var `stream-bufs` | `forget-request`, `stream-pump`, `stream-scan` | — | — | — | stays |
| 85 | var `stream-content` | `forget-request`, `stream-body`, `stream-take` | — | — | — | stays |
| 88 | var `stream-tools` | `forget-request`, `stream-body`, `stream-take` | — | — | — | stays |
| 192 | var `latest-id` | `backend-seed`, `backend-seed-unused`, `chat`, `latest-id-get` | `backend-seed`, `backend-seed-unused`, `chat` | — | — | stays |
| 196–198 | `set-streaming` | `streaming` | `streaming` | — | T | stays |
| 200–205 | `backend-available-p` | `url` | — | — | — | stays |
| 219–222 | `chomp` | — | — | chat | — | stays |
| 243–244 | `latest-id-get` | `latest-id` | — | request-live-p | T | stays |
| 232–233 | `backend-set-url` | `url` | `url` | — | T | stays |
| 334–357 | `chat` | `model`, `streaming`, `messages`, `url`, `latest-id` | `latest-id` | backend-start-turn, bash-sentinel, continue, resume-from, tool-round | — | stays |
| 366–378 | `stamp-request` | `epoch`, `requests` | — | backend-seed, backend-seed-unused, chat | — | stays |
| 385–390 | `request-live-p` | `requests`, `epoch` | — | backend-complete, backend-http-filter | — | stays |
| 397–403 | `cancel-requests` | `requests` | — | abort-turn, backend-start-turn | — | stays |
| 407–412 | `forget-request` | `bodies`, `requests`, `stream-bufs`, `stream-content`, `stream-tools` | — | backend-complete, cancel-requests | — | stays |
| 2818–2819 | `json-string` | — | — | backend-start-turn, bash-sentinel, calls-json, chat, history-scan, run-edit, run-read, stream-body, tool-round, tool-skip | — | stays |
| 2824–2837 | `backend-http-filter` | `bodies`, `streaming` | — | — | T | stays |
| 2845–2851 | `stream-pump` | `stream-bufs` | — | backend-complete, backend-http-filter | — | stays |
| 2853–2864 | `stream-scan` | `stream-bufs` | — | stream-pump | — | stays |
| 2870–2888 | `stream-take` | `stream-tools`, `stream-content` | — | stream-scan | — | stays |
| 2902–2926 | `deliver` | `requests` | — | stream-pump | — | stays |
| 2928–2931 | `deltas-length` | — | — | deliver | — | stays |
| 2942–2959 | `render-rest` | — | — | handle-reply, tool-round | — | stays |
| 2961 | var `held-status` | `handle-reply`, `tool-round` | — | — | — | stays |
| 2965–2966 | `held-p` | — | — | handle-reply, tool-round | — | stays |
| 2973–2988 | `stream-body` | `stream-tools`, `stream-content` | — | backend-complete | — | stays |
| 2999–3004 | `merge-tool-lines` | — | — | stream-body | — | stays |
| 3006–3010 | `slots-to-calls` | — | — | merge-tool-lines | — | stays |
| 3013–3017 | `line-tool-calls` | — | — | merge-tool-lines | — | stays |
| 3019–3023 | `merge-line-calls` | — | — | merge-tool-lines | — | stays |
| 3026–3042 | `merge-call` | — | — | merge-line-calls | — | stays |
| 3046–3053 | `call-index` | — | — | merge-call | — | stays |
| 3055–3061 | `merge-slot-at` | — | — | merge-call | — | stays |
| 3064–3066 | `slot-merge` | — | — | merge-slot-at | — | stays |
| 3068–3073 | `slot-call` | — | — | slots-to-calls | — | stays |
| 3078–3084 | `merge-args` | — | — | slot-merge | — | stays |
| 3086–3089 | `args-empty-p` | — | — | merge-args | — | stays |
| 3092–3095 | `alist-union` | — | — | merge-args | — | stays |
| 3097–3100 | `alist-put` | — | — | alist-union | — | stays |
| 3102–3109 | `alist-without` | — | — | alist-put | — | stays |
| 3113–3194 | `backend-complete` | `requests`, `pending-message`, `streaming`, `bodies` | `pending-message` | — | — | stays |
| 3199–3240 | `handle-reply` | `pending-message`, `round`, `max-rounds`, `held-status`, `model` | `pending-message` | backend-complete | — | stays |
| 3245–3255 | `resolve-model` | `model`, `url` | `model` | backend-start-turn | — | stays |
| 3259–3264 | `first-model-of` | — | — | resolve-model | — | stays |

**Group B — Adapter and turn state: start, abort, park, decide, resume, seeds.** 33 forms, 430 lines of code, 501 lines with the comments above them.

| Lines | Name | Reads | Writes with `setq` | Called by, in this file | Used outside the file | Goes to |
|---|---|---|---|---|---|---|
| 51 | var `model` | `backend-model-get`, `backend-set-model`, `backend-start-turn`, `chat`, `handle-reply`, `resolve-model` | `backend-set-model`, `resolve-model` | — | — | stays |
| 100 | var `parked-thread` | `abort-turn`, `backend-decide-inner`, `backend-start-turn`, `park` | `abort-turn`, `backend-decide-inner`, `backend-start-turn`, `park` | — | — | stays |
| 130 | var `epoch` | `abort-turn`, `backend-start-turn`, `bash-sentinel`, `request-live-p`, `run-bash-now-1`, `stamp-request` | `abort-turn`, `backend-start-turn` | — | — | stays |
| 120 | var `parked-call` | `abort-turn`, `backend-decide-inner`, `backend-pending-p`, `backend-start-turn`, `park` | `abort-turn`, `backend-decide-inner`, `backend-start-turn`, `park` | — | — | stays |
| 123 | var `parked-rest` | `abort-turn`, `backend-decide-inner`, `backend-start-turn`, `parked-rest-get`, `resume-rest`, `run-calls` | `abort-turn`, `backend-decide-inner`, `backend-start-turn`, `resume-rest`, `run-calls` | — | — | stays |
| 126 | var `parked-acc` | `abort-turn`, `backend-decide-inner`, `backend-start-turn`, `resume-rest`, `run-calls` | `abort-turn`, `backend-decide-inner`, `backend-start-turn`, `resume-rest`, `run-calls` | — | — | stays |
| 135 | var `batch-calls` | `backend-decide-inner`, `batch-index-of`, `run-calls` | `run-calls` | — | — | stays |
| 141–146 | `batch-index-of` | `batch-calls` | — | backend-decide-inner | — | stays |
| 147 | var `last-parked-calls` | `backend-decide-inner`, `resume-rest` | `backend-decide-inner` | — | — | stays |
| 174 | var `turn-home` | `backend-abort`, `backend-start-turn`, `run-bash-now-1` | `backend-start-turn` | — | — | stays |
| 187 | var `round` | `backend-start-turn`, `continue`, `handle-reply`, `remember-exchange`, `resume-from`, `tool-round` | `backend-start-turn`, `tool-round` | — | — | stays |
| 189 | var `max-rounds` | `continue`, `handle-reply`, `resume-from`, `rounds-count`, `rounds-rest`, `rounds-size`, `tool-round` | — | — | — | stays |
| 331 | var `pending-message` | `abort-turn`, `backend-complete`, `backend-seed`, `backend-start-turn`, `bash-sentinel`, `continue`, `handle-reply`, `resume-from`, `tool-round`, `turn-live-p` | `abort-turn`, `backend-complete`, `backend-seed`, `backend-start-turn`, `bash-sentinel`, `continue`, `handle-reply`, `resume-from`, `tool-round` | — | — | stays |
| 246–247 | `parked-rest-get` | `parked-rest` | — | — | — | stays |
| 249–251 | `backend-model-get` | `model` | — | — | S | stays |
| 238–239 | `backend-set-model` | `model` | `model` | — | S, T | stays |
| 226–227 | `messages-get` | `messages` | — | — | T | stays |
| 207–215 | `backend-capabilities` | `streaming` | — | — | — | stays |
| 254–304 | `backend-start-turn` | `pending-message`, `round`, `epoch`, `turn-home`, `parked-call`, `parked-rest`, `parked-acc`, `parked-thread`, `model`, `messages` | `pending-message`, `round`, `epoch`, `turn-home`, `parked-call`, `parked-rest`, `parked-acc`, `parked-thread`, `messages` | — | T | stays |
| 1452–1454 | `turn-live-p` | `pending-message` | — | bash-sentinel | — | stays |
| 3278–3279 | `backend-pending-p` | `parked-call` | — | — | — | stays |
| 3281–3288 | `backend-decide` | — | — | — | T | stays |
| 3293–3302 | `settle-home` | — | — | backend-decide-inner | — | stays |
| 3304–3433 | `backend-decide-inner` | `parked-call`, `parked-thread`, `last-parked-calls`, `batch-calls`, `parked-rest`, `parked-acc`, `pre-failed`, `last-pre-name`, `last-pre-sha`, `next-mediated`, `async-procs` | `last-parked-calls`, `parked-call`, `parked-thread`, `parked-acc`, `pre-failed`, `last-pre-name`, `last-pre-sha`, `next-mediated`, `parked-rest` | backend-decide | — | stays |
| 3442–3449 | `resume-rest-for` | — | — | — | — | stays |
| 3455–3464 | `continue-home` | — | — | backend-decide-inner | — | stays |
| 3466–3486 | `continue` | `round`, `max-rounds`, `pending-message` | `pending-message` | continue-home | — | stays |
| 3488–3542 | `resume-rest` | `parked-rest`, `parked-acc`, `messages`, `last-parked-calls` | `parked-rest`, `parked-acc`, `messages` | continue, resume-rest-for | — | stays |
| 3547–3552 | `kill-children` | `async-procs` | — | abort-turn, backend-start-turn | — | stays |
| 3559–3572 | `backend-abort` | `turn-home` | — | backend-start-turn | T | stays |
| 3574–3604 | `abort-turn` | `epoch`, `parked-call`, `parked-rest`, `parked-acc`, `parked-thread`, `async-procs`, `pending-message` | `epoch`, `parked-call`, `parked-rest`, `parked-acc`, `parked-thread`, `pending-message` | backend-abort | — | stays |
| 3609–3621 | `backend-seed` | `url`, `pending-message`, `latest-id` | `url`, `pending-message`, `latest-id` | — | T | stays |
| 3623–3626 | `backend-seed-unused` | `latest-id` | `latest-id` | — | — | stays |

**Group C — Tool loop: messages accumulator, rounds, tool dispatch, tools.** 13 forms, 298 lines of code, 335 lines with the comments above them.

| Lines | Name | Reads | Writes with `setq` | Called by, in this file | Used outside the file | Goes to |
|---|---|---|---|---|---|---|
| 65 | var `messages` | `backend-start-turn`, `bash-sentinel`, `chat`, `messages-get`, `resume-from`, `resume-rest`, `tool-round` | `backend-start-turn`, `bash-sentinel`, `resume-from`, `resume-rest`, `tool-round` | — | — | stays |
| 69 | var `round-text` | `tool-round` | `tool-round` | — | — | stays |
| 422–437 | `tools-json` | — | — | chat | — | stays |
| 443–485 | `tool-round` | `round`, `round-text`, `held-status`, `messages`, `max-rounds`, `pending-message` | `round`, `round-text`, `messages`, `pending-message` | handle-reply | — | stays |
| 489–512 | `calls-json` | — | — | resume-from, resume-rest, stream-body, tool-round | — | stays |
| 517–552 | `run-calls` | `async-procs`, `batch-calls`, `parked-acc`, `parked-rest` | `batch-calls`, `parked-acc`, `parked-rest` | resume-from, resume-rest, tool-round | — | stays |
| 556–560 | `calls-rest` | — | — | run-calls | — | stays |
| 564–582 | `run-tool` | — | — | run-calls | — | stays |
| 585–614 | `run-read` | — | — | run-tool | — | stays |
| 616–629 | `run-bash` | — | — | run-tool | — | stays |
| 631–652 | `park` | `parked-call`, `parked-thread` | `parked-call`, `parked-thread` | run-bash | — | stays |
| 1794–1871 | `run-edit` | — | — | run-tool | — | stays |
| 1875–1878 | `tool-skip` | — | — | run-tool | — | stays |

**Group D — Async command: spawn, ownership records, filter, sentinel, resume.** 9 forms, 276 lines of code, 302 lines with the comments above them.

| Lines | Name | Reads | Writes with `setq` | Called by, in this file | Used outside the file | Goes to |
|---|---|---|---|---|---|---|
| 179 | var `async-procs` | `abort-turn`, `backend-decide-inner`, `bash-filter`, `bash-sentinel`, `kill-children`, `run-bash-now-1`, `run-calls` | — | — | — | stays |
| 665 | var `next-mediated` | `backend-decide-inner`, `run-bash-now-1` | `backend-decide-inner`, `run-bash-now-1` | — | — | stays |
| 662 | var `last-pre-sha` | `backend-decide-inner`, `bash-sentinel` | `backend-decide-inner`, `bash-sentinel` | — | — | stays |
| 1037 | var `pre-failed` | `backend-decide-inner`, `run-bash-now` | `backend-decide-inner`, `run-bash-now` | — | — | stays |
| 903–923 | `run-bash-now` | `pre-failed` | `pre-failed` | backend-decide-inner, run-bash | — | stays |
| 925–972 | `run-bash-now-1` | `next-mediated`, `async-procs`, `epoch`, `turn-home` | `next-mediated` | run-bash-now | — | stays |
| 1441–1448 | `bash-filter` | `async-procs` | — | — | — | stays |
| 1463–1611 | `bash-sentinel` | `async-procs`, `epoch`, `pending-message`, `last-pre-name`, `last-pre-sha`, `messages` | `pending-message`, `last-pre-name`, `last-pre-sha`, `messages` | — | — | stays |
| 1620–1654 | `resume-from` | `messages`, `round`, `max-rounds`, `pending-message` | `messages`, `pending-message` | bash-sentinel | — | stays |

**Group E — Snapshot wrap and scan files.** 21 forms, 262 lines of code, 384 lines with the comments above them.

| Lines | Name | Reads | Writes with `setq` | Called by, in this file | Used outside the file | Goes to |
|---|---|---|---|---|---|---|
| 673–674 | `bash-body` | — | — | run-bash-now-1, scan-wrap, snapshot-wrap | — | `agent/action-snapshot` |
| 695–697 | `snapshot-cmd` | — | — | snapshot-wrap | — | `agent/action-snapshot` |
| 704–705 | `ignored-listing-cmd` | — | — | scan-wrap, snapshot-wrap | — | `agent/action-snapshot` |
| 726–735 | `mode-table-cmd` | — | — | scan-wrap, snapshot-wrap | — | `agent/action-snapshot` |
| 742–747 | `mode-candidates-cmd` | — | — | scan-wrap, snapshot-wrap | — | `agent/action-snapshot` |
| 754–759 | `mode-join-cmd` | — | — | scan-wrap, snapshot-wrap | — | `agent/action-snapshot` |
| 763–768 | `ignored-diff-cmd` | — | — | scan-wrap, snapshot-wrap | — | `agent/action-snapshot` |
| 770–849 | `snapshot-wrap` | — | — | run-bash-now-1 | — | `agent/action-snapshot` |
| 858–901 | `scan-wrap` | — | — | run-bash-now-1 | — | `agent/action-snapshot` |
| 977–980 | `hex40-p` | — | — | action-checkpoint | — | `fikra/checkpoint` |
| 982–986 | `hex40-scan` | — | — | hex40-p | — | `fikra/checkpoint` |
| 1130–1136 | `marker-tokens` | — | — | action-checkpoint | — | `agent/action-checkpoint` |
| 1348–1351 | `last-nul-index` | — | — | scan-paths | — | `agent/action-snapshot` |
| 1361–1377 | `scan-paths` | — | — | take-scan-files | T | `agent/action-snapshot` |
| 1389–1418 | `take-scan-files` | — | — | action-checkpoint, bash-sentinel | — | `agent/action-snapshot` |
| 1420–1426 | `split-paths` | — | — | load-action-lines, report-outside-checkpoint, revert-latest-action, scan-paths, take-scan-files | — | `agent/action-snapshot` |
| 1433–1439 | `join-take` | — | — | record-action-pair, report-outside-checkpoint | — | `agent/action-snapshot` |
| 1658–1661 | `has-exit-p` | — | — | bash-sentinel | — | `agent/action-snapshot` |
| 1663–1668 | `exit-code` | — | — | bash-sentinel | — | `agent/action-snapshot` |
| 1671–1677 | `strip-exit` | — | — | bash-sentinel | — | `agent/action-snapshot` |
| 1679–1683 | `join-lines` | — | — | strip-exit | — | `agent/action-snapshot` |

**Group F — Action checkpoint and coverage report.** 12 forms, 271 lines of code, 358 lines with the comments above them.

| Lines | Name | Reads | Writes with `setq` | Called by, in this file | Used outside the file | Goes to |
|---|---|---|---|---|---|---|
| 109 | var `act-seq` | `act-mint` | `act-mint` | — | — | `fikra/checkpoint` |
| 110–118 | `act-mint` | `act-seq` | `act-seq` | run-bash-now, run-edit | — | `fikra/checkpoint` |
| 1003–1018 | `action-capture` | — | — | backend-decide-inner, bash-sentinel, run-edit | — | `fikra/checkpoint` |
| 1020–1032 | `capture-threw` | — | — | action-capture | — | `fikra/checkpoint` |
| 1039–1048 | `checkpoint-failed` | — | — | action-checkpoint | — | `fikra/checkpoint` |
| 1063–1127 | `action-checkpoint` | `last-pre-name` | `last-pre-name` | bash-sentinel | T | `agent/action-checkpoint` |
| 1316 | var `examine-cap` | `outside-scan`, `report-outside-checkpoint` | — | — | — | `agent/action-coverage` |
| 1158–1274 | `report-outside-checkpoint` | `examine-cap` | — | action-checkpoint, bash-sentinel | T | `agent/action-coverage` |
| 1282–1291 | `mode-changed-paths` | — | — | report-outside-checkpoint | — | `agent/action-coverage` |
| 1295–1301 | `nonempty` | — | — | report-outside-checkpoint | — | `agent/action-coverage` |
| 1304–1308 | `list-hash` | — | — | report-outside-checkpoint | T | `agent/action-coverage` |
| 1325–1341 | `outside-scan` | `examine-cap` | — | report-outside-checkpoint | T | `agent/action-coverage` |

**Group G — Action ledger and action revert.** 34 forms, 473 lines of code, 589 lines with the comments above them.

| Lines | Name | Reads | Writes with `setq` | Called by, in this file | Used outside the file | Goes to |
|---|---|---|---|---|---|---|
| 659 | var `last-pre-name` | `action-checkpoint`, `backend-decide-inner`, `bash-sentinel` | `action-checkpoint`, `backend-decide-inner`, `bash-sentinel` | — | — | `agent/actions` |
| 150 | var `action-pairs` | `action-state-reset`, `load-action-lines`, `record-action-pair`, `revert-latest-action` | `action-state-reset` | — | — | `agent/actions` |
| 155 | var `action-own` | `action-state-reset`, `load-action-lines`, `record-action-pair`, `revert-latest-action` | `action-state-reset` | — | — | `agent/actions` |
| 163 | var `last-action-stash` | `last-action-stash-get`, `revert-latest-action` | `revert-latest-action` | — | — | `agent/actions` |
| 166 | var `revert-preserved-count` | `restore-paths`, `revert-latest-action` | `restore-paths`, `revert-latest-action` | — | — | `agent/actions` |
| 172 | var `action-posts` | `action-posts-get`, `action-state-reset`, `load-action-lines`, `record-action-pair`, `revert-latest-action`, `turn-guidance` | `action-state-reset`, `load-action-lines`, `record-action-pair`, `revert-latest-action` | — | — | `agent/actions` |
| 312–316 | `count-posts-prefix` | — | — | turn-guidance | — | `agent/actions` |
| 317–329 | `turn-guidance` | `action-posts` | — | continue, handle-reply, resume-from, tool-round | — | `agent/actions` |
| 1885–1886 | `last-action-stash-get` | `last-action-stash` | — | — | — | `agent/actions` |
| 1890–1891 | `action-posts-get` | `action-posts` | — | — | T | `agent/actions` |
| 1893–1897 | `join-strings` | — | — | action-posts-get | — | `agent/actions` |
| 1903–1906 | `actions-file` | — | — | load-action-pairs, record-action-pair | — | `agent/actions` |
| 1908–1916 | `load-action-pairs` | — | — | revert-latest-action | — | `agent/actions` |
| 1919–1922 | `action-state-reset` | `action-pairs`, `action-own`, `action-posts` | `action-pairs`, `action-own`, `action-posts` | — | T | `agent/actions` |
| 1926–1929 | `git-rel-path` | — | — | run-edit | — | `agent/actions` |
| 1932–1938 | `keep-in` | — | — | revert-latest-action | — | `agent/actions` |
| 1941–1948 | `posts-for-thread` | — | — | revert-latest-action | — | `agent/actions` |
| 1952–1954 | `actions-file-for` | — | — | tombstone-action | — | `agent/actions` |
| 1956–1976 | `tombstone-action` | — | — | revert-latest-action | — | `agent/actions` |
| 1980–2018 | `load-action-lines` | `action-pairs`, `action-own`, `action-posts` | `action-posts` | load-action-pairs | — | `agent/actions` |
| 2023–2053 | `record-action-pair` | `action-pairs`, `action-own`, `action-posts` | `action-posts` | action-checkpoint, bash-sentinel, run-edit | — | `agent/actions` |
| 2061–2066 | `ref-thread` | — | — | posts-for-thread, revert-latest-action, tombstone-action | — | `agent/actions` |
| 2076–2077 | `state-diverged-p` | — | — | revert-latest-action | — | `agent/actions` |
| 2081–2087 | `ref-mode` | — | — | path-state, restore-paths | — | `agent/actions` |
| 2096–2102 | `path-state` | — | — | restore-paths, state-diverged-scan | — | `agent/actions` |
| 2110–2129 | `worktree-state` | — | — | state-diverged-scan | — | `agent/actions` |
| 2131–2135 | `file-mode-off-p` | — | — | restore-paths, worktree-state | — | `agent/actions` |
| 2142–2151 | `index-state` | — | — | restore-paths, state-diverged-scan | — | `agent/actions` |
| 2153–2184 | `state-diverged-scan` | — | — | state-diverged-p | — | `agent/actions` |
| 2188–2192 | `tracked-at-head-p` | — | — | state-diverged-scan | — | `agent/actions` |
| 2195–2200 | `state-eq` | — | — | restore-paths, state-diverged-scan | — | `agent/actions` |
| 2202–2321 | `revert-latest-action` | `action-posts`, `action-pairs`, `action-own`, `last-action-stash`, `revert-preserved-count` | `action-posts`, `last-action-stash`, `revert-preserved-count` | — | M, T | `agent/actions` |
| 2324–2328 | `paths-args` | — | — | revert-latest-action | — | `agent/actions` |
| 2340–2403 | `restore-paths` | `revert-preserved-count` | `revert-preserved-count` | revert-latest-action | — | `agent/actions` |

**Group H — Path guard, edit preview, small helpers.** 10 forms, 88 lines of code, 117 lines with the comments above them.

| Lines | Name | Reads | Writes with `setq` | Called by, in this file | Used outside the file | Goes to |
|---|---|---|---|---|---|---|
| 1694–1695 | `has-dotdot-p` | — | — | path-contained-p | — | `agent/path-guard` |
| 1697–1703 | `dotdot-scan` | — | — | has-dotdot-p | — | `agent/path-guard` |
| 1705–1733 | `path-contained-p` | — | — | run-edit, run-read | — | `agent/path-guard` |
| 1742–1750 | `diff-preview` | — | — | run-edit | — | stays |
| 1753–1757 | `diff-prefix` | — | — | diff-preview | — | stays |
| 1761–1767 | `diff-suffix` | — | — | diff-preview | — | stays |
| 1769–1774 | `join-slice` | — | — | diff-preview | — | stays |
| 1776–1779 | `preview-lines` | — | — | diff-preview | — | stays |
| 1781–1792 | `preview-scan` | — | — | preview-lines | — | stays |
| 3266–3272 | `alist-get` | — | — | backend-decide-inner, call-index, calls-json, first-model-of, handle-reply, line-tool-calls, merge-call, run-bash, run-edit, run-read, run-tool, stream-take, tool-round | — | stays |

**Group I — Tool-exchange store.** 7 forms, 70 lines of code, 89 lines with the comments above them.

| Lines | Name | Reads | Writes with `setq` | Called by, in this file | Used outside the file | Goes to |
|---|---|---|---|---|---|---|
| 94 | var `tool-exchanges` | `load-exchange-lines`, `remember-exchange`, `round-frag`, `tool-exchanges-reset` | `tool-exchanges-reset` | — | — | `agent/history` |
| 2414–2417 | `exchanges-file` | — | — | exchanges-file-get, load-exchanges, remember-exchange | — | `agent/history` |
| 2419–2442 | `remember-exchange` | `round`, `tool-exchanges` | — | resume-from, resume-rest, tool-round | — | `agent/history` |
| 2445–2446 | `exchanges-file-get` | — | — | — | T | `agent/history` |
| 2448–2449 | `tool-exchanges-reset` | `tool-exchanges` | `tool-exchanges` | — | T | `agent/history` |
| 2453–2464 | `load-exchanges` | — | — | history-messages | — | `agent/history` |
| 2466–2485 | `load-exchange-lines` | `tool-exchanges` | — | load-exchanges | — | `agent/history` |

**Group J — History builder.** 22 forms, 236 lines of code, 324 lines with the comments above them.

| Lines | Name | Reads | Writes with `setq` | Called by, in this file | Used outside the file | Goes to |
|---|---|---|---|---|---|---|
| 2487–2510 | `history-messages` | `history-window` | — | backend-start-turn | T | `agent/history` |
| 2519–2520 | `merge-deltas` | — | — | history-messages | — | `agent/history` |
| 2522–2545 | `merge-scan` | — | — | merge-deltas | — | `agent/history` |
| 2548–2554 | `merge-flush` | — | — | merge-scan | — | `agent/history` |
| 2558–2560 | `event-text` | — | — | merge-scan, turn-costs | — | `agent/history` |
| 2572–2578 | `completed-events` | — | — | history-messages | — | `agent/history` |
| 2585–2615 | `completed-scan` | — | — | completed-events | — | `agent/history` |
| 2621–2624 | `reverted-p` | — | — | completed-scan | — | `agent/history` |
| 2627–2632 | `turn-number` | — | — | completed-scan, stale-ending-p | — | `agent/history` |
| 2637–2643 | `stale-ending-p` | — | — | completed-scan | — | `agent/history` |
| 2645 | var `history-budget` | `budget-scan` | — | — | — | `agent/history` |
| 2652 | var `history-window` | `history-messages` | — | — | — | `agent/history` |
| 2659–2662 | `history-start` | — | — | history-messages | — | `agent/history` |
| 2675–2703 | `turn-costs` | — | — | history-start | — | `agent/history` |
| 2705–2706 | `turn-size` | — | — | turn-costs | — | `agent/history` |
| 2709–2714 | `rounds-size` | `max-rounds` | — | turn-size | — | `agent/history` |
| 2719–2727 | `budget-scan` | `history-budget` | — | history-start | — | `agent/history` |
| 2731–2736 | `last-turn-end` | — | — | history-messages | — | `agent/history` |
| 2744–2749 | `round-frag` | `tool-exchanges` | — | history-scan, rounds-count, rounds-rest, rounds-size | — | `agent/history` |
| 2751–2794 | `history-scan` | — | — | history-messages | — | `agent/history` |
| 2798–2803 | `rounds-rest` | `max-rounds` | — | history-scan | — | `agent/history` |
| 2805–2809 | `rounds-count` | `max-rounds` | — | history-scan | — | `agent/history` |

## Appendix B. Every name that moves

99 forms leave `backend-ollama.tlisp`. 98 get a new name. One, `hex40-scan`, is not moved: the same function is in `checkpoint.tlisp`, and `fikra-checkpoint-hex40-p` calls it. `Exported` means: in the export form of the new module. Names that are new code and not in the table: `agent-action-last-pre-get` and `agent-action-last-pre-set` (step 5), `agent-action-revert-preserved-count-get` (step 8), `agent-scan-mark` and `agent-scan-run` (step 9).

| Line today | Kind | Name today | New name | Exported | Module |
|---|---|---|---|---|---|
| 1694 | function | `fikra-ollama-has-dotdot-p` | `agent-path-has-dotdot-p` | no | `agent/path-guard` |
| 1697 | function | `fikra-ollama-dotdot-scan` | `agent-path-dotdot-scan` | no | `agent/path-guard` |
| 1705 | function | `fikra-ollama-path-contained-p` | `agent-path-contained-p` | yes | `agent/path-guard` |
| 673 | function | `fikra-ollama-bash-body` | `agent-snapshot-output-body` | yes | `agent/action-snapshot` |
| 695 | function | `fikra-ollama-snapshot-cmd` | `agent-snapshot-command` | no | `agent/action-snapshot` |
| 704 | function | `fikra-ollama-ignored-listing-cmd` | `agent-snapshot-ignored-listing` | no | `agent/action-snapshot` |
| 726 | function | `fikra-ollama-mode-table-cmd` | `agent-snapshot-mode-table` | no | `agent/action-snapshot` |
| 742 | function | `fikra-ollama-mode-candidates-cmd` | `agent-snapshot-mode-candidates` | no | `agent/action-snapshot` |
| 754 | function | `fikra-ollama-mode-join-cmd` | `agent-snapshot-mode-join` | no | `agent/action-snapshot` |
| 763 | function | `fikra-ollama-ignored-diff-cmd` | `agent-snapshot-ignored-diff` | no | `agent/action-snapshot` |
| 770 | function | `fikra-ollama-snapshot-wrap` | `agent-snapshot-wrap` | yes | `agent/action-snapshot` |
| 858 | function | `fikra-ollama-scan-wrap` | `agent-scan-wrap` | yes | `agent/action-snapshot` |
| 1348 | function | `fikra-ollama-last-nul-index` | `agent-scan-last-nul` | no | `agent/action-snapshot` |
| 1361 | function | `fikra-ollama-scan-paths` | `agent-scan-paths` | yes | `agent/action-snapshot` |
| 1389 | function | `fikra-ollama-take-scan-files` | `agent-scan-read` | yes | `agent/action-snapshot` |
| 1420 | function | `fikra-ollama-split-paths` | `agent-split-paths` | yes | `agent/action-snapshot` |
| 1433 | function | `fikra-ollama-join-take` | `agent-join-take` | yes | `agent/action-snapshot` |
| 1658 | function | `fikra-ollama-has-exit-p` | `agent-snapshot-output-has-exit-p` | yes | `agent/action-snapshot` |
| 1663 | function | `fikra-ollama-exit-code` | `agent-snapshot-output-exit-code` | yes | `agent/action-snapshot` |
| 1671 | function | `fikra-ollama-strip-exit` | `agent-snapshot-output-strip-exit` | yes | `agent/action-snapshot` |
| 1679 | function | `fikra-ollama-join-lines` | `agent-snapshot-output-join-lines` | no | `agent/action-snapshot` |
| 109 | variable | `fikra-ollama-act-seq` | `fikra-checkpoint-act-seq` | no | `fikra/checkpoint` (existing) |
| 110 | function | `fikra-ollama-act-mint` | `fikra-checkpoint-act-mint` | yes | `fikra/checkpoint` (existing) |
| 977 | function | `fikra-ollama-hex40-p` | `fikra-checkpoint-hex40-p` | yes | `fikra/checkpoint` (existing) |
| 982 | function | `fikra-ollama-hex40-scan` | not moved: the same function is already there, `fikra-checkpoint-hex40-scan` (`checkpoint.tlisp:286-290`), and `fikra-checkpoint-hex40-p` calls it | — | `fikra/checkpoint` (existing) |
| 1003 | function | `fikra-ollama-action-capture` | `fikra-checkpoint-capture-action` | yes | `fikra/checkpoint` (existing) |
| 1020 | function | `fikra-ollama-capture-threw` | `fikra-checkpoint-capture-threw` | no | `fikra/checkpoint` (existing) |
| 1039 | function | `fikra-ollama-checkpoint-failed` | `fikra-checkpoint-report-failed` | yes | `fikra/checkpoint` (existing) |
| 1158 | function | `fikra-ollama-report-outside-checkpoint` | `agent-coverage-report` | yes | `agent/action-coverage` |
| 1282 | function | `fikra-ollama-mode-changed-paths` | `agent-coverage-mode-changed-paths` | no | `agent/action-coverage` |
| 1295 | function | `fikra-ollama-nonempty` | `agent-coverage-nonempty` | no | `agent/action-coverage` |
| 1304 | function | `fikra-ollama-list-hash` | `agent-coverage-list-hash` | yes | `agent/action-coverage` |
| 1316 | variable | `fikra-ollama-examine-cap` | `agent-coverage-examine-cap` | no | `agent/action-coverage` |
| 1325 | function | `fikra-ollama-outside-scan` | `agent-coverage-outside-scan` | yes | `agent/action-coverage` |
| 150 | variable | `fikra-ollama-action-pairs` | `agent-action-pairs` | no | `agent/actions` |
| 155 | variable | `fikra-ollama-action-own` | `agent-action-own-paths` | no | `agent/actions` |
| 163 | variable | `fikra-ollama-last-action-stash` | `agent-action-last-stash` | no | `agent/actions` |
| 166 | variable | `fikra-ollama-revert-preserved-count` | `agent-action-revert-preserved-count` | no | `agent/actions` |
| 172 | variable | `fikra-ollama-action-posts` | `agent-action-posts` | no | `agent/actions` |
| 312 | function | `fikra-ollama-count-posts-prefix` | `agent-action-count-posts-prefix` | no | `agent/actions` |
| 317 | function | `fikra-ollama-turn-guidance` | `agent-action-turn-guidance` | yes | `agent/actions` |
| 659 | variable | `fikra-ollama-last-pre-name` | `agent-action-last-pre` | no | `agent/actions` |
| 1885 | function | `fikra-ollama-last-action-stash-get` | `agent-action-last-stash-get` | yes | `agent/actions` |
| 1890 | function | `fikra-ollama-action-posts-get` | `agent-action-posts-get` | yes | `agent/actions` |
| 1893 | function | `fikra-ollama-join-strings` | `agent-action-join-strings` | no | `agent/actions` |
| 1903 | function | `fikra-ollama-actions-file` | `agent-action-actions-file` | no | `agent/actions` |
| 1908 | function | `fikra-ollama-load-action-pairs` | `agent-action-load` | yes | `agent/actions` |
| 1919 | function | `fikra-ollama-action-state-reset` | `agent-action-reset` | yes | `agent/actions` |
| 1926 | function | `fikra-ollama-git-rel-path` | `agent-action-git-rel-path` | yes | `agent/actions` |
| 1932 | function | `fikra-ollama-keep-in` | `agent-action-keep-in` | no | `agent/actions` |
| 1941 | function | `fikra-ollama-posts-for-thread` | `agent-action-posts-for-thread` | no | `agent/actions` |
| 1952 | function | `fikra-ollama-actions-file-for` | `agent-action-actions-file-for` | no | `agent/actions` |
| 1956 | function | `fikra-ollama-tombstone-action` | `agent-action-tombstone` | no | `agent/actions` |
| 1980 | function | `fikra-ollama-load-action-lines` | `agent-action-load-lines` | no | `agent/actions` |
| 2023 | function | `fikra-ollama-record-action-pair` | `agent-action-record` | yes | `agent/actions` |
| 2061 | function | `fikra-ollama-ref-thread` | `agent-action-ref-thread` | no | `agent/actions` |
| 2076 | function | `fikra-ollama-state-diverged-p` | `agent-action-state-diverged-p` | no | `agent/actions` |
| 2081 | function | `fikra-ollama-ref-mode` | `agent-action-ref-mode` | no | `agent/actions` |
| 2096 | function | `fikra-ollama-path-state` | `agent-action-path-state` | no | `agent/actions` |
| 2110 | function | `fikra-ollama-worktree-state` | `agent-action-worktree-state` | no | `agent/actions` |
| 2131 | function | `fikra-ollama-file-mode-off-p` | `agent-action-file-mode-off-p` | no | `agent/actions` |
| 2142 | function | `fikra-ollama-index-state` | `agent-action-index-state` | no | `agent/actions` |
| 2153 | function | `fikra-ollama-state-diverged-scan` | `agent-action-state-diverged-scan` | no | `agent/actions` |
| 2188 | function | `fikra-ollama-tracked-at-head-p` | `agent-action-tracked-at-head-p` | no | `agent/actions` |
| 2195 | function | `fikra-ollama-state-eq` | `agent-action-state-eq` | no | `agent/actions` |
| 2202 | function | `fikra-ollama-revert-latest-action` | `agent-action-revert-latest` | yes | `agent/actions` |
| 2324 | function | `fikra-ollama-paths-args` | `agent-action-paths-args` | no | `agent/actions` |
| 2340 | function | `fikra-ollama-restore-paths` | `agent-action-restore-paths` | yes | `agent/actions` |
| 1063 | function | `fikra-ollama-action-checkpoint` | `agent-action-checkpoint-snapshots` | yes | `agent/action-checkpoint` |
| 1130 | function | `fikra-ollama-marker-tokens` | `agent-action-checkpoint-marker-tokens` | no | `agent/action-checkpoint` |
| 94 | variable | `fikra-ollama-tool-exchanges` | `agent-history-exchanges` | no | `agent/history` |
| 2414 | function | `fikra-ollama-exchanges-file` | `agent-history-exchanges-file` | no | `agent/history` |
| 2419 | function | `fikra-ollama-remember-exchange` | `agent-history-remember` | yes | `agent/history` |
| 2445 | function | `fikra-ollama-exchanges-file-get` | `agent-history-exchanges-file-get` | yes | `agent/history` |
| 2448 | function | `fikra-ollama-tool-exchanges-reset` | `agent-history-reset` | yes | `agent/history` |
| 2453 | function | `fikra-ollama-load-exchanges` | `agent-history-load` | no | `agent/history` |
| 2466 | function | `fikra-ollama-load-exchange-lines` | `agent-history-load-lines` | no | `agent/history` |
| 2487 | function | `fikra-ollama-history-messages` | `agent-history-messages` | yes | `agent/history` |
| 2519 | function | `fikra-ollama-merge-deltas` | `agent-history-merge-deltas` | yes | `agent/history` |
| 2522 | function | `fikra-ollama-merge-scan` | `agent-history-merge-scan` | no | `agent/history` |
| 2548 | function | `fikra-ollama-merge-flush` | `agent-history-merge-flush` | no | `agent/history` |
| 2558 | function | `fikra-ollama-event-text` | `agent-history-event-text` | no | `agent/history` |
| 2572 | function | `fikra-ollama-completed-events` | `agent-history-completed-events` | yes | `agent/history` |
| 2585 | function | `fikra-ollama-completed-scan` | `agent-history-completed-scan` | no | `agent/history` |
| 2621 | function | `fikra-ollama-reverted-p` | `agent-history-reverted-p` | no | `agent/history` |
| 2627 | function | `fikra-ollama-turn-number` | `agent-history-turn-number` | no | `agent/history` |
| 2637 | function | `fikra-ollama-stale-ending-p` | `agent-history-stale-ending-p` | no | `agent/history` |
| 2645 | variable | `fikra-ollama-history-budget` | `agent-history-budget` | no | `agent/history` |
| 2652 | variable | `fikra-ollama-history-window` | `agent-history-window` | no | `agent/history` |
| 2659 | function | `fikra-ollama-history-start` | `agent-history-start` | no | `agent/history` |
| 2675 | function | `fikra-ollama-turn-costs` | `agent-history-turn-costs` | no | `agent/history` |
| 2705 | function | `fikra-ollama-turn-size` | `agent-history-turn-size` | no | `agent/history` |
| 2709 | function | `fikra-ollama-rounds-size` | `agent-history-rounds-size` | no | `agent/history` |
| 2719 | function | `fikra-ollama-budget-scan` | `agent-history-budget-scan` | no | `agent/history` |
| 2731 | function | `fikra-ollama-last-turn-end` | `agent-history-last-turn-end` | no | `agent/history` |
| 2744 | function | `fikra-ollama-round-frag` | `agent-history-round-fragment` | no | `agent/history` |
| 2751 | function | `fikra-ollama-history-scan` | `agent-history-scan` | no | `agent/history` |
| 2798 | function | `fikra-ollama-rounds-rest` | `agent-history-rounds-rest` | no | `agent/history` |
| 2805 | function | `fikra-ollama-rounds-count` | `agent-history-rounds-count` | no | `agent/history` |
