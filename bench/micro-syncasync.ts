/**
 * @file micro-syncasync.ts
 * @description RFC-044 B3 (M1) — the same program on the sync evaluator and
 * on the async evaluator.
 *
 * `TLispInterpreterImpl.execute` runs a program on the sync evaluator
 * (`evaluator.eval`); `executeAsync` runs it on the async evaluator
 * (`evaluator.evalAsync`). The editor sends every key binding through the
 * async one (`executeCommandAsync`). This benchmark runs the same programs on
 * both and reports the two times side by side and their ratio
 * (async / sync): the cost of the promise-returning path against the
 * recursive path, with nothing else in the way.
 *
 * The programs are the four that RFC-044 names: arithmetic in a loop, a
 * tail-recursive loop, list work (mapcar and filter over a list), and many
 * small function calls. Both evaluators receive the same source string from
 * one interpreter, so after the first call they share one parsed program:
 * the interpreter's parse cache is keyed by the source, and the unit test
 * pins that no sample re-parses. Every result is checked twice before its
 * time becomes a sample: against the expected result, written a second time
 * in TypeScript (`expectedResult`), and against the other evaluator's value.
 * Every number stays finite, so "equal" cannot be two Infinities.
 *
 * A program that cannot run on the async evaluator as it is becomes a row
 * without samples that says so. The evaluator is not changed to make it run.
 *
 * `micro-tlisp.ts` stays what it was: the sync evaluator on one small
 * command, with its regression floor.
 */

import { TLispInterpreterImpl } from "../src/tlisp/interpreter.ts";
import { Either } from "../src/utils/task-either.ts";
import { workloadId } from "./results.ts";
import {
  DEFAULT_MEASURED_RUNS,
  DEFAULT_WARMUP_RUNS,
  summarize,
  type BenchRow,
  type SampleOptions,
} from "./results.ts";

/** Steps (or list length) of one run of each program. */
export const STEPS = 10_000;

export interface SyncAsyncOptions extends SampleOptions {
  /** Steps per program. The unit test uses the smallest size. */
  readonly steps?: number;
}

export interface Program {
  readonly name: string;
  /** Definitions, run once per interpreter before anything is timed. May use `{n}`. */
  readonly setup: readonly string[];
  /** The form that is timed. `{n}` is replaced by the step count. */
  readonly body: string;
}

/**
 * A function called once per step: "many small function calls" on top of the
 * loop's own tail calls.
 */
const CALLS_SETUP = [
  "(defun syncasync-add-one (x) (+ x 1))",
  "(defun syncasync-calls (n acc) (if (> n 0) (syncasync-calls (- n 1) (syncasync-add-one acc)) acc))",
];

/** Builds (1 2 ... n). The list the list work runs over. */
const LIST_SETUP = "(defun syncasync-iota (n acc) (if (= n 0) acc (syncasync-iota (- n 1) (cons n acc))))";

/**
 * The programs. Every number stays finite: the arithmetic loop keeps its
 * value below a million with `mod`, because a product that grows past the
 * exact-integer range would make both evaluators return the same Infinity
 * or NaN, and "equal" would then mean nothing.
 */
export const PROGRAMS: readonly Program[] = [
  {
    name: "arithmetic",
    setup: [],
    body: "(let ((i 0) (a 0)) (while (< i {n}) (setq a (mod (+ (* a 3) (mod i 7) 1) 1000003)) (setq i (+ i 1))) a)",
  },
  {
    name: "tail-loop",
    setup: ["(defun syncasync-tail (n acc) (if (> n 0) (syncasync-tail (- n 1) (+ acc 1)) acc))"],
    body: "(syncasync-tail {n} 0)",
  },
  {
    name: "mapcar",
    setup: [LIST_SETUP, "(defvar syncasync-list (syncasync-iota {n} (list)))"],
    body: "(mapcar (lambda (x) (* x x)) syncasync-list)",
  },
  {
    name: "filter",
    setup: [LIST_SETUP, "(defvar syncasync-list (syncasync-iota {n} (list)))"],
    body: "(filter (lambda (x) (= (mod x 2) 0)) syncasync-list)",
  },
  {
    name: "small-calls",
    setup: CALLS_SETUP,
    body: "(syncasync-calls {n} 0)",
  },
];

/** What a program must compute, written here a second time in TypeScript, so that the T-Lisp result is checked against it and not only against itself. */
export function expectedResult(name: string, steps: number): number | number[] {
  switch (name) {
    case "arithmetic": {
      let a = 0;
      for (let i = 0; i < steps; i++) a = (a * 3 + (i % 7) + 1) % 1_000_003;
      return a;
    }
    case "tail-loop":
    case "small-calls":
      return steps;
    case "mapcar":
      return Array.from({ length: steps }, (_, k) => (k + 1) * (k + 1));
    case "filter":
      return Array.from({ length: Math.floor(steps / 2) }, (_, k) => 2 * (k + 1));
    default:
      throw new Error(`no expected result for program ${name}`);
  }
}

