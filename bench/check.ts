/**
 * @file check.ts
 * @description `bench check` — the limit check of RFC-044 §7.
 *
 * It compares the newest result of each benchmark with its baseline. A limit
 * is computed only when the comparison is allowed to say anything: two
 * different commits, the same machine and Bun, the same work (rows, operation
 * counts), and complete, finite samples. When one of these is missing the
 * row says what is missing (NOT COMPARABLE, NO BASELINE, TOO FEW SAMPLES,
 * NOT RUN) instead of passing. Nothing is judged on no evidence.
 */

import { DEFAULT_MEASURED_RUNS, DEFAULT_WARMUP_RUNS, metricOf, type BenchRecord, type BenchRow, type Metric } from "./results.ts";
import { SUITE_RECORD, suiteNoteProblems, suiteWorkload } from "./suite-time.ts";

/**
 * A limit of RFC-044 §7.
 * - `ratio`: the newest median wall time may be at most `max` times the
 *   baseline median wall time, row by row.
 * - `growth`: a quantity must not grow with the work size. Per group, the
 *   median at the largest size minus the median at the smallest size may be
 *   at most `maxBytes`, in the newest record.
 * - `none`: §7 sets no limit for this benchmark. The change is shown, no
 *   verdict.
 */
export type LimitRule =
  | { readonly kind: "ratio"; readonly max: number; readonly text: string; readonly sameNotes?: readonly string[] }
  | {
      readonly kind: "growth";
      readonly maxBytes: number;
      readonly metric: string;
      /** The groups (here: the evaluators), each with rows named `<group>-<size>`. */
      readonly groups: readonly string[];
      /** The smallest and the largest size that both records must have. */
      readonly sizes: readonly [number, number];
      readonly text: string;
    }
  | { readonly kind: "none"; readonly text: string };

/**
 * "Does not grow with the number of steps" (§7, B6) needs a number to be
 * checkable. 1 MiB over a thousandfold increase of the steps is about one
 * byte per step; a real per-step leak (one promise or closure kept) costs
 * tens of bytes per step, that is tens of MiB.
 */
export const TAIL_LOOP_GROWTH_LIMIT_BYTES = 1024 * 1024;

/** The step counts of the tail loop between which the retained memory is compared. */
export const TAIL_LOOP_SIZES: readonly [number, number] = [1_000, 1_000_000];

/** The limits of RFC-044 §7, by benchmark. A benchmark that is not listed has no limit. */
export const LIMITS: Readonly<Record<string, LimitRule>> = {
  "keys-modes": { kind: "ratio", max: 1.05, text: "at most 5% slower (B1, key latency in any mode)" },
  "heavy-commands": { kind: "ratio", max: 1.05, text: "at most 5% slower (B2, heavy commands)" },
  startup: { kind: "ratio", max: 1.05, text: "at most 5% slower (B4, startup)" },
  "tail-loop": {
    kind: "growth",
    maxBytes: TAIL_LOOP_GROWTH_LIMIT_BYTES,
    // The run's retained memory minus its paired zero-step control's.
    metric: "retained_adjusted_bytes",
    groups: ["sync", "async"],
    sizes: TAIL_LOOP_SIZES,
    text: "retained memory does not grow with the number of steps (B6)",
  },
  "suite-time": {
    kind: "ratio",
    max: 1.10,
    // Two runs are the same suite only when they ran the same tests with the same outcome (a failing test can wait for a timeout).
    sameNotes: ["tests", "files", "pass", "fail", "exitCode"],
    text: "at most 10% slower (M6, full suite time)",
  },
};

/**
 * The verdict of a row.
 * - PASS / FAIL: a limit of §7 is met or broken.
 * - NOT RUN: the workload of the row did not run, or is missing, in the newest result.
 * - NO BASELINE: the baseline has no number for the row.
 * - TOO FEW SAMPLES: a side has fewer than 5 samples (RFC-044 §6), so the limit is not judged.
 * - NOT COMPARABLE: the two records are not two commits on one machine with the same work, or a row's samples are incomplete.
 * - NO LIMIT: §7 sets no limit for the benchmark. The change is shown only.
 */
