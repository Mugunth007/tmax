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

What the folder shows about the coach. The folder is live: another tab works in it. Each sentence is dated.

- At 18:05 the six verdict files of the table above were the only verdict files, and no coach file was dated between the first (15:23) and the last (16:38).
- At 18:05 the folder had one coach script, one coach prompt and one coach document: `coach.sh` (17:29:05), `coach-prompt.txt` (17:29:03), `COACH-r6.md` (17:31:57). It also had `prompt-r7.txt` (18:01:59). So six rounds ran without a coach, and a coach ran about fifty minutes after round 6. The order's sentence "no coach document and no coach prompt" was true when the order was written; it is no longer the whole truth.
- At 18:30 the folder also held a seventh verdict, `298-round-7.grade` (18:23), again 5/10, and a second coach document, `COACH-r7.md` (18:25). This RFC speaks of the six rounds of the order.
- At 18:05, `COACH-r6.md` named what was missing: "The six rounds expose connected classes, not six isolated type errors", and asks for one validator, total accessors and a matrix test.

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
- The same logs show what one suite does to the machine, and why the gate reads the load only before a run: the 1-minute load average, read by the script right after a suite ended, was 41.16, 65.89 and 71.93 (`tmax.wt-rundown/GRADE/341/final-runs.log:1572`, `380/final-runs.log:1492`, `380/final-runs-2.log:1575`). Two suites at once are in the order of the 168 the lead saw. This agrees with the lead's message; it does not prove it.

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
| Stdout contract | `README.md:95-103`; checked in `adws/adw-plan-review-build-patch.ts:680`, `:690`, `:708`, `:722`, `:736`, `:749` | `<id> <verdict?> <spec-path>`: plan and build print no verdict (`README.md:97`, `:99`); review, test and patch-review print one (`:98`, `:100`, `:101`). A short line is an error (`:680` to `:749`: "unparseable stdout"); a verdict that is not one of the two words is an error (`:724`, `:738`, `:751`: "unexpected verdict") | the verdict of a stage is one word (`pass`, `gaps`); it has no grade, no findings, no hash |
| Retry loop | `adw-plan-review-build-patch.ts:1380` (default 3), `:1405` (`while (patchIterations < maxRetries)`), `:1526` (`loop-retry` event) | on gaps, build → test → patch-review again, at most three times | at the bound the run is released as finished |
| Exit code | `adw-plan-review-build-patch.ts:33`, `:1654-1656`, `:1658` | "0 = full pipeline success (pass, or gaps after max-retries)"; the last message says "releasing with patch_review_verdict=gaps" | a run that ends with gaps exits 0: a caller that reads the exit code reads success |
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
| `gated` | the machine rules were read for this run, a private environment was made and accepted, and the program waits for the coder to leave a commit |
| `fixed` | a commit exists that can be graded |
| `graded` | the verdict of this round is valid |
| `coached` | a coach document exists for every finding of the verdict of a round below the bar |
| `ready` | the round is at the bar: the grade is 9 or more and no finding is above `minor` |
| `final-checked` | the full suite and the sweep ran once, under the lock |
| `done` | the run is finished well; landing is allowed |
| `stopped-no-verdict` | a step ended without a valid result. The record names the step |
| `stopped-by-rule` | a limit of the program stopped the run: the ten rounds, a class not closed, a busy machine, a suite that ran in the middle |
| `stopped-by-lead` | the lead stopped the run |

The round is the number of valid verdicts of the run, plus one.

#### 4.1.2 The transitions

| From | Step | What runs | Result the step must leave | What the engine checks before it allows the transition | To |
|---|---|---|---|---|---|
| `opened` | gate | the launcher makes the private environment of the run (§4.5.4) | `gate.json` | three absolute paths (socket, temp folder, home); the socket does not name the default socket; the socket path is under 100 bytes | `gated`, or `stopped-by-rule` when the environment cannot be made or is refused |
| `gated` | fix | mode B: nothing, the tab commits. Mode A: the coder subprocess | the commit | the head of the worktree is a commit that git knows; after the first round it is not the head of the last verdict, and its tree differs from the tree of that head; it changes nothing under `adws/` unless the run grades `adws/` itself. The facts come from git, which the launcher asks and the engine cannot; the engine reads no file about the commit that a tab could write. Without such a commit the run stays in `gated`, and `next` says so | `fixed` |
| `fixed` | grade | the launcher makes a scratch worktree from the head that `fixed` recorded (a second checkout of that commit in a private folder); `codex exec` runs there, with `workspace-write`, with the grade prompt | `grade-<r>.raw.md`, then `grade-<r>.verdict.json` written by the engine | §4.3.2 | `graded` |
| `graded`, round not at the bar | coach | the launcher puts the scratch worktree back to the commit (§4.3.1). Then `codex exec`, read-only, in that scratch worktree, with the coach prompt. Then the launcher removes the scratch worktree | `COACH-<r>.md` | §4.3.2 | `coached` |
| `graded`, round at the bar | — | the launcher removes the scratch worktree | — | grade 9 or more, and every finding left is `minor` | `ready` |
| `coached` | class check | the engine compares the classes of this round with those of the rounds before | an event | the class rule (§4.4) | `gated` (the next round), or `stopped-by-rule` |
| `ready` | final checks | the door is taken once, for both runs (§4.5.6). While it is held, the engine reads the record of the door before anything starts, and again after both runs. The full suite runs once, the sweep runs once | `final.json` | §4.5.6: before the runs, the record holds no suite or a sweep on the worktree since the run started; after them, its own two heavy runs are there, each ended, and no other; the counts parse; the comparison with the known failures | `final-checked`, or `stopped-by-rule` with the answer of the door (busy, load, no record, record error), or with the line of a suite or a sweep already in the record, its own of an earlier attempt or one of another |
| `final-checked` | — | nothing | — | `final.json` says that nothing new fails | `done`. Else `stopped-by-lead`, with `final.json` for the lead to read |
| any state that is not stopped and not `done` | — | the lead stops the run | an event | — | `stopped-by-lead` |
| the state a step starts from | — | a step ended | — | the result is missing or malformed | `stopped-no-verdict`, with the step named |

Each step starts from one state. A grade starts only from `fixed`. A coach starts only from `graded`. A class check starts only from `coached`. A fix starts only from `gated`. A final check starts only from `ready`. So a round below the bar has one way to the next grade, and it is coach, class check, fix, grade. A command that would jump is refused, and the refusal is an event.

Five rules hold on the whole table.

1. **A step starts only from its state.** The paragraph before the rules says which.
2. **A transition needs the result of the step before it.** Not the word of a tab, not a line in a chat. The file, with its shape checked and its hash written in the record.
3. **No verdict is never a pass.** It stops the run.
4. **Only what is committed is graded.** The grader and the coach read a scratch worktree of the commit, never the worktree of the tab (§4.3.1). So the tab can go on working while a step runs, and a grader that writes changes nothing the tab owns.
5. **The suite and the sweep run at most once in a run, at its end.** A run can stop before the final checks; a run that reaches them runs each once, when the record lets it start. The loop has no other step and no command that starts them (§4.9). Every heavy run that passes the door gets a start line in the record of the door before it starts: when that line cannot be written, the run does not start. The door appends an end line when the run ends. When that write fails, the start stays without an end, and that is a lock that is held (§4.5.2, steps 5 and 7; §4.5.6). The final-checks step reads that record twice while it holds the door, before the runs and after them. It starts nothing when the record already holds a suite or a sweep on the worktree since the run started, its own of an earlier attempt or one of another. And a run that had another suite or sweep on its worktree since it started cannot end as `done`. A failed final check does not loop: the run goes to `stopped-by-lead`, with `final.json` for the lead to read.

#### 4.1.3 The shapes

