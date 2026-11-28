/**
 * @file socket-holders.test.ts
 * @description #380 — who holds a Unix socket file (`src/server/socket-holders.ts`).
 *
 *   A connection to a socket file can be refused while its daemon is alive
 *   (a full accept queue). Before such a file is removed, two witnesses are
 *   asked: lsof, then the lock a daemon writes beside its socket. Each
 *   answer is "a holder", "nobody" or "not known" — and "not known" never
 *   removes a file.
 *
 *   The answers of lsof and ps are given by the tests (the module takes
 *   them as parameters), so every shape of answer is covered, including the
 *   ones a machine cannot be asked to produce. The last block asks the real
 *   tools once.
 */

import { afterAll, describe, test, expect } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import Net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  lockWriter,
  realWitnessDeps,
  socketHolders,
  socketInUse,
  type CommandAnswer,
  type WitnessDeps,
} from "../../src/server/socket-holders.ts";

const NOT_INSTALLED: CommandAnswer = null;
const NOW = Date.parse("2026-11-29T12:00:00.000Z");
const AN_HOUR_AGO = new Date(NOW - 3600_000).toISOString();

/** The two commands with answers chosen by the test. By default neither tool is installed. */
const witnesses = (answers: { lsof?: CommandAnswer; ps?: CommandAnswer; now?: number }): WitnessDeps => ({
  lsof: () => answers.lsof ?? NOT_INSTALLED,
  ps: () => answers.ps ?? NOT_INSTALLED,
  now: () => answers.now ?? NOW,
});

describe("socket-holders — lsof: does a process have the socket open?", () => {
  const ask = (answer: CommandAnswer) => socketHolders("/no/such/socket", witnesses({ lsof: answer }));

  test("exit 0 with pids: a holder (or more)", () => {
    expect(ask({ status: 0, stdout: "12\n345\n", stderr: "" })).toEqual({ kind: "held", pids: [12, 345] });
  });

  test("pids in the output are evidence WHATEVER the exit status says (exit 1 with pids)", () => {
    expect(ask({ status: 1, stdout: "12\n", stderr: "" })).toEqual({ kind: "held", pids: [12] });
  });

  test("exit 1 and not a word: lsof looked and found nobody", () => {
    expect(ask({ status: 1, stdout: "", stderr: "" })).toEqual({ kind: "free" });
  });

  test("exit 0 without a pid is not an answer", () => {
    expect(ask({ status: 0, stdout: "", stderr: "" })).toEqual({ kind: "unknown" });
  });

  test("a message on stderr is not 'nobody'", () => {
    expect(ask({ status: 1, stdout: "", stderr: "lsof: status error on /x: No such file or directory\n" })).toEqual({ kind: "unknown" });
    expect(ask({ status: 0, stdout: "", stderr: "lsof: WARNING\n" })).toEqual({ kind: "unknown" });
  });

  test("lsof not installed, or killed: not known", () => {
    expect(ask(NOT_INSTALLED)).toEqual({ kind: "unknown" });
    expect(ask({ status: null, stdout: "", stderr: "" })).toEqual({ kind: "unknown" });
  });
});

