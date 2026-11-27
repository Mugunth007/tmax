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
 *   bench check            → RFC-044 §7: compare the newest result of each
 *                             benchmark with its baseline; print the table
 *                             with the limit and PASS or FAIL per row
 *   bench --help           → usage to stdout, exit 0
 *
 * Exits non-zero if any row fails its floor assertion (the microbenchmarks),
 * if any row breaks a limit of RFC-044 §7 (`check`), or if usage is invalid.
 */

import { runBufferBench } from "./micro-buffer.ts";
import { runTLispBench } from "./micro-tlisp.ts";
import { runE2EBench } from "./micro-e2e.ts";
import { runMinibufferBench } from "./micro-minibuffer.ts";
import { runRenderBench } from "./micro-render.ts";
import { runStartupBench } from "./micro-startup.ts";
import { runKeynormBench } from "./micro-keynorm.ts";
import { formatResults, summarize, type BenchResult, type BenchSize } from "./output.ts";
import { isRecordable, RECORDABLE, recordOne, checkAll, type RecordOptions } from "./record.ts";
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
    "  bench check                  RFC-044 §7: newest result vs baseline, limit per row",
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

/** `bench record`: parse the arguments, run, write, print. Returns the exit code. */
async function record(argv: readonly string[]): Promise<number> {
  const names = argv.filter((a) => !a.startsWith("--"));
  const counts: { warmup?: number; runs?: number } = {};
  for (const arg of argv) {
    const m = /^--(warmup|runs)=(\d+)$/.exec(arg);
    if (m) counts[m[1] as "warmup" | "runs"] = Number(m[2]);
  }
  if (counts.warmup !== undefined && counts.warmup < DEFAULT_WARMUP_RUNS) {
    process.stderr.write(`bench record: --warmup must be at least ${DEFAULT_WARMUP_RUNS} (RFC-044 §6)\n`);
    return 2;
  }
  if (counts.runs !== undefined && counts.runs < DEFAULT_MEASURED_RUNS) {
    process.stderr.write(`bench record: --runs must be at least ${DEFAULT_MEASURED_RUNS} (RFC-044 §6)\n`);
    return 2;
  }
  for (const name of names) {
    if (!isRecordable(name)) {
      process.stderr.write(`bench record: unknown benchmark "${name}"\n\n${usage()}\n`);
      return 2;
    }
  }
  const opts: RecordOptions = { baseline: argv.includes("--baseline"), ...counts };
  const wanted = names.length > 0 ? RECORDABLE.filter((r) => names.includes(r.name)) : RECORDABLE;
  process.stdout.write(
    `bench record: ${wanted.length} benchmark(s), ${opts.warmup ?? DEFAULT_WARMUP_RUNS} warm-up run(s) and `
    + `${opts.runs ?? DEFAULT_MEASURED_RUNS} measured run(s) each,${opts.baseline ? " as baseline" : ""}\n`,
  );
  for (const { name } of wanted) {
    for (const line of await recordOne(name, opts)) process.stdout.write(line + "\n");
  }
  return 0;
}

/** `bench check`. Returns 1 when a row breaks a limit. */
function check(): number {
  const { lines, failed } = checkAll();
  for (const line of lines) process.stdout.write(line + "\n");
  return failed > 0 ? 1 : 0;
}

async function main(): Promise<number> {
  const argv = process.argv.slice(2);
  const nameRaw = argv[0] ?? "all";
  const sizeRaw = argv[1];

  if (nameRaw === "record") return record(argv.slice(1));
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
