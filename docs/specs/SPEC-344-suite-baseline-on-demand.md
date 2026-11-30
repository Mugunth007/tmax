# SPEC-344 — The suite-time baseline is checked where the benchmarks run, not in the unit suite (#408)

## Goal

`test/unit/bench-rfc044.test.ts` held the row "the baseline of the order
(one run, 4,665 tests) is TOO FEW SAMPLES against a matching record with
enough samples, and nothing else". Part of it compared the recorded
suite-time baseline's workload with the identity of the suite of the
checkout — a digest of the paths and the contents of `test/unit/*.test.ts`.
So on every branch that adds or changes one test file the row was red,
and it passed again on a clean main: no such branch could land green.
Measured on 2026-11-30 while landing #387.

## Decision of the user (2026-11-30, through the lead)

The row that compares the suite time with a recorded baseline goes OUT OF
THE UNIT SUITE and lives with the benchmarks, which run on demand.

**Completed in the evening by a second decision of the user: THE WHOLE FILE
OUT.** Every row of `bench-rfc044.test.ts` leaves the unit suite for the
bench side, to run on demand: the file is `bench/tests/bench-rfc044.test.ts`
and `bun run test:bench` runs it. It was taken as the rule stands (the unit
suite takes a digest of its own test files, so one row of it could still be
held to the content of another) and it ends the grading loop of this issue.
The three shapes of a result file that the grader named in round 3 — a
suite-time baseline that is not JSON stops `bench check` before its named
failure; a metric that is not an object, or has no samples, throws in the
check; a record whose median and 95th percentile are not those of its
samples is judged — are not fixed here: they are issue #410 and wait with
the benchmarks. This issue lands by the decision of the user and not by a
grade of nine (the grades of its three rounds: 8, 8, 5).

## Rule

1. The unit suite holds no row of the benchmarks: the file
   `bench-rfc044.test.ts` is not under `test/unit/` and is not run by
   `bun run test:unit`; `bun run test:bench` runs it on demand. (The first
   decision moved one row and left the others; the second moved the file.)
2. The question is asked by `bun run bench check` (RFC-044 §7), on
   demand: it holds the suite-time baseline under `bench/results/`
   against the identity of the suite of the checkout, and says so when
   the test files changed since the record — with what to do: record a
   new suite-time baseline.
3. The question itself is a function of a record and an identity given
   as arguments (`checkSuiteBaseline` in `bench/check.ts`; over a results
   folder: `checkSuiteBaselineOf` in `bench/record.ts`). Its rows in the
   unit file give both as arguments and read no test file of the
   checkout.

## Completion criteria

- [x] A branch that added or changed one test file passes the unit file —
      met as decided in the evening: the file is not part of the unit
      suite (`bun run test:unit` lists 387 files, the bench file not among
      them); `bun run test:bench` runs its 91 rows on demand.
- [ ] `bun run bench check` on such a branch names the suite-time
      baseline as not the same work as the suite of the checkout, says
      what to do, and exits 1.
- [ ] With the recorded suite's identity the baseline is in order, and
      a matching record with enough samples is `TOO FEW SAMPLES` against
      it — as the old row held.
- [ ] The check accepts every record the recorder can write for the suite
      — the order's (no warm-up run, one measured run), one under the
      sampling rule of RFC-044 §6, one with raised counts, each count
      given alone — and names every other (a count between, samples that
      are not the measured runs, an operation count that is not the tests
      run, a row that did not run). A record that is not in order, or
      another suite's, is not compared.
- [ ] Seen to fail first: on main with one test file changed, the unit
      file is red on the old row.
- [ ] Typecheck passes for the four projects.
- [ ] Full unit suite once on the final code: the failures are exactly the
      known set of #345 (16 tests). No `tmax-use` run: by the decision of
      the user, nothing under `src/` or `test/` that the sweep covers
      changed (the file left `test/unit/` and the sweep runs `tmax-use/`).
      Ticked in the landing comment with the numbers.

## How the criteria changed (round 2)

The fourth criterion first said "a baseline the order did not take (other
counts, another operation count) is named", carrying the exact counts of
the old row. The coach of round 1 showed that this would refuse a baseline
the recorder writes under RFC-044 §6 (three warm-up runs, five measured
runs): the recorder, not the old row, says which records are valid. The
criterion was rewritten to that in round 2. The user's decision (that row
out of the unit suite, into the benchmarks on demand) is not touched by
it.

In round 3 the fourth criterion was read whole, after the grader showed a
record with a renamed metric or a second row compared as in order: the check
takes the shape it accepts from the recorder itself, field by field — the
recorder builds its row from one description (`SUITE_RECORD` in
`bench/suite-time.ts`) and the check holds a record to it.

## What the second decision changed

The rows of rounds 1 to 3 that gave the record and the identity as
arguments are now in `bench/tests/bench-rfc044.test.ts`; they changed only
in their path. A fourth round had been written for the three shapes above
(one door where a result file is read, `loadRecord`); it was not graded and
is not on the branch — it belongs to #410.
