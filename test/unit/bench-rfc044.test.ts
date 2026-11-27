/**
 * @file bench-rfc044.test.ts
 * @description Unit tests for the RFC-044 benchmarks (BENCH ORDER "TESTS").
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
import { mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import type { Editor } from "../../src/editor/editor.ts";
import { Either } from "../../src/utils/task-either.ts";
import { createString } from "../../src/tlisp/values.ts";
import { makeStartedEditor, isolateHome } from "../../bench/editor-harness.ts";
import {
  candidateNames,
  enterHook,
  installSnippet,
  runHeavyBench,
  tabSnippetRow,
} from "../../bench/micro-heavy.ts";
import { pressKeys, runKeymodesBench, type ModeCase } from "../../bench/micro-keymodes.ts";
import { MEMORY_METRICS, readings, runDeepRecursionBench, runTailLoopBench, sumTo } from "../../bench/micro-memory.ts";
import {
  expectedResult,
  numbersEqual,
  numbersOf,
  runSyncAsyncBench,
  tlispEqual,
} from "../../bench/micro-syncasync.ts";
import { requirePrivateSocket } from "../../bench/private-env.ts";
import { isRecordable, parseRunArgs, RECORDABLE } from "../../bench/record.ts";
import { parseSuiteResult, runSuiteOnce, sampleSuite, type SuiteRun } from "../../bench/suite-time.ts";
import {
  compareRecords,
  countVerdicts,
  formatCheck,
  isFailure,
  isUnjudged,
  LIMITS,
  sampleProblems,
  TAIL_LOOP_GROWTH_LIMIT_BYTES,
  type CheckRow,
  type Verdict,
} from "../../bench/check.ts";
import {
  assertNewFile,
  DEFAULT_MEASURED_RUNS,
  DEFAULT_WARMUP_RUNS,
  listResultFiles,
  median,
  metricOf,
  percentile95,
  resolveRecords,
  resultFileName,
  sample,
  summarize,
  type BenchRecord,
  type BenchRow,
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

  test("record takes names and --baseline; measure refuses --baseline", () => {
    expect(parseRunArgs(["--baseline", "tlisp", "e2e"], true, usage)).toEqual({ names: ["tlisp", "e2e"], counts: {} });
    expect(parseRunArgs([], true, usage)).toEqual({ names: [], counts: {} });
    expect(parseRunArgs(["--baseline"], false, usage)).toContain("--baseline is an option of `bench record`");
  });

  test("counts may be raised and not lowered; unknown options and names are refused", () => {
    expect(parseRunArgs(["--warmup=5", "--runs=10", "tlisp"], true, usage)).toEqual({ names: ["tlisp"], counts: { warmup: 5, runs: 10 } });
    expect(parseRunArgs(["--warmup=2"], true, usage)).toContain("at least 3");
    expect(parseRunArgs(["--runs=4"], true, usage)).toContain("at least 5");
    expect(parseRunArgs(["--nope"], true, usage)).toContain("unknown option");
    expect(parseRunArgs(["nope"], true, usage)).toContain(`unknown benchmark "nope"`);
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
    debugger: "off",
    warmupRuns: opts.warmups ?? DEFAULT_WARMUP_RUNS,
    measuredRuns: opts.measuredRuns ?? DEFAULT_MEASURED_RUNS,
    rows: Object.entries(medians).map(([name, value]) => ({
      name,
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
    const base = timeRecord("suite-time", { "unit-suite": 100 }, BASE);
    expect(verdicts(timeRecord("suite-time", { "unit-suite": 110 }, NEW), base)).toEqual({ "unit-suite": "PASS" });
    expect(verdicts(timeRecord("suite-time", { "unit-suite": 111 }, NEW), base)).toEqual({ "unit-suite": "FAIL" });
  });

  test("a record of one run is TOO FEW SAMPLES: the 10% limit is not judged on one observation", () => {
    const one = { measuredRuns: 1, warmups: 0 };
    const base = timeRecord("suite-time", { "unit-suite": 100 }, BASE, one);
    const newer = timeRecord("suite-time", { "unit-suite": 130 }, NEW, one);
    const rows = compareRecords(newer, base);
    expect(rows[0]!.verdict).toBe("TOO FEW SAMPLES");
    expect(rows[0]!.reason).toContain("at least 3 warm-up runs and 5 measured runs: the newest has 0 and 1, the baseline 0 and 1");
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
    const row = { name: "arithmetic", ran: true, metrics: [summarize("sync_ms", "ms", [1, 1, 1, 1, 1]), summarize("async_ms", "ms", [7, 7, 7, 7, 7])] };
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
    const limited = { ...timeRecord("keys-modes", {}, NEW), rows: [{ name: "normal", ran: true, ops: 1000, metrics: [summarize("sync_ms", "ms", [1, 1, 1, 1, 1])] }] };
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
  function memory(kept: Record<string, number>, opts: Parameters<typeof record>[2] & { ran?: Record<string, boolean> } = {}): BenchRecord {
    const r = record("tail-loop", {}, opts);
    return {
      ...r,
      rows: Object.entries(kept).map(([name, bytes]) => ({
        name,
        ran: opts.ran?.[name] ?? true,
        ops: Number(name.split("-")[1]),
        metrics: [summarize("retained_bytes", "bytes", Array.from({ length: r.measuredRuns }, () => bytes))],
      })),
    };
  }
  const flat = { "sync-1000": 0, "sync-1000000": 4096, "async-1000": -2048, "async-1000000": 8192 };

  test("flat retained memory passes on both evaluators, on the exact end points", () => {
    const rows = compareRecords(memory(flat, { commit: NEW }), memory(flat, { commit: BASE }));
    expect(Object.fromEntries(rows.map((r) => [r.row, r.verdict]))).toEqual({ sync: "PASS", async: "PASS" });
    expect(rows[0]!.newest).toContain("4 KiB growth");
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
    expect(noMetricRows.find((r) => r.row === "sync")!.reason).toContain("has no retained_bytes metric");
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

describe("RFC-044 §9 — a daemon needs a private socket", () => {
  const saved = process.env.TMAX_SOCKET;

  test("no TMAX_SOCKET is refused", () => {
    delete process.env.TMAX_SOCKET;
    expect(() => requirePrivateSocket()).toThrow("TMAX_SOCKET is not set");
  });

  test("a socket inside a live editor's folder is refused", () => {
    process.env.TMAX_SOCKET = "/tmp/tmax-demo/server";
    expect(() => requirePrivateSocket()).toThrow("live editor");
    const uid = process.getuid?.();
    if (uid !== undefined) {
      process.env.TMAX_SOCKET = `/tmp/tmax-${uid}/bench/server`;
      expect(() => requirePrivateSocket()).toThrow("live editor");
    }
  });

  test("a private socket is returned", () => {
    process.env.TMAX_SOCKET = "/private/tmp/tmax-bench-abc/s";
    expect(requirePrivateSocket()).toBe("/private/tmp/tmax-bench-abc/s");
    if (saved === undefined) delete process.env.TMAX_SOCKET;
    else process.env.TMAX_SOCKET = saved;
  });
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
  test("the readings: the deepest point is one observation, the high-water is the largest of all, including a larger reading on the unwind", () => {
    const marks = [100, 500, 900, 1300, 1100, 700];
    // Deepest point is observation 3 (1300); the heap when the program returned (1500) is larger than every observation.
    const r = readings(100, marks, 3, 1600);
    expect(r.deepest).toBe(1200);
    expect(r.highWater).toBe(1500);
    // A reading on the unwind above the deepest point is seen.
    const unwind = readings(100, [100, 900, 1300, 1250, 1400], 2, 1000);
    expect(unwind.deepest).toBe(1200);
    expect(unwind.highWater).toBe(1300);
  });

  test("the tail loop gives one row per evaluator and size", async () => {
    const rows = await runTailLoopBench({ steps: [100, 200], warmup: 1, runs: 2 });
    expect(rows.map((r) => r.name)).toEqual(["sync-100", "sync-200", "async-100", "async-200"]);
    expectSamples(rows, MEMORY_METRICS, 2);
    for (const r of rows) expect(r.ops).toBe(Number(r.name.split("-")[1]));
  }, 60_000);

  test("deep recursion gives one row per evaluator and reports the depth reached", async () => {
    const rows = await runDeepRecursionBench({ depth: 100, warmup: 1, runs: 2 });
    expect(rows.map((r) => r.name)).toEqual(["sync", "async"]);
    expectSamples(rows, MEMORY_METRICS, 2);
    for (const r of rows) expect(r.notes?.depthReached).toBe(100);
    expect(sumTo(100)).toBe(5050);
  }, 60_000);
});
