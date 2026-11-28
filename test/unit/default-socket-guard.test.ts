/**
 * @file default-socket-guard.test.ts
 * @description #380 (SPEC-339) — a test run never touches the default socket.
 *
 *   `/tmp/tmax-<uid>/server` is the socket of the editor the user is
 *   running. On 2026-11-28 two full unit suites removed that file although
 *   they carried a private `TMAX_SOCKET`. These tests pin the four guards,
 *   each against a STAND-IN: the default path of a uid that does not exist
 *   (`SUDO_UID` is the one hook `resolveUid` offers), never the user's path.
 *   The real default socket is only ever read (`stat`) by the guards.
 *
 *   The guards:
 *   1. the wrapper gives its children a private socket and refuses the
 *      default one (`scripts/run-unit-tests.ts`);
 *   2. a test file after which the default socket file changed fails itself
 *      (`test/fixtures/test-isolation-preload.ts`);
 *   3. the server never removes a socket file on which something accepts a
 *      connection (`TmaxServer.acquireSocket`);
 *   4. the launcher and `TmaxInstance` no longer fall back to the default
 *      socket by themselves, under any spelling of its path.
 *
 *   Guard 3 has a second half. A refused connection does not make a socket
 *   file stale: a live daemon whose accept queue is full refuses connections
 *   too (measured on macOS: 128 waiting, then ECONNREFUSED). So the server
 *   removes a refused file only when nobody holds it: lsof names no holder,
 *   or — when lsof cannot answer — no live daemon holds the lock beside it.
 *
 *   Every child process here gets a private HOME and TMPDIR.
 */

import { describe, test, expect } from "bun:test";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import Net from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { __internals } from "../../src/cli/launcher.ts";
import { canonicalSocketPath } from "../../src/core/socket-path.ts";
import { TmaxServer } from "../../src/server/server.ts";
import { createEditorFixture } from "../helpers/editor-fixture.ts";
import { destroyRejectedServer, forceShutdown } from "../fixtures/server-test-helpers.ts";
import { describeSocketFileChange, readSocketFileState } from "../fixtures/default-socket-guard.ts";

const REPO = join(import.meta.dir, "..", "..");
const BUN = process.execPath;

/** Where `ps` is on this machine (for the tests that hide `lsof` from the server). */
const PS = spawnSync("which", ["ps"], { encoding: "utf8" }).stdout.trim();
/** Whether the server can ask lsof here (it is not installed everywhere). */
const HAS_LSOF = !spawnSync("lsof", ["-v"]).error;

/** A uid that has no account: its default socket path is the stand-in. */
const STANDIN_UID = "4294967294";
const STANDIN_DIR = `/tmp/tmax-${STANDIN_UID}`;
const STANDIN = `${STANDIN_DIR}/server`;

/** Run `body` with a stand-in FILE at the default path of `STANDIN_UID`. */
const withStandInFile = async <T>(body: () => Promise<T>): Promise<T> => {
  rmSync(STANDIN_DIR, { recursive: true, force: true });
  mkdirSync(STANDIN_DIR, { recursive: true });
  writeFileSync(STANDIN, "stand-in for the socket of the user's editor\n");
  try {
    return await body();
  } finally {
    rmSync(STANDIN_DIR, { recursive: true, force: true });
  }
};

/** The identity (see `readSocketFileState`) of the stand-in file. */
const standInIdentity = (): string => {
  const state = readSocketFileState(STANDIN);
  if (state.kind !== "present") throw new Error(`the stand-in ${STANDIN} is not there`);
  return state.identity;
};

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

/** Make the stand-in the default socket of THIS process for `body`: no
 *  TMAX_SOCKET, and the uid of the stand-in; both are put back afterwards. */
