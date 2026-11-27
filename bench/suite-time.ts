/**
 * @file suite-time.ts
 * @description RFC-044 M6 — the wall time of one full run of the unit suite.
 *
 * Runs `scripts/run-unit-tests.ts` once, the entry point of `bun run
 * test:unit`, and records the wall time, the number of tests and files, and
 * the pass and fail counts. The interpreter change that RFC-044 prepares
 * runs most of this suite through the evaluator, so its time is one of the
 * limits of §7: at most 10% slower.
 *
 * One run is one sample. The order for the baseline says "take it once",
 * and a run takes many minutes, so this is the one benchmark that does not
 * follow the 3 warm-up + 5 samples rule; its result file says
 * `warmupRuns: 0` and `measuredRuns: 1`.
 *
 * The suite is started with the environment the benchmark received. It must
 * be the private one (private socket, private temp folder, private home with
 * the user's git config copied in); a missing or non-private socket is
 * refused, see `private-env.ts`.
 */

import { summarize, type BenchRow, type NoteValue } from "./results.ts";
import { requirePrivateSocket } from "./private-env.ts";

/** The suite takes about 13 minutes on the development machine. This leaves room for a slow machine. */
export const SUITE_TIMEOUT_MS = 60 * 60 * 1000;

const REPO_ROOT = new URL("..", import.meta.url).pathname;

export interface SuiteTimeOptions {
  readonly timeoutMs?: number;
}

export interface SuiteOutcome {
  readonly rows: readonly BenchRow[];
  /** The complete output of the wrapper. */
  readonly output: string;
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

export async function runSuiteTimeBench(opts: SuiteTimeOptions = {}): Promise<SuiteOutcome> {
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
  const result = parseSuiteResult(output, child.exitCode, child.signalCode, socket);
  return {
    output,
    rows: [{
      name: "unit-suite",
      ops: 1,
      ran: result.ran,
      error: result.error,
      metrics: [summarize("wall_ms", "ms", [ms])],
      notes: {
        ...result.notes,
        note: "One run, as the baseline order says. RFC-044 §6 asks for at least 5 measured runs: "
          + "this file is one observation, not a sample set, and bench check does not judge the 10% limit on it.",
      },
    }],
  };
}