export type Verdict = "PASS" | "FAIL" | "NOT RUN" | "NO BASELINE" | "TOO FEW SAMPLES" | "NOT COMPARABLE" | "NO LIMIT";

export interface CheckRow {
  readonly benchmark: string;
  readonly row: string;
  readonly metric: string;
  readonly baseline: string;
  readonly newest: string;
  /** (newest / baseline - 1) * 100 when both have a median wall time; empty otherwise. */
  readonly changePct: string;
  readonly limit: string;
  readonly verdict: Verdict;
  /** Why the verdict is not PASS or FAIL. */
  readonly reason?: string;
}

// ── Eligibility: what must hold before a limit says anything ──────────────

/** Why these two records are not "two commits, one machine" (RFC-044 §6). */
export function recordProblems(newest: BenchRecord, baseline: BenchRecord): string[] {
  const problems: string[] = [];
  if (newest.commit === baseline.commit) {
    problems.push(`both records are commit ${newest.commit}; RFC-044 §6 compares two commits`);
  }
  if (newest.benchmark !== baseline.benchmark) problems.push(`different benchmarks: ${newest.benchmark} and ${baseline.benchmark}`);
  for (const key of ["platform", "arch", "cpu", "logicalCpus", "memoryBytes"] as const) {
    if (newest.machine[key] !== baseline.machine[key]) {
      problems.push(`the machine differs (${key}: ${baseline.machine[key]} in the baseline, ${newest.machine[key]} in the newest)`);
    }
  }
  if (newest.bunVersion !== baseline.bunVersion) {
    problems.push(`Bun differs (${baseline.bunVersion} in the baseline, ${newest.bunVersion} in the newest)`);
  }
  return problems;
}

/** What is wrong with the samples of a row that ran. Empty when the row is complete. */
export function sampleProblems(record: BenchRecord, row: BenchRow): string[] {
  if (!row.ran) return [];
  const problems: string[] = [];
  if (row.metrics.length === 0) problems.push(`row "${row.name}" ran with no metrics`);
  for (const m of row.metrics) {
    if (m.samples.length !== record.measuredRuns) {
      problems.push(`row "${row.name}", ${m.metric}: ${m.samples.length} samples, the record says ${record.measuredRuns} measured runs`);
    }
    if (m.samples.some((s) => typeof s !== "number" || !Number.isFinite(s))) {
      problems.push(`row "${row.name}", ${m.metric}: a sample is not a finite number`);
    }
  }
  return problems;
}

/** Why two rows are not the same work by identity: one has none (a record from before identities existed), or they differ. */
export function identityProblems(newest: BenchRow, baseline: BenchRow): string[] {
  if (!baseline.workload) return [`row "${newest.name}": the baseline has no workload identity (recorded before identities existed)`];
  if (!newest.workload) return [`row "${newest.name}": the newest result has no workload identity`];
  return newest.workload === baseline.workload ? [] : [`row "${newest.name}": the work differs (${newest.workload} against ${baseline.workload})`];
}

/** Why the work of two rows is not the same work. */
export function workProblems(newest: BenchRow, baseline: BenchRow, metric: string, sameNotes: readonly string[] = []): string[] {
  const problems: string[] = [...identityProblems(newest, baseline)];
  if (newest.ops !== baseline.ops) {
    const count = (n: number | undefined) => (n === undefined ? "no operation count" : `${n} operations`);
    problems.push(`row "${newest.name}": ${count(newest.ops)} in the newest, ${count(baseline.ops)} in the baseline`);
  }
  for (const key of sameNotes) {
    const a = newest.notes?.[key];
    const b = baseline.notes?.[key];
    if (a === undefined || b === undefined) problems.push(`row "${newest.name}": the fact "${key}" is missing in the ${a === undefined ? "newest" : "baseline"} result`);
    else if (a !== b) problems.push(`row "${newest.name}": ${key} is ${JSON.stringify(a)} in the newest, ${JSON.stringify(b)} in the baseline`);
  }
  const a = metricOf(newest, metric);
  const b = metricOf(baseline, metric);
  if (a && b && a.unit !== b.unit) problems.push(`row "${newest.name}": ${a.unit} in the newest, ${b.unit} in the baseline`);
  return problems;
}

