/**
 * @file bench-rfc044.test.ts
 * @description The tests of the RFC-044 benchmarks (BENCH ORDER "TESTS"), run on
 * demand: `bun run test:bench`.
 *
 * This file is not part of the unit suite. By the decision of the user
 * (2026-11-30, #408) every row of it left `test/unit/` for the bench side:
 * the suite-time baseline is held against the suite of the checkout here,
 * and a recorded baseline can never make a branch that adds a test red.
 *
 * Each benchmark module runs once with its smallest size and the result is
 * checked for its shape: the rows, the raw samples, the median and the 95th
 * percentile. Beyond the shape, each benchmark's check that the work it
 * timed did what its row says is exercised: once on the real work, and once
 * on work that does not (a hook that does not run, a key cycle that loses or
 * gains text), which must fail the sample.
 *
 * The two that start a process (`e2e`, `suite-time`) are not run here; the
 * pure pieces around them are: the sampling rule, the result file name, the
 * eligibility rules and the limit check of RFC-044 §7, the arguments of
 * `record` and `measure`, the private-socket guard, reading a suite run.
 *
 * Absolute timings and memory numbers are not asserted: they belong in the
 * result files under bench/results/, not in a unit test.
 */

import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import type { Editor } from "../../src/editor/editor.ts";
import { Either } from "../../src/utils/task-either.ts";
import { createString } from "../../src/tlisp/values.ts";
import { debuggerObservation, editorCount, makeStartedEditor, isolateHome } from "../../bench/editor-harness.ts";
import {
  candidateNames,
  enterHook,
  installSnippet,
  runHeavyBench,
  tabSnippetRow,
} from "../../bench/micro-heavy.ts";
import { pressKeys, runKeymodesBench, type ModeCase } from "../../bench/micro-keymodes.ts";
import {
  CONTROL_SPREAD_LIMIT_BYTES,
  DEEP_METRICS,
  TAIL_METRICS,
  deepObservations,
  liveReadings,
  observationStep,
  observedDepths,
  runDeepRecursionBench,
  runTailLoopBench,
  spread,
  sumTo,
} from "../../bench/micro-memory.ts";
import {
  expectedResult,
  numbersEqual,
  numbersOf,
  runSyncAsyncBench,
  tlispEqual,
} from "../../bench/micro-syncasync.ts";
import { runE2EBench, N as E2E_N } from "../../bench/micro-e2e.ts";
import { checkFrame } from "../../bench/micro-render.ts";
import { checkStartedEditor } from "../../bench/micro-startup.ts";
import { completionCacheGeneration, completionCandidates, defineCompletionHelpers } from "../../bench/completion-helpers.ts";
import { liveSocketFolders, requirePrivateSocket, resolvedPath, socketProblem } from "../../bench/private-env.ts";
import { checkAll, checkSuiteBaselineOf, debuggerStateOf, isRecordable, measureOne, parseRunArgs, RECORDABLE } from "../../bench/record.ts";
import { parseSuiteResult, runSuiteOnce, sampleSuite, suiteIdentity, SUITE_RECORD, suiteNote, suiteWorkload, type SuiteRun } from "../../bench/suite-time.ts";
import {
  compareRecords,
  countVerdicts,
  formatCheck,
  isFailure,
  isUnjudged,
  LIMITS,
  checkSuiteBaseline,
  sampleProblems,
  TAIL_LOOP_GROWTH_LIMIT_BYTES,
  type CheckRow,
  type Verdict,
} from "../../bench/check.ts";
import {
  assertNewFile,
  DEFAULT_MEASURED_RUNS,
  RESULTS_DIR,
  DEFAULT_WARMUP_RUNS,
  listResultFiles,
  median,
  readRecord,
  metricOf,
  percentile95,
  resolveRecords,
  resultFileName,
  sample,
  summarize,
  workloadId,
  type BenchRecord,
  type BenchRow,
  type NoteValue,
  type MachineInfo,
  type Metric,
} from "../../bench/results.ts";

function isFiniteNumber(n: unknown): boolean {
  return typeof n === "number" && Number.isFinite(n);
}

function wall(row: BenchRow): Metric {
  const m = metricOf(row, "wall_ms");
  if (!m) throw new Error(`row ${row.name} has no wall_ms metric`);
  return m;
}

/** Every sample of every metric is a finite number, and there are `count` of them. */
function expectSamples(rows: readonly BenchRow[], metrics: readonly string[], count: number): void {
  for (const r of rows) {
    expect(r.ran).toBe(true);
    expect(r.metrics.map((m) => m.metric)).toEqual([...metrics]);
    for (const m of r.metrics) {
      expect(m.samples).toHaveLength(count);
      for (const s of m.samples) expect(isFiniteNumber(s)).toBe(true);
      expect(m.median).toBe(median([...m.samples].sort((a, b) => a - b)));
    }
  }
}

