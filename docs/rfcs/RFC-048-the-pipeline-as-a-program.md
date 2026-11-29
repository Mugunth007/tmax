# RFC-048: The agent pipeline as a program, and the adws in PureScript

**Status:** Proposed, 2026-11-29. Not approved beyond the two decisions quoted under "Decisions of the user". No implementation starts before the user decides on this document.

**Related:** RFC-040 (the user's RFC on the answer-key verifier and its PureScript verdict core; not on main), [RFC-039](RFC-039-test-temp-dir-leak.md) (private temp folders for tests), [RFC-047](RFC-047-daemon-as-agent-control-surface.md) (the socket of the user's editor), [ADR-0094](../adrs/ADR-0094-adw-pipeline-architecture.md) (the adw pipeline), [ADR-0106](../adrs/ADR-0106-watchdog-resume-all-gap-disabled-default.md) (the watchdog is off by default), [ADR-0329](../adrs/ADR-0329-default-socket-guard.md) (the default socket guard, #380), `adws/`, `scripts/run-unit-tests.ts`, `docs/agent-ledger.md`

---

## Decisions of the user

Two decisions, both of 2026-11-29, quoted from the order:

1. "create an rfc for this": the pipeline of agents (coder, verifier, coach) must be run by a program, so that no step can be skipped silently.
2. "we will switch to PureScript for the adws only and not Tmax. Tmax should remain without dependency".

Nothing else is decided. Every design part below is a proposal. The questions in §6.4 are open.

Standing rules that the design must respect, as the order gives them: a codex grade of 9 or more, in at most ten rounds; an issue lands when it is graded; the full suite and the sweep run once, at the end; one heavy run on this machine at a time.

---

## 0. Summary

Today the grading loop is run by memory and by prose. Each tab writes its own two shell scripts, a lead's order describes the loop in a sentence, and nothing checks that a step produced a result. On #298 this gave six rounds at 5/10, a coach only after the sixth, and one class of defect that was never closed (§1.1, §1.2).

The proposal has two halves.

- **The loop becomes a program.** A small state machine allows a step only when the result of the step before it exists and has the required shape. A missing or malformed result is "no verdict": the run stops and names the step. It is never a pass (§4.1). A tab calls one command per round (§4.9).
- **Everything under `adws/` that decides is written in PureScript**, compiled to JavaScript that is committed and run under Bun. TypeScript only starts processes and talks to the terminal. tmax itself does not change (§4.7).

---

## 1. The problem, with its evidence

All facts are of 2026-11-29. Paths under `tmax.wt-*` are sibling worktrees of this repository, read only. A fact that only the lead's message shows is marked "lead's message".

### 1.1 The loop ran on prose (#298, fikra thread roots)

The order said "verifier, coach, fix" in one phrase. The tab graded six rounds and fixed after each.

| Round | Verdict file and time | Grade | Findings (file:line as the verdict gives it) |
|---|---|---|---|
| 1 | `tmax.wt-parked-298/GRADE/298-round-1.grade`, 15:23 | 5/10 | a record of project A is written into project B; `"status": 42` makes `fikra-thread-init` throw (`thread.tlisp:236`, `:226`) |
| 2 | `298-round-2.grade`, 15:36 | 5/10 | the kind table calls `workflow` a list; `"workflow":42` makes the workflow lookup throw (`thread.tlisp:279`, `:679`) |
| 3 | `298-round-3.grade`, 15:48 | 5/10 | a second writer erases wrong-kind values; the preservation check restores a rejected value (`thread.tlisp:400`, `:354`) |
| 4 | `298-round-4.grade`, 16:02 | 5/10 | a wrong-kind `context-dir` is erased (`thread.tlisp:275`) |
| 5 | `298-round-5.grade`, 16:14 | 5/10 | an empty array is erased (`thread.tlisp:228`) |
| 6 | `298-round-6.grade`, 16:38 | 5/10 | `[[[1,2]]]` in the allow list and `"workflow": []` make two functions throw (`thread.tlisp:330`, `:760`) |

What the folder shows about the coach:

- No coach file is dated between the first grade (15:23) and the last (16:38). The folder has one coach script, one coach prompt and one coach document: `coach.sh` (17:29:05), `coach-prompt.txt` (17:29:03), `COACH-r6.md` (17:31:57). They were made about fifty minutes after round 6. So six rounds ran without a coach, and one coach ran after them. The order's sentence "no coach document and no coach prompt" was true when the order was written; it is no longer the whole truth.
- At 18:05 the folder also held `prompt-r7.txt` (18:01): a seventh round is being prepared. This RFC speaks of the six rounds that have a verdict.
- `COACH-r6.md` names what was missing: "The six rounds expose connected classes, not six isolated type errors", and asks for one validator, total accessors and a matrix test.

### 1.2 The class was never closed

The class, in the order's words: a persisted thread record with a field of the wrong kind, loaded without a full check, and later `string= requires string arguments`.

| Round | The example the grader named | What the next round showed |
|---|---|---|
| 1 | `"status": 42` makes the load throw | the same class at another door: `"workflow":42` makes the workflow lookup throw |
| 2 | `"workflow":42` throws at the row loader | the same class at the writers: a wrong-kind value is erased, and a kept value is written back |
| 3 | erased by the second writer; written back by the check | the same class at another field: `context-dir:42` is erased |
| 4 | `context-dir:42` erased | the same class at another shape: `"backend": []` is read as no value and erased |
| 5 | `"backend": []` erased | the same class at the other loader and at a nested shape: `"workflow": []` and `[[[1,2]]]` throw |
| 6 | two examples | the coach ran after this round |

Six verdicts, ten findings. One is about where a record is written (round 1). The other nine are one class in two forms: four make a function throw (`"status": 42`, `"workflow":42`, `[[[1,2]]]`, `"workflow": []`) and five lose or write back a value that the editor could not read (rounds 2 to 5). The six files `298-round-1.grade` to `298-round-6.grade` are the evidence. The tab had a matrix test for none of it: verdict 6 says "Test malformed nested allow-list pairs and empty-array values through their actual consumers" and verdict 1 says "A readable object with invalid field types is not tested against the no-throw rule".

### 1.3 The lead checked grades, not steps

Evidence: the lead's message only. No file can show what the lead looked at. What the files show is that nothing else could have shown it: the six verdict files were written by codex, and no script of that folder reads them (§3.2).

### 1.4 The machine

- At 13:07 two full suites ran at once; the load was 168 and the swap had 322 MB free. The lead stopped one. The lead then started two suites by accident from the lead session (backticks inside a quoted message). Evidence: the lead's message. I found no file that records these numbers.
- What the files show is the rule that followed, and that it is kept by hand. `tmax.wt-rundown/GRADE/382/suite-when-quiet.sh` was written at 13:24, seventeen minutes after the 13:07 of the lead's message. It starts a run only when the 1-minute load is under 6 and no other suite runs, and waits at most 45 minutes. A second copy of the same gate is `tmax.wt-rundown/GRADE/quiet-run.sh` (14:01). Its first log line, `start suite 17:10:13 load 5.88` (`tmax.wt-rundown/GRADE/341/final-runs.log:1`), shows the gate at work. Two copies, both untracked, both in one tab's folder.
- The same logs show what one suite does to the machine, and why the gate reads the load only before a run: the load was 41.16, 65.89 and 71.93 one minute after a suite ended (`tmax.wt-rundown/GRADE/341/final-runs.log:1572`, `380/final-runs.log:1492`, `380/final-runs-2.log:1575`). Two suites at once are in the order of the 168 the lead saw. This agrees with the lead's message; it does not prove it.

### 1.5 The adw test stage sets no private environment

- No file under `adws/` contains the string `TMAX_SOCKET`, `TMPDIR` or a home folder setting (`rg "TMAX_SOCKET|TMPDIR|process.env.HOME|env.HOME" adws` finds nothing). Children get the caller's environment: `adws/adws-modules/dispatcher-runtime.ts:169` (`env: opts.env ? { ...process.env, ...opts.env } : process.env`) and `:352-356` (stage spawn: `...process.env`, then `ADW_ORCHESTRATED` and `ADW_WORKTREE`).
- The unit track and the final gate start `bun test` directly, not the wrapper: `adws/adws-modules/tester.ts:386` (`deps.runRaw("bun", bunUnitArgs(unitTestFiles(cwd)), { cwd })`), `:500` (the unit track), with the arguments at `:447-451`. The reason is written at `:374-383`: the wrapper's grandchild keeps the process group alive.
- So the #380 guards are not in that path. The guards are in the wrapper: `scripts/run-unit-tests.ts:124-131` (refuse a `TMAX_SOCKET` that names the default socket), `:133-140` (make a private socket when the caller set none), `:143-152` (fail the run when the default socket file changed), `:283` (a private `TMPDIR` for every child).
- The sweep is started at `tester.ts:712` (`bin/tmax-use test`) with the same environment. Without `TMAX_SOCKET` the sweep puts its per-run folders in `/tmp/tmax-<uid>/`, which is the folder of the user's socket, though not the socket itself: `tmax-use/test/runner.ts:139-140`.
- Only the patch-review gate goes through the wrapper: `adws/adws-modules/patch-reviewer.ts:546-548` (`cmd: "bun"`, `args: ["run", "test:unit"]`).
- The wrapper sets a private socket and a private temp folder. It does not set a home folder: the word `HOME` does not occur in `scripts/run-unit-tests.ts`. The standing rule asks for all three (`docs/learnings.md:312`).
- The socket was lost on 2026-11-28 and on 2026-11-29. The cause was one test that ran a real sweep with no folder to look in. Three places say so: `docs/adrs/ADR-0329-default-socket-guard.md:27-33`, `docs/specs/SPEC-339-default-socket-guard.md:55-60` and `docs/learnings.md:319`. A private `TMAX_SOCKET`, `TMPDIR` and `HOME` did not protect against it (`docs/adrs/ADR-0329-default-socket-guard.md:31-33`). The guards are on main in this worktree: the wrapper's lines above, and `test/unit/sweep-reap-escalation.test.ts:72` and `:108` (the sweep now gets its folder). The #380 landing comment of 2026-11-29 on GitHub says the same and names the main head `97d60031`; a reader without GitHub has the three files.

### 1.6 Today's loop lives in per-tab scripts

Four worktrees, twenty shell scripts at 18:05 (§3.2). They differ in names, arguments and checks. None of them reads the grade it just asked for.

### 1.7 The user's decision

"We will switch to PureScript for the adws only and not Tmax." Today 23 files under `adws/` import one file of tmax, `src/utils/task-either.ts` (the list is in §3.1). No file under `src/` imports anything from `adws/` (`rg "adws" src` finds nothing).

---

## 2. What exists today

### 2.1 The adw pipeline (`adws/`, TypeScript)

| What | Where | What it does | Gap |
|---|---|---|---|
| Stages | `adws/README.md:24-30`; `adw-plan.ts`, `adw-spec-review.ts`, `adw-build.ts`, `adw-test.ts`, `adw-patch-review.ts` | plan → review → build → test → patch-review; each stage is a dispatcher that starts an LLM command | the loop of grading and coaching does not exist as a stage |
| Stdout contract | `README.md:95-103`; checked in `adws/adw-plan-review-build-patch.ts:680`, `:690`, `:708`, `:722`, `:736`, `:749` | `<id> <verdict> <spec-path>`; a short or unexpected line is an error (`:724`, `:738`, `:751`: "unexpected verdict") | the verdict of a stage is two words; it has no grade, no findings, no hash |
| Retry loop | `adw-plan-review-build-patch.ts:1380` (default 3), `:1405` (`while (patchIterations < maxRetries)`), `:1526` (`loop-retry` event) | on gaps, build → test → patch-review again, at most three times | at the bound the run is released as finished |
| Exit code | `adw-plan-review-build-patch.ts:33`, `:1654-1657` | "0 = full pipeline success (pass, or gaps after max-retries)"; the last message says "releasing with patch_review_verdict=gaps" | a run that ends with gaps exits 0: a caller that reads the exit code reads success |
| Verdict of the review | `adws/adws-modules/reviewer.ts:191-194` | the verdict of the spec review is parsed; a missing or invalid verdict field throws | good: a malformed verdict is an error |
| State file | `agents/{id}/adw-state.json` (`README.md:127`); written by `adws-modules/dispatcher-runtime.ts:108-119` | status, `completed_stages`, `orchestrator_pid`; the file is rewritten | nothing in it proves that a result still exists |
| Events log | `agents/{id}/orchestrator/events.jsonl` (`README.md:128`); `adws-modules/pipeline.ts:213-222`; `dispatcher-runtime.ts:80` | start, resume, stage-complete, loop-retry, error | no hash of any result: `rg "sha256\|createHash\|sha1" adws` finds nothing |
| Results | `agents/{id}/tester/results.json` (`README.md:145`); `agents/{id}/patch-reviewer/verdict.json` (`README.md:150`) | the test result and the audit verdict of one stage | written by the stage about itself; checked only by the stdout line |
| Resume | `README.md:170-180` | "Auto-detects which stages already completed … State persists after each stage, so resume is always correct" | resume trusts the list in the state file; it does not look at the results |
| Timeouts | `adws/adw-test.ts:141-142` (`ADW_TEST_STAGE_TIMEOUT_MS`); `adws-modules/patch-reviewer.ts:543` | a stage is killed after its time limit | per stage, not per round |
| Planning lock | `adws/adws-modules/worktree.ts:526`, `:529-536`, `:552-576`, `:579-591`, `:606-627` | one planning run at a time: an exclusive create (`"wx"`, `:583`), a poll of 5 s, a deadline of 5 min, stale after 10 min by the time written in the file (`:619`) | per worktree on a worktree (`:532-535` says so); stale means old, not dead; one suite of 2026-11-29 ran 10 minutes 15 seconds (`tmax.wt-rundown/GRADE/341/final-runs.log:1`, `:1572`), longer than that rule allows |
| Watchdog | `adws/adw-watchdog.ts:52-53` (poll 60 s, stale after 10 min), `:78-82` (five classes), `:392-442` (the classifier); `adws/adw-launch.ts:118-121`, `:186`; ADR-0106 `:23-25` | off by default; with `--watchdog` it classifies every run folder and resumes the stale-dead ones | ADR-0106: it resumed every old run on its first day |
| Stall detector | `README.md:109` and `:164` name `stall-detector.ts` | — | **the file does not exist.** No file of that name is under `adws/adws-modules/`, and the orchestrator says it was removed (`adw-plan-review-build-patch.ts:483`, `:718`: "stall-detector removed"). The order's "a stall detector" is a name in a README. What exists is the stage timeout above and the watchdog's age test |
| Launcher text | `adws/adw-launch.ts:61-62` | "By default the launcher ALSO starts or reuses a long-lived watchdog window" | wrong since ADR-0106: the default is off (`:118-121`) |
| Tests of the pipeline | `.github/workflows/ci.yml:59` ("adw-* EXCLUDED (they spawn LLM subprocesses") | CI runs `bun run test:unit` (`ci.yml:70`) and `bun run test:tmax-use` (`ci.yml:86`) | the pipeline's own tests are not in CI |

### 2.2 The tmax unit-test wrapper (`scripts/run-unit-tests.ts`, TypeScript, 376 lines)

This is the one door that has the machine rules of #380. It makes a private temp folder per child (`:63`, `:283`), a private socket (`:133-140`), refuses the default socket (`:124-131`) and fails the run when the default socket file changed (`:143-152`). It takes one named file as a target (`:210`), so a grader can run one file through it.

It has no lock and no load gate. It sets no home folder.

### 2.3 The two matrices that closed a class

| Work | The matrix | Where | Result |
|---|---|---|---|
| The render family (#379 with #378) | one line of text per state; the cursor at every column; with and without a highlight; with and without line numbers; two widths; with and without ghost text. 704 states | `test/unit/render-wide-ansi.test.ts:1-9`, `:253-255` | the file records the count of every family on the code before the fix (`:17-35`); its last commit is `4e73b8a8` on main |
| The character units (#381) | 11 units (`edit-units.test.ts:110-121`) × 22 commands (`:160-230`) × 3 cursor positions × a count of 1 or 2 for six commands (`:233`, `:411-412`) | `test/unit/edit-units.test.ts:1-27` (the rule and the four checks), `:427-450` (the loops) | before the fix: 1,895 cases, 332 failed, by defect counted (`:33-56`); its last commit is `f4c35f5b` on main |

In both, the table came before the fix, and a fix was judged by the whole table.

### 2.4 The ledger of RFC-036

- The document `RFC-036-agent-run-benchmarking.md` is **not on main**: `ls docs/rfcs | grep RFC-036` finds nothing. Two files link to it: `docs/agent-ledger.md:5` and `docs/adrs/ADR-0293-agent-run-commit-trailers.md:6`.
- Its protocol and its files are on main: `docs/agent-ledger.md`, `agents/ledger/README.md` and three ledger files, `scripts/ledger-schema.ts` (the validator). `agents/ledger/` is the only part of `agents/` that is committed (`.gitignore:89-92`).
- Rules the ledger has: one event per line, append-only, no retro-fabrication, numbers one cannot read are `null` (`docs/agent-ledger.md:31-38`); it is written by the agent about itself (`:22-23`).

---

## 3. The per-tab scripts of today

### 3.1 The adw pipeline imports tmax

The 23 files under `adws/` that import `src/utils/task-either.ts`: `adw-build.ts:30`, `adw-launch.ts:36`, `adw-patch-review.ts:33`, `adw-plan-review-build-patch.ts:51`, `adw-plan-reviewspec-build.ts:46`, `adw-plan-reviewspec.ts:58`, `adw-plan.ts:29`, `adw-spec-review.ts:29`, `adw-status.ts:37`, `adw-test.ts:34`, `adw-watchdog.ts:47`, `claude-529-retry.ts:2`, `adws-modules/agent.ts:11`, `adws-modules/builder.ts:14`, `adws-modules/dispatcher-runtime.ts:34`, `adws-modules/github.ts:31`, `adws-modules/patch-reviewer.ts:15`, `adws-modules/pipeline.ts:24`, `adws-modules/remote.ts:28`, `adws-modules/reviewer.ts:12`, `adws-modules/tester.ts:15`, `adws-modules/tmux-launcher.ts:11`, `adws-modules/worktree.ts:24`.

It is one utility file (a `Result` type), not editor logic. But it is an import of tmax code by the pipeline, and nothing forbids more: `tsconfig.test.json:3-5` type-checks `adws/**/*` together with the tests, and no config draws a line.

### 3.2 The scripts

The four folders were read at 18:05 on 2026-11-29. They are live: other tabs add to them while this RFC is written (one script, `run-suites.sh`, appeared at 18:00). At 18:05 they held twenty shell scripts: nine that grade, five that coach, six for other work.

| Worktree | Grade scripts | Coach scripts | Verdict file | Prompt file |
|---|---|---|---|---|
| `tmax.wt-parked-298/GRADE` | `grade.sh <prefix> <round> <prompt-file>` | `coach.sh <label> <prompt-file>` | `298-round-N.grade` | any name given |
| `tmax.wt-emoji/GRADE` | `grade.sh <round>` | `coach.sh <round>` | `round-N.grade` | `prompt-round-N.txt`, else `prompt-head.txt` |
| `tmax.wt-render/GRADE` | three: `g376-grade.sh`, `grade-fix.sh`, `h2-grade.sh` | `coach-fix.sh <round>` | `round-N.grade`, `h2-round-N.grade`, `g376-round-N.grade` | `prompt-round-N.txt`, `prompt-fix.txt`, `prompt-head.txt` |
| `tmax.wt-rundown/GRADE` | four, one per issue: `341/grade.sh`, `369/grade.sh`, `380/grade.sh`, `382/grade.sh`, each `<round>` | the root `coach.sh <issue> <round>`, `380/coach.sh <round>` | `<issue>/round-N.grade` | `<issue>/prompt-N.txt`, `coach-prompt.txt` |

How they differ:

| Point | `parked-298` | `emoji` | `render` | `rundown` |
|---|---|---|---|---|
| checks that the prompt file exists | both scripts (`test -s`) | no: the grader falls back to `prompt-head.txt` | no | the root coach only |
| checks that the verdict exists before the coach | no | no | no | the root `coach.sh` only. No coach was run for `341`, `369` and `382` |
| where the round is passed | arguments | an argument, and a sentence appended to the coach prompt | an argument, and a sentence appended to the coach prompt | two arguments, and a sentence appended to the coach prompt |
| writes the HEAD in the log | both | the grader | the three graders | the four graders and the root coach |
| writes the prompt's hash in the log | the grader | no | no | no |

The six other scripts are `341-regress.sh`, `341/regress2.sh`, `hunt-380.sh`, `quiet-run.sh`, `382/suite-when-quiet.sh` and `run-suites.sh`.

What is the same in the fourteen scripts that call codex: `codex exec … "$(cat …)" < /dev/null`; a `PATH` with one Node folder; the grader runs with `--sandbox workspace-write` (all nine); the coach runs with `--sandbox read-only` (all five). Each writes a `.done` file when codex ends, whatever codex said.

What no script does: read the grade; check that the verdict has the shape a verdict needs; know that a round is below the bar; start the coach; run the coach before the fix; count the rounds; take a lock; wait for a quiet machine (two of the six others wait for a quiet machine: `quiet-run.sh` and `suite-when-quiet.sh`); set a private socket, temp folder or home (those two and `run-suites.sh` set the three). All of that was done by the tab, from prose.

### 3.3 The refused prompt

`tmax.wt-render/GRADE/g376-prompt-flagged.txt` (08:36) is the prompt that read like an attack: "the protected-folder guard is bypassed by a symbolic link followed by `..`", "reproduce it yourself in step 1". No log and no verdict belong to it. The first logged round (08:48, `g376-round-1.log`) used `g376-prompt-round-1-final.txt`, which opens with "A bug fix in the tmax editor … It makes an existing safety check stronger." Round 2 graded 9/10 (`g376-round-2.grade`). The refusal itself is known from the lead's message: no file records it.

---

## 4. The design

Words used below.

- **Run**: one grading loop on one unit of work (an issue, or a document like this one).
- **Step**: one thing the program starts or waits for: gate, fix, grade, coach, final checks.
- **Result**: what a step leaves on disk.
- **No verdict**: a step ended and its result is missing, or is not of the required shape.
- **At the bar**: a round whose grade is 9 or more and whose findings are all `minor`. Every other round is below the bar.
- **Engine**: the part that decides. It is PureScript (§4.7).
- **Launcher**: the part that starts processes and writes files. It is TypeScript.

### 4.1 The loop as a state machine

The engine holds the state of a run. It changes the state on a command or on a result, and on nothing else. The launcher cannot change a state by itself.

#### 4.1.1 The states

| State | Meaning |
|---|---|
| `opened` | the run exists; nothing was done |
| `gated` | the machine rules were read for this run, and a private environment was made and accepted |
| `fixing` | the program waits for the coder to leave a commit |
| `fixed` | a commit exists that can be graded |
| `graded` | the verdict of this round is valid |
| `coached` | a coach document exists for every finding of the verdict |
| `ready` | the round is at the bar: the grade is 9 or more and no finding is above `minor` |
| `final-checked` | the full suite and the sweep ran once, under the lock |
| `done` | the run is finished well; landing is allowed |
| `stopped-no-verdict` | a step ended without a valid result. The record names the step |
| `stopped-by-rule` | a limit of the program stopped the run: the ten rounds, a class not closed, a busy machine |
| `stopped-by-lead` | the lead stopped the run |

#### 4.1.2 The transitions

| From | Step | What runs | Result the step must leave | What the engine checks before it allows the transition | To |
|---|---|---|---|---|---|
| `opened` | gate | the launcher makes the private environment of the run (§4.5.4) | `gate.json` | three absolute paths (socket, temp folder, home); the socket does not name the default socket; the socket path is under 100 bytes | `gated`, or `stopped-by-rule` when the environment cannot be made or is refused |
| `gated`, `coached` | fix | mode B: nothing, the tab commits. Mode A: the coder subprocess | the commit | the head of the worktree is a commit that git knows; after the first round it is not the head of the last verdict, and its tree differs from the tree of that head; it changes nothing under `adws/` unless the run grades `adws/` itself. The engine asks git itself; it reads no file about the commit. Without such a commit the step stays in `fixing`, and `next` says so | `fixing` → `fixed` |
| `fixed` | grade | `codex exec` with the grade prompt | `grade-<r>.raw.md`, then `grade-<r>.verdict.json` written by the engine | §4.3.2 | `graded` |
| `graded`, round not at the bar | coach | `codex exec`, read-only, with the coach prompt | `COACH-<r>.md` | §4.3.2 | `coached` |
| `graded`, round at the bar | — | nothing | — | grade 9 or more, and every finding left is `minor` | `ready` |
| `coached` | class check | the engine compares the classes of this round with those before | an event | the class rule (§4.4) | `fixing` (next round), or `stopped-by-rule` |
| `ready` | final checks | the full suite and the sweep, once, through the door (§4.5.2): it takes the lock and waits for the load | `final.json` | both ran once; the counts parse; the comparison with the known failures | `final-checked`, or `stopped-by-rule` when the door answers busy or load |
| `final-checked` | — | nothing | — | the comparison says nothing new fails | `done` |
| any | — | a step ended | — | the result is missing or malformed | `stopped-no-verdict`, with the step named |

Four rules hold on the whole table.

1. **A step starts only from its state.** A grade starts only from `fixed`. A coach starts only from `graded`. A final check starts only from `ready`. A command that would jump is refused, and the refusal is an event.
2. **A transition needs the result of the step before it.** Not the word of a tab, not a line in a chat. The file, with its shape checked and its hash written in the record.
3. **No verdict is never a pass.** It stops the run.
4. **The suite and the sweep run once.** Only the final-checks step starts them. No other step can: the launcher has one function that starts a heavy run, and it is called from that step only. A failed final check does not loop: the run goes to `stopped-by-lead`, with `final.json` for the lead to read.

#### 4.1.3 The shapes

| Result | Required shape | Not of this shape when … |
|---|---|---|
| `gate.json` | `socket`, `tmp`, `home` (absolute paths); `socket_names_default: false` | a path is relative; the socket names the default socket; the socket is 100 bytes or more (`tmax-use/test/runner.ts:123-125`: the limit of the kernel) |
| the commit of the fix | a sha of 40 hex letters that git knows; not the head of the last verdict; a tree that differs from it; no file under `adws/` changed, unless the run grades `adws/` | the sha is unknown to git; it is the head of the last verdict; the tree is the same; a file under `adws/` changed |
| `grade-<r>.verdict.json` | `round`, `grade` (a whole number 0 to 10), `findings` (a list; each has a number, a severity, a place), `not_checked` (a list), `head`, `prompt_sha256`, `raw_sha256`, `cause: null` | §4.3.2 |
| `COACH-<r>.md` | for every finding of the verdict: a heading that names the finding, a `Class:` line with an id, a `Smallest change:` line; a table when the class rule asks for one | §4.3.2 |
| `final.json` | `suite`: exit code, passed, failed, the names of the failing tests; `sweep`: the same; `runs: 1` each; the line of the lock that the door gave | a run is missing; the counts do not parse; the two runs did not hold one lock |

#### 4.1.4 Resume

The state is not stored. It is computed from the record of the run (§4.6): the engine reads the event log from the first line and folds it. Each event names a result file and its hash. On resume the engine reads every result again and compares the hash. A result that is gone or changed voids its event and every event after it, and the run is in the state before that step.

So "resume is always correct" (the sentence of `adws/README.md:180`) becomes a property one can test: delete a verdict file, resume, and the run asks for the grade again.

#### 4.1.5 An example of what a tab sees

```
$ bun adws/loop.ts next 01KX…
state: coached (round 3 of at most 10)
grade: 6/10   findings: 4   classes: loader-shape (rounds 2, 3), erased-on-save (rounds 3)
coach: agents/01KX…/loop/COACH-3.md
class rule: loader-shape is in two rounds. The table of the coach is in COACH-3.md, §2.
            The grade prompt of round 4 carries it.
next: fix, commit, then call next again.
```

The same command on a run whose last grade had no verdict:

```
$ bun adws/loop.ts next 01KX…
state: stopped-no-verdict
step: grade (round 5)
cause: usage-limit — "Usage limit reached … will reset at 14:05"
nothing was graded. Nothing passed. To repeat round 5: bun adws/loop.ts resume 01KX…
```

### 4.2 Two ways to run it

| | (A) The full pipeline | (B) The stages as commands of a tab |
|---|---|---|
| Command | `bun adws/loop.ts run <spec>` | `bun adws/loop.ts start`, then `bun adws/loop.ts next <run>` after every fix |
| Who is the coder | a subprocess the program starts (today's build stage does this: `adws/adw-build.ts`, `README.md:28`) | the tab |
| The fix step | the program starts the coder with the coach document as input, then checks the commit | the program starts nothing; when the tab calls `next`, it checks the commit |
| How long one command runs | the whole run; it goes through the launcher in tmux (`adws/adw-launch.ts:57-59`, `README.md:52`) | `next` starts every step that needs no coder, one after the other, detached, and returns at once: grade, coach, class check, until the run is in `fixing`, `done` or `stopped-*`. It returns at once because a tool call of an agent has a ceiling of about ten minutes (`CLAUDE.md:303`: "so they survive agent tool-call timeouts (~10 min ceiling)") |
| What it needs | a task file, a worktree, a coder command | a task file, a worktree, a tab that commits |
| Rounds without the user | all | all |

What is shared: everything except the fix step. The engine, the grade runner, the coach runner, the class check, the final checks, the record and the machine rules are the same modules in both modes. Mode B's fix step has no subprocess, so its runner is the check of the commit only.

Proposal: mode B is built first, because it is the way the tabs work today and it needs no coder subprocess; mode A reuses the engine after the port (§5, step 4). The order is a question (Q4).

### 4.3 The grade stage and the coach stage

#### 4.3.1 The call

| Rule | Grade | Coach | Evidence |
|---|---|---|---|
| Command | `codex exec --sandbox workspace-write -C <worktree> -o <raw> "$(cat <prompt>)" < /dev/null` | `codex exec --sandbox read-only -C <worktree> -o <doc> "$(cat <prompt>)" < /dev/null` | all nine grade scripts and all five coach scripts of §3.2 read the standard input from `/dev/null` |
| Sandbox | `workspace-write`, because the grader runs test files and probes | `read-only` | §3.2 |
| Prompt | a file, built by the program from three parts | a file, built by the program | §4.3.3 |
| Time limit | one per stage, as today (`adws/adw-test.ts:141-142`) | the same | a stage that hits the limit has no result |

The grader can write to the worktree. So the engine does not accept a verdict until the launcher has checked two things after codex ends: the head is the head that was graded, and no tracked file changed (`git status --porcelain`, the lines that are not `??`). A grader that changed the work left no verdict. Files it left untracked are listed in the event; the fix step refuses a commit that adds them.

#### 4.3.2 What each reads and writes, and when the result is no verdict

**The grade reads:** the task head (what is graded, the claims with file and line), the history the program writes (round number, the findings and classes of the rounds before), the table of a class that is in two rounds (§4.4).

**The grade writes:** its last message. The engine reads it and writes the verdict file. The engine, not codex, writes the file that the state machine trusts.

| The raw output is no verdict when | Why |
|---|---|
| there is no line `GRADE: N/10` | nothing was graded |
| there are two such lines, or N is not a whole number from 0 to 10 | two answers are none |
| `FINDINGS:` is missing, or the round is not at the bar and the block has no numbered finding | a round under the bar without a finding cannot be coached |
| a finding has no severity, or a severity that is not one of the three words | the coach and the user read the severity |
| the worktree changed during the grade | the verdict is about another tree |
| the output has no `NOT CHECKED:` block | the rule of every order: say what was not checked |

The cause is written with it, from what codex printed. The program knows these causes, each as one line of text it looks for, kept as data:

| Cause | Text looked for | What the tab sees |
|---|---|---|
| `usage-limit` | "Usage limit reached" | the step, the round, the time of reset if the text has it. The round is not counted: no verdict was given |
| `refused` | a short answer that refuses, with no `GRADE:` line. The exact text was not captured on 2026-11-29; the first line of this row is a proposal to be confirmed at step 2 (§5) | the step and the raw output. The lead rewrites the task head and resumes |
| `timeout` | the stage was killed at its time limit | the step and the limit |
| `unknown` | none of the above | the step and the whole raw output |

The coach's result is no verdict when the document is missing, when a finding of the verdict has no heading in it, or when a heading has no `Class:` line or no `Smallest change:` line. A coach that skips a finding left no document.

#### 4.3.3 A prompt the program builds

The prompt file is made of three parts. The tab writes the first. The program writes the other two, every round.

| Part | Who writes it | What it holds |
|---|---|---|
| 1. the task head | the tab, once, at `start`; every change is an event with the hash of the new file | what is graded; the claims, each on a numbered line `C<k>: <file>:<line> — <claim>` |
| 2. the history | the program | the round number and the cap; the findings and the classes of the rounds before; the table of a class that is in two rounds; what the last verdict said it did not check |
| 3. the contract | the program | the output block: `GRADE: N/10`, `FINDINGS:` with a severity per finding, `NOT CHECKED:`; for the coach: the headings of §4.3.2 |

The program refuses a task head whose claims are not numbered lines with a file and a line, and counts them. The cap is 60 claims (Q3). A broad prompt gives an unfinished review: RFC-046 was graded 4, 4, 5 on three broad prompts and 9 on the fourth, which named the claims with file and line (`docs/rfcs/RFC-046-fikra-shared-machinery-modules.md:1007`, `:1028`, `:1043`, `:1060`); the reading plan of RFC-047 had 23 claims and 22 were confirmed (`docs/rfcs/RFC-047-daemon-as-agent-control-surface.md:1053`).

A prompt that reads like an attack is refused (§3.3). The rule is written in the contract: the task head says what the work is for, in plain words, before it says what is wrong. The program cannot tell an attack-like prompt from another. It records a refusal as a refusal, so the next order can say why a round was lost.

### 4.4 The class rule and the matrix

**A class has an id.** The coach gives every finding a class id: a short name, taken from the classes of the rounds before when it is the same class, or new. The program compares ids, not words.

**The rule.** A class that is in the verdicts of two rounds of one run has three consequences, all made by the program:

| When | What the program makes |
|---|---|
| the coach of the second round that has the class | the coach prompt asks for a table of the class: the rows and the columns, every cell marked covered or uncovered, with the uncovered cells named. A coach document without that table is no verdict for this coach step |
| every later grade of the run | the history part carries the table, and asks the grader for the uncovered cells of the table, each with a verdict |
| the class is in a third verdict | the run goes to `stopped-by-rule` and names the class. The next fix is not taken. The lead reads, and resumes with a recorded decision (`loop resume <run> --class <id>`), or stops the run |

Why a third verdict and not a second: after two verdicts the fix has one round to close the class, with a table in hand. That is what "after two rounds of the same class the fix must close the class" means here.

**The limit of ids.** The rule sees what the coach names. A coach that gives a new id to an old class hides it. The coach prompt lists the ids of the run and says: use an old id for an old class. The lead can join two ids with one command (`loop class join <old> <new>`), which is an event. The grader is not asked for ids: two judges naming classes would give two vocabularies.

**The two matrices of today are the model** (§2.3). A table with counted cells, measured before the fix and compared after. For #298 the coach wrote that table after six rounds (`COACH-r6.md`, §2 "Field and shape table": one row per field, the shapes it may have, every reader and what it assumes, the cells where the reader assumes more than the validator checks). The rule makes the table come at round two.

### 4.5 The machine rules in code

No tab has to remember them. They sit at the door every heavy run passes.

#### 4.5.1 What is heavy

A full unit suite, the sweep (`bin/tmax-use test`), the benchmarks (`package.json:28`). A single test file is not heavy.

#### 4.5.2 One heavy run at a time: the lock

The lock is taken at a door. The door is one TypeScript module, `scripts/heavy-lock.ts`. The wrapper, `scripts/run-unit-tests.ts`, calls it for a full suite. The sweep and the benchmarks do not go through the wrapper, so the launcher calls it as a command for them. A tab that runs the wrapper, an agent, the pipeline: all pass the same door, and the door answers in one way: it goes on, or it stops with an exit code and one line (the holder, the load, the time waited).

This also keeps the two lines apart. The wrapper is tmax's tooling; it imports nothing from `adws/`. The engine does not take a lock: it reads what the door answered and decides what that means for the run (§4.7.1).

| Point | Rule |
|---|---|
| File | one line of JSON: the pid, the time, the kind (`unit-suite`, `sweep`, `bench`), the worktree, the host, who started it (`adw:<run>` or a free word) |
| Take | create the file with the exclusive flag (`"wx"`, as the planning lock does: `adws/adws-modules/worktree.ts:583`). Created: the run holds the lock |
| Held | read the pid. The process is alive: wait 5 s and read again, for at most 45 minutes. Then stop with "busy" and the holder's line. The run does not start |
| Stale | the process is not alive: the lock is stale. The waiter renames the file to a tombstone; only the one waiter whose rename worked removes the tombstone and takes the lock. A lock that is empty or not JSON is stale when it is older than one minute (a crash between the create and the write) |
| Stuck | alive, and the file was not touched for two minutes (the holder touches it every ten seconds): the lock is not removed. It is reported. The program kills nothing it did not start |
| Another host | the file names another host: it is reported and never removed by this machine |
| Release | on every exit path, and only when the file still names this pid. The wrapper already cleans up what it made on every exit path (`scripts/run-unit-tests.ts:65-68`) |

Why stale means dead, not old: the planning lock calls a lock stale after ten minutes (`worktree.ts:526`, `:619`). One suite of 2026-11-29 ran 10 minutes 15 seconds (`tmax.wt-rundown/GRADE/341/final-runs.log:1`, `:1572`). The same rule would take the lock from a suite that is still running and give it to a second one.

Where the file lives is a question (Q5). Proposal: the common git folder of the repository, which every worktree of one checkout shares (`git rev-parse --git-common-dir`). The planning lock is per worktree because it uses `<root>/.git` (`worktree.ts:529-536`); a heavy lock must not be.

#### 4.5.3 The load gate

After the lock, and while holding it: wait until the 1-minute load is under 6. Read every 20 seconds. At most 45 minutes; then stop with "load" and the last value, and release the lock. These three numbers are the ones the lead chose on 2026-11-29 (`quiet-run.sh`, §1.4). They are constants in one module (Q13).

The lock and the gate do different work. The lock keeps the runs of this repository's tools from meeting. The load gate keeps a run from starting when the machine is busy with anything else.

#### 4.5.4 A private environment for every test run

| Rule | Where it is made | Why |
|---|---|---|
| every child of the wrapper gets a private `TMAX_SOCKET` | `scripts/run-unit-tests.ts:133-140` (on main) | the default socket is the user's editor |
| every child gets a private `TMPDIR` | `scripts/run-unit-tests.ts:63`, `:283` (on main) | RFC-039 |
| every child gets a private `HOME` when the caller set none, with `.gitconfig` copied in | not on main. The wrapper does not set it (§1.5). Proposal: step 1 (§5). The tab scripts did it by hand: `quiet-run.sh` | the standing rule (`docs/learnings.md:312`); a daemon started by a test would load the user's `init.tlisp`; a commit made by a child needs the identity |
| the sweep gets the three from the launcher, in its environment | not on main (§1.5). Step 1 | without `TMAX_SOCKET` the sweep writes in the folder of the user's socket (`tmax-use/test/runner.ts:139-140`) |
| the pipeline never starts `bun test` directly | not on main (`tester.ts:386`, `:500`). Step 4 | the guards are in the wrapper |
| a private socket that names the default socket is refused | on main (`scripts/run-unit-tests.ts:124-131`); the same question for the pipeline in the engine (§4.7) | — |

The private environment is made for the children a program starts. It is never set in a shell, a profile or a terminal of the user. The grader and the coach get their own real home folder (their sign-in lives there) and a private `TMAX_SOCKET`; the tests they start through the wrapper get all three from the wrapper.

#### 4.5.5 What the rules do not cover

A full `bun test` typed by hand, outside the wrapper, has no lock, no gate and no guard. The design does not stop it. It is named here so that nobody reads more in the rules than they hold.

### 4.6 The record

One event log per run: `agents/<run-id>/loop/events.jsonl`. One line per event, JSON, appended, never rewritten.

| Field | What |
|---|---|
| `seq` | the number of the line, from 1 |
| `ts` | the time, with its zone |
| `state_from`, `state_to` | the transition |
| `step` | the step, when the event is a step |
| `result` | the path of the result file and its SHA-256 |
| `prev` | the SHA-256 of the line before. A line that is removed or changed breaks the chain |
| `head` | the head of the worktree at the step |
| `prompt` | the hash of the prompt file, for a grade or a coach |
| `verdict` | the grade and the number of findings, for a grade |
| `cause` | the cause, for a no-verdict |
| `pid`, `exit` | the process the launcher started, and how it ended |
| `env` | the three private paths, for a test run |
| `lock` | the line of the lock, for a heavy run |

Everything in the table comes from what the launcher saw. Nothing is typed by an agent.

How it relates to the three records that exist:

| Record | Who writes it | What it says | Relation |
|---|---|---|---|
| the ledger of RFC-036 (`docs/agent-ledger.md`, `agents/ledger/*.jsonl`) | the agent, about itself (`docs/agent-ledger.md:22-23`) | what an agent says it did and measured | both are append-only (`:32`). The event log is a source a ledger line can quote: a `tests-run` line must carry the runner's real output (`:40`), and `final.json` is that output. The event log is not a ledger and does not replace one. Whether it is committed is a question (Q16) |
| `agents/{id}/adw-state.json` | the orchestrator (`adws-modules/dispatcher-runtime.ts:108-119`) | a snapshot, rewritten | in the engine there is no snapshot. The state is computed from the log (§4.1.4). The old stages keep their file until the port (§5, step 4) |
| `agents/{id}/orchestrator/events.jsonl` | the orchestrator (`adws-modules/pipeline.ts:213-222`, `dispatcher-runtime.ts:80`) | stage transitions | the same kind of file, without hashes and without results. After the port the old stages write into the one log of the run |

The RFC-036 document is not on main (§2.4). This RFC uses its rules as `docs/agent-ledger.md` states them.

### 4.7 PureScript for the adws, and only for the adws

This is the decision of the user. The line is drawn by one sentence: **PureScript decides. TypeScript does.**

#### 4.7.1 The line

| Part | Language | Place | What it holds |
|---|---|---|---|
| The engine | PureScript | `adws/engine/src/` | the state machine (§4.1); the validation of every result (§4.1.3); the reading of a verdict and of a coach document (§4.3.2); the class and matrix checks (§4.4); the lock rule (what the answer of the door means for the run: go on, or stop by rule with the reason); the record (the shape of a line, the chain, the fold on resume); the rule of the private environment (accept or refuse); the assembly of a prompt from its three parts (§4.3.3) |
| Compiled engine | JavaScript, committed | `adws/engine/dist/`, one file | what Bun runs. A plain checkout needs no PureScript toolchain |
| The launcher | TypeScript | `adws/loop.ts`, `adws-modules/loop-*.ts` | starts codex, claude, bun, tmux; kills a process tree at a time limit (as the test stage does today: `adws/README.md:203`, ADR-0104); writes the raw files; computes a hash; calls git; calls the door for a heavy run; makes the private folders. After every result it gives the bytes to the engine and does what the engine says |
| The door of a heavy run | TypeScript | `scripts/heavy-lock.ts` (new), called by `scripts/run-unit-tests.ts` and, as a command, by the launcher | the lock and the load gate, with their numbers (§4.5). It is tmax's test tooling. It stays TypeScript because tmax stays without PureScript, and it imports nothing from `adws/` |
| tmax | TypeScript and T-Lisp | `src/`, `bin/tmax`, `bin/tmaxclient`, `bin/tlisp`, `dist/`, `tmax-use/` | **not touched.** No dependency on PureScript, no import from `adws/` |
| The tests of the editor, the benchmarks | TypeScript, T-Lisp | `test/`, `bench/` | **not rewritten** |

A thin TypeScript launcher is needed, and here is why. A command must start when a tab types it; Bun runs TypeScript without a build step. The work of the launcher is processes: a start, a kill of a process group, a time limit, a terminal. The engine does none of that: its functions take bytes and return a state and a list of orders. That is what makes the engine testable without one process, and what makes "no verdict" a value of a type instead of a branch somebody remembered to write.

What the launcher may branch on: the answer of the engine, and an exit code. It never reads a grade, a finding or a class. The alternatives are a question (Q1).

#### 4.7.2 How the line is enforced

| Direction | Today | After | How it is enforced |
|---|---|---|---|
| engine → tmax | — | impossible | a PureScript module can import only PureScript modules: the compiler stops at anything else (RFC-040, §3: "The language boundary is the permission boundary") |
| launcher (`adws/*.ts`) → `src/` | 23 files import `src/utils/task-either.ts` (§3.1) | none | a type-check project for `adws/` alone, with `adws` as its root folder, so that a file outside it is an error; and a test that greps `adws/**/*.ts` for an import of `src/`. The first is the compiler's rule; I have not run it on this toolchain (§6.5) |
| `src/` → `adws/` | nothing imports it | nothing imports it | `tsconfig.src.json:3-4` includes `src/**/*` and excludes `test/**/*` and `scripts/**/*`. It does not exclude `adws/` (step 0, §5) |

#### 4.7.3 How it runs

| Point | Proposal |
|---|---|
| Toolchain on this machine | `purs --version` → `0.15.16`; `spago --version` → `1.0.4` (run on 2026-11-29) |
| What the user's other PureScript projects use | two older forms and one newer. `fp-book` and `purescript-muffin-cli`: `spago.dhall` and `packages.dhall`, with `purescript ^0.14.1` and `spago ^0.20.0` (`fp-book/package.json:13-14`) and `purescript ^0.15.10`, `spago ^0.21.0` (`purescript-muffin-cli/package.json:13-14`). `weibohunter` and `purebootcamp`: `spago.yaml`, and `spago.lock` in `weibohunter`. `ticket-tracker` and `purescript-scraper`: `spago.dhall` |
| Build files | `adws/engine/spago.yaml`, `adws/engine/spago.lock` (the newer form, the one the installed spago reads). The root `package.json` gets no PureScript entry |
| Output | one JavaScript file, `adws/engine/dist/index.js`, built with `spago bundle-node` or the tool of the installed spago, committed |
| `.gitignore` | line 19 ignores every folder named `dist/`. `adws/engine/dist/` needs one exception line, as `agents/ledger/` has one (`.gitignore:92`) |
| Who commits `output/` today | none of the user's four projects under git tracks its `output/` folder (`git ls-files output` is empty in `fp-book`, `ticket-tracker`, `weibohunter`, `purescript-muffin-cli`). This RFC commits a bundle, not the folder: one file, as RFC-040 proposes ("a self-contained bundle committed to the repo, so CI and agents never need the PureScript toolchain installed", RFC-040 §2) |
| What CI runs | a question (Q2) |

#### 4.7.4 Agents that write PureScript poorly

| Means | What |
|---|---|
| a small engine | the table of §4.7.1 is the whole of it. No stage, no process, no terminal |
| one template per result | every result type is read by one function of the same form: bytes in, a value of the type or a `NoVerdict` with its reason. A new result is a new function on the template |
| rows as data | the causes and their text (§4.3.2), the cap, the bar, the words of the contract: each is one row in one file. The numbers of the door belong to the door (§4.5.3). A change is a row, not code (RFC-040 §3: "agents and humans edit rows … not PureScript") |
| tests of the engine | for every result type, every malformed shape of §4.1.3 is a test, and the fold of the record is tested against a removed line and a changed result |
| the judge is not edited by the coder | the fix step refuses a commit that changes `adws/` when the run grades something else (§4.1.2). A run that grades `adws/` itself is graded by the lead, not by the loop |

### 4.8 Judge independence

| Rule | Today | After |
|---|---|---|
| the pipeline imports no tmax code | 23 files import `src/utils/task-either.ts` | none (§4.7.2) |
| the results import no tmax code | the verdict files are text | the engine that reads a verdict and the coach document is PureScript; it cannot reach `src/` |
| the grader probes from outside | the grader is a codex process in its own sandbox | the same, with the private environment, and with the check that it changed nothing |
| the coder does not edit the judge | nothing | the fix step refuses it (§4.1.2) |
| the checks are tmax's own tests | the wrapper and the sweep are tmax's | unchanged. The pipeline does not make them independent; it records them. An independent judge for the interpreter is the answer key of RFC-040 (Q9, Q10) |

The rule is the one RFC-040 states: a verifier that can import the code it checks drifts toward testing helpers with themselves (RFC-040 §1, item 1).

### 4.9 How a tab is told to use it

An order no longer describes the loop. It names the run.

| Command | What it does | From which state |
|---|---|---|
| `start --task <file> --worktree <path>` | makes the run; checks the task head (§4.3.3) | a new run |
| `next <run>` | runs every step that needs no coder, one after the other, detached; returns at once | any |
| `status <run>` | prints the state, one line per step, and whether a step is running | any |
| `resume <run>` | repeats the step that ended without a verdict | `stopped-no-verdict` |
| `resume <run> --class <id>` | after a class stop: records the decision of the lead and goes on | `stopped-by-rule` |
| `stop <run> --reason "<text>"` | stops the run | any state that is not stopped or `done` |
| `class join <run> <old> <new>` | joins two class ids; an event | any |
| `heavy <run> -- suite \| sweep \| bench` | one heavy run through the door (§4.5.2) | any |
| `run <spec>` | mode A: the whole loop, with the coder subprocess (§4.2) | a new run |

`status` prints one line per step: the step, the time, the result file, its hash, the verdict. The lead reads steps, not grades (§1.3). What a tab must still do by itself: write the task head, fix, commit. One rule goes with it: while a step runs, the tab changes nothing in the worktree. A commit or an edit during a grade voids the verdict of that grade (§4.3.1); `status` says whether a step is running. What a tab must no longer do: start codex, start the coach, count the rounds, remember the class, run the suite, wait for a quiet machine.

---

## 5. The migration, in steps that keep today's work running

The order's suggested order was: the lock and the private environment; the grade and coach stages usable from a tab; the state machine; the port of the older stages; the per-tab scripts retired. One step is added at the front, because the lock rule of step 1 and the stages of step 2 are PureScript: the toolchain and the boundary come first. One is corrected: the state machine is not a step after the stages; the stages of step 2 are built on it, or they would be built twice.

| Step | What is built | Who uses it first | How it is shown that nothing broke |
|---|---|---|---|
| 0. The toolchain and the boundary | the engine folder, `spago.yaml`, one module with one function, the committed bundle, the type-check project of `adws/`, the grep test, the one exclude line in `tsconfig.src.json` | nobody | the bundle runs under Bun from a plain checkout (a copy of the checkout without the toolchain on its path); `bun run typecheck` passes; the type-check project refuses a file that imports `src/`, shown on a scratch file; `test:adw` passes |
| 1. The lock and the private environment | `scripts/heavy-lock.ts`; the lock and the load gate in the wrapper; a private `HOME` in the wrapper; the lock rule and the environment rule in the engine; one command that waits for a quiet machine and runs a heavy run (`bun adws/loop.ts heavy -- suite \| sweep \| bench`) | the rundown tab, for its next full suite | a second wrapper started during a first one waits and names the holder; a lock whose pid is dead is taken; a lock whose pid is alive is kept; the suite's event shows three private paths; the default socket file is the same before and after; the suite gives the same counts as the last run of main |
| 2. The grade and coach stages as commands | the task head and its check; the two prompts built by the program; the verdict reader; the coach reader; the causes; `start`, `next`, `status` | the next issue a tab grades (one tab, one issue) | a run on a document: a verdict without `GRADE:` stops the run and names the step; a coach document without one finding stops the run; ten rounds on one issue give the same grades as the scripts of today on the same prompts |
| 3. The state machine and the record | the states and transitions of §4.1; the event log and its chain; resume by the fold; the class rule | the same tab | a removed verdict file makes resume ask for the grade again; a changed result is refused; a class in a third verdict stops the run |
| 4. The port of the older stages | plan, review, build, test and patch-review write into the one log and ask the engine before each transition; the test stage goes through the wrapper; the final gate goes through the lock; a gaps release is not exit 0 | the launcher (`adw-launch.ts`) | the pipeline tests of today (`test/unit/adw-pipeline.test.ts`, `adw-pipeline-loop.test.ts`, `adw-test.test.ts`, `adw-watchdog.test.ts`; `README.md:188-191`) pass on the ported stages; one run on a small spec gives the same artifacts |
| 5. The per-tab scripts are retired | nothing new. The scripts of §3.2 stay in their folders as records and are not used | every tab | no `GRADE` folder of a new run holds a script that starts codex |

Each step is an issue of its own and lands when it is graded (the standing rule). The full suite and the sweep of a step run once, at its end, through the door of step 1.

**The answer-key pilot of RFC-040.** Its state today: the RFC is on the local branch `answer-key-pilot`, whose tip `2e8b682a` adds the document as the user wrote it; the rows are three untracked files in `tmax.wt-key/evals/` with 37 rows (`tlisp-conformance.json` 20, `rpc-scenario.json` 5, `file-ops.json` 12); there is no PureScript file and no `tmax-verify` on any local or remote branch. Nothing of it is blocked by this RFC and nothing of it is needed by it. Whether its verdict core and the engine of this RFC become one PureScript core, and whether `tmax-verify` becomes a step of the loop, are questions (Q9, Q10).

---

## 6. Risks, measures of done, questions, out of scope, not checked

### 6.1 Risks

| Risk | What it would cost | Answer in the design |
|---|---|---|
| a coach gives a new id to an old class | the class rule does not fire; the loop of #298 again, slower | the coach prompt lists the ids; `loop class join`; the table is asked at two rounds, before the third |
| the grader writes to the worktree | a verdict about a tree nobody committed | the head and the tracked files are compared after the grade (§4.3.1) |
| a lock from a dead process whose pid was used again | a run waits 45 minutes and stops with "busy" | the stop names the pid; the lead removes the file by hand. Not automatic, by the rule that the program kills nothing |
| the committed bundle differs from the source | the program that runs is not the program in the repository | Q2 |
| a test needs a file of the real home | it fails under a private `HOME` | shown at step 1 by one suite with and without; the wrapper copies `.gitconfig`, as the tab script does |
| a usage limit stops every round of a day | no progress, and no false pass | the run stops and names the reset time; the round is not counted |
| the engine is rewritten in TypeScript "for speed" | the decision of the user is lost one file at a time | the grep test and the type-check project (§4.7.2) |
| ten rounds with a state machine are ten rounds still | a cap is a cap | the cap is a standing rule. The class rule is what the state machine adds: the third round of one class stops the run before the cap |

### 6.2 Measures of done

| Measure | Done when |
|---|---|
| no step without a result | for every transition of §4.1.2 there is a test in which the result is missing and one in which it is malformed, and each stops the run and names the step |
| no pass without a verdict | a raw output with no `GRADE:` line, with two, or with a grade outside 0 to 10 never produces `ready` |
| the coach runs in every round that is not at the bar | there is no transition from `graded` to `fixing` that does not pass through `coached` |
| resume is correct | the test of §4.1.4 |
| one heavy run | two wrappers started together: one runs, one waits; the record shows one lock line per run |
| a private environment | the record of every test run shows the three paths; the default socket file is unchanged after a hundred runs |
| the line of PureScript | no file under `adws/**/*.ts` imports `src/`; no file under `src/` imports `adws/`; the engine builds from a plain checkout |
| the scripts are gone from use | a new run has no script that starts codex |

### 6.3 Out of scope

- Any change to the editor: `src/`, the binary, the T-Lisp code.
- The tests of the editor and the benchmarks (not rewritten).
- The ledger of RFC-036: its document is not on main; its protocol is not changed here.
- The window policy and the daemon surface of RFC-047.
- A coder that is better at fixing. The pipeline makes the coder follow steps; it does not make it write better code.
- A full `bun test` typed by hand (§4.5.5).

### 6.4 Questions for the user

None is answered. The letter marked "proposed" is the one the text above assumes.

**Q1. Where is the line between PureScript and TypeScript inside `adws/`?**
- (a) (proposed) PureScript decides, TypeScript does: the engine of §4.7.1 is PureScript; a thin TypeScript launcher starts processes.
- (b) Everything in PureScript, with process control through a PureScript library.
- (c) The engine in TypeScript, with the boundary made by types only (the fallback of RFC-040 §7).

**Q2. Is the committed JavaScript what CI runs?**
- (a) (proposed) CI runs the committed bundle. A second job installs the toolchain, builds from the source and fails when the bundle differs.
- (b) CI builds from the source and does not use the bundle.
- (c) CI runs the committed bundle and nothing checks that it matches the source.

**Q3. What are the caps of the loop?**
- (a) (proposed) ten rounds, as today. A round counts when its verdict is valid. A round without a verdict does not count. At most 60 claims in a task head.
- (b) Every call of the grader counts, with or without a verdict.
- (c) The cap is an argument of `start`, chosen per run.

**Q4. Who is the coder?**
- (a) (proposed) the tab (mode B) first; the full pipeline (mode A) after the port.
- (b) the full pipeline first.
- (c) both from step 2.

**Q5. Where does the lock live?**
- (a) (proposed) the common git folder of the repository: one lock for every worktree of one checkout.
- (b) a file in the home folder of the user, read from the real home: one lock for every checkout of this machine.
- (c) a file with a fixed name at the top level of the system temp folder.

**Q6. What happens to the adw watchdog?**
- (a) (proposed) it stays off. Its five classes become a reading of the run record, for the alarm only. Nothing resumes a run by itself.
- (b) it is deleted when the port of step 4 is done.
- (c) it stays as it is.

**Q7. Which toolchain versions?**
- (a) (proposed) `purs 0.15.16` and `spago 1.0.4`, written as fixed versions in `adws/engine/package.json`, so that CI and this machine build the same.
- (b) whatever is installed on the machine.
- (c) the newest versions at the time of step 0.

**Q8. How are agents that write PureScript poorly handled?**
- (a) (proposed) the four means of §4.7.4: a small engine, one template per result, rows as data, the matrix of malformed shapes as tests.
- (b) a person writes or reviews every line of PureScript.
- (c) no rule.

**Q9. What happens to the answer-key pilot of RFC-040?**
- (a) (proposed) its 37 rows stay as they are. Its verdict core and the engine of this RFC become one PureScript core, with the rows as data.
- (b) the pilot goes on by itself now, with its own core.
- (c) the pilot is dropped.

**Q10. Does `tmax-verify` become a step of the loop?**
- (a) a step before every grade, when RFC-040 is built.
- (b) (proposed) a part of the final checks only.
- (c) not in this RFC.

**Q11. How is the final check judged?**
- (a) (proposed) the failing tests and playbooks are compared with a file of known failures that the user keeps (`known-failures.json`). Nothing new fails: `done`. Something new fails: `stopped-by-lead`.
- (b) by the exit code of the wrapper only.
- (c) by the lead, who reads `final.json`.

**Q12. The lock is implemented once, in TypeScript, under `scripts/`. Is that right?**
- (a) (proposed) yes. `scripts/heavy-lock.ts` is the door. The wrapper calls it; the launcher calls it as a command. The engine only reads its answer.
- (b) one PureScript lock module, and the wrapper imports its committed JavaScript. Then the test runner of tmax depends on a build of the pipeline.
- (c) the lock lives in the pipeline only; the wrapper has none.

**Q13. Are the three numbers of the gate (load 6, 45 minutes, a read every 20 seconds) constants?**
- (a) (proposed) constants, in one module.
- (b) a small file the user edits.
- (c) arguments of the command.

**Q14. Does the wrapper set a private `HOME`?**
- (a) (proposed) yes, when the caller set none, as it does for the temp folder and the socket.
- (b) no. Only the pipeline sets it, for the runs it starts.

**Q15. May the grader write to the worktree?**
- (a) (proposed) yes, in `workspace-write`, as today, because it runs tests; the head and the tracked files are compared after the grade.
- (b) no. The grader is read-only and starts no test.

**Q16. Is the event log of a run committed?**
- (a) committed under `agents/ledger/`, as the ledgers are.
- (b) (proposed) local only. The summary of the run goes into the comment of the issue.
- (c) local only, and nothing is summarized.

### 6.5 What I did not check

- The numbers of the machine incident (13:07, load 168, 322 MB): no file shows them.
- What the lead looked at during the six rounds (§1.3).
- The text codex prints when it refuses a prompt, and whether the usage-limit text is always the same: no log of a refusal exists in the four folders; the row of §4.3.2 is a proposal.
- That the type-check project of §4.7.2 refuses an import of `src/` on this toolchain: not run.
- That the installed spago builds a bundle from `spago.yaml` and `spago.lock` as §4.7.3 says: no PureScript file was compiled for this RFC (the order allows no implementation).
- Whether a test of the editor needs a file of the real home folder: the suite was not run with a private `HOME` by me.
- The suite and the sweep: not run (the order allows no test run).
- What a tab other than these four has in its `GRADE` folder: four folders were read.
- The benchmark entry: `package.json:28` names `bench/bench.ts`; I did not read it.

---

## 7. Review record

Codex reviews this document against the code, with a reading plan it can finish. A coach document is written for every round below the bar, before the fix. The record is filled in as the rounds happen.

| Round | Grade | Coach document | Findings | Answered in |
|---|---|---|---|---|
| — | — | — | — | — |
