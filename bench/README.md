# bench/ — performance benchmark harness

Phase 0 of [RFC-019](../docs/rfcs/RFC-019-performance-audit.md). Provides
reproducible microbenchmarks for tmax's per-keystroke hot path so every
subsequent RFC-019 fix can show a real before/after number.

This harness **measures** the current code; it does **not** optimize anything.
Optimization is [CHORE-34](../docs/specs/CHORE-34-perf-phase1-buffer-fixes.md)
and the subsequent Tier 1b/2/3 CHOREs.

## Microbenchmarks

| Name | What it measures | Hot-path target |
|------|------------------|-----------------|
| `buffer` | `TextBufferImpl.insert` / `delete` throughput on a fixture | RFC-019 Tier 1.1–1.3 (incremental lines, offset cache, array clone) |
| `tlisp`  | `TLispInterpreterImpl.execute` evals/sec on a representative small command | RFC-019 Tier 2.3 (parse cache), Tier 2.6 (tokenizer regexes) |
| `e2e`    | End-to-end keystroke throughput through a live daemon over the JSON-RPC socket | Full keystroke path: RPC serialize → buffer edit → viewport re-tokenize → repaint |
| `minibuffer` | `command-completion-refresh` (the M-x candidate-build: `callable-command-details` enumerate + `filter` + `mapcar`) builds/sec | BUG-78 / SPEC-115 — the per-M-x candidate-build; the baseline per-session caching (#182) must beat. The Vertico render half is covered by `render`. |
| `render` | `captureFrame` (ANSI render: syntax spans + viewport + status line + tab bar + minibuffer + which-key) frames/sec | The per-keystroke repaint cost shared by Steep + TUI (~half the per-key cost) |
| `startup` | `startEditor()` wall time — loads every core `.tlisp` file + registers primitives | User-visible first-impression latency (measured once; size ignored) |
| `keynorm` | `editor.handleKey` in-process keys/sec (normalize + dispatch + edit, no socket) | The "dragging on every keystroke" cost, isolated from daemon overhead |

| `keys-modes` | `editor.handleKey` for 1,000 keys in-process in normal, insert, replace, visual and command-line mode (RFC-044 B1) | Key latency in any mode, before and after an interpreter change |
| `heavy-commands` | Enter with its hook, Tab with a snippet, the command completion build, `find-file-open` (RFC-044 B2) | The commands that run many T-Lisp forms |
| `sync-vs-async` | The same programs on the sync evaluator (`execute`) and on the async evaluator (`executeAsync`) (RFC-044 B3) | The cost of the promise-returning path against the recursive path |
| `tail-loop` | Memory kept at the end of a tail-recursive loop at 1,000 to 1,000,000 steps, and the live heap at its last step, on both evaluators (RFC-044 B6) | Do tail calls still run in constant space? |
| `deep-recursion` | Live memory at the deepest point of a non-tail recursion to a fixed depth, on both evaluators (RFC-044 B7) | Does deep recursion keep its frames? |
| `suite-time` | Wall time of one full run of `scripts/run-unit-tests.ts` (RFC-044 M6) | Does a change make the suite slow enough to hit its timeouts? |

The `e2e` microbenchmark is the most RFC-019-sensitive: it exercises the entire
per-key path and will move the most when Tier 1 buffer fixes land. The
isolated `buffer` and `tlisp` microbenchmarks exist to **attribute** that
movement to specific subsystems. The `minibuffer` / `render` / `startup` /
`keynorm` microbenchmarks (CHORE-84) close the attribution gap for the M-x
completion, render, startup, and per-key-dispatch surfaces — the paths most
relevant to the user-reported keystroke lag (BUG-78).

### Baselines (dev machine, CHORE-84)

Floors are sized to these baselines (~50–70% headroom for CI / cold-JIT
variance). The harness exits non-zero if any row exceeds its floor.

| Name | small | medium | large | Notes |
|------|-------|--------|-------|-------|
| `minibuffer` | ~1ms (N=50 cached, ~20µs/call — #238) | size-independent | size-independent | cached candidate-build (`command-completion-refresh`); the uncached build was ~280ms at BUG-78/#182 time, ~8ms post-#234 |
| `render` | ~150ms | ~90ms | ~220ms | N=500 frames, 80×24 |
| `startup` | ~1490ms | (measured once) | (measured once) | avg of 5 startEditor cycles |
| `keynorm` | ~6.6s (N=300, ~22ms/key) | ~7.7s | ~7.5s | the lag to eliminate |

`keynorm`'s ~22ms/key is well above the long-term sub-1ms target — the floor
is set at current reality and will FAIL-pass-forward as per-key work is removed.

## Running

```bash
bun run bench                  # all 7 microbenchmarks × 3 sizes
bun run bench:all              # same as above
bun run bench all medium       # all microbenchmarks, medium size only
bun run bench buffer medium    # single row
bun run bench minibuffer       # M-x candidate-table enumeration
bun run bench render large     # frame render path, large fixture
bun run bench startup          # startEditor() wall time (measured once)
bun run bench --help           # usage
```

The harness reuses `tmax-use/src/instance.ts` for daemon lifecycle (microbenchmark 3).
No `bin/tmax --stop` calls — the harness uses an isolated socket path and tears
down the daemon in a `finally` block.

On the development machine, run it with the private environment, because `e2e`
starts a daemon:

```bash
TMAX_SOCKET=$(mktemp -d)/s TMPDIR=$(mktemp -d) HOME=$(mktemp -d) bun run bench
```

`e2e` uses that `TMAX_SOCKET` when it is set. Without it, it makes a private
folder for its socket under the temp folder and removes it afterwards. It never
uses `/tmp/tmax-<uid>/`, the socket folder of the live editor.

A `TMAX_SOCKET` is accepted only when it is private (`bench/private-env.ts`),
judged on the path as the kernel resolves it, one component at a time (a link
is resolved before a later `..`, as in `src/core/socket-path.ts`): the folder
of the socket must exist and must not be `/tmp/tmax-<uid>/`,
`/tmp/tmax-demo/`, `/tmp/tmax-demo-editor/` or anything under them, however
the path is spelled (`/private/tmp/...`, a link, a link followed by `..`).
And nothing may exist at the socket path: a daemon launcher cleans a socket
path up when a launch fails, so a path that is already taken could belong to
another process. The same rule applies to the socket `suite-time` hands to
the suite.

## Output format

```
name       | size     | ops/sec      | bytes/op   | wall_ms    | floor_ms   | result
-----------|----------|--------------|------------|------------|------------|---------
buffer     | small    | 2.90k        | 22B        | 344.29     | 600.00     | PASS
```

One row per (microbenchmark, size). Columns:

- `name` — microbenchmark name.
- `size` — fixture size: `small`, `medium`, `large`.
- `ops/sec` — measured throughput.
- `bytes/op` — **estimated** per-op cost (input/response size). **Not** a heap
  allocation measurement. Real heap measurement would require a Bun-compatible
  allocator hook; out of scope for this chore.
- `wall_ms` — total wall time of the measured iterations (excluding warmup).
- `floor_ms` — regression ceiling for this (microbenchmark, size).
- `result` — `PASS` if `wall_ms <= floor_ms`, else `FAIL`.

The runner exits non-zero if any row fails its floor.

## Floor concept (regression detection)

Each (microbenchmark, size) has a **floor** — the maximum acceptable wall time.
The floor is set to the dev-machine baseline measured when the floor was
committed, rounded up ~20–40% to absorb CI / first-load-JIT variance.

A regression (Tier 1 fix reverted, a slow regex introduced, etc.) shows up as
`wall_ms > floor_ms` → `FAIL` → non-zero exit. CI gates on the exit code.

### Updating floors after an intentional optimization

When an RFC-019 fix raises throughput, the old floor becomes loose. To
re-baseline:

1. Run `bun run bench` on a quiet dev machine (no other CPU activity).
2. Note the new `wall_ms` for each row.
3. Edit the `FLOORS_MS` constant in the corresponding `bench/micro-*.ts`:
   set each entry to the new `wall_ms` × ~1.2–1.4 (keep ~20–40% margin).
4. Commit `bench/micro-*.ts` with a message like
   `chore(bench): raise floor after RFC-019 Tier 1.2 (offset cache)`.
5. **Do not** loosen a floor without a corresponding optimization PR — that
   hides real regressions.

## RFC-044: result files and the limit check

The seven microbenchmarks above compare one run with a fixed floor. RFC-044
needs more: a comparison between two commits on one machine, with raw samples,
a median and a 95th percentile, and a limit per measurement. That is what
`record` and `check` do.

```bash
# 1. On the commit BEFORE a change: take the baseline.
TMAX_SOCKET=$(mktemp -d)/s TMPDIR=$(mktemp -d) HOME=$(mktemp -d) \
  bun run bench record --baseline            # every benchmark; the suite time runs last
bun run bench record --baseline sync-vs-async # or only some, by name

# 2. Commit the result files (bench/results/*-baseline-<commit>.json).

# 3. On the commit AFTER the change: record again, without --baseline (it
#    writes <benchmark>-<commit>.json), commit, then compare the newest result
#    of each benchmark with its baseline:
bun run bench check

# To check a number by hand without writing a result file (same sampling rule):
bun run bench measure sync-vs-async
```

`check` prints one table row per benchmark row with the baseline median (p95),
the newest median (p95), the change, the limit of RFC-044 §7 and a verdict.
It compares the newest result that is not a baseline with the newest result
named "baseline". While a benchmark has only a baseline, there is nothing to
compare and `check` says so.

| Benchmark | Limit (RFC-044 §7) | What is compared |
|---|---|---|
| `keys-modes` (B1) | At most 5% slower | median wall time of 1,000 keys, per mode |
| `heavy-commands` (B2) | At most 5% slower | median wall time per row |
| `startup` (B4) | At most 5% slower | median wall time of one `startEditor` |
| `tail-loop` (B6) | Retained memory does not grow with the number of steps | per evaluator: median `retained_adjusted_bytes` at 1,000,000 steps minus at 1,000 steps, at most 1 MiB; judged only when the control readings of every row spread less than that |
| `suite-time` (M6) | At most 10% slower | median wall time of a run; only records of the same suite (same number of tests) are compared |
| all others | none in RFC-044 §7 | the change is printed, verdict `NO LIMIT` |

The 1 MiB of the tail-loop limit turns "does not grow" into a check: over a
thousandfold increase of the steps it is about one byte per step, while one
promise or closure kept per step costs tens of bytes, that is tens of MiB.
Both end points (1,000 and 1,000,000 steps) must be in both records.

**A limit is judged only on evidence that can carry it.** RFC-044 §6 compares
two commits on one machine. So a row gets PASS or FAIL only when the two
records come from different commits, the same machine and Bun version, and
the same work, and when every sample is there and finite. "The same work" is
read from the workload identity of the row (`workload`): the benchmark's
name, a version, and a digest of what the row really runs (the keys, the
program, the evaluator, the observation points, the command). A record
without an identity, or with another one, is NOT COMPARABLE, in benchmarks
without a limit too. Otherwise the verdict says what is missing, and the
exit code of `bench check` says which kind it was:

| Verdict | Meaning | Exit code |
|---|---|---|
| `PASS`, `FAIL` | The limit is met or broken | 0 / 1 |
| `NOT RUN` | The row's workload did not run, or the row is missing, in the newest result | 1 |
| `NO BASELINE` | The baseline has no number for the row | 2 |
| `TOO FEW SAMPLES` | A side has fewer than 3 warm-up runs or fewer than 5 samples, so the limit is not judged | 2 |
| `NOT COMPARABLE` | Same commit, another machine or Bun, another work (identity, operation count, or suite facts), incomplete or non-finite samples, control readings that spread as much as the limit | 2 |
| `NO LIMIT` | §7 sets no limit for the benchmark; the change is shown only | 0 |

Exit code 0 means every limited row passed and nothing was left unjudged.
The baseline suite-time file has one sample, by the order, so `bench check`
reports `TOO FEW SAMPLES` for it: one observation cannot carry a 10% limit.

`bench check` also holds that baseline against the suite of the checkout it
runs in (#408, the user's decision of 2026-11-30): the suite's identity is a
digest of the test files, so on a branch that added or changed one test file
the baseline is another suite's. There `bench check` says so under
`suite-time baseline: FAIL — …`, does not compare it, and exits 1: record a
new suite-time baseline (`bun run bench record --baseline suite-time`, which
takes the suite once) on that branch. A baseline is in order when it is
what the recorder writes, field by field (the recorder builds its row from
one description, `SUITE_RECORD` in `bench/suite-time.ts`, and the check holds
a record to it): the suite benchmark, one row, one wall-time metric in ms
with as many samples as measured runs, the eight notes of the run, an
operation count that is the number of tests — and the counts the recorder
takes: the suite once (the order's baseline), or recorded under the sampling
rule of §6 — three warm-up runs and five measured runs, or more, each count
given alone. The order's baseline can only
be `TOO FEW SAMPLES` against a later record; one recorded under §6 is judged.
This question is asked here, where the benchmarks run on demand, and not in
the unit suite — no branch that adds a test could land green otherwise.
Rows that the baseline has and the newest result lacks are printed too.

The tests of the benchmarks are not part of the unit suite either (the
user's decision of 2026-11-30, #408): they are `bench/tests/`, run on
demand with `bun run test:bench`.

**Load is recorded, and it is not nothing.** When either record of a
comparison says `loadAbove2: true`, `bench check` prints how many comparisons
that is. Those timing differences are not a controlled comparison: §6 asks
for nothing else running. Every baseline file in `bench/results/` was taken
with a load average above 2 (6 to 16, from other work on the machine). The
baselines are therefore provisional: the shapes (which mode is slowest, the
sync-against-async ratios, the memory readings) hold, and the absolute times
are those of a loaded machine.

By the decision of the user of 2026-11-30 (RFC-044 section 7), the limits
gate a fix after a later measurement; they do not gate the landing of the
runtime change.

Before a PASS or FAIL on a timing limit is relied on, do this: take both
sides (the baseline and the record after the change) on the same quiet
machine, with the same harness and the debugger off, each with its load
average at the start and at the end; keep every raw sample; and do not use a
run taken under load for the decision. A difference between a run taken
under load and the baseline is not evidence of a regression or of a bad
baseline: it is not a comparison.

### The rule for the numbers (RFC-044 §6)

- **Warm-up, then samples.** `record` calls each workload 3 times without
  recording, then 5 times. The raw samples, the median and the 95th percentile
  (nearest rank, so with 5 samples the largest) are in the result file.
  `bench check` judges a limit only when both records have at least 3 warm-up
  runs and at least 5 samples.
- **The environment is in every file**: commit, date, machine (platform, CPU
  model, CPU count, memory), Bun version, and the load average at the start and
  at the end. When either load average is above 2, the file says
  `loadAbove2: true`: the machine was busy and the numbers are less exact.
- **The debugger state is read, not assumed.** RFC-043 phase 1 is the error
  report: when a command fails with an error T-Lisp did not handle, the hook
  `debugger-on-error` opens a buffer named `*Backtrace:<owner>*`. It has no
  switch. RFC-044 groups 1 and 2 want the debugger out of the way, so every
  file says what was the case (`debugger`): `phase1` is `editor` when that
  report is in the measured editors, `interpreter` when only interpreters
  ran, `not observed` for the suite; `reportsOpened` is the number of reports
  that opened while the samples ran. A benchmark in which a report opened
  fails and writes no file: its numbers would be those of a path with the
  report in the way.
- **One file per benchmark and commit**: `<benchmark>-<commit>.json`, and
  `<benchmark>-baseline-<commit>.json` for a baseline. `record` refuses to
  write when `src/`, `bench/`, `scripts/`, `tmax-use/` or `package.json` have
  uncommitted changes, so the commit in the name is the code that was measured,
  and it never overwrites a result file.
- **`suite-time` runs once by default.** A run takes about 13 minutes, and the
  baseline order says to take it once, so `bench record suite-time` makes one
  run: its file says `warmupRuns: 0` and `measuredRuns: 1`. It is one
  observation, not a sample set under §6, and `bench check` reports `TOO FEW
  SAMPLES` for it. A suite-time record that can be judged needs
  `--warmup=3 --runs=5` on both commits (eight runs, about 100 minutes each
  time). Every measured run must reach its summary line and must be the same
  work (same number of tests and files, same pass, fail and exit counts);
  otherwise the row says which run differed and has no samples. The row has
  run also when tests fail: the pass and fail counts are in its notes, and
  `ops` is the number of tests. Two suite-time records are the same work only
  when the tests, files, pass, fail and exit counts are equal and the suite
  identity is equal: a digest of the paths and the contents of the test files
  the wrapper runs. A change that adds or edits a unit test makes the suite
  another suite, and the time is then NOT COMPARABLE, not slower or faster.

### What the older seven record, and how they are checked

Each row of every benchmark carries `ops` (the operations one sample
times), `workload` (its identity, see above) and `notes.workload` (what the
work is, in words). The older seven: `buffer` 1,000 insert/delete pairs,
`tlisp` 10,000 evaluations, `e2e` 200 keys, `minibuffer` 50 cached refreshes,
`render` 500 frames, `startup` 5 `startEditor` cycles (the row is their
average), `keynorm` 300 keys.

After the timed part, each one checks untimed that the work was done, and a
failed check is an error of the benchmark, not a slow sample:

| Benchmark | Check after the timed part |
|---|---|
| `buffer`, `tlisp` | every operation answers without an error (in the benchmark since they were written) |
| `e2e` | the buffer of the daemon is longer than the file by exactly the typed characters, and the daemon opened no error report |
| `keynorm` | the cursor is where it was: j k l h cancel out |
| `render` | the frame is a screen of lines and shows the first line of the buffer |
| `startup` | the started editor lists the core command `find-file`, is in normal mode, and has no error report open |

Every benchmark that runs an editor is also asked at the end whether an
error report (`*Backtrace:` buffer) opened while it ran (see the debugger
state above).

`minibuffer` runs its cached refresh on the editor's own command path
(`executeCommandAsync`, the async evaluator), as M-x does, and reads the
cache afterwards: it must be at the registry's generation and list
`find-file`.

### What the new benchmarks measure

- **`keys-modes`** (B1). One started editor, the small fixture, the cursor on a
  line in the middle. The keys that enter a mode are pressed before the timer.
  Each mode then gets 1,000 keys: 250 cycles of four keys, and every cycle
  gives the editor state back (cursor, the line under it, the number of lines,
  the command line). The state is read after every cycle and must equal the
  state after the first cycle, so the buffer does not grow and the thousandth
  key costs what the first cost. The mode is read after every key.
  - normal and visual: `j k l h` (the `keynorm` keys).
  - insert: `a s`, then two Backspaces.
  - replace: `a`, Backspace (it steps back and does not delete in replace
    mode), `s`, Backspace. The same two characters are overwritten by every
    cycle.
  - command-line: `w a` typed, then erased. Enter runs the command and leaves
    the mode, so it is not in the cycle.
- **`heavy-commands`** (B2). Each row is a fixed number of operations per
  sample, each timed on its own. The preparation before an operation and the
  check after it are untimed, and an operation that did not do its work fails
  the sample.
  - `enter-hook`: 200 times (type `x`, Enter) in a Markdown list item. After
    each Enter: a new line below, it is `- `, and the cursor stands after the
    bullet.
  - `tab-snippet`: 200 times the Tab that expands a snippet, with one snippet
    for the `fundamental` mode in the private HOME. Every operation starts
    from the same state, prepared untimed: a fresh buffer, insert mode and
    the snippet key typed. Only the Tab is timed, and it is checked that it
    expanded the snippet. **On this commit it does not**:
    `snippet-try-expand` calls `word-before-cursor`, which does not exist in
    `src/`; the insert handler swallows the error and falls through to
    `insert-tab`. The row is probed once at run time before anything is timed,
    and then has no samples and says so: timing that Tab would not be "Tab
    with a snippet". The unit test runs the row with a stand-in for
    `word-before-cursor` defined on the interpreter, so the measuring path is
    known to work; the row starts to measure as soon as the expansion works.
  - `completion-build`: 50 times the real uncached build. Before each call,
    untimed, the cache is invalidated (the cached generation is set to -1 in
    the completion module, through a builtin the benchmark defines). The call
    is `(command-completion-refresh)` on the editor's own command path
    (`executeCommandAsync`, the async evaluator), as M-x runs it. After each
    call, untimed: it answered, the table was rebuilt (the cached generation
    is the registry's again), and `find-file` is among the candidates.
    (`minibuffer` times the cached path.)
  - `open-file`: 20 times `(find-file-open path)` on the medium fixture, the
    command behind `:e` and `SPC f f`, on the editor's own command path
    (`executeCommandAsync`). After every open the current buffer is `path`
    and its first line is the first line of the file.
- **`sync-vs-async`** (B3). Five rows on one interpreter, 10,000 steps each:
  `arithmetic` (a `while` loop), `tail-loop`, `mapcar` and `filter` over a
  10,000-element list, and `small-calls` (a tail-recursive loop that calls
  another function once per step). Each sample runs the program on `execute`
  and then on `executeAsync`, taking turns going first from one run to the
  next, so that "ran second" is not always the same evaluator. Both get the
  same source, so they share one
  parsed program from the interpreter's parse cache; a run that parses again
  fails the benchmark. Every number stays finite (the arithmetic loop keeps
  its value below a million with `mod`), so "equal" cannot be two Infinities.
  Every result is checked twice before its time becomes a sample: against
  `expectedResult`, the same computation written in TypeScript, and against
  the other evaluator's value. The metrics are `sync_ms`, `async_ms` and
  `async_over_sync`, the ratio of each sample pair.
- **`tail-loop`** (B6). `(bench-tail n 0)` at 1,000, 10,000, 100,000 and
  1,000,000 steps, on each evaluator, each sample on a fresh interpreter. It
  must return `n`. The readings:
  - `retained_bytes`: the heap kept at the end of the run. `heapUsed` after
    the run and a collection, minus `heapUsed` before. The limit of §7 is
    about this number.
  - `live_at_last_step_bytes`: the live heap when the loop is at its last
    step. On the sync evaluator it is within a few KiB of nothing at every
    size. On the async evaluator it is not: about 2.5 KB per step stay live
    until the loop unwinds (about 2.4 GB at a million steps), although the
    stack does not grow. The limit of §7 ("does not grow") speaks of the
    memory kept at the end, which passes; this column is in the record
    because it is a cost of the async evaluator that no limit of §7 names.
  - `heap_after_bytes` (minus `heap_before_bytes`): the raw reading when the
    run has returned, before the final collection. It says what the last
    collection accounted, no more: the order of magnitude of the garbage
    the loop produced.
- **`deep-recursion`** (B7). `(bench-deep 5000)`, a non-tail recursion to the
  fixed depth 5,000, on each evaluator. It must return 5,000 × 5,001 / 2.
  The reading that matters is `live_at_deepest_bytes`: the live heap when
  the recursion has entered its last frame. That is what 5,000 frames keep.
  `live_after_return_bytes` is the same reading after the top call returned,
  and `notes.liveByDepth` gives the medians at about five depths on the way
  down (1,000 to 5,000 frames on the stack).

How the heap is read: `process.memoryUsage().heapUsed` is not a live
number. It changes when the collector accounts the heap, so after a large
run it can stay the same through many megabytes of new objects (measured:
10,001 readings in one recursion, all equal to the reading before it, while
the recursion held 3 MB). So every observation is made by one builtin the
benchmark defines, in two steps: one synchronous collection of the whole
heap (`Bun.gc(true)`), then the reading. It says the LIVE heap at that
point, with the garbage gone; the garbage itself is not read.
`bench-heap-mark` is called by the T-Lisp program where it wants an
observation; `bench-heap-frame` is told the depth of each frame and observes
at every `step`-th frame and at the last one. Nothing can be sampled from
outside while the program runs: both evaluators hold the only thread.
`process.resourceUsage().maxRSS` is the peak of the whole process since it
started, so it cannot be attributed to one sample.

Every sample of both benchmarks is a pair: the run, and a control (the same
evaluator, a fresh interpreter, the same reading, and no work: a zero-step
call, a recursion of depth 0), taking turns going first. A reading minus the
reading before the run still moves with what the JIT built and threw away
and with what an earlier sample left (measured: up to 1 MB, in both
directions, on a heap of 100 MB), and the control shows that drift. The
`*_adjusted_bytes` columns are the run's reading minus its control's:

| Column | The run's reading | Minus the control's |
|---|---|---|
| `retained_adjusted_bytes` | `retained_bytes` | `control_retained_bytes` |
| `live_at_last_step_adjusted_bytes` | `live_at_last_step_bytes` | `control_live_at_last_step_bytes` |
| `live_at_deepest_adjusted_bytes` | `live_at_deepest_bytes` | `control_live_at_top_bytes` |

The growth limit of §7 is judged on `retained_adjusted_bytes`. The
adjustment does not isolate everything that moves a heap: when the control
readings of a tail-loop row spread as much as the limit (1 MiB), `bench
check` reports NOT COMPARABLE with the spread instead of a verdict.

`wall_ms` is the whole run, the collections included; `program_ms` is the
run without the time the observations spent collecting.

The depth is fixed at 5,000 with a margin: in the probe before the first
baseline, both evaluators threw a `RangeError` (a stack overflow, not an
`Either`) at depth 10,000 and ran at 9,000. The depth of the overflow
depends on the free JS stack, so it is an observation, not a limit.

## Determinism

The harness is deterministic across runs on the same machine (±~5%):

- **Fixed edit pattern.** Microbenchmark 1 cycles through line indices via
  `i % lineCount`; there is no randomness.
- **Fixed command.** Microbenchmark 2 evaluates the same T-Lisp form on every
  iteration.
- **Fixed keystroke sequence.** Microbenchmark 3 builds its key sequence from a
  deterministic algorithm (cursor moves + occasional insert/escape cycle).
- **Warmup skipped.** Each microbenchmark runs `WARMUP=50` unmeasured iterations
  before starting the timer, so JIT cost is amortized before measurement.
- **No GC tricks.** No `gc()` calls; minor GC pauses are part of the
  measurement (this is realistic for the production keystroke path).

Cross-machine numbers will differ — that's expected. The floors are sized for
the dev machine where the baseline was taken; faster CI boxes will pass with
margin to spare, slower ones may need re-baselining.

## Fixtures

Three deterministic ASCII fixtures live in `bench/fixtures/`:

| File | Lines | Bytes/line | Total |
|------|------:|-----------:|------:|
| `small.txt`  |    500 | ~43 |  ~21 KB |
| `medium.txt` |  5,000 | ~43 | ~215 KB |
| `large.txt`  | 10,000 | ~103 |  ~1 MB |

Each line is `Line <zero-padded-index> <filler>\n` — plain ASCII, no escapes,
no non-ASCII, fixed-width. Generated by `bench/fixtures/generate.ts`
(idempotent: re-running the generator is a no-op once files exist at the target
line count).

To regenerate (e.g. to change sizes): edit `SPECS` in
`bench/fixtures/generate.ts`, delete the fixtures, and re-run
`bun run bench/fixtures/generate.ts`.

## Initial baselines (dev machine, this chore)

Measured on the development machine during CHORE-33, with the placeholder
floors removed. Subsequent CHOREs should re-measure and compare.

| Microbenchmark | Size   | ops/sec | wall_ms | Notes |
|----------------|--------|--------:|--------:|-------|
| buffer         | small  |  ~2.9k  |   ~344  | Each insert/delete triggers full `toString()` + `splitLines()` over the buffer. |
| buffer         | medium |   ~195  | ~5,130  | Quadratic growth — 10× lines → 15× wall time. |
| buffer         | large  |    ~40  |~25,070  | Confirms RFC-019 Tier 1 motivation. |
| tlisp          | small  |  ~28k   |   ~358  | First-load JIT cost; subsequent sizes are faster. |
| tlisp          | medium |  ~77k   |   ~130  | |
| tlisp          | large  | ~112k   |    ~89  | Same workload; size is ignored. |
| e2e            | small  |   ~83   | ~2,400  | Each keypress opens a fresh socket (~12ms round-trip). |
| e2e            | medium |   ~39   | ~5,140  | Slower per-key as fixture grows — viewport re-tokenize cost. |
| e2e            | large  |    ~6.5 |~30,800  | Strong candidate for Tier 1 attention. |

These baselines are the floors (rounded up ~20–40%) baked into
`bench/micro-*.ts`.

## Layout

```
bench/
├── README.md                  # this file
├── bench.ts                   # runner entry point
├── output.ts                  # BenchResult type + format/summarize/assertFloor helpers
├── micro-buffer.ts            # Microbenchmark 1: buffer edit throughput
├── micro-tlisp.ts             # Microbenchmark 2: T-Lisp eval throughput
├── micro-e2e.ts               # Microbenchmark 3: end-to-end daemon keystroke throughput
├── micro-keymodes.ts          # RFC-044 B1: keys in every mode
├── micro-heavy.ts             # RFC-044 B2: heavy commands
├── micro-syncasync.ts         # RFC-044 B3: the same program on the sync and the async evaluator
├── micro-memory.ts            # RFC-044 B6 and B7: tail loop and deep recursion memory
├── suite-time.ts              # RFC-044 M6: wall time of one full unit-suite run
├── record.ts                  # `bench record` and `bench check`
├── results.ts                 # sampling rule, result files
├── check.ts                   # the limits of RFC-044 §7 and what must hold before one is judged
├── private-env.ts             # the private-socket guard
├── completion-helpers.ts      # two builtins that reach the completion cache (benchmarks only)
├── results/                   # RFC-044 result files, one per benchmark and commit
└── fixtures/
    ├── generate.ts            # idempotent fixture generator
    ├── small.txt              # ~21 KB, 500 lines (generated)
    ├── medium.txt             # ~215 KB, 5,000 lines (generated)
    └── large.txt              # ~1 MB, 10,000 lines (generated)
```

## Why no external benchmarking library

tmax is zero-dependencies by project principle (see `AGENTS.md` /
`CLAUDE.md` — Project Overview). Adding `mitata` / `tinybench` would violate
that for no measurable benefit at this layer. `Bun.nanoseconds()` plus
hand-rolled formatting is sufficient — and keeps the harness consistent with
the rest of the codebase.
