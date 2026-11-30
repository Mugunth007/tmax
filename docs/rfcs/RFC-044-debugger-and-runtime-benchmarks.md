# RFC-044: Benchmarks for the debugger and for the interpreter change under it

**Status:** Accepted. The limits are approved (2026-11-29). The benchmarks of groups 1 and 2 and M6 are built in `bench/` (`bench record`, `bench check`, `bench measure`), and one record of measurements is under `bench/results/`, taken under load (section 11). Groups 3 and 4 and B8 are built with the debugger phases that add their features. This document lands on main by the decision of the user of 2026-11-30, and not by the grade of its review (section 11).

**Decisions of the user:**

2026-11-29:

1. The limits of §7 are approved as proposed.
2. The base of the debugger is design A of RFC-043: the async evaluator. The benchmarks of this RFC are its before-numbers.

2026-11-30:

3. The numbers recorded so far were taken under load. They are a record and not a gate. The benchmarks are measured again on a quiet machine.
4. The limits of §7 gate a fix after a later measurement. They do not gate the landing of the runtime change.

**Related:** [RFC-043](RFC-043-tlisp-debugger.md) (the T-Lisp debugger; section 12 compares the designs A and C1), `bench/` (the existing suite: `bench.ts` and seven microbenchmarks), `docs/learnings.md` (the per-key latency history)

---

## 1. Problem

Two decisions depend on numbers that nobody has.

1. **The base of the debugger.** RFC-043 section 12 compares two designs. In **A**, every T-Lisp form on the key path returns a promise. In **C1**, the interpreter becomes an explicit stack machine. Codex recommends A, and says it will not approve A without measured performance. The only measurement of C1 is a proof on a small subset, which ran 2 to 2.4 times slower than a recursive evaluator. That does not predict tmax.
2. **The debugger itself.** RFC-043 sets no limit for how fast the debugger must open, step or continue.

The repo has a benchmark suite with seven benchmarks. None of them measures what these decisions need:

| Existing benchmark | What it measures | Why it does not answer the question |
|---|---|---|
| `keynorm` | Normal-mode keys, in-process | Only normal mode. Insert, replace, visual and command-line keys are not measured |
| `e2e` | Keys through a real daemon and client | Mixes the client into the number |
| `tlisp` | The sync evaluator | The async path is not measured, and the two are never compared |
| `buffer`, `minibuffer`, `render`, `startup` | One editor path each | Not on the paths that change |

## 2. Goals

- Give the decision between A and C1 real numbers from tmax, on this codebase.
- Detect a slowdown caused by the interpreter change before it lands.
- Detect a slowdown in the editor while the debugger is not in use.
- Give the debugger limits that can be checked for each phase.

## 3. Non-goals

- A public leaderboard or a comparison with other editors.
- Benchmarks of the TypeScript primitives that do not call T-Lisp.
- Exact prediction of a user's experience. A benchmark measures a path, not a session.

## 4. What must be measured before the A or C1 decision

Codex named these measurements in both of its reviews. They are listed here as the set that the decision needs.

| # | Measurement | The question it answers |
|---|---|---|
| M1 | The same parsed program on the sync evaluator and on the async evaluator | How much does one promise-returning path cost against the recursive path, with nothing else in the way? |
| M2 | A real key press before and after a conversion, in every mode | What does a user pay in each mode? |
| M3 | Representative T-Lisp-heavy commands: Enter with its hook, Tab with a snippet, completion, opening a file, building a Fikra thread list | Which commands that run many forms get slower, and by how much? |
| M4 | Memory of a long tail recursion and of a deep non-tail recursion | Do tail calls still run in constant space? Does deep recursion keep its frames? |
| M5 | Timer and socket responsiveness during a long computation | Does the event loop get control back while T-Lisp runs? |
| M6 | Full test suite time, and the slowest test groups | Does the change make the suite slow enough to hit its timeouts? |

**How the decision uses them.** M1 gives the cost of A's unit of work in tmax. The proof of C1 gave the cost of C1's unit of work on a subset. The two numbers are not the same measurement, so they are not compared directly. They answer two questions:

- If M1 shows that A's cost per form is small, and M2 and M6 stay inside the limits of §7 after a conversion, A is confirmed.
- If M1 shows a large cost, C1 is built as a second proof, on the same subset as M1's programs, and the two are compared on the same workloads.

## 5. The benchmarks

### 5.1 Group 1: speed of the editor with the debugger off

Each benchmark compares the commit before the change with the commit after it.

| ID | Benchmark | What it does |
|---|---|---|
| B1 | Keys in every mode | Press 1,000 keys in-process in normal, insert, replace, visual and command-line mode. It extends `keynorm`, which covers normal mode only |
| B2 | Heavy commands | Time Enter with its hook, Tab with a snippet, the completion build, opening a file and building a Fikra thread list |
| B3 | Sync against async | Run the same parsed programs on both evaluators: arithmetic, a loop, list work and function calls (this is M1) |
| B4 | Startup | Load every core module and activate the modes (the existing `startup`) |
| B5 | Editor end to end | Keys through a real daemon and client (the existing `e2e`) |

