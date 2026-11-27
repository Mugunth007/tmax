/**
 * @file suite-time.ts
 * @description RFC-044 M6 — the wall time of the full unit suite.
 *
 * Runs `scripts/run-unit-tests.ts`, the entry point of `bun run test:unit`,
 * and records the wall time, the number of tests and files, and the pass and
 * fail counts. The interpreter change that RFC-044 prepares runs most of
 * this suite through the evaluator, so its time is one of the limits of §7:
 * at most 10% slower.
 *
 * `sampleSuite` follows the RFC-044 §6 rule like every benchmark: `warmup`
 * runs without recording, then `runs` measured runs. A run takes about 13
 * minutes on the development machine, so the default for `bench record
 * suite-time` is 0 warm-ups and 1 run: the order for the baseline says "take
 * it once". Such a file is one observation, not a sample set, and
 * `bench check` reports TOO FEW SAMPLES for it instead of judging the limit.
 * A suite-time record that can be judged needs `--warmup=3 --runs=5` on both
 * commits.
 *
 * The suite is started with the environment the benchmark received. It must
 * be the private one (private socket, private temp folder, private home with
 * the user's git config copied in); a missing or non-private socket is
 * refused, see `private-env.ts`.
 */

import { readFileSync, readdirSync } from "fs";
import { join } from "path";
import { DEFAULT_MEASURED_RUNS, DEFAULT_WARMUP_RUNS, summarize, workloadId, type BenchRow, type NoteValue } from "./results.ts";
import { requirePrivateSocket } from "./private-env.ts";

/** The suite takes about 13 minutes on the development machine. This leaves room for a slow machine. */
export const SUITE_TIMEOUT_MS = 60 * 60 * 1000;

const REPO_ROOT = new URL("..", import.meta.url).pathname;

export interface SuiteTimeOptions {
  readonly timeoutMs?: number;
}

/** One run of the suite, as a function that can be replaced in a test. */
export type SuiteRunner = (opts: SuiteTimeOptions) => Promise<SuiteRun>;

/**
 * The identity of the suite the wrapper runs: a digest of the paths and the
 * contents of the test files (`test/unit/*.test.ts`, without the adw-* files,
 * as `scripts/run-unit-tests.ts` selects them). Two suite-time records are
 * the same work only when this is equal: a count of tests does not say which
 * tests ran.
 */
export function suiteIdentity(): string {
  const dir = join(REPO_ROOT, "test", "unit");
  const names = readdirSync(dir).filter((f) => f.endsWith(".test.ts") && !f.startsWith("adw-")).sort();
  if (names.length === 0) throw new Error(`no test files under ${dir}`);
  const hasher = new Bun.CryptoHasher("sha256");
  for (const name of names) {
    hasher.update(name + "\0");
    hasher.update(readFileSync(join(dir, name)));
    hasher.update("\0");
  }
  return hasher.digest("hex").slice(0, 12);
}

/** What one run of the suite says about itself, read from the wrapper's output. */
export interface SuiteResult {
  /** True when the suite ran to its summary line. A suite with failing tests has run. */
  readonly ran: boolean;
  /** Why the suite did not run. Present only when `ran` is false. */
  readonly error?: string;
  readonly notes: Record<string, NoteValue>;
}

/**
 * Read the outcome of one run from the complete wrapper output. `signal` is
 * set when the child was stopped (`child.signalCode`), `exitCode` otherwise.
 */
export function parseSuiteResult(
  output: string,
  exitCode: number | null | undefined,
  signal: unknown,
  socket: string,
): SuiteResult {
  const summary = /\bRan (\d+) tests? across (\d+) files?\b/.exec(output);
  const pass = /\b(\d+) pass\b/.exec(output);
  const fail = /\b(\d+) fail\b/.exec(output);
  // `child.signalCode`: a signal name when the child was stopped, null otherwise.
  const stopped = typeof signal === "string" ? signal : null;
  return {
    ran: summary !== null && stopped === null,
    error: stopped
      ? `the suite was stopped by ${stopped} before it reported a summary`
      : summary ? undefined : "the suite printed no summary line (Ran N tests across M files)",
    notes: {
      command: "bun scripts/run-unit-tests.ts",
      tests: summary ? Number(summary[1]) : null,
      files: summary ? Number(summary[2]) : null,
      pass: pass ? Number(pass[1]) : null,
      fail: fail ? Number(fail[1]) : null,
      exitCode: exitCode ?? null,
      stoppedBy: stopped,
      socket,
    },
  };
}

/** One invocation of the suite: its wall time, its complete output, and what it says about itself. */
export interface SuiteRun {
  readonly ms: number;
  readonly output: string;
  readonly result: SuiteResult;
}

/** How many times the suite runs before and after the timer starts. */
export interface SuiteSampleOptions extends SuiteTimeOptions {
  readonly warmup: number;
  readonly runs: number;
}

