/**
 * @file micro-memory.ts
 * @description RFC-044 group 2 — memory of the interpreter (M4).
 *
 * - B6, `runTailLoopBench`: a tail-recursive loop at four sizes up to
 *   1,000,000 steps. The number that matters is the memory KEPT AT THE END:
 *   `retained_bytes`, the heap after the run and a full garbage collection
 *   minus the heap before. Tail calls still run in constant space when it
 *   does not grow with the number of steps.
 * - B7, `runDeepRecursionBench`: a non-tail recursion to a fixed depth. The
 *   number that matters is the PEAK. Two readings are taken, and neither is
 *   an exact continuous peak:
 *   - `deepest_point_bytes`: the heap when the recursion has entered its
 *     last frame, minus the heap before.
 *   - `high_water_bytes`: the largest heap seen at any observation point
 *     (every frame entry, every frame return) and when the program had
 *     returned, minus the heap before. It is a lower bound of the true peak:
 *     what is allocated between two observation points is seen only at the
 *     next one.
 *
 * How the heap is observed: the benchmark defines one builtin,
 * `bench-heap-mark`, that records `process.memoryUsage().heapUsed` and does
 * nothing else, and the T-Lisp program calls it at its observation points.
 * Nothing can be sampled from the outside while the program runs: both
 * evaluators hold the only thread. `process.resourceUsage().maxRSS` exists,
 * but it is the peak of the whole process since it started, so in a warm
 * process it cannot be attributed to one sample; it is not used.
 *
 * Both benchmarks run on the sync evaluator (`execute`) and on the async
 * evaluator (`executeAsync`), because the interpreter change that RFC-044
 * prepares moves the editor onto the async one. Each sample uses a fresh
 * interpreter, so nothing from an earlier sample can be kept. The heap is
 * read as `process.memoryUsage().heapUsed`, and a full synchronous garbage
 * collection (`Bun.gc(true)`, twice) runs before the "before" reading and
 * again before the "retained" reading. The value each program returns is
 * checked, so a loop that stopped early is an error, not a small number.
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
  type NoteValue,
  type SampleOptions,
} from "./results.ts";

/** Step counts of the tail loop. The smallest is the unit test's size. */
export const TAIL_STEPS = [1_000, 10_000, 100_000, 1_000_000] as const;
/** The fixed depth of the non-tail recursion. The unit test uses the depth it passes. */
export const DEEP_DEPTH = 5_000;

export type Evaluator = "sync" | "async";

const EVALUATORS: readonly Evaluator[] = ["sync", "async"];

/** The tail loop. `bench-heap-mark` runs once, on the last step. Returns n. */
const TAIL_DEFUN = "(defun bench-tail (n acc) (if (> n 0) (bench-tail (- n 1) (+ acc 1)) (progn (bench-heap-mark) acc)))";

/**
 * The non-tail recursion. `bench-deep` marks when a frame is entered;
 * `bench-deep-add` marks after the frame's recursive call has returned and
 * is not on the stack during the descent. Returns 1 + 2 + ... + n.
 */
const DEEP_DEFUNS = [
  "(defun bench-deep (n) (progn (bench-heap-mark) (if (= n 0) 0 (bench-deep-add n (bench-deep (- n 1))))))",
  "(defun bench-deep-add (n rest) (progn (bench-heap-mark) (+ n rest)))",
];

/** The names of the memory metrics, in the order every row carries them. */
export const MEMORY_METRICS = [
  "heap_before_bytes",
  "heap_after_bytes",
  "retained_bytes",
  "deepest_point_bytes",
  "high_water_bytes",
  "wall_ms",
] as const;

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
  /** heapUsed at every `bench-heap-mark` call, in call order. */
  readonly marks: number[];
}

/** A fresh interpreter with the defuns defined and the heap-mark builtin in place. */
function makeInterpreter(defuns: readonly string[]): Interpreter {
  const interp = new TLispInterpreterImpl();
  const marks: number[] = [];
  interp.defineBuiltin("bench-heap-mark", () => {
    marks.push(process.memoryUsage().heapUsed);
    return Either.right(createNil());
  });
  for (const defun of defuns) {
    const defined = interp.execute(defun);
    if (defined._tag === "Left") throw new Error(`the benchmark defun failed: ${JSON.stringify(defined.left)}`);
  }
  return { interp, marks };
}

function fullGc(): void {
  Bun.gc(true);
  Bun.gc(true);
}

function heapUsed(): number {
  return process.memoryUsage().heapUsed;
}

function runOn(evaluator: Evaluator, interp: TLispInterpreterImpl, source: string): Promise<unknown> | unknown {
  return evaluator === "sync" ? interp.execute(source) : interp.executeAsync(source);
}

interface MemorySample {
  readonly ms: number;
  readonly heapBefore: number;
  readonly heapAfter: number;
  readonly retained: number;
  readonly deepest: number;
  readonly highWater: number;
}

/** A finite number read out of a T-Lisp value. Throws for anything else. */
function numberValue(value: unknown, what: string): number {
  const v = value as { type?: string; value?: unknown } | null | undefined;
  if (!v || v.type !== "number" || typeof v.value !== "number" || !Number.isFinite(v.value)) {
    throw new Error(`${what}: the program did not return a finite number, it returned ${JSON.stringify(value)}`);
  }
  return v.value;
}

