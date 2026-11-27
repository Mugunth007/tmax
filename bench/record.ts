/**
 * @file record.ts
 * @description `bench record` and `bench check` (RFC-044 §6, §7 and §10 piece 6).
 *
 * `record` runs benchmarks under the sampling rule (warm-up runs, then
 * measured runs), writes one result file per benchmark under
 * `bench/results/`, and with `--baseline` writes the files that later runs
 * are compared to. `check` compares the newest result of each benchmark with
 * its baseline and prints the table with the limits of RFC-044 §7.
 *
 * The seven older microbenchmarks keep their own entry points and floors
 * (`bun run bench`, the CI-style regression check). Here each one is a
 * workload function that returns its wall time, called once per run.
 */

import { runBufferBench } from "./micro-buffer.ts";
import { runE2EBench } from "./micro-e2e.ts";
import { runKeynormBench } from "./micro-keynorm.ts";
import { measureMinibufferOnce } from "./micro-minibuffer.ts";
import { runRenderBench } from "./micro-render.ts";
import { measureStartupOnce } from "./micro-startup.ts";
import { runTLispBench } from "./micro-tlisp.ts";
import { runHeavyBench } from "./micro-heavy.ts";
import { runKeymodesBench } from "./micro-keymodes.ts";
import { runDeepRecursionBench, runTailLoopBench } from "./micro-memory.ts";
import { runSyncAsyncBench } from "./micro-syncasync.ts";
import { runSuiteOnce, sampleSuite } from "./suite-time.ts";
import type { BenchResult, BenchSize } from "./output.ts";
import { loadavg } from "os";
import { DEFAULT_MEASURED_RUNS, DEFAULT_WARMUP_RUNS, LOAD_LIMIT, beginRecord, listResultFiles, readRecord, resolveRecords, sample, writeRecord, type BenchRow, type SampleOptions } from "./results.ts";
import { compareRecords, countVerdicts, formatCheck, isFailure, isUnjudged, type CheckRow } from "./check.ts";

/** What one benchmark returns to `record`. */
export interface Recorded {
  readonly rows: readonly BenchRow[];
  readonly warmupRuns: number;
  readonly measuredRuns: number;
  /** The complete output of a child process, when the benchmark ran one. */
  readonly output?: string;
}

/** `suite` says how many times the suite runs (warm-up, then measured). Every other benchmark takes `warmup` and `runs`. */
export interface SuiteCounts {
  readonly timeoutMs?: number;
  readonly warmup: number;
  readonly runs: number;
}

export type RecordRun = (opts: SampleOptions & { suite: SuiteCounts }) => Promise<Recorded>;

const SIZES: readonly BenchSize[] = ["small", "medium", "large"];

/** An older microbenchmark with three sizes: one row per size. */
function sized(run: (size: BenchSize) => Promise<BenchResult> | BenchResult): RecordRun {
  return async (opts) => {
    const rows: BenchRow[] = [];
    for (const size of SIZES) {
      const wall = await sample(async () => (await run(size)).wallMs, opts);
      rows.push({ name: size, ran: true, metrics: [wall] });
    }
    return { rows, warmupRuns: opts.warmup!, measuredRuns: opts.runs! };
  };
}

/** An older microbenchmark whose workload does not depend on a size: one row. */
function unsized(row: string, run: () => Promise<BenchResult> | BenchResult): RecordRun {
  return async (opts) => {
    const wall = await sample(async () => (await run()).wallMs, opts);
    return {
      rows: [{ name: row, ran: true, metrics: [wall] }],
      warmupRuns: opts.warmup!,
      measuredRuns: opts.runs!,
    };
  };
}

function sampled(run: (opts: SampleOptions) => Promise<BenchRow[]>): RecordRun {
  return async (opts) => ({ rows: await run(opts), warmupRuns: opts.warmup!, measuredRuns: opts.runs! });
}

/**
 * Every benchmark that `record` can write a result file for, in the order
 * they run. The RFC-044 ids are: B1 `keys-modes`, B2 `heavy-commands`,
 * B3 `sync-vs-async`, B4 `startup`, B5 `e2e`, B6 `tail-loop`, B7
 * `deep-recursion`, M6 `suite-time`. The suite runs last: it loads the
 * machine for many minutes and must not sit under the other measurements.
 */
