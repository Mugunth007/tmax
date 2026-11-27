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
  workloadId,
  type BenchRow,
  type Metric,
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

/** The metrics of a deep-recursion row, in the order the row carries them. */
export const DEEP_METRICS = [
  "heap_before_bytes", "heap_after_bytes", "retained_bytes", "deepest_point_bytes", "high_water_bytes", "wall_ms",
] as const;

/**
 * The metrics of a tail-loop row, in the order the row carries them. Every
 * sample is a pair: the run, and a control (the same evaluator, a fresh
 * interpreter, the same reading, a zero-step call). `retained_adjusted_bytes`
 * is the run's `retained_bytes` minus its control's: the control shows how
 * much the heap moved for reasons other than the loop (the setup of a fresh
 * interpreter, the reading itself), and subtracting it removes that much.
 * It does not isolate everything that moves a heap; the control's own spread
 * says how much is left, and the limit check refuses a verdict when the
 * spread is as large as the limit.
 */
export const TAIL_METRICS = [
  "heap_before_bytes", "heap_after_bytes", "retained_bytes",
  "control_retained_bytes", "retained_adjusted_bytes",
  "deepest_point_bytes", "high_water_bytes", "wall_ms",
] as const;

/** The limit of the spread of the control readings (the largest minus the smallest of a row) above which the growth limit is not judged. */
export const CONTROL_SPREAD_LIMIT_BYTES = 1024 * 1024;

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

interface TailSample {
  readonly work: MemorySample;
  /** The paired control: the same evaluator, a fresh interpreter, a zero-step call. */
  readonly control: MemorySample;
}

/** One row of a benchmark. `metrics` are made by the caller, so that the two benchmarks keep their own lists. */
function row(name: string, workload: string, ops: number, metrics: readonly Metric[], notes: Record<string, NoteValue>): BenchRow {
  return { name, workload, ops, ran: true, metrics: [...metrics], notes };
}

const bytes = (values: readonly number[], metric: string) => summarize(metric, "bytes", values);

/** Call `fn` `warmup` times unmeasured, then `runs` times, and return the measured samples. */
async function collect<T>(fn: (index: number) => Promise<T>, opts: MemoryOptions): Promise<T[]> {
  const warmup = opts.warmup ?? DEFAULT_WARMUP_RUNS;
  const runs = opts.runs ?? DEFAULT_MEASURED_RUNS;
  if (warmup < 0 || runs < 1) throw new Error(`memory samples need warmup >= 0 and runs >= 1 (got ${warmup}, ${runs})`);
  for (let i = 0; i < warmup; i++) await fn(i);
  const out: T[] = [];
  for (let i = 0; i < runs; i++) out.push(await fn(i));
  return out;
}

/** 1 + 2 + ... + n, what `bench-deep` returns. */
export function sumTo(n: number): number {
  return (n * (n + 1)) / 2;
}

/**
 * One tail-loop sample: the run and its control. The two take turns going
 * first from one sample to the next, so that "ran second" is not always the
 * same one.
 */
export async function tailPair(evaluator: Evaluator, steps: number, pair: number): Promise<TailSample> {
  const work = () => memorySample(evaluator, [TAIL_DEFUN], `(bench-tail ${steps} 0)`, { value: steps, marks: 1, deepestMark: 0 });
  const control = () => memorySample(evaluator, [TAIL_DEFUN], "(bench-tail 0 0)", { value: 0, marks: 1, deepestMark: 0 });
  return pair % 2 === 0
    ? { work: await work(), control: await control() }
    : { control: await control(), work: await work() };
}

/** The spread of a list of numbers: the largest minus the smallest. */
export function spread(values: readonly number[]): number {
  return values.length === 0 ? 0 : Math.max(...values) - Math.min(...values);
}

export async function runTailLoopBench(opts: TailLoopOptions = {}): Promise<BenchRow[]> {
  const steps = opts.steps ?? TAIL_STEPS;
  const rows: BenchRow[] = [];
  for (const evaluator of EVALUATORS) {
    for (const n of steps) {
      // One observation per run, on the last step; the loop counts its steps and returns n.
      const samples = await collect((index) => tailPair(evaluator, n, index), opts);
      rows.push(row(`${evaluator}-${n}`, workloadId("tail-loop", 1, { evaluator, steps: n, defun: TAIL_DEFUN, observations: 1, control: "zero-step call, paired" }), n, [
        bytes(samples.map((s) => s.work.heapBefore), "heap_before_bytes"),
        bytes(samples.map((s) => s.work.heapAfter), "heap_after_bytes"),
        bytes(samples.map((s) => s.work.retained), "retained_bytes"),
        bytes(samples.map((s) => s.control.retained), "control_retained_bytes"),
        bytes(samples.map((s) => s.work.retained - s.control.retained), "retained_adjusted_bytes"),
        bytes(samples.map((s) => s.work.deepest), "deepest_point_bytes"),
        bytes(samples.map((s) => s.work.highWater), "high_water_bytes"),
        summarize("wall_ms", "ms", samples.map((s) => s.work.ms)),
      ], {
        evaluator,
        steps: n,
        program: "(bench-tail n 0), a tail-recursive loop; returns n",
        observationPoints: "bench-heap-mark runs once, on the last step",
        control: "a zero-step call (bench-tail 0 0) on a fresh interpreter of the same evaluator, paired with each sample, taking turns going first",
        controlSpreadBytes: spread(samples.map((s) => s.control.retained)),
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
    rows.push(row(evaluator, workloadId("deep-recursion", 1, { evaluator, depth, defuns: DEEP_DEFUNS, observations }), depth, [
      bytes(samples.map((s) => s.heapBefore), "heap_before_bytes"),
      bytes(samples.map((s) => s.heapAfter), "heap_after_bytes"),
      bytes(samples.map((s) => s.retained), "retained_bytes"),
      bytes(samples.map((s) => s.deepest), "deepest_point_bytes"),
      bytes(samples.map((s) => s.highWater), "high_water_bytes"),
      summarize("wall_ms", "ms", samples.map((s) => s.ms)),
    ], {
      evaluator,
      depthReached: depth,
      program: "(bench-deep depth), a non-tail recursion to a fixed depth; returns depth*(depth+1)/2",
      observationPoints: "bench-heap-mark runs when a frame is entered and after it returns",
      observations,
    }));
  }
  return rows;
}
