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

import { loadavg } from "os";
import { debuggerObservation, editorCount } from "./editor-harness.ts";
import type { BenchResult, BenchSize } from "./output.ts";
import { runBufferBench, N as BUFFER_N } from "./micro-buffer.ts";
import { buildKeystrokes, runE2EBench, N as E2E_N } from "./micro-e2e.ts";
import { KEYS, runKeynormBench, N as KEYNORM_N } from "./micro-keynorm.ts";
import { EXPR, measureMinibufferOnce, N as MINIBUFFER_N } from "./micro-minibuffer.ts";
import { runRenderBench, N as RENDER_N, WIDTH, HEIGHT } from "./micro-render.ts";
import { measureStartupOnce, N as STARTUP_N } from "./micro-startup.ts";
import { COMMAND, runTLispBench, N as TLISP_N } from "./micro-tlisp.ts";
import { runHeavyBench } from "./micro-heavy.ts";
import { runKeymodesBench } from "./micro-keymodes.ts";
import { runDeepRecursionBench, runTailLoopBench } from "./micro-memory.ts";
import { runSyncAsyncBench } from "./micro-syncasync.ts";
import { runSuiteOnce, sampleSuite, suiteIdentity } from "./suite-time.ts";
import {
  DEFAULT_MEASURED_RUNS,
  DEFAULT_WARMUP_RUNS,
  LOAD_LIMIT,
  beginRecord,
  type BenchRecord,
  listResultFiles,
  newestByDate,
  readRecord,
  resolveRecords,
  sample,
  workloadId,
  writeRecord,
  RESULTS_DIR,
  type BenchRow,
  type SampleOptions,
} from "./results.ts";
import { checkSuiteBaseline, compareRecords, countVerdicts, formatCheck, isFailure, isUnjudged, type CheckRow } from "./check.ts";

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

/**
 * The work of one row of an older microbenchmark: how many operations a
 * sample times, what they are (for the reader), and `parts`: what the
 * workload identity is made from (the keys, the command, the size), so that
 * it is bound to what the benchmark really runs. `version` is raised by hand
 * when a workload changes in a way `parts` does not show.
 */
export interface Workload {
  readonly ops: number;
  readonly note: string;
  readonly version: number;
  readonly parts: Record<string, unknown>;
}

/** An older microbenchmark with three sizes: one row per size, each with its operation count and identity. */
function sized(
  benchmark: string,
  run: (size: BenchSize) => Promise<BenchResult> | BenchResult,
  work: (size: BenchSize) => Omit<Workload, "parts"> & { parts: (size: BenchSize) => Record<string, unknown> },
): RecordRun {
  return async (opts) => {
    const rows: BenchRow[] = [];
    for (const size of SIZES) {
      const wall = await sample(async () => (await run(size)).wallMs, opts);
      const w = work(size);
      rows.push({
        name: size,
        workload: workloadId(benchmark, w.version, { size, ...w.parts(size) }),
        ops: w.ops,
        ran: true,
        metrics: [wall],
        notes: { workload: w.note },
      });
    }
    return { rows, warmupRuns: opts.warmup!, measuredRuns: opts.runs! };
  };
}