describe("RFC-044 §6 — the sampling rule", () => {
  test("the defaults are at least 3 warm-up runs and at least 5 measured runs", () => {
    expect(DEFAULT_WARMUP_RUNS).toBeGreaterThanOrEqual(3);
    expect(DEFAULT_MEASURED_RUNS).toBeGreaterThanOrEqual(5);
  });

  test("sample calls the workload warmup + runs times and keeps only the measured values", async () => {
    let calls = 0;
    const m = await sample(() => { calls += 1; return calls * 10; }, { warmup: 3, runs: 5 });
    expect(calls).toBe(8);
    expect(m.samples).toEqual([40, 50, 60, 70, 80]);
    expect(m.metric).toBe("wall_ms");
  });

  test("sample rejects a count below the rule", async () => {
    await expect(sample(() => 1, { warmup: -1 })).rejects.toThrow();
    await expect(sample(() => 1, { runs: 0 })).rejects.toThrow();
  });

  test("median and the 95th percentile", () => {
    expect(median([1])).toBe(1);
    expect(median([1, 2])).toBe(1.5);
    expect(median([1, 2, 3, 4])).toBe(2.5);
    // Nearest rank: with 5 samples the 95th percentile is the largest, with 20 it is the 19th.
    expect(percentile95([1, 2, 3, 4, 5])).toBe(5);
    expect(percentile95(Array.from({ length: 20 }, (_, i) => i + 1))).toBe(19);
    expect(percentile95([7])).toBe(7);
  });

  test("summarize keeps every raw sample unrounded and reports median and p95", () => {
    const m = summarize("wall_ms", "ms", [3.3333, 1.1111, 2.2222, 2.2222, 5.5555]);
    expect(m.samples).toEqual([3.3333, 1.1111, 2.2222, 2.2222, 5.5555]);
    expect(m.median).toBe(2.2222);
    expect(m.p95).toBe(5.5555);
    expect(() => summarize("x", "ms", [])).toThrow();
    expect(() => summarize("x", "ms", [1, Number.NaN])).toThrow();
  });

  test("the baseline files carry the word in their name", () => {
    expect(resultFileName("keys-modes", "abc1234", true)).toBe("keys-modes-baseline-abc1234.json");
    expect(resultFileName("keys-modes", "abc1234", false)).toBe("keys-modes-abc1234.json");
  });

  test("a result file is never overwritten", () => {
    const dir = mkdtempSync(join(tmpdir(), "tmax-bench-rfc044-test-"));
    const file = join(dir, "buffer-baseline-abc1234.json");
    try {
      expect(() => assertNewFile(file)).not.toThrow();
      writeFileSync(file, "{}");
      expect(() => assertNewFile(file)).toThrow("not overwritten");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("the arguments of record and measure", () => {
  const usage = "USAGE";

  test("record without --baseline writes an ordinary result; with it, a baseline; measure refuses it", () => {
    // An ordinary record is the file a later `bench check` compares with the baseline.
    expect(parseRunArgs(["buffer"], "record", usage)).toEqual({ names: ["buffer"], counts: {}, baseline: false });
    expect(parseRunArgs([], "record", usage)).toEqual({ names: [], counts: {}, baseline: false });
    expect(parseRunArgs(["--baseline", "buffer"], "record", usage)).toEqual({ names: ["buffer"], counts: {}, baseline: true });
    expect(parseRunArgs(["tlisp"], "measure", usage)).toEqual({ names: ["tlisp"], counts: {}, baseline: false });
    expect(parseRunArgs(["--baseline"], "measure", usage)).toContain("--baseline is an option of `bench record`");
  });

  test("counts may be raised and not lowered; unknown options and names are refused", () => {
    expect(parseRunArgs(["--warmup=5", "--runs=10", "tlisp"], "record", usage)).toEqual({ names: ["tlisp"], counts: { warmup: 5, runs: 10 }, baseline: false });
    expect(parseRunArgs(["--warmup=2"], "record", usage)).toContain("at least 3");
    expect(parseRunArgs(["--runs=4"], "record", usage)).toContain("at least 5");
    expect(parseRunArgs(["--nope"], "record", usage)).toContain("unknown option");
    expect(parseRunArgs(["nope"], "record", usage)).toContain(`unknown benchmark "nope"`);
  });

  test("measure writes nothing under bench/results/", async () => {
    const count = () => (existsSync(RESULTS_DIR) ? readdirSync(RESULTS_DIR).sort() : []);
    const before = count();
    const { lines } = await measureOne("tlisp", 1, 1);
    expect(lines[0]).toContain("measured, not written");
    expect(lines.some((l) => l.includes("execute"))).toBe(true);
    expect(count()).toEqual(before);
  });
});

describe("an ordinary record is compared with the baseline, in an isolated results folder", () => {
  function write(dir: string, name: string, commit: string, median: number): void {
    const rec = { ...record("startup", { "start-editor": median }), commit };
    writeFileSync(join(dir, name), JSON.stringify(rec));
  }

  test("a baseline alone is not compared with itself; an ordinary record after it is", () => {
    const dir = mkdtempSync(join(tmpdir(), "tmax-bench-rfc044-test-"));
    try {
      write(dir, resultFileName("startup", "1111111", true), "1111111", 100);
      const only = checkAll(dir);
      expect(only.failed).toBe(0);
      expect(only.unjudged).toBe(1);
      expect(only.lines.join("\n")).toContain("only a baseline result");
      // No table row: nothing was compared.
      expect(only.lines.some((l) => l.includes(" | "))).toBe(false);

      write(dir, resultFileName("startup", "2222222", false), "2222222", 108);
      const compared = checkAll(dir);
      expect(compared.failed).toBe(1);
      expect(compared.unjudged).toBe(0);
      const table = compared.lines.find((l) => l.startsWith("benchmark"));
      expect(table).toBeDefined();
      expect(table).toMatch(/^startup\s+\| start-editor\s+\| 100\.0 ms[^|]*\| 108\.0 ms[^|]*\| 8\.0%\s+\| FAIL\s+at most 5% slower/m);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// ── RFC-044 §7 — the limit check ──────────────────────────────────────────

const MACHINE: MachineInfo = { platform: "test", arch: "test", cpu: "test", logicalCpus: 1, memoryBytes: 1 };

/** A record of `wall_ms` rows. `samples` is the list of raw samples of every row. */
function record(
  benchmark: string,
  medians: Record<string, number>,
  opts: {
    commit?: string; ran?: Record<string, boolean>; measuredRuns?: number; warmups?: number;
    ops?: Record<string, number>; machine?: Partial<MachineInfo>; bun?: string;
    /** The workload identity per row. Default: one identity per benchmark and row, the same in every record. */
    workloads?: Record<string, string | undefined>;
  } = {},
): BenchRecord {
  const samples = Array.from({ length: opts.measuredRuns ?? DEFAULT_MEASURED_RUNS }, () => 1);
  return {
    schema: 1,
    benchmark,
    commit: opts.commit ?? "abc1234",
    date: "2026-11-28T00:00:00.000Z",
    machine: { ...MACHINE, ...opts.machine },
    bunVersion: opts.bun ?? "0.0.0",
    loadAverage: [0, 0, 0],
    loadAverageAtStart: [0, 0, 0],
    loadAbove2: false,
    debugger: { phase1: "editor", reportsOpened: 0 },
    warmupRuns: opts.warmups ?? DEFAULT_WARMUP_RUNS,
    measuredRuns: opts.measuredRuns ?? DEFAULT_MEASURED_RUNS,
    rows: Object.entries(medians).map(([name, value]) => ({
      name,
      workload: (opts.workloads && name in opts.workloads ? opts.workloads[name] : `${benchmark}:${name}:v1`) as string,
      ran: opts.ran?.[name] ?? true,
      ops: opts.ops?.[name] ?? 1000,
      metrics: [summarize("wall_ms", "ms", samples.map(() => value))],
    })),
  };
}

const BASE = "1111111";
const NEW = "2222222";

function verdicts(newest: BenchRecord, baseline: BenchRecord): Record<string, Verdict> {
  return Object.fromEntries(compareRecords(newest, baseline).map((r) => [r.row, r.verdict]));
}

/** The same record with one row's metrics replaced. */
function withRowMetrics(rec: BenchRecord, row: number, metrics: readonly Metric[]): BenchRecord {
  return { ...rec, rows: rec.rows.map((r, i) => (i === row ? { ...r, metrics } : r)) };
}

function timeRecord(benchmark: string, medians: Record<string, number>, commit: string, opts: Parameters<typeof record>[2] = {}): BenchRecord {
  return record(benchmark, medians, { ...opts, commit });
}

/** The facts of a suite run, as `sampleSuite` writes them into the row's notes. */
function suiteFacts(tests: number, fail: number, files = 346): Record<string, number> {
  return { tests, files, pass: tests - fail, fail, exitCode: 1 };
}

/** A suite-time record of the given median, with its facts. */
function suiteRecord(median: number, commit: string, notes: Record<string, number> = suiteFacts(4665, 21)): BenchRecord {
  const rec = timeRecord("suite-time", { "unit-suite": median }, commit);
  return { ...rec, rows: [{ ...rec.rows[0]!, ops: notes.tests ?? 1, notes }] };
}

describe("RFC-044 §7 — the limits", () => {
  test("a key latency at most 5% slower passes, above it fails", () => {
    const base = timeRecord("keys-modes", { normal: 100, insert: 100 }, BASE);
    expect(verdicts(timeRecord("keys-modes", { normal: 105, insert: 106 }, NEW), base)).toEqual({ normal: "PASS", insert: "FAIL" });
  });

  test("the heavy commands and the startup have the 5% limit", () => {
    expect(verdicts(timeRecord("heavy-commands", { "enter-hook": 105 }, NEW), timeRecord("heavy-commands", { "enter-hook": 100 }, BASE)))
      .toEqual({ "enter-hook": "PASS" });
    expect(verdicts(timeRecord("startup", { "start-editor": 106 }, NEW), timeRecord("startup", { "start-editor": 100 }, BASE)))
      .toEqual({ "start-editor": "FAIL" });
  });

  test("the full suite time has the 10% limit when there are enough samples", () => {
    const base = suiteRecord(700_000, BASE);
    expect(verdicts(suiteRecord(770_000, NEW), base)).toEqual({ "unit-suite": "PASS" });
    expect(verdicts(suiteRecord(771_000, NEW), base)).toEqual({ "unit-suite": "FAIL" });
  });

  test("a record of one run is TOO FEW SAMPLES: the 10% limit is not judged on one observation", () => {
    const one = { measuredRuns: 1, warmupRuns: 0 };
    const base = withRowMetrics({ ...suiteRecord(700_000, BASE), ...one }, 0, [{ ...suiteRecord(700_000, BASE).rows[0]!.metrics[0]!, samples: [700_000] }]);
    const newer = withRowMetrics({ ...suiteRecord(910_000, NEW), ...one }, 0, [{ ...suiteRecord(910_000, NEW).rows[0]!.metrics[0]!, samples: [910_000] }]);
    const rows = compareRecords(newer, base);
    expect(rows[0]!.verdict).toBe("TOO FEW SAMPLES");
    expect(rows[0]!.reason).toBe("RFC-044 §6 asks for at least 3 warm-up runs and 5 measured runs: the newest has 0 and 1, the baseline 0 and 1");
  });

  test("a side with fewer than 3 warm-up runs is TOO FEW SAMPLES, even with 5 samples", () => {
    const base = timeRecord("startup", { "start-editor": 100 }, BASE);
    expect(verdicts(timeRecord("startup", { "start-editor": 100 }, NEW), base)).toEqual({ "start-editor": "PASS" });
    for (const warmupRuns of [0, 2]) {
      const newest = { ...timeRecord("startup", { "start-editor": 100 }, NEW), warmupRuns };
      const rows = compareRecords(newest, base);
      expect(rows[0]!.verdict).toBe("TOO FEW SAMPLES");
      expect(rows[0]!.reason).toBe(`RFC-044 §6 asks for at least 3 warm-up runs and 5 measured runs: the newest has ${warmupRuns} and 5, the baseline 3 and 5`);
      const baseSide = { ...timeRecord("startup", { "start-editor": 100 }, BASE), warmupRuns };
      expect(compareRecords(timeRecord("startup", { "start-editor": 100 }, NEW), baseSide)[0]!.reason)
        .toBe(`RFC-044 §6 asks for at least 3 warm-up runs and 5 measured runs: the newest has 3 and 5, the baseline ${warmupRuns} and 5`);
    }
  });

  test("a benchmark without a limit in §7 shows the change and gets NO LIMIT", () => {
    const rows = compareRecords(timeRecord("buffer", { small: 200 }, NEW), timeRecord("buffer", { small: 100 }, BASE));
    expect(rows[0]!.verdict).toBe("NO LIMIT");
    expect(rows[0]!.changePct).toBe("100.0%");
    expect(rows[0]!.limit).toBe("no limit in RFC-044 §7");
  });

  test("a row that ran without a wall time is NO LIMIT when §7 sets no limit, and all its metrics are shown", () => {
    const row = { name: "arithmetic", workload: "sync-vs-async:arithmetic:v1", ran: true, metrics: [summarize("sync_ms", "ms", [1, 1, 1, 1, 1]), summarize("async_ms", "ms", [7, 7, 7, 7, 7])] };
    const base = { ...timeRecord("sync-vs-async", {}, BASE), rows: [{ ...row, ops: 10_000 }] };
    const newer = { ...timeRecord("sync-vs-async", {}, NEW), rows: [{ ...row, ops: 10_000 }] };
    const rows = compareRecords(newer, base);
    expect(rows[0]!.verdict).toBe("NO LIMIT");
    expect(rows[0]!.baseline).toContain("1.000 ms");
    expect(rows[0]!.baseline).toContain("7.000 ms");
  });
});

describe("RFC-044 §6 — what must hold before a limit is judged", () => {
  test("the same commit twice is NOT COMPARABLE: §6 compares two commits", () => {
    const same = timeRecord("keys-modes", { normal: 150 }, NEW);
    const rows = compareRecords(same, same);
    expect(rows[0]!.verdict).toBe("NOT COMPARABLE");
    expect(rows[0]!.reason).toContain("two commits");
    expect(rows[0]!.verdict).not.toBe("PASS");
  });

  test("another machine or another Bun is NOT COMPARABLE", () => {
    const base = timeRecord("keys-modes", { normal: 100 }, BASE);
    expect(verdicts(timeRecord("keys-modes", { normal: 100 }, NEW, { machine: { cpu: "other" } }), base)).toEqual({ normal: "NOT COMPARABLE" });
    expect(verdicts(timeRecord("keys-modes", { normal: 100 }, NEW, { bun: "9.9.9" }), base)).toEqual({ normal: "NOT COMPARABLE" });
  });

  test("another amount of work per row is NOT COMPARABLE", () => {
    const base = timeRecord("keys-modes", { normal: 100 }, BASE);
    expect(verdicts(timeRecord("keys-modes", { normal: 100 }, NEW, { ops: { normal: 500 } }), base)).toEqual({ normal: "NOT COMPARABLE" });
  });

  test("a sample that is missing is TOO FEW SAMPLES; a sample that is not finite is NOT COMPARABLE", () => {
    const base = timeRecord("keys-modes", { normal: 100 }, BASE);
    const full = timeRecord("keys-modes", { normal: 100 }, NEW).rows[0]!.metrics[0]!;
    const short = withRowMetrics(timeRecord("keys-modes", { normal: 100 }, NEW), 0, [{ ...full, samples: full.samples.slice(0, -1) }]);
    // Four samples are fewer than §6 asks: not judged, and the reason says how many there are.
    expect(verdicts(short, base)).toEqual({ normal: "TOO FEW SAMPLES" });
    expect(compareRecords(short, base)[0]!.reason).toBe("RFC-044 §6 asks for at least 3 warm-up runs and 5 measured runs: the newest has 3 and 4, the baseline 3 and 5");
    // The record says 5 measured runs and has 4 samples: that too is reported, once the count is enough to look.
    expect(sampleProblems(short, short.rows[0]!)[0]).toContain("4 samples, the record says 5 measured runs");

    const samples = full.samples.map((v, i) => (i === 2 ? Number.POSITIVE_INFINITY : v));
    const broken = withRowMetrics(timeRecord("keys-modes", { normal: 100 }, NEW), 0, [{ ...full, samples }]);
    expect(verdicts(broken, base)).toEqual({ normal: "NOT COMPARABLE" });
    expect(compareRecords(broken, base)[0]!.reason).toContain("finite");
  });

  test("a row that did not run, or is missing in the newest result, is NOT RUN; a baseline without the row is NO BASELINE", () => {
    const base = timeRecord("heavy-commands", { "enter-hook": 100, "open-file": 100 }, BASE);
    const newest = timeRecord("heavy-commands", { "enter-hook": 100, "tab-snippet": 0 }, NEW, { ran: { "tab-snippet": false } });
    expect(verdicts(newest, base)).toEqual({ "enter-hook": "PASS", "tab-snippet": "NOT RUN", "open-file": "NOT RUN" });
    expect(compareRecords(newest, base).find((r) => r.row === "open-file")!.reason).toContain("0 of 1 rows");
    // Rows only the baseline has are reported too (NOT RUN), not skipped.
    expect(verdicts(timeRecord("heavy-commands", { "tab-snippet": 5 }, NEW), base))
      .toEqual({ "tab-snippet": "NO BASELINE", "enter-hook": "NOT RUN", "open-file": "NOT RUN" });
  });

  test("a limited row is never PASS or FAIL without a baseline number", () => {
    const base = timeRecord("keys-modes", { normal: 100 }, BASE, { ran: { normal: false } });
    expect(verdicts(timeRecord("keys-modes", { normal: 100 }, NEW), base)).toEqual({ normal: "NO BASELINE" });
  });

  test("a limited row without the metric of its limit is NOT COMPARABLE, not a pass", () => {
    const limited = { ...timeRecord("keys-modes", {}, NEW), rows: [{ name: "normal", workload: "keys-modes:normal:v1", ran: true, ops: 1000, metrics: [summarize("sync_ms", "ms", [1, 1, 1, 1, 1])] }] };
    const rows = compareRecords(limited, timeRecord("keys-modes", { normal: 100 }, BASE));
    expect(rows[0]!.verdict).toBe("NOT COMPARABLE");
    expect(rows[0]!.reason).toContain("wall_ms");
  });

  test("a verdict that fails or cannot be judged is told apart", () => {
    expect(isFailure("FAIL")).toBe(true);
    expect(isFailure("NOT RUN")).toBe(true);
    expect(isFailure("PASS")).toBe(false);
    expect(isUnjudged("NO BASELINE")).toBe(true);
    expect(isUnjudged("TOO FEW SAMPLES")).toBe(true);
    expect(isUnjudged("NOT COMPARABLE")).toBe(true);
    expect(isUnjudged("FAIL")).toBe(false);
    expect(isUnjudged("NO LIMIT")).toBe(false);
  });

  test("the table names the limit and prints the verdict and its reason per row", () => {
    const rows = compareRecords(
      timeRecord("keys-modes", { normal: 110, insert: 100 }, NEW),
      timeRecord("keys-modes", { normal: 100, insert: 100 }, BASE),
    );
    const text = formatCheck(rows);
    expect(text).toContain("PASS");
    expect(text).toContain("FAIL");
    expect(text).toContain("at most 5% slower");
    const unjudged = compareRecords(timeRecord("suite-time", { "unit-suite": 100 }, NEW, { measuredRuns: 1 }), timeRecord("suite-time", { "unit-suite": 100 }, BASE, { measuredRuns: 1 }));
    expect(formatCheck(unjudged)).toContain("TOO FEW SAMPLES");
    expect(formatCheck(unjudged)).toContain("at least 3 warm-up runs and 5 measured runs");
  });

  test("result files are grouped per benchmark; the newest non-baseline result and the newest baseline are found by date", () => {
    const dir = mkdtempSync(join(tmpdir(), "tmax-bench-rfc044-test-"));
    try {
      const write = (name: string, date: string) =>
        writeFileSync(join(dir, name), JSON.stringify({ ...record("keys-modes", { normal: 1 }), date }));
      write("keys-modes-baseline-1111111.json", "2026-11-27T10:00:00.000Z");
      write("keys-modes-baseline-0000000.json", "2026-11-28T10:00:00.000Z");
      write("keys-modes-2222222.json", "2026-11-28T10:00:00.000Z");
      write("keys-modes-3333333.json", "2026-11-29T10:00:00.000Z");
      write("startup-baseline-1111111.json", "2026-11-27T10:00:00.000Z");
      writeFileSync(join(dir, "not-a-result.txt"), "x");
      const entries = listResultFiles(dir);
      expect(entries.map((e) => e.benchmark)).toEqual(["keys-modes", "startup"]);
      const keys = entries.find((e) => e.benchmark === "keys-modes")!;
      expect(keys.files.map((f) => f.split("/").pop())).toEqual(["keys-modes-2222222.json", "keys-modes-3333333.json"]);
      const resolved = resolveRecords(keys);
      expect(resolved.newest).toEndWith("keys-modes-3333333.json");
      expect(resolved.baseline).toEndWith("keys-modes-baseline-0000000.json");
      // Only a baseline: nothing to compare it with.
      expect(resolveRecords(entries.find((e) => e.benchmark === "startup")!).newest).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("RFC-044 B6 — the tail loop limit uses the two ends, 1,000 and 1,000,000 steps", () => {
  /**
   * A tail-loop record. `kept` is the retained memory of each row's runs;
   * `controls` the retained memory of the paired zero-step controls (default:
   * a steady 0). The adjusted value of a sample is its run minus its control.
   */
  function memory(
    kept: Record<string, number>,
    opts: Parameters<typeof record>[2] & { controls?: Record<string, number[]> } = {},
  ): BenchRecord {
    const r = record("tail-loop", {}, opts);
    return {
      ...r,
      rows: Object.entries(kept).map(([name, bytes]) => {
        const controls = opts.controls?.[name] ?? Array.from({ length: r.measuredRuns }, () => 0);
        const runs = Array.from({ length: r.measuredRuns }, () => bytes);
        return {
          name,
          workload: `tail-loop:${name}:v1`,
          ran: opts.ran?.[name] ?? true,
          ops: Number(name.split("-")[1]),
          metrics: [
            summarize("retained_bytes", "bytes", runs),
            summarize("control_retained_bytes", "bytes", controls),
            summarize("retained_adjusted_bytes", "bytes", runs.map((run, i) => run - controls[i]!)),
          ],
        };
      }),
    };
  }
    const flat = { "sync-1000": 0, "sync-1000000": 4096, "async-1000": -2048, "async-1000000": 8192 };
  const LIMIT = TAIL_LOOP_GROWTH_LIMIT_BYTES;

  test("flat retained memory passes on both evaluators, on the exact end points", () => {
    const rows = compareRecords(memory(flat, { commit: NEW }), memory(flat, { commit: BASE }));
    expect(Object.fromEntries(rows.map((r) => [r.row, r.verdict]))).toEqual({ sync: "PASS", async: "PASS" });
    expect(rows[0]!.newest).toContain("4 KiB growth");
  });

  test("a retained leak above the limit fails; the adjustment removes a drift that the control shows", () => {
    const base = memory(flat, { commit: BASE });
    const five = (value: number) => [value, value, value, value, value];
    // The loop keeps 2 MiB more at a million steps than at a thousand: a leak, FAIL.
    expect(verdicts(memory({ ...flat, "sync-1000": 0, "sync-1000000": 2 * LIMIT }, { commit: NEW }), base).sync).toBe("FAIL");
    // A constant offset at both ends is not growth.
    expect(verdicts(memory({ ...flat, "sync-1000": 5 * LIMIT, "sync-1000000": 5 * LIMIT + 4096 }, { commit: NEW }), base).sync).toBe("PASS");
    // The heap grew by 2 MiB between the two readings for another reason: the zero-step controls grew the same way. Adjusted, the loop kept nothing.
    const drift = { ...flat, "sync-1000": 5 * LIMIT, "sync-1000000": 5 * LIMIT + 2 * LIMIT };
    const controls = { "sync-1000": five(0), "sync-1000000": five(2 * LIMIT) };
    expect(verdicts(memory(drift, { commit: NEW }), base).sync).toBe("FAIL");
    expect(verdicts(memory(drift, { commit: NEW, controls }), base).sync).toBe("PASS");
  });

  test("controls that spread as much as the limit give NOT COMPARABLE, with the spread", () => {
    const base = memory(flat, { commit: BASE });
    const noisy = memory({ ...flat, "sync-1000000": 4096 }, { commit: NEW, controls: { "sync-1000000": [0, 0, 0, 0, CONTROL_SPREAD_LIMIT_BYTES] } });
    const rows = compareRecords(noisy, base);
    expect(rows.find((r) => r.row === "sync")!.verdict).toBe("NOT COMPARABLE");
    expect(rows.find((r) => r.row === "sync")!.reason).toContain("control readings of row \"sync-1000000\" spread 1024 KiB");
    expect(rows.find((r) => r.row === "async")!.verdict).toBe("PASS");
    expect(spread([3, 9, 5])).toBe(6);
    expect(spread([])).toBe(0);
    // A row without control readings cannot be judged either.
    const withControls = memory(flat, { commit: NEW });
    const noControl = withRowMetrics(withControls, 1, withControls.rows[1]!.metrics.filter((m) => m.metric !== "control_retained_bytes"));
    const unjudged = compareRecords(noControl, base).find((r) => r.row === "sync")!;
    expect(unjudged.verdict).toBe("NOT COMPARABLE");
    expect(unjudged.reason).toContain('row "sync-1000000" has no control_retained_bytes metric');
  });

  test("the tolerance is inclusive at the limit and fails one byte above it", () => {
    const base = memory(flat, { commit: BASE });
    const limit = TAIL_LOOP_GROWTH_LIMIT_BYTES;
    const atLimit = memory({ ...flat, "sync-1000000": limit }, { commit: NEW });
    expect(verdicts(atLimit, base).sync).toBe("PASS");
    const above = memory({ ...flat, "sync-1000000": limit + 1 }, { commit: NEW });
    expect(verdicts(above, base).sync).toBe("FAIL");
    expect(LIMITS["tail-loop"]).toMatchObject({ kind: "growth", maxBytes: 1_048_576 });
  });

  test("a missing group, a missing end point, a row that did not run, or a row without the metric is never a pass", () => {
    const base = memory(flat, { commit: BASE });
    // The whole async group is missing from the newest result: it is reported, not skipped.
    expect(verdicts(memory({ "sync-1000": 0, "sync-1000000": 0 }, { commit: NEW }), base)).toEqual({ sync: "PASS", async: "NOT RUN" });

    const noEnd = memory({ "sync-1000": 0, "async-1000": 0, "async-1000000": 0 }, { commit: NEW });
    expect(verdicts(noEnd, base).sync).toBe("NOT RUN");
    expect(compareRecords(noEnd, base).find((r) => r.row === "sync")!.reason).toContain("1 of 2 rows");

    const notRun = memory({ ...flat, "sync-1000000": 0 }, { commit: NEW, ran: { "sync-1000000": false } });
    expect(verdicts(notRun, base).sync).toBe("NOT RUN");

    expect(compareRecords(notRun, base).find((r) => r.row === "sync")!.reason).toContain("sync-1000000");

    // A size in between is present and flat, but the largest end point is not: still not a pass.
    const middle = memory({ "sync-1000": 0, "sync-10000": 0, "sync-100000": 0, "sync-1000000": 0, "async-1000": 0 }, { commit: NEW });
    expect(verdicts(middle, base)).toEqual({ sync: "PASS", async: "NOT RUN" });

    const noMetric = withRowMetrics(memory(flat, { commit: NEW }), 1, [summarize("wall_ms", "ms", [1, 1, 1, 1, 1])]);
    const noMetricRows = compareRecords(noMetric, base);
    expect(noMetricRows.find((r) => r.row === "sync")!.verdict).toBe("NOT COMPARABLE");
    expect(noMetricRows.find((r) => r.row === "sync")!.reason).toContain('row "sync-1000000" has no retained_adjusted_bytes metric');
  });

  test("an incomplete baseline group is NO BASELINE", () => {
    const base = memory({ "sync-1000": 0, "sync-1000000": 0 }, { commit: BASE });
    expect(verdicts(memory(flat, { commit: NEW }), base)).toEqual({ sync: "PASS", async: "NO BASELINE" });
  });

  test("verdicts are counted per kind", () => {
    const rows = compareRecords(
      timeRecord("keys-modes", { normal: 110, insert: 100 }, NEW),
      timeRecord("keys-modes", { normal: 100, insert: 100 }, BASE),
    );
    const counts = countVerdicts(rows);
    expect(counts.PASS).toBe(1);
    expect(counts.FAIL).toBe(1);
    expect(counts["NOT RUN"] + counts["NO BASELINE"] + counts["TOO FEW SAMPLES"] + counts["NOT COMPARABLE"] + counts["NO LIMIT"]).toBe(0);
  });
});

describe("the workload identity: the same row name and count is not the same work", () => {
  test("keys-modes: another key mix with the same count is NOT COMPARABLE; a missing identity is too", () => {
    const mix = (keys: readonly string[]) => workloadId("keys-modes", 1, { mode: "insert", enter: ["i"], keys, fixture: "small" });
    expect(mix(["a", "s", "Backspace", "Backspace"])).not.toBe(mix(["a", "s", "d", "Backspace"]));
    const base = timeRecord("keys-modes", { insert: 100 }, BASE, { workloads: { insert: mix(["a", "s", "Backspace", "Backspace"]) } });
    const same = timeRecord("keys-modes", { insert: 105 }, NEW, { workloads: { insert: mix(["a", "s", "Backspace", "Backspace"]) } });
    expect(verdicts(same, base)).toEqual({ insert: "PASS" });
    const other = timeRecord("keys-modes", { insert: 105 }, NEW, { workloads: { insert: mix(["a", "s", "d", "Backspace"]) } });
    expect(verdicts(other, base)).toEqual({ insert: "NOT COMPARABLE" });
    expect(compareRecords(other, base)[0]!.reason).toContain("the work differs");
    const none = timeRecord("keys-modes", { insert: 105 }, NEW, { workloads: { insert: undefined } });
    expect(compareRecords(none, base)[0]!.reason).toContain("the newest result has no workload identity");
    const old = { ...base, rows: [{ ...base.rows[0]!, workload: "" }] };
    expect(compareRecords(same, old)[0]!.reason).toContain("recorded before identities existed");
  });

  test("heavy-commands: another input with the same count is NOT COMPARABLE", () => {
    const id = (typed: string) => workloadId("heavy-commands", 1, { row: "enter-hook", buffer: "# Bench\n\n- item a\n", typed, key: "Enter" });
    const base = timeRecord("heavy-commands", { "enter-hook": 30 }, BASE, { workloads: { "enter-hook": id("x") } });
    expect(verdicts(timeRecord("heavy-commands", { "enter-hook": 30 }, NEW, { workloads: { "enter-hook": id("y") } }), base))
      .toEqual({ "enter-hook": "NOT COMPARABLE" });
  });

  test("tail-loop: another program at the same sizes is NOT COMPARABLE, for one end point or both", () => {
    // Two flat end points, with the given identities.
    const flatRecord = (commit: string, idOf: (size: number) => string): BenchRecord => {
      const rec = timeRecord("tail-loop", {}, commit);
      const zero = summarize("retained_adjusted_bytes", "bytes", [0, 0, 0, 0, 0]);
      const control = summarize("control_retained_bytes", "bytes", [0, 0, 0, 0, 0]);
      return { ...rec, rows: [1000, 1_000_000].map((size) => ({ name: `sync-${size}`, workload: idOf(size), ran: true, ops: size, metrics: [zero, control] })) };
    };
    const base = flatRecord(BASE, () => "tail-loop:defun-a");
    const same = flatRecord(NEW, () => "tail-loop:defun-a");
    expect(verdicts(same, base)).toEqual({ sync: "PASS", async: "NOT RUN" });
    const changed = flatRecord(NEW, (size) => (size === 1000 ? "tail-loop:defun-b" : "tail-loop:defun-a"));
    const rows = compareRecords(changed, base);
    expect(rows.map((r) => [r.row, r.verdict])).toEqual([["sync", "NOT COMPARABLE"], ["async", "NOT RUN"]]);
    expect(rows[0]!.reason).toContain("the work differs");
  });

  test("suite-time: the same counts with another suite (another digest) is NOT COMPARABLE", () => {
    const id = (tests: string) => workloadId("suite-time", 1, { command: "bun scripts/run-unit-tests.ts", tests });
    const base = { ...suiteRecord(700_000, BASE), rows: [{ ...suiteRecord(700_000, BASE).rows[0]!, workload: id("aaaa") }] };
    const newer = { ...suiteRecord(750_000, NEW), rows: [{ ...suiteRecord(750_000, NEW).rows[0]!, workload: id("bbbb") }] };
    expect(verdicts(newer, base)).toEqual({ "unit-suite": "NOT COMPARABLE" });
    expect(compareRecords(newer, base)[0]!.reason).toContain("the work differs");
    // The identity of the suite is a digest of the test files: twelve hex characters, stable over two calls.
    expect(suiteIdentity()).toMatch(/^[0-9a-f]{12}$/);
    expect(suiteIdentity()).toBe(suiteIdentity());
  });

  test("a benchmark without a limit shows NOT COMPARABLE, not a change, when the work differs", () => {
    const base = timeRecord("buffer", { small: 100 }, BASE, { workloads: { small: "buffer:edits=1000" } });
    const rows = compareRecords(timeRecord("buffer", { small: 50 }, NEW, { workloads: { small: "buffer:edits=500" } }), base);
    expect(rows[0]!.verdict).toBe("NOT COMPARABLE");
    expect(rows[0]!.changePct).toBe("");
  });
});

describe("RFC-044 B2 — the completion helpers reach the cache of the completion module", () => {
  test("invalidate, refresh through the editor's command path, and the table is rebuilt with find-file in it", async () => {
    const { editor, server } = await makeStartedEditor();
    try {
      const interp = editor.getInterpreter();
      defineCompletionHelpers(interp);
      const registry = () => (interp.execute("(module-registry-generation)") as { right?: { value?: number } }).right?.value;
      const refresh = async () => {
        const r = await editor.executeCommandAsync("(command-completion-refresh)") as { _tag?: string } | undefined;
        expect(r?._tag).toBe("Right");
      };
      await refresh(); // primes the cache
      expect(completionCacheGeneration(interp)).toBe(registry()!);
      interp.execute("(bench-completion-invalidate)");
      expect(completionCacheGeneration(interp)).toBe(-1);
      await refresh();
      expect(completionCacheGeneration(interp)).toBe(registry()!);
      const names = candidateNames(completionCandidates(interp));
      expect(names.includes("find-file")).toBe(true);
      expect(names.length).toBeGreaterThan(100);
    } finally {
      try { await server.shutdown(); } catch { /* best-effort */ }
    }
  }, 60_000);
});

describe("RFC-044 §9 — a daemon needs a private socket", () => {
  const saved = process.env.TMAX_SOCKET;

  function restore(): void {
    if (saved === undefined) delete process.env.TMAX_SOCKET;
    else process.env.TMAX_SOCKET = saved;
  }

  test("no TMAX_SOCKET is refused", () => {
    delete process.env.TMAX_SOCKET;
    expect(() => requirePrivateSocket()).toThrow("TMAX_SOCKET is not set");
    restore();
  });

  test("the live editor folders are the protected roots", () => {
    const uid = process.getuid?.();
    expect(liveSocketFolders()).toEqual(uid === undefined ? ["/tmp/tmax-demo-editor", "/tmp/tmax-demo"] : ["/tmp/tmax-demo-editor", "/tmp/tmax-demo", `/tmp/tmax-${uid}`]);
  });

  test("a socket under a protected root is refused, also through .. and through a link; another private folder is not", () => {
    const root = mkdtempSync(join(tmpdir(), "tmax-bench-rfc044-live-"));
    const own = mkdtempSync(join(tmpdir(), "tmax-bench-rfc044-own-"));
    try {
      const live = join(root, "live");
      const other = join(root, "other");
      const link = join(own, "link");
      mkdirSync(live);
      mkdirSync(other);
      symlinkSync(live, link);
      const protectedRoots = [live];
      // The folder itself, and a child of it.
      expect(socketProblem(join(live, "server"), protectedRoots)).toContain("socket folder of a live editor");
      // The real path is what the comparison runs on (on macOS /var is a link to /private/var).
      expect(socketProblem(join(live, "server"), protectedRoots)).toContain(`real path ${realpathSync(live)}`);
      mkdirSync(join(live, "bench"));
      expect(socketProblem(join(live, "bench", "server"), protectedRoots)).toContain("socket folder of a live editor");
      // Through a link that points into it, and through `..` out of a sibling. (`join` would fold `..` on the written characters first: the paths are written out.)
      expect(socketProblem(join(link, "server"), protectedRoots)).toContain("socket folder of a live editor");
      expect(socketProblem(`${other}/../live/server`, protectedRoots)).toContain("socket folder of a live editor");
      // A link INTO the protected folder, followed by `..`: the kernel resolves the link first, so this is <live>/sub/../s = <live>/s.
      const into = join(own, "into");
      mkdirSync(join(live, "sub"));
      symlinkSync(join(live, "sub"), into);
      expect(socketProblem(`${into}/../server`, protectedRoots)).toContain("socket folder of a live editor");
      // The resolved path follows the link before `..`; `resolve()`-style folding would give <own>/server instead.
      expect(resolvedPath(`${into}/../server`)).toBe(join(realpathSync(live), "server"));
      expect(resolvedPath(`${into}/../server`)).not.toBe(join(own, "server"));
      expect(resolvedPath(join(link, "server"))).toBe(join(realpathSync(live), "server"));
      // A folder of our own is fine; a socket path that is already taken is not; a folder that does not exist is not (nothing is assumed about it).
      expect(socketProblem(join(own, "s"), protectedRoots)).toBeUndefined();
      expect(socketProblem(join(other, "..", "own-somewhere", "s"), protectedRoots)).toContain("does not exist");
      writeFileSync(join(own, "taken"), "");
      expect(socketProblem(join(own, "taken"), protectedRoots)).toContain("already exists");
      expect(socketProblem(join(own, "missing", "s"), protectedRoots)).toContain("does not exist");
      expect(socketProblem("", protectedRoots)).toContain("empty");
    } finally {
      rmSync(root, { recursive: true, force: true });
      rmSync(own, { recursive: true, force: true });
    }
  });

  test("TMAX_SOCKET is refused when its real folder is a protected one, and returned in its real form otherwise", () => {
    const root = mkdtempSync(join(tmpdir(), "tmax-bench-rfc044-live-"));
    const own = mkdtempSync(join(tmpdir(), "tmax-bench-rfc044-own-"));
    const realLive = liveSocketFolders();
    try {
      const link = join(own, "link");
      symlinkSync(root, link);
      // The protected root is given by the test here (a folder it owns), through a link: the real folder is what counts.
      expect(socketProblem(join(link, "s"), [root])).toContain("socket folder of a live editor");
      expect(socketProblem(join(own, "s"), [root])).toBeUndefined();
      process.env.TMAX_SOCKET = join(own, "s");
      const canonical = requirePrivateSocket();
      expect(canonical.endsWith("/s")).toBe(true);
      expect(socketProblem(canonical, realLive)).toBeUndefined();
      // The path as the environment spells it may go through a link; the canonical path does not.
      expect(requirePrivateSocket()).toBe(canonical);
    } finally {
      restore();
      rmSync(root, { recursive: true, force: true });
      rmSync(own, { recursive: true, force: true });
    }
  });
});

describe("RFC-044 M6 — two suite records are the same work only with the same tests and the same outcome", () => {
  test("same tests, files, pass, fail and exit: judged; another outcome: NOT COMPARABLE", () => {
    const base = suiteRecord(700_000, BASE);
    expect(verdicts(suiteRecord(750_000, NEW), base)).toEqual({ "unit-suite": "PASS" });
    for (const other of [suiteFacts(4665, 0), suiteFacts(4700, 21), suiteFacts(4665, 21, 350)]) {
      expect(verdicts(suiteRecord(750_000, NEW, other), base)).toEqual({ "unit-suite": "NOT COMPARABLE" });
    }
    // The same number of tests, another outcome: not the same work.
    expect(compareRecords(suiteRecord(750_000, NEW, suiteFacts(4665, 0)), base)[0]!.reason)
      .toContain("pass is 4665 in the newest, 4644 in the baseline; row \"unit-suite\": fail is 0 in the newest, 21 in the baseline");
    expect(compareRecords(suiteRecord(750_000, NEW, suiteFacts(4700, 21)), base)[0]!.reason)
      .toContain("4700 operations in the newest, 4665 operations in the baseline");
  });

  test("a missing fact is NOT COMPARABLE; a row without an operation count too", () => {
    const base = suiteRecord(700_000, BASE);
    const bare = timeRecord("suite-time", { "unit-suite": 750_000 }, NEW);
    const newest = { ...bare, rows: [{ ...bare.rows[0]!, ops: 4665 }] };
    expect(verdicts(newest, base)).toEqual({ "unit-suite": "NOT COMPARABLE" });
    expect(compareRecords(newest, base)[0]!.reason).toContain('the fact "tests" is missing in the newest result');
    const { ops: _ops, ...noCount } = newest.rows[0]!;
    expect(compareRecords({ ...newest, rows: [noCount] }, base)[0]!.reason).toContain("no operation count in the newest");
  });

  // #408 (the user's decision of 2026-11-30): the row that held the suite-time baseline of this
  // checkout against the suite's identity — a digest of the test files — moved out of the unit
  // suite into `bench check`, where the benchmarks run on demand: a branch that adds or changes
  // one test file could not land green. What stays here is the question itself, asked of a
  // record and an identity given as ARGUMENTS: nothing below reads this checkout's test files.
  describe("#408 — the suite-time baseline is held against a suite on demand (bench check), not in the unit suite", () => {
    const SUITE = "abc123def456";
    const OTHER = "fedcba987654";
    const FEW = "TOO FEW SAMPLES: RFC-044 §6 asks for at least 3 warm-up runs and 5 measured runs: the newest has 3 and 5, the baseline 0 and 1";
    const NOTES = ["command", "tests", "files", "pass", "fail", "exitCode", "suite", "note"];
    const note = "the suite row's notes are not the notes the recorder writes";
    const other = "the baseline is not the same work as this suite: ";
    const advice = " — the test files changed since the record; record a new suite-time baseline (bun run bench record --baseline suite-time, which takes the suite once: no warm-up run and one measured run, as the order did)";
    /** The digest half of a workload id. */
    const workloadDigest = (suite: string): string => suiteWorkload(suite).slice(suiteWorkload(suite).lastIndexOf(":") + 1);

    /** The notes the recorder writes for a record of WARMUP and MEASURED runs that ran a suite. */
    const written = (suite: string, warmup: number, measured: number): Record<string, NoteValue> =>
      ({ command: SUITE_RECORD.command, tests: 6350, files: 387, pass: 6330, fail: 19, exitCode: 1, suite, note: suiteNote(warmup, measured) });

    /** A suite-time record as its ONE writer writes it: a suite run under the given counts. */
    function suiteBaseline(warmup: number, measured: number, suite: string = SUITE): BenchRecord {
      const times = Array.from({ length: measured }, () => 750_000);
      return {
        ...suiteRecord(750_000, BASE),
        benchmark: SUITE_RECORD.benchmark,
        warmupRuns: warmup,
        measuredRuns: measured,
        rows: [{
          name: SUITE_RECORD.row,
          workload: suiteWorkload(suite),
          ops: 6350,
          ran: true,
          metrics: [{ metric: SUITE_RECORD.metric, unit: SUITE_RECORD.unit, samples: times, median: 750_000, p95: 750_000 }],
          notes: written(suite, warmup, measured),
        }],
      };
    }
    /** The order's baseline: the suite taken once. */
    const takenOnce = (): BenchRecord => suiteBaseline(0, 1);
    /** The baseline with its one row changed. */
    const withRow = (rec: BenchRecord, change: Partial<BenchRow>): BenchRecord => ({ ...rec, rows: [{ ...rec.rows[0]!, ...change }] });
    /** What the check says of a record; it must not throw. */
    const said = (rec: BenchRecord, suite: string = SUITE) => checkSuiteBaseline(rec, suite);
    /** A row of this block: the record is named with PROBLEM and compared with nothing. */
    const named = (rec: BenchRecord, problem: string, suite: string = SUITE): void => {
      const { problems, verdict } = said(rec, suite);
      expect(problems.some((p: string) => p.startsWith(problem)), `${problem} in ${JSON.stringify(problems)}`).toBe(true);
      expect(verdict).toBeNull();
    };

    test("the order's baseline (taken once) is in order — and TOO FEW SAMPLES against a matching record with enough samples, and nothing else", () => {
      const { problems, sameWork, verdict } = said(takenOnce());
      expect(problems).toEqual([]);
      expect(sameWork).toBe(true);
      expect(verdict).toBe(FEW);
    });

    test("a baseline recorded under the sampling rule of RFC-044 §6 is in order — and a matching later record is judged: PASS for the same time", () => {
      const { problems, verdict } = said(suiteBaseline(3, 5));
      expect(problems).toEqual([]);
      expect(verdict).toMatch(/^PASS/);
    });

    test("writer-shaped records remain valid: raised counts, each count alone, a run whose pass, fail and exit count are null", () => {
      for (const [warmup, measured] of [[0, 1], [3, 5], [4, 6], [3, 1], [0, 5]] as const) {
        const { problems, verdict } = said(suiteBaseline(warmup, measured));
        expect(problems, `${warmup} and ${measured}`).toEqual([]);
        if (warmup >= 3 && measured >= 5) expect(verdict).toMatch(/^PASS/);
        else expect(verdict).toMatch(/^TOO FEW SAMPLES: RFC-044 §6 asks for at least 3 warm-up runs and 5 measured runs/);
      }
      const unknown = suiteBaseline(3, 5);
      const { problems, verdict } = said(withRow(unknown, { notes: { ...unknown.rows[0]!.notes!, pass: null, fail: null, exitCode: null } }));
      expect(problems).toEqual([]);
      expect(verdict).toMatch(/^PASS/);
    });

    test("counts between the order's and the rule's (2 and 4) are named, both — and nothing is compared", () => {
      const { problems, verdict } = said(suiteBaseline(2, 4));
      expect(problems).toEqual([
        "the recorder takes 0 or at least 3 warm-up runs for the suite; this record has 2",
        "the recorder takes 1 or at least 5 measured runs for the suite; this record has 4",
      ]);
      expect(verdict).toBeNull();
    });

    test("samples that are not the measured runs (4 for 5), or a sample that is not finite, are named — and nothing is compared", () => {
      const rec = suiteBaseline(3, 5);
      const metric = rec.rows[0]!.metrics[0]!;
      named(withRow(rec, { metrics: [{ ...metric, samples: [1, 2, 3, 4] }] }), 'row "unit-suite", wall_ms: 4 samples, the record says 5 measured runs');
      named(withRow(rec, { metrics: [{ ...metric, samples: [1, 2, 3, 4, Number.NaN] }] }), 'row "unit-suite", wall_ms: a sample is not a finite number');
    });

    test("the suite recorder writes exactly one suite row: none, or two, is named — and nothing is compared", () => {
      const rec = takenOnce();
      named({ ...rec, rows: [] }, "the recorder writes exactly one suite row; this record has 0 row(s)");
      named({ ...rec, rows: [...rec.rows, ...rec.rows] }, "the recorder writes exactly one suite row; this record has 2 row(s)");
    });

    test("the suite recorder writes the suite benchmark and the suite row's name: another is named — and nothing is compared", () => {
      const rec = takenOnce();
      named({ ...rec, benchmark: "startup" }, 'the recorder writes benchmark "suite-time"; this record says startup');
      named(withRow(rec, { name: "start-editor" }), 'the recorder writes row "unit-suite"; this row is start-editor');
    });

    test("the suite recorder writes one wall-time metric in ms: none, two, another metric, another unit — each is named, and nothing is compared", () => {
      const rec = takenOnce();
      const metric = rec.rows[0]!.metrics[0]!;
      const problem = "the recorder writes exactly one metric, wall_ms in ms; this row has ";
      named(withRow(rec, { metrics: [] }), problem + "none");
      named(withRow(rec, { metrics: [metric, metric] }), problem + "wall_ms in ms, wall_ms in ms");
      named(withRow(rec, { metrics: [{ ...metric, metric: "other" }] }), problem + "other in ms");
      named(withRow(rec, { metrics: [{ ...metric, unit: "s" }] }), problem + "wall_ms in s");
    });

    test("a row that did not run is named; a row that ran carries no error — and nothing is compared", () => {
      const rec = takenOnce();
      named(withRow(rec, { ran: false, error: "the suite did not start", metrics: [], notes: { ...written(SUITE, 0, 1), tests: null, files: null, pass: null, fail: null, exitCode: null } }), "the row did not run: the suite did not start");
      named(withRow(rec, { error: "left over" }), "a row that ran carries no error; this one says left over");
    });

    test("the suite row's notes are the eight the recorder writes, each of its type: a key missing, a key added, a wrong type — each is named, and nothing is compared", () => {
      const rec = takenOnce();
      const good = rec.rows[0]!.notes!;
      for (const key of NOTES) {
        const { [key]: _gone, ...rest } = good;
        named(withRow(rec, { notes: rest as Record<string, NoteValue> }), `${note} (keys: `);
      }
      named(withRow(rec, { notes: { ...good, extra: 1 } }), `${note} (keys: `);
      const wrong: [string, unknown][] = [
        ["command", "make test"], ["tests", "6350"], ["files", "387"], ["pass", 6330.5], ["fail", "19"], ["exitCode", 0.5], ["suite", "not an identity"], ["note", 1],
      ];
      for (const [key, value] of wrong) {
        const what = key === "command" ? "the command is make test"
          : key === "suite" ? "the suite identity is not an identity"
          : key === "note" ? "the note is not the one the recorder writes for 0 warm-up run(s) and 1 measured run(s)"
          : `the fact "${key}" is ${String(value)}, not a number or null`;
        named(withRow(rec, { notes: { ...good, [key]: value } as Record<string, NoteValue> }), `${note}: ${what}`);
      }
      named(withRow(rec, { notes: null as unknown as Record<string, NoteValue> }), `${note} (not a map of notes)`);
    });

    test("the notes describe the recorded run: another command, or a note that does not fit the record's counts — each is named, and nothing is compared", () => {
      const rec = takenOnce();
      const good = rec.rows[0]!.notes!;
      named(withRow(rec, { notes: { ...good, command: "make test" } }), `${note}: the command is make test`);
      named(withRow(rec, { notes: { ...good, note: suiteNote(3, 5) } }), `${note}: the note is not the one the recorder writes for 0 warm-up run(s) and 1 measured run(s)`);
    });

    test("the operation count is the numeric tests count of the notes: another count, or a tests note that is a string — each is named, and nothing is compared", () => {
      const rec = takenOnce();
      const good = rec.rows[0]!.notes!;
      named(withRow(rec, { ops: 6351 }), "the row's operation count is not the numeric tests count in its notes");
      named(withRow(rec, { notes: { ...good, tests: "6350" } }), "the row's operation count is not the numeric tests count in its notes");
      named(withRow(rec, { ops: undefined as unknown as number }), "the row's operation count is not the numeric tests count in its notes");
    });

    test("the row's workload agrees with the suite its notes say it ran: a workload of another suite is named — and nothing is compared", () => {
      const rec = takenOnce();
      named(withRow(rec, { workload: suiteWorkload(OTHER) }), "the row's workload does not match its recorded suite identity");
    });

    test("another suite (a test file added or changed): one problem, it names the recorder's command — and nothing is compared", () => {
      const { problems, sameWork, verdict } = said(takenOnce(), OTHER);
      expect(problems).toEqual([other + "its workload is suite-time:v1:" + workloadDigest(SUITE) + " and this suite's is suite-time:v1:" + workloadDigest(OTHER) + advice]);
      expect(sameWork).toBe(false);
      expect(verdict).toBeNull();
    });

    test("`bench check` asks it over a results folder, against the identity it is GIVEN", () => {
      const dir = mkdtempSync(join(tmpdir(), "tmax-bench-rfc044-408-"));
      /** Write REC as the suite-time baseline of DIR (alone), ask, and remove the file. */
      const ask = (rec: BenchRecord, tests: string = SUITE, folder: string = dir): string[] => {
        const file = join(folder, resultFileName("suite-time", rec.commit, true));
        writeFileSync(file, JSON.stringify(rec));
        try {
          const outcome = checkSuiteBaselineOf(folder, tests);
          return [...(outcome.failed > 0 ? ["failed: " + outcome.failed] : []), ...outcome.lines];
        } finally {
          rmSync(file);
        }
      };
      const line = (text: string): string => "suite-time baseline: " + text;
      try {
        // The order's baseline for the recorded suite: in order, and TOO FEW SAMPLES.
        expect(ask(takenOnce())).toEqual([line("a later record of the same suite, with the sampling rule followed, is " + FEW)]);
        // A baseline under the sampling rule: in order, and judged.
        expect(ask(suiteBaseline(3, 5))).toEqual([line("a later record of the same suite, with the sampling rule followed, is " + said(suiteBaseline(3, 5)).verdict)]);
        // The same record against another suite: one failure, and not compared.
        expect(ask(takenOnce(), OTHER)).toEqual([
          "failed: 1",
          line("FAIL — " + other + "its workload is suite-time:v1:" + workloadDigest(SUITE) + " and this suite's is suite-time:v1:" + workloadDigest(OTHER) + advice),
          line("not compared with this suite — the baseline is another suite's."),
        ]);
        // A record the recorder could not have written: not compared.
        expect(ask(suiteBaseline(2, 4))).toEqual([
          "failed: 2",
          line("FAIL — the recorder takes 0 or at least 3 warm-up runs for the suite; this record has 2"),
          line("FAIL — the recorder takes 1 or at least 5 measured runs for the suite; this record has 4"),
          line("not compared — the record is not in order."),
        ]);
        // Malformed AND another suite's: both reasons.
        const both = ask(suiteBaseline(2, 4, OTHER), SUITE);
        expect(both[0]).toBe("failed: 3");
        expect(both[1]).toMatch(new RegExp("^suite-time baseline: FAIL — the recorder takes 0 or at least 3 warm-up"));
        expect(both[3]).toMatch(/^suite-time baseline: FAIL — the baseline is not the same work as this suite: /);
        expect(both[4]).toBe(line("not compared — the record is not in order and is another suite's."));
        // A baseline file that is not JSON, and one that is not a record: a named failure, no throw.
        const broken = join(dir, resultFileName("suite-time", "3333333", true));
        writeFileSync(broken, "{not json");
        const notJson = checkSuiteBaselineOf(dir, SUITE);
        rmSync(broken);
        expect(notJson.failed).toBe(1);
        expect(notJson.lines[0]).toMatch(/^suite-time baseline: FAIL — the baseline file cannot be read as a record: /);
        writeFileSync(broken, JSON.stringify({ schema: 1, benchmark: "suite-time" }));
        try {
          const notRecord = checkSuiteBaselineOf(dir, SUITE);
          expect(notRecord.failed).toBeGreaterThan(0);
          expect(notRecord.lines.some((l) => l.includes("no list of rows"))).toBe(true);
        } finally {
          rmSync(broken);
        }
        // No baseline file: nothing to hold the suite against, and no failure.
        const empty = mkdtempSync(join(tmpdir(), "tmax-bench-rfc044-408-"));
        try {
          expect(checkSuiteBaselineOf(empty, SUITE)).toEqual({ lines: [line("no baseline record under bench/results/ — nothing holds this checkout's suite to the order's record.")], failed: 0 });
        } finally {
          rmSync(empty, { recursive: true, force: true });
        }
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  });
});

describe("RFC-044 B4 and B5 — a started editor and a rendered frame are checked for what they are", () => {
  test("a frame is a screen of lines that shows the buffer; anything else fails", () => {
    const first = "Line 000000 xxxxxxxxxx";
    expect(() => checkFrame(Array.from({ length: 24 }, (_, i) => (i === 0 ? `\x1b[31m${first}\x1b[0m` : "")), 80, 24, first)).not.toThrow();
    expect(() => checkFrame([], 80, 24, first)).toThrow("0 lines, expected 24");
    expect(() => checkFrame(Array.from({ length: 24 }, () => ""), 80, 24, first)).toThrow("shows the first line");
    expect(() => checkFrame(["only one"], 80, 24, first)).toThrow("1 lines, expected 24");
  });

  test("an editor that did not start has no core commands, and the check says so", async () => {
    // A bare interpreter, as an editor that did not load its core bindings has one (no Editor is constructed here: the fixture-isolation guard forbids it in tests).
    const { TLispInterpreterImpl } = await import("../../src/tlisp/interpreter.ts");
    const unstarted = { getInterpreter: () => new TLispInterpreterImpl() };
    expect(() => checkStartedEditor(unstarted)).toThrow("startup:");
    const { editor, server } = await makeStartedEditor();
    try {
      expect(() => checkStartedEditor(editor)).not.toThrow();
    } finally {
      try { await server.shutdown(); } catch { /* best-effort */ }
    }
    expect(typeof runE2EBench).toBe("function");
    expect(E2E_N).toBe(200);
  }, 60_000);
});

describe("RFC-044 M6 — reading one run of the suite", () => {
  const tail = "4641 pass\n1 todo\n21 fail\n14777 expect() calls\nRan 4663 tests across 346 files. [757.59s]\n";

  test("a run that reached its summary line has run, also when tests fail", () => {
    const r = parseSuiteResult(`run-unit-tests: batch 1/1\n....\n${tail}`, 1, null, "/private/s");
    expect(r.ran).toBe(true);
    expect(r.error).toBeUndefined();
    expect(r.notes).toEqual({
      command: "bun scripts/run-unit-tests.ts",
      tests: 4663, files: 346, pass: 4641, fail: 21,
      exitCode: 1, stoppedBy: null, socket: "/private/s",
    });
  });

  test("a run that was stopped, or that printed no summary, has not run and says why", () => {
    const stopped = parseSuiteResult(`....\n${tail}`, null, "SIGTERM", "/private/s");
    expect(stopped.ran).toBe(false);
    expect(stopped.error).toContain("SIGTERM");
    expect(stopped.notes.exitCode).toBeNull();
    expect(stopped.notes.stoppedBy).toBe("SIGTERM");

    const silent = parseSuiteResult("run-unit-tests: batch 1/1\n", 1, null, "/private/s");
    expect(silent.ran).toBe(false);
    expect(silent.error).toContain("no summary line");
    expect(silent.notes.tests).toBeNull();
  });

  test("a signal code that Bun left undefined means: not stopped", () => {
    expect(parseSuiteResult(tail, 1, undefined, "/s").ran).toBe(true);
  });

  /** A suite runner for tests: every call answers with the given milliseconds and the same completed run. */
  function fakeSuite(answer: (call: number) => SuiteRun): { calls: number[]; run: () => Promise<SuiteRun> } {
    const calls: number[] = [];
    let call = 0;
    return {
      calls,
      run: async () => {
        call += 1;
        calls.push(call);
        return answer(call);
      },
    };
  }

  const outputOf = (tests: number) => `run-unit-tests: batch 1/1\n${tests - 21} pass\n21 fail\nRan ${tests} tests across 346 files. [700.00s]\n`;

  function suiteRun(ms: number, output = outputOf(4665), exitCode: number | null = 1, signal: unknown = null): SuiteRun {
    return { ms, output, result: parseSuiteResult(output, exitCode, signal, "/private/s") };
  }

  test("the suite follows the sampling rule: 3 warm-ups, then 5 measured runs, and only their times are the samples", async () => {
    const fake = fakeSuite((call) => suiteRun(call * 1000));
    const recorded = await sampleSuite({ warmup: 3, runs: 5 }, () => fake.run());
    expect(fake.calls).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(recorded.warmupRuns).toBe(3);
    expect(recorded.measuredRuns).toBe(5);
    const row = recorded.rows[0]!;
    expect(row.ran).toBe(true);
    expect(row.metrics[0]!.samples).toEqual([4000, 5000, 6000, 7000, 8000]);
    expect(row.ops).toBe(4665);
    expect(recorded.output.split("Ran 4665 tests").length - 1).toBe(8);
    expect(row.notes?.fail).toBe(21);
    expect(String(row.notes?.note)).toContain("as RFC-044 §6 asks");
  });

  test("one run is one observation, and the row says so", async () => {
    const fake = fakeSuite(() => suiteRun(700_000));
    const recorded = await sampleSuite({ warmup: 0, runs: 1 }, () => fake.run());
    expect(fake.calls).toEqual([1]);
    expect(recorded.rows[0]!.metrics[0]!.samples).toEqual([700_000]);
    expect(String(recorded.rows[0]!.notes?.note)).toContain("Fewer runs than RFC-044 §6 asks");
  });

  test("a measured run that did not run makes the row one that did not run, with the run and the reason", async () => {
    const fake = fakeSuite((call) => (call === 5 ? suiteRun(9000, "run-unit-tests: batch 1/1\n....", null, "SIGTERM") : suiteRun(call * 1000)));
    const recorded = await sampleSuite({ warmup: 3, runs: 5 }, () => fake.run());
    const row = recorded.rows[0]!;
    expect(row.ran).toBe(false);
    expect(row.metrics).toEqual([]);
    expect(row.error).toContain("run 2 did not run");
    expect(row.error).toContain("SIGTERM");
  });

  test("a measured run that is not the same work (another number of tests) is not a sample", async () => {
    const fake = fakeSuite((call) => suiteRun(call * 1000, call === 6 ? outputOf(4660) : outputOf(4665)));
    const recorded = await sampleSuite({ warmup: 3, runs: 5 }, () => fake.run());
    const row = recorded.rows[0]!;
    expect(row.ran).toBe(false);
    expect(row.error).toContain("run 3 is not the same work as run 1");
  });

  test("sampleSuite rejects counts that cannot make a sample", async () => {
    const fake = fakeSuite(() => suiteRun(1));
    await expect(sampleSuite({ warmup: -1, runs: 1 }, () => fake.run())).rejects.toThrow();
    await expect(sampleSuite({ warmup: 0, runs: 0 }, () => fake.run())).rejects.toThrow();
  });
});

describe("RFC-044 M6 — the suite runner refuses a socket that is not private", () => {
  test("without TMAX_SOCKET nothing is started", async () => {
    const saved = process.env.TMAX_SOCKET;
    delete process.env.TMAX_SOCKET;
    try {
      await expect(runSuiteOnce({ timeoutMs: 1000 })).rejects.toThrow("TMAX_SOCKET is not set");
    } finally {
      if (saved === undefined) delete process.env.TMAX_SOCKET;
      else process.env.TMAX_SOCKET = saved;
    }
  });
});

describe("the record command knows every benchmark", () => {
  test("the RFC-044 benchmarks and the seven older ones are recordable, the suite last", () => {
    expect(RECORDABLE.map((r) => r.name)).toEqual([
      "keys-modes", "heavy-commands", "sync-vs-async", "tail-loop", "deep-recursion",
      "buffer", "tlisp", "e2e", "minibuffer", "render", "startup", "keynorm",
      "suite-time",
    ]);
    expect(isRecordable("nope")).toBe(false);
  });
});

// ── B1 — keys in every mode ───────────────────────────────────────────────

describe("RFC-044 B1 — keys in every mode", () => {
  test("one row per mode, each with the timed keys per sample", async () => {
    const rows = await runKeymodesBench({ keys: 20, warmup: 1, runs: 2 });
    expect(rows.map((r) => r.name)).toEqual(["normal", "insert", "replace", "visual", "command"]);
    expectSamples(rows, ["wall_ms", "ms_per_key"], 2);
    for (const r of rows) {
      expect(r.ops).toBe(20);
      expect(r.workload).toMatch(new RegExp(`^keys-modes:v1:[0-9a-f]{12}$`));
      const perKey = metricOf(r, "ms_per_key")!;
      expect(perKey.samples).toEqual(wall(r).samples.map((ms) => ms / 20));
    }
  }, 60_000);

  test("a key cycle that changes the buffer fails the sample instead of being timed", async () => {
    const text = "Line 000000 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx\nLine 000001 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx\n";
    const balanced: ModeCase = { mode: "insert", enter: ["i"], keys: ["a", "s", "Backspace", "Backspace"] };
    const growing: ModeCase = { mode: "insert", enter: ["i"], keys: ["a", "s", "d", "Backspace"] };
    const { editor, server } = await makeStartedEditor();
    try {
      const ms = await pressKeys(editor, text, balanced, 8);
      expect(typeof ms).toBe("number");
      await expect(pressKeys(editor, text, growing, 8)).rejects.toThrow("changed the editor state");
    } finally {
      try { await server.shutdown(); } catch { /* best-effort */ }
    }
  }, 60_000);
});

// ── B2 — heavy commands ───────────────────────────────────────────────────

/** Define a stand-in for `word-before-cursor`, the function that `snippet-try-expand` calls and that does not exist in src/ on this commit. */
function withWordBeforeCursor(editor: Editor): void {
  editor.getInterpreter().defineBuiltin("word-before-cursor", () => {
    const model = editor.getModel();
    const line = model.currentBuffer?.getLine(model.cursorPosition.line);
    const before = line && line._tag === "Right" ? line.right.slice(0, model.cursorPosition.column) : "";
    const word = /[A-Za-z0-9-]+$/.exec(before);
    return Either.right(createString(word ? word[0] : ""));
  });
}

describe("RFC-044 B2 — heavy commands", () => {
  test("one row per command; a row either has samples or says why it did not run", async () => {
    const rows = await runHeavyBench({
      warmup: 1, runs: 2,
      ops: { "enter-hook": 2, "tab-snippet": 2, "completion-build": 1, "open-file": 1 },
    });
    expect(rows.map((r) => r.name)).toEqual(["enter-hook", "tab-snippet", "completion-build", "open-file"]);
    for (const r of rows) {
      expect(r.workload).toMatch(/^heavy-commands:v1:[0-9a-f]{12}$/);
      if (r.ran) expectSamples([r], ["wall_ms", "ms_per_op"], 2);
      else {
        expect(r.metrics).toEqual([]);
        expect(typeof r.error).toBe("string");
        expect(r.error!.length).toBeGreaterThan(0);
      }
    }
    for (const name of ["enter-hook", "completion-build", "open-file"]) {
      expect(rows.find((r) => r.name === name)!.ran).toBe(true);
    }
  }, 60_000);

  test("Tab with a snippet does not run on this commit, and the row names the missing function", async () => {
    isolateHome();
    installSnippet();
    const { editor, server } = await makeStartedEditor();
    try {
      const row = await tabSnippetRow(editor, 2, { warmup: 1, runs: 2 });
      expect(row.ran).toBe(false);
      expect(row.error).toContain("falls through to insert-tab");
      expect(row.error).toContain("word-before-cursor");
    } finally {
      try { await server.shutdown(); } catch { /* best-effort */ }
    }
  }, 60_000);

  test("with the missing function in place the row measures the Tab that expands the snippet", async () => {
    isolateHome();
    installSnippet();
    const { editor, server } = await makeStartedEditor();
    try {
      withWordBeforeCursor(editor);
      const row = await tabSnippetRow(editor, 3, { warmup: 1, runs: 2 });
      // The expansion needs the stand-in. When src/ defines word-before-cursor itself, the stand-in above replaces it; either way the Tab must expand.
      expect(row.ran).toBe(true);
      expectSamples([row], ["wall_ms"], 2);
      expect(row.ops).toBe(3);
    } finally {
      try { await server.shutdown(); } catch { /* best-effort */ }
    }
  }, 60_000);

  test("an Enter whose hook does not continue the list fails the sample", async () => {
    const { editor, server } = await makeStartedEditor();
    try {
      expect(typeof (await enterHook(editor, 2))).toBe("number");
      // A hook that does nothing stands in for a broken one: the handler calls the global name.
      const shadowed = editor.getInterpreter().execute('(defun post-newline-hook () nil)');
      expect(shadowed._tag).toBe("Right");
      await expect(enterHook(editor, 2)).rejects.toThrow("Enter 0: the cursor is at line 5 column 0, expected line 5 column 2 (after the bullet)");
    } finally {
      try { await server.shutdown(); } catch { /* best-effort */ }
    }
  }, 60_000);

  test("the completion build must return hashmaps with a string value", () => {
    const good = { type: "list", value: [{ type: "hashmap", value: new Map([["value", { type: "string", value: "find-file" }]]) }] };
    expect(candidateNames(good)).toEqual(["find-file"]);
    expect(() => candidateNames({ type: "number", value: 3 })).toThrow("did not return a list");
    expect(() => candidateNames({ type: "list", value: [{ type: "string", value: "find-file" }] })).toThrow("not a hashmap");
  });
});

// ── B3 — the same program on both evaluators ──────────────────────────────

describe("RFC-044 B3 — the same program on both evaluators", () => {
  test("four programs (five rows), each with sync, async and the ratio", async () => {
    const rows = await runSyncAsyncBench({ steps: 50, warmup: 1, runs: 2 });
    expect(rows.map((r) => r.name)).toEqual(["arithmetic", "tail-loop", "mapcar", "filter", "small-calls"]);
    expectSamples(rows, ["sync_ms", "async_ms", "async_over_sync"], 2);
    for (const r of rows) expect(r.workload).toMatch(/^sync-vs-async:v1:[0-9a-f]{12}$/);
    // The identity follows the program: another step count is another work.
    const small = await runSyncAsyncBench({ steps: 49, warmup: 1, runs: 1 });
    expect(small[0]!.workload).not.toBe(rows[0]!.workload);
    for (const r of rows) {
      expect(r.ops).toBe(50);
      const [sync, async, ratio] = r.metrics as [Metric, Metric, Metric];
      expect(ratio.samples).toEqual(async.samples.map((ms, i) => ms / sync.samples[i]!));
    }
  }, 60_000);

  test("every program has a finite expected result, and it is what the interpreters return at 10,000 steps", () => {
    for (const name of ["arithmetic", "tail-loop", "mapcar", "filter", "small-calls"]) {
      const expected = expectedResult(name, 10_000);
      for (const v of Array.isArray(expected) ? [expected[0], expected[expected.length - 1]] : [expected]) {
        expect(Number.isFinite(v)).toBe(true);
      }
    }
    expect(expectedResult("arithmetic", 10_000)).toBe(950538);
    expect(expectedResult("tail-loop", 10_000)).toBe(10_000);
    expect(expectedResult("small-calls", 10_000)).toBe(10_000);
    expect(expectedResult("mapcar", 4)).toEqual([1, 4, 9, 16]);
    expect(expectedResult("filter", 7)).toEqual([2, 4, 6]);
    expect(() => expectedResult("nope", 1)).toThrow();
  });

  test("two lists of equal length with other content are not equal, and NaN and Infinity are never a result", () => {
    const list = (xs: number[]) => ({ type: "list", value: xs.map((x) => ({ type: "number", value: x })) });
    expect(tlispEqual(list([1, 4, 9]), list([1, 4, 9]))).toBe(true);
    expect(tlispEqual(list([1, 4, 9]), list([1, 4, 8]))).toBe(false);
    expect(tlispEqual(list([1, 4, 9]), list([1, 4, 9, 16]))).toBe(false);
    const num = (x: number) => ({ type: "number", value: x });
    expect(tlispEqual(num(Number.NaN), num(Number.NaN))).toBe(false);
    expect(tlispEqual(num(Number.POSITIVE_INFINITY), num(Number.POSITIVE_INFINITY))).toBe(false);
    expect(() => numbersOf(num(Number.NaN), "x")).toThrow("finite number");
    expect(() => numbersOf(num(Number.POSITIVE_INFINITY), "x")).toThrow("finite number");
    expect(() => numbersOf({ type: "string", value: "1" }, "x")).toThrow();
    expect(numbersEqual([2, 4], [2, 4])).toBe(true);
    expect(numbersEqual([2, 4], [2, 5])).toBe(false);
    expect(numbersEqual([2, 4], [2, 4, 6])).toBe(false);
    expect(numbersEqual(5, 5)).toBe(true);
  });

  test("the T-Lisp programs return the expected results at 10,000 steps, on both evaluators", async () => {
    const rows = await runSyncAsyncBench({ steps: 10_000, warmup: 1, runs: 1 });
    expect(rows.every((r) => r.ran)).toBe(true);
  }, 120_000);
});

// ── B6 and B7 — memory ────────────────────────────────────────────────────

describe("RFC-044 B6 and B7 — memory", () => {
  test("a reading is the live heap at an observation point (a collection, then the reading), minus the heap before", () => {
    expect(liveReadings(100, [100, 500, 1300, 1500])).toEqual([0, 400, 1200, 1400]);
    expect(liveReadings(10, [])).toEqual([]);
    expect(spread([3, 9, 5])).toBe(6);
    expect(spread([])).toBe(0);
  });

  test("the deep recursion observes at about five depths on the way down, and always at the last frame", () => {
    expect(deepObservations(5000)).toEqual({ entries: 6, step: 1000 });
    expect(observedDepths(5000, 1000)).toEqual([5000, 4000, 3000, 2000, 1000, 0]);
    // A depth that the step does not divide: the last frame (0) is still observed.
    expect(observedDepths(11, observationStep(11))).toEqual([10, 8, 6, 4, 2, 0]);
    expect(observedDepths(3, observationStep(3))).toEqual([3, 2, 1, 0]);
    expect(deepObservations(100)).toEqual({ entries: 6, step: 20 });
    expect(sumTo(5000)).toBe(12_502_500);
  });

  // Every observation collects a heap that the editors of the earlier tests of this file made large (about 20 MB per started editor on this code), so the readings of a small run move by up to 1 MB for reasons that are not the program. The sizes here are the smallest whose reading stands out of that: the assertions are those the benchmark makes, at its own tolerance.

  test("the tail loop gives one row per evaluator and size, each sample paired with a zero-step control", async () => {
    const rows = await runTailLoopBench({ steps: [1000], warmup: 1, runs: 1 });
    expect(rows.map((r) => r.name)).toEqual(["sync-1000", "async-1000"]);
    expectSamples(rows, TAIL_METRICS, 1);
    for (const r of rows) {
      expect(r.ops).toBe(1000);
      expect(r.workload).toMatch(/^tail-loop:v2:[0-9a-f]{12}$/);
      const m = (metric: string) => metricOf(r, metric)!.samples[0]!;
      // The adjusted value of a sample is its run minus its control.
      expect(m("retained_adjusted_bytes")).toBe(m("retained_bytes") - m("control_retained_bytes"));
      expect(m("live_at_last_step_adjusted_bytes")).toBe(m("live_at_last_step_bytes") - m("control_live_at_last_step_bytes"));
      expect(r.notes?.controlSpreadBytes).toBe(0);
      // The program's time is the whole run without the collections of the observations.
      expect(m("program_ms")).toBeLessThanOrEqual(m("wall_ms"));
    }
    // The sync loop keeps within a few KiB of nothing at its last step. The async loop does not: its live heap at the last step grows with the steps.
    expect(Math.abs(metricOf(rows[0]!, "live_at_last_step_adjusted_bytes")!.median)).toBeLessThan(CONTROL_SPREAD_LIMIT_BYTES);
    expect(metricOf(rows[1]!, "live_at_last_step_adjusted_bytes")!.median).toBeGreaterThan(CONTROL_SPREAD_LIMIT_BYTES);
    expect(new Set(rows.map((r) => r.workload)).size).toBe(2);
  }, 240_000);

  test("deep recursion gives one row per evaluator; the frames hold live memory at the deepest point, more on the async evaluator", async () => {
    const rows = await runDeepRecursionBench({ depth: 5000, warmup: 1, runs: 1 });
    expect(rows.map((r) => r.name)).toEqual(["sync", "async"]);
    expectSamples(rows, DEEP_METRICS, 1);
    for (const r of rows) {
      expect(r.notes?.depthReached).toBe(5000);
      expect(r.workload).toMatch(/^deep-recursion:v2:[0-9a-f]{12}$/);
      expect(r.notes?.observations).toBe(7);
      const m = (metric: string) => metricOf(r, metric)!.samples[0]!;
      expect(m("live_at_deepest_adjusted_bytes")).toBe(m("live_at_deepest_bytes") - m("control_live_at_top_bytes"));
      // The live heap at the deepest point, with the drift of the reading taken off: megabytes, not noise.
      expect(m("live_at_deepest_adjusted_bytes")).toBeGreaterThan(1_000_000);
      expect(String(r.notes?.liveByDepth).split("; ")).toHaveLength(6);
      expect(r.notes?.liveByDepth).toMatch(/^5000 frames: -?\d+ bytes \(p95 -?\d+\)/);
    }
    // The async evaluator holds much more per frame than the sync one.
    expect(metricOf(rows[1]!, "live_at_deepest_adjusted_bytes")!.median).toBeGreaterThan(3 * metricOf(rows[0]!, "live_at_deepest_adjusted_bytes")!.median);
    expect(new Set(rows.map((r) => r.workload)).size).toBe(2);
  }, 240_000);
});

// ── section 6: the debugger state of a record ─────────────────────────────

describe("RFC-044 §6 — the debugger state is read from the benchmark's own editors", () => {
  test("no editor made: interpreter. Editors made: editor, with the reports of that benchmark only. A report: refused.", async () => {
    const since = editorCount();
    expect(debuggerObservation(since)).toBeUndefined();
    expect(debuggerStateOf("sync-vs-async", since)).toEqual({ phase1: "interpreter", reportsOpened: null });
    const { editor, server } = await makeStartedEditor();
    try {
      expect(debuggerObservation(since)).toEqual({ phase1: "editor", reportsOpened: 0 });
      expect(debuggerStateOf("keys-modes", since)).toEqual({ phase1: "editor", reportsOpened: 0 });
      // A window that stops before this editor saw nothing of it.
      expect(debuggerObservation(since + 1)).toBeUndefined();
      // An error report buffer in an editor of the window: the benchmark did not measure a path with the debugger out of the way.
      editor.createBuffer("*Backtrace:7*", "a report");
      expect(debuggerObservation(since)).toEqual({ phase1: "editor", reportsOpened: 1 });
      expect(() => debuggerStateOf("keys-modes", since)).toThrow("1 error report(s) opened");
      editor.killBuffer("*Backtrace:7*");
      expect(debuggerObservation(since)).toEqual({ phase1: "editor", reportsOpened: 0 });
    } finally {
      try { await server.shutdown(); } catch { /* best-effort */ }
    }
  }, 60_000);

  test("e2e is asked through the number its daemon reported; the suite is not observed", () => {
    const saved = globalThis.__tmaxBenchE2eReports;
    try {
      globalThis.__tmaxBenchE2eReports = 0;
      expect(debuggerStateOf("e2e", 0)).toEqual({ phase1: "editor", reportsOpened: 0 });
      globalThis.__tmaxBenchE2eReports = 2;
      expect(() => debuggerStateOf("e2e", 0)).toThrow("2 error report(s) opened in the daemon");
      globalThis.__tmaxBenchE2eReports = undefined;
      expect(() => debuggerStateOf("e2e", 0)).toThrow("was not read");
    } finally {
      globalThis.__tmaxBenchE2eReports = saved;
    }
    expect(debuggerStateOf("suite-time", 0)).toEqual({ phase1: "not observed", reportsOpened: null });
  });
});