/** True when a row has at least the RFC-044 minimum of samples for its metric. */
function enoughSamples(record: BenchRecord, row: BenchRow, metric: string): boolean {
  const m = metricOf(row, metric);
  return m !== undefined && m.samples.length >= DEFAULT_MEASURED_RUNS && record.measuredRuns >= DEFAULT_MEASURED_RUNS;
}

function fmtMetric(m: Metric): string {
  const digits = Math.abs(m.median) >= 1000 ? 0 : Math.abs(m.median) >= 10 ? 1 : 3;
  return `${m.median.toFixed(digits)} ${m.unit} (p95 ${m.p95.toFixed(digits)})`;
}

function show(row: BenchRow | undefined): string {
  if (!row) return "no such row";
  if (!row.ran) return `did not run${row.error ? `: ${row.error}` : ""}`;
  const wall = metricOf(row, "wall_ms");
  return wall ? fmtMetric(wall) : row.metrics.map(fmtMetric).join(" | ");
}

function changePct(newest: Metric | undefined, baseline: Metric | undefined): string {
  if (!newest || !baseline || baseline.median === 0) return "";
  return `${((newest.median / baseline.median - 1) * 100).toFixed(1)}%`;
}

/** What must hold before a limit is computed for one row of a limited benchmark. */
function eligibility(
  rule: LimitRule,
  recordLevel: readonly string[],
  newest: BenchRecord,
  baseline: BenchRecord,
  metric: string,
  expectedRows: number,
  newestRows: readonly BenchRow[],
  baselineRows: readonly BenchRow[],
  name: string,
): { verdict: Verdict; reason: string } | undefined {
  if (newestRows.length !== expectedRows || newestRows.some((r) => !r.ran)) {
    const missing = newestRows.filter((r) => !r.ran).map((r) => r.name);
    return {
      verdict: "NOT RUN",
      reason: `${newestRows.length < expectedRows ? `the newest result has ${newestRows.length} of ${expectedRows} rows` : "not run in the newest result"}: ${[...new Set([name, ...missing])].join(", ")}`,
    };
  }
  if (recordLevel.length > 0) return { verdict: "NOT COMPARABLE", reason: recordLevel.join("; ") };
  if (baselineRows.length !== expectedRows || baselineRows.some((r) => !r.ran)) {
    const missing = baselineRows.filter((r) => !r.ran).map((r) => r.name);
    return {
      verdict: "NO BASELINE",
      reason: `the baseline has ${baselineRows.length < expectedRows ? `${baselineRows.length} of ${expectedRows} rows` : "no number"} for ${[...new Set([name, ...missing])].join(", ")}`,
    };
  }
  const withoutMetric = [...newestRows, ...baselineRows].filter((r) => !metricOf(r, metric));
  if (withoutMetric.length > 0) {
    return { verdict: "NOT COMPARABLE", reason: withoutMetric.map((r) => `row "${r.name}" has no ${metric} metric`).join("; ") };
  }
  if (rule.kind === "growth") {
    // The memory limit is read through a control: without control readings there is nothing to adjust by.
    const withoutControl = [...newestRows, ...baselineRows].filter((r) => !metricOf(r, "control_retained_bytes"));
    if (withoutControl.length > 0) {
      return { verdict: "NOT COMPARABLE", reason: withoutControl.map((r) => `row "${r.name}" has no control_retained_bytes metric`).join("; ") };
    }
    // And when the control readings of a row spread as much as the limit, the reading cannot carry the limit.
    const spreadOf = (r: BenchRow) => {
      const control = metricOf(r, "control_retained_bytes")!.samples;
      return Math.max(...control) - Math.min(...control);
    };
    const wide = [...newestRows, ...baselineRows].map((r) => ({ r, spread: spreadOf(r) })).find((x) => !(x.spread < rule.maxBytes));
    if (wide) {
      return {
        verdict: "NOT COMPARABLE",
        reason: `the control readings of row "${wide.r.name}" spread ${(wide.spread / 1024).toFixed(0)} KiB, as much as the ${rule.maxBytes / 1024} KiB limit: the heap moved for reasons other than the loop`,
      };
    }
  }
  const fewestSamples = (record: BenchRecord, rows: readonly BenchRow[]) =>
    Math.min(record.measuredRuns, ...rows.map((r) => metricOf(r, metric)?.samples.length ?? 0));
  const a = fewestSamples(newest, newestRows);
  const b = fewestSamples(baseline, baselineRows);
  const tooFew = newest.warmupRuns < DEFAULT_WARMUP_RUNS || baseline.warmupRuns < DEFAULT_WARMUP_RUNS
    || a < DEFAULT_MEASURED_RUNS || b < DEFAULT_MEASURED_RUNS;
  if (tooFew) {
    return {
      verdict: "TOO FEW SAMPLES",
      reason: `RFC-044 §6 asks for at least ${DEFAULT_WARMUP_RUNS} warm-up runs and ${DEFAULT_MEASURED_RUNS} measured runs: `
        + `the newest has ${newest.warmupRuns} and ${a}, the baseline ${baseline.warmupRuns} and ${b}`,
    };
  }
  const bySize = (rows: readonly BenchRow[], sizes: readonly [number, number]) => sizes.map((size) => rows.find((r) => r.name.endsWith(`-${size}`)));
  const paired: [BenchRow, BenchRow][] = [];
  if (rule.kind === "growth") {
    const a = bySize(newestRows, rule.sizes);
    const b = bySize(baselineRows, rule.sizes);
    a.forEach((n, i) => { if (n && b[i]) paired.push([n, b[i]]); });
  } else if (newestRows[0] && baselineRows[0]) {
    paired.push([newestRows[0], baselineRows[0]]);
  }
  const problems = [
    ...newestRows.flatMap((r) => sampleProblems(newest, r)),
    ...baselineRows.flatMap((r) => sampleProblems(baseline, r)),
    ...paired.flatMap(([n, b]) => workProblems(n, b, metric, rule.kind === "ratio" ? rule.sameNotes ?? [] : [])),
  ];
  if (problems.length > 0) return { verdict: "NOT COMPARABLE", reason: problems.join("; ") };
  return undefined;
}

