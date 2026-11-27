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
 * pins that no sample re-parses. The value that each evaluator returns is
 * compared, so a sample pair is only counted when both computed the same
 * thing.
 *
 * A program that cannot run on the async evaluator as it is becomes a row
 * without samples that says so. The evaluator is not changed to make it run.
 *
 * `micro-tlisp.ts` stays what it was: the sync evaluator on one small
 * command, with its regression floor.
 */

import { TLispInterpreterImpl } from "../src/tlisp/interpreter.ts";
import { Either } from "../src/utils/task-either.ts";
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

/** A function called once per step: "many small function calls" on top of the loop's own tail calls. */
const CALLS_SETUP = [
  "(defun syncasync-add-one (x) (+ x 1))",
  "(defun syncasync-calls (n acc) (if (> n 0) (syncasync-calls (- n 1) (syncasync-add-one acc)) acc))",
];

export const PROGRAMS: readonly Program[] = [
  {
    name: "arithmetic",
    setup: [],
    body: "(let ((i 0) (a 0)) (while (< i {n}) (setq a (+ (* a 3) (mod i 7) 1)) (setq i (+ i 1))) a)",
  },
  {
    name: "tail-loop",
    setup: ["(defun syncasync-tail (n acc) (if (> n 0) (syncasync-tail (- n 1) (+ acc 1)) acc))"],
    body: "(syncasync-tail {n} 0)",
  },
  {
    name: "mapcar",
    setup: [
      "(defun syncasync-iota (n acc) (if (= n 0) acc (syncasync-iota (- n 1) (cons n acc))))",
      "(defvar syncasync-list (syncasync-iota {n} (list)))",
    ],
    body: "(length (mapcar (lambda (x) (* x x)) syncasync-list))",
  },
  {
    name: "filter",
    setup: [
      "(defun syncasync-iota (n acc) (if (= n 0) acc (syncasync-iota (- n 1) (cons n acc))))",
      "(defvar syncasync-list (syncasync-iota {n} (list)))",
    ],
    body: "(length (filter (lambda (x) (= (mod x 2) 0)) syncasync-list))",
  },
  {
    name: "small-calls",
    setup: CALLS_SETUP,
    body: "(syncasync-calls {n} 0)",
  },
];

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

/**
 * Run the program once per sample on each evaluator, sync first and then
 * async, so that a change of the machine's load between samples hits both.
 */
async function sampleProgram(program: Program, steps: number, opts: SyncAsyncOptions): Promise<BenchRow> {
  const warmup = opts.warmup ?? DEFAULT_WARMUP_RUNS;
  const runs = opts.runs ?? DEFAULT_MEASURED_RUNS;
  if (warmup < 1 || runs < 1) throw new Error("sync-vs-async needs at least one warm-up run and one measured run");
  const source = fill(program.body, steps);

  // The async evaluator goes first once, unmeasured: a program it cannot run is recorded, not timed.
  const first = await timed(() => interpreterFor(program, steps).executeAsync(source));
  if (!first.ok) {
    return {
      name: program.name,
      ops: steps,
      ran: false,
      error: `the async evaluator cannot run this program: ${first.error}`,
      metrics: [],
    };
  }

  const interp = interpreterFor(program, steps);
  const syncMs: number[] = [];
  const asyncMs: number[] = [];
  let parsed: number | undefined;
  for (let i = 0; i < warmup + runs; i++) {
    const sync = await timed(() => interp.execute(source));
    const async = await timed(() => interp.executeAsync(source));
    if (!sync.ok || !async.ok) {
      throw new Error(`${program.name}, run ${i}: sync ${sync.ok ? "ok" : sync.error}; async ${async.ok ? "ok" : async.error}`);
    }
    if (JSON.stringify(sync.value) !== JSON.stringify(async.value)) {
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
    ops: steps,
    ran: true,
    metrics: [
      summarize("sync_ms", "ms", syncMs),
      summarize("async_ms", "ms", asyncMs),
      // Per sample, so that a slow sample on a loaded machine counts against both evaluators alike.
      summarize("async_over_sync", "ratio", asyncMs.map((ms, i) => ms / syncMs[i]!)),
    ],
  };
}

export async function runSyncAsyncBench(opts: SyncAsyncOptions = {}): Promise<BenchRow[]> {
  const steps = opts.steps ?? STEPS;
  const rows: BenchRow[] = [];
  for (const program of PROGRAMS) rows.push(await sampleProgram(program, steps, opts));
  return rows;
}
