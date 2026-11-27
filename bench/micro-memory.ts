/**
 * @file micro-memory.ts
 * @description RFC-044 group 2 — memory of the interpreter (M4).
 *
 * - B6, `runTailLoopBench`: a tail-recursive loop at four sizes up to
 *   1,000,000 steps. The number that matters is the memory KEPT AT THE END:
 *   `retained_bytes`, the heap after the run and a full garbage collection minus
 *   the heap before. Tail calls still run in constant space when it does not
 *   grow with the number of steps.
 * - B7, `runDeepRecursionBench`: a non-tail recursion to a fixed depth. The
 *   number that matters is the PEAK: `peak_bytes`, the heap at the deepest
 *   point, read when the recursion has reached its last frame.
 *
 * Both run on the sync evaluator (`execute`) and on the async evaluator
 * (`executeAsync`), one group of rows each, because the interpreter change
 * that RFC-044 prepares moves the editor onto the async one.
 *
 * How the peak is read: the benchmark defines one builtin, `bench-heap-mark`,
 * that records `process.memoryUsage().heapUsed` and does nothing else. The
 * T-Lisp program calls it at its deepest point. Nothing can be sampled from
 * the outside while the program runs: both evaluators hold the only thread.
 *
 * Each sample uses a fresh interpreter, so nothing from an earlier sample can
 * be kept. The heap is read as `process.memoryUsage().heapUsed`, and a full
 * synchronous garbage collection (`Bun.gc(true)`, twice) runs before the
 * "before" reading and again before the "after" reading.
 *
 * A sample that cannot run (for example a stack overflow) is an error of the
 * benchmark: it is thrown, not recorded as a small memory number.
 */

import { Either } from "../src/utils/task-either.ts";
import { TLispInterpreterImpl } from "../src/tlisp/interpreter.ts";
import { createNil } from "../src/tlisp/values.ts";
import {
  DEFAULT_MEASURED_RUNS,
  DEFAULT_WARMUP_RUNS,
  summarize,
  type BenchRow,
  type SampleOptions,
} from "./results.ts";

/** Step counts of the tail loop. The smallest is the unit test's size. */
export const TAIL_STEPS = [1_000, 10_000, 100_000, 1_000_000] as const;
/** The fixed depth of the non-tail recursion. The unit test uses the depth it passes. */
export const DEEP_DEPTH = 5_000;

export type Evaluator = "sync" | "async";

const EVALUATORS: readonly Evaluator[] = ["sync", "async"];

const TAIL_DEFUN = "(defun bench-tail (n acc) (if (> n 0) (bench-tail (- n 1) (+ acc 1)) (progn (bench-heap-mark) acc)))";
const DEEP_DEFUN = "(defun bench-deep (n) (if (= n 0) (progn (bench-heap-mark) 0) (+ n (bench-deep (- n 1)))))";

/** `warmup` and `runs` come from `SampleOptions` (3 and 5 by default). */
export type MemoryOptions = SampleOptions;

export interface TailLoopOptions extends MemoryOptions {
  /** Step counts to run, ascending. */
  readonly steps?: readonly number[];
}

export interface DeepRecursionOptions extends MemoryOptions {
  readonly depth?: number;
}

interface Interpreter {
  readonly interp: TLispInterpreterImpl;
  /** heapUsed at every `bench-heap-mark` call. */
  readonly marks: number[];
}

/** A fresh interpreter with `defun` defined and the heap-mark builtin in place. */
function makeInterpreter(defun: string): Interpreter {
  const interp = new TLispInterpreterImpl();
  const marks: number[] = [];
  interp.defineBuiltin("bench-heap-mark", () => {
    marks.push(process.memoryUsage().heapUsed);
    return Either.right(createNil());
  });
  const defined = interp.execute(defun);
  if (defined._tag === "Left") throw new Error(`the benchmark defun failed: ${JSON.stringify(defined.left)}`);
  return { interp, marks };
}

function fullGc(): void {
  Bun.gc(true);
  Bun.gc(true);
}

function heapUsed(): number {
  return process.memoryUsage().heapUsed;
}