### 5.2 Group 2: memory

| ID | Benchmark | What it does |
|---|---|---|
| B6 | Tail loop | Run a tail-recursive loop of one million steps and record the memory kept at the end |
| B7 | Deep recursion | Run a non-tail recursion to a fixed depth and record the peak memory |
| B8 | Pause memory | Pause, continue, repeat, and record the memory kept after each round (runs with phase 2) |

### 5.3 Group 3: the debugger itself

Each one runs with the phase that adds the feature.

| ID | Benchmark | What it does |
|---|---|---|
| B9 | Open the stack buffer | From an error to the buffer on screen |
| B10 | Continue | From the Continue key to the program running again |
| B11 | Step | One step into, with the screen redrawn |
| B12 | Type code at a pause | One expression evaluated in the frame under the cursor |
| B13 | Stack buffer for a deep stack | Open the buffer for 1,000 frames and for 100,000 frames |
| B14 | Value display | Print a list of 100,000 elements and a deeply nested structure in the short form |
| B15 | Breakpoint not hit | A function with a breakpoint that is not reached, and one with a condition that is false 1,000 times |

### 5.4 Group 4: other work during a pause

Each one runs with phase 2, and checks requirement R9 of RFC-043.

| ID | Benchmark | What it does |
|---|---|---|
| B16 | Timer during a pause | Pause one program and check that a timer in another frame fires on time |
| B17 | Keys in a second frame | Pause in frame A, press keys in frame B |
| B18 | Long computation and input | Run a long loop and press a key while it runs (this is M5) |
| B19 | Daemon answers during a pause | Send a status request while a program is paused |

## 6. How the numbers are made trustworthy

- **Two commits, one machine.** Every comparison is between the commit before a change and the commit after it, on the same machine.
- **Warm-up, then samples.** At least three warm-up runs, then at least five measured runs. Report the median and the 95th percentile, and keep the raw samples.
- **Nothing else running.** Record the load average with each result. This machine often carries a load of 5 or more from other tabs, and a result taken under that load is marked as such.
- **Record the environment.** Machine, Bun version, commit, and whether the debugger is on or off. The state is read, not assumed: every result file says whether the error report of RFC-043 phase 1 was in the measured editors and how many reports opened while the samples ran.
- **Keep the results in the repository.** One file per benchmark under `bench/results/`, so a later run can be compared with an earlier one.
- **Set the limits first.** The limits in §7 are fixed before the change is built.
- **The debugger is off** for groups 1 and 2. Phase 1 of RFC-043 is the error report, and it has no switch: it acts when a command fails with an error T-Lisp did not handle. A benchmark in which a report opened did not measure a path with the debugger out of the way, and its record is refused.

## 7. Limits

Approved as proposed by the user on 2026-11-29. A limit is fixed before the change is built; `bench check` judges a record against its baseline under these limits and says why it does not judge when the evidence cannot carry a verdict.

By the decision of the user of 2026-11-30, these limits gate a fix after a later measurement, not the landing of the runtime change. The runtime change of design A can land while a measurement under these limits is still open. A limit that is missed in a later measurement (one taken on a quiet machine) is a defect to fix, not a reason to hold the landing.

| Measurement | Limit |
|---|---|
| Key latency in any mode (B1) | At most 5% slower than before the change |
| Heavy commands (B2) | At most 5% slower |
| Startup (B4) | At most 5% slower |
| Memory of the tail loop (B6) | Does not grow with the number of steps |
| Full suite time (M6) | At most 10% slower |
| Open the stack buffer (B9) | Under 100 ms |
| Step, continue, type code (B10 to B12) | Under 50 ms each |
| Stack buffer for 100,000 frames (B13) | Under 200 ms, with folding |
| Value display (B14) | Under 100 ms |
| Breakpoint not hit (B15) | At most 5% slower |
| Timer during a pause (B16) | Fires within its interval plus 50 ms |

The 5% limit for keys was the part of the proposal that was most in question when the limits were written. The recorded key time was about 22 to 25 ms then, and the long-term target in `bench/micro-keynorm.ts` is under 1 ms. The user approved it with the others.

## 8. When each group runs

| Time | What runs |
|---|---|
| Before any change | Groups 1 and 2, to take the baseline. B3 is its own benchmark now (`sync-vs-async`); it runs the same programs on both evaluators. The first record was taken under load (section 11); the baseline is taken again on a quiet machine |
| With the interpreter change, and after it lands | Groups 1 and 2 again, against the baseline. By the decision of 2026-11-30 a missed limit does not stop the landing: it gates the fix after that measurement |
| With each debugger phase | Group 3, for the features of that phase |
| With phase 2 | Group 4 and B8 |

## 9. What this does not cover

- **A benchmark measures a path, not a session.** A benchmark can pass and a user can still see a delay that comes from several paths together.
- **One machine gives numbers for one machine.** The mekkapi box can run the same suite for a second data point.
- **The `e2e` benchmark starts a real daemon.** It must use a private socket, a private temp folder and a private home, like every test command on the development machine.
- **The C1 proof is not a tmax benchmark.** A decision for C1 needs a second proof on the same workloads as B3.