const withDefaultAtStandIn = async <T>(body: () => Promise<T>): Promise<T> => {
  const saved = { socket: process.env.TMAX_SOCKET, sudo: process.env.SUDO_UID };
  delete process.env.TMAX_SOCKET;
  process.env.SUDO_UID = STANDIN_UID;
  try {
    return await body();
  } finally {
    if (saved.socket === undefined) delete process.env.TMAX_SOCKET;
    else process.env.TMAX_SOCKET = saved.socket;
    if (saved.sudo === undefined) delete process.env.SUDO_UID;
    else process.env.SUDO_UID = saved.sudo;
  }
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
  SUDO_UID: STANDIN_UID,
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

      expect(printSocket(baseEnv(dirs))).toBe(STANDIN);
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
      rmSync(STANDIN_DIR, { recursive: true, force: true });
      mkdirSync(STANDIN_DIR, { recursive: true });
      const slow = Net.createServer((conn) => {
        conn.on("error", () => { /* the probe hangs up: nothing to do */ });
      });
      await new Promise<void>((resolve, reject) => {
        slow.once("error", reject);
        slow.listen(STANDIN, resolve);
      });
      try {
        const before = standInIdentity();
        const fixture = await createEditorFixture();
        try {
          // No socket path given: the server goes to the default socket.
          const server = new TmaxServer(undefined, true, fixture.editor, undefined, true);
          expect(server.getSocketPath()).toBe(STANDIN);
          await expect(server.startSocket()).rejects.toThrow(/already running/);
          expect(existsSync(STANDIN)).toBe(true);
          expect(standInIdentity()).toBe(before);
          expect(existsSync(`${STANDIN}.lock`)).toBe(false);
          destroyRejectedServer(server);
        } finally {
          fixture.dispose();
        }
      } finally {
        await new Promise<void>((resolve) => slow.close(() => resolve()));
        rmSync(STANDIN_DIR, { recursive: true, force: true });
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
          expect(server.getSocketPath()).toBe(STANDIN);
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

describe("#380 — guard 3, second half: a refused connection does not make a socket file stale", () => {

  type FullListener = { child: ChildProcess; held: Net.Socket[]; refused: boolean; folder: string };

  /**
   * A listener at `path` whose accept queue is full. A child listens with
   * backlog 1 and then blocks its loop, so it never accepts. This process
   * holds the connections open until the kernel's queue is full (128 on
   * macOS); the next connection is refused. The script sits at
   * `<folder>/src/main.ts`, a path the sweep's daemon rule knows, so a lock
   * naming the child's pid reads like the lock of a real daemon.
   */
  const saturatedListener = async (path: string): Promise<FullListener> => {
    const folder = mkdtempSync(join(tmpdir(), "tmax-380-full-"));
    const script = join(folder, "src", "main.ts");
    mkdirSync(dirname(script), { recursive: true });
    writeFileSync(
      script,
      [
        'import Net from "node:net";',
        "const server = Net.createServer(() => {});",
        'server.listen({ path: process.argv[2], backlog: 1 }, () => {',
        '  console.log("ready");',
        "  const end = Date.now() + 60000;",
        "  while (Date.now() < end) {}",
        "});",
        "",
      ].join("\n"),
    );
    const child = spawn(BUN, [script, path], { stdio: ["ignore", "pipe", "ignore"] });
    await new Promise<void>((resolve, reject) => {
      child.stdout.on("data", (chunk: Buffer) => {
        if (String(chunk).includes("ready")) resolve();
      });
      child.once("exit", () => reject(new Error("the full-queue listener exited before it listened")));
      child.once("error", reject);
    });
    const held: Net.Socket[] = [];
    let refused = false;
    for (let i = 0; i < 2000 && !refused; i++) {
      const outcome = await new Promise<"connected" | "refused">((resolve) => {
        const socket = new Net.Socket();
        const timer = setTimeout(() => {
          socket.destroy();
          resolve("refused");
        }, 2000);
        socket.once("connect", () => {
          clearTimeout(timer);
          held.push(socket);
          resolve("connected");
        });
        socket.once("error", () => {
          clearTimeout(timer);
          resolve("refused");
        });
        socket.connect(path);
      });
      refused = outcome === "refused";
    }
    return { child, held, refused, folder };
  };

  const closeSaturated = (full: FullListener): void => {
    for (const socket of full.held) socket.destroy();
    full.child.kill("SIGKILL");
    rmSync(full.folder, { recursive: true, force: true });
  };

  /** The lock file a daemon writes beside its socket, for `pid`. */
  const plantLock = (pid: number): void => {
    writeFileSync(
      `${STANDIN}.lock`,
      JSON.stringify({ pid, socketPath: STANDIN, startedAt: new Date().toISOString(), cwd: REPO }),
    );
  };

  /** A live child of this test whose command line is not a tmax daemon's. */
  const liveNonDaemon = (): ChildProcess => {
    const child = spawn(BUN, ["-e", "setTimeout(() => {}, 120000)"], { stdio: "ignore" });
    child.unref();
    return child;
  };

  /**
   * Hide `lsof` from the server and leave it only `ps`: PATH is a folder
   * that holds a link to `ps` and nothing else. The server then has to
   * judge a refused socket by the lock beside it.
   */
  const withoutLsof = async <T>(body: () => Promise<T>): Promise<T> => {
    const folder = mkdtempSync(join(tmpdir(), "tmax-380-ps-"));
    symlinkSync(PS, join(folder, "ps"));
    const savedPath = process.env.PATH;
    process.env.PATH = folder;
    try {
      return await body();
    } finally {
      process.env.PATH = savedPath;
      rmSync(folder, { recursive: true, force: true });
    }
  };

  /** Start a server on the default socket (the stand-in) with `fixture`'s editor. */
  const startOnStandIn = async (editor: ConstructorParameters<typeof TmaxServer>[2]): Promise<TmaxServer> => {
    const server = new TmaxServer(undefined, true, editor, undefined, true);
    expect(server.getSocketPath()).toBe(STANDIN);
    await server.startSocket();
    return server;
  };

  test.skipIf(!HAS_LSOF)("a daemon whose accept queue is full refuses connections: lsof sees it, and its socket file is not taken", async () => {
    await withDefaultAtStandIn(async () => {
      rmSync(STANDIN_DIR, { recursive: true, force: true });
      mkdirSync(STANDIN_DIR, { recursive: true });
      const full = await saturatedListener(STANDIN);
      try {
        // The state of this test: a LIVE listener that refuses a connection.
        if (process.platform === "darwin") expect(full.refused).toBe(true);
        const before = standInIdentity();
        const fixture = await createEditorFixture();
        try {
          const server = new TmaxServer(undefined, true, fixture.editor, undefined, true);
          await expect(server.startSocket()).rejects.toThrow(/already running/);
          expect(standInIdentity()).toBe(before);
          expect(existsSync(`${STANDIN}.lock`)).toBe(false);
          destroyRejectedServer(server);
        } finally {
          fixture.dispose();
        }
      } finally {
        closeSaturated(full);
        rmSync(STANDIN_DIR, { recursive: true, force: true });
      }
    });
  }, 90_000);

  test("with a full accept queue and lsof missing: the lock of a live daemon keeps its socket file", async () => {
    await withDefaultAtStandIn(async () => {
      rmSync(STANDIN_DIR, { recursive: true, force: true });
      mkdirSync(STANDIN_DIR, { recursive: true });
      const full = await saturatedListener(STANDIN);
      let fixture: Awaited<ReturnType<typeof createEditorFixture>> | undefined;
      try {
        plantLock(full.child.pid!);
        const before = standInIdentity();
        const lockBefore = readFileSync(`${STANDIN}.lock`, "utf8");
        fixture = await createEditorFixture();
        await withoutLsof(async () => {
          const server = new TmaxServer(undefined, true, fixture!.editor, undefined, true);
          await expect(server.startSocket()).rejects.toThrow(/already running/);
          expect(standInIdentity()).toBe(before);
          expect(readFileSync(`${STANDIN}.lock`, "utf8")).toBe(lockBefore);
          destroyRejectedServer(server);
        });
      } finally {
        fixture?.dispose();
        closeSaturated(full);
        rmSync(STANDIN_DIR, { recursive: true, force: true });
      }
    });
  }, 90_000);

  test("a stale socket file with a stale lock (dead pid) is still taken, lsof missing or not", async () => {
    await withDefaultAtStandIn(async () => {
      await withStandInFile(async () => {
        plantLock(spawnSync(BUN, ["-e", ""]).pid!); // a process that has exited
        const before = standInIdentity();
        const fixture = await createEditorFixture();
        let server: TmaxServer | null = null;
        try {
          await withoutLsof(async () => {
            server = await startOnStandIn(fixture.editor);
          });
          expect(standInIdentity()).not.toBe(before);
        } finally {
          await forceShutdown(server);
          fixture.dispose();
        }
      });
    });
  }, 90_000);

  test("a stale socket file whose lock names a live process that is not a daemon is still taken", async () => {
    await withDefaultAtStandIn(async () => {
      await withStandInFile(async () => {
        const other = liveNonDaemon();
        plantLock(other.pid!);
        const before = standInIdentity();
        const fixture = await createEditorFixture();
        let server: TmaxServer | null = null;
        try {
          await withoutLsof(async () => {
            server = await startOnStandIn(fixture.editor);
          });
          expect(standInIdentity()).not.toBe(before);
        } finally {
          await forceShutdown(server);
          fixture.dispose();
          other.kill("SIGKILL");
        }
      });
    });
  }, 90_000);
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
  try { unlinkSync(${JSON.stringify(STANDIN)}); } catch { /* already gone */ }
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
        expect(readFileSync(probe, "utf8")).not.toContain(STANDIN);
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
        const r = runBun(["scripts/run-unit-tests.ts", file], { ...baseEnv(dirs), TMAX_SOCKET: STANDIN, PROBE_OUT: probe }, 120_000);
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
          { ...baseEnv(dirs), TMAX_SOCKET: `${STANDIN_DIR}/./server`, PROBE_OUT: probe },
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
        expect(existsSync(STANDIN)).toBe(false);
        expect(r.status).not.toBe(0);
        expect(r.output).toContain(`the socket file of ${STANDIN} was removed`);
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
        expect(existsSync(STANDIN)).toBe(false);
        expect(r.status).toBe(1);
        expect(r.output).toContain("touched the default socket");
        expect(r.output).toContain(`the socket file of ${STANDIN} was removed`);
      });
    } finally {
      removePrivateDirs(dirs);
    }
  }, 120_000);
});
