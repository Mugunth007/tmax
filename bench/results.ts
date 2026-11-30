/**
 * @file results.ts
 * @description RFC-044 result records — the sampling rule (§6), the
 * environment record, the result file under `bench/results/`, and the limit
 * check of §7.
 *
 * A benchmark run through `bench record` calls its workload at least
 * `DEFAULT_WARMUP_RUNS` times without recording, then at least
 * `DEFAULT_MEASURED_RUNS` times. Every raw sample is kept in the result file
 * together with its median and its 95th percentile.
 *
 * One file per benchmark and commit:
 *   <benchmark>-<commit>.json            a run after a change
 *   <benchmark>-baseline-<commit>.json   the run that later runs compare to
 *
 * Every record says what the debugger was while the samples ran
 * (`debugger`: read from the editors, see `editor-harness.ts`).
 *
 * The comparison of a newest record with its baseline, under the limits of
 * §7, is in `check.ts`.
 */

import { spawnSync } from "child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "fs";
import { arch, cpus, loadavg, platform, totalmem } from "os";
import { dirname, join } from "path";
import { fileURLToPath } from "url";

/** Warm-up runs before the first recorded sample (RFC-044 §6: at least 3). */
export const DEFAULT_WARMUP_RUNS = 3;
/** Recorded samples per row (RFC-044 §6: at least 5). */
export const DEFAULT_MEASURED_RUNS = 5;
/** A load average above this marks a result as taken under load (§6). */
export const LOAD_LIMIT = 2;

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
export const RESULTS_DIR = join(REPO_ROOT, "bench", "results");

/** Paths whose uncommitted change would make a commit label a lie. */
const MEASURED_PATHS = ["src", "bench", "scripts", "tmax-use", "package.json", "bun.lock"] as const;

export interface SampleOptions {
  readonly warmup?: number;
  readonly runs?: number;
}

/** One measured quantity: the raw samples plus their median and 95th percentile. */
export interface Metric {
  readonly metric: string;
  readonly unit: string;
  readonly samples: readonly number[];
  readonly median: number;
  readonly p95: number;
}

export type NoteValue = string | number | boolean | null;

/**
 * The identity of the work a row does: the benchmark's name, a version, and
 * a digest of what is really run (the keys, the program, the evaluator, the
 * observation points). Two rows are the same work only when their identities
 * are equal, and `bench check` compares only rows that are. The digest is
 * made from the same strings the benchmark runs, so it cannot drift from the
 * code; `version` is raised by hand when a workload changes in a way the
 * strings do not show.
 */