describe("socket-holders — is the daemon that wrote the lock alive?", () => {
  const dirs: string[] = [];
  const folder = (): string => {
    const dir = mkdtempSync(join(tmpdir(), "tmax-380-lock-"));
    dirs.push(dir);
    return dir;
  };
  const lock = (dir: string, record: Record<string, unknown>): string => {
    const path = join(dir, "s.lock");
    writeFileSync(path, JSON.stringify(record));
    return path;
  };

  const psSays = (answer: CommandAnswer) => witnesses({ ps: answer });
  /** A daemon that wrote its lock at NOW and has run for an hour. */
  const WRITER_RUNNING: CommandAnswer = { status: 0, stdout: "01:00:00\n", stderr: "" };
  /** A process that started five seconds ago (the pid was used again). */
  const NEWCOMER_RUNNING: CommandAnswer = { status: 0, stdout: "       00:05\n", stderr: "" };

  test("no lock, a lock for another socket, a lock without a pid: gone", () => {
    const dir = folder();
    const socketPath = join(dir, "s");
    expect(lockWriter(join(dir, "s.lock"), socketPath, psSays(WRITER_RUNNING))).toEqual({ kind: "gone" });
    const other = lock(dir, { pid: process.pid, socketPath: join(dir, "other"), startedAt: new Date(NOW).toISOString() });
    expect(lockWriter(other, socketPath, psSays(WRITER_RUNNING))).toEqual({ kind: "gone" });
    const noPid = lock(dir, { socketPath, startedAt: new Date(NOW).toISOString() });
    expect(lockWriter(noPid, socketPath, psSays(WRITER_RUNNING))).toEqual({ kind: "gone" });
  });

  test("a dead pid: gone (ps is not even asked)", () => {
    const dir = folder();
    const dead = spawnSync(process.execPath, ["-e", ""], { stdio: "ignore" }).pid!;
    const path = lock(dir, { pid: dead, socketPath: join(dir, "s"), startedAt: AN_HOUR_AGO });
    let asked = 0;
    const deps = witnesses({ ps: WRITER_RUNNING });
    expect(lockWriter(path, join(dir, "s"), { ...deps, ps: (pid) => { asked++; return deps.ps(pid); } })).toEqual({ kind: "gone" });
    expect(asked).toBe(0);
  });

  test("a live pid that has run at least as long as the lock: the writer is alive, whatever its command line", () => {
    const dir = folder();
    const socketPath = join(dir, "s");
    // Written at NOW, and NOW is now: any process has run at least as long as the lock.
    const path = lock(dir, { pid: process.pid, socketPath, startedAt: new Date(NOW).toISOString() });
    expect(lockWriter(path, socketPath, psSays(WRITER_RUNNING))).toEqual({ kind: "alive", pid: process.pid });
    expect(lockWriter(path, socketPath, psSays(NEWCOMER_RUNNING))).toEqual({ kind: "alive", pid: process.pid });
    // The lock is an hour old and the process has run an hour.
    const old = lock(dir, { pid: process.pid, socketPath, startedAt: AN_HOUR_AGO });
    expect(lockWriter(old, socketPath, psSays(WRITER_RUNNING))).toEqual({ kind: "alive", pid: process.pid });
  });

  test("a live pid that started AFTER the lock was written (the number was used again): gone", () => {
    const dir = folder();
    const path = lock(dir, { pid: process.pid, socketPath: join(dir, "s"), startedAt: AN_HOUR_AGO });
    expect(lockWriter(path, join(dir, "s"), psSays(NEWCOMER_RUNNING))).toEqual({ kind: "gone" });
  });

  test("the age of the live process cannot be read: not known", () => {
    const dir = folder();
    const socketPath = join(dir, "s");
    const path = lock(dir, { pid: process.pid, socketPath, startedAt: AN_HOUR_AGO });
    expect(lockWriter(path, socketPath, psSays(NOT_INSTALLED))).toEqual({ kind: "unknown", pid: process.pid });
    expect(lockWriter(path, socketPath, psSays({ status: null, stdout: "", stderr: "" }))).toEqual({ kind: "unknown", pid: process.pid });
    expect(lockWriter(path, socketPath, psSays({ status: 0, stdout: "who knows\n", stderr: "" }))).toEqual({ kind: "unknown", pid: process.pid });
    const undated = lock(dir, { pid: process.pid, socketPath, startedAt: "yesterday" });
    expect(lockWriter(undated, socketPath, psSays(WRITER_RUNNING))).toEqual({ kind: "unknown", pid: process.pid });
  });

  test("ps exits with 1 for a pid it does not know: gone", () => {
    const dir = folder();
    const path = lock(dir, { pid: process.pid, socketPath: join(dir, "s"), startedAt: AN_HOUR_AGO });
    expect(lockWriter(path, join(dir, "s"), psSays({ status: 1, stdout: "", stderr: "" }))).toEqual({ kind: "gone" });
  });
});