| Result | Required shape | Not of this shape when … |
|---|---|---|
| `gate.json` | `socket`, `tmp`, `home` (absolute paths); `socket_names_default: false` | a path is relative; the socket names the default socket; the socket is 100 bytes or more (`tmax-use/test/runner.ts:123-125`: the limit of the kernel) |
| the commit of the fix | a sha of 40 hex letters that git knows; after the first round: not the head of the last verdict, and a tree that differs from the tree of that head; no file under `adws/` changed, unless the run grades `adws/` | the sha is unknown to git; after the first round: it is the head of the last verdict, or the tree is the same; a file under `adws/` changed |
| `grade-<r>.verdict.json` | `round`, `grade` (a whole number 0 to 10), `findings` (a list; each has a number, a severity, a place), `not_checked` (a list), `head`, `prompt_sha256`, `raw_sha256`, `cause: null` | §4.3.2 |
| `COACH-<r>.md` | for every finding of the verdict: a heading that names the finding, a `Class:` line with an id, a `Smallest change:` line; a table when the class rule asks for one | §4.3.2 |
| `final.json` | `suite`: exit code, passed, failed, the names of the failing tests; `sweep`: the same; `runs: 1` each; `door`: the id of each of the two heavy runs of the door's record; `new_failures`: the names that are not in the known failures (Q11) | a run is missing; the counts do not parse; an id is missing, or its start line has no end line; `new_failures` is missing |

#### 4.1.4 Resume

The state is not stored. It is computed from the record of the run (§4.6): the engine reads the event log from the first line and folds it. Each event names a result file and its hash. On resume the engine reads every result again and compares the hash. A result that is gone or changed voids its event and every event after it, and the run is in the state before that step.

So "resume is always correct" (the sentence of `adws/README.md:180`) becomes a property one can test: delete a verdict file, resume, and the run asks for the grade again.

One record is not voided: the record of the door (§4.5.6). It is the door's own file, not a result of a step. A suite that ran, ran, whatever became of the files that mention it. A run that is resumed goes on from the state where it stopped. If it reaches the final-checks step after that, the step reads the record of the door before it starts anything. When the record holds a suite or a sweep for the worktree since the run started, the run stops by rule and nothing starts a second time; then the lead starts a new run. A run that stopped before the final checks reaches them for the first time, and they run once there.

#### 4.1.5 An example of what a tab sees

