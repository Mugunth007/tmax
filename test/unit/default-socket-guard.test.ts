/**
 * @file default-socket-guard.test.ts
 * @description #380 (SPEC-339) — a test run never touches the default socket.
 *
 *   `/tmp/tmax-<uid>/server` is the socket of the editor the user is
 *   running. On 2026-11-28 two full unit suites removed that file although
 *   they carried a private `TMAX_SOCKET`. These tests pin the four guards,
 *   each against a STAND-IN (test/helpers/default-socket-standin.ts): the
 *   default path of a uid that has no account, in a folder this test
 *   process reserved — never the user's path. The real default socket is
 *   only ever read (`stat`) by the guards.
 *
 *   The guards:
 *   1. the wrapper gives its children a private socket and refuses the
 *      default one (`scripts/run-unit-tests.ts`);
 *   2. a test file after which the default socket file changed fails itself
 *      (`test/fixtures/test-isolation-preload.ts`);
 *   3. the server never removes a socket file that a process still holds:
 *      one that accepts a connection, and one that refuses the connection
 *      while somebody holds it (`src/server/socket-holders.ts`). A refused
 *      connection does not make a file stale: a live daemon whose accept
 *      queue is full refuses connections too (measured on macOS: 128
 *      waiting, then ECONNREFUSED);
 *   4. the launcher and `TmaxInstance` no longer fall back to the default
 *      socket by themselves, under any spelling of its path.
 *
 *   Every child process here gets a private HOME and TMPDIR.
 */

import { afterAll, describe, test, expect } from "bun:test";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import Net from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { __internals } from "../../src/cli/launcher.ts";
import { canonicalSocketPath } from "../../src/core/socket-path.ts";
import { TmaxServer } from "../../src/server/server.ts";
import { createEditorFixture } from "../helpers/editor-fixture.ts";
import { destroyRejectedServer, forceShutdown } from "../fixtures/server-test-helpers.ts";
import { describeSocketFileChange, readSocketFileState } from "../fixtures/default-socket-guard.ts";
import { classifyFailure, closeSaturated, saturatedListener, type SaturatedListener } from "../helpers/saturated-listener.ts";
import { DefaultSocketStandIn, withDefaultSocket } from "../helpers/default-socket-standin.ts";

const REPO = join(import.meta.dir, "..", "..");
const BUN = process.execPath;

/** Whether the server can ask lsof here (it is not installed everywhere). */
const HAS_LSOF = !spawnSync("lsof", ["-v"]).error;
/** Only macOS is known to refuse the next connection to a full accept queue. */
const FULL_QUEUE_POSSIBLE = process.platform === "darwin";

/** The stand-in for the default socket: reserved for this test process alone, removed after the last test. */
const standIn = DefaultSocketStandIn.reserve();
afterAll(() => standIn.release());

/** Run `body` with a stand-in FILE at the default socket path. */
const withStandInFile = async <T>(body: () => Promise<T>): Promise<T> => {
  standIn.clear();
  standIn.plantFile();
  try {
    return await body();
  } finally {
    standIn.clear();
  }
};

const standInIdentity = (): string => standIn.identity();
/** Make the stand-in the default socket of THIS process for `body` (see `withDefaultSocket`). */
const withDefaultAtStandIn = <T>(body: () => Promise<T>): Promise<T> => withDefaultSocket(standIn, body);

/** A private HOME (with the caller's git config, as the standing rule asks), TMPDIR and socket. */
const privateDirs = (): { home: string; tmp: string; socket: string } => {
  const home = mkdtempSync(join(tmpdir(), "tmax-380-home-"));
  try {
    cpSync(join(process.env.HOME ?? "", ".gitconfig"), join(home, ".gitconfig"));
  } catch {
    /* no git config to copy: the scratch tests do not use git */
  }
  return { home, tmp: mkdtempSync(join(tmpdir(), "tmax-380-tmp-")), socket: join(mkdtempSync(join(tmpdir(), "tmax-380-sock-")), "s") };
};

