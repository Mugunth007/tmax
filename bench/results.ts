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
 * The debugger of RFC-043 does not exist yet, so every record says
 * `debugger: "off"`. Groups 3 and 4 of RFC-044 add the "on" state.
 */

import { spawnSync } from "child_process";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "fs";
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

/** One row of a benchmark. `ran` is false when the workload could not run at all. */
export interface BenchRow {
  readonly name: string;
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
  readonly debugger: "off";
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
  opts: { warmupRuns: number; measuredRuns: number; baseline: boolean },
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
    debugger: "off",
    warmupRuns: opts.warmupRuns,
    measuredRuns: opts.measuredRuns,
    rows,
  };
  const path = join(RESULTS_DIR, resultFileName(benchmark, commit, opts.baseline));
  mkdirSync(RESULTS_DIR, { recursive: true });
  writeFileSync(path, JSON.stringify(record, null, 2) + "\n", "utf8");
  return { record, path };
}

// ── The limit check (RFC-044 §7) ───────────────────────────────────────────

/**
 * A limit of RFC-044 §7.
 * - `ratio`: the newest median may be at most `max` times the baseline median.
 * - `growth`: a quantity must not grow with the work size. Inside one record,
 *   the median at the largest size minus the median at the smallest size may
 *   be at most `maxBytes`. It is a property of the record itself, so it is
 *   checked on the newest record and shown for the baseline too.
 * - `none`: §7 sets no limit for this benchmark. The change is shown, no verdict.
 */
export type LimitRule =
  | { readonly kind: "ratio"; readonly max: number; readonly text: string }
  | { readonly kind: "growth"; readonly maxBytes: number; readonly text: string; readonly metric: string }
  | { readonly kind: "none"; readonly text: string };

/**
 * "Does not grow with the number of steps" (§7, B6) needs a number to be
 * checkable. 1 MiB over a thousandfold increase of the steps is about one
 * byte per step; a real per-step leak (one promise or closure kept) costs
 * tens of bytes per step, that is tens of MiB.
 */
export const TAIL_LOOP_GROWTH_LIMIT_BYTES = 1024 * 1024;

/** The limits of RFC-044 §7, by benchmark. A benchmark that is not listed has no limit. */
export const LIMITS: Readonly<Record<string, LimitRule>> = {
  "keys-modes": { kind: "ratio", max: 1.05, text: "at most 5% slower (B1, key latency in any mode)" },
  "heavy-commands": { kind: "ratio", max: 1.05, text: "at most 5% slower (B2, heavy commands)" },
  startup: { kind: "ratio", max: 1.05, text: "at most 5% slower (B4, startup)" },
  "tail-loop": {
    kind: "growth",
    maxBytes: TAIL_LOOP_GROWTH_LIMIT_BYTES,
    metric: "retained_bytes",
    text: "retained memory does not grow with the number of steps (B6)",
  },
  "suite-time": { kind: "ratio", max: 1.10, text: "at most 10% slower (M6, full suite time)" },
};

/**
 * - PASS / FAIL: a limit of §7 is met or broken.
 * - NOT RUN: the workload of the row did not run in the newest result.
 * - NO BASELINE: there is no baseline number for the row to compare with.
 * - NO LIMIT: §7 sets no limit for the benchmark. The change is shown only.
 */
export type Verdict = "PASS" | "FAIL" | "NOT RUN" | "NO BASELINE" | "NO LIMIT";

export interface CheckRow {
  readonly benchmark: string;
  readonly row: string;
  readonly metric: string;
  readonly baseline: string;
  readonly newest: string;
  /** (newest / baseline - 1) * 100 for a ratio limit; empty when there is nothing to divide. */
  readonly changePct: string;
  readonly limit: string;
  readonly verdict: Verdict;
}

function fmtMetric(m: Metric): string {
  const digits = Math.abs(m.median) >= 1000 ? 0 : Math.abs(m.median) >= 10 ? 1 : 3;
  return `${m.median.toFixed(digits)} ${m.unit} (p95 ${m.p95.toFixed(digits)})`;
}

function rowMap(record: BenchRecord): Map<string, BenchRow> {
  return new Map(record.rows.map((r) => [r.name, r]));
}

/**
 * Compare a newest record with its baseline, row by row, under the limit of
 * §7. The rows of the newest record lead; a baseline row that is missing
 * gives NO BASELINE.
 */
