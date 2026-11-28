import { describe, test, expect } from "bun:test";
import { runStopSequence, STOP_LINES, type StopDeps } from "../../src/cli/stop-sequence.ts";

/**
 * @file stop-sequence.test.ts
 * @description #276 — the `--stop` sequence, row by row: every state in
 * the issue's 8-row output matrix (embedded NEVER signaled — the original
 * repro; unresponsive → no unlink; owner-changed/pid-reuse → not
 * signaling) plus the boundary replacements (a mid-start daemon on
 * recheck; the verification triple failing at each leg).
 */

type Mut = Partial<StopDeps>;

const base: StopDeps = {
  socketExists: () => true,
  identity: async () => ({ mode: "daemon", pid: 100 }),
  requestShutdown: async () => {},
  close: () => {},
  sleep: async () => {},
  unlinkSocket: () => true,
  recheckRefusal: async () => "refused",
  socketGone: () => true,
  socketInUse: () => false,
  pidsOnSocket: () => ["100"],
  cmdline: () => "/usr/local/bin/tmax --daemon",
  signal: () => {},
  pidAlive: () => false,
  isDaemonCmdline: (cmd) => cmd.includes("--daemon"),
};

const run = (m: Mut = {}) => runStopSequence({ ...base, ...m });
const row = (r: { rows: { stream: string; line: string }[]; exitCode: number }) => r.rows[0]!;

