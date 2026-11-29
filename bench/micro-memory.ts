/**
 * @file micro-memory.ts
 * @description RFC-044 group 2 — memory of the interpreter (M4).
 *
 * - B6, `runTailLoopBench`: a tail-recursive loop at four sizes up to
 *   1,000,000 steps. The number the limit of §7 speaks of is the memory KEPT
 *   AT THE END: `retained_bytes`, the heap after the run and a collection
 *   minus the heap before. Tail calls still run in constant space when it
 *   does not grow with the number of steps. `live_at_last_step_bytes` is the
 *   live heap while the loop is at its last step.
 * - B7, `runDeepRecursionBench`: a non-tail recursion to a fixed depth. The
 *   number that matters is the LIVE MEMORY at the deepest point:
 *   `live_at_deepest_bytes`, read when the recursion has entered its last
 *   frame. That is what the frames keep; `notes.liveByDepth` gives the
 *   medians at about five depths on the way down.
 *
 * How the heap is read. `process.memoryUsage().heapUsed` is not a live
 * number: it changes when the collector accounts the heap, so after a large
 * run a reading can stay the same through many megabytes of new objects
 * (measured: 10,001 readings in one recursion, all equal to the reading
 * before it, while the recursion held 3 MB). So every observation is made
 * in two steps, by one builtin the benchmark defines: one synchronous
 * collection of the whole heap (`Bun.gc(true)`), then the reading. What it
 * says is the LIVE heap at that point: what the program keeps, with the
 * garbage gone. The builtin is called `bench-heap-mark` (the T-Lisp program
 * says where) and `bench-heap-frame` (the builtin itself observes at every
 * `step`-th frame and at the last one). Nothing can be sampled from outside
 * while the program runs: both evaluators hold the only thread.
 * `process.resourceUsage().maxRSS` is the peak of the whole process since it
 * started, so it cannot be attributed to one sample; it is not used.
 *
 * A reading minus the reading before the run still moves with things that
 * are not the program: what the JIT built and threw away, what an earlier
 * sample left (measured: up to 0.5 MB, in both directions, on a heap of
 * 100 MB). So every sample of both benchmarks is a PAIR: the run, and a
 * control (the same evaluator, a fresh interpreter, the same reading, and
 * no work: a zero-step call, a recursion of depth 0), taking turns going
 * first. The `*_adjusted_bytes` columns are the run's reading minus its
 * control's. The adjustment does not isolate everything that moves a heap:
 * when the control readings of a row spread as much as the limit, the limit
 * check reports NOT COMPARABLE instead of a verdict.
 *
 * What is NOT read: the garbage a program leaves behind before it is
 * collected (the async evaluator leaves about 2 KB per step).
 * `heap_after_bytes` is the raw reading when the program has returned,
 * before the final collection; it says what the last collection accounted,
 * no more, and it is kept for its order of magnitude only.
 *
 * Both benchmarks run on the sync evaluator (`execute`) and on the async
 * evaluator (`executeAsync`): the editor sends every command through the
 * async one. Each sample uses a fresh interpreter, so nothing from an
 * earlier sample can be kept. The value each program returns is checked, so
 * a loop that stopped early is an error, not a small memory number.
 * `wall_ms` is the whole run, the collections included; `program_ms` is the
 * run without the time the observations spent collecting.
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

/** The version of the workload identities: 2 since an observation collects before it reads and every sample has a control. */
const WORKLOAD_VERSION = 2;

/** How an observation is made: one collection, then the reading. */
const OBSERVATION = "one collection, then the reading";

/** The tail loop. `bench-heap-mark` runs once, on the last step. Returns n. */
const TAIL_DEFUN = "(defun bench-tail (n acc) (if (> n 0) (bench-tail (- n 1) (+ acc 1)) (progn (bench-heap-mark) acc)))";

/**
 * The non-tail recursion. `bench-heap-frame` is told the depth of each
 * frame as it is entered; the builtin observes at every `step`-th frame and
 * at the last one. Returns 1 + 2 + ... + n.
 */
