# Learnings

## Workflow: Repository-local tmax must run repository code

When `tmax` is invoked from inside the tmax repository, launcher and demo validation must prove that the daemon and client originate from the current checkout. A globally installed `tmax` is not an acceptable substitute, even when it appears earlier on `PATH`. Tests and playbooks that claim to exercise normal launch behavior must use the same repository-local entry path a developer uses and must detect stale or foreign daemon code.

**Rule:** Reproduce launcher and UI behavior through the repository-local `tmax` command, verify the daemon/client source identity, and reject stale global or pre-refactor processes before accepting an e2e result.

## Type Safety: Bun does not enforce TypeScript

Bun strips types at runtime without checking them. `bun test` and `bun run start` pass even with hundreds of type errors. ALWAYS run `bunx tsc --noEmit` (or the `typecheck` script) after changes. The CI pipeline enforces this, but run it locally before pushing.

**Rule:** Every PR must pass `bun run typecheck` with zero errors.

## Architecture: Completion is editor logic

Treat completion and minibuffer behavior as editor logic under the Emacs C/Lisp split. T-Lisp owns completion tables, matching styles, annotations, candidate ordering, navigation, selection, key semantics, and commands. TypeScript may expose only factual/runtime/display primitives, generic frame-local transport, and rendering of a T-Lisp-produced view model.

## Workflow: Debug tmax through the daemon first

When debugging tmax, start with the daemon/client API (`tmaxclient --status`, `--frames`, `--messages`, `--key`, `--eval`) before creating tmux sessions or injecting terminal keys. Use the existing `tmax` tmux session for manual observation, and create isolated `tmax-ui-*` sessions only through the UI harness for renderer tests. Stale `tmax-ui-*` sessions should be audited before starting new manual sessions.

## Workflow: Resuming an adw stage requires `--id`

