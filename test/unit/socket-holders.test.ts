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
 *   lsof answers through a parameter, so every shape of answer is covered,
 *   including the ones a machine cannot be asked to produce. The lock is a
 *   real file. The last block asks the real lsof once.
 */

import { afterAll, describe, test, expect } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import Net from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { lockPathFor } from "../../src/server/lock-file.ts";
import {
  lockPid,
  lsofReadsName,
  realWitnessDeps,
  socketHolders,
  socketInUse,
  witnessDepsOf,
  type CommandAnswer,
  type CommandRun,
  type WitnessDeps,
} from "../../src/server/socket-holders.ts";

/** lsof with an answer chosen by the test. By default it is not installed. */
const witnesses = (answer: CommandAnswer): WitnessDeps => ({ lsof: () => answer });

const NOT_INSTALLED: CommandAnswer = null;
const KILLED: CommandAnswer = { status: null, stdout: "", stderr: "" };
const NOBODY: CommandAnswer = { status: 1, stdout: "", stderr: "" };
const PID_12: CommandAnswer = { status: 0, stdout: "12\n", stderr: "" };

describe("socket-holders — lsof: does a process have the socket open?", () => {
  const ask = (answer: CommandAnswer) => socketHolders("/no/such/socket", witnesses(answer));

  test("exit 0 with pids: a holder (or more)", () => {
    expect(ask({ status: 0, stdout: "12\n345\n", stderr: "" })).toEqual({ kind: "held", pids: [12, 345] });
  });

  test("a pid in the output is evidence WHATEVER the status says: exit 1 with a pid, and killed with a pid", () => {
    expect(ask({ status: 1, stdout: "12\n", stderr: "" })).toEqual({ kind: "held", pids: [12] });
    expect(ask({ status: null, stdout: "12\n", stderr: "" })).toEqual({ kind: "held", pids: [12] });
  });

  test("a pid mixed with other output is still a holder", () => {
    expect(ask({ status: 0, stdout: "lsof: some warning\n12\n", stderr: "" })).toEqual({ kind: "held", pids: [12] });
  });

  test("exit 1 and not a word on either stream: lsof looked and found nobody", () => {
    expect(ask(NOBODY)).toEqual({ kind: "free" });
  });

  test("output without a pid is not 'nobody', whatever the status (exit 1, exit 0)", () => {
    expect(ask({ status: 1, stdout: "lsof: something\n", stderr: "" })).toEqual({ kind: "unknown" });
    expect(ask({ status: 0, stdout: "", stderr: "" })).toEqual({ kind: "unknown" });
    expect(ask({ status: 2, stdout: "", stderr: "" })).toEqual({ kind: "unknown" });
  });

  test("a message on stderr is not 'nobody'", () => {
    expect(ask({ status: 1, stdout: "", stderr: "lsof: status error on /x: No such file or directory\n" })).toEqual({ kind: "unknown" });
    expect(ask({ status: 0, stdout: "", stderr: "lsof: WARNING\n" })).toEqual({ kind: "unknown" });
  });

  test("lsof not installed, or killed before it said anything: not known", () => {
    expect(ask(NOT_INSTALLED)).toEqual({ kind: "unknown" });
    expect(ask(KILLED)).toEqual({ kind: "unknown" });
  });
});

describe("socket-holders — is the pid in the lock alive? (asked only when lsof cannot answer)", () => {
  const dir = mkdtempSync(join(tmpdir(), "tmax-380-lock-"));
  const socketPath = join(dir, "s");
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  const lock = (name: string, record: Record<string, unknown>): string => {
    const path = join(dir, `${name}.lock`);
    writeFileSync(path, JSON.stringify(record));
    return path;
  };

  test("no lock, an unreadable lock, a lock without a pid: nothing keeps a file", () => {
    expect(lockPid(join(dir, "missing.lock"), socketPath)).toEqual({ kind: "dead" });
    writeFileSync(join(dir, "corrupt.lock"), "{not json");
    expect(lockPid(join(dir, "corrupt.lock"), socketPath)).toEqual({ kind: "dead" });
    expect(lockPid(lock("nopid", { socketPath }), socketPath)).toEqual({ kind: "dead" });
  });

  test("a lock written for another socket: nothing keeps THIS file", () => {
    const other = lock("other", { pid: process.pid, socketPath: join(dir, "elsewhere") });
    expect(lockPid(other, socketPath)).toEqual({ kind: "dead" });
  });

  test("a pid that has exited: dead", () => {
    const dead = spawnSync(process.execPath, ["-e", ""], { stdio: "ignore" }).pid!;
    expect(lockPid(lock("dead", { pid: dead, socketPath }), socketPath)).toEqual({ kind: "dead" });
  });

  test("a live pid: a reason to keep the file — whoever the process is", () => {
    expect(lockPid(lock("live", { pid: process.pid, socketPath }), socketPath)).toEqual({ kind: "live", pid: process.pid });
  });
});