describe("#276 — the 8-row output matrix", () => {
  test("0) socket ABSENT → stdout 'Daemon not running', exit 0", async () => {
    const o = await run({ socketExists: () => false });
    expect(row(o)).toEqual({ stream: "stdout", line: STOP_LINES.notRunning });
    expect(o.exitCode).toBe(0);
  });

  test("1) exists + refused + recheck still refused → unlink → 'Stale socket removed', exit 0", async () => {
    let unlinked = false;
    const o = await run({
      identity: async () => { const e = new Error("connect ECONNREFUSED") as Error & { code?: string }; e.code = "ECONNREFUSED"; throw e; },
      recheckRefusal: async () => "refused",
      unlinkSocket: () => { unlinked = true; return true; },
    });
    expect(row(o)).toEqual({ stream: "stdout", line: STOP_LINES.staleRemoved });
    expect(o.exitCode).toBe(0);
    expect(unlinked).toBe(true);
  });

  test("1b) refused but the RECHECK connects (a mid-start daemon) → proceeds to identity", async () => {
    const o = await run({
      identity: async () => { const e = new Error("connect ECONNREFUSED") as Error & { code?: string }; e.code = "ECONNREFUSED"; throw e; },
      recheckRefusal: async () => "accepted",
      // The post-recheck path re-asks identity: answer embedded.
      socketExists: () => true,
      requestShutdown: async () => {},
      socketGone: () => true,
    });
    // (identity threw once; the sequence treats the accepted recheck as
    // connected and asks again via safeIdentity — the second ask is the
    // deps' identity; our throw-everything mock makes it unresponsive,
    // which IS the correct row for connected-but-silent.)
    expect(row(o)).toEqual({ stream: "stderr", line: STOP_LINES.unresponsive });
    expect(o.exitCode).toBe(1);
  });

  test("2) connected, identity NO REPLY (1s) → stderr unresponsive, NO unlink, exit 1", async () => {
    let unlinked = false;
    const o = await run({
      identity: async () => null,
      unlinkSocket: () => { unlinked = true; return true; },
    });
    expect(row(o)).toEqual({ stream: "stderr", line: STOP_LINES.unresponsive });
    expect(o.exitCode).toBe(1);
    expect(unlinked).toBe(false); // the socket is left in place
  });

  test("3) EMBEDDED → stdout embedded row, exit 1, NEVER signaled; the connection closed (the original repro)", async () => {
    let signaled = false;
    let closed = false;
    const o = await run({
      identity: async () => ({ mode: "embedded", pid: 42 }),
      signal: () => { signaled = true; },
      close: () => { closed = true; },
    });
    expect(closed).toBe(true); // codex r6: every terminal row releases
    expect(row(o)).toEqual({ stream: "stdout", line: STOP_LINES.embedded });
    expect(o.exitCode).toBe(1);
    expect(signaled).toBe(false);
  });

  test("4) daemon, graceful shutdown, socket gone → 'Daemon stopped', exit 0", async () => {
    let rpc = false;
    const o = await run({ requestShutdown: async () => { rpc = true; }, socketGone: () => true });
    expect(row(o)).toEqual({ stream: "stdout", line: STOP_LINES.stopped });
    expect(o.exitCode).toBe(0);
    expect(rpc).toBe(true);
  });

  test("4b) #380 — socket file gone but the identified daemon ALIVE → the socket-lost warning, exit 1 (never 'Daemon stopped')", async () => {
    const o = await run({ socketGone: () => true, pidAlive: () => true });
    expect(row(o)).toEqual({ stream: "stderr", line: STOP_LINES.socketLost });
    expect(o.exitCode).toBe(1);
  });

  test("1c) #380 — refused twice but a process still HOLDS the socket (a daemon whose accept queue is full) → unresponsive, NO unlink, exit 1", async () => {
    let unlinked = 0;
    const o = await run({
      identity: async () => { throw Object.assign(new Error("refused"), { code: "ECONNREFUSED" }); },
      socketInUse: () => true,
      unlinkSocket: () => { unlinked++; return true; },
    });
    expect(row(o)).toEqual({ stream: "stderr", line: STOP_LINES.unresponsive });
    expect(o.exitCode).toBe(1);
    expect(unlinked).toBe(0);
  });

  test("4d) #380 — socket file gone, the pid alive, its command line UNKNOWN (null) → the could-not-tell warning, exit 1 (never 'Daemon stopped')", async () => {
    const o = await run({ socketGone: () => true, pidAlive: () => true, cmdline: () => null });
    expect(row(o)).toEqual({ stream: "stderr", line: STOP_LINES.stopUnknown });
    expect(o.exitCode).toBe(1);
  });

  test("4e) #380 — the same with an EMPTY command line", async () => {
    const o = await run({ socketGone: () => true, pidAlive: () => true, cmdline: () => "" });
    expect(row(o)).toEqual({ stream: "stderr", line: STOP_LINES.stopUnknown });
    expect(o.exitCode).toBe(1);
  });

  test("4c) #380 — socket file gone, the pid alive but no longer a daemon (exited, or reused by another process) → 'Daemon stopped', exit 0", async () => {
    const o = await run({ socketGone: () => true, pidAlive: () => true, cmdline: () => "some other program" });
    expect(row(o)).toEqual({ stream: "stdout", line: STOP_LINES.stopped });
    expect(o.exitCode).toBe(0);
  });

  test("5) survives + verification triple passes + SIGTERM works → '(SIGTERM)', exit 0", async () => {
    let signaled = "";
    const o = await run({
      socketGone: () => false,
      // The step-5 re-identity: same daemon.
      signal: (pid) => { signaled = pid; },
    });
    expect(row(o)).toEqual({ stream: "stdout", line: STOP_LINES.stoppedSigterm });
    expect(o.exitCode).toBe(0);
    expect(signaled).toBe("100");
  });

  test("5b) survives SIGTERM → stderr 'Warning: daemon did not stop', exit 1", async () => {
    const o = await run({ socketGone: () => false, pidAlive: () => true });
    expect(row(o)).toEqual({ stream: "stderr", line: STOP_LINES.survived });
    expect(o.exitCode).toBe(1);
  });
});

