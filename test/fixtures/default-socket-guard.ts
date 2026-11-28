/**
 * @file default-socket-guard.ts
 * @description #380 — the read-only check that a test run never touched the
 *   default socket (`/tmp/tmax-<uid>/server`). That socket belongs to the
 *   user's running editor: a test that removes it, or binds another socket
 *   under the same name, cuts the editor off from every later `tmax <file>`
 *   and `tmax --stop` until it is restarted. Twice on 2026-11-28 a full unit
 *   suite did that although the run carried a private `TMAX_SOCKET`.
 *
 *   The check reads the file's identity before and after; it never opens,
 *   removes or binds anything. Three readers use it:
 *   `scripts/run-unit-tests.ts` (once around the whole run),
 *   `test/fixtures/test-isolation-preload.ts` (once around every test file,
 *   which names the file under `bun test --parallel`) and the tmax-use
 *   sweep (`tmax-use/test/cli.ts`).
 */

import { statSync } from "node:fs";

/** What is at a socket path: no file, or a file with an identity. */
export type SocketFileState = { readonly kind: "absent" } | { readonly kind: "present"; readonly identity: string };

/**
 * The identity of the file at `path`, or "absent". The identity is the
 * device, the inode and the time the file was created: an inode number
 * alone is not enough, because a file created right after another one was
 * removed often gets the same inode number back.
 */
export const readSocketFileState = (path: string): SocketFileState => {
  try {
    const st = statSync(path, { bigint: true });
    return { kind: "present", identity: `${st.dev}:${st.ino}:${st.birthtimeNs}` };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { kind: "absent" };
    return { kind: "present", identity: `unreadable:${(error as NodeJS.ErrnoException).code ?? "error"}` };
  }
};

/**
 * How the file at `path` changed between two reads, in one line; an empty
 * string when it did not change (same state on both sides).
 */
export const describeSocketFileChange = (path: string, before: SocketFileState, after: SocketFileState): string => {
  if (before.kind === "absent" && after.kind === "absent") return "";
  if (before.kind === "present" && after.kind === "present") {
    return before.identity === after.identity ? "" : `the socket file of ${path} was replaced (another socket now has its name)`;
  }
  return before.kind === "present"
    ? `the socket file of ${path} was removed`
    : `a socket file was created at ${path}`;
};