export function workloadId(name: string, version: number, parts: unknown): string {
  const digest = new Bun.CryptoHasher("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 12);
  return `${name}:v${version}:${digest}`;
}

/** One row of a benchmark. `ran` is false when the workload could not run at all. */
export interface BenchRow {
  readonly name: string;
  /** What the row runs, from `workloadId`. Two records are compared only where it is equal. */
  readonly workload: string;
  /** Number of operations (keys, commands, steps) in one sample. */
  readonly ops?: number;
  readonly ran: boolean;
  /** Why the row did not run. Present only when `ran` is false. */
  readonly error?: string;
  readonly metrics: readonly Metric[];
  readonly notes?: Record<string, NoteValue>;
}

export interface MachineInfo {
  readonly platform: string;
  readonly arch: string;
  readonly cpu: string;
  readonly logicalCpus: number;
  readonly memoryBytes: number;
}

/** The content of one result file. */
export interface BenchRecord {
  readonly schema: 1;
  readonly benchmark: string;
  readonly commit: string;
  readonly date: string;
  readonly machine: MachineInfo;
  readonly bunVersion: string;
  /** Load average when the record was written. */
  readonly loadAverage: readonly number[];
  /** Load average when the benchmark started. */
  readonly loadAverageAtStart: readonly number[];
  /** True when either load average is above 2. The numbers are less trustworthy then. */
  readonly loadAbove2: boolean;
  /**
   * The debugger state of RFC-044 §6, read and not assumed.
   * - `phase1`: "editor" when the error report of RFC-043 phase 1 is in the
   *   measured editors (it has no switch and acts on an unhandled error of a
   *   command); "interpreter" when only interpreters ran (no report can
   *   open); "not observed" for the suite.
   * - `reportsOpened`: the error reports that opened while the samples ran
   *   (null when not observed). RFC-044 groups 1 and 2 want the debugger out
   *   of the way: a record with a report opened is refused.
   */
  readonly debugger: {
    readonly phase1: "editor" | "interpreter" | "not observed";
    readonly reportsOpened: number | null;
  };
  readonly warmupRuns: number;
  readonly measuredRuns: number;
  readonly rows: readonly BenchRow[];
}

/** The 95th percentile by the nearest-rank method: the smallest sample that is at or above 95% of the samples. */
export function percentile95(sorted: readonly number[]): number {
  if (sorted.length === 0) throw new Error("percentile95 of no samples");
  const rank = Math.ceil(0.95 * sorted.length);
  return sorted[Math.min(sorted.length, Math.max(1, rank)) - 1]!;
}

export function median(sorted: readonly number[]): number {
  if (sorted.length === 0) throw new Error("median of no samples");
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

function sortedNumbers(samples: readonly number[]): number[] {
  for (const s of samples) {
    if (typeof s !== "number" || !Number.isFinite(s)) {
      throw new Error(`sample is not a finite number: ${String(s)}`);
    }
  }
  return [...samples].sort((a, b) => a - b);
}

/** Summarize raw samples: the samples are copied, never rounded. */
export function summarize(metric: string, unit: string, samples: readonly number[]): Metric {
  const sorted = sortedNumbers(samples);
  return { metric, unit, samples: [...samples], median: median(sorted), p95: percentile95(sorted) };
}

/**
 * Call `fn` (it returns one wall time in ms) `warmup` times without recording,
 * then `runs` times with recording.
 */
export async function sample(
  fn: () => number | Promise<number>,
  opts: SampleOptions = {},
): Promise<Metric> {
  const warmup = opts.warmup ?? DEFAULT_WARMUP_RUNS;
  const runs = opts.runs ?? DEFAULT_MEASURED_RUNS;
  if (warmup < 0 || runs < 1) throw new Error(`sample needs warmup >= 0 and runs >= 1 (got ${warmup}, ${runs})`);
  for (let i = 0; i < warmup; i++) await fn();
  const samples: number[] = [];
  for (let i = 0; i < runs; i++) samples.push(await fn());
  return summarize("wall_ms", "ms", samples);
}

/** The first metric of a row that has the given name. */
export function metricOf(row: BenchRow, metric: string): Metric | undefined {
  return row.metrics.find((m) => m.metric === metric);
}

/** State between the start of a benchmark and the moment its file is written. */
export interface OpenRecord {
  readonly startedAt: string;
  readonly loadAverageAtStart: readonly number[];
}

export function beginRecord(): OpenRecord {
  return { startedAt: new Date().toISOString(), loadAverageAtStart: loadavg() };
}

/** Short hash of HEAD, or null when git cannot answer. */
function headCommit(): string | null {
  const r = spawnSync("git", ["rev-parse", "--short", "HEAD"], { cwd: REPO_ROOT, encoding: "utf8" });
  return r.status === 0 ? r.stdout.trim() : null;
}

/** True when a measured path has uncommitted changes to a tracked file. */
function measuredPathsDirty(): boolean {
  const r = spawnSync(
    "git", ["status", "--porcelain", "--untracked-files=no", "--", ...MEASURED_PATHS],
    { cwd: REPO_ROOT, encoding: "utf8" },
  );
  return r.status !== 0 || r.stdout.trim().length > 0;
}

/** A result file is never overwritten: its numbers are evidence of one run at one commit. Remove a wrong file by hand. */
export function assertNewFile(path: string): void {
  if (existsSync(path)) {
    throw new Error(
      `results: ${path} exists. A result file is not overwritten: remove it first when it is wrong, `
      + `or record at the commit that has the change.`,
    );
  }
}

/** File name of a record. `baseline` puts the word in the name, as the baseline files must carry. */
export function resultFileName(benchmark: string, commit: string, baseline: boolean): string {
  return `${benchmark}${baseline ? "-baseline" : ""}-${commit}.json`;
}

/**
 * Write the result file of one benchmark and return its content.
 * Refuses to write when a measured path is dirty: the commit in the name
 * must be the code that was measured (RFC-044 §6, two commits, one machine).
 */
export function writeRecord(
  open: OpenRecord,
  benchmark: string,
  rows: readonly BenchRow[],
  opts: {
    warmupRuns: number; measuredRuns: number; baseline: boolean; dir?: string;
    debugger: BenchRecord["debugger"];
  },
): { record: BenchRecord; path: string } {
  const commit = headCommit();
  if (commit === null) throw new Error("results: cannot read the commit (git rev-parse failed)");
  if (measuredPathsDirty()) {
    throw new Error(
      "results: src/, bench/, scripts/, tmax-use/ or package.json have uncommitted changes. "
      + "Commit them first, so that the commit in the file name is the code that was measured.",
    );
  }
  const load = loadavg();
  const cpu = cpus()[0]?.model ?? "unknown";
  const record: BenchRecord = {
    schema: 1,
    benchmark,
    commit,
    date: new Date().toISOString(),
    machine: {
      platform: platform(),
      arch: arch(),
      cpu,
      logicalCpus: cpus().length,
      memoryBytes: totalmem(),
    },
    bunVersion: Bun.version,
    loadAverage: load,
    loadAverageAtStart: open.loadAverageAtStart,
    loadAbove2: load.some((v) => v > LOAD_LIMIT) || open.loadAverageAtStart.some((v) => v > LOAD_LIMIT),
    debugger: opts.debugger,
    warmupRuns: opts.warmupRuns,
    measuredRuns: opts.measuredRuns,
    rows,
  };
  const dir = opts.dir ?? RESULTS_DIR;
  const path = join(dir, resultFileName(benchmark, commit, opts.baseline));
  assertNewFile(path);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path, JSON.stringify(record, null, 2) + "\n", "utf8");
  return { record, path };
}

// ── Reading the result files ──────────────────────────────────────────────

const FILE_RE = /^([a-z0-9-]+?)(-baseline)?-([0-9a-f]{7,40})\.json$/;

export interface ResultFiles {
  readonly benchmark: string;
  /** Not a baseline file. */
  readonly files: readonly string[];
  /** Files with "baseline" in the name. */
  readonly baselineFiles: readonly string[];
}

/** Group the result files under `dir` by benchmark. Files with another shape are ignored. */
export function listResultFiles(dir: string = RESULTS_DIR): ResultFiles[] {
  let names: string[];
  try {
    names = readdirSync(dir).filter((n) => n.endsWith(".json"));
  } catch {
    return []; // no results folder yet
  }
  const byBenchmark = new Map<string, { files: string[]; baselineFiles: string[] }>();
  for (const name of names.sort()) {
    const m = FILE_RE.exec(name);
    if (!m) continue;
    const entry = byBenchmark.get(m[1]!) ?? { files: [], baselineFiles: [] };
    (m[2] ? entry.baselineFiles : entry.files).push(join(dir, name));
    byBenchmark.set(m[1]!, entry);
  }
  return [...byBenchmark].map(([benchmark, e]) => ({ benchmark, files: e.files, baselineFiles: e.baselineFiles }));
}

/** The content of one result file, as written — NOT validated: the file is parsed and cast. A reader that judges a record validates it first (`checkSuiteBaseline`, #408). */
export function readRecord(path: string): BenchRecord {
  return JSON.parse(readFileSync(path, "utf8")) as BenchRecord;
}

export function newestByDate(paths: readonly string[]): string | undefined {
  let best: { path: string; date: number } | undefined;
  for (const path of paths) {
    const date = Date.parse(readRecord(path).date);
    if (!best || date > best.date) best = { path, date };
  }
  return best?.path;
}

/**
 * The two records of one benchmark that `bench check` compares: the newest
 * record that is not a baseline, and the newest record named "baseline".
 * `newest` is undefined while only a baseline exists: there is nothing to
 * compare a baseline with.
 */
export function resolveRecords(
  entry: ResultFiles,
): { newest: string | undefined; baseline: string | undefined } {
  return { newest: newestByDate(entry.files), baseline: newestByDate(entry.baselineFiles) };
}
