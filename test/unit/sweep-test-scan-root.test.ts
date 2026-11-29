/**
 * @file sweep-test-scan-root.test.ts
 * @description #380 — the test of the sweep (`sweep-reap-escalation.test.ts`)
 *   removes no lock and no socket outside its own folder.
 *
 *   That test runs a REAL sweep with `apply: true`. Until #380 it gave the
 *   sweep no folder to look in, so the sweep scanned the real `/tmp` — every
 *   folder whose name starts with `tmax` — and, because the test's own `ps`
 *   lists only the process it spawned, judged every lock it found stale and
 *   removed the lock and the socket beside it. The socket beside the user's
 *   lock is the socket of the editor the user is running. On 2026-11-29 the
 *   full unit suite removed it within ten seconds of its start (11:59:38).
 *
 *   This file plants a lock and a socket in such a folder — the stand-in of
 *   `test/helpers/default-socket-standin.ts`, a folder of a uid that has no
 *   account — runs the sweep test as a child process, and asks that the
 *   planted files are still there. The real default socket is never touched:
 *   the folder watched here is the stand-in's.
 */

import { describe, test, expect } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readSocketFileState } from "../fixtures/default-socket-guard.ts";
import { DefaultSocketStandIn } from "../helpers/default-socket-standin.ts";

const REPO = join(import.meta.dir, "..", "..");

describe("#380 — the test of the sweep stays in its own folder", () => {
  test("sweep-reap-escalation.test.ts removes no lock and no socket in another tmax folder under /tmp", () => {
    const standIn = DefaultSocketStandIn.reserve();
    try {
      standIn.plantFile();
      writeFileSync(
        `${standIn.socket}.lock`,
        // What a daemon writes beside its socket. The pid is nobody's: the
        // sweep test's ps lists only its own process, so an unrestricted
        // sweep judges this lock stale and removes both files.
        JSON.stringify({ pid: 999999, socketPath: standIn.socket, startedAt: new Date().toISOString(), cwd: tmpdir() }),
      );
      const socketBefore = readSocketFileState(standIn.socket);
      const lockBefore = readFileSync(`${standIn.socket}.lock`, "utf8");

      // The sweep test as the unit suite runs it, in this run's environment
      // (private socket, temp folder and home).
      const child = spawnSync(process.execPath, ["test", "--timeout", "60000", "test/unit/sweep-reap-escalation.test.ts"], {
        cwd: REPO,
        encoding: "utf8",
        env: { ...process.env },
      });
      const output = `${child.stdout}\n${child.stderr}`;
      expect(child.status, output).toBe(0);

      // The planted files are exactly as they were.
      expect(existsSync(`${standIn.socket}.lock`), "the lock beside the planted socket").toBe(true);
      expect(readFileSync(`${standIn.socket}.lock`, "utf8")).toBe(lockBefore);
      expect(readSocketFileState(standIn.socket)).toEqual(socketBefore);
    } finally {
      standIn.release();
    }
  }, 120_000);

  test("the sweep test tells the sweep which folder to look in, and a uid that has no account", () => {
    // The test above sees the effect; this sees the cause, so that a new
    // sweep call cannot bring the old way back unnoticed.
    const source = readFileSync(join(REPO, "test/unit/sweep-reap-escalation.test.ts"), "utf8");
    expect(source).toContain("const NOBODY = 999999;");
    expect(source).not.toContain("userInfo().uid");
    const calls = source.match(/runSweep\(\{[\s\S]*?\n\s*\}\)/g) ?? [];
    expect(calls.length).toBe(2);
    for (const call of calls) {
      expect(call).toContain("scanRoot: dir,");
      expect(call).toContain("uid: NOBODY,");
    }
  });
});