When resuming an interrupted adw pipeline stage by running a child dispatcher directly (e.g. `bun adws/adw-spec-review.ts <spec>` after the orchestrator's stage 2 timed out), **always pass `--id <workspace-id>`** to continue in the same workspace. Omitting `--id` mints a fresh workspace id, scattering the stage's events across a new `agents/{new-id}/` dir and breaking the single-workspace-per-spec contract.

**Rule:** To resume stage N of workspace `<id>`, run `bun adws/adw-<stage>.ts --id <id> <args>` — never the bare `bun adws/adw-<stage>.ts <args>`. The orchestrator passes `--id` automatically; manual resumes must do the same. If you forget, the errant workspace must be reconciled (events merged chronologically into the original `agents/{id}/`, then the errant dir deleted) — which is error-prone manual work.

**Corollary — the 10-minute task ceiling vs. real pipeline durations.** A full `plan → review → build` run takes 30–60+ minutes (plan ~8min, codex review ~5min, codex upgrade ~5min, `/implement` ~15–30min). Background tasks are killed at ~10 minutes. For live e2e pipeline runs, either run each stage separately (with `--id` to stay in one workspace) or accept that a single orchestrator invocation will be killed mid-flight. Don't expect one `bun adws/adw-plan-reviewspec-build.ts` call to complete inside the task ceiling.

## T-Lisp language gotchas (verified against src/tlisp)

Persistent surprises that cost real debugging time. Check these before assuming a `.tlisp` file is correct.

1. **`eq` does NOT work on symbols.** `(eq 'foo 'foo)` returns `nil`. Use `equal` for symbol/value comparison. The codebase idiom is `equal` (see `trt/assertions.tlisp:167` `(equal type-sym 'string)`); `eq` is only safe for numbers and the singleton `t`/`nil` booleans.
2. **String literals cannot span multiple lines.** A docstring like `"foo\nbar"` written across two source lines is an unterminated string. Keep docstrings on one line.
3. **`nil` is type `"nil"`, not an empty list.** `(cons 1 nil)` errors with "cons requires second argument to be a list". Seed list accumulators with `(list)`, not `nil`. `(null nil)` and `(null (list))` are both `t`, but `cons`/`listp` distinguish them (`(listp nil)` is `nil`). **The empty-list VALUE is also TRUTHY to `if`/`and`/`or` — including `(cdr (list "a"))`, the tail past the last element** (verified 2026-11-23: `(if (list) 1 2)` → 1; `(if (cdr (list "a")) 1 2)` → 1; `(null (cdr (list "a")))` → `t`). So "is there another element?" is asked with `null` or `length`, never with a bare value or `(cdr x)` in a condition. `(if (cdr items) …)` recurses once past the end of every list: it held every event batch in r154 and left a trailing separator on every row of a fikra transcript note from r155c to r155f. Module-qualified names resolve only for EXPORTED symbols — an unexported `defun` is "Undefined symbol" through `module/name` (by design).
4. **`t` is the boolean true, not a symbol.** A parameter named `t` — e.g. `(defun run (t) …)` — fails with "lambda parameter must be a symbol" (`paramType: "boolean"`). Rename to `task`/`thunk`/etc. Same applies to any binding name that collides with `t`/`nil`.
5. **`cond` clauses take exactly 2 elements** (condition + expression). Multiple body forms need `(progn …)`: `(t (progn a b))`, not `(t a b)`.
6. **Promises are transient — the async evaluator auto-unwraps every call result** (`evaluator.ts:2419`/`:2426`, `awaitIfPromise`). A promise returned by any function (including `make-promise`) is resolved at the call boundary and does not survive as a first-class value. You cannot bind a promise and later feed it to `promise-then`/`promise-value` — the binding holds the unwrapped value. `make-promise` supports deferred-async (its resolution becomes the enclosing expression's value) but not promise-as-value without an evaluator change (RFC-018 Step 1.4b).
7. **`async-let` only works under the async evaluator** (`executeAsync`). The standalone CLI's top level uses sync `execute`, so a top-level `async-let` form reports "Undefined symbol: async-let". Test async behavior through `interpreter.executeAsync!` (see `test/unit/tlisp-async.test.ts`), not the CLI.

**Rule:** when writing `.tlisp`, verify against the actual interpreter early (a `(require-module …)` + a few `(print …)` forms via `bun run src/tlisp/cli.ts`) rather than assuming Common-Lisp semantics. T-Lisp is Emacs-ish but has sharp edges above.

## Workflow: Never delete a worktree that has uncommitted implementation files

When a build stage fails at a **gate** (typecheck, e2e) but claude's `/implement` dispatch **succeeded**, the worktree contains ~50 minutes of uncommitted implementation work. Deleting the worktree (`git worktree remove --force` + `rm -rf agents/<id>`) throws all of it away. The orchestrator will re-dispatch claude on resume, forcing a full re-implementation.

**Before cleanup, check:** `git -C <worktree> status --short` — if it shows new/modified files, the dispatch succeeded and the implementation exists. Either:
- **Fix the gate issue and resume** without removing the worktree (claude re-dispatches but the files are already there)
- **Cherry-pick or copy the files** to a temp branch before cleanup

**Gate failures vs. dispatch failures:** A gate failure (typecheck, e2e) means the implementation is good but the environment/dependencies have issues — this is fixable without re-implementation. A dispatch failure (claude exited non-zero, rate limit, timeout with no files written) means there's nothing to preserve.

**Rule:** `git -C <worktree> status --short` before any `worktree remove`. If files exist, preserve them.

## Pipeline: Ensure @types/node is an explicit devDependency

The typecheck gate runs `bunx tsc --noEmit --project tsconfig.src.json` in the **worktree**, which has its own `node_modules/` (populated by `bun install` at worktree creation). If `@types/node` is only a transitive dependency (pulled in by `@types/bun`), tsc fails with `Cannot find name 'process'` across all `src/` files — even though the main checkout works fine (its `node_modules/` has the transitive dep).

**Fix:** Add `"@types/node"` explicitly to `devDependencies` in `package.json` and add `"types": ["node", "bun"]` to `tsconfig.json`. This ensures every worktree gets `@types/node` via `bun install`.

**Rule:** Any type used by `src/` code must be an explicit devDependency, not just a transitive one.

## Pipeline: Uncommitted changes don't propagate to worktrees

Worktrees are created from the committed HEAD (`base_sha`), not the working tree. If you edit files in the main checkout (model defaults, permissions flags, tsconfig fixes) but don't commit them, the worktree gets the old code. This causes confusing failures where "I just fixed this" doesn't take effect.

**Rule:** Commit fixes to main before launching a pipeline that creates worktrees. Verify with `git diff HEAD -- <file>` that changes are committed.

## Pipeline: `/goal` mode works but Claude ignores the worktree cwd (SPEC-065 regression)

CHORE-40 added `/goal` mode to the build stage. The CHORE-39 re-run (workspace `01KW4T4HZ6`) proved `/goal` delivers ~3× the work of the previous 3-session run: 451 goal turns, 83 minutes, $22.53, 3 commits delivering Phases 2–4. The mechanism works as designed — Claude iterates within one session, running typecheck/tests between phases, then emits `ADW_GOAL_EXHAUSTED` with a summary.

**But:** Claude committed its work to `main` in the main repo, NOT to the worktree's `adw/<id>` branch. The worktree was empty. Root cause: Claude's working-directory awareness hardcodes `cd /Users/.../tmax` (the main repo) on every Bash command — 80 commands cd'd to main, only 12 referenced the worktree path. The `ADW_WORKTREE` env var sets the spawn cwd correctly, but Claude's own `cd` overrides it on every command.

**Rule:** Worktree isolation via cwd is insufficient for `/goal` mode. Claude must be told (in the prompt) that its working directory is the worktree, OR the build stage must detect commits-on-wrong-branch and refuse/cherry-pick. This is BUG-22 (to be filed): "Claude `/goal` mode commits to main instead of worktree branch."

## Pipeline: `goal-exhausted` then post-build typecheck gate = hard failure

When `/goal` exits exhausted (goal not met), the orchestrator runs a post-build typecheck gate. If the tree isn't fully green at that point (Claude's self-reported "green" was optimistic), the gate fails with exit code 2 and the pipeline dies before patch-review can run. This defeats the two-layer model: the outer loop never gets a chance to retry.

**Rule:** `goal-exhausted` should NOT trigger the hard typecheck gate. The gate should run only on `goal-met`. On `goal-exhausted`, skip straight to patch-review (which produces the `gaps` verdict that drives the retry loop). This is BUG-23 (to be filed).

## Testing: `0w` count-prefix regression is a test-isolation issue

The CHORE-39 refactor (`this.state` → `this.model`) introduced a state-leak between tests: `0w` passes in isolation but fails when run with siblings in `count-prefix.test.ts`. The digit logic is unchanged; the leak is in how editor state resets between tests. When refactoring editor internals, run the FULL test file (not just the targeted test) to catch cross-test state leaks.

## Pipeline: BUG-22 — Claude hardcodes `cd <main-repo>`, ignoring the worktree spawn cwd

**Rule:** The adw build stage spawns Claude with `cwd: <worktree>`, but Claude's Bash tool calls contain `cd /Users/.../tmax` (the main repo), overriding the spawn cwd. Every build's edits land in the main repo, not the worktree branch — losing the diff for patch-review and requiring manual recovery. Fix: `buildImplementPrompt()` prepends a worktree directive to the prompt text instructing Claude to work relative to its current directory and never `cd` to a hardcoded path. This is a prompt-level fix because the spawn cwd is correct; Claude just ignores it. When recovering work after a pipeline run, check BOTH the worktree AND the main repo working tree.

## Pipeline: BUG-16 — test:unit cumulative hang is deeper than shutdown cleanup

**Rule:** The `server-daemon-hardening.test.ts` and `server-observability.test.ts` files hang the full `test:unit` suite. Attempted fixes (destroyAllConnections in shutdown, removeAllListeners, SIGTERM removal, forceShutdown on rejected second servers) either didn't resolve the hang or introduced regressions (removeAllListeners wiped error handlers; SIGTERM removal was too aggressive). The leak is NOT just the shutdown path — it involves half-open sockets from rejected second-server starts AND possibly editor-internal timers. The `run-unit-tests.ts` wrapper force-kills after the summary line, but when a test hangs mid-suite (no summary appears), the wrapper waits for its hard timeout. Do NOT attempt to fix BUG-16 with broad `removeAllListeners` or `process.removeAllListeners` calls — they break legitimate handlers. The fix needs per-handle identification via `process._getActiveHandles()` in the specific hanging tests.

## Testing: Evaluator changes need broad editor/handler regression, not just evaluator tests

The evaluator has TWO execution paths — sync (`execute`→`evalList`) and async (`executeAsync`→`evalListAsync`) — with SEPARATE dispatch. The editor routes every key binding through the ASYNC path (`executeCommandAsync`→`evalListAsync`), while direct `interpreter.execute()` probes and many internals use the SYNC path.

**Rule:** When refactoring `src/tlisp/evaluator.ts` (or `src/tlisp/evaluator/*`), the evaluator-only test gate (`evaluator.test.ts`, `tail-call.test.ts`, `macros.test.ts`, …) is NOT sufficient. Always also run a broad editor/handler regression (`count-prefix`, `vim-dispatch`, `minibuffer-input`, `macro-recording`, `visual-mode-selection`, `markdown-commands`) — these drive behavior through `handleKey`→async eval and catch async-path bugs the sync-only evaluator gate masks.

**Concrete failure (CHORE-44 Change 4):** extracting the special-form table into `special-form-dispatch.ts` mistyped the `set!` key as `set` (dropped `!`). `isSpecialForm("set!")` returned false, so `evalListAsync` mis-dispatched every `(set! …)` as a function call → "Undefined symbol: set!". The SYNC path kept its `case "set!"`, so direct eval probes worked and the evaluator gate stayed green — but 40 editor tests broke because the vim-parity T-Lisp modules mutate state via `set!` on the async path. The bug shipped across Changes 4–5 because each change's narrow gate missed it. Bisect (`git checkout <commit>` + run the 4 suspect files) isolated it to the exact commit.

**Diagnostic trick:** if a T-Lisp primitive is "Undefined symbol" but TS builtins (`count-get`) work, suspect the async special-form dispatch table, not module loading. Probe both `(vim-n 1)` (module-loaded) and `(count-get)` (TS builtin) to distinguish.

## Testing: tmax-use "Undefined symbol" is a swallowed .tlisp parse error, not a race

An intermittent `Undefined symbol: <cmd>` from a tmax-use playbook is NOT an evalReady/module-load race. `server.ts start()` is sequential — `await startEditor()` (which synchronously runs `loadCoreBindings` → the `(require-module …)` chain via synchronous `interpreter.execute`; `loadModuleFromDisk` returns `Either`, not a `Promise`) runs BEFORE `await startSocket()`, so the socket file cannot appear until the command is registered. The real cause is `loadCoreBindings` SWALLOWING module-load errors (`src/editor/runtime/binding-runtime.ts:148-159`: it `console.warn`s + `loadFallbackBindings()` + sets `coreBindingsLoaded(true)` regardless) — a syntax error in a required `.tlisp` leaves the command undefined while the daemon starts normally. (BUG-60 was initially misdiagnosed as a race; verify-gate disproved it.)

**Rule:** On `Undefined symbol: <cmd>` in tmax-use, check the daemon's stderr for "Failed to load some core bindings" and bisect the `.tlisp` files — do NOT add readiness/race gates. Run playbooks SOLO with `HOME=$(mktemp -d)` after `pkill -f src/server.ts` to isolate from stale-daemon socket reuse (a separate, real contributor).

## Testing: a regression test must be SEEN to fail on the previous commit

A test written after the fix proves nothing until it has run against the old code: swap the old source in (`git show HEAD:<file> > <file>`), run the new tests, record the failures, restore. A test that PASSES there is vacuous — it is not exercising the path its name claims.

**Example (r155f, `test/unit/fikra-backend-ollama.test.ts`):** a "no warning" test passed on the old source, where the warning was known to fire. Its wait was `settleRefireFrom(ed, before, …)` with `before` = the request id read BEFORE the seeded call. The seeded call's own id already differed from it, so the helper took the seeded call for the sentinel's re-fire, ended the turn before the child exited — and the sentinel, which does the work under test, never ran (no `tool-result` row in the log was the tell). In that suite, wait on a SENTINEL-PRODUCED marker (the `[ckpt …` marker, the row), or when there is none, on a request id NEWER than the seeded one (`before` = the id read immediately after `call`, and assert it equals the seeded id).

**Rule:** Run every new regression test against the previous commit's source and paste the failure into the ledger. "Passes on both" means rewrite the test, not ship it.

## Testing: an ad-hoc multi-file `bun test` can stall where every file passes alone

Observed 2026-11-23 (r155f): the 23 non-ollama `fikra-*` suites each pass alone in seconds (331 tests), but one `bun test <those 23 files>` invocation printed no result line in 10 minutes — and again under a 400 s cap with the PREVIOUS commit's source swapped in, so it was not that change. The cause was NOT identified; do not repeat a guess as the reason. The project's own entry point, `bun run test:unit` → `scripts/run-unit-tests.ts`, wraps `bun test` with an inactivity timeout precisely because a blocked test and a passed-but-not-exited suite look the same from outside.

**Rule:** When a batch stalls, do not read the empty log as a verdict. Run per file under a hard cap (`perl -e 'alarm shift; exec @ARGV' 150 bun test <file> --timeout 90000`), classify PASS / FAIL / HANG per file, and reproduce any FAIL or HANG with the previous commit's source before attributing it.

## T-Lisp: `completing-read` is async — multi-prompt flows need a state machine

`completing-read` switches the editor to `mx` mode and returns immediately; the accept handler runs later on Enter. Only the LAST live session survives, so a single `defun` cannot `while`-loop multiple prompts (each iteration overwrites the prior session). Adding a timer primitive or editing the TS command-handler are off-limits (logic stays in T-Lisp).

**Rule:** For per-item interactive flows (`save-some-buffers`, the `kill-buffer` save gate), prime a module-`defvar` queue + open the first prompt, then process one answer per accept-handler call, opening the next or restoring+summarizing when drained (ADR-0168).

## T-Lisp: cross-module calls resolve via `funcall`, not bare names

A `defun` in module A calling a `defun` from module B by bare name does NOT resolve — module exports are not implicitly global from another module's defun body. The latent symptom is a command that works through the TS fallback path but throws "Undefined symbol" on the T-Lisp dispatch path.

**Rule:** Call cross-module T-Lisp functions via `(funcall "name" …)` (resolved through `resolveUniqueExport`), not bare `(name …)`. (Encountered: `command-line.tlisp` `:w`/`:bd` needed `(funcall "save-buffer" …)` / `(funcall "kill-buffer" …)`.)

## T-Lisp: `defmodule` rejects `--` in defun names

A `(defun name--private …)` inside a `(defmodule …)` parses fine and works in a bare interpreter, but is left UNDEFINED when the module is loaded via `require-module` — single-dash neighbors define correctly (the module export/symbol machinery mishandles `--`). [BUG-63]

**Rule:** Don't use `--` in `defun` names inside modules; use single-dash names or inline `(lambda …)` predicates for private helpers.

## Editing: `buffer-switch` bumps recency — don't cycle on a recency-sorted list

`buffer-switch` calls `touchBuffer` (`src/editor/editor.ts`) on every invocation, bumping the switched-to buffer's recency. A `next-buffer`/`previous-buffer` that recomputes a recency-sorted list each call ping-pongs between the two most-recent buffers and never visits the rest (C→B→C→B…). [SPEC-073]

**Rule:** Build buffer cycling on a STABLE ordering — `(filter non-special (buffer-list))` (Map insertion order, not reordered on switch). A future non-self-bumping recency primitive would restore true-recency cycling (SPEC-087).

## Contract: re-baseline `.chore44-baseline/` when the public API intentionally grows

`test/unit/chore44-baseline-inventory.test.ts` freezes the `createEditorAPI` inventory (`.chore44-baseline/api-names-static.txt`) and the Editor public-method surface (`editor-methods.txt`); `test/unit/editor-api-registry.test.ts` hardcodes the count. Adding a primitive or Editor method turns these red — by design (a change-detector).

**Rule:** When you intentionally add a public API primitive or Editor method, regenerate the baselines (compute the live set the way the test does — `Array.from(createEditorAPI(ctx).keys())` and `Object.getOwnPropertyNames(Editor.prototype)` filtered, sorted — and write it) and update the hardcoded count. Do NOT silence the test.

## Editing: emitting `\0` (or other control-char escapes) in Edit/Write tool calls can write a RAW byte into the file

When tool-call content should contain the two-character escape `\0` (backslash + zero) inside a string literal, the emitted content may instead carry a single raw NUL byte — the file then "contains `"\0"`" functionally but grep/rg treat it as binary (matches silently vanish), tsc/JSC may still parse it, and diffs look invisible. Happened twice in one session (interpreter key + test key helper); both times grep "misfiring" was the tell.

**Rule:** Never hand-type `\0` in generated source. Use `String.fromCharCode(0)` (or `"\\0"` only via a scripted `perl -i` write). If greps return nothing for text you know is in a file, hexdump the line (`sed -n 'Np' f | od -c`) before trusting the search — a raw control byte makes grep/rg skip the file as binary.

## Build: rapid successive `build:tmax` compiles can poison the binary

2026-11-20 (fikra UI arc): after several rapid back-to-back `bun run build:tmax` iterations, the produced binary loaded only PART of the core .tlisp bindings in the daemon (fikra/SPC-a subtree missing, `editor-dispatch-command-line` undefined) while the same source loaded perfectly in test fixtures and all embedded asset strings were present in the binary. `rm dist/tmax` + rebuild fixed it instantly.

**Rule:** when a freshly built `dist/tmax` shows impossible "module/binding not loaded" behavior that the source tree contradicts, delete `dist/tmax` and rebuild once before debugging the .tlisp. Never bisect source against a binary produced by 4+ rebuilds-in-a-row without a clean.

## Fikra streaming render — the buffer-ownership question (round 22-23, OPEN)

2026-11-20: live sessions prove 243 text-deltas reach the FAEP log while the TUI's *Fikra* never grows during a turn (and after turn-end the TUI shows only the turn header). `buffer-append-to` (by-name append, committed 3e68b20) works when probed via `-e`, but the filter-context render still doesn't land in the TUI's view — AND the headless `-e` session's buffer-list shows `*Fikra-Capture*` (chat state it should never have). The buffer-sharing model between the daemon's `-e` editor and the TUI frame editor is contradictory across observations (round 9 saw sharing; this session sees divergence).

**Rule:** before the next streaming-render attempt, instrument `fikra-event-emit-batch-for`'s render path to append-file its target/`buffer-append-to` result to /tmp (the condition-case currently swallows everything), and dump BOTH sessions' `*Fikra*` line counts mid-turn. Do not add more render-path variants on top of an unverified ownership model.

## The frozen-streaming chase: a load failure wearing a render bug's clothes (2026-11-20, rounds 22-24)

Three rounds hunted a "streaming render" failure (243 deltas logged, buffer frozen). Root cause: a round-22 edit to event.tlisp broke the file for the reader ("Expected ')' to close list") — **fikra/event silently failed to LOAD in every daemon**; nothing downstream could render. The suites stayed green because subsets passed (the failing shape only surfaces when the module loads in the daemon / full sweep), and the module loader swallows per-file errors (round-1 learning, again).

**Rules:**
1. After ANY .tlisp edit: run `bun run /tmp/eval-check.ts <file>` (interpreter.execute on the file) AND a daemon-side `(require-module ...)` smoke — parse-check alone passed on the broken file.
2. When a runtime feature "silently stops working," grep *Messages* for module-load errors FIRST — before theorizing about the feature's own code.
3. The `buffer-append-to` by-name primitive has a buffer-instance mismatch (returns the text while buffer-text reads empty in the same fixture) — sort the editor/ctx buffer-ownership model before revisiting named appends.

## Streaming render — narrowed to the first-batch-only pattern (round 26)

With the module-load repair live: the FIRST streamed batch renders ("AI: 1. Terminal editors are text-editing" appears in the daemon-side *Fikra*), then later batches stop landing while all 138 deltas reach the log. Daemon-side *Fikra* has 6 lines at turn end; buffer-current in the eval context reads *Fikra* throughout. So the `(string= (buffer-current) target-buffer)` gate passes but only early appends land — suspect the RENDER TEXT is empty for later batches (the text-run state machine: `fikra-text-open` threading in emit-batch-for's per-chunk batches — deltas 2..N join an OPEN run and render "" when open... check `fikra-event-render-batch`: with `fikra-text-open`=t, subsequent delta-only batches render the text but NO prefix — text should still flow. Next: instrument render-batch's returned length per batch in the filter.

## Streaming render — root cause FOUND: the filter's evalTlisp owns a separate editor session (round 27-28)

The make-process :filter/:sentinel callbacks' ctx.evalTlisp run in their OWN editor session (own buffers, own buffer-current) — NOT the spawning TUI editor's. Proven by probe: a switch-around append landed 46 lines of streamed text in the filter-side *Fikra* while the TUI's buffer kept exactly one batch (the turn-send/turn-begin events, which emit from the editor context). buffer-append-to's "instance mismatch" was this same fact.

**The correct fix (next session, one seam):** wire the process callbacks' ctx.evalTlisp to the SPAWNING editor's session — the make-process primitive captures ctx at spawn; the ctx that reaches ops.set('make-process') must be the spawning editor's EditorAPIContext (check how ctx is threaded in tlisp-api.ts buildEditorAPIContributions vs which editor instance the daemon evaluates against). Once the filter evaluates in the TUI's session, the existing current-buffer gate renders streaming correctly — no render-path changes needed.

**Do not:** add switch-arounds or by-name appends in the render path (they land in the wrong session — reverted in 069cd60's successor; the safe gated form + this note shipped instead).

## Streaming+wrap final state (round 30)

Data path VERIFIED: daemon-side *Fikra* holds the complete 738-char streamed reply after a live turn (switch-around render, b74a816). Display gap isolated to ONE fact: the TUI renders the long AI line as a single clipped row — zero wrap continuation rows — while the daemon's mode line shows Fill active (auto-fill on, implying config.wordWrap=true). Next session's FIRST command: `TMAX_SOCKET=<sock> tmax` → fetch the wire's actual config — call the render-state RPC (or grep the keypress response) and read `config.wordWrap`. If true on the wire → client render path (renderSingleWindowWrapped never taken — check tui-client's render() state plumbing); if false → the daemon editor's config (applyBuiltinModeEffect/hasConfigAccess) despite the lighter.

## L2 last-last-mile (round 34): the bridge script must be LOCATABLE, not just absolute

claude 2.1.329 has --permission-prompt-tool (the 19-round wall fell); the gate FIRES live — the CLI routed Write's permission to mcp__tmax-confirmation__permission. Remaining: the mcp-config points at bin/tmax-mcp-confirmation.ts, which (a) as a RELATIVE path resolved against the user project ("Available MCP tools: none" — fixed to absolute in c5d5d5c), and (b) the absolute attempt via pwd picked the DAEMON's cwd (/tmp/fikra-demo when launched from there) — wrong: the script lives in the tmax installation, which the daemon does NOT expose to T-Lisp.

**The seam:** add a `(tmax-root)` primitive — source mode: `resolve(import.meta.dir + "/../..")` (the exec-target.ts pattern); compiled mode: extract bin/tmax-mcp-confirmation.ts from the $bunfs assets to a cache dir at first use (bin/ is NOT currently a --asset in build:tmax — add it). fikra-claude-mcp-bridge-path then returns `(tmax-root) + "/bin/tmax-mcp-confirmation.ts"`. Tests: the approvals contract already asserts absolute — will pass unchanged. THEN rerun the live mediated turn; expect the boxed gate mid-turn and y to settle the parked RPC.

## L2 GATE IS LIVE (round 36) — one scope check away from the 9

The full chain WORKS end-to-end now: claude 2.1.329 → --permission-prompt-tool → standalone-bundled bridge (build:tmax bundles + embeds; extraction to ~/.cache verified handshaking) → confirmation/mediate to the daemon → **the tool-result came back "reject"** — the CLI ASKED and fikra ANSWERED. The remaining bug is in `fikra-approval-scope-live-p` (approvals.tlisp ~line 80): it validates thread==current AND turn==turn-count AND status=="running" — the live mediate was rejected as dead-scope. Diagnose: log the scope triple at enqueue (thread id, scope's turn, status) vs the incoming scope string; likely the turn-count timing (mediate arrives pre-bump) or the status check ("running" vs actual). Fix that one check → the boxed gate renders mid-turn → y settles the parked RPC → capture = the LIVE CLI-MEDIATED APPROVAL = codex's 19-round demand.

Build chain (all landed, bcb0c7f): bundle bridge → embed → extract → spawnable path in mcp-config. Commits: 67baad3 (basename asset path), e5efcb8 (no double path), bcb0c7f (standalone bundle).

## L2 reject narrowed past scope-live (round 37): the rejection is UPSTREAM of the handler

Live evidence: the mediate arrives (tool-result "reject") but /tmp/scope-debug.log (instrumented inside fikra-approval-scope-live-p) is EMPTY — the handler never ran. Per confirmation-service.mediate, the pre-handler rejects are: unknown-token, stale-token, cross-source-token, no-handler-registered (all settle "invalid"; then timeout). The mediate result's `scope` field names the reason — the CLI only surfaces "reject", so capture it server-side: log `JSON.stringify(result)` in the confirmation/mediate RPC handler (handlers/confirmation.ts ~line 20), or call the service directly: `TMAX_SOCKET=<sock> tmax` eval `(confirmation-token-mint "fikra" "main/1")` then drive the mediate RPC by hand with that token and read the returned scope. PRIME SUSPECT: instance mismatch — the T-Lisp ops (confirmation-handler-register / confirmation-token-mint) may bind to a DIFFERENT ConfirmationService instance than the RPC handler's `confirmationService` (singleton import vs per-editor construction — check src/editor/api/confirmation-service.ts exports: singleton? and what the daemon's RPC layer imports). If instances differ: tokens mint into one map, mediate consults another → unknown-token, and handlers register into the wrong map → no-handler.

## Narrow panel verified (round 21); r45's y went to the wrong buffer

The 44-col panel renders cleanly in the live gate (no border shredding, no >100-col rows — capture /tmp/r45-gate.txt). The r45 y-press didn't resolve: the CAPTURE popup was still the focused buffer when the gate fired (submit does delete-window but focus raced) — y typed into it; the parked mediate eventually settled reject, permission-response allow arrived post-hoc. The r44 artifact (full round-trip: gate → y → allow → Write EXECUTED) remains the canonical proof. If reproducing: after submit, Escape once before waiting for the gate.

## Live r-revert: blocked by the baseline-session mismatch (round 24, OPEN)

The viewer's r → "revert" → Enter ran (status showed "revert cancelled" on the cancel attempt, so the minibuffer flow works), but the confirmed revert left wt-done.txt in place. Root cause hypothesis: the diff viewer computes changed-paths-since-baseline from the THREAD's stored baseline — the worktree handoff switched working dirs mid-session (wt:main), so the baseline-tree (HEAD of the pre-worktree state) vs the current local tree still lists wt-done.txt as a change to RESTORE — i.e. `git checkout HEAD -- wt-done.txt` is a no-op for an UNTRACKED file (the restore-turn only checks out TRACKED paths; the rm branch fires only when the path is untracked per fikra-file-kind, which consults the CURRENT index where wt-done.txt... needs verification). Next: instrument fikra-diff-restore-turn's per-path branch decision (tracked vs rm) for an untracked-after-handoff file; likely fix = when file-kind says untracked, rm; the check may be reading the worktree's index, not local's.

## r-revert "no changes": the interpreter-split again (round 25, OPEN — the LAST blocker)

Fresh session, turn creates rv.txt (untracked), viewer says "no changes in this turn". compute-changes returns 0 because the stored "change-baseline" hashmap is NIL in the -e interpreter — turn-begin (which snapshots) ran in the TUI's interpreter context, and per the round-27/28 architecture finding, daemon-side per-editor interpreters split. In the TUI's own context the baseline exists (± rows rendered live), but the r-revert's confirmation → restore reads... actually the r runs IN the TUI context — yet "no changes". Working hypothesis now: the baseline snapshot itself returned an empty map at turn-begin because the STASH-CREATE call ran in the filter's eval context whose cwd/shell differs — OR the r→read-string minibuffer context loses the thread focus. Next (ONE command): in a live session with a pending change, TMAX_SOCKET-eval `(fikra/thread/fikra-thread-field "change-baseline")` needs the TUI interpreter — impossible from -e. Instead add /tmp instrumentation inside fikra-changed-paths-since-baseline (log count + baseline-nil at CALL time) and press r in the TUI; read the log. That distinguishes nil-baseline vs empty-compute.

## r-revert: one contract fix left (round 27) — accept-fn must DO the work

completing-read does NOT return the chosen value — it hands the choice to the ACCEPT function (the runtime-mode pattern: fikra-runtime-mode-accept SETS the mode). My revert confirm compares completing-read's return ("string= requires string arguments" — it's a session/nil, not the choice). FIX (next session, one edit): move the restore+refresh INTO fikra-revert-confirm-accept (choice = "revert"/"cancel" — restore on "revert", status on "cancel"), leaving fikra-diff-revert-turn to just open the minibuffer. Everything else is proven: minibuffer opens, candidates filter, Enter reaches the accept fn.
ALSO: a parallel session is actively editing fikra/*.tlisp in THIS checkout (worktree.tlisp changed mid-round; branch switched to issue-298 and back). Commit instantly after every edit; before editing, `git branch --show-current`.

## Skills module (8.7) — discovery WORKS; the picker binding is one load-order fix (round 30)

Discovery is live-verified: fikra-skills-refresh finds n=3 in .fikra/skills with correct model-visible/user-only tagging (the scan's original grep -v '^\\.' pipeline died silently in T-Lisp string escaping — plain ls works; grep patterns in double-quoted T-Lisp strings: MANGLED, third instance of the escaping lesson).
REMAINING: SPC a k's require-module + call reports "Undefined symbol: fikra/skills/fikra-skill-prompt" IN THE TUI despite the symbol being exported and embedded (strings confirms). The -e direct call HANGS (the prompt opens a minibuffer — actually correct behavior). Hypothesis: the interactive TUI's key-dispatch evaluates the binding in a context where the module registry hasn't seen skills.tlisp — check whether SPC a k works AFTER first running M-x fikra-skill-prompt once (module warms), and if so the fix is eager-loading fikra/skills in fikra-start (the approvals lesson, round 38).

## Persistence: seed-then-overlay silently migrates legacy records (#298 gate rounds)

When a loader seeds a fresh-defaults record and overlays persisted fields "if non-nil", a NEW field (here `context-dir`) is indistinguishable between "record predates the field" and "field present but null" — and both save paths then persist the SEEDED value, silently migrating a legacy record to today's context on its first save.

**Rule:** legacy detection must read the RAW persisted record (the parsed alist, not the overlaid state), and the legacy branch must CLEAR the seeded field so saves persist null — plus a save+reload immutability test. Also: when introducing a context/cwd source, grep EVERY consumer of the old resolver in the feature family (the L2 mcp-config path kept the legacy root while its adjacent mkdir migrated — verify-gate r1), and lifecycle-bound client state must be cleared on disconnect (verify-gate r2), not just set on connect.

## Skills picker: string-require FIXED the module; the KEY-BIND is the residue (round 31)

String-form (require-module "fikra/skills") loads and the prompt opens (probe hangs on the minibuffer = success). SPC a k still "Unbound" in the live TUI despite the binding being in mode.tlisp (line 118) AND embedded in dist/tmax (strings x3). The a-menu which-key overlay lists 13 entries WITHOUT k. NEXT (one probe): in a live session, `(keymap-ref (editor-keymaps-named "normal") "SPC a k")` — or simpler, check whether a STALE daemon process is serving (TMAX_SOCKET daemons survive `tmax --stop`, which only stops the DEFAULT socket — pkill or unique socket per test round; the r75 daemon may predate the ec8670e rebuild). ALSO: each round's `tmax --stop` never killed the private-socket daemons (r46-r75 all leaked!). pkill -f "dist/tmax --daemon" before the next live test.

## Agent attribution must be structural (Agent-Run trailers), never scope-guessed

The codex benchmark of the two running tabs couldn't tell their commits apart — both wrote `fix(fikra)` for days, and every post-hoc reconstruction (efficiency, self-correction, test discipline) inherited that ambiguity. Commit-message prefixes describe WHAT changed, not WHO changed it; two agents in one namespace destroy the signal. **Rule:** every agent-run commit carries `Agent-Run: <ledger-id>` (the run's ledger file stem); attribution is `git log --grep`, not forensics. And the compliance check belongs in a READER that audits the window and flags missing trailers — never in a git hook, because agent sessions run hooks bypassed (a hook that agents skip is theater; an audit that humans read is real). ADR-0293.

## Skills 8.7 RESOLVED (round 32): the "unbound in TUI" was a paren-truncated defmodule AST

Root cause of "Undefined symbol: fikra/skills/fikra-skill-prompt": fikra-skill-name-scan's defun left ONE paren unclosed, and a stray `)` at EOF compensated the file total — the file LOOKS balanced (naive paren count says 1 form), but the parser closes the defmodule at the broken defun; every later defun parses as a top-level form and is SILENTLY DROPPED (no parse error, no load error — module registers "loaded" with the full export list but a truncated env). Signature to hunt next time: `module-exports` lists the symbol but `module-lookup` says "not found in module environment". Probe recipe: parse the file with the real `TLispParser.parseProgram` and count defuns in the defmodule AST vs the source. The earlier "symbol vs string require" and "stale daemon" theories were both wrong — ec8670e's string-form error was the mangled key-bind line (unescaped quotes INSIDE the action string), fixed at 77943bb; daemon staleness only muddied the diagnosis.

## TMAX_SOCKET daemon lifecycle: auto-respawn on -e REBINDS the socket = silent split-brain

A TMAX_SOCKET daemon shuts down when its last TUI frame closes; the next `tmax -e` then AUTO-SPAWNS a fresh daemon that unlinks+rebinds the same socket path while the OLD daemon may still hold the fd — every probe thereafter hits the NEW (blank) engine while you believe you're on the old one (symptom: earlier-set globals suddenly "Undefined symbol"). Rules: after any TUI lifecycle event, re-verify the daemon PID (lsof -U | grep <socket>); prefer keeping the TUI alive across probe batches; never trust `pgrep -f 'dist/tmax --daemon'` alone — the argv does NOT contain the socket path.

## Key-send notation: binding "SPC a k" is THREE keys, no separators

tmux: `send-keys ' ' a k` (space, a, k — a literal space between a and k is a 4th key that breaks the sequence). tmaxclient: `--keys '<SPC>ak'` (angle-bracket SPC, then the rest with NO spaces — the plain string 'SPC a k' parses as 7 literal characters and types into the buffer). Both wrong forms fail silently or insert text, which looks like a keymap bug.

## Marginalia: a custom completion category is REQUIRED to keep row annotations

completion-all-completions OVERWRITES each row's "annotation" via the marginalia registry by CATEGORY (built-in command/buffer/file annotators; unknown category → blank). A table whose rows carry their own "annotation" strings will render them BLANK unless metadata declares a custom category and the module registers an annotator: `(marginalia-register-annotator "<category>" "<qualified-annotator-fn>")` at load; the annotator formats from the row's "metadata" hashmap (see fikra/skills.tlisp — category "fikra-skill", annotation "path · visibility").

## -e side effects leak into the live TUI frame

Daemon-side `(buffer-switch ...)`/thread ops from a probe -e call mutate the SHARED editor state and the live TUI renders them (mid-artifact, the frame jumped to *scratch* and threads switched). Before probing around a live capture, snapshot what you need; re-drive the UI state (SPC a a / thread switch) after any -e that touched buffers or threads.

## Live claude turns spam session events; rebuild truncation follows (round 33)

The claude CLI re-prints its system/init line around tool rounds; the backend filter re-emitted every one — one short turn logged 11k+ duplicate session events (92% of the thread's FAEP log). Fixed in the filter (drop session events whose id matches the thread's record). SECONDARY: chat-open's rebuild walks every log event; a bloated log silently truncates the rendered transcript (recursion-depth suspicion) and intermittently TL4001s ("string-split requires string") when the rebuild reads the log MID-APPEND (a live turn still writing). Rebuild is clean once the turn ends and the log is compact. OPEN (8.1): the rebuild renders fully from `-e` but truncates in the TUI key-dispatch context on the same log — an eval-context difference, not the log.

## Modeline *scratch* over named buffers: the state CLONES, so re-derive nothing (round 34, OPEN at the last hop)

modelToEditorState (#253) already resolves currentBufferName from the LIVE model by reference BEFORE cloning the buffers map out of the state — state.currentBufferName is authoritative. Every re-derivation in server.ts (state.buffers loop, findBufferName(state.currentBuffer)) compares against CLONED references and misses BY CONSTRUCTION. Trust the carried field. Related landed fixes: frameToEditorState now exposes the name on responses (it computed bufferName for buffer resolution but never returned it); setCurrentBuffer swaps the file context on a buffer SWITCH (target metadata filename; a named non-file buffer clears the stale opened-file filename). REMAINING (open): the with-file launch still shows *scratch* through one frame round-trip hop — daemon state correct (state.currentBufferName right at the editor), render-state response null; next hop to instrument is syncEditorToFrame's input state at the moment after a chat-open keypress (suspect: the third keystroke's syncFrameToEditor restores the frame's buffer/filename wholesale BEFORE the binding runs, and the outbound sync reads a state whose name was clobbered by setEditorStateExternal's patch — which does not carry currentBufferName).

## The -e/turn-context split writes refs to the WRONG repo (round 35, #298-blocked)

`fikra-checkpoint-capture` from a probe `-e` eval wrote `refs/fikra/nil/2` into the TMAX REPO (thread id nil + root resolved to the daemon cwd) while turn-time captures (sentinel context) correctly wrote `refs/fikra/fix-1/{1,2}{,-baseline}` into the thread's persisted root — same code, two contexts, two answers. This is exactly #298's residual finding 2 ("the lazy path resolves an unfocused thread from the CURRENT client context"). Until #298 unblocks: probe-side checkpoint/thread-field reads are UNRELIABLE for id/root; only turn-path (sentinel/filter) captures are. The 8.6 review screen's live full-file demo is blocked on this (the screen's render-time capture lands in the wrong repo); its unit tests cover the coherent path.

## Ghost text arc (8.8, rounds 38-42): the recurring lessons, compact

1. Transient render state (ghostText/ghostAnchor/flashSpans/currentBufferName) must ride model → Frame → wire → deserializer EXPLICITLY — each hop silently drops unknown fields; a "working" typecheck proves nothing about the chain. 2. Sync `executeCommand` of forms requiring `(require-module ...)` fails the module load (async loader) and any condition-case swallows it — ALL such hooks must be executeCommandAsync (bit me twice in one arc). 3. The printable-char fast-path in insert-handler is a DIFFERENT branch than the registry else — hooks must go where the keys actually flow. 4. Coordinate-only anchors re-arm after move-away-and-back; the principled invariant is (line, column, line-prefix-at-anchor) with suffix edits deliberately allowed (the insertion contract) — state the boundary, don't overclaim. 5. Bun-version portability: Bun.sliceAnsi/stringWidth are 1.4 APIs — feature-detect + a unit-gated fallback (the first fallback's escape scanner corrupted ANSI; codex on 1.3.9 caught it — export fallback internals and gate them directly). 6. tmux/TUI/daemon lifecycle during live captures: daemons die with frames, cwd resets spawn the WRONG binary (relative ./dist/tmax) — always `cd` the worktree inside the SAME command as spawn+test.

## Callback-context state — the verified (narrowed) model (#306)

The 2026-11-20 dropped-turn-end incident was blamed on "setq invisible to
filter callbacks, mutations shared." A minimal make-process fixture
(test/unit/zz-callback-context-state.test.ts) DISPROVED the setq half within
one editor session: the filter sees the main session's setq AND the
mutations. The incident's real mechanism was the daemon's
separate-editor-session split (each evalTlisp bound to its spawning
session — the round-27/28 streaming root cause). The regression now pins
the same-session contract; the cross-session behavior is architecture
(documented in src/tlisp/CLAUDE.md's callback-context section).

**Rule:** for state that process callbacks must see, prefer
mutation-shared carriers (keymap-mutable-set! hashmaps) or thread-record
fields; explicit-path emitters for events. A lint over "defvars read
inside filter-called functions" was considered and DEFERRED — static
analysis of T-Lisp call graphs is its own project (recorded with this
issue).

## Testing: the default socket belongs to the user's editor — stand in with `SUDO_UID` (#380, ADR-0329)

`/tmp/tmax-<uid>/server` is the socket of the tmax the USER is running. A test run removed it twice on 2026-11-28. `TmaxServer.acquireSocket` used to call a socket file stale when its ping got no answer in 500 ms and to REMOVE it — a busy daemon lost its socket to the next start on the same path.

**Rules:**
1. Every test command carries a private `TMAX_SOCKET`, `TMPDIR` and `HOME` (standing rule). `scripts/run-unit-tests.ts` now makes a private socket when none is set, refuses one that names the default socket, and fails the run when the default socket file changed.
2. To test "the default socket", never use the real path: set `SUDO_UID` to a uid that has no account (for example `4294967294`); `resolveUid()` then makes the default path `/tmp/tmax-<that uid>/server`, where a stand-in file can be planted. An empty `TMAX_SOCKET` is not enough: more than 15 test files build a server on the default path when it is unset.
3. Compare a socket file by device, inode AND creation time: a file created right after another was removed often gets the same inode number back.
4. A REFUSED connection does not make a socket file stale: on macOS a live Unix listener whose accept queue is full refuses the next connection (128 waiting, then `ECONNREFUSED`). Before a refused socket file is removed, `src/server/socket-holders.ts` asks two witnesses: `lsof` — a pid in the output is a holder WHATEVER the exit status; only "exit 1 and not a word on either stream" means nobody — and, when lsof cannot answer, the lock beside the socket: a LIVE pid in it keeps the file (no clock and no command line can tell a reused pid from the daemon that wrote the lock; `isTmaxDaemonCommand` does not know an installed binary outside `dist/`). "Not known" keeps the file. `acquireSocket` and `tmax --stop` both use it. To build such a listener in bun alone: `test/helpers/saturated-listener.ts` (a child that listens with backlog 1 and then blocks its loop; 128 connections held open); it tells ECONNREFUSED apart from a timeout.
5. A guard that compares PATHS compares files, not strings: `/tmp/x/./s`, `/private/tmp/x/s` (macOS links `/tmp` there), a link to the folder and `<a link into x>/../s` all name one file. Resolve a path ONE COMPONENT AT A TIME (every link before a later `..`, and the parent again after a `..`); `resolve()` folds `..` on the written characters first and goes to another place. Use `namesCanonicalSocket()`.
6. A hook registered at the top level of a preloaded file (`afterAll` in `test-isolation-preload.ts`) runs once per test file under `--isolate`/`--parallel`, and ONCE AFTER THE LAST FILE without isolation (measured 2026-11-29; it does not fire after the first file). So the wrapper's default run names the file that touched something; a plain `bun test` over many files can only say that the run did.
7. The unit wrapper lists `test/unit/` one level deep: the 34 test files in its subfolders (`syntax/`, `steep/`, `oolong/`, `tmax-use/`) do not run in `bun run test:unit`.
8a. THE CAUSE of the lost default socket (found 2026-11-29): `sweep-reap-escalation.test.ts` ran `runSweep({apply: true, uid: userInfo().uid})` with NO `scanRoot` → the sweep scanned the real `/tmp`, found the user's `server.lock`, the mocked `ps` did not list the daemon → `stale-dead` → it unlinked `/tmp/tmax-501/server` AND `server.lock`. TMAX_SOCKET/TMPDIR/HOME do not protect against it, and the SUDO_UID stand-in cannot see it (the test used `userInfo().uid`). RULES: a test that runs a real sweep passes `scanRoot: <its own folder>` and a fake uid; a test's mocked `ps` makes every REAL lock look stale; NEVER run that test unfixed while the user's editor runs; after "apply an edit, run the test" check that the edit applied (fail fast: my edit script failed and the unfixed test ran anyway).
8b. A test that needs the default socket RESERVES its stand-in folder (`DefaultSocketStandIn.reserve()`: an exclusive `mkdir` under a uid derived from the pid). A fixed shared folder (one uid for every run) makes two concurrent suites remove each other's stand-in, and a fixed private path in a test (`/tmp/test-x.socket`) lets a cleanup unlink a file the test does not own.
8c. `lsof -t -a -U <path>` ANSWERS "NOBODY" (exit 1, no output) FOR A LIVE LISTENER whose socket path has 104 bytes or more: it reads at most 103 bytes of a socket's name (measured on macOS; 103 seen, 104 not; such a socket still listens and takes connections). The unit wrapper's temp folder is about 82 bytes, so a socket a test makes under `tmpdir()` there is past the limit: the test passes alone (short folder) and fails in the full suite. `witnessDepsOf` does not ask lsof about such a socket (`LSOF_NAME_LIMIT_BYTES`); the lock answers. RULES: a test that asks the REAL lsof puts its socket in a short private folder and asserts the byte length first; "passes alone" is NOT a proof of a load flake — the wrapper's log holds the assertion of every failure (the file name line, then the source lines): read it before calling a failure load.

## Workflow: a grading loop needs a coach between the grader and the fix, and closes classes

A grading loop is `grader → fix`, repeated. On one issue a tab fixed one example per round for six rounds and stayed at 5 of 10: each round named a new member of a defect that was already there. The rule of the user (2026-11-29), for every grading loop:

1. **The coach runs between the grader and the fix in every round below the bar.** It is codex, read only, with its own script and its own prompt file. One coach document per round, under the tab's `GRADE` folder. The coach prompt asks for two things: the CLASS of each finding, and the smallest change that closes the whole class.
2. **Close the class, not the example.** When two rounds name findings of the same class, the next fix closes the class: one validator at the one door where the data enters; accessors that return no value for a wrong kind instead of throwing; a test that runs every case of the class before the grader does.

**Rule:** never run `grader → fix`. Run `grader → coach → fix`. Give the coach the findings of the round and of the rounds before, and ask it to name the one door of each class and the members the grader did not report. Before the next round, write the test that covers every case of each class and run it.
## A protected folder as the SOURCE of a rename or a copy asks first (#387, ADR-0332)

1. A destructive command asks in its `-do` function, not only in its prompt: `rename-file-do` and `copy-file-do` are called from the prompts, from dired and from code — a question placed in the prompt's accept handler is skipped by the other two callers. The work itself lives in functions that never ask (`rename-file-run`, `copy-file-run`).
2. The refusals come BEFORE the question (empty path, missing source, taken destination): a command that is refused anyway does not ask. And `yes` carries out only what the warning named: the source must still be the entry it was (identity read when the question opened) and the destination must still be free.
3. A command that opens a question from a function another caller prints the result of must answer an OUTCOME, never a string the caller guesses from: a list whose first element says what became of it (`"file-ops-asked"`, `"file-ops-ran"`, `"file-ops-refused"`) and whose second is what the status line was told (read with `file-ops-outcome` / `file-ops-said`). A string answered for "waiting" was refreshed by dired as if the work were done (round 1, finding 4). The reader answers nil for every other shape — a list too short included.
4. `funcall` with a NAME resolves it in the CALLING module's scope: `file-ops` cannot `(funcall "dired-refresh")` (dired requires `file-ops`, not the other way) and a swallowed `condition-case` hid it. Pass a function VALUE — dired passes `(lambda () (dired-refresh))` as the third argument.
5. T-Lisp facts: a `cond` clause holds exactly ONE expression after its condition (wrap a body in `progn`); `funcall` takes a function value; `&optional` works in `defun`.
6. Testing a command that moves a PROTECTED folder: only the private HOME the test file makes is ever driven; for `/` and the working folder ask the predicate and nothing else (a red run would move them). The editor reads `process.env.HOME` when it starts or when the form runs — set the private HOME BEFORE the editor is made, and use `realpathSync` on the root: `/var/...` and `/private/var/...` are different strings for the warning's text.
7. A confirmation's record (the path it will delete, the source it will move, the destination) is PRIVATE to its module — one record, not exported, never returned — and it is bound to its question by a number the minibuffer keeps to itself (`minibuffer-opening`; the dispatch hands it out once, `minibuffer-take-answer`). Not in the session: a session is public data (`minibuffer-state-get` / `minibuffer-state-set` rewrite it while the question is open), and the grader rewrote the destination of an open warning and `yes` moved the folder there (round 2 of #387). Not in a module variable WITHOUT a binding to the question either: round 1 did that, and Escape left the pending path behind for a handler called by hand. And a handler called by hand must take nothing: clearing the record on a call that has no dispatch disarms the question that is still open. This is confirmation integrity, not a sandbox: code can call `rename-file-run` or a primitive with no question at all — say so where the rule is written.

8. `lstat` of the source is one fact; what the source DENOTES is another. A link left in place while the folder it leads to is replaced passes an entry-identity check and moves or copies something else. For a folder, the denoted identity is `file-ops-denoted-id` (that of `PATH/.`, the system going through links); read it when the question opens and require it again at `yes`. It is an identity, not bytes: a file edited in place is not seen, and the check and the move are two steps.
9. A status message is not evidence of work: a real attempt and a path that never tried print the same text. Prove the call: replace the primitive in the TEST'S editor (`ed.getInterpreter().defineBuiltin(name, fn)` — a builtin, not a top-level `defun`, which a module's lookup does not see), record every call with its operands, and make it answer without touching the disk. Look at the disk next to it where the row can. A refresh of a listing has no primitive of its own: the folder read is no marker (a prompt's completion reads that folder too); what one rendering does exactly once is name the folder as the buffer's file (`set-buffer-filename`).
10. Observed lifecycle of a prompt (pinned by the rows of #387): Escape, C-g and another command's prompt end it; a buffer change and a buffer kill leave it OPEN (`minibuffer-active` stays true); a quit signal leaves the editor object with the prompt open. A prompt cancelled with Escape says nothing — the status line keeps its last note.
11. Never put a `condition-case` around a call whose errors must go on as they are — an accept function of the minibuffer among them: the editor's quit signal is recognised by its exact message (`EDITOR_QUIT_SIGNAL`), a handler that re-raises what it caught turns it into another error, and `M-x editor-quit` stops quitting (BUG-83 again; caught by the neighbouring tests, not by the rows of the change). To have state cleared whatever happens, hand the state out once instead of catching: the taker removes it before any work can fail.
- **The rule of 11 has a tool now: `unwind-protect`** (ADR-0333). State that must be gone after a call that can fail goes under `(unwind-protect (progn …) <clear>)`: the cleanup runs on every exit and the error goes on as the same object. Without it the dispatch number of an accept call stayed behind when the accept function failed BEFORE a confirm's handler took it, and a handler called by hand acted on it (round 3 of #387). State the invariant first — "the authority exists for the length of that call, on every exit" — and enumerate the exits (the accept function fails before taking, after taking, opens another question, throws; a failure while closing the question; a non-file-ops accept that fails) before writing the row for each.
12. A misplaced parenthesis in a module costs more time than the fix it belongs to: the module then loads partially or not at all and the first symptom is an undefined symbol far from the cause. Print the depth at the END of each `defun` (it must be the module's own depth) instead of counting by hand, and let the loader be the judge. `cat -A` does not exist on macOS. Never write a file in an expression that can fail: `open(p, "w").write(x[:-0])` truncates the file before the index is evaluated.

13. A reader that takes a shape from a caller validates the WHOLE shape: count (exactly N elements), types, and the allowed values. `file-ops-outcome` checked the first two elements of any list and accepted `("file-ops-ran" "x" "extra")` (round 2 of #387). And compare with a nil-safe equality: `(string= nil "x")` throws in T-Lisp — `dired-after-file-op` threw on any value that was not an outcome.
14. Mutation testing finds rows that prove nothing: write the row that kills the mutation BEFORE the grader asks. In #387 three mutations survived every row — the entry-identity check (satisfied by the denoted check alone), a take that did not clear, and the opening's number (one forged-prompt row).
15. A number in a report is a claim: derive it from the thing it counts and check it against the evidence before each grade. "Twelve malformed values" for a loop of eleven cost a finding (round 3 of #387), as wrong counts did in #380, #341 and #369.
16. A `condition-case` handler is given the message of the error alone (`evaluator.ts`, `evalConditionCase` binds `createString(errorMessage)`); a special form lives in ONE table (`special-form-dispatch.ts`: category, executor, arity) and ONE switch of the sync path — the async path delegates to it; the model for a form's tests is `test/unit/when-unless-return-from.test.ts` (`execute` and `executeAsync`). `funcall` by name reaches EXPORTED functions and builtins only: `rename-file-dest-prompt` and `file-ops-denoted-id` are not exported.
17. A form where more than one thing can fail needs ONE precedence rule, written before the code, over every representation of failure — here an error is a value (`Either.left`) and a `return-from` is a throw: the first version of `unwind-protect` let a cleanup's throw override a body's error (round 4 of #387). The rule of ADR-0333: the body's throw goes on; else the body's error object; else the first failure of a cleanup; else the body's value — and what loses is suppressed silently, which the docstring says. Enumerate the matrix (body × cleanup, each exit) and make every cell a row before the grader writes the probe.
18. A test's title must claim only what its assertions distinguish from a wrong implementation: "shadows no variable" needs a variable of that name; "the same object" needs `toBe`; "does not grow the stack" needs depths compared (or a title that says "completes at depth 300 000"); "both paths" says which entry points. In T-Lisp a `return-from` exits the function whose body holds the form whatever name it carries (`evaluator.ts` catches `FunctionReturn` without the block name), so two exceptions are told apart by their VALUE, not by their target.
19. Rewriting test titles by hand does not close the class "a title claims more than its row asserts" — it came back the very next round (#387, rounds 4 and 5). The mechanism that does: ONE runner whose table cells are the setup, the expected answer and the expected trace; it asserts the cells and RENDERS the title from them (`test/unit/unwind-protect.test.ts`, `row(entry, body, cleanups, answer, trace)`), so a wrong title cannot exist. For rows outside such a runner, write the title as the list of its assertions, and keep an audit table (title, claims, assertions, verdict) for every expanded title and every suite description of the changed files BEFORE the report says anything about titles: `GRADE/387/TITLE-AUDIT.md`. Words to distrust in a title: nothing, every, exactly, same, both, alone, real, never, does not, on every exit.
20. Two audits run before every grade, as scripts or tables that cannot drift: (a) EVIDENCE — every number and factual sentence of the report is derived from its log or file by one script (`GRADE/387/evidence-audit.py` → `EVIDENCE-AUDIT.md`: claim, evidence, observed value, verdict), and a fact is written ONCE; (b) TITLES — every EXPANDED title and every suite description is compared CLAUSE BY CLAUSE with the row's assertions (`GRADE/387/TITLE-AUDIT.md`): a loop's coverage is not one row's, a finite set of examples is not a universal rule, a suite title names its scope. In #387 a stale count and an overclaiming title each came back three times under hand maintenance. A row the owner's safety rule forbids in its literal form is not written: build what the rule allows (a private folder made the process's working folder for one row, `process.chdir` restored in `finally`, both primitives stubbed and proven by a probe first) and put the rest to the owner as a question, in the spec and the report.
21. A hand-maintained table of claims drifts, and a script that checks only the claims it is told about cannot see the one it was not told about (#387, rounds 6–7). So the check starts from the WHOLE artifact: the evidence audit extracts every numeral of the report — a numeral is either inside a reference of exact span (a code span whose file exists or whose commit resolves, a date, an issue number, an identifier, a round/section/mutation label) or inside the observed value of a claim whose word is in that paragraph; anything else fails. The title inventory is GENERATED from the `test(`/`describe(` lines of the sources and the JUnit run of the same files (bun's junit gives each testcase its `file` and `line`), joined by (file, kind, line) with a hand-written record of one verdict per source line; the script fails on a source line without a verdict, an extra entry, a title without a line. Line counts are `wc -l` counts (newline bytes), a note is never marked as checked, and every log carries its provenance — the logs made on exports of earlier code are listed as exceptions, never covered by a universal sentence. And a report is read by a grader with a small budget: keep it under 200 lines and put what is countable in the generated tables.
22. THE LEAD, 2026-11-30 (#387, round 7): GRADE THE CODE, NOT THE REPORT. When a grader's remaining findings are all about numbers or sentences in the coding agent's own report, audit tables or inventories, the spiral stops: no new audit tool, no generator, no title inventory; the report is one page (what changed, the spec, the commit range, the numbers of the final runs, what stays open); the grading prompt reads the spec, the code and the tests and says that a number in a report is not a finding about the fix. Seven rounds on #387: the rules of the fix were complete by round 5, and rounds 6 and 7 went into paperwork. Keep what is work on the tests (a mutation run, a red-first check); drop what is work on the paperwork.
23. Bind every fact a confirmation names to the moment it opens, the destination too and not only the source (#387, the coach of round 8): a relative destination kept as a string is checked and used against the working folder at ANSWER time, so a change of the working folder while the question is open turns `yes` into a move to another place. Keep the path as given for the warning, and the bound path in the record (`file-ops-dest-at-opening`). Nobody had read the change as a whole: every coach before had chased the grader's findings; ask one coach to read it whole before the last rounds. And a row's red must be the defect's red: the first run of this row failed on a folder the row had not made.
24. A grader with a small budget needs a reading plan: shell output is truncated when long (a `git diff` of 850 lines is cut off), so name `sed -n 'A,Bp'` slices of at most 150 lines, have test runs write to a file and print only the exit status and the tail, and put first what must be read. And check the assembled prompt: one round's prompt ended at the delimiter, without the issue text (`cat head tail` and never the issue file).
25. Bind the fact to WHAT IT DENOTES, not to its spelling (#387, rounds 9 and 10): round 9 bound a relative destination against a change of the working folder; the grader then showed `link/target` going to folder B when `link` was retargeted while the warning was open. For a path, the denotation is the identity of the folder its parent denotes (`file-ops-denoted-id`, read through the path as the filesystem reads it) at the opening AND at `yes`; a parent that cannot be read at either moment is a refusal. The parent of a destination is never `DEST/..` (the last component need not exist): strip trailing slashes and take the text before the last slash (`file-default-dir-name`). No T-Lisp function reads the literal HOME (`getenv` is not a builtin of the editor): a destination under `~` stays as given and its folder's identity refuses when `~` comes to mean another folder. The same class sits outside the issue: `delete-file` and `delete-directory` bind their operand strings, not the entries those strings denote.

## Workflow: two rules of the user for every grading loop (2026-11-30, evening)

**Context:** #408 went 8, 8, 5 in three rounds and each round widened the change (a row moved out of the unit suite became a validator of result files). The user ended the loop by decision: the whole file left the unit suite and the issue landed; the three open findings went to a new issue (#410).

**Rules:**
1. **RECORDED LIVE EVIDENCE.** Codex stays in its sandbox, which cannot open a socket. The agent runs the tests and the tries that need an editor itself, behind the guard that proves the socket, the temp folder and the home folder are private, and gives codex the logs and the script that produced them. The grading prompt says: these logs are the evidence of the live half; the grader reads every test and may not take points off because it did not run them itself.
2. **SMALLER PIECES.** A part too large for one reading is landed in pieces that each mean something on their own. Each piece is graded whole, with its own count of ten rounds, and lands on its own at 9.

**How to apply:** before round 1 of anything, ask whether the change fits one reading; if not, split it by meaning, not by file. In the prompt of every round: a section "the evidence of the live half" with the log paths and the script.

**Rule:** a round that adds a new validator, a new check or a new surface to answer a finding is a signal that the piece is too large — split it, or ask whether the finding belongs to the issue at all.