export function compareRecords(newest: BenchRecord, baseline: BenchRecord): CheckRow[] {
  const rule = LIMITS[newest.benchmark] ?? { kind: "none", text: "no limit in RFC-044 §7" };
  const baseRows = rowMap(baseline);
  const out: CheckRow[] = [];

  if (rule.kind === "growth") {
    // One check row per group (here: per evaluator) over the record's sizes.
    for (const group of groupedSizes(newest, rule.metric)) {
      const baseGroup = groupedSizes(baseline, rule.metric).find((g) => g.group === group.group);
      const grow = (g: { small: Metric | undefined; large: Metric | undefined }) =>
        g.small && g.large ? g.large.median - g.small.median : undefined;
      const newestGrowth = grow(group);
      const baseGrowth = baseGroup ? grow(baseGroup) : undefined;
      out.push({
        benchmark: newest.benchmark,
        row: group.group,
        metric: rule.metric,
        baseline: baseGrowth === undefined ? "n/a" : `${(baseGrowth / 1024).toFixed(0)} KiB growth`,
        newest: newestGrowth === undefined ? "n/a" : `${(newestGrowth / 1024).toFixed(0)} KiB growth`,
        changePct: "",
        limit: rule.text,
        verdict: newestGrowth === undefined ? "NOT RUN"
          : baseGrowth === undefined ? "NO BASELINE"
          : newestGrowth <= rule.maxBytes ? "PASS" : "FAIL",
      });
    }
    return out;
  }

  for (const row of newest.rows) {
    // Every ratio limit of §7 is a time limit: it is checked on wall_ms.
    const newestMetric = metricOf(row, "wall_ms");
    const baseMetric = baseRows.get(row.name);
    const baseValue = baseMetric ? metricOf(baseMetric, "wall_ms") : undefined;
    let verdict: Verdict;
    if (!row.ran) verdict = "NOT RUN";
    else if (rule.kind === "none") verdict = "NO LIMIT";
    else if (!newestMetric) {
      throw new Error(`${newest.benchmark} / ${row.name} ran but has no wall_ms, so the limit "${rule.text}" cannot be checked`);
    } else if (!baseMetric?.ran) verdict = "NO BASELINE";
    else if (!baseValue) {
      throw new Error(`${baseline.benchmark} / ${row.name} ran but has no wall_ms, so the limit "${rule.text}" cannot be checked`);
    } else verdict = newestMetric.median <= rule.max * baseValue.median ? "PASS" : "FAIL";
    // A row without a wall time (sync-vs-async) shows all its metrics.
    const show = (r: BenchRow | undefined): string => {
      if (!r) return "no such row";
      if (!r.ran) return "did not run";
      const wall = metricOf(r, "wall_ms");
      return wall ? fmtMetric(wall) : r.metrics.map(fmtMetric).join(" | ");
    };
    out.push({
      benchmark: newest.benchmark,
      row: row.name,
      metric: "wall_ms",
      baseline: show(baseMetric),
      newest: show(row),
      changePct: newestMetric && baseValue && baseValue.median !== 0
        ? `${((newestMetric.median / baseValue.median - 1) * 100).toFixed(1)}%`
        : "",
      limit: rule.text,
      verdict,
    });
  }
  return out;
}

/** The growth limit reads sizes out of the row names: `<group>-<size>` (for example `async-1000000`). */
function groupedSizes(
  record: BenchRecord,
  metric: string,
): { group: string; small: Metric | undefined; large: Metric | undefined }[] {
  const byGroup = new Map<string, { size: number; metric: Metric | undefined }[]>();
  for (const row of record.rows) {
    const m = /^(.+)-(\d+)$/.exec(row.name);
    if (!m) continue;
    const list = byGroup.get(m[1]!) ?? [];
    list.push({ size: Number(m[2]), metric: metricOf(row, metric) });
    byGroup.set(m[1]!, list);
  }
  const out = [];
  for (const [group, list] of byGroup) {
    list.sort((a, b) => a.size - b.size);
    out.push({ group, small: list[0]?.metric, large: list[list.length - 1]?.metric });
  }
  return out;
}

function pad(s: string, width: number): string {
  return s.length >= width ? s : s + " ".repeat(width - s.length);
}

/** The table of `bench check`: one line per row, then the verdicts. */
export function formatCheck(rows: readonly CheckRow[]): string {
  const cols = [
    { label: "benchmark", width: 15 },
    { label: "row", width: 22 },
    { label: "baseline", width: 44 },
    { label: "newest", width: 44 },
    { label: "change", width: 9 },
    { label: "verdict", width: 11 },
    { label: "limit (RFC-044 §7)", width: 0 },
  ];
  const line = (cells: string[]) => cells.map((c, i) => pad(c, cols[i]!.width)).join(" | ").trimEnd();
  const head = line(cols.map((c) => c.label));
  const body = rows.map((r) => line([
    r.benchmark, r.row, r.baseline, r.newest, r.changePct, r.verdict, r.limit,
  ]));
  const width = Math.max(head.length, ...body.map((b) => b.length));
  return [head, "-".repeat(width), ...body].join("\n");
}

export function countVerdicts(rows: readonly CheckRow[]): Record<Verdict, number> {
  const counts: Record<Verdict, number> = { PASS: 0, FAIL: 0, "NOT RUN": 0, "NO BASELINE": 0, "NO LIMIT": 0 };
  for (const r of rows) counts[r.verdict] += 1;
  return counts;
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

export function readRecord(path: string): BenchRecord {
  return JSON.parse(readFileSync(path, "utf8")) as BenchRecord;
}

function newestByDate(paths: readonly string[]): string | undefined {
  let best: { path: string; date: number } | undefined;
  for (const path of paths) {
    const date = Date.parse(readRecord(path).date);
    if (!best || date > best.date) best = { path, date };
  }
  return best?.path;
}

/** The newest record of one benchmark, and the newest record named "baseline". */
export function resolveRecords(
  entry: ResultFiles,
): { newest: string | undefined; baseline: string | undefined } {
  return { newest: newestByDate([...entry.files, ...entry.baselineFiles]), baseline: newestByDate(entry.baselineFiles) };
}