/** What one run must satisfy before its readings count: its result, the number of observations, and which observation is the deepest point. */
export interface ObservationSpec {
  readonly value: number;
  readonly marks: number;
  /** The index (in call order) of the observation taken at the deepest point. */
  readonly deepestMark: number;
}

/**
 * The memory readings of one run, from its observations.
 * - `deepest_point_bytes`: the heap at the deepest point (the observation
 *   `deepestMark`) minus the heap before.
 * - `high_water_bytes`: the largest heap seen at any observation and when the
 *   program had returned, minus the heap before.
 */
export function readings(
  heapBefore: number,
  marks: readonly number[],
  deepestMark: number,
  heapAfter: number,
): { readonly deepest: number; readonly highWater: number } {
  const deepest = marks[deepestMark]! - heapBefore;
  const highWater: number = Math.max(...marks, heapAfter) - heapBefore;
  return { deepest, highWater };
}

/**
 * One run on a fresh interpreter. The program must call `bench-heap-mark`
 * and must come back with the expected value. Throws when the program fails,
 * when it did not observe as often as `spec` says, or when its result is not
 * the expected one.
 */
async function memorySample(
  evaluator: Evaluator,
  defuns: readonly string[],
  source: string,
  spec: ObservationSpec,
): Promise<MemorySample> {
  const { interp, marks } = makeInterpreter(defuns);
  fullGc();
  const heapBefore = heapUsed();
  const start = Bun.nanoseconds();
  let failed: string | undefined;
  let value: unknown;
  try {
    const r = await runOn(evaluator, interp, source);
    const either = r as { _tag?: string; left?: unknown; right?: unknown } | null | undefined;
    if (either?._tag === "Left") failed = JSON.stringify(either.left);
    else value = either?.right;
  } catch (e) {
    failed = `thrown ${e instanceof Error ? `${e.name}: ${e.message}` : String(e)}`;
  }
  const ms = (Bun.nanoseconds() - start) / 1e6;
  const heapAfter = heapUsed();
  fullGc();
  const heapAfterGc = heapUsed();
  const what = `${evaluator} evaluator, ${source}`;
  if (failed) throw new Error(`${what}: ${failed}`);
  if (marks.length !== spec.marks) throw new Error(`${what}: ${marks.length} observations, expected ${spec.marks}`);
  const result = numberValue(value, what);
  if (result !== spec.value) throw new Error(`${what}: the program returned ${result}, expected ${spec.value}`);
  const { deepest, highWater } = readings(heapBefore, marks, spec.deepestMark, heapAfter);
  return { ms, heapBefore, heapAfter, retained: heapAfterGc - heapBefore, deepest, highWater };
}

function row(name: string, ops: number, samples: readonly MemorySample[], notes: Record<string, NoteValue>): BenchRow {
  const bytes = (read: (s: MemorySample) => number, metric: string) =>
    summarize(metric, "bytes", samples.map((s) => read(s)));
  return {
    name,
    ops,
    ran: true,
    metrics: [
      bytes((s) => s.heapBefore, "heap_before_bytes"),
      bytes((s) => s.heapAfter, "heap_after_bytes"),
      bytes((s) => s.retained, "retained_bytes"),
      bytes((s) => s.deepest, "deepest_point_bytes"),
      bytes((s) => s.highWater, "high_water_bytes"),
      summarize("wall_ms", "ms", samples.map((s) => s.ms)),
    ],
    notes,
  };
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

/** 1 + 2 + ... + n, what `bench-deep` returns. */
export function sumTo(n: number): number {
  return (n * (n + 1)) / 2;
}

export async function runTailLoopBench(opts: TailLoopOptions = {}): Promise<BenchRow[]> {
  const steps = opts.steps ?? TAIL_STEPS;
  const rows: BenchRow[] = [];
  for (const evaluator of EVALUATORS) {
    for (const n of steps) {
      // One observation, on the last step; the loop counts its steps and returns n.
      const samples = await collect(
        () => memorySample(evaluator, [TAIL_DEFUN], `(bench-tail ${n} 0)`, { value: n, marks: 1, deepestMark: 0 }),
        opts,
      );
      rows.push(row(`${evaluator}-${n}`, n, samples, {
        evaluator,
        steps: n,
        program: "(bench-tail n 0), a tail-recursive loop; returns n",
        observationPoints: "bench-heap-mark runs once, on the last step",
      }));
    }
  }
  return rows;
}

export async function runDeepRecursionBench(opts: DeepRecursionOptions = {}): Promise<BenchRow[]> {
  const depth = opts.depth ?? DEEP_DEPTH;
  const rows: BenchRow[] = [];
  for (const evaluator of EVALUATORS) {
    // One observation per frame entry (depth + 1 frames) and one per frame return (depth).
    // The entries come first, from the first frame down to the last: the deepest point is entry number depth.
    const observations = 2 * depth + 1;
    const samples = await collect(
      () => memorySample(evaluator, DEEP_DEFUNS, `(bench-deep ${depth})`, { value: sumTo(depth), marks: observations, deepestMark: depth }),
      opts,
    );
    rows.push(row(evaluator, depth, samples, {
      evaluator,
      depthReached: depth,
      program: "(bench-deep depth), a non-tail recursion to a fixed depth; returns depth*(depth+1)/2",
      observationPoints: "bench-heap-mark runs when a frame is entered and after it returns",
      observations,
    }));
  }
  return rows;
}