export const RECORDABLE: readonly { readonly name: string; readonly run: RecordRun }[] = [
  { name: "keys-modes", run: sampled((o) => runKeymodesBench(o)) },
  { name: "heavy-commands", run: sampled((o) => runHeavyBench(o)) },
  { name: "sync-vs-async", run: sampled((o) => runSyncAsyncBench(o)) },
  { name: "tail-loop", run: sampled((o) => runTailLoopBench(o)) },
  { name: "deep-recursion", run: sampled((o) => runDeepRecursionBench(o)) },
  { name: "buffer", run: sized(runBufferBench) },
  { name: "tlisp", run: unsized("execute", () => runTLispBench("small")) },
  { name: "e2e", run: sized(runE2EBench) },
  { name: "minibuffer", run: unsized("cached-refresh", measureMinibufferOnce) },
  { name: "render", run: sized(runRenderBench) },
  { name: "startup", run: unsized("start-editor", measureStartupOnce) },
  { name: "keynorm", run: sized(runKeynormBench) },
  {
    name: "suite-time",
    // One run by default (the order for the baseline says "take it once"); explicit --warmup and --runs are honored.
    run: async (opts) => sampleSuite({ warmup: opts.suite.warmup, runs: opts.suite.runs }, (o) => runSuiteOnce(o)),
  },
];

/**
 * The arguments that `record` and `measure` share: benchmark names, and
 * counts that may be raised but not lowered (RFC-044 §6). `--baseline` is
 * for `record` only. Returns the reason when the arguments are not allowed.
 */
export function parseRunArgs(
  argv: readonly string[],
  baseline: boolean,
  usage: string,
): { names: string[]; counts: { warmup?: number; runs?: number } } | string {
  const counts: { warmup?: number; runs?: number } = {};
  for (const arg of argv) {
    const m = /^--(warmup|runs)=(\d+)$/.exec(arg);
    if (m) {
      const value = Number(m[2]);
      const isWarmup = m[1] === "warmup";
      const least = isWarmup ? DEFAULT_WARMUP_RUNS : DEFAULT_MEASURED_RUNS;
      if (value < least) return `${isWarmup ? "--warmup" : "--runs"} must be at least ${least} (RFC-044 §6)`;
      counts[isWarmup ? "warmup" : "runs"] = value;
    } else if (arg === "--baseline") {
      if (!baseline) return "--baseline is an option of `bench record`; `bench measure` writes nothing";
    } else if (arg.startsWith("--")) {
      return `unknown option "${arg}" (known: --baseline for record, --warmup=N, --runs=N)`;
    }
  }
  const names = argv.filter((a) => !a.startsWith("--"));
  for (const name of names) {
    if (!isRecordable(name)) return `unknown benchmark "${name}"\n\n${usage}`;
  }
  return { names, counts };
}

export function isRecordable(name: string): boolean {
  return RECORDABLE.some((r) => r.name === name);
}

export interface RecordOptions extends SampleOptions, Omit<SuiteCounts, "warmup" | "runs"> {
  readonly baseline: boolean;
}

function fmt(m: { median: number; p95: number; unit: string }): string {
  const digits = Math.abs(m.median) >= 1000 ? 0 : Math.abs(m.median) >= 10 ? 1 : 3;
  return `${m.median.toFixed(digits)} ${m.unit} (p95 ${m.p95.toFixed(digits)})`;
}

/** Run one benchmark under the sampling rule. Returns its rows and the lines that summarize them. Nothing is written. */
export async function measureOne(
  name: string,
  warmup: number,
  runs: number,
  suite: SuiteCounts = { warmup: 0, runs: 1 },
): Promise<{ recorded: Recorded; lines: readonly string[] }> {
  const entry = RECORDABLE.find((r) => r.name === name);
  if (!entry) throw new Error(`bench: unknown benchmark "${name}"`);
  const recorded = await entry.run({ warmup, runs, suite });
  if (recorded.output) process.stdout.write(recorded.output);
  const load = loadavg();
  const above2 = load.some((v) => v > LOAD_LIMIT);
  const lines = [
    `${name}  (measured, not written; ${recorded.warmupRuns} warm-up run(s), ${recorded.measuredRuns} measured run(s); `
      + `load ${load.map((v) => v.toFixed(2)).join(" / ")}${above2 ? ", ABOVE 2" : ""})`,
    ...recorded.rows.map((row) => rowLine(row)),
  ];
  return { recorded, lines };
}