describe("socket-holders — socketInUse: the two witnesses in order", () => {
  const dir = mkdtempSync(join(tmpdir(), "tmax-380-use-"));
  const socketPath = join(dir, "s");
  writeFileSync(
    join(dir, "s.lock"),
    JSON.stringify({ pid: process.pid, socketPath, startedAt: new Date(NOW).toISOString() }),
  );

  test("lsof sees a holder: in use", () => {
    const use = socketInUse(socketPath, witnesses({ lsof: { status: 0, stdout: "12\n", stderr: "" } }));
    expect(use.inUse).toBe(true);
    expect(use.detail).toContain("pid 12");
  });

  test("lsof sees nobody: the first witness is conclusive, the lock is not asked", () => {
    let asked = 0;
    const deps = witnesses({ lsof: { status: 1, stdout: "", stderr: "" } });
    expect(socketInUse(socketPath, { ...deps, ps: (pid) => { asked++; return deps.ps(pid); } }).inUse).toBe(false);
    expect(asked).toBe(0);
  });

  test("lsof cannot answer and the writer of the lock is alive: in use, and the line says which pid", () => {
    const use = socketInUse(socketPath, witnesses({ ps: { status: 0, stdout: "00:10:00\n", stderr: "" } }));
    expect(use.inUse).toBe(true);
    expect(use.detail).toContain(String(process.pid));
  });

  test("lsof cannot answer and the writer is gone (the pid was used again): not in use", () => {
    const reused = join(dir, "reused");
    writeFileSync(
      `${reused}.lock`,
      JSON.stringify({ pid: process.pid, socketPath: reused, startedAt: AN_HOUR_AGO }),
    );
    const use = socketInUse(reused, witnesses({ ps: { status: 0, stdout: "00:05\n", stderr: "" } }));
    expect(use.inUse).toBe(false);
  });

  test("neither witness can answer: in use (a file is removed only when a witness says nobody holds it)", () => {
    const use = socketInUse(socketPath, witnesses({}));
    expect(use.inUse).toBe(true);
    expect(use.detail).toContain("cannot be told");
  });

  afterAll(() => rmSync(dir, { recursive: true, force: true }));
});

describe("socket-holders — the real tools, once", () => {
  const dir = mkdtempSync(join(tmpdir(), "tmax-380-real-"));
  const socketPath = join(dir, "s");
  const hasLsof = !spawnSync("lsof", ["-v"]).error;

  test("a live listener is seen by the real lsof; a socket file nobody holds is free", async () => {
    const server = Net.createServer(() => {});
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(socketPath, () => resolve());
    });
    try {
      const holders = socketHolders(socketPath);
      if (!hasLsof) {
        expect(holders).toEqual({ kind: "unknown" });
        return;
      }
      expect(holders).toEqual({ kind: "held", pids: [process.pid] });
      // What a crashed daemon leaves behind: a socket file with no listener.
      const stale = join(dir, "stale.sock");
      writeFileSync(stale, "stale");
      expect(socketHolders(stale)).toEqual({ kind: "free" });
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  test("the real ps: this process is the writer of a lock written now, and not of a lock written an hour ago", () => {
    const write = (name: string, startedAt: string): string => {
      const path = join(dir, `${name}.lock`);
      writeFileSync(path, JSON.stringify({ pid: process.pid, socketPath: join(dir, name), startedAt }));
      return path;
    };
    // A lock written now: this process existed already, so it is the writer.
    const now = write("now", new Date().toISOString());
    expect(lockWriter(now, join(dir, "now"))).toEqual({ kind: "alive", pid: process.pid });
    // A lock written an hour ago: this test process started seconds ago (bun starts one
    // process per test file), so the pid was used again.
    const old = write("old", new Date(Date.now() - 3600_000).toISOString());
    expect(lockWriter(old, join(dir, "old"))).toEqual({ kind: "gone" });
  });
});