/** What `sampleSuite` hands to `record`: the row, and the counts it really ran. */
export interface SuiteRecorded {
  readonly rows: readonly BenchRow[];
  readonly warmupRuns: number;
  readonly measuredRuns: number;
  /** The complete output of every run, warm-ups included. */
  readonly output: string;
}

/** Run the suite once, through the wrapper, with the environment this process has. */
export async function runSuiteOnce(opts: SuiteTimeOptions = {}): Promise<SuiteRun> {
  const socket = requirePrivateSocket();
  const start = Bun.nanoseconds();
  const child = Bun.spawnSync([process.execPath, "scripts/run-unit-tests.ts"], {
    cwd: REPO_ROOT,
    env: { ...process.env },
    stdout: "pipe",
    stderr: "pipe",
    timeout: opts.timeoutMs ?? SUITE_TIMEOUT_MS,
  });
  const ms = (Bun.nanoseconds() - start) / 1e6;
  const output = new TextDecoder().decode(child.stdout) + new TextDecoder().decode(child.stderr);
  return { ms, output, result: parseSuiteResult(output, child.exitCode, child.signalCode, socket) };
}

/** The facts of one run that must be the same in every measured run: the tests, the files, and what came of them. */
function workOf(result: SuiteResult): string {
  return JSON.stringify([result.notes.tests, result.notes.files, result.notes.pass, result.notes.fail, result.notes.exitCode]);
}

/**
 * Run the suite `warmup` times without recording, then `runs` times, and make
 * the row of the measured runs. `runOnce` is the suite; a test can pass its
 * own.
 *
 * Every measured run must reach its summary line, and every measured run
 * must be the same work: the same number of tests and files, and the same
 * pass, fail and exit counts. A run that did not, or a run that differs,
 * makes the row one that did not run, with the reason: its times are not a
 * sample set. The suite may fail tests (the row then says so in its notes):
 * the row measures the time of the suite, and `ops` is the number of tests,
 * so the limit check compares only records of the same suite.
 */
export async function sampleSuite(
  opts: SuiteSampleOptions,
  runOnce: SuiteRunner = runSuiteOnce,
): Promise<SuiteRecorded> {
  if (opts.warmup < 0 || opts.runs < 1) throw new Error(`the suite needs warmup >= 0 and runs >= 1 (got ${opts.warmup}, ${opts.runs})`);
  let output = "";
  for (let i = 0; i < opts.warmup; i++) output += (await runOnce({ timeoutMs: opts.timeoutMs })).output;

  const measured: SuiteRun[] = [];
  for (let i = 0; i < opts.runs; i++) measured.push(await runOnce({ timeoutMs: opts.timeoutMs }));
  const samples: number[] = [];
  let work: string | undefined;
  let failure: string | undefined;
  measured.forEach((run, i) => {
    output += run.output;
    if (!run.result.ran) {
      failure ??= `run ${i + 1} did not run: ${run.result.error ?? "no result"}`;
    } else if (work === undefined) {
      work = workOf(run.result);
      samples.push(run.ms);
    } else if (workOf(run.result) !== work) {
      failure ??= `run ${i + 1} is not the same work as run 1 (${workOf(run.result)} against ${work}; tests, files, pass, fail, exit)`;
    } else {
      samples.push(run.ms);
    }
  });

  const first = measured.find((run) => run.result.ran)?.result;
  const notes: Record<string, NoteValue> = {
    command: "bun scripts/run-unit-tests.ts",
    tests: first?.notes.tests ?? null,
    files: first?.notes.files ?? null,
    pass: first?.notes.pass ?? null,
    fail: first?.notes.fail ?? null,
    exitCode: first?.notes.exitCode ?? null,
    suite: suiteIdentity(),
    note: opts.warmup >= DEFAULT_WARMUP_RUNS && opts.runs >= DEFAULT_MEASURED_RUNS
      ? `${opts.warmup} warm-up run(s) and ${opts.runs} measured run(s), as RFC-044 §6 asks.`
      : `Fewer runs than RFC-044 §6 asks (3 warm-ups, 5 measured): this file has ${opts.warmup} warm-up run(s) `
        + `and ${opts.runs} measured run(s). It is an observation, not a sample set, and bench check does not judge the 10% limit on it.`,
  };
  return {
    output,
    warmupRuns: opts.warmup,
    measuredRuns: opts.runs,
    rows: [{
      name: "unit-suite",
      workload: workloadId("suite-time", 1, { command: "bun scripts/run-unit-tests.ts", tests: suiteIdentity() }),
      ops: typeof first?.notes.tests === "number" ? first.notes.tests : 1,
      ran: failure === undefined,
      error: failure,
      metrics: failure === undefined ? [summarize("wall_ms", "ms", samples)] : [],
      notes,
    }],
  };
}

/** Run the suite once. The entry point of the baseline, which the order says to take once. */
export async function runSuiteTimeBench(opts: SuiteTimeOptions = {}): Promise<SuiteRecorded> {
  return sampleSuite({ ...opts, warmup: 0, runs: 1 });
}