function runOn(eval_: Evaluator, interp: TLispInterpreterImpl, source: string): Promise<unknown> | unknown {
  return eval_ === "sync" ? interp.execute(source) : interp.executeAsync(source);
}

interface MemorySample {
  readonly ms: number;
  readonly heapBefore: number;
  readonly heapAfter: number;
  readonly kept: number;
  readonly peak: number;
}

/** One run on a fresh interpreter. Throws when the program fails or never reaches its deepest point. */
async function memorySample(
  evaluator: Evaluator,
  defun: string,
  source: string,
): Promise<MemorySample> {
  const { interp, marks } = makeInterpreter(defun);
  fullGc();
  const heapBefore = heapUsed();
  const start = Bun.nanoseconds();
  let failed: string | undefined;
  try {
    const r = await runOn(evaluator, interp, source);
    if (r instanceof Object && "_tag" in r && r._tag === "Left") failed = JSON.stringify(r);
  } catch (e) {
    failed = `thrown ${e instanceof Error ? `${e.name}: ${e.message}` : String(e)}`;
  }
  const ms = (Bun.nanoseconds() - start) / 1e6;
  if (failed) throw new Error(`${evaluator} evaluator, ${source}: ${failed}`);
  if (marks.length !== 1) throw new Error(`${evaluator} evaluator, ${source}: the program reached its deepest point ${marks.length} times, expected 1`);
  const heapAfter = heapUsed();
  fullGc();
  const heapAfterGc = heapUsed();
  return {
    ms,
    heapBefore,
    heapAfter,
    kept: heapAfterGc - heapBefore,
    peak: marks[0]! - heapBefore,
  };
}

function metricList(samples: readonly MemorySample[]): BenchRow["metrics"] {
  return [
    summarize("heap_before_bytes", "bytes", samples.map((s) => s.heapBefore)),
    summarize("heap_after_bytes", "bytes", samples.map((s) => s.heapAfter)),
    summarize("retained_bytes", "bytes", samples.map((s) => s.kept)),
    summarize("peak_bytes", "bytes", samples.map((s) => s.peak)),
    summarize("wall_ms", "ms", samples.map((s) => s.ms)),
  ];
}

/** Call `fn` `warmup` times unmeasured, then `runs` times, and return the measured samples. */
async function collect(fn: () => Promise<MemorySample>, opts: MemoryOptions): Promise<MemorySample[]> {
  const warmup = opts.warmup ?? DEFAULT_WARMUP_RUNS;
  const runs = opts.runs ?? DEFAULT_MEASURED_RUNS;
  if (warmup < 0 || runs < 1) throw new Error(`memory samples need warmup >= 0 and runs >= 1 (got ${warmup}, ${runs})`);
  for (let i = 0; i < warmup; i++) await fn();
  const out: MemorySample[] = [];
  for (let i = 0; i < runs; i++) out.push(await fn());
  return out;
}

export async function runTailLoopBench(opts: TailLoopOptions = {}): Promise<BenchRow[]> {
  const steps = opts.steps ?? TAIL_STEPS;
  const rows: BenchRow[] = [];
  for (const evaluator of EVALUATORS) {
    for (const n of steps) {
      const samples = await collect(() => memorySample(evaluator, TAIL_DEFUN, `(bench-tail ${n} 0)`), opts);
      rows.push({
        name: `${evaluator}-${n}`,
        ops: n,
        ran: true,
        metrics: metricList(samples),
        notes: { evaluator, steps: n, program: "(bench-tail n 0), a tail-recursive loop" },
      });
    }
  }
  return rows;
}

export async function runDeepRecursionBench(opts: DeepRecursionOptions = {}): Promise<BenchRow[]> {
  const depth = opts.depth ?? DEEP_DEPTH;
  const rows: BenchRow[] = [];
  for (const evaluator of EVALUATORS) {
    const samples = await collect(() => memorySample(evaluator, DEEP_DEFUN, `(bench-deep ${depth})`), opts);
    rows.push({
      name: evaluator,
      ops: depth,
      ran: true,
      metrics: metricList(samples),
      notes: { evaluator, depthReached: depth, program: "(bench-deep depth), a non-tail recursion to a fixed depth" },
    });
  }
  return rows;
}
