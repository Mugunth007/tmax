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
 *      socket by themselves.
 *
 *   Every child process here gets a private HOME and TMPDIR.
 */

import { describe, test, expect } from "bun:test";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
  /** Set the two environment keys for `body`, then put them back. */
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