```
$ bun adws/loop.ts next 01KX…
state: gated (round 4 of at most 10; round 3 was graded 6/10)
grade: 6/10   findings: 4   classes: loader-shape (rounds 2, 3), erased-on-save (round 3)
coach: agents/01KX…/loop/COACH-3.md
class check: passed. loader-shape is in two rounds. The table of the coach is in COACH-3.md, §2.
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
| How long one command runs | the whole run; it goes through the launcher in tmux (`adws/adw-launch.ts:57-59`, `README.md:52`) | `next` starts every step that needs no coder, one after the other, detached, and returns at once: gate, grade, coach, class check and final checks, until the run is in `gated`, `done` or `stopped-*`. It returns at once because a tool call of an agent has a ceiling of about ten minutes (`CLAUDE.md:303`: "so they survive agent tool-call timeouts (~10 min ceiling)") |
| What it needs | a task file, a worktree, a coder command | a task file, a worktree, a tab that commits |
| Rounds without the user | all | all |

What is shared: everything except the fix step. The engine, the grade runner, the coach runner, the class check, the final checks, the record and the machine rules are the same modules in both modes. Mode B's fix step has no subprocess, so its runner is the check of the commit only.

Proposal: mode B is built first, because it is the way the tabs work today and it needs no coder subprocess; mode A reuses the engine after the port (§5, step 4). The order is a question (Q4).

### 4.3 The grade stage and the coach stage

#### 4.3.1 The call

| Rule | Grade | Coach | Evidence |
|---|---|---|---|
| Command | `codex exec --sandbox workspace-write -C <scratch> -o <raw> "$(cat <prompt>)" < /dev/null` | `codex exec --sandbox read-only -C <scratch> -o <doc> "$(cat <prompt>)" < /dev/null` | all nine grade scripts and all five coach scripts of §3.2 read the standard input from `/dev/null` |
| Sandbox | `workspace-write`, because the grader runs test files and probes | `read-only` | §3.2 |
| Where (`<scratch>`) | a scratch worktree of the graded commit | the same scratch worktree | §4.1.2, rule 4 |
| Prompt | a file, built by the program from three parts | a file, built by the program | §4.3.3 |
| Time limit | one per stage, as today (`adws/adw-test.ts:141-142`) | the same | a stage that hits the limit has no result |

The grader can write. So it never works in the worktree of the tab. Before the grade, the launcher makes a scratch worktree of the commit (`git worktree add --detach <folder> <sha>`, with the installed dependencies linked). The grader process gets a private `TMAX_SOCKET` and a private `TMPDIR`, and keeps the real home folder of the account: its sign-in lives there (§4.5.4). The grader writes in the scratch worktree, runs its test files there, and leaves what it leaves. After the grade and before the coach, the launcher puts the scratch worktree back to the commit: the tracked files are reset, and the files the grader left are removed. So the coach reads the commit, not what the grader made of it. After the coach, or after a grade that is at the bar, the launcher removes the scratch worktree. The making, the putting back and the removing are events. A check of the tab's worktree before and after cannot see a grader that changes a file and puts it back; a scratch worktree does not need that check.

There is a precedent in the repository: the spot-checker of the ledger makes a worktree of a commit to run a claim elsewhere, and removes it after (`scripts/ledger-spotcheck.ts:153`, `:171`).

#### 4.3.2 What each reads and writes, and when the result is no verdict

**The grade reads:** the task head (what is graded, the claims with file and line), the history the program writes (round number, the findings and classes of the rounds before), the table of a class that is in two rounds (§4.4).

**The grade writes:** its last message. The engine reads it and writes the verdict file. The engine, not codex, writes the file that the state machine trusts.

| The raw output is no verdict when | Why |
|---|---|
| there is no line `GRADE: N/10` | nothing was graded |
| there are two such lines, or N is not a whole number from 0 to 10 | two answers are none |
| `FINDINGS:` is missing, or the round is not at the bar and the block has no numbered finding | a round under the bar without a finding cannot be coached |
| a finding has no severity, or a severity that is not one of the three words | the coach and the user read the severity |
| the head of the scratch worktree is not the commit that was to be graded | the verdict is about another tree |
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
| 3. the contract | the program | the output block: `GRADE: N/10`, `FINDINGS:` with a severity per finding, `NOT CHECKED:`; the rule to run a test file through the wrapper (`bun scripts/run-unit-tests.ts <file>`); for the coach: the headings of §4.3.2 |

The program refuses a task head whose claims are not numbered lines with a file and a line, and counts them. The cap is 60 claims (Q3). A broad prompt gives an unfinished review: RFC-046 was graded 4, 4, 5 on three broad prompts and 9 on the fourth, which named the claims with file and line (`docs/rfcs/RFC-046-fikra-shared-machinery-modules.md:1007`, `:1028`, `:1043`, `:1060`); the reading plan of RFC-047 had 23 claims and 22 were confirmed (`docs/rfcs/RFC-047-daemon-as-agent-control-surface.md:1053`).

A prompt that reads like an attack is refused (§3.3). The rule is written in the contract: the task head says what the work is for, in plain words, before it says what is wrong. The program cannot tell an attack-like prompt from another. It records a refusal as a refusal, so the next order can say why a round was lost.

### 4.4 The class rule and the matrix

**A class has an id.** The coach gives every finding a class id: a short name, taken from the ids of the rounds before when it is the same class, or new. The program compares ids, not words.

**A round has a class** when the coach of that round gives that id to a finding of the verdict of the round. A round at the bar has no coach (§4.1.2). So it has no class, and it cannot set the rule off: at the bar the run is `ready`, as the standing rule says.

**The rule.** A class that two rounds of one run have has three consequences, all made by the program. They are taken at the class check, which runs after the coach of every round below the bar:

| When | What the program makes |
|---|---|
| the coach of the second round that has the class | the coach prompt asks for a table of the class: the rows and the columns, every cell marked covered or uncovered, with the uncovered cells named. A coach document without that table is no verdict for this coach step |
| every later grade of the run | the history part carries the table, and asks the grader for the uncovered cells of the table, each with a verdict |
| the class is in a third round | the run goes to `stopped-by-rule` and names the class. The next fix is not taken. The lead reads, and resumes with a recorded decision (`resume <run> --accept "<reason>"`), or stops the run |

Why a third round and not a second: after two rounds the fix has one round to close the class, with a table in hand. That is what "after two rounds of the same class the fix must close the class" means here.

**The limit of ids.** The rule sees what the coach names. A coach that gives a new id to an old class hides it. The coach prompt lists the ids of the run and says: use an old id for an old class. The lead can join two ids with one command (`class join <run> <old> <new>`), while the run is in `gated` or is stopped by rule. The join is an event. If the run is in `gated`, the class check runs at once on the whole record: a joined class that three rounds have stops the run, as if the third round had just been coached. The grader is not asked for ids: two judges naming classes would give two vocabularies.

**The two matrices of today are the model** (§2.3). A table with counted cells, measured before the fix and compared after. For #298 the coach wrote that table after six rounds (`COACH-r6.md`, §2 "Field and shape table": one row per field, the shapes it may have, every reader and what it assumes, the cells where the reader assumes more than the validator checks). The rule makes the table come at round two.

### 4.5 The machine rules in code

No tab has to remember them. They sit at a door. Every heavy run that the loop starts passes it (§4.5.6); what passes no door is named in §4.5.5.

#### 4.5.1 What is heavy

A full unit suite, the sweep (`bin/tmax-use test`), the benchmarks (`package.json:28`). A single test file is not heavy.

#### 4.5.2 One heavy run at a time: the door

The door is one TypeScript module, `scripts/heavy-lock.ts`. The wrapper, `scripts/run-unit-tests.ts`, calls it for a full suite. The sweep and the benchmarks do not go through the wrapper, so the launcher, or a tab, calls it as a command (`bun scripts/heavy-lock.ts --kind sweep -- <command>`). A door that is started for several runs holds the lock for all of them. The wrapper does not take the door twice: when the holder of the port names the session that started it, the wrapper goes on without taking the door. It does not trust a variable of the environment for that. It asks the holder of the port for its line. When nobody holds the port, or the holder names another session, the wrapper takes the door itself.

**Two things hold the rule, and each covers what the other cannot.**

1. **The port.** The door listens on one fixed port of the loopback address (`127.0.0.1`), which only this machine can reach, and it listens without port sharing. The operating system lets one listener have a port, and it takes the port back when the listener ends. The port says who holds the lock now.
2. **The record.** The door appends a line to its record before it starts a heavy run and a line after the run ends (§4.5.6). A start line without an end line means that a door died at its post, or could not write the end line. The port alone cannot tell that a child of that door runs still. The record says what started and did not end.

The record has the scope of the port. The port is one for the machine, so the record is one file for the machine, and every door that contends for the port reads it: every door of every account, in every checkout and clone (§4.5.6, Q5). A record of a narrower scope would let a door that cannot see an open start take the port while the child of a dead door runs still.

The door does these things in this order:

| Step | What the door does | When it cannot |
|---|---|---|
| 1 | reads the record: every start line has an end line | one has none. Stop with "busy", the id of that heavy run and the command of recovery (§4.5.6). Nothing starts |
| 2 | tries to listen on the port | the port is taken. The door asks the holder for its line. A holder that answers is alive: wait 5 seconds and ask again, for at most 45 minutes; then stop with "busy" and the holder's line. Nothing answers within 5 seconds, or the answer does not begin with the word of the door: another program has the port. Stop at once with "busy, holder unknown" and the command that shows who has the port (`lsof -nP -iTCP:<port>`) |
| 3 | reads the record again: a start line may have been written between steps 1 and 2 | as in step 1. The door stops listening and stops |
| 4 | waits until the 1-minute load is under 6 (§4.5.3) | after 45 minutes: stop with "load" and the last value |
| 5 | appends its start line (§4.5.6): the id of the heavy run, and what it is about to start | stop with "no record" and the error. Nothing starts |
| 6 | starts the heavy run with the id in its environment, so that every process of the run carries it unless a process clears or changes its environment, and waits for it | — |
| 7 | appends its end line, then stops listening | the end line cannot be written: stop with "record error". The start line stays without an end, so every later door stops at step 1 |

The door kills nothing, not even what it started. A time limit is the caller's: the wrapper stops its own child when the child is silent for two minutes (`.github/workflows/ci.yml:59` says so of the wrapper), and the launcher may stop a process it started (§4.7.1).

Eight sequences, and what the table does with each:

| Sequence | What happens | Two heavy runs at once? |
|---|---|---|
| two waiters, and the holder ended its run | the record is clean. The listen of one waiter works; the other waits (step 2) | no |
| two waiters, and the holder died before its end line | the port is free, and the record has a start without an end. Both stop with "busy" (steps 1 and 3). A person recovers (§4.5.6) | no |
| a crash of the door between its port and its start line (steps 2 to 5) | the port is freed with the door, and no line was written. The next door takes the port | no |
| a door that is killed while its heavy run goes on | the port is freed, and the start line has no end. Every later door stops (step 1), whatever became of the child | no |
| a dead holder whose pid was given to a new process | the lock has no pid | no |
| storage that another host shares | there is no lock file: each machine has its own port and its own record | no, on one machine. The rule is for one machine |
| a door of another account, or of another checkout, on the same machine | the port is the same and the record is the same: the open start stops it at step 1 | no |
| a holder that is alive and stuck, or another program on the port | the port stays taken. The waiters wait, then stop with "busy" and the line of the holder, or at once with "busy, holder unknown" | no |

In no sequence does the program remove the lock of a live run: there is no file to remove, and the program never decides that a run is over. It kills nothing it did not start.

Why not a lock file. The planning lock is a file with a pid, and it calls the lock stale when the file is ten minutes old (`adws/adws-modules/worktree.ts:526`, `:619`). One suite of 2026-11-29 ran 10 minutes 15 seconds (`tmax.wt-rundown/GRADE/341/final-runs.log:1`, `:1572`). That rule would take the lock from a suite that is still running. A file whose rule is "the pid is dead" is not safe either: a waiter that judged an old file stale can act on a new file at the same path, and two runs overlap. The first review of this RFC found that hole (§7, round 1). A file cannot be moved "only if it is still the file I read" on this toolchain. So the design has no lock file.

Why the port is not enough. A door that is killed frees its port at once. Its child may run on. The port would then let a second heavy run start while the first runs still. The second review found that (§7, round 2). The record closes it: the start line of the killed door has no end, and no later door starts until a person has recovered.

What it costs. One port of the machine is reserved for this. If another program has it, every door stops with "busy, holder unknown" until the number is changed; the number is one constant (Q13). Which number is free on this machine was not checked (§6.5). And after a door dies at its post, or after a restart of the machine, no heavy run starts until a person recovers (§4.5.6). That is the price of never running two: the rule fails closed. A false "busy" is allowed. The third price is trust: the record is one file that every account of the machine can read and append to, so the accounts trust each other, or one of them can erase the open starts of another. The mechanism and the place of the record are questions for the user (Q18, Q5).

The wrapper is tmax's tooling. It imports nothing from `adws/`. The engine takes no lock: it reads what the door answered (§4.7.1).

#### 4.5.3 The load gate

After the lock, and while holding it: wait until the 1-minute load is under 6. Read every 20 seconds. At most 45 minutes; then stop with "load" and the last value, and release the lock. These three numbers are the ones the lead chose on 2026-11-29 (`quiet-run.sh`, §1.4). They are constants in one module (Q13).

The lock and the gate do different work. The lock keeps the runs of this repository's tools from meeting. The load gate keeps a run from starting when the machine is busy with anything else.

#### 4.5.4 A private environment for every test run

| Rule | Where it is made | Why |
|---|---|---|
| every child of the wrapper gets a private `TMAX_SOCKET` | `scripts/run-unit-tests.ts:133-140` (on main) | the default socket is the user's editor |
| every child gets a private `TMPDIR` | `scripts/run-unit-tests.ts:63`, `:283` (on main) | RFC-039 |
| every child gets a private `HOME`, also when the caller set one, with `.gitconfig` copied into every private home | not on main. The wrapper does not set it (§1.5). Proposal: step 1 (§5). The tab scripts did it by hand: `quiet-run.sh` | the standing rule (`docs/learnings.md:312`); a daemon started by a test would load the user's `init.tlisp`; the grader and the coder have the real `HOME`, so a child that inherited it would have the user's home. `.gitconfig` is copied for every child, because a test that commits needs the identity and the wrapper cannot tell which child commits |
| the sweep gets the three from the launcher, in its environment | not on main (§1.5). Step 1 | without `TMAX_SOCKET` the sweep writes in the folder of the user's socket (`tmax-use/test/runner.ts:139-140`) |
| the pipeline never starts `bun test` directly | not on main (`tester.ts:386`, `:500`). Step 1, with the guard of §4.5.5 | the guards are in the wrapper |
| a private socket that names the default socket is refused | on main (`scripts/run-unit-tests.ts:124-131`); the same question for the pipeline in the engine (§4.7) | — |

The private environment is made for the children a program starts. It is never set in a shell, a profile or a terminal of the user. One question has one answer for each process: which of the three values is private, and which is the user's own.

| Process or step | `TMAX_SOCKET` | `TMPDIR` | `HOME` | Why |
|---|---|---|---|---|
| 1. the gate step, which makes the three private paths of the run | the launcher's own | the launcher's own | the user's own | making paths changes no environment |
| 2. the grader process | private | private | the user's own | its sign-in lives in the real home folder |
| 3. a test file the grader starts through the wrapper | private | private | private | the wrapper gives all three to every child (Q14) |
| 4. a test file the grader starts in another way | private | private | the user's own | it inherits the real `HOME` of the grader. The contract tells the grader to use the wrapper (§4.3.3). That it can do otherwise is a limit of this design, stated here |
| 5. the coach process | private | private | the user's own | its sign-in lives in the real home folder; it starts no test |
| 6. the coder subprocess of mode A, which commits | private | private | the user's own | its sign-in and its git identity live there. A test it starts gets the three from the wrapper |
| 7. the full suite of the final checks, through the wrapper | private | private | private | the wrapper gives all three |
| 8. the sweep of the final checks, through the door | private | private | private | the launcher gives the three in the environment of the sweep |

The scratch worktree of a grade is a folder, not a process: it has no environment of its own. Rows 2 to 4 say what runs there.

#### 4.5.5 What the rules do not cover

A sweep typed by hand (`bin/tmax-use test`) and a benchmark typed by hand pass no door: they have no lock, no gate and no record. The design does not stop them (Q17). They are named here so that nobody reads more in the rules than they hold.

A full `bun test` typed by hand would be the same hole, and a larger one. It is proposed to close it, because the wrapper is the only door of the unit suite and Bun already runs a preload before every test file of every `bun test` of this repository (`bunfig.toml:7-8`: `preload = ["./test/fixtures/test-isolation-preload.ts"]`).

| Rule of the guard | What |
|---|---|
| What is a full run | a `bun test` that names no test file, or that names the files of a full run (the files the wrapper would take) |
| What the guard does | a full run that the wrapper did not start stops before the first test, with one line that says how to start it: through the wrapper |
| How it knows the wrapper | the wrapper names its own run in the environment of the children it starts, and the guard reads the record of the door, where the run of the wrapper is a start line without an end line. A variable of the environment alone is not enough: a tab can set one |
| What it does not stop | a person who changes the preload, or runs the suite as several runs of a few files each. It is a guard, not a wall |
| What is not established | how the preload reads the arguments of the run under Bun, and that it can read the record of the door. Step 1 (§5) shows both. If it cannot, this hole stays as it is today and is written here |

The guard comes with two changes in the same step, or it would stop the work of today: the two places where the pipeline starts `bun test` directly (`adws/adws-modules/tester.ts:386`, `:500`) start through the wrapper, and the wrapper names its run for its children.

#### 4.5.6 The record of the door

The record is one file for the machine. Lines are appended to it and never rewritten. Every door that contends for the port reads the same record: every door of every account, in every checkout and clone on the machine. Where the file lives is a question (Q5). Proposed: `/usr/local/var/tmax-heavy/record`, a fixed path outside every home and outside the folders the system cleans. It is not read through the variable `HOME`, which a test run makes private. The daemon sweep looks in `/tmp` by default (`src/server/sweep.ts:114`, `:205`), not there.

**The record is made once, by hand, and never by a door.** When the door is installed, a person makes the folder and the empty file, readable and writable by every account that will use the door. A door that finds the record missing, unreadable or not writable stops before it starts anything, and says which. It does not make the file: a record that was made new would be a clean one, and a clean record says that nothing runs.

A heavy run has two lines when all goes well, joined by an id that the door makes (its time and its pid). A start line can fail to be written: then the run does not start. An end line can fail to be written: then the start stays without an end (§4.5.2, steps 5 and 7).

| Line | What it holds | When it is written |
|---|---|---|
| `start` | the id; the time; the kind; the real path of the worktree; the run (`adw:<run-id>`, or `no run`); the pid of the door; the command it starts | before the heavy run starts (§4.5.2, step 5) |
| `end` | the id; the time; the exit code, or `recovered` | after the run ended (step 7), or by a person (below) |

The start line names no pid of the run, because the run does not exist when the line is written. It names the door and the command. The door puts the id into the environment of what it starts (`TMAX_HEAVY_RUN=<id>`), and a process gives its environment to what it starts, unless it clears it or changes it. That is how a later command finds what lives of a heavy run, with the limit that the next paragraph states.

**A start without an end is a lock that is held.** A door reads the record before it takes the port and again after it (steps 1 and 3). An id that has a start and no end stops every door: "busy", with the id and what its start line says. The program never decides that such a run is over, because a door that was killed may have left a child that runs still.

**Recovery belongs to a person, and the command checks first.** `bun scripts/heavy-lock.ts recover <id>` does these things in this order:

| Step | What it does | When it cannot |
|---|---|---|
| 1 | takes the port, as a door does, so that no other door or recovery acts meanwhile | the port is held: stop with "busy" and the holder's line |
| 2 | reads the record again | it cannot: stop, and release the port |
| 3 | looks for what lives of that heavy run: the pid of the door, and every process whose environment carries the id | one is alive: refuse, name it, and release the port. The listing cannot be made: refuse, say so, and release the port |
| 4 | asks for a text (who checked, and how) and appends an `end` line marked `recovered`, with the text | no text is given: append nothing. The line cannot be written: stop with "record error" |
| 5 | releases the port | — |

So a person who runs `recover` too early gets a refusal that names the process. A process of the run that was started with the id cleared from its environment is not seen at step 3; the command says so before it asks for the text. The person may then stop a process that runs still, as the standing rule allows: by its pid, after checking what it is. The program does not. After a restart of the machine every open id is recovered this way, one by one.

**The final-checks step** uses the record in this order:

1. It takes the door once, for both runs, and names the run. The wrapper asks the holder of the port and goes on without taking the door (§4.5.2).
2. While the door is held, the engine reads the record, before anything starts. A start line of a suite or a sweep is already there for the worktree of the run, with a time after the start of the run (its own, of an earlier attempt; or one of another): the run stops by rule, the door is released, and nothing starts.
3. The full suite runs once, and the sweep runs once. Each has its start line. The door appends an end line when each ends; step 4 does not accept a run that has none.
4. While the door is still held, the engine reads the record a second time. The port has kept every other door from starting a run in between. It looks for the two heavy runs it started, by their ids: one suite and one sweep, each with an end line. A missing one, or one without an end line, is no verdict. Any other start line of a suite or a sweep on the worktree of the run, with a time after the start of the run, stops the run by rule, whoever started it, and whether it named the run or not. Two lines are not enough to say "its own": the ids are what count.
5. It writes `final.json`: the ids of the two heavy runs, the counts, and the comparison with the known failures (Q11) as the list `new_failures`. It does so while it still holds the door. Then the door is released. The step from `final-checked` reads only `final.json`: `done` when the list is empty, `stopped-by-lead` otherwise.

The read of step 2 is what keeps a resumed run from running the suite a second time. The read of step 4 is what keeps a run from ending as `done` when another suite or sweep ran on its worktree while its own ran.

If the record cannot be read, or `final.json` cannot be written, the run does not reach `done`. It stops by rule and names the error, and the door is released.

What is left open: a sweep or a benchmark typed by hand is not in the record (§4.5.5). A full `bun test` typed by hand is not in the record until the guard of §4.5.5 works. A heavy run that starts after `done` is after the run.

What the lead does when the step stops a run because the record holds a suite or a sweep for the worktree, its own of an earlier attempt or one of another: read the line, and start a new run on the worktree. A run stopped by that rule is not resumed, so nothing runs a second time in it; the new run has its own final checks, once, at its end. For the other stops of the door (busy, load, no record, record error) the lead removes the cause and resumes with `resume --accept` (§4.9).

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
| `door` | the id of the heavy run in the record of the door, for a heavy run |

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

There are two exceptions, and neither is under `adws/`. One is the door of a heavy run (§4.5.2): tmax's test tooling, in TypeScript under `scripts/`, which decides for every caller, a tab or a pipeline, who waits, who runs, and what the record says. The engine only reads its answer and its record. The other is the guard of §4.5.5, which lives in the preload of Bun, a TypeScript file under `test/fixtures/`: it decides whether a full `bun test` starts or stops. The reason for both is the other decision of the user: tmax stays without PureScript, so the test tooling of tmax cannot call the engine. Whether that is right is a question (Q12).

#### 4.7.1 The line

| Part | Language | Place | What it holds |
|---|---|---|---|
| The engine | PureScript | `adws/engine/src/` | the state machine (§4.1); the validation of every result (§4.1.3); the reading of a verdict and of a coach document (§4.3.2); the class and matrix checks (§4.4); the rule of the door's answer and of its record (go on, or stop by rule with the reason: busy, load, a suite that ran in the middle); the record (the shape of a line, the chain, the fold on resume); the rule of the private environment (accept or refuse); the check of a task head and the count of its claims; the assembly of a prompt from its three parts (§4.3.3) |
| Compiled engine | JavaScript, committed | `adws/engine/dist/`, one file | what Bun runs. A plain checkout needs no PureScript toolchain |
| The launcher | TypeScript | `adws/loop.ts`, `adws-modules/loop-*.ts` | starts codex, claude, bun, tmux; may stop a process that it started, at a time limit (as the test stage does today: `adws/README.md:203`, ADR-0104), and nothing else; writes the raw files; computes a hash; calls git; calls the door for a heavy run; makes the private folders; makes the scratch worktree of a grade and removes it. After every result it gives the bytes to the engine and does what the engine says |
| The door of a heavy run, and the guard of `bun test` | TypeScript | `scripts/heavy-lock.ts` (new), called by `scripts/run-unit-tests.ts` and, as a command, by the launcher or a tab; and the guard in the preload (`test/fixtures/`, §4.5.5) | the lock (a port), the load gate and the record of heavy runs, with their numbers (§4.5); whether a full `bun test` starts or stops. Both are tmax's test tooling. They stay TypeScript because tmax stays without PureScript, and they import nothing from `adws/` |
| tmax | TypeScript and T-Lisp | `src/`, `bin/tmax`, `bin/tmaxclient`, `bin/tlisp`, `dist/`, `tmax-use/` | **not touched.** No dependency on PureScript, no import from `adws/` |
| The tests of the editor, the benchmarks | TypeScript, T-Lisp | `test/`, `bench/` | **not rewritten** |

A thin TypeScript launcher is needed, and here is why. A command must start when a tab types it; Bun runs TypeScript without a build step. The work of the launcher is processes: a start, a kill of a process group, a time limit, a terminal. The engine does none of that: its functions take bytes and return a state and a list of orders. That is what makes the engine testable without one process, and what makes "no verdict" a value of a type instead of a branch somebody remembered to write.

**The launcher decides nothing.** It does not branch on an exit code, on a signal or on an error of its own. Each of these is made into a result and given to the engine, and the engine says the state: a process that could not be started (`spawn-failed`, with the error), a process that ended (`exited`, with its code), a process that ended by a signal (`signaled`, with the signal), a process the launcher stopped because the time limit of an order had come (`timed-out`). The launcher does what an order says and nothing more. It never reads a grade, a finding or a class. The engine returns every path a step writes, in its orders; the launcher names none of them itself. What checks this is in §4.7.2. The alternatives are a question (Q1).

There is one case in which the launcher acts without the engine: the engine cannot be loaded (its file is missing or damaged). Then the launcher starts nothing, writes a fixed error into the folder of the run, and stops. When the engine loads again, that error is its first result.

#### 4.7.2 How the line is enforced

| Direction | Today | After | How it is enforced |
|---|---|---|---|
| engine → tmax | — | impossible | a PureScript module can import only PureScript modules: the compiler stops at anything else (RFC-040, §3: "The language boundary is the permission boundary") |
| launcher (`adws/**/*.ts`) → `src/` | 23 files import `src/utils/task-either.ts` (§3.1) | none | the boundary test |
| `src/` → `adws/` | nothing imports it | nothing imports it | the boundary test |
| the compiled engine → `src/` | — | impossible | the bundle imports only its own modules; the boundary test reads it like any other file |

**The boundary test** is one test file, `test/unit/judge-boundary.test.ts` (new). Its name does not start with `adw-`, so the wrapper runs it (`scripts/run-unit-tests.ts:215`) and CI runs it with `bun run test:unit` (`.github/workflows/ci.yml:70`). It reads every `.ts` file and every `.js` file under `adws/` (the committed bundle, `adws/engine/dist/index.js`, is one of them), and every `.ts` file under `src/`. In each, it finds every import of any form (`import`, `export … from`, `require`, `import(…)`); a re-export is an import in the text of the file. It resolves a relative path against the folder of the file. A dynamic import whose argument is not a plain string cannot be resolved, so the test counts it as a crossing. It fails when a file of one side imports a file of the other. The project has no import alias: no `tsconfig*.json` of this worktree has a `paths` entry. If one is added, the test must learn it, and the test says so in a comment.

A test, not a setting of the compiler. A type-check project with a root folder can refuse a file outside it, and an exclude line keeps a folder out of a project; but the exclude line forbids nothing that imports the folder, and I have not run the root-folder rule on this toolchain. The test is what the first review of this RFC asked for: one check, both directions, that fails the project when the line is crossed (§7, round 1).

**Two more checks hold "the launcher does not decide".** A test of imports cannot see whether TypeScript decides. The third review said so (§7, round 3). These two checks see the cases they are written for:

| Check | What it reads | What it rejects |
|---|---|---|
| the names | every `.ts` file under `adws/` that is not a test | the name of a result: the verdict file, the coach document, `events.jsonl`, `final.json`, `gate.json`, the record of the door. The engine returns each of these paths in an order (§4.7.1); a launcher that names one reads or writes a result by itself |
| the orders | the launcher, with an engine that is a fake and writes down every order it gives | anything the launcher starts, writes or stops that the fake did not order. And the two proofs that the launcher follows the engine and not the bytes: different bytes with one order give the same acts, and the same bytes with different orders give different acts. Every way a process can end is given to the check: an exit code, a signal, a start that failed, a time limit. Each must reach the fake engine as a result of its own, and what the launcher does next must be the order of the fake. The case of the engine that cannot be loaded is a check of its own |

The repository already tests its modules with injected functions (`adws/README.md:155`: "Modules import no `child_process` directly — they use injected `run` / `runRaw` / `runCapture` functions").

What no test proves: that a line of TypeScript holds no decision that nobody wrote a test for. That is held by the means of §4.7.4: a small launcher, one template, and a review that reads it.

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
| tests of the engine, and of the launcher | for every result type, every malformed shape of §4.1.3 is a test, and the fold of the record is tested against a removed line and a changed result. The launcher has the two checks of §4.7.2: the names, and the orders with a fake engine |
| the judge is not edited by the coder | the fix step refuses a commit that changes `adws/` when the run grades something else (§4.1.2). A run that grades `adws/` itself is graded by the lead, not by the loop |

### 4.8 Judge independence

| Rule | Today | After |
|---|---|---|
| the pipeline imports no tmax code | 23 files import `src/utils/task-either.ts` | none (§4.7.2) |
| the results import no tmax code | the verdict files are text | the engine that reads a verdict and the coach document is PureScript; it cannot reach `src/` |
| the grader probes from outside | the grader is a codex process with write access to the worktree it grades | a codex process in a scratch worktree of the commit, with the private environment. The worktree of the tab is not written (§4.3.1) |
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
| `resume <run> --accept "<reason>"` | after a stop by rule: records the decision of the lead, and the run goes on from the state before the step that stopped it (`ready` before the final checks, `gated` after a class stop, so that the next fix is taken). Not after a stop for a suite or a sweep that the record already holds for the worktree (§4.5.6) | `stopped-by-rule` |
| `stop <run> --reason "<text>"` | stops the run. A run stopped by the lead is not resumed; the lead starts a new run | any state that is not stopped and not `done` |
| `class join <run> <old> <new>` | joins two class ids; an event; the class check runs at once (§4.4) | `gated` or `stopped-by-rule` |
| `run <spec>` | mode A: the whole loop, with the coder subprocess (§4.2) | a new run |

`status` prints one line per step: the step, the time, the result file, its hash, the verdict. The lead reads steps, not grades (§1.3).

What a tab must still do by itself: write the task head, fix, commit. What it must no longer do: start codex, start the coach, count the rounds, remember the class, run the suite, wait for a quiet machine.

A tab may keep working in its worktree while a step runs. The grader and the coach read a scratch worktree of the commit (§4.3.1). The next grade needs a commit after the last graded head (§4.1.2). Nothing that is not committed is graded.

Heavy runs outside a run keep their own doors, not a command of the loop: the wrapper for a full suite, `scripts/heavy-lock.ts --kind … -- <command>` for the sweep and the benchmarks. The loop has no command that starts a suite or a sweep: the final-checks step is the only one (§4.1.2, rule 5).

---

## 5. The migration, in steps that keep today's work running

The order's suggested order was: the lock and the private environment; the grade and coach stages usable from a tab; the state machine; the port of the older stages; the per-tab scripts retired. One step is added at the front, because the rule of the door in step 1 and the stages of step 2 are PureScript: the toolchain and the boundary come first. One is corrected: the state machine is not a step after the stages; the stages of step 2 are built on it, or they would be built twice.

| Step | What is built | Who uses it first | How it is shown that nothing broke |
|---|---|---|---|
| 0. The toolchain and the boundary | the engine folder, `spago.yaml`, one module with one function, the committed bundle, the boundary test (`test/unit/judge-boundary.test.ts`), the fixed error of a launcher whose engine cannot be loaded | nobody | the bundle runs under Bun from a plain checkout (a copy of the checkout without the toolchain on its path); a launcher without its bundle starts nothing and writes the fixed error; `bun run typecheck` passes; the boundary test passes on the tree and fails on a scratch file of each side that imports the other; `test:adw` passes |
| 1. The door and the private environment | `scripts/heavy-lock.ts`: the lock on a port, the load gate, the record and `recover`; the record is made once by hand; the wrapper calls it, or goes on without the door when the holder names its session; a private `HOME` for every child of the wrapper; the guard in the preload of `bun test` (§4.5.5), and the two places of the pipeline that start `bun test` directly start through the wrapper; the rule of the environment in the engine | the rundown tab, for its next full suite | two wrappers started together: one runs, one waits and names the holder; a door killed while its run lives: every later door stops with "busy" until `recover` is run; a crash of the door between its port and its start line: the next door runs; the record has a start line before each heavy run and an end line after each run that ends well, and one file serves every account and every checkout on the machine; a door that finds the record missing stops; `recover` refuses while the door of the id or a process with the id in its environment is alive; the suite's event shows three private paths; the default socket file is the same before and after; the suite gives the same counts as the last run of main; a full `bun test` typed by hand stops with the line of the guard, and a single file runs |
| 2. The grade and coach stages as commands | the task head and its check; the two prompts built by the program; the verdict reader; the coach reader; the causes; the scratch worktree of a grade; `start`, `next`, `status` | the next issue a tab grades (one tab, one issue) | a run on a document: a verdict without `GRADE:` stops the run and names the step; a coach document without one finding stops the run; `git status` of the tab's worktree is the same before and after a grade; no scratch worktree is left; ten rounds on one issue give the same grades as the scripts of today on the same prompts |
| 3. The state machine and the record | the states and transitions of §4.1; the event log and its chain; resume by the fold; the class rule; the rule of the door's answer and of its record | the same tab | a removed verdict file makes resume ask for the grade again; a changed result is refused; a class in a third round stops the run; the final checks hold the door through both runs and read the record before them and after them; a line of a suite or a sweep since the start of the run stops the final checks before anything starts; a line that appears while its own runs are going stops the run after them |
| 4. The port of the older stages | plan, review, build, test and patch-review write into the one log and ask the engine before each transition; the test stage goes through the wrapper and the door; a gaps release is not exit 0 | the launcher (`adw-launch.ts`) | the pipeline tests of today (`test/unit/adw-pipeline.test.ts`, `adw-pipeline-loop.test.ts`, `adw-test.test.ts`, `adw-watchdog.test.ts`; `README.md:188-191`) pass on the ported stages; one run on a small spec gives the same artifacts |
| 5. The per-tab scripts are retired | nothing new. The scripts of §3.2 stay in their folders as records and are not used | every tab | no `GRADE` folder of a new run holds a script that starts codex |

Each step is an issue of its own and lands when it is graded (the standing rule). The full suite and the sweep of a step run once, at its end, through the door of step 1. From step 3 on, a step is graded in a run, and the final-checks step of the run is where they run.

**The answer-key pilot of RFC-040.** Its state today: the RFC is on the local branch `answer-key-pilot`, whose tip `2e8b682a` adds the document as the user wrote it; the rows are three untracked files in `tmax.wt-key/evals/` with 37 rows (`tlisp-conformance.json` 20, `rpc-scenario.json` 5, `file-ops.json` 12); there is no PureScript file and no `tmax-verify` on any local or remote branch. Nothing of it is blocked by this RFC and nothing of it is needed by it. Whether its verdict core and the engine of this RFC become one PureScript core, and whether `tmax-verify` becomes a step of the loop, are questions (Q9, Q10).

---

## 6. Risks, measures of done, questions, out of scope, not checked

### 6.1 Risks

| Risk | What it would cost | Answer in the design |
|---|---|---|
| a coach gives a new id to an old class | the class rule does not fire; the loop of #298 again, slower | the coach prompt lists the ids; `class join`, followed by the class check; the table is asked at two rounds, before the third |
| the record is deleted, or a door finds it missing | the open starts are gone, and a run may still be going | a door never makes the record: every door stops until a person has made it again and has looked for what runs (§4.5.6). The record is readable and writable by every account, so the accounts must trust each other |
| a person gets around the guard of `bun test` | a full suite runs with no door and no record | the guard is not a wall: §4.5.5 says what it does not stop, and the final checks cannot see it |
| another program has the port of the door | every heavy run stops with "busy, holder unknown" | the stop names the command that shows who has the port; the number is one constant. The program kills nothing it did not start |
| a door dies at its post, or the machine restarts | no heavy run starts until a person runs `recover` | the start line without an end stops every door (§4.5.2, step 1). The rule fails closed: never two runs; a false "busy" is the price |
| a person runs `recover` too early | two heavy runs | `recover` takes the port, then refuses while the pid of the door or a process with the id in its environment is alive, and names it (§4.5.6). A process started with the id cleared is not seen: the text of the recovery says how the person checked |
| a tab runs the suite in the middle of a run | the final checks stop the run by rule | the start line is in the record before the run; the final checks read the record while they hold the door; the lead starts a new run (§4.5.6) |
| a scratch worktree is left behind | disk, and one more line in `git worktree list` | the removal is an event; the next `status` names a scratch worktree that was not removed |
| what is committed is not what the tab tested | a verdict about a commit that differs from the working tree | the verdict names the commit; the tab is told that only what is committed is graded |
| the committed bundle differs from the source | the program that runs is not the program in the repository | Q2 |
| a test needs a file of the real home | it fails under a private `HOME` | shown at step 1 by one suite with and without; the wrapper copies `.gitconfig`, as the tab script does |
| a usage limit stops every round of a day | no progress, and no false pass | the run stops and names the reset time; the round is not counted |
| the engine is rewritten in TypeScript "for speed" | the decision of the user is lost one file at a time | the boundary test (§4.7.2) |
| ten rounds with a state machine are ten rounds still | a cap is a cap | the cap is a standing rule. The class rule is what the state machine adds: the third round of one class stops the run before the cap |

### 6.2 Measures of done

| Measure | Done when |
|---|---|
| no step without a result | for every transition of §4.1.2 there is a test in which the result is missing and one in which it is malformed, and each stops the run and names the step. For every step of the door that can fail (§4.5.2) there is a test of its named answer |
| no pass without a verdict | a raw output with no `GRADE:` line, with two, or with a grade outside 0 to 10 never produces `ready` |
| the coach runs in every round that is not at the bar | there is no way from `graded` to the next grade that does not pass through `coached` and the class check |
| resume is correct | the test of §4.1.4 |
| one heavy run | two wrappers started together: one runs, one waits and names the holder; no file holds the lock; a door killed during its run stops every later door on the machine, of every account and every checkout, until a person recovers; a door that finds the record missing starts nothing; `recover` refuses while a process of the id is alive |
| the launcher does not decide | the two checks of §4.7.2 fail on a launcher that names a result, and on one that acts without an order; every way a process can end reaches the engine as a result |
| the suite and the sweep once | a suite recorded on the worktree during a run: the final checks stop the run by rule before they start anything, and the run cannot end as `done`; a line that appears while its own runs are going stops the run after them; the final checks hold the door until `final.json` is written |
| a private environment | the record of every test run shows the three paths; the default socket file is unchanged after a hundred runs |
| the grader changes nothing of the tab | `git status` of the tab's worktree is the same before and after a grade, and no scratch worktree is left |
| the line of PureScript | the boundary test passes on the tree and fails on a file of each side that imports the other; the engine builds from a plain checkout |
| the scripts are gone from use | a new run has no script that starts codex |

### 6.3 Out of scope

- Any change to the editor: `src/`, the binary, the T-Lisp code.
- The tests of the editor and the benchmarks (not rewritten).
- The ledger of RFC-036: its document is not on main; its protocol is not changed here.
- The window policy and the daemon surface of RFC-047.
- A coder that is better at fixing. The pipeline makes the coder follow steps; it does not make it write better code.
- A full `bun test`, a sweep or a benchmark typed by hand (§4.5.5).

### 6.4 Questions for the user

None is answered. The letter marked "proposed" is the one the text above assumes. Each question has three options.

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

**Q5. Where does the record of the door live, and for whom does the rule hold?** (§4.5.2, §4.5.6. The lock itself has no file: Q18.)
- (a) (proposed) one file for the whole machine, in a fixed folder outside every home, made once by hand when the door is installed and readable and writable by every account that uses the door. Proposed place: `/usr/local/var/tmax-heavy/record`. Every account shares one lock, as the order says ("one heavy run on this machine at a time"). When the record is missing, no heavy run starts. The accounts must trust each other.
- (b) one account on one machine: one file in the home folder of the account, and a port for each account, so that the two have the same scope. Two accounts can each run one heavy run. That is narrower than the order.
- (c) one checkout: one file in the common git folder of the checkout, and a port for each checkout. Two checkouts can each run one heavy run. That is narrower still.

**Q6. What happens to the adw watchdog?**
- (a) (proposed) it stays off. Its five classes become a reading of the run record, for the alarm only. Nothing resumes a run by itself.
- (b) it is deleted when the port of step 4 is done.
- (c) it stays as it is.

**Q7. Which toolchain versions?**
- (a) (proposed) `purs 0.15.16` and `spago 1.0.4`, written as fixed versions in `adws/engine/package.json`, so that CI and this machine build the same.
- (b) whatever is installed on the machine.
- (c) the newest versions at the time of step 0.

**Q8. How are agents that write PureScript poorly handled?**
- (a) (proposed) the means of §4.7.4: a small engine, one template per result, rows as data, the tests of the engine and of the launcher, and a judge the coder does not edit.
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

**Q12. The door of a heavy run and the guard of `bun test` are TypeScript, outside the engine. Is that right?** (§4.7)
- (a) (proposed) yes. `scripts/heavy-lock.ts` is the door, and the guard is in the preload of Bun (`test/fixtures/`). The wrapper calls the door; the launcher and a tab call it as a command. The engine only reads its answer and its record.
- (b) the door is a PureScript module, and the wrapper imports its committed JavaScript. Then the test runner of tmax depends on a build of the pipeline.
- (c) the door lives in the pipeline only; the wrapper has none.

**Q13. Are the numbers of the door constants?** (§4.5.2, §4.5.3: the load under 6, a read every 20 seconds, at most 45 minutes, a wait of 5 seconds between two asks, 5 seconds for an answer, and the port.)
- (a) (proposed) constants, in one module.
- (b) a small file the user edits.
- (c) arguments of the command.

**Q14. Does the wrapper set a private `HOME`?** (§4.5.4)
- (a) (proposed) yes, for every child, also when the caller set one. The grader and the coder have the real `HOME`; a test they start must not inherit it.
- (b) only when the caller set none. A test the grader starts through the wrapper then keeps the real `HOME`.
- (c) no. Only the pipeline sets it, for the runs it starts.

**Q15. Where does the grader work?**
- (a) (proposed) in a scratch worktree of the commit, with write access, because it runs tests (§4.3.1). The worktree of the tab is not written.
- (b) in the worktree of the tab, with write access, as today; the head and the tracked files are compared after the grade. A change that is put back during the grade is not seen.
- (c) in the worktree of the tab, read-only; it starts no test.

**Q16. Is the event log of a run committed?**
- (a) committed under `agents/ledger/`, as the ledgers are.
- (b) (proposed) local only. The summary of the run goes into the comment of the issue.
- (c) local only, and nothing is summarized.

**Q17. Which of the ways around the door are closed?** (§4.5.5)
- (a) (proposed) a full `bun test` typed by hand is stopped by the guard in the preload, if step 1 shows that the preload can do it. The sweep and the benchmarks typed by hand stay outside the door and the record.
- (b) all three: the guard in the preload, and `bin/tmax-use test` and `bun run bench` call the door. That is a change under `tmax-use/` and `bench/`.
- (c) none. The limits of §4.5.5 stay as they are today.

**Q18. Which lock holds one heavy run at a time?** (§4.5.2)
- (a) (proposed) a port of the loopback address, held by the operating system, and the record of the door for a door that dies at its post. No lock file, nothing judged by age, nothing removed by a waiter, nothing killed by the program.
- (b) a lock file with the pid of the holder; a stale file is removed by the lead by hand, never by a waiter.
- (c) a lock file with a stale rule made by a waiter.

### 6.5 What I did not check

- The numbers of the machine incident (13:07, load 168, 322 MB): no file shows them.
- What the lead looked at during the six rounds (§1.3).
- The text codex prints when it refuses a prompt, and whether the usage-limit text is always the same: no log of a refusal exists in the four folders; the row of §4.3.2 is a proposal.
- That the installed spago builds a bundle from `spago.yaml` and `spago.lock` as §4.7.3 says: no PureScript file was compiled for this RFC (the order allows no implementation).
- Which port is free on this machine for the door (§4.5.2). No number is proposed.
- That two listeners cannot share a port under Bun, and that a listener ends with its process under Bun: not run.
- How often a door dies at its post on this machine, and so how many recoveries a week would cost (§4.5.6): not measured.
- How the preload reads the arguments of a `bun test` run under Bun, and that it can read the record of the door: the guard of §4.5.5 depends on both.
- That `/usr/local/var/tmax-heavy` can be made once on this machine and on any other machine that uses the door, and that no program of the system removes it.
- That the processes of the user can be listed with their environment on this machine, which `recover` needs to find what lives of a heavy run (§4.5.6): not run.
- Whether every process a heavy run starts keeps the id in its environment, or some test clears the environment of its children (§4.5.6): not read.
- That every test file runs in a scratch worktree without the built files (§4.3.1). One test file names `dist/tmax`, as text only (`test/unit/server-sweep.test.ts:54`); the others were not read for this.
- Whether a test of the editor needs a file of the real home folder: the suite was not run with a private `HOME` by me.
- The suite and the sweep: not run (the order allows no test run).
- What a tab other than these four has in its `GRADE` folder: four folders were read.
- The benchmark entry: `package.json:28` names `bench/bench.ts`; I did not read it.
- Whether the #380 landing comment on GitHub can be read without GitHub: I read it with `gh`; the RFC cites the three files of the repository that say the same.

---

## 7. Review record

Codex reviews this document against the code, with a reading plan it can finish. A coach document is written for every round below the bar, before the fix. The record is filled in as the rounds happen.

| Round | Grade | Coach document | Findings | The classes fixed after the round |
|---|---|---|---|---|
| 1 | 4/10 | `COACH-1.md` | 6; the grader checked 29 of the 52 claims of the plan (22 confirmed, 7 marked wrong) and did not check 23 | a decision about a lock applied to another file than the one read: the lock is now held by the operating system (§4.5.2). A second way to start the suite: the loop has no command for it, and the door keeps a record that the final checks read (§4.5.6). A round at the bar that skips the class check: a round has a class only through its coach (§4.4). A boundary without a check: the boundary test, both directions (§4.7.2). Two small errors of wording and of form (§1.4, Q14, Q15) |

| 2 | 5/10 | `COACH-2.md` | 7; the grader checked 29 of the 41 claims of the plan and did not check 12 | an edge that lets a step start from the wrong state: each step has one state it starts from (§4.1.2). A read made before all the events can be recorded: the final checks hold the door through both runs and read the record once (§4.5.6). A guarantee that depends on a lifetime that can end early: a start line without an end line is a lock that is held, and only a person recovers (§4.5.2, §4.5.6). A check that leaves out what it claims to cover: the boundary test reads the bundle too (§4.7.2). An operation whose failure has no result: every step of the door names its answer (§4.5.2). One line that must hold a fact from before and one from after: two lines per heavy run. A contract with an optional part: `<id> <verdict?> <spec-path>` (§2.1) |

| 3 | 5/10 | `COACH-3.md` | 5; the grader confirmed 25 of the 26 claims of the plan and marked 1 wrong (the live folder of #298 had gained a seventh verdict) | state whose scope is smaller than the rule it serves: the record has the scope of the lock, and the scope is a question (Q5). A fact required before it can exist: the start line names the door and the command, not a child (§4.5.6). A command that releases a protection before its precondition holds: `recover` takes the port and refuses while something of the id lives (§4.5.6). A rule given to a check that cannot see it: two checks for the launcher, and what no test proves (§4.7.2). An inventory written as current after it changed: every sentence about the live folder is dated (§1.1) |

| 4 | 7/10 | `COACH-4.md` | 4; the grader confirmed 16 of the 19 claims of the plan and marked 3 wrong (two of them by the wording of the plan) | a scope narrower than the rule it serves: the record is one file for the machine, made once by hand (§4.5.2, §4.5.6, Q5). A branch left without a rule: the launcher decides nothing; every way a process can end is a result for the engine (§4.7.1, §4.7.2). A sentence that promises more than the text holds (one undated bullet, "every process carries the id", "its own" two lines): each is now exact (§1.1, §4.5.2, §4.5.6). A count that does not match its rows: eight sequences, the means of §4.7.4. And one more way around the door is proposed to close: the guard in the preload of `bun test` (§4.5.5) |

| 5 | 8/10 | `COACH-5.md` | 2, one about the RFC and one about the wording of the plan; the grader confirmed 17 of the 18 claims | one question with two answers: the grader's `HOME` was private in one sentence and real in another. §4.5.4 now has one row per process for the three values, the wrapper gives every child a private home, and the contract sends the grader to the wrapper. Other members from the coach: the coach read a scratch worktree the grader had written in (it is put back to the commit first, §4.3.1); the state `coached` and the shape of the commit are exact for the first round and for a round at the bar (§4.1.1, §4.1.3) |

| 6 | 9/10 | — (the bar was reached; no coach was run) | 1; the grader confirmed the 16 claims of the plan | a rule with two answers: on a resume the final checks ran the suite and the sweep again before they read the record. They now read it before anything starts and again after both runs (§4.1.2, §4.1.4, §4.5.6) |
| 7 | 8/10 | `COACH-7.md` | 2; the grader confirmed 8 of the 9 claims of the plan and marked one wrong (a count of the plan that the RFC does not state) | a sentence about every run that holds for some only: a resumed run goes on from where it stopped, and only one that reaches the final checks reads the record there; the suite and the sweep run at most once in a run (§4.1.2, §4.1.4). From the coach: `resume --accept` says from which state the run goes on, and a run stopped by the lead is not resumed (§4.9) |
| 8 | 9/10 | — (the round is not below the bar) | 1, low; the grader confirmed the 10 claims of the plan and counted the rows itself | a promise that holds only when the write succeeds: an end line is promised only when it is written; a start without an end is a lock that is held (§4.1.2, rule 5) |
| 9 | 9/10 | — (the round is not below the bar) | 1, low; the grader confirmed 5 of the 6 claims of the plan and marked one wrong, which is the same finding | the same class as in round 8, in the new sentence and in step 3 of §4.5.6: a line is promised only as what the door appends, never as what must be there. From the author's own search for sentences of the class: the list of the steps `next` runs, and the sentence that said every heavy run passes a door (§4.2, §4.5) |
| 10 | 8/10 | — (the cap of ten rounds is reached; no coach was run) | 3, all low; the grader confirmed 6 of the 7 claims of the plan and marked one wrong, which is the first finding | the class of rounds 8 and 9, in three more places: "a heavy run has two lines" (§4.5.6), "a start without an end means that a door died" (§4.5.2), and the guard of §4.5.5 named as a second exception of §4.7. These three were fixed after round 10 and no round graded the fix |

The record gets one row per round. The full answers are in `CODEX/ANSWERS.md` of the worktree where the RFC was written; that folder is not committed.