/** An older microbenchmark whose workload does not depend on a size: one row, with its operation count and identity. */
function unsized(
  benchmark: string,
  row: string,
  run: () => Promise<BenchResult> | BenchResult,
  work: Workload,
): RecordRun {
  return async (opts) => {
    const wall = await sample(async () => (await run()).wallMs, opts);
    return {
      rows: [{
        name: row,
        workload: workloadId(benchmark, work.version, work.parts),
        ops: work.ops,
        ran: true,
        metrics: [wall],
        notes: { workload: work.note },
      }],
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
  { name: "buffer", run: sized("buffer", runBufferBench, () => ({ ops: BUFFER_N, version: 1, parts: () => ({ edits: BUFFER_N }), note: `${BUFFER_N} insert/delete pairs` })) },
  { name: "tlisp", run: unsized("tlisp", "execute", () => runTLispBench("small"), { ops: TLISP_N, version: 1, parts: { evaluations: TLISP_N, command: COMMAND }, note: `${TLISP_N} evaluations of ${COMMAND}` }) },
  { name: "e2e", run: sized("e2e", runE2EBench, () => ({ ops: E2E_N, version: 1, parts: () => ({ keys: buildKeystrokes(E2E_N) }), note: `${E2E_N} keys through a daemon over the socket` })) },
  { name: "minibuffer", run: unsized("minibuffer", "cached-refresh", measureMinibufferOnce, { ops: MINIBUFFER_N, version: 1, parts: { calls: MINIBUFFER_N, path: "executeCommandAsync", command: EXPR, cache: "warm" }, note: `${MINIBUFFER_N} cached ${EXPR} calls through executeCommandAsync` }) },
  { name: "render", run: sized("render", runRenderBench, () => ({ ops: RENDER_N, version: 1, parts: () => ({ frames: RENDER_N, width: WIDTH, height: HEIGHT }), note: `${RENDER_N} captureFrame calls, ${WIDTH}x${HEIGHT}` })) },
  { name: "startup", run: unsized("startup", "start-editor", measureStartupOnce, { ops: STARTUP_N, version: 1, parts: { cycles: STARTUP_N }, note: `${STARTUP_N} startEditor cycles; the row is their average` }) },
  { name: "keynorm", run: sized("keynorm", runKeynormBench, () => ({ ops: KEYNORM_N, version: 1, parts: () => ({ keys: [KEYS, KEYNORM_N] }), note: `${KEYNORM_N} keys (${KEYS.join(" ")}) in normal mode` })) },
  {
    name: "suite-time",
    // One run by default (the order for the baseline says "take it once"); explicit --warmup and --runs are honored.
    run: async (opts) => sampleSuite({ warmup: opts.suite.warmup, runs: opts.suite.runs }, (o) => runSuiteOnce(o)),
  },
];

export type RecordCommand = "record" | "measure";

export interface RunArgs {
  readonly names: string[];
  readonly counts: { warmup?: number; runs?: number };
  /** True for `record --baseline`: the files are named as the baseline. Only `record` takes it. */
  readonly baseline: boolean;
}

/**
 * The arguments that `record` and `measure` share: benchmark names, and
 * counts that may be raised but not lowered (RFC-044 §6). `--baseline` is an
 * option of `record` only, and it says how the file is named; `measure`
 * writes nothing and refuses it. Returns the reason when the arguments are
 * not allowed.
 */
export function parseRunArgs(argv: readonly string[], command: RecordCommand, usage: string): RunArgs | string {
  const counts: { warmup?: number; runs?: number } = {};
  let baseline = false;
  for (const arg of argv) {
    const m = /^--(warmup|runs)=(\d+)$/.exec(arg);
    if (m) {
      const value = Number(m[2]);
      const isWarmup = m[1] === "warmup";
      const least = isWarmup ? DEFAULT_WARMUP_RUNS : DEFAULT_MEASURED_RUNS;
      if (value < least) return `${isWarmup ? "--warmup" : "--runs"} must be at least ${least} (RFC-044 §6)`;
      counts[isWarmup ? "warmup" : "runs"] = value;
    } else if (arg === "--baseline") {
      if (command !== "record") return "--baseline is an option of `bench record`; `bench measure` writes nothing";
      baseline = true;
    } else if (arg.startsWith("--")) {
      return `unknown option "${arg}" (known: --baseline for record, --warmup=N, --runs=N)`;
    }
  }
  const names = argv.filter((a) => !a.startsWith("--"));
  for (const name of names) {
    if (!isRecordable(name)) return `unknown benchmark "${name}"\n\n${usage}`;
  }
  return { names, counts, baseline };
}

export function isRecordable(name: string): boolean {
  return RECORDABLE.some((r) => r.name === name);
}

export interface RecordOptions extends SampleOptions, Omit<SuiteCounts, "warmup" | "runs"> {
  readonly baseline: boolean;
  /** The folder the result files go to. Default: bench/results/. */
  readonly dir?: string;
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
): Promise<{ recorded: Recorded; debuggerState: BenchRecord["debugger"]; lines: readonly string[] }> {
  const entry = RECORDABLE.find((r) => r.name === name);
  if (!entry) throw new Error(`bench: unknown benchmark "${name}"`);
  const editorsBefore = editorCount();
  globalThis.__tmaxBenchE2eReports = undefined;
  const recorded = await entry.run({ warmup, runs, suite });
  if (recorded.output) process.stdout.write(recorded.output);
  const debuggerState = debuggerStateOf(name, editorsBefore);
  const load = loadavg();
  const above2 = load.some((v) => v > LOAD_LIMIT);
  const lines = [
    `${name}  (measured, not written; ${recorded.warmupRuns} warm-up run(s), ${recorded.measuredRuns} measured run(s); `
      + `load ${load.map((v) => v.toFixed(2)).join(" / ")}${above2 ? ", ABOVE 2" : ""})`,
    ...recorded.rows.map((row) => rowLine(row)),
  ];
  return { recorded, debuggerState, lines: [...lines, debuggerLine(debuggerState)] };
}

/** `bench record`: measure, then write the result file. Returns the lines to print. */
export async function recordOne(name: string, opts: RecordOptions): Promise<string[]> {
  const warmup = opts.warmup ?? DEFAULT_WARMUP_RUNS;
  const runs = opts.runs ?? DEFAULT_MEASURED_RUNS;
  const open = beginRecord();
  const { recorded, debuggerState } = await measureOne(name, warmup, runs, { timeoutMs: opts.timeoutMs, warmup: opts.warmup ?? 0, runs: opts.runs ?? 1 });
  const { record, path } = writeRecord(open, name, recorded.rows, {
    warmupRuns: recorded.warmupRuns,
    measuredRuns: recorded.measuredRuns,
    baseline: opts.baseline,
    dir: opts.dir,
    debugger: debuggerState,
  });
  const first = `\n${name} → ${path}  (load ${record.loadAverage.map((v) => v.toFixed(2)).join(" / ")}${record.loadAbove2 ? ", ABOVE 2" : ""})`;
  return [first, ...record.rows.map(rowLine), debuggerLine(record.debugger)];
}

function debuggerLine(state: BenchRecord["debugger"]): string {
  return `  debugger: ${state.phase1}, ${state.reportsOpened === null ? "reports not observed" : `${state.reportsOpened} error report(s) opened while the samples ran`}`;
}

function rowLine(row: BenchRow): string {
  return row.ran
    ? `  ${row.name.padEnd(20)} ${row.metrics.map(fmt).join(" | ")}`
    : `  ${row.name.padEnd(20)} NOT RUN: ${row.error}`;
}

/** The last number of error reports the `e2e` benchmark read from its daemon (one benchmark at a time). */
declare global {
  // eslint-disable-next-line no-var
  var __tmaxBenchE2eReports: number | undefined;
}

/**
 * The debugger state of RFC-044 §6 for one record, read after the benchmark
 * ran. The editor benchmarks are observed through the harness (the reports
 * that opened while they ran), `e2e` through its daemon, the suite is not
 * observed. A record in which a report opened is refused: its numbers are
 * those of a path with the error report in the way.
 */
export function debuggerStateOf(name: string, editorsBefore: number | undefined): BenchRecord["debugger"] {
  if (name === "suite-time") return { phase1: "not observed", reportsOpened: null };
  if (name === "e2e") {
    const opened = globalThis.__tmaxBenchE2eReports;
    if (opened === undefined || !Number.isInteger(opened)) {
      throw new Error("e2e: the number of error reports the daemon opened was not read");
    }
    if (opened > 0) throw new Error(`e2e: ${opened} error report(s) opened in the daemon while the keys ran; the row does not measure a path with the debugger out of the way`);
    return { phase1: "editor", reportsOpened: opened };
  }
  // Only the editors this benchmark made (a record runs all benchmarks in one process).
  const observation = debuggerObservation(editorsBefore);
  if (!observation) return { phase1: "interpreter", reportsOpened: null };
  const opened = observation.reportsOpened;
  if (opened > 0) {
    throw new Error(`${name}: ${opened} error report(s) opened while the samples ran; the benchmark does not measure a path with the debugger out of the way`);
  }
  return { phase1: observation.phase1, reportsOpened: opened };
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
export function checkAll(dir: string = RESULTS_DIR): CheckOutcome {
  const rows: CheckRow[] = [];
  const lines: string[] = [];
  let unjudged = 0;
  let compared = 0;
  let loaded = 0;
  for (const entry of listResultFiles(dir)) {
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

/**
 * #408 — the suite-time baseline under `dir`, held against the suite whose identity is
 * `tests` (`bench check` asks this on demand; the unit suite does not). The suite's
 * identity is a digest of the test files, so a branch that added or changed one test
 * file is another suite: there the baseline is said to be not the same work, and a
 * new suite-time baseline is to be recorded. A record that is not in order, or
 * another suite's, is not compared; a baseline file that cannot be read as a record
 * is named, not treated as absent.
 * @returns The lines to print, and how many of them are failures (exit code 1)
 */
export function checkSuiteBaselineOf(dir: string = RESULTS_DIR, tests: string = suiteIdentity()): { lines: string[]; failed: number } {
  const entry = listResultFiles(dir).find((e) => e.benchmark === "suite-time");
  if (!entry || entry.baselineFiles.length === 0) {
    return { lines: ["suite-time baseline: no baseline record under bench/results/ — nothing holds this checkout's suite to the order's record."], failed: 0 };
  }
  let baseline: BenchRecord;
  try {
    baseline = readRecord(newestByDate(entry.baselineFiles) ?? entry.baselineFiles[0]!);
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    return { lines: [`suite-time baseline: FAIL — the baseline file cannot be read as a record: ${why}`], failed: 1 };
  }
  const { problems, sameWork, inOrder, verdict } = checkSuiteBaseline(baseline, tests);
  const said = verdict
    ? "suite-time baseline: a later record of the same suite, with the sampling rule followed, is " + verdict
    : inOrder
      ? "suite-time baseline: not compared with this suite — the baseline is another suite's."
      : sameWork
        ? "suite-time baseline: not compared — the record is not in order."
        : "suite-time baseline: not compared — the record is not in order and is another suite's.";
  return { lines: [...problems.map((problem) => "suite-time baseline: FAIL — " + problem), said], failed: problems.length };
}
