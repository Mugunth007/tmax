/**
 * @file private-env.ts
 * @description The private environment that every benchmark which starts a
 * daemon needs on the development machine (RFC-044 §9).
 *
 * The default socket, `/tmp/tmax-<uid>/server`, belongs to the live editor
 * of the user. A benchmark that spawns a daemon must carry its own
 * `TMAX_SOCKET`, a private `TMPDIR` and a private `HOME`. This helper reads
 * the socket path and refuses the ones that could touch a live editor.
 *
 * The paths are compared in their real form (`realpathSync`): on macOS
 * `/tmp` is a link to `/private/tmp`, so a path spelled either way, or one
 * that goes through `..` or a link, must be caught alike.
 */

import { existsSync, realpathSync } from "fs";
import { basename, dirname, join, resolve, sep } from "path";

/** The folders of the live editors on the development machine. A socket inside one of them is never a benchmark's. */
export function liveSocketFolders(): string[] {
  const uid = process.getuid?.();
  const folders = ["/tmp/tmax-demo"];
  if (uid !== undefined) folders.push(`/tmp/tmax-${uid}`);
  return folders;
}

/** The real path of a folder that exists; a path that cannot be resolved is returned unchanaged. */
function realIfExists(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

/** True when `path` is `root` or lies under it. */
function isUnder(path: string, root: string): boolean {
  return path === root || path.startsWith(root.endsWith(sep) ? root : root + sep);
}

/**
 * Why `socket` is not a socket a benchmark may use, or undefined when it is.
 * The rules:
 * 1. The folder of the socket must exist, so that its real path can be read.
 * 2. In its real form, that folder must not be one of the `protected` roots
 *    or lie under one of them.
 * 3. Nothing may exist at the socket path. A daemon launcher cleans a socket
 *    path up on failure, so a path that is already taken could belong to
 *    somebody else.
 */
export function socketProblem(socket: string, protectedRoots: readonly string[] = liveSocketFolders()): string | undefined {
  if (!socket) return "the socket path is empty";
  const absolute = resolve(socket);
  const parent = dirname(absolute);
  let realParent: string;
  try {
    realParent = realpathSync(parent);
  } catch (e) {
    return `the folder of ${socket} cannot be resolved (${e instanceof Error ? e.message : String(e)}); make it first: TMAX_SOCKET=$(mktemp -d)/s`;
  }
  for (const root of protectedRoots) {
    const realRoot = realIfExists(resolve(root));
    if (isUnder(realParent, realRoot) || isUnder(realParent, root)) {
      return `${socket} is inside ${root}, the socket folder of a live editor (real path ${realParent}). Use a private one: TMAX_SOCKET=$(mktemp -d)/s`;
    }
  }
  if (existsSync(absolute)) {
    return `${socket} already exists. It may belong to another process; a benchmark never uses a socket path that is taken.`;
  }
  return undefined;
}

/**
 * The private socket path (its folder in the real form), or an error that
 * says why it is not private. Used by the benchmarks that start a daemon or a test suite
 * (`e2e`, `suite-time`).
 */
export function requirePrivateSocket(): string {
  const socket = process.env.TMAX_SOCKET;
  if (!socket) {
    throw new Error(
      "TMAX_SOCKET is not set. A benchmark that starts a daemon needs a private environment: "
      + "TMAX_SOCKET=$(mktemp -d)/s TMPDIR=$(mktemp -d) HOME=$(mktemp -d)",
    );
  }
  const problem = socketProblem(socket);
  if (problem) throw new Error(`TMAX_SOCKET is not private: ${problem}`);
  const absolute = resolve(socket);
  return join(realpathSync(dirname(absolute)), basename(absolute));
}