describe("#276 — the verification triple (replacement at each boundary)", () => {
  test("identity changed on revalidation → not signaling", async () => {
    let asked = 0;
    const o = await run({
      socketGone: () => false,
      identity: async () => ({ mode: asked++ === 0 ? "daemon" : "embedded", pid: 100 }),
    });
    expect(row(o)).toEqual({ stream: "stderr", line: STOP_LINES.ownerChanged });
  });

  test("lsof unusable → not signaling", async () => {
    const o = await run({ socketGone: () => false, pidsOnSocket: () => null });
    expect(row(o)).toEqual({ stream: "stderr", line: STOP_LINES.ownerChanged });
  });

  test("lsof finds TWO pids → not signaling", async () => {
    const o = await run({ socketGone: () => false, pidsOnSocket: () => ["100", "200"] });
    expect(row(o)).toEqual({ stream: "stderr", line: STOP_LINES.ownerChanged });
  });

  test("pid mismatch (identity pid ≠ lsof pid) → not signaling (pid reuse)", async () => {
    const o = await run({ socketGone: () => false, identity: async () => ({ mode: "daemon", pid: 999 }) });
    expect(row(o)).toEqual({ stream: "stderr", line: STOP_LINES.ownerChanged });
  });

  test("cmdline missing (pid gone) → not signaling", async () => {
    const o = await run({ socketGone: () => false, cmdline: () => null });
    expect(row(o)).toEqual({ stream: "stderr", line: STOP_LINES.ownerChanged });
  });

  test("MALFORMED identity (fail closed) → unresponsive; a non-daemon mode never reaches shutdown", async () => {
    // A garbage mode casts to 'daemon' downstream — the sequence must
    // reject it BEFORE any RPC (codex r2 c1).
    let shutdown = false;
    const o = await run({
      identity: async () => ({ mode: "bogus" as "daemon", pid: 1 }),
      requestShutdown: async () => { shutdown = true; },
    });
    expect(row(o)).toEqual({ stream: "stderr", line: STOP_LINES.unresponsive });
    expect(shutdown).toBe(false);
  });

  test("MIXED errors (refused then timeout) → unresponsive, NO unlink (staleness needs TWO refusals)", async () => {
    let unlinked = false;
    const o = await run({
      identity: async () => { const e = new Error("connect ECONNREFUSED") as Error & { code?: string }; e.code = "ECONNREFUSED"; throw e; },
      recheckRefusal: async () => { const e = new Error("connect ETIMEDOUT") as Error & { code?: string }; throw e; },
      unlinkSocket: () => { unlinked = true; return true; },
    });
    expect(row(o)).toEqual({ stream: "stderr", line: STOP_LINES.unresponsive });
    expect(unlinked).toBe(false);
  });

  test("the SIGNAL fails + the pid is GONE → SIGTERM-success row (exit between verify and signal)", async () => {
    const o = await run({
      socketGone: () => false,
      signal: () => { throw new Error("ESRCH"); },
      pidAlive: () => false,
    });
    expect(row(o)).toEqual({ stream: "stdout", line: STOP_LINES.stoppedSigterm });
  });

  test("the SIGNAL fails + the pid is ALIVE → the warning row", async () => {
    const o = await run({
      socketGone: () => false,
      signal: () => { throw new Error("EPERM"); },
      pidAlive: () => true,
    });
    expect(row(o)).toEqual({ stream: "stderr", line: STOP_LINES.survived });
  });

  test("a NON-refusal connect error (timeout/permission) → unresponsive, NO unlink", async () => {
    let unlinked = false;
    const o = await run({
      identity: async () => { const e = new Error("connect ETIMEDOUT") as Error & { code?: string }; e.code = "ETIMEDOUT"; throw e; },
      unlinkSocket: () => { unlinked = true; return true; },
    });
    expect(row(o)).toEqual({ stream: "stderr", line: STOP_LINES.unresponsive });
    expect(unlinked).toBe(false);
  });

  test("unlink FAILURE on a confirmed stale socket → owner-changed row (never claim removal)", async () => {
    const o = await run({
      identity: async () => { const e = new Error("connect ECONNREFUSED") as Error & { code?: string }; e.code = "ECONNREFUSED"; throw e; },
      recheckRefusal: async () => "refused",
      unlinkSocket: () => false,
    });
    expect(row(o)).toEqual({ stream: "stderr", line: STOP_LINES.ownerChanged });
  });

  test("REPLACEMENT daemon (re-identity pid ≠ the original) → not signaling", async () => {
    let asked = 0;
    const o = await run({
      socketGone: () => false,
      identity: async () => ({ mode: "daemon", pid: asked++ === 0 ? 100 : 777 }),
      pidsOnSocket: () => ["777"],
      cmdline: () => "/usr/local/bin/tmax --daemon",
    });
    expect(row(o)).toEqual({ stream: "stderr", line: STOP_LINES.ownerChanged });
  });

  test("cmdline is NOT the tmax daemon (an unrelated process) → not signaling", async () => {
    const o = await run({ socketGone: () => false, cmdline: () => "/usr/sbin/cfprefsd" });
    expect(row(o)).toEqual({ stream: "stderr", line: STOP_LINES.ownerChanged });
  });
});
