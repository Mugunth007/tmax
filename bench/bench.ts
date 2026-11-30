/**
 * @file bench.ts
 * @description Runner entry point for the bench harness.
 *
 * Usage:
 *   bench                  → run all 7 microbenchmarks × 3 sizes (21 rows)
 *   bench all              → same as above
 *   bench all medium       → all microbenchmarks, medium size only
 *   bench buffer           → buffer microbenchmark across all 3 sizes
 *   bench buffer medium    → one specific row
 *   bench minibuffer       → M-x candidate-build (enumerate + filter + mapcar)
 *   bench render           → captureFrame render path across all sizes
 *   bench startup          → startEditor() wall time (measured once, size ignored)
 *   bench keynorm          → in-process handleKey per-key dispatch
 *   bench record [--baseline] [name ...]
 *                          → RFC-044: run benchmarks under the sampling rule
 *                             (3 warm-up runs, 5 measured runs) and write one
 *                             result file per benchmark under bench/results/.
 *                             --baseline names the files as the baseline.
 *                             No name: every benchmark, the suite time last.
 *   bench measure [name ...]
 *                          → the same run as `bench record`, printed and
 *                             NOT written: for checking a result by hand
 *   bench check            → RFC-044 §7: compare the newest result of each
 *                             benchmark with its baseline; print the table
 *                             with the limit and PASS or FAIL per row. Also
 *                             holds the suite-time baseline against the suite
 *                             of this checkout (#408): a branch that added or
 *                             changed a test file is another suite, and needs
 *                             a new suite-time baseline.
 *   bench --help           → usage to stdout, exit 0
 *
 * Exits non-zero if any row fails its floor assertion (the microbenchmarks),
 * if any row breaks a limit of RFC-044 §7 (`check`), if the suite-time baseline
 * is not in order for the suite of this checkout (`check`, #408), or if usage is invalid.
 */

import { runBufferBench } from "./micro-buffer.ts";
import { runTLispBench } from "./micro-tlisp.ts";
import { runE2EBench } from "./micro-e2e.ts";
import { runMinibufferBench } from "./micro-minibuffer.ts";
import { runRenderBench } from "./micro-render.ts";
import { runStartupBench } from "./micro-startup.ts";
import { runKeynormBench } from "./micro-keynorm.ts";
import { formatResults, summarize, type BenchResult, type BenchSize } from "./output.ts";
import {
  checkAll,
  checkSuiteBaselineOf,
  isRecordable,
  measureOne,
  parseRunArgs,
  RECORDABLE,
  recordOne,
  type RecordCommand,
  type RecordOptions,
  type SuiteCounts,
} from "./record.ts";
import { DEFAULT_MEASURED_RUNS, DEFAULT_WARMUP_RUNS } from "./results.ts";

const ALL_SIZES: readonly BenchSize[] = ["small", "medium", "large"];

type BenchName = "buffer" | "tlisp" | "e2e" | "minibuffer" | "render" | "startup" | "keynorm";

const KNOWN_BENCHES: readonly string[] = [
  "buffer", "tlisp", "e2e", "minibuffer", "render", "startup", "keynorm", "all", "--help",
];

function usage(): string {
  return [
    "Usage: bench <name> [size]",
    "",
    "  name   one of: buffer | tlisp | e2e | minibuffer | render | startup | keynorm | all | --help   (default: all)",
    "  size   one of: small | medium | large               (default: all sizes)",
    "",
    "Examples:",
    "  bench                        run all 7 microbenchmarks × 3 sizes",
    "  bench all medium             all microbenchmarks, medium size only",
    "  bench buffer medium          single row: buffer microbenchmark, medium fixture",
    "  bench minibuffer             M-x candidate-table enumeration across all sizes",
    "  bench render large           frame render path, large fixture",
    "  bench startup                startEditor() wall time (measured once, size ignored)",
    "  bench record [--baseline] [name ...]",
    "                               RFC-044: 3 warm-up runs + 5 measured runs per benchmark,",
    "                               one result file per benchmark under bench/results/",
    "                               (--baseline: the files later runs compare to)",
    "  bench measure [name ...]     the same run as record, printed and NOT written",
    "  bench check                  RFC-044 §7: newest result vs baseline, limit per row;",
    "                               also holds the suite-time baseline against the suite of this",
    "                               checkout (#408): other test files = another suite = a new baseline",
    "  names for record: " + RECORDABLE.map((r) => r.name).join(" | "),
    "  bench --help                 print this message and exit 0",
  ].join("\n");
}

function isSize(s: string | undefined): s is BenchSize | undefined {
  return s === undefined || s === "small" || s === "medium" || s === "large";
}

async function dispatch(name: BenchName, size: BenchSize | undefined): Promise<BenchResult[]> {
  const sizes: readonly BenchSize[] = size ? [size] : ALL_SIZES;
  const results: BenchResult[] = [];
  for (const s of sizes) {
    switch (name) {
      case "buffer":    results.push(await runBufferBench(s)); break;
      case "tlisp":     results.push(runTLispBench(s)); break;
      case "e2e":       results.push(await runE2EBench(s)); break;
      case "minibuffer": results.push(await runMinibufferBench(s)); break;
      case "render":    results.push(await runRenderBench(s)); break;
      case "startup":   results.push(await runStartupBench(s)); break;
      case "keynorm":   results.push(await runKeynormBench(s)); break;
    }
  }
  return results;
}