describe("socket-holders — socketInUse: the two witnesses in order", () => {
  const dir = mkdtempSync(join(tmpdir(), "tmax-380-use-"));
  const socketPath = join(dir, "s");
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const writeLock = (name: string, pid: number | undefined): void => {
    mkdirSync(join(dir, name), { recursive: true });
    writeFileSync(
      join(dir, `${name}.lock`),
      JSON.stringify({ pid, socketPath: join(dir, name), startedAt: new Date().toISOString() }),
    );
  };
  const use = (name: string, answer: CommandAnswer) => socketInUse(join(dir, name), witnesses(answer));

  test("lsof sees a holder: in use, and the line names the pid", () => {
    const held = use("held", PID_12);
    expect(held.inUse).toBe(true);
    expect(held.detail).toContain("pid 12");
  });

  test("lsof sees nobody: not in use, whatever the lock says (a stale lock with a live pid does not block)", () => {
    writeLock("nobody", process.pid);
    const free = use("nobody", NOBODY);
    expect(free.inUse).toBe(false);
  });

  test("lsof cannot answer and the lock's pid is dead or missing: not in use", () => {
    const dead = spawnSync(process.execPath, ["-e", ""], { stdio: "ignore" }).pid!;
    writeLock("deadlock", dead);
    expect(use("deadlock", NOT_INSTALLED).inUse).toBe(false);
    expect(use("no-lock-at-all", NOT_INSTALLED).inUse).toBe(false);
  });

  test("lsof cannot answer (not installed, killed, malformed) and the lock's pid is alive: in use", () => {
    writeLock("live", process.pid);
    for (const answer of [NOT_INSTALLED, KILLED, { status: 1, stdout: "garbage\n", stderr: "" } as CommandAnswer]) {
      const kept = use("live", answer);
      expect(kept.inUse).toBe(true);
      expect(kept.detail).toContain(String(process.pid));
    }
  });

  test("lsof cannot answer and the lock was written for another socket: not in use", () => {
    writeFileSync(join(dir, "other.lock"), JSON.stringify({ pid: process.pid, socketPath: join(dir, "elsewhere") }));
    expect(use("other", NOT_INSTALLED).inUse).toBe(false);
  });
});

