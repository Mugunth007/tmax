/**
 * @file bench-rfc044.test.ts
 * @description Unit tests for the RFC-044 benchmarks (BENCH ORDER "TESTS").
 *
 * Each benchmark module runs once with its smallest size and the result is
 * checked for its shape: the rows, the raw samples, the median and the 95th
 * percentile. The two that start a process (`e2e`, `suite-time`) are not run
 * here; the pure pieces around them are: the sampling rule, the result file
 * name, the limit check of RFC-044 §7, the private-socket guard.
 *
 * Absolute timings and memory numbers are not asserted: they belong in the
 * result files under bench/results/, not in a unit test.
 */

import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { runHeavyBench } from "../../bench/micro-heavy.ts";
import { runKeymodesBench } from "../../bench/micro-keymodes.ts";
import { runDeepRecursionBench, runTailLoopBench } from "../../bench/micro-memory.ts";
import { runSyncAsyncBench } from "../../bench/micro-syncasync.ts";
import { requirePrivateSocket } from "../../bench/private-env.ts";
import { parseSuiteResult } from "../../bench/suite-time.ts";
import { isRecordable, RECORDABLE } from "../../bench/record.ts";
import {
  compareRecords,
  countVerdicts,
  DEFAULT_MEASURED_RUNS,
  DEFAULT_WARMUP_RUNS,
  formatCheck,
  listResultFiles,
  median,
  metricOf,
  percentile95,
  resolveRecords,
  resultFileName,
  sample,
  summarize,
  TAIL_LOOP_GROWTH_LIMIT_BYTES,
  type BenchRecord,
  type BenchRow,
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
});