function rowMap(record: BenchRecord): Map<string, BenchRow> {
  return new Map<string, BenchRow>(record.rows.map((r): [string, BenchRow] => [r.name, r]));
}

/** The rows the two records have: the newest first, then those only the baseline has. */
function allRows(newest: BenchRecord, baseline: BenchRecord): { name: string; newest: BenchRow | undefined; baseline: BenchRow | undefined }[] {
  const baseRows = rowMap(baseline);
  const out: { name: string; newest: BenchRow | undefined; baseline: BenchRow | undefined }[] =
    newest.rows.map((row) => ({ name: row.name, newest: row, baseline: baseRows.get(row.name) }));
  const newestNames = new Set(newest.rows.map((r) => r.name));
  for (const row of baseline.rows) {
    if (!newestNames.has(row.name)) out.push({ name: row.name, newest: undefined, baseline: row });
  }
  return out;
}

/**
 * Compare a newest record with its baseline, row by row, under the limit of
 * §7. A verdict is computed only when the comparison is allowed to say
 * something; see the file description.
 */
export function compareRecords(newest: BenchRecord, baseline: BenchRecord): CheckRow[] {
  const rule = LIMITS[newest.benchmark] ?? { kind: "none", text: "no limit in RFC-044 §7" };
  const recordLevel = recordProblems(newest, baseline);
  const out: CheckRow[] = [];

  if (rule.kind === "growth") {
    const growthOf = (rows: readonly BenchRow[]): number => {
      const small = metricOf(rows[0]!, rule.metric);
      const large = metricOf(rows[rows.length - 1]!, rule.metric);
      return small && large ? large.median - small.median : 0;
    };
    for (const group of rule.groups) {
      const pick = (record: BenchRecord) =>
        ([...rule.sizes] as number[]).map((size) => rowMap(record).get(`${group}-${size}`)).filter((r): r is BenchRow => r !== undefined);
      const newestRows = pick(newest);
      const baselineRows = pick(baseline);
      const base = { benchmark: newest.benchmark, row: group, metric: rule.metric, changePct: "", limit: rule.text };
      const blocked = eligibility(rule, recordLevel, newest, baseline, rule.metric, rule.sizes.length, newestRows, baselineRows, group);
      if (blocked) {
        out.push({ ...base, baseline: "", newest: "", verdict: blocked.verdict, reason: blocked.reason });
        continue;
      }
      const newestGrowth = growthOf(newestRows);
      const baseGrowth = growthOf(baselineRows);
      out.push({
        ...base,
        baseline: `${(baseGrowth / 1024).toFixed(0)} KiB growth`,
        newest: `${(newestGrowth / 1024).toFixed(0)} KiB growth`,
        verdict: newestGrowth <= rule.maxBytes ? "PASS" : "FAIL",
      });
    }
    return out;
  }

  for (const { name, newest: newestRow, baseline: baselineRow } of allRows(newest, baseline)) {
    const base = { benchmark: newest.benchmark, row: name, metric: "wall_ms", limit: rule.text };
    if (rule.kind === "none") {
      // Shown for information only, also when a side is missing or did not run.
      const problems = [
        ...recordLevel,
        ...(newestRow && baselineRow ? identityProblems(newestRow, baselineRow) : []),
        ...(newestRow ? sampleProblems(newest, newestRow) : []),
        ...(baselineRow ? sampleProblems(baseline, baselineRow) : []),
      ];
      const wallA = newestRow?.ran ? metricOf(newestRow, "wall_ms") : undefined;
      const wallB = baselineRow?.ran ? metricOf(baselineRow, "wall_ms") : undefined;
      out.push({
        ...base,
        baseline: show(baselineRow),
        newest: show(newestRow),
        // No change is shown for work that is not the same work.
        changePct: problems.length > 0 ? "" : changePct(wallA, wallB),
        verdict: problems.length > 0 ? "NOT COMPARABLE" : "NO LIMIT",
        ...(problems.length > 0 ? { reason: problems[0] } : {}),
      });
      continue;
    }
    const newestRows = newestRow ? [newestRow] : [];
    const baselineRows = baselineRow ? [baselineRow] : [];
    const blocked = eligibility(rule, recordLevel, newest, baseline, "wall_ms", 1, newestRows, baselineRows, name);
    if (blocked) {
      out.push({ ...base, baseline: "", newest: "", changePct: "", verdict: blocked.verdict, reason: blocked.reason });
      continue;
    }
    const a = metricOf(newestRow!, "wall_ms")!;
    const b = metricOf(baselineRow!, "wall_ms")!;
    out.push({
      ...base,
      baseline: fmtMetric(b),
      newest: fmtMetric(a),
      changePct: changePct(a, b),
      verdict: a.median <= rule.max * b.median ? "PASS" : "FAIL",
    });
  }
  return out;
}