describe("socket-holders — the real lsof, once", () => {
  // lsof reads at most 103 bytes of a socket's name (the block after this
  // one), and the temp folder of a run is longer than that leaves room for
  // (82 bytes under the unit wrapper). So this socket lies in a short
  // private folder of the test's own.
  const dir = mkdtempSync("/tmp/tmax-380-real-");
  const socketPath = join(dir, "s");
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const hasLsof = !spawnSync("lsof", ["-v"]).error;

  test("the REAL adapter with a lsof that prints a pid and then hangs: killed after five seconds, and the pid still counts", async () => {
    // A lsof of this test's own: it answers and never exits.
    const bin = mkdtempSync(join(tmpdir(), "tmax-380-fake-lsof-"));
    // It must not need any other command: PATH holds this folder only.
    writeFileSync(join(bin, "lsof"), '#!/bin/sh\necho 12\nwhile :; do :; done\n', { mode: 0o755 });
    const savedPath = process.env.PATH;
    process.env.PATH = bin;
    try {
      const answer = realWitnessDeps.lsof("/no/such/socket");
      expect(answer).toEqual({ status: null, stdout: "12\n", stderr: "" });
      expect(socketHolders("/no/such/socket")).toEqual({ kind: "held", pids: [12] });
    } finally {
      process.env.PATH = savedPath;
      rmSync(bin, { recursive: true, force: true });
    }
  }, 30_000);

  test("a live listener is seen; a socket file nobody holds is free; without lsof nothing is known", async () => {
    const server = Net.createServer(() => {});
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(socketPath, () => resolve());
    });
    try {
      // What this test asks lsof about must be a name lsof can read.
      expect(Buffer.byteLength(socketPath)).toBeLessThan(104);
      const holders = socketHolders(socketPath);
      if (!hasLsof) {
        expect(holders).toEqual({ kind: "unknown" });
        return;
      }
      expect(holders).toEqual({ kind: "held", pids: [process.pid] });
      // What a crashed daemon leaves behind: a socket file with no listener.
      const stale = join(dir, "stale.sock");
      writeFileSync(stale, "stale");
      expect(Buffer.byteLength(stale)).toBeLessThan(104);
      expect(socketHolders(stale)).toEqual({ kind: "free" });
      // The tool this module uses is the real one.
      expect(realWitnessDeps.lsof(stale)).toEqual(NOBODY);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

describe("socket-holders — a socket whose path has 104 bytes or more: lsof is not asked, the lock answers", () => {
  // Measured on macOS (2026-11-29, lsof 4.91): a socket whose path has 104
  // bytes or more listens and takes connections, and `lsof -t -a -U <path>`
  // exits with 1 and prints nothing — the answer the code reads as "nobody".
  // lsof reads at most 103 bytes of a socket's name. The full unit suite
  // found it: its temp folder is long, and this file's real-lsof test got
  // "free" for a listener of its own.
  /** A path of exactly `bytes` bytes. */
  const pathOfBytes = (bytes: number): string => "/" + "x".repeat(bytes - 1);
  /** The real adapter around a lsof that answers `result`, whatever it is asked. */
  const lsofSaying = (result: Partial<CommandRun>) => witnessDepsOf(() => result as CommandRun);
  const NOBODY_RUN: Partial<CommandRun> = { status: 1, stdout: "", stderr: "" };
  const dir = mkdtempSync(join(tmpdir(), "tmax-380-long-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const hasLsof = !spawnSync("lsof", ["-v"]).error;
  /** A socket path of 104 bytes or more in a folder the test made: a nested folder of `d`s makes up the length. */
  const longSocketPath = (): string => {
    const base = join(dir, "long");
    const room = 104 - join(base, "s").length;
    return room > 0 ? join(base, "d".repeat(room - 1), "s") : join(base, "s");
  };

  test("the limit in bytes: a name of 103 bytes is read by lsof, one of 104 bytes or more is not", () => {
    expect(lsofReadsName(pathOfBytes(103))).toBe(true);
    expect(lsofReadsName(pathOfBytes(104))).toBe(false);
    expect(lsofReadsName(pathOfBytes(165))).toBe(false);
  });

  test("bytes, not characters: 51 two-byte characters after the slash are 103 bytes and are read; 52 are 104 bytes and are not", () => {
    expect(lsofReadsName("/" + "é".repeat(51))).toBe(true);
    expect(lsofReadsName("/" + "é".repeat(52))).toBe(false);
  });

  test("lsof is not asked about such a socket: the answer is not known, also when lsof would have said nobody", () => {
    let asked = 0;
    const deps = witnessDepsOf(() => {
      asked += 1;
      return NOBODY_RUN as CommandRun;
    });
    expect(deps.lsof(pathOfBytes(103))).toEqual(NOBODY);
    expect(asked).toBe(1);
    for (const path of [pathOfBytes(104), pathOfBytes(165), "/" + "é".repeat(52)]) {
      expect(deps.lsof(path)).toBeNull();
      expect(socketHolders(path, deps)).toEqual({ kind: "unknown" });
    }
    expect(asked).toBe(1);
  });

  test("so a refused socket with such a path is decided by the lock: taken without a live pid in it, kept with one", () => {
    const socketPath = longSocketPath();
    expect(lsofReadsName(socketPath)).toBe(false);
    const lockPath = lockPathFor(socketPath);
    mkdirSync(dirname(lockPath), { recursive: true });
    try {
      // No lock at all.
      expect(socketInUse(socketPath, lsofSaying(NOBODY_RUN)).inUse).toBe(false);
      // A lock that names this socket and a live pid: kept, and the line names the pid.
      writeFileSync(lockPath, JSON.stringify({ pid: process.pid, socketPath }));
      const kept = socketInUse(socketPath, lsofSaying(NOBODY_RUN));
      expect(kept.inUse).toBe(true);
      expect(kept.detail).toContain(String(process.pid));
      // A lock whose pid is dead.
      const dead = spawnSync(process.execPath, ["-e", ""], { stdio: "ignore" }).pid!;
      writeFileSync(lockPath, JSON.stringify({ pid: dead, socketPath }));
      expect(socketInUse(socketPath, lsofSaying(NOBODY_RUN)).inUse).toBe(false);
    } finally {
      rmSync(dirname(lockPath), { recursive: true, force: true });
    }
  });

  test.skipIf(!hasLsof)("measured: a listener on such a path takes a connection; the real lsof prints nothing for it; the witness says not known, never nobody", async () => {
    const socketPath = longSocketPath();
    expect(lsofReadsName(socketPath)).toBe(false);
    mkdirSync(dirname(socketPath), { recursive: true });
    const server = Net.createServer((socket) => socket.end());
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(socketPath, () => resolve());
    });
    try {
      // The listener is alive: it takes a connection.
      const connected = await new Promise<boolean>((resolve) => {
        const client = Net.connect(socketPath);
        client.once("connect", () => {
          client.destroy();
          resolve(true);
        });
        client.once("error", () => resolve(false));
      });
      expect(connected).toBe(true);
      const raw = spawnSync("lsof", ["-t", "-a", "-U", socketPath], { encoding: "utf8" });
      if (raw.status === 1 && raw.stdout.trim() === "" && raw.stderr.trim() === "") {
        // lsof is blind here (macOS): read straight, its answer is "nobody"
        // for a listener that is alive — what the code did before the rule.
        const straight = { lsof: () => ({ status: raw.status!, stdout: raw.stdout, stderr: raw.stderr }) };
        expect(socketHolders(socketPath, straight)).toEqual({ kind: "free" });
      }
      // (On a system with longer socket names lsof names the pid here.)
      expect(realWitnessDeps.lsof(socketPath)).toBeNull();
      expect(socketHolders(socketPath)).toEqual({ kind: "unknown" });
      expect(existsSync(socketPath)).toBe(true);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }, 30_000);
});

describe("socket-holders — the real adapter, on runs the test gives", () => {
  /** A run that answers with `result`, whatever the command. */
  const runSaying = (result: Partial<CommandRun>) => (_file: string, _args: string[]) => result as CommandRun;
  const KILLED = Object.assign(new Error("spawnSync lsof ETIMEDOUT"), { code: "ETIMEDOUT" });

  test("lsof killed after it printed a pid: the pid is evidence — the adapter passes the output on, and the socket is held", () => {
    const deps = witnessDepsOf(runSaying({ error: KILLED, status: null, stdout: "12\n", stderr: "" }));
    expect(deps.lsof("/x")).toEqual({ status: null, stdout: "12\n", stderr: "" });
    expect(socketHolders("/x", deps)).toEqual({ kind: "held", pids: [12] });
  });

  test("lsof that did not run, or was killed before it said anything: it did not answer", () => {
    const notInstalled = witnessDepsOf(runSaying({ error: new Error("spawnSync lsof ENOENT"), status: null, stdout: "", stderr: "" }));
    expect(notInstalled.lsof("/x")).toBeNull();
    // What spawnSync really gives for a command that is not installed: no output object at all.
    const noOutput: Pick<CommandRun, "status"> & { stdout?: string; stderr?: string } = { status: null, stdout: null as unknown as string, stderr: null as unknown as string };
    expect(witnessDepsOf(runSaying({ ...noOutput, error: new Error("spawnSync lsof ENOENT") })).lsof("/x")).toBeNull();
    const silent = witnessDepsOf(runSaying({ error: KILLED, status: null, stdout: "  \n", stderr: "" }));
    expect(silent.lsof("/x")).toBeNull();
    expect(socketHolders("/x", silent)).toEqual({ kind: "unknown" });
  });

  test("a run without an error passes its status and streams on as they are", () => {
    const deps = witnessDepsOf(runSaying({ status: 1, stdout: "", stderr: "" }));
    expect(deps.lsof("/x")).toEqual(NOBODY);
    expect(witnessDepsOf(runSaying({ status: 0, stdout: "7\n", stderr: undefined })).lsof("/x")).toEqual({ status: 0, stdout: "7\n", stderr: "" });
  });
});