describe("RFC-044 §7 — the limit check", () => {
  function record(benchmark: string, medians: Record<string, number>, ran: Record<string, boolean> = {}): BenchRecord {
    return {
      schema: 1,
      benchmark,
      commit: "abc1234",
      date: "2026-11-27T00:00:00.000Z",
      machine: { platform: "test", arch: "test", cpu: "test", logicalCpus: 1, memoryBytes: 1 },
      bunVersion: "0.0.0",
      loadAverage: [0, 0, 0],
      loadAverageAtStart: [0, 0, 0],
      loadAbove2: false,
      debugger: "off",
      warmupRuns: 3,
      measuredRuns: 5,
      rows: Object.entries(medians).map(([name, value]) => ({
        name,
        ran: ran[name] ?? true,
        metrics: [summarize("wall_ms", "ms", [value, value, value, value, value])],
      })),
    };
  }

  function verdicts(newest: BenchRecord, baseline: BenchRecord): Record<string, string> {
    return Object.fromEntries(compareRecords(newest, baseline).map((r) => [r.row, r.verdict]));
  }

  test("a key latency at most 5% slower passes, above it fails", () => {
    const base = record("keys-modes", { normal: 100, insert: 100 });
    expect(verdicts(record("keys-modes", { normal: 105, insert: 106 }), base)).toEqual({ normal: "PASS", insert: "FAIL" });
  });

  test("the heavy commands and the startup have the 5% limit", () => {
    expect(verdicts(record("heavy-commands", { "enter-hook": 105 }), record("heavy-commands", { "enter-hook": 100 })))
      .toEqual({ "enter-hook": "PASS" });
    expect(verdicts(record("startup", { "start-editor": 106 }), record("startup", { "start-editor": 100 })))
      .toEqual({ "start-editor": "FAIL" });
  });

  test("the full suite time has the 10% limit", () => {
    expect(verdicts(record("suite-time", { "unit-suite": 110 }), record("suite-time", { "unit-suite": 100 })))
      .toEqual({ "unit-suite": "PASS" });
    expect(verdicts(record("suite-time", { "unit-suite": 111 }), record("suite-time", { "unit-suite": 100 })))
      .toEqual({ "unit-suite": "FAIL" });
  });

  test("a benchmark without a limit in §7 shows the change and gets NO LIMIT", () => {
    const rows = compareRecords(record("buffer", { small: 200 }), record("buffer", { small: 100 }));
    expect(rows[0]!.verdict).toBe("NO LIMIT");
    expect(rows[0]!.changePct).toBe("100.0%");
    expect(rows[0]!.limit).toBe("no limit in RFC-044 §7");
  });

  test("a row that ran without a wall time is NO LIMIT when §7 sets no limit, and all its metrics are shown", () => {
    const row = { name: "arithmetic", ran: true, metrics: [summarize("sync_ms", "ms", [1, 1, 1, 1, 1]), summarize("async_ms", "ms", [7, 7, 7, 7, 7])] };
    const base = { ...record("sync-vs-async", {}), rows: [row] };
    const rows = compareRecords(base, base);
    expect(rows[0]!.verdict).toBe("NO LIMIT");
    expect(rows[0]!.baseline).toContain("1.000 ms");
    expect(rows[0]!.baseline).toContain("7.000 ms");
  });

  test("a limited benchmark whose row ran without a wall time is an error, not a pass", () => {
    const limited = { ...record("keys-modes", {}), rows: [{ name: "normal", ran: true, metrics: [summarize("sync_ms", "ms", [1, 1, 1, 1, 1])] }] };
    expect(() => compareRecords(limited, record("keys-modes", { normal: 100 }))).toThrow("cannot be checked");
  });

  test("a row that did not run is NOT RUN; a baseline without the row is NO BASELINE", () => {
    const base = record("heavy-commands", { "enter-hook": 100 });
    const newest = record("heavy-commands", { "enter-hook": 100, "tab-snippet": 0 }, { "tab-snippet": false });
    expect(verdicts(newest, base)).toEqual({ "enter-hook": "PASS", "tab-snippet": "NOT RUN" });
    expect(verdicts(record("heavy-commands", { "tab-snippet": 5 }), base)).toEqual({ "tab-snippet": "NO BASELINE" });
  });

  test("the tail loop passes while the memory kept does not grow with the steps, and fails on a leak", () => {
    function memory(kept: Record<string, number>): BenchRecord {
      const r = record("tail-loop", {});
      return {
        ...r,
        rows: Object.entries(kept).map(([name, bytes]) => ({
          name,
          ran: true,
          metrics: [summarize("retained_bytes", "bytes", [bytes, bytes, bytes, bytes, bytes])],
        })),
      };
    }
    const flat = memory({ "sync-1000": 0, "sync-1000000": 4096, "async-1000": -2048, "async-1000000": 8192 });
    const rows = compareRecords(flat, flat);
    expect(Object.fromEntries(rows.map((r) => [r.row, r.verdict]))).toEqual({ sync: "PASS", async: "PASS" });

    const leak = memory({
      "sync-1000": 0, "sync-1000000": TAIL_LOOP_GROWTH_LIMIT_BYTES + 1,
      "async-1000": 0, "async-1000000": TAIL_LOOP_GROWTH_LIMIT_BYTES,
    });
    expect(Object.fromEntries(compareRecords(leak, flat).map((r) => [r.row, r.verdict]))).toEqual({ sync: "FAIL", async: "PASS" });
  });

  test("the table names the limit and prints PASS or FAIL per row", () => {
    const rows = compareRecords(
      record("keys-modes", { normal: 110, insert: 100 }),
      record("keys-modes", { normal: 100, insert: 100 }),
    );
    const text = formatCheck(rows);
    expect(text).toContain("PASS");
    expect(text).toContain("FAIL");
    expect(text).toContain("at most 5% slower");
    expect(countVerdicts(rows)).toEqual({ PASS: 1, FAIL: 1, "NOT RUN": 0, "NO BASELINE": 0, "NO LIMIT": 0 });
  });

  test("result files are grouped per benchmark; the newest and the baseline are found by date", () => {
    const dir = mkdtempSync(join(tmpdir(), "tmax-bench-rfc044-test-"));
    try {
      const write = (name: string, date: string) =>
        writeFileSync(join(dir, name), JSON.stringify({ ...record("keys-modes", { normal: 1 }), date }));
      write("keys-modes-baseline-1111111.json", "2026-11-27T10:00:00.000Z");
      write("keys-modes-2222222.json", "2026-11-28T10:00:00.000Z");
      write("startup-baseline-1111111.json", "2026-11-27T10:00:00.000Z");
      writeFileSync(join(dir, "not-a-result.txt"), "x");
      const entries = listResultFiles(dir);
      expect(entries.map((e) => e.benchmark)).toEqual(["keys-modes", "startup"]);
      const keys = entries.find((e) => e.benchmark === "keys-modes")!;
      expect(keys.files.map((f) => f.split("/").pop())).toEqual(["keys-modes-2222222.json"]);
      const resolved = resolveRecords(keys);
      expect(resolved.newest).toEndWith("keys-modes-2222222.json");
      expect(resolved.baseline).toEndWith("keys-modes-baseline-1111111.json");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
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

describe("RFC-044 B1 — keys in every mode", () => {
  test("one row per mode, each with the timed keys per sample", async () => {
    const rows = await runKeymodesBench({ keys: 20, warmup: 1, runs: 2 });
    expect(rows.map((r) => r.name)).toEqual(["normal", "insert", "replace", "visual", "command"]);
    for (const r of rows) {
      expect(r.ran).toBe(true);
      expect(r.ops).toBe(20);
      expect(wall(r).samples).toHaveLength(2);
      for (const s of wall(r).samples) expect(isFiniteNumber(s) && s > 0).toBe(true);
      const perKey = metricOf(r, "ms_per_key")!;
      expect(perKey.samples).toEqual(wall(r).samples.map((ms) => ms / 20));
    }
  }, 60_000);
});

describe("RFC-044 B2 — heavy commands", () => {
  test("one row per command; a row either has samples or says why it did not run", async () => {
    const rows = await runHeavyBench({
      warmup: 1, runs: 2,
      ops: { "enter-hook": 2, "tab-snippet": 2, "completion-build": 1, "open-file": 1 },
    });
    expect(rows.map((r) => r.name)).toEqual(["enter-hook", "tab-snippet", "completion-build", "open-file"]);
    for (const r of rows) {
      if (r.ran) {
        expect(wall(r).samples).toHaveLength(2);
        expect(r.error).toBeUndefined();
      } else {
        expect(r.metrics).toEqual([]);
        expect(typeof r.error).toBe("string");
        expect(r.error!.length).toBeGreaterThan(0);
      }
    }
    for (const name of ["enter-hook", "completion-build", "open-file"]) {
      expect(rows.find((r) => r.name === name)!.ran).toBe(true);
    }
  }, 60_000);
});

describe("RFC-044 B3 — the same program on both evaluators", () => {
  test("four programs (five rows), each with sync, async and the ratio", async () => {
    const rows = await runSyncAsyncBench({ steps: 50, warmup: 1, runs: 2 });
    expect(rows.map((r) => r.name)).toEqual(["arithmetic", "tail-loop", "mapcar", "filter", "small-calls"]);
    for (const r of rows) {
      expect(r.ran).toBe(true);
      expect(r.ops).toBe(50);
      expect(r.metrics.map((m) => m.metric)).toEqual(["sync_ms", "async_ms", "async_over_sync"]);
      for (const m of r.metrics) {
        expect(m.samples).toHaveLength(2);
        for (const s of m.samples) expect(isFiniteNumber(s)).toBe(true);
      }
      const [sync, async, ratio] = r.metrics as [Metric, Metric, Metric];
      expect(ratio.samples).toEqual(async.samples.map((ms, i) => ms / sync.samples[i]!));
    }
  }, 60_000);
});

describe("RFC-044 B6 and B7 — memory", () => {
  const metrics = ["heap_before_bytes", "heap_after_bytes", "retained_bytes", "peak_bytes", "wall_ms"];

  test("the tail loop gives one row per evaluator and size", async () => {
    const rows = await runTailLoopBench({ steps: [100, 200], warmup: 1, runs: 2 });
    expect(rows.map((r) => r.name)).toEqual(["sync-100", "sync-200", "async-100", "async-200"]);
    for (const r of rows) {
      expect(r.ran).toBe(true);
      expect(r.metrics.map((m) => m.metric)).toEqual(metrics);
      for (const m of r.metrics) {
        expect(m.samples).toHaveLength(2);
        for (const s of m.samples) expect(isFiniteNumber(s)).toBe(true);
      }
    }
  }, 60_000);

  test("deep recursion gives one row per evaluator and reports the depth reached", async () => {
    const rows = await runDeepRecursionBench({ depth: 100, warmup: 1, runs: 2 });
    expect(rows.map((r) => r.name)).toEqual(["sync", "async"]);
    for (const r of rows) {
      expect(r.ran).toBe(true);
      expect(r.metrics.map((m) => m.metric)).toEqual(metrics);
      expect(r.notes?.depthReached).toBe(100);
      for (const m of r.metrics) {
        expect(m.samples).toHaveLength(2);
        for (const s of m.samples) expect(isFiniteNumber(s)).toBe(true);
      }
    }
  }, 60_000);
});
