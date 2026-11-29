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
 * The paths are compared as the kernel resolves them, one component at a
 * time: on macOS `/tmp` is a link to `/private/tmp`, and a path through a
 * link followed by `..` leads elsewhere than its written characters say.
 */

import { existsSync, realpathSync, statSync } from "fs";
import { dirname, isAbsolute, sep } from "path";

/** The folders of the live editors on the development machine. A socket inside one of them is never a benchmark's. */
export function liveSocketFolders(): string[] {
  const uid = process.getuid?.();
  const folders = ["/tmp/tmax-demo-editor", "/tmp/tmax-demo"];
  if (uid !== undefined) folders.push(`/tmp/tmax-${uid}`);
  return folders;
}

/** The real path of what exists, or the path as written when it does not. */
function realOrWritten(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

/**
 * The one path `path` names, with every link resolved ONE COMPONENT AT A
 * TIME, as the kernel does it: a link is resolved before a later `..` is
 * applied, so `<a link into x>/../s` is `<x>/../s`, not `<the folder of the
 * link>/s`. Folding `..` on the written characters first (what `resolve()`
 * does) sends such a path to another place. A component that does not exist
 * is kept as written. (The same walk as `src/core/socket-path.ts`.)
 */
export function resolvedPath(path: string): string {
  const absolute = isAbsolute(path) ? path : `${process.cwd()}/${path}`;
  let real = "/";
  for (const part of absolute.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      real = realOrWritten(dirname(real));
      continue;
    }
    real = realOrWritten(`${real === "/" ? "" : real}/${part}`);
  }
  return real;
}

/** True when `path` is `root` or lies under it. */
function isUnder(path: string, root: string): boolean {
  return path === root || path.startsWith(root.endsWith(sep) ? root : root + sep);
}

/**
 * Why `socket` is not a socket a benchmark may use, or undefined when it is.
 * The rules, all on the path as the kernel would resolve it:
 * 1. The folder of the socket must exist, so that nothing is assumed about it.
 * 2. That folder must not be one of the `protected` roots or lie under one.
 * 3. Nothing may exist at the socket path. A daemon launcher cleans a socket
 *    path up on failure, so a path that is already taken could belong to
 *    somebody else.
 */
export function socketProblem(socket: string, protectedRoots: readonly string[] = liveSocketFolders()): string | undefined {
  if (!socket) return "the socket path is empty";
  const real = resolvedPath(socket);
  const parent = dirname(real);
  if (!existsSync(parent) || !statSync(parent).isDirectory()) {
    return `the folder of ${socket} does not exist (it resolves to ${parent}); make it first: TMAX_SOCKET=$(mktemp -d)/s`;
  }
  for (const root of protectedRoots) {
    const realRoot = resolvedPath(root);
    if (isUnder(parent, realRoot) || isUnder(real, realRoot)) {
      return `${socket} is inside ${root}, the socket folder of a live editor (real path ${real}). Use a private one: TMAX_SOCKET=$(mktemp -d)/s`;
    }
  }
  if (existsSync(real)) {
    return `${socket} already exists. It may belong to another process; a benchmark never uses a socket path that is taken.`;
  }
  return undefined;
}

/**
 * The private socket path in the form the kernel resolves it to, or an
 * error that says why it is not private. Used by the benchmarks that start
 * a daemon or a test suite (`e2e`, `suite-time`).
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
  return resolvedPath(socket);
}