const DEEP_DEFUN = "(defun bench-deep (n) (progn (bench-heap-frame n) (if (= n 0) 0 (bench-deep-add n (bench-deep (- n 1))))))";
const DEEP_ADD_DEFUN = "(defun bench-deep-add (n rest) (+ n rest))";
const DEEP_DEFUNS = [DEEP_DEFUN, DEEP_ADD_DEFUN] as const;

/** The metrics of a deep-recursion row, in the order the row carries them. */
export const DEEP_METRICS = [
  "heap_before_bytes", "live_at_deepest_bytes", "control_live_at_top_bytes", "live_at_deepest_adjusted_bytes",
  "live_after_return_bytes", "retained_bytes", "heap_after_bytes", "program_ms", "wall_ms",
] as const;

/** The metrics of a tail-loop row, in the order the row carries them. */
export const TAIL_METRICS = [
  "heap_before_bytes", "live_at_last_step_bytes", "control_live_at_last_step_bytes", "live_at_last_step_adjusted_bytes",
  "retained_bytes", "control_retained_bytes", "retained_adjusted_bytes", "heap_after_bytes", "program_ms", "wall_ms",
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

/** About five observations on the way down: one every `step` frames. */
export function observationStep(depth: number): number {
  return Math.max(1, Math.floor(depth / 5));
}

/** The frame numbers (`n`) at which the deep recursion observes, from the first frame down to the last. */
export function observedDepths(depth: number, step: number): number[] {
  const ns: number[] = [];
  for (let n = depth; n >= 0; n--) if (n === 0 || n % step === 0) ns.push(n);
  return ns;
}

/** How many observations the deep recursion makes at `depth`: the frames it enters at every `step`-th level down to the last, and one after the return. */
export function deepObservations(depth: number): { entries: number; step: number } {
  const step = observationStep(depth);
  return { entries: observedDepths(depth, step).length, step };
}

/** The program of the deep recursion: the sum, and one observation after the top call returned. */
const deepProgram = (depth: number): string => `(let ((sum (bench-deep ${depth}))) (progn (bench-heap-mark) sum))`;

/** The live heap at every observation, minus the heap before the run. */
export function liveReadings(heapBefore: number, marks: readonly number[]): number[] {
  return marks.map((m) => m - heapBefore);
}

/** The spread of a list of numbers: the largest minus the smallest. */
export function spread(values: readonly number[]): number {
  return values.length === 0 ? 0 : Math.max(...values) - Math.min(...values);
}

/** 1 + 2 + ... + n, what `bench-deep` returns. */
export function sumTo(n: number): number {
  return (n * (n + 1)) / 2;
}

interface Interpreter {
  readonly interp: TLispInterpreterImpl;
  /** heapUsed at every observation, in order. */
  readonly marks: number[];
  /** The nanoseconds the observations spent collecting. */
  observeNs(): number;
}

/** One synchronous collection of the whole heap. After it, `heapUsed` is accounted. */
function fullGc(): void {
  Bun.gc(true);
}

function heapUsed(): number {
  return process.memoryUsage().heapUsed;
}

/**
 * A fresh interpreter with the defuns defined and the observation builtins
 * in place. To observe is to collect and then read.
 */
function makeInterpreter(defuns: readonly string[], frameStep: number | null): Interpreter {
  const interp = new TLispInterpreterImpl();
  const marks: number[] = [];
  let observeNs = 0;
  const observe = (): void => {
    const start = Bun.nanoseconds();
    fullGc();
    observeNs += Bun.nanoseconds() - start;
    marks.push(heapUsed());
  };
  interp.defineBuiltin("bench-heap-mark", () => {
    observe();
    return Either.right(createNil());
  });
  if (frameStep !== null) {
    interp.defineBuiltin("bench-heap-frame", (args) => {
      const n = args[0];
      if (n && n.type === "number" && typeof n.value === "number" && (n.value === 0 || n.value % frameStep === 0)) observe();
      return Either.right(createNil());
    });
  }
  for (const defun of defuns) {
    const defined = interp.execute(defun);
    if (defined._tag === "Left") throw new Error(`the benchmark defun failed: ${JSON.stringify(defined.left)}`);
  }
  return { interp, marks, observeNs: () => observeNs };
}

function runOn(evaluator: Evaluator, interp: TLispInterpreterImpl, source: string): Promise<unknown> | unknown {
  return evaluator === "sync" ? interp.execute(source) : interp.executeAsync(source);
}

interface MemorySample {
  /** The whole run, the collections inside it included. */
  readonly ms: number;
  /** The run without the collections of the observations inside it. */
  readonly programMs: number;
  readonly heapBefore: number;
  readonly heapAfter: number;
  readonly retained: number;
  /** The live heap at every observation, minus the heap before. */
  readonly live: readonly number[];
}

/** A finite number read out of a T-Lisp value. Throws for anything else. */
function numberValue(value: unknown, what: string): number {
  const v = value as { type?: string; value?: unknown } | null | undefined;
  if (!v || v.type !== "number" || typeof v.value !== "number" || !Number.isFinite(v.value)) {
    throw new Error(`${what}: the program did not return a finite number, it returned ${JSON.stringify(value)}`);
  }
  return v.value;
}

/** What one run must satisfy before its readings count. */
export interface ObservationSpec {
  readonly value: number;
  /** How many observations the program makes. */
  readonly marks: number;
}

/**
 * One run on a fresh interpreter. The program must observe exactly
 * `spec.marks` times and must come back with `spec.value`. Throws when it
 * does not.
 */
async function memorySample(
  evaluator: Evaluator,
  defuns: readonly string[],
  frameStep: number | null,
  source: string,
  spec: ObservationSpec,
): Promise<MemorySample> {
  const { interp, marks, observeNs } = makeInterpreter(defuns, frameStep);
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
  return {
    ms,
    programMs: ms - observeNs() / 1e6,
    heapBefore,
    heapAfter,
    retained: heapAfterGc - heapBefore,
    live: liveReadings(heapBefore, marks),
  };
}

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

/** A sample: the run and its control. The two take turns going first, so that "ran second" is not always the same one. */
interface Pair {
  readonly work: MemorySample;
  readonly control: MemorySample;
}

const paired = async (work: () => Promise<MemorySample>, control: () => Promise<MemorySample>, pair: number): Promise<Pair> =>
  pair % 2 === 0 ? { work: await work(), control: await control() } : { control: await control(), work: await work() };

const bytes = (values: readonly number[], metric: string) => summarize(metric, "bytes", values);
const mss = (values: readonly number[], metric: string) => summarize(metric, "ms", values);

export async function runTailLoopBench(opts: TailLoopOptions = {}): Promise<BenchRow[]> {
  const steps = opts.steps ?? TAIL_STEPS;
  const rows: BenchRow[] = [];
  for (const evaluator of EVALUATORS) {
    for (const n of steps) {
      // One observation, on the last step; the loop counts its steps and returns n.
      const samples = await collect(
        (index) => paired(
          () => memorySample(evaluator, [TAIL_DEFUN], null, `(bench-tail ${n} 0)`, { value: n, marks: 1 }),
          () => memorySample(evaluator, [TAIL_DEFUN], null, "(bench-tail 0 0)", { value: 0, marks: 1 }),
          index,
        ),
        opts,
      );
      const ofWork = (read: (work: MemorySample) => number): number[] => samples.map((s) => read(s.work));
      const controlLive = samples.map((s) => s.control.live[0]!);
      rows.push({
        name: `${evaluator}-${n}`,
        workload: workloadId("tail-loop", WORKLOAD_VERSION, { evaluator, steps: n, defun: TAIL_DEFUN, observations: `one, on the last step, ${OBSERVATION}`, control: "zero-step call, paired" }),
        ops: n,
        ran: true,
        metrics: [
          bytes(ofWork((work) => work.heapBefore), "heap_before_bytes"),
          bytes(ofWork((work) => work.live[0]!), "live_at_last_step_bytes"),
          bytes(controlLive, "control_live_at_last_step_bytes"),
          bytes(samples.map((s) => s.work.live[0]! - s.control.live[0]!), "live_at_last_step_adjusted_bytes"),
          bytes(ofWork((work) => work.retained), "retained_bytes"),
          bytes(samples.map((s) => s.control.retained), "control_retained_bytes"),
          bytes(samples.map((s) => s.work.retained - s.control.retained), "retained_adjusted_bytes"),
          bytes(ofWork((work) => work.heapAfter - work.heapBefore), "heap_after_bytes"),
          mss(ofWork((work) => work.programMs), "program_ms"),
          mss(ofWork((work) => work.ms), "wall_ms"),
        ],
        notes: {
          evaluator,
          steps: n,
          program: "(bench-tail n 0), a tail-recursive loop; returns n",
          observation: `on the last step: ${OBSERVATION}`,
          control: "a zero-step call (bench-tail 0 0) on a fresh interpreter of the same evaluator, paired with each sample, taking turns going first; its readings are taken off the run's",
          controlSpreadBytes: spread(samples.map((s) => s.control.retained)),
        },
      });
    }
  }
  return rows;
}

/** One deep-recursion sample: the run, and the same program at depth 0 as its control. */
export async function deepPair(evaluator: Evaluator, depth: number, pair: number): Promise<Pair> {
  const { step } = deepObservations(depth);
  const run = (d: number) => {
    const { entries } = deepObservations(d);
    return memorySample(evaluator, DEEP_DEFUNS, step, deepProgram(d), { value: sumTo(d), marks: entries + 1 });
  };
  return paired(() => run(depth), () => run(0), pair);
}

export async function runDeepRecursionBench(opts: DeepRecursionOptions = {}): Promise<BenchRow[]> {
  const depth = opts.depth ?? DEEP_DEPTH;
  const { entries, step } = deepObservations(depth);
  const rows: BenchRow[] = [];
  for (const evaluator of EVALUATORS) {
    // The entries come first, from the first frame down to the last: the deepest point is the last entry. Then one observation after the return.
    const samples = await collect((index) => deepPair(evaluator, depth, index), opts);
    const ofWork = (read: (work: MemorySample) => number): number[] => samples.map((s) => read(s.work));
    const liveAt = (i: number): number[] => ofWork((work) => work.live[i]!);
    // The control's reading at the top of its empty recursion is the drift of the reading itself: taken off the run's readings.
    const drift = samples.map((s) => s.control.live[0]!);
    const adjusted = (values: readonly number[]): number[] => values.map((live, i) => live - drift[i]!);
    // The observations on the way down, from the deepest to the top: the frames then on the stack, and the median live heap.
    const byDepth = observedDepths(depth, step).map((n) => depth - n).reverse().map((frames, k) => {
      const metric = bytes(adjusted(liveAt(entries - 1 - k)), "live_bytes");
      return `${frames} frames: ${Math.round(metric.median)} bytes (p95 ${Math.round(metric.p95)})`;
    });
    rows.push({
      name: evaluator,
      workload: workloadId("deep-recursion", WORKLOAD_VERSION, { evaluator, depth, defuns: DEEP_DEFUNS, step, observation: `at every step-th frame, the last one, and after the return: ${OBSERVATION}`, control: "the same program at depth 0, paired" }),
      ops: depth,
      ran: true,
      metrics: [
        bytes(ofWork((work) => work.heapBefore), "heap_before_bytes"),
        bytes(liveAt(entries - 1), "live_at_deepest_bytes"),
        bytes(drift, "control_live_at_top_bytes"),
        bytes(adjusted(liveAt(entries - 1)), "live_at_deepest_adjusted_bytes"),
        bytes(liveAt(entries), "live_after_return_bytes"),
        bytes(ofWork((work) => work.retained), "retained_bytes"),
        bytes(ofWork((work) => work.heapAfter - work.heapBefore), "heap_after_bytes"),
        mss(ofWork((work) => work.programMs), "program_ms"),
        mss(ofWork((work) => work.ms), "wall_ms"),
      ],
      notes: {
        evaluator,
        depthReached: depth,
        program: "(bench-deep depth), a non-tail recursion to a fixed depth; returns depth*(depth+1)/2",
        observation: `on entering every ${step}th frame, on entering the last frame, and after the return: ${OBSERVATION}`,
        observations: entries + 1,
        control: "the same program at depth 0 (no frame on the stack) on a fresh interpreter of the same evaluator, paired with each sample, taking turns going first; its reading at the top is taken off the run's",
        liveByDepth: byDepth.join("; "),
      },
    });
  }
  return rows;
}