type Run = { status: number | null; output: string };

/** Run bun in the repository with exactly the given environment. */
const runBun = (args: string[], env: Record<string, string>, timeoutMs: number): Run => {
  const r = spawnSync(BUN, args, { cwd: REPO, env, encoding: "utf8", timeout: timeoutMs });
  return { status: r.status, output: `${r.stdout ?? ""}${r.stderr ?? ""}` };
};

/** The environment of a child that sees NO TMAX_SOCKET of this run: the default
 *  socket of that child is the stand-in (`SUDO_UID`), its HOME and TMPDIR are private. */
const baseEnv = (dirs: { home: string; tmp: string }): Record<string, string> => ({
  PATH: process.env.PATH ?? "",
  HOME: dirs.home,
  TMPDIR: dirs.tmp,
  ...standIn.env(),
});

/** Remove the three private folders of `privateDirs()`. */
const removePrivateDirs = (dirs: { home: string; tmp: string; socket: string }): void => {
  for (const dir of [dirs.home, dirs.tmp, dirname(dirs.socket)]) {
    rmSync(dir, { recursive: true, force: true });
  }
};

describe("#380 — the socket path helpers", () => {
  test("an absent file, a present file, and each kind of change", async () => {
    const dir = mkdtempSync(join(tmpdir(), "tmax-380-guard-"));
    const path = join(dir, "s");
    try {
      const absent = readSocketFileState(path);
      expect(absent).toEqual({ kind: "absent" });
      expect(describeSocketFileChange(path, absent, absent)).toBe("");

      writeFileSync(path, "a");
      const present = readSocketFileState(path);
      expect(present.kind).toBe("present");
      expect(describeSocketFileChange(path, absent, present)).toContain("was created");
      expect(describeSocketFileChange(path, present, present)).toBe("");

      rmSync(path);
      expect(describeSocketFileChange(path, present, readSocketFileState(path))).toContain("was removed");

      writeFileSync(path, "another file, another inode");
      expect(describeSocketFileChange(path, present, readSocketFileState(path))).toContain("was replaced");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("#380 — guard 4: the launcher and TmaxInstance never choose the default socket by themselves", () => {
  test("the launcher's socket follows the shared path rule (SUDO_UID honored, TMAX_SOCKET first)", () => {
    const dirs = privateDirs();
    try {
      const printSocket = (env: Record<string, string>): string =>
        runBun(
          ["-e", "import('./src/cli/launcher.ts').then((m) => console.log('SOCKET=' + m.__internals.SOCKET))"],
          env,
          60_000,
        ).output.match(/SOCKET=(.*)/)?.[1]?.trim() ?? "(no output)";

      expect(printSocket(baseEnv(dirs))).toBe(standIn.socket);
      expect(printSocket({ ...baseEnv(dirs), TMAX_SOCKET: dirs.socket })).toBe(dirs.socket);
      // This run's own launcher instance follows this run's TMAX_SOCKET.
      expect(__internals.SOCKET).toBe(process.env.TMAX_SOCKET ?? canonicalSocketPath());
    } finally {
      removePrivateDirs(dirs);
    }
  }, 180_000);
});

describe("#380 — guard 3: the server leaves alone a socket on which something accepts a connection", () => {

  test("a server that accepts the connection and answers nothing keeps its socket file", async () => {
    await withDefaultAtStandIn(async () => {
      standIn.clear();
      const slow = Net.createServer((conn) => {
        conn.on("error", () => { /* the probe hangs up: nothing to do */ });
      });
      await new Promise<void>((resolve, reject) => {
        slow.once("error", reject);
        slow.listen(standIn.socket, resolve);
      });
      try {
        const before = standInIdentity();
        const fixture = await createEditorFixture();
        try {
          // No socket path given: the server goes to the default socket.
          const server = new TmaxServer(undefined, true, fixture.editor, undefined, true);
          expect(server.getSocketPath()).toBe(standIn.socket);
          await expect(server.startSocket()).rejects.toThrow(/already running/);
          expect(existsSync(standIn.socket)).toBe(true);
          expect(standInIdentity()).toBe(before);
          expect(existsSync(`${standIn.socket}.lock`)).toBe(false);
          destroyRejectedServer(server);
        } finally {
          fixture.dispose();
        }
      } finally {
        await new Promise<void>((resolve) => slow.close(() => resolve()));
        standIn.clear();
      }
    });
  }, 60_000);

  test("a file on which nothing listens is still removed as stale, and the server takes the path", async () => {
    await withDefaultAtStandIn(async () => {
      await withStandInFile(async () => {
        const before = standInIdentity();
        const fixture = await createEditorFixture();
        let server: TmaxServer | null = null;
        try {
          server = new TmaxServer(undefined, true, fixture.editor, undefined, true);
          expect(server.getSocketPath()).toBe(standIn.socket);
          await server.startSocket();
          // Another file now: the stale one was removed and a socket took its name.
          expect(standInIdentity()).not.toBe(before);
        } finally {
          await forceShutdown(server);
          fixture.dispose();
        }
      });
    });
  }, 60_000);
});

describe("#380 — the stand-in and the full-queue listener (the tools of these tests)", () => {
  test("a reserved stand-in folder is this process's alone: a folder that exists already is never used, and never removed", () => {
    const parent = mkdtempSync(join(tmpdir(), "tmax-380-reserve-"));
    try {
      // What another run, or a crashed one, left under the first name this process would ask for.
      const taken = join(parent, `tmax-${4294967294 - process.pid}`);
      mkdirSync(taken);
      writeFileSync(join(taken, "sentinel"), "not mine");
      const mine = DefaultSocketStandIn.reserve(parent);
      try {
        expect(mine.dir).not.toBe(taken);
        expect(mine.dir.startsWith(join(parent, "tmax-"))).toBe(true);
        expect(existsSync(mine.dir)).toBe(true);
        // Emptying keeps the reservation: it is the same folder, not a new one
        // that another process could have reserved in between.
        const inode = statSync(mine.dir, { bigint: true }).ino;
        mine.clear();
        expect(existsSync(mine.dir)).toBe(true);
        expect(statSync(mine.dir, { bigint: true }).ino).toBe(inode);
        mine.plantFile();
        mine.clear();
        expect(statSync(mine.dir, { bigint: true }).ino).toBe(inode);
        mine.plantFile();
        const state = readSocketFileState(mine.socket);
        expect(state.kind).toBe("present");
        if (state.kind === "present") expect(state.identity).toBe(mine.identity());
      } finally {
        mine.release();
      }
      expect(existsSync(mine.dir)).toBe(false);
      expect(readFileSync(join(taken, "sentinel"), "utf8")).toBe("not mine");
    } finally {
      rmSync(parent, { recursive: true, force: true });
    }
  });

  test("a failed connection is 'refused' only for ECONNREFUSED: a timeout and every other error are something else", () => {
    expect(classifyFailure("ECONNREFUSED")).toBe("refused");
    expect(classifyFailure(undefined)).toBe("timeout");
    expect(classifyFailure("ENOENT")).toBe("error");
    expect(classifyFailure("EACCES")).toBe("error");
    expect(classifyFailure("ETIMEDOUT")).toBe("error");
  });
});

describe("#380 — guard 3, second half: a refused connection does not make a socket file stale", () => {
  /** The lock file a daemon writes beside its socket. */
  const plantLock = (pid: number): void => {
    writeFileSync(
      `${standIn.socket}.lock`,
      JSON.stringify({ pid, socketPath: standIn.socket, startedAt: new Date().toISOString(), cwd: REPO }),
    );
  };

  /** A live child of this test: a bun that only waits, so not a tmax daemon. */
  const liveNonDaemon = (): ChildProcess => {
    const child = spawn(BUN, ["-e", "setTimeout(() => {}, 120000)"], { stdio: "ignore" });
    child.unref();
    return child;
  };

  /**
   * Hide `lsof` from the code under test: PATH is an empty folder, so no
   * command can be found. A socket that refused a connection is then judged
   * by the lock beside it.
   */
  const withoutLsof = async <T>(body: () => Promise<T>): Promise<T> => {
    const folder = mkdtempSync(join(tmpdir(), "tmax-380-nopath-"));
    const savedPath = process.env.PATH;
    process.env.PATH = folder;
    try {
      return await body();
    } finally {
      process.env.PATH = savedPath;
      rmSync(folder, { recursive: true, force: true });
    }
  };

  /**
   * A reserved stand-in folder with a full-queue listener's socket in it,
   * and an editor. The listener must have REFUSED a connection (ECONNREFUSED):
   * that is the state the tests need, and nothing less is accepted.
   */
  const withFullQueueListener = async (
    plant: (full: SaturatedListener) => Promise<void>,
    body: (full: SaturatedListener, fixture: Awaited<ReturnType<typeof createEditorFixture>>) => Promise<void>,
  ): Promise<void> => {
    await withDefaultAtStandIn(async () => {
      standIn.clear();
      const full = await saturatedListener(standIn.socket);
      let fixture: Awaited<ReturnType<typeof createEditorFixture>> | undefined;
      try {
        expect(full.outcome).toBe("refused");
        expect(full.errorCode).toBe("ECONNREFUSED");
        await plant(full);
        fixture = await createEditorFixture();
        await body(full, fixture);
      } finally {
        fixture?.dispose();
        closeSaturated(full);
        standIn.clear();
      }
    });
  };

  /** `startSocket()` on the default socket (the stand-in) must refuse, and the file must be the same. */
  const startMustBeRefused = async (fixture: Awaited<ReturnType<typeof createEditorFixture>>): Promise<void> => {
    const before = standInIdentity();
    const server = new TmaxServer(undefined, true, fixture.editor, undefined, true);
    try {
      expect(server.getSocketPath()).toBe(standIn.socket);
      await expect(server.startSocket()).rejects.toThrow(/already running/);
    } finally {
      // Also when the start was NOT refused: that server now listens on the stand-in, and
      // it must not stay behind to answer the lsof of a later test.
      destroyRejectedServer(server);
    }
    expect(standInIdentity()).toBe(before);
    expect(existsSync(`${standIn.socket}-ws`)).toBe(false);
  };

  /** Start a server on the stand-in and return it: the caller shuts it down. */
  const startOnStandIn = async (fixture: Awaited<ReturnType<typeof createEditorFixture>>): Promise<TmaxServer> => {
    const server = new TmaxServer(undefined, true, fixture.editor, undefined, true);
    expect(server.getSocketPath()).toBe(standIn.socket);
    await server.startSocket();
    return server;
  };

  /** Start a server on the stand-in, or null when the start was refused — the error must then say that a daemon is already running and name `pid`. */
  const startUnlessKept = async (fixture: Awaited<ReturnType<typeof createEditorFixture>>, pid: number): Promise<TmaxServer | null> => {
    const server = new TmaxServer(undefined, true, fixture.editor, undefined, true);
    try {
      await server.startSocket();
      return server;
    } catch (error) {
      destroyRejectedServer(server);
      expect(String(error)).toContain("already running");
      expect(String(error)).toContain(String(pid));
      return null;
    }
  };

  /**
   * A stand-in file, a lock beside it that names `pid`, an editor, and one
   * attempt to start a server on the stand-in. `expected` says what must
   * happen: the stale file is taken, or it is kept because the lock's pid
   * is alive.
   */
  const withStaleSocketAndLock = async (
    pid: number,
    attempt: (fixture: Awaited<ReturnType<typeof createEditorFixture>>) => Promise<TmaxServer | null>,
    expected: "taken" | "kept",
  ): Promise<void> => {
    await withDefaultAtStandIn(async () => {
      await withStandInFile(async () => {
        plantLock(pid);
        const before = standInIdentity();
        const fixture = await createEditorFixture();
        let server: TmaxServer | null = null;
        try {
          server = await attempt(fixture);
          if (expected === "taken") {
            expect(server).not.toBeNull();
            expect(standInIdentity()).not.toBe(before);
          } else {
            expect(server).toBeNull();
            expect(standInIdentity()).toBe(before);
            expect(existsSync(`${standIn.socket}.lock`)).toBe(true);
          }
        } finally {
          await forceShutdown(server);
          fixture.dispose();
        }
      });
    });
  };

  test.skipIf(!HAS_LSOF || !FULL_QUEUE_POSSIBLE)(
    "a daemon whose accept queue is full refuses connections: lsof sees it, and its socket file is not taken",
    async () => {
      await withFullQueueListener(async () => {}, async (_full, fixture) => {
        await startMustBeRefused(fixture);
        expect(existsSync(`${standIn.socket}.lock`)).toBe(false);
      });
    },
    90_000,
  );

  test.skipIf(!FULL_QUEUE_POSSIBLE)(
    "with a full accept queue and lsof missing: the lock beside the socket names a live pid, and the socket file is not taken",
    async () => {
      await withFullQueueListener(
        // What a daemon writes before it listens: a lock with its own pid.
        async (full) => plantLock(full.child.pid!),
        async (full, fixture) => {
          const lockBefore = readFileSync(`${standIn.socket}.lock`, "utf8");
          await withoutLsof(async () => startMustBeRefused(fixture));
          expect(readFileSync(`${standIn.socket}.lock`, "utf8")).toBe(lockBefore);
          expect(full.outcome).toBe("refused");
        },
      );
    },
    90_000,
  );

  test("a stale socket file with a lock whose pid is DEAD is taken, lsof missing or not", async () => {
    const deadPid = spawnSync(BUN, ["-e", ""], { stdio: "ignore" }).pid!;
    await withStaleSocketAndLock(deadPid, startOnStandIn, "taken");
    await withStaleSocketAndLock(deadPid, (fixture) => withoutLsof(() => startOnStandIn(fixture)), "taken");
  }, 120_000);

  test("a stale socket file with a lock whose pid is ALIVE: taken when lsof sees nobody; KEPT when lsof cannot answer", async () => {
    const other = liveNonDaemon();
    const pid = other.pid!;
    try {
      // With lsof the witness is conclusive: nobody holds the stale file, whatever the lock says.
      // (Where lsof is not installed the first attempt is "not known" too, and the file is kept, as below.)
      if (HAS_LSOF) {
        await withStaleSocketAndLock(pid, (fixture) => startUnlessKept(fixture, pid), "taken");
      }
      // Without lsof nothing can tell a process that got the pid later from the daemon that
      // wrote the lock: no clock and no command line is a safe mark. The file is then kept.
      await withStaleSocketAndLock(pid, (fixture) => withoutLsof(() => startUnlessKept(fixture, pid)), "kept");
    } finally {
      other.kill("SIGKILL");
    }
  }, 180_000);
});

describe("#380 — guards 1 and 2: the wrapper and the test file itself", () => {
  /** Write a scratch test file into `dir` and return its path. */
  const scratch = (dir: string, name: string, body: string): string => {
    const path = join(dir, name);
    writeFileSync(path, body);
    return path;
  };

  const QUIET = `import { test, expect } from "bun:test";
import { writeFileSync } from "node:fs";
test("quiet", () => {
  writeFileSync(process.env.PROBE_OUT!, "TMAX_SOCKET=" + (process.env.TMAX_SOCKET ?? "UNSET") + "\\n");
  expect(1).toBe(1);
});
`;
  const TOUCHER = `import { test } from "bun:test";
import { unlinkSync } from "node:fs";
test("toucher", () => {
  try { unlinkSync(${JSON.stringify(standIn.socket)}); } catch { /* already gone */ }
});
`;

  test("the wrapper gives its children a private socket when the caller set none; the stand-in stays", async () => {
    const dirs = privateDirs();
    try {
      await withStandInFile(async () => {
        const before = standInIdentity();
        const probe = join(dirs.tmp, "probe.txt");
        const file = scratch(dirs.tmp, "quiet.test.ts", QUIET);
        const r = runBun(["scripts/run-unit-tests.ts", file], { ...baseEnv(dirs), PROBE_OUT: probe }, 120_000);
        expect(r.status).toBe(0);
        expect(readFileSync(probe, "utf8")).toMatch(/^TMAX_SOCKET=\/.+\n$/);
        expect(readFileSync(probe, "utf8")).not.toContain(standIn.socket);
        expect(standInIdentity()).toBe(before);
      });
    } finally {
      removePrivateDirs(dirs);
    }
  }, 180_000);

  test("the wrapper refuses a run whose TMAX_SOCKET is the default socket", async () => {
    const dirs = privateDirs();
    try {
      await withStandInFile(async () => {
        const before = standInIdentity();
        const probe = join(dirs.tmp, "probe.txt");
        const file = scratch(dirs.tmp, "quiet.test.ts", QUIET);
        const r = runBun(["scripts/run-unit-tests.ts", file], { ...baseEnv(dirs), TMAX_SOCKET: standIn.socket, PROBE_OUT: probe }, 120_000);
        expect(r.status).toBe(1);
        expect(r.output).toContain("TMAX_SOCKET names the default socket");
        expect(existsSync(probe)).toBe(false);
        expect(standInIdentity()).toBe(before);
      });
    } finally {
      removePrivateDirs(dirs);
    }
  }, 120_000);

  test("the wrapper refuses the default socket under another spelling of its path", async () => {
    const dirs = privateDirs();
    try {
      await withStandInFile(async () => {
        const before = standInIdentity();
        const probe = join(dirs.tmp, "probe.txt");
        const file = scratch(dirs.tmp, "quiet.test.ts", QUIET);
        const r = runBun(
          ["scripts/run-unit-tests.ts", file],
          { ...baseEnv(dirs), TMAX_SOCKET: `${standIn.dir}/./server`, PROBE_OUT: probe },
          120_000,
        );
        expect(r.status).toBe(1);
        expect(r.output).toContain("TMAX_SOCKET names the default socket");
        expect(existsSync(probe)).toBe(false);
        expect(standInIdentity()).toBe(before);
      });
    } finally {
      removePrivateDirs(dirs);
    }
  }, 120_000);

  test("a test file that removes the stand-in fails itself, under plain `bun test`", async () => {
    const dirs = privateDirs();
    try {
      await withStandInFile(async () => {
        const file = scratch(dirs.tmp, "toucher.test.ts", TOUCHER);
        const r = runBun(["test", "--timeout", "20000", file], { ...baseEnv(dirs), TMAX_SOCKET: dirs.socket }, 120_000);
        expect(existsSync(standIn.socket)).toBe(false);
        expect(r.status).not.toBe(0);
        expect(r.output).toContain(`the socket file of ${standIn.socket} was removed`);
        expect(r.output).toContain("#380");
      });
    } finally {
      removePrivateDirs(dirs);
    }
  }, 120_000);

  test("a test file that removes the stand-in fails the whole run through the wrapper", async () => {
    const dirs = privateDirs();
    try {
      await withStandInFile(async () => {
        const file = scratch(dirs.tmp, "toucher.test.ts", TOUCHER);
        const r = runBun(["scripts/run-unit-tests.ts", file], { ...baseEnv(dirs), TMAX_SOCKET: dirs.socket }, 120_000);
        expect(existsSync(standIn.socket)).toBe(false);
        expect(r.status).toBe(1);
        expect(r.output).toContain("touched the default socket");
        expect(r.output).toContain(`the socket file of ${standIn.socket} was removed`);
      });
    } finally {
      removePrivateDirs(dirs);
    }
  }, 120_000);
});