/** `bench record` and `bench measure`. Returns the exit code. */
async function run(argv: readonly string[], command: RecordCommand): Promise<number> {
  const parsed = parseRunArgs(argv, command, usage());
  if (typeof parsed === "string") {
    process.stderr.write(`bench: ${parsed}\n`);
    return 2;
  }
  const { names, counts, baseline } = parsed;
  const opts: RecordOptions = { baseline, ...counts };
  const warmup = opts.warmup ?? DEFAULT_WARMUP_RUNS;
  const runs = opts.runs ?? DEFAULT_MEASURED_RUNS;
  // The suite runs once unless counts are given: one run takes about 13 minutes, and the order for the baseline says "take it once".
  const suite: SuiteCounts = counts.warmup === undefined && counts.runs === undefined
    ? { warmup: 0, runs: 1 }
    : { warmup, runs };
  const wanted = names.length > 0 ? RECORDABLE.filter((r) => names.includes(r.name)) : RECORDABLE;
  process.stdout.write(
    `bench ${command}: ${wanted.length} benchmark(s), ${warmup} warm-up run(s) and `
    + `${runs} measured run(s) each (suite-time: ${suite.warmup} and ${suite.runs}), `
    + `${command === "measure" ? "nothing is written" : baseline ? "written as baseline files" : "written as result files to compare with the baseline"}\n`,
  );
  for (const { name } of wanted) {
    const lines = baseline
      ? await recordOne(name, opts)
      : (await measureOne(name, warmup, runs, { ...suite, timeoutMs: opts.timeoutMs })).lines;
    for (const line of lines) process.stdout.write(line + "\n");
  }
  return 0;
}

/**
 * `bench check`. 0: every limited row passes. 1: a limit is broken, a limited workload does
 * not run, or the suite-time baseline is not in order for the suite of this checkout (#408).
 * 2: something cannot be judged.
 */
function check(): number {
  const { lines, failed, unjudged } = checkAll();
  for (const line of lines) process.stdout.write(line + "\n");
  // #408: the suite-time baseline against the suite of THIS checkout. Asked here, where the
  // benchmarks run on demand, and not in the unit suite: a branch that adds or changes a test
  // file is another suite, and no such branch could land green if the unit suite asked this.
  const suiteBaseline = checkSuiteBaselineOf();
  for (const line of suiteBaseline.lines) process.stdout.write(`\n${line}\n`);
  const allFailed = failed + suiteBaseline.failed;
  if (allFailed > 0) {
    process.stdout.write(`\nbench check: ${failed} row(s) fail a limit of RFC-044 §7 or did not run; ${suiteBaseline.failed} problem(s) with the suite-time baseline against the suite of this checkout (#408).\n`);
    return 1;
  }
  if (unjudged > 0) {
    process.stdout.write(`\nbench check: ${unjudged} row(s) or benchmark(s) cannot be judged (no result after the baseline, no baseline, too few samples, or not comparable).\n`);
    return 2;
  }
  return 0;
}

async function main(): Promise<number> {
  const argv = process.argv.slice(2);
  const nameRaw = argv[0] ?? "all";
  const sizeRaw = argv[1];

  if (nameRaw === "record") return run(argv.slice(1), "record");
  if (nameRaw === "measure") return run(argv.slice(1), "measure");
  if (nameRaw === "check") return check();

  if (nameRaw === "--help" || nameRaw === "-h") {
    process.stdout.write(usage() + "\n");
    return 0;
  }

  if (!KNOWN_BENCHES.includes(nameRaw)) {
    process.stderr.write(`bench: unknown benchmark name "${nameRaw}"\n\n${usage()}\n`);
    return 2;
  }
  if (!isSize(sizeRaw)) {
    process.stderr.write(`bench: invalid size "${sizeRaw}" (expected small | medium | large)\n\n${usage()}\n`);
    return 2;
  }

  const results: BenchResult[] = [];
  if (nameRaw === "all") {
    const sizes: readonly BenchSize[] = sizeRaw ? [sizeRaw] : ALL_SIZES;
    for (const s of sizes) {
      results.push(...(await dispatch("buffer", s)));
      results.push(...(await dispatch("tlisp", s)));
      results.push(...(await dispatch("e2e", s)));
      results.push(...(await dispatch("minibuffer", s)));
      results.push(...(await dispatch("render", s)));
      results.push(...(await dispatch("startup", s)));
      results.push(...(await dispatch("keynorm", s)));
    }
  } else {
    results.push(...(await dispatch(nameRaw as BenchName, sizeRaw)));
  }

  const table = formatResults(results);
  const { passed, failed } = summarize(results);
  process.stdout.write(table + "\n");
  process.stdout.write(`\n${passed} passed, ${failed} failed\n`);
  return failed > 0 ? 1 : 0;
}

main().then((code) => {
  process.exit(code);
}).catch((err) => {
  process.stderr.write(`bench: ${err instanceof Error ? err.stack ?? err.message : String(err)}\n`);
  process.exit(1);
});