## 10. Decomposition

| # | Piece | Depends on |
|---|---|---|
| 1 | B3: sync against async on the same programs | none. This is the first number the decision needs |
| 2 | B1: keys in every mode | none |
| 3 | B2, B4, B5: commands, startup, end to end | the bench runner |
| 4 | B6, B7: memory | none |
| 5 | B18, and the suite time (M6) | none |
| 6 | The results folder, the environment record and the limit check in the bench runner | pieces 1 to 5 |
| 7 | Group 3 and B8 | debugger phase 1 and phase 2 |
| 8 | Group 4 | debugger phase 2 |

Pieces 1 to 6 are the benchmarks that the decision between A and C1 needs. They come first.

## 11. State of the work and of the review

Written on 2026-11-30, when this document landed.

**What is built.** Pieces 1 to 6 of section 10, in `bench/`: `keys-modes` (B1), `heavy-commands` (B2), `sync-vs-async` (B3), `tail-loop` (B6), `deep-recursion` (B7) and `suite-time` (M6), with the seven older benchmarks under the same rule (operation counts, a workload identity per row, a check after the timed part). `bench/README.md` says what each one measures and how to read it. Three things differ from section 5, and the order for the build named them:

- B2 has four commands, not five: Enter with its hook, Tab with a snippet, the completion build and opening a file. Building a Fikra thread list is not built.
- One row of B2 does not run: Tab with a snippet. `snippet-try-expand` calls `word-before-cursor`, which does not exist in `src/`. The row says so in its record and starts to measure when the expansion works.
- B7 reads the live memory at the deepest point (after a collection there), not a continuous peak. `process.memoryUsage().heapUsed` is not a live number: on a large heap it can stay the same while a recursion allocates. B6 reads the memory kept at the end, and also the live memory at the last step of the loop.

**The record of the measurements.** `bench/results/` holds one baseline file per benchmark: twelve from the night of 2026-11-30 (02:29 to 02:42), recorded at `d95c665f` of the branch, and the suite time from the same morning (02:54), recorded at `2c24c774`. Those two commits are commits of the branch before its last rebase, so they are not on main. The code under `src/` that was measured is that of main at `2667461b`, and main has not changed `src/` since. Every file says `loadAbove2: true`.

These numbers were taken under load, on a machine with other test runs: the 1-minute load average was between 6 and 17 while the twelve were recorded, and 5.9 when the suite started. They are a record and not a gate: no limit of section 7 is judged on them, and `bench check` does not judge a record against itself. They are measured again on a quiet machine (a 1-minute load under 2 and no other test run), by the decision of the user of 2026-11-30. Until that is done, the absolute times are those of a loaded machine. What the record shows that does not depend on the load:

| Reading | Sync evaluator | Async evaluator |
|---|---|---|
| Time for the same program (median of the ratio, async over sync) | arithmetic 2.3, tail loop 3.4, mapcar 1.1, filter 0.8, small calls 7.6 | |
| Memory kept at the end of a tail-recursive loop | within 40 KiB of nothing at every size | within 40 KiB of nothing at every size |
| Live memory at the last step of that loop | within 8 KiB of nothing at every size | about 2.5 KB per step: 2.48 GB at a million steps |
| Live memory at the deepest point of a recursion of depth 5,000 | 4.4 MB | 19.5 MB |

The suite run: 6,350 tests across 387 files, 683.8 s, 19 failures. Sixteen are the known failures of #345. Three are not from this branch: #374 fails between local midnight and 08:00 (the test takes the date in UTC and the command in local time), and #290 and #368 pass on their own.

**The state of the review.** The work was graded by codex, with a coach between the grader and each fix. Five rounds were held:

| Round | Grade | What the coach named |
|---|---|---|
| 1 | 4/10 | A limit check that could not say "not judged"; timings not tied to the state they claim |
| 2 | 6/10 | Warm-ups and sample counts not enforced at the verdict; the suite time outside the sampling rule |
| 3 | 5/10 | `record` without `--baseline` wrote baseline-named files; the socket guard compared strings; the older benchmarks had no operation counts |
| 4 | 6/10 | Rows not identified by their work; completion and file-open timed on the sync path; no control for the memory limit |
| 5 | no grade | The grader waited for a quiet machine under the owner's rule, did not get one, and ran nothing |

No round reached 9. The fixes of the four graded rounds are in the branch, each with its tests. The findings that the fixes of round 4 closed (the workload identity, the editor's command path, the control for the memory readings) have not been graded. This document and the code land by the decision of the user of 2026-11-30, and not by the grade.

## 12. Sources

- `bench/README.md`, `bench/bench.ts` and the seven microbenchmarks in `bench/`.
- Codex, review of RFC-043 section 8 question 6, part 3 (the measurements it names): `tmax.wt-rfc043/REVIEW/codex-question6-review.md`.
- Codex, trampoline review, part 4 and 5 (the proof and its limits): `tmax.wt-rfc043/REVIEW/codex-trampoline-review.md`.
- RFC-043 section 12.7 (the proof's numbers).