/** A T-Lisp value as the interpreter returns it: a tagged object. */
type TLispValue = { type: string; value?: unknown; [k: string]: unknown };

function isTLispValue(v: unknown): v is TLispValue {
  return typeof v === "object" && v !== null && typeof (v as TLispValue).type === "string";
}

/**
 * Structural equality of two T-Lisp values. Numbers are compared with
 * `Object.is`, so a NaN is never equal to anything and two Infinities are not
 * "the same result". Lists are compared element by element.
 */
export function tlispEqual(a: unknown, b: unknown): boolean {
  if (!isTLispValue(a) || !isTLispValue(b)) return false;
  if (a.type !== b.type) return false;
  if (a.type === "number") {
    const x = a.value, y = b.value;
    return typeof x === "number" && typeof y === "number" && Number.isFinite(x) && Number.isFinite(y) && Object.is(x, y);
  }
  if (a.type === "list") {
    const x = a.value, y = b.value;
    if (!Array.isArray(x) || !Array.isArray(y) || x.length !== y.length) return false;
    return x.every((item, i) => tlispEqual(item, y[i]));
  }
  return a.value === b.value;
}

/** The number, or the list of numbers, that a T-Lisp value holds. Throws for anything else (including a non-finite number). */
export function numbersOf(value: unknown, what: string): number | number[] {
  if (!isTLispValue(value)) throw new Error(`${what}: not a T-Lisp value: ${JSON.stringify(value)}`);
  const one = (v: unknown): number => {
    if (!isTLispValue(v) || v.type !== "number" || typeof v.value !== "number" || !Number.isFinite(v.value)) {
      throw new Error(`${what}: expected a finite number, got ${JSON.stringify(v)}`);
    }
    return v.value;
  };
  if (value.type === "number") return one(value);
  if (value.type === "list") {
    const items = value.value;
    if (!Array.isArray(items)) throw new Error(`${what}: list without items`);
    return items.map(one);
  }
  throw new Error(`${what}: expected a number or a list, got ${JSON.stringify(value)}`);
}

/** True when a number or a list of numbers equals the expected one, element by element. */
export function numbersEqual(actual: number | number[], expected: number | number[]): boolean {
  if (Array.isArray(expected) || Array.isArray(actual)) {
    return Array.isArray(actual) && Array.isArray(expected)
      && actual.length === expected.length && actual.every((v, i) => Object.is(v, expected[i]));
  }
  return Object.is(actual, expected);
}

function fill(source: string, steps: number): string {
  return source.replaceAll("{n}", String(steps));
}

type Eval = Either<unknown, unknown>;

/** Read an evaluation result; a left value is an object with a variant and a message. */
function describe(r: Eval): string {
  if (r._tag === "Left") {
    const left = r.left as { variant?: string; message?: string } | undefined;
    return `${left?.variant ?? "error"}: ${left?.message ?? JSON.stringify(r.left)}`;
  }
  return `returned ${JSON.stringify(r.right)}`;
}

/** Run once and time it. A thrown error becomes a message; the time is kept either way. */
async function timed(run: () => Eval | Promise<Eval>): Promise<{ ok: boolean; error: string; value: unknown; ms: number }> {
  const start = Bun.nanoseconds();
  let result: { ok: boolean; error: string; value: unknown };
  try {
    const r = await run();
    result = r._tag === "Right"
      ? { ok: true, error: "", value: r.right }
      : { ok: false, error: describe(r), value: undefined };
  } catch (e) {
    result = { ok: false, error: `thrown ${e instanceof Error ? `${e.name}: ${e.message}` : String(e)}`, value: undefined };
  }
  return { ...result, ms: (Bun.nanoseconds() - start) / 1e6 };
}

/** A new interpreter with the program's definitions in place. Throws when a definition fails. */
function interpreterFor(program: Program, steps: number): TLispInterpreterImpl {
  const interp = new TLispInterpreterImpl();
  for (const source of program.setup) {
    const r = interp.execute(fill(source, steps));
    if (r._tag === "Left") throw new Error(`setup of ${program.name} failed: ${describe(r)}`);
  }
  return interp;
}