/** `bench record`: measure, then write the result file. Returns the lines to print. */
export async function recordOne(name: string, opts: RecordOptions): Promise<string[]> {
  const warmup = opts.warmup ?? DEFAULT_WARMUP_RUNS;
  const runs = opts.runs ?? DEFAULT_MEASURED_RUNS;
  const open = beginRecord();
  const { recorded } = await measureOne(name, warmup, runs, { timeoutMs: opts.timeoutMs, warmup: opts.warmup ?? 0, runs: opts.runs ?? 1 });
  const { record, path } = writeRecord(open, name, recorded.rows, {
    warmupRuns: recorded.warmupRuns,
    measuredRuns: recorded.measuredRuns,
    baseline: opts.baseline,
  });
  const first = `\n${name} → ${path}  (load ${record.loadAverage.map((v) => v.toFixed(2)).join(" / ")}${record.loadAbove2 ? ", ABOVE 2" : ""})`;
  return [first, ...record.rows.map(rowLine)];
}

function rowLine(row: BenchRow): string {
  return row.ran
    ? `  ${row.name.padEnd(20)} ${row.metrics.map(fmt).join(" | ")}`
    : `  ${row.name.padEnd(20)} NOT RUN: ${row.error}`;
}

export interface CheckOutcome {
  readonly lines: readonly string[];
  /** Rows that break a limit of §7, or whose limited workload did not run. Exit code 1. */
  readonly failed: number;
  /** Rows and benchmarks that cannot be judged (no baseline, too few samples, not comparable, no result after the baseline). Exit code 2. */
  readonly unjudged: number;
}

/**
 * `bench check`: the newest result of each benchmark against its baseline,
 * with the limits of §7. A benchmark with only a baseline has nothing to
 * compare yet; that is said and counts as not judged, it is not a pass.
 */
export function checkAll(): CheckOutcome {
  const rows: CheckRow[] = [];
  const lines: string[] = [];
  let unjudged = 0;
  let compared = 0;
  let loaded = 0;
  for (const entry of listResultFiles()) {
    const { newest, baseline } = resolveRecords(entry);
    if (!newest) {
      lines.push(`${entry.benchmark}: only a baseline result (${baselineName(baseline)}); there is no result after it to compare with`);
      unjudged += 1;
      continue;
    }
    if (!baseline) {
      lines.push(`${entry.benchmark}: results, but no baseline result under bench/results/`);
      unjudged += 1;
      continue;
    }
    const newestRecord = readRecord(newest);
    const baselineRecord = readRecord(baseline);
    compared += 1;
    if (newestRecord.loadAbove2 || baselineRecord.loadAbove2) loaded += 1;
    rows.push(...compareRecords(newestRecord, baselineRecord));
  }
  if (rows.length > 0) lines.push(formatCheck(rows));
  if (loaded > 0) {
    lines.push(
      `\n${loaded} of ${compared} comparison(s) use a record taken with a load average above 2 (the file says loadAbove2: true): `
      + "RFC-044 §6 asks for nothing else running. Their timing differences are not a controlled comparison; "
      + "re-record both sides on a quiet machine before a verdict on them is relied on.",
    );
  }
  const counts = countVerdicts(rows);
  const failed = rows.filter((r) => isFailure(r.verdict)).length;
  unjudged += rows.filter((r) => isUnjudged(r.verdict)).length;
  lines.push(
    `\n${rows.length} rows: ${counts.PASS} PASS, ${counts.FAIL} FAIL, ${counts["NOT RUN"]} NOT RUN, `
    + `${counts["NO BASELINE"]} NO BASELINE, ${counts["TOO FEW SAMPLES"]} TOO FEW SAMPLES, `
    + `${counts["NOT COMPARABLE"]} NOT COMPARABLE, ${counts["NO LIMIT"]} without a limit in RFC-044 §7`,
  );
  return { lines, failed, unjudged };
}

function baselineName(path: string | undefined): string {
  return path ? path.split("/").pop() ?? path : "none";
}