// ── The table ─────────────────────────────────────────────────────────────

function pad(s: string, width: number): string {
  return s.length >= width ? s : s + " ".repeat(width - s.length);
}

/** The table of `bench check`: one line per row: the two numbers, the change, the verdict and its reason, the limit. */
export function formatCheck(rows: readonly CheckRow[]): string {
  const cols = [
    { label: "benchmark", width: 15 },
    { label: "row", width: 22 },
    { label: "baseline", width: 44 },
    { label: "newest", width: 44 },
    { label: "change", width: 9 },
    { label: "verdict", width: 15 },
  ];
  const line = (cells: string[], tail: string) => cells.map((c, i) => pad(c, cols[i]!.width)).join(" | ") + "  " + tail;
  const head = line(cols.map((c) => c.label), "limit (RFC-044 §7) / why not judged");
  const body = rows.map((r) =>
    line([r.benchmark, r.row, r.baseline, r.newest, r.changePct, r.verdict], r.verdict === "PASS" || r.verdict === "FAIL" || r.verdict === "NO LIMIT" ? r.limit : `${r.limit} — ${r.reason ?? ""}`),
  );
  const width = Math.max(head.length, ...body.map((b) => b.length));
  return [head, "-".repeat(width), ...body].join("\n");
}

const VERDICTS: readonly Verdict[] = ["PASS", "FAIL", "NOT RUN", "NO BASELINE", "TOO FEW SAMPLES", "NOT COMPARABLE", "NO LIMIT"];