/** Check one evaluator's result against the expected result. Throws when it is not that result. */
function expectResult(program: Program, steps: number, evaluator: "sync" | "async", run: number, value: unknown): void {
  const what = `${program.name}, run ${run}, ${evaluator} evaluator`;
  const actual = numbersOf(value, what);
  if (!numbersEqual(actual, expectedResult(program.name, steps))) {
    const show = (v: number | number[]) => (Array.isArray(v) ? `a list of ${v.length} numbers, first ${v[0]}, last ${v[v.length - 1]}` : String(v));
    throw new Error(`${what}: the result is ${show(actual)}, expected ${show(expectedResult(program.name, steps))}`);
  }
}

/**
 * Run the program once per sample on each evaluator, sync first and then
 * async, so that a change of the machine's load between samples hits both.
 */
async function sampleProgram(program: Program, steps: number, opts: SyncAsyncOptions): Promise<BenchRow> {
  const warmup = opts.warmup ?? DEFAULT_WARMUP_RUNS;
  const runs = opts.runs ?? DEFAULT_MEASURED_RUNS;
  if (warmup < 1 || runs < 1) throw new Error("sync-vs-async needs at least one warm-up run and one measured run");
  const source = fill(program.body, steps);
  expectedResult(program.name, steps); // the program must have an expected result

  // The async evaluator goes first once, unmeasured: a program it cannot run is recorded, not timed.
  const first = await timed(() => interpreterFor(program, steps).executeAsync(source));
  if (!first.ok) {
    return {
      name: program.name,
      workload: workloadId("sync-vs-async", 1, { program: program.name, steps, setup: program.setup.map((s) => fill(s, steps)), body: source }),
      ops: steps,
      ran: false,
      error: `the async evaluator cannot run this program: ${first.error}`,
      metrics: [],
    };
  }
  // The first async result is checked before anything is timed, so a wrong result is not a sample.
  expectResult(program, steps, "async", 0, first.value);

  const interp = interpreterFor(program, steps);
  const syncMs: number[] = [];
  const asyncMs: number[] = [];
  let parsed: number | undefined;
  for (let i = 0; i < warmup + runs; i++) {
    // The evaluators take turns going first, so that "ran second" (a warmer JIT, a fuller heap) is not always the same one.
    const second: () => Promise<{ ok: boolean; error: string; value: unknown; ms: number }> = () => timed(() => interp.executeAsync(source));
    const first: () => Promise<{ ok: boolean; error: string; value: unknown; ms: number }> = () => timed(() => interp.execute(source));
    const a = await (i % 2 === 0 ? first() : second());
    const b = await (i % 2 === 0 ? second() : first());
    const sync = i % 2 === 0 ? a : b;
    const async = i % 2 === 0 ? b : a;
    if (!sync.ok || !async.ok) {
      throw new Error(`${program.name}, run ${i}: sync ${sync.ok ? "ok" : sync.error}; async ${async.ok ? "ok" : async.error}`);
    }
    // Each result is checked against the expected result written in TypeScript, and the two against each other.
    expectResult(program, steps, "sync", i, sync.value);
    expectResult(program, steps, "async", i, async.value);
    if (!tlispEqual(sync.value, async.value)) {
      throw new Error(`${program.name}, run ${i}: the evaluators returned different values `
        + `(${JSON.stringify(sync.value)} vs ${JSON.stringify(async.value)})`);
    }
    // After the first run the parse cache holds the program: no later run parses again, so both evaluators always share one parsed program.
    const parses = interp.parseCacheSize();
    if (parsed === undefined) parsed = parses;
    else if (parses !== parsed) throw new Error(`${program.name}, run ${i}: a run parsed again (${parses} cached parses, were ${parsed})`);
    if (i >= warmup) {
      syncMs.push(sync.ms);
      asyncMs.push(async.ms);
    }
  }
  return {
    name: program.name,
    workload: workloadId("sync-vs-async", 1, { program: program.name, steps, setup: program.setup.map((s) => fill(s, steps)), body: source }),
    ops: steps,
    ran: true,
    metrics: [
      summarize("sync_ms", "ms", syncMs),
      summarize("async_ms", "ms", asyncMs),
      // Per sample, so that a slow sample on a loaded machine counts against both evaluators alike.
      summarize("async_over_sync", "ratio", asyncMs.map((ms, i) => ms / syncMs[i]!)),
    ],
    notes: { steps, evaluators: "execute (sync) and executeAsync (async), taking turns going first" },
  };
}
export async function runSyncAsyncBench(opts: SyncAsyncOptions = {}): Promise<BenchRow[]> {
  const steps = opts.steps ?? STEPS;
  const rows: BenchRow[] = [];
  for (const program of PROGRAMS) rows.push(await sampleProgram(program, steps, opts));
  return rows;
}