export function emptyVerdictCounts(): Record<Verdict, number> {
  const counts = {} as Record<Verdict, number>;
  for (const v of VERDICTS) counts[v] = 0;
  return counts;
}

export function countVerdicts(rows: readonly CheckRow[]): Record<Verdict, number> {
  const counts = emptyVerdictCounts();
  for (const r of rows) counts[r.verdict] += 1;
  return counts;
}

/** True when a verdict means "a limit is broken or a limited workload does not run". */
export function isFailure(v: Verdict): boolean {
  return v === "FAIL" || v === "NOT RUN";
}

/** True when a verdict means "this row cannot be judged". */
export function isUnjudged(v: Verdict): boolean {
  return v === "NO BASELINE" || v === "TOO FEW SAMPLES" || v === "NOT COMPARABLE";
}

/** What {@link checkSuiteBaseline} says about the suite-time baseline of a checkout (#408). */
export interface SuiteBaselineCheck {
  /** Why the record is not a baseline the recorder could have written for this suite; empty when it is. */
  readonly problems: string[];
  /** Whether the record is the same work as the suite it was held against. */
  readonly sameWork: boolean;
  /** Whether the record has the shape the recorder writes (its problems are only about the suite, if any). */
  readonly inOrder: boolean;
  /** What a later record of the same suite, with the sampling rule followed, is against a record in order; null otherwise. */
  readonly verdict: string | null;
}

/**
 * #408 — the suite-time baseline record against the suite it is held against.
 *
 * The check takes the shape it accepts from the ONE writer of that record, field by
 * field (`SUITE_RECORD`, `suiteNoteProblems` in bench/suite-time.ts, which the
 * recorder builds its row with): the benchmark, one row of the recorder's name, a row
 * that ran and carries no error, one metric — wall time in ms — with as many finite
 * samples as measured runs, the eight notes the recorder writes (the command, the
 * suite it ran, the note of its counts, five facts of the run), an operation count
 * that is the number of tests, and a workload that agrees with the recorded suite.
 * The counts are the recorder's: the suite taken once (no warm-up run, one measured
 * run — the order's baseline) or under the sampling rule of RFC-044 §6 (at least 3
 * warm-up runs and at least 5 measured runs), each given alone or both. Every other
 * shape is named as not the recorder's. The order's baseline can only ever be judged
 * TOO FEW SAMPLES; a baseline recorded under §6 is judged.
 *
 * Two records are the same work only when the suite has the same identity, a digest
 * of the test files (`suiteIdentity`). So on a branch that adds or changes one test
 * file the baseline is another suite's: right for a benchmark, wrong for a unit
 * test — no such branch could land green. The question is asked here, where the
 * benchmarks run on demand (`bench check`), and not in the unit suite. A record
 * that is not in order, or another suite's, is not compared: nothing is said about
 * what a later record would be against it.
 *
 * @param baseline - The suite-time baseline record, as read from its file (unvalidated)
 * @param tests - The identity of the suite to hold it against
 * @returns The problems of the record, whether it is this suite's work, and the verdict of a matching record with enough samples when it is in order
 */
export function checkSuiteBaseline(baseline: BenchRecord, tests: string): SuiteBaselineCheck {
  const problems: string[] = [];
  const countProblem = (what: "warm-up" | "measured", count: unknown, single: number, least: number): void => {
    if (typeof count !== "number" || !Number.isInteger(count) || (count !== single && count < least)) {
      problems.push(`the recorder takes ${single} or at least ${least} ${what} runs for the suite; this record has ${String(count)}`);
    }
  };
  const record = (typeof baseline === "object" && baseline !== null ? baseline : {}) as Partial<BenchRecord>;
  countProblem("warm-up", record.warmupRuns, 0, DEFAULT_WARMUP_RUNS);
  countProblem("measured", record.measuredRuns, 1, DEFAULT_MEASURED_RUNS);
  if (record.benchmark !== SUITE_RECORD.benchmark) problems.push(`the recorder writes benchmark "${SUITE_RECORD.benchmark}"; this record says ${String(record.benchmark)}`);
  const rows: unknown = record.rows;
  if (!Array.isArray(rows) || rows.length !== 1) {
    problems.push(`the recorder writes exactly one suite row; this record has ${Array.isArray(rows) ? rows.length + " row(s)" : "no list of rows"}`);
  }
  const row = Array.isArray(rows) && rows.length === 1 ? (rows[0] as BenchRow) : undefined;
  let sameWork = false;
  if (row) {
    if (row.name !== SUITE_RECORD.row) problems.push(`the recorder writes row "${SUITE_RECORD.row}"; this row is ${String(row.name)}`);
    if (row.ran !== true) {
      problems.push(`the row did not run${typeof row.error === "string" && row.error.length > 0 ? `: ${row.error}` : ""}`);
    } else {
      if (row.error !== undefined) problems.push(`a row that ran carries no error; this one says ${String(row.error)}`);
      const metrics = Array.isArray(row.metrics) ? row.metrics : [];
      const oneWallTime = metrics.length === 1 && metrics[0]?.metric === SUITE_RECORD.metric && metrics[0]?.unit === SUITE_RECORD.unit;
      if (!oneWallTime) {
        problems.push(`the recorder writes exactly one metric, ${SUITE_RECORD.metric} in ${SUITE_RECORD.unit}; this row has ${metrics.map((m) => `${m.metric} in ${m.unit}`).join(", ") || "none"}`);
      } else {
        for (const problem of sampleProblems(record as BenchRecord, row)) problems.push(problem);
      }
    }
    for (const problem of suiteNoteProblems(row.notes, Number(record.warmupRuns), Number(record.measuredRuns))) problems.push(problem);
    if (typeof row.notes?.tests !== "number" || row.ops !== row.notes.tests) {
      problems.push("the row's operation count is not the numeric tests count in its notes");
    }
    const recorded = typeof row.notes?.suite === "string" ? row.notes.suite : undefined;
    if (recorded === undefined || row.workload !== suiteWorkload(recorded)) problems.push("the row's workload does not match its recorded suite identity");
    sameWork = recorded === tests && row.workload === suiteWorkload(tests);
  }
  const inOrder = problems.length === 0;
  if (!sameWork) {
    const shown = row?.workload ?? "none";
    const own = typeof row?.notes?.suite === "string" ? suiteWorkload(row.notes.suite) : undefined;
    problems.push(
      "the baseline is not the same work as this suite: its workload is " + (own ?? shown) + " and this suite's is " + suiteWorkload(tests)
      + " — the test files changed since the record; record a new suite-time baseline (bun run bench record --baseline suite-time, "
      + "which takes the suite once: no warm-up run and one measured run, as the order did)",
    );
  }
  if (!inOrder || !sameWork || !row || row.ran !== true || row.metrics.length !== 1) return { problems, sameWork, inOrder, verdict: null };
  // A later record of the same suite, on the same machine and Bun, with the sampling rule followed.
  const metric = row.metrics[0]!;
  const measured = Math.max(Number(record.measuredRuns), DEFAULT_MEASURED_RUNS);
  const newest: BenchRecord = {
    ...(record as BenchRecord),
    commit: String(record.commit) + "-later",
    warmupRuns: Math.max(Number(record.warmupRuns), DEFAULT_WARMUP_RUNS),
    measuredRuns: measured,
    rows: [{ ...row, metrics: [{ ...metric, samples: Array.from({ length: measured }, () => metric.median) }] }],
  };
  const compared = compareRecords(newest, record as BenchRecord)[0];
  return { problems: [], sameWork: true, inOrder: true, verdict: compared ? compared.verdict + ": " + compared.reason : "no row to compare" };
}
