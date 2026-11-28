/**
 * @file src/core/socket-path.ts
 * @description Single source of truth for the canonical daemon socket path
 *   (BUG-30 / issue #10). All daemon/client sites import this instead of
 *   computing `/tmp/tmax-<uid>/server` independently — the uid resolution
 *   was inconsistent (SUDO_UID vs getuid vs userInfo) causing daemon/client
 *   mismatches under sudo.
 */
import { realpathSync, statSync } from "fs";
import { dirname, isAbsolute } from "path";
import { userInfo } from "os";

/**
 * Resolve the uid for the socket path. Honors `SUDO_UID` (when tmax is run
 * under sudo, the socket belongs to the real invoking user, not root) — this
 * matches the daemon's original behavior and is now shared by ALL sites.
 */
export function resolveUid(): string {
  return process.env.SUDO_UID || String(userInfo().uid);
}

/**
 * The canonical daemon socket path, whatever `TMAX_SOCKET` says:
 * `/tmp/tmax-<uid>/server` using {@link resolveUid}. This is the socket of
 * the user's running editor — the one a test run must never touch (#380).
 */
export function canonicalSocketPath(): string {
  return `/tmp/tmax-${resolveUid()}/server`;
}

/**
 * The daemon socket path: `TMAX_SOCKET` env if set, else the canonical
 * path ({@link canonicalSocketPath}).
 */
export function defaultSocketPath(): string {
  return process.env.TMAX_SOCKET || canonicalSocketPath();
}

/**
 * The one file `path` names, with every symbolic link resolved — one
 * component at a time, as the kernel does it: a link is resolved BEFORE a
 * later `..` is applied, so `/tmp/link/../x` is `<target of link>/../x`.
 * (Folding `..` on the written characters first would send that path to
 * another place.) A component that does not exist is kept as written.
 */
function resolvedPath(path: string): string {
  const absolute = isAbsolute(path) ? path : `${process.cwd()}/${path}`;
  let real = "/";
  for (const part of absolute.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      // The parent of what the path REALLY is so far — and that parent is
      // made real too: a link may have led into a folder that is itself
      // reached through a link (`/tmp`).
      real = realpathOrWritten(dirname(real));
      continue;
    }
    real = realpathOrWritten(`${real === "/" ? "" : real}/${part}`);
  }
  return real;
}

/** The real path of what `path` names, or `path` as written when it does not exist. */
function realpathOrWritten(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

/**
 * Does `path` name the default socket (#380)? The question is asked before
 * a test tool removes or binds a socket, so it is asked about the FILE, not
 * about the string: `/tmp/tmax-<uid>/./server`, `/private/tmp/tmax-<uid>/server`
 * and a link to the socket all name it. A test uses the default path of a
 * uid that has no account (through `SUDO_UID`), never the user's own.
 */
export function namesCanonicalSocket(path: string): boolean {
  const canonical = canonicalSocketPath();
  if (path === canonical) return true;
  try {
    const a = statSync(path, { bigint: true });
    const b = statSync(canonical, { bigint: true });
    // Both files exist: the same file has the same device and inode.
    return a.dev === b.dev && a.ino === b.ino;
  } catch {
    // At least one does not exist: compare what the names resolve to.
    return resolvedPath(path) === resolvedPath(canonical);
  }
}

/**
 * Is `path` the folder of the default socket, or a folder inside it (#380)?
 * Judged on the resolved names, so another spelling of that folder is seen
 * too (on macOS `/tmp` is `/private/tmp`; a link can lead there).
 */
export function isInDefaultSocketFolder(path: string): boolean {
  const folder = resolvedPath(dirname(canonicalSocketPath()));
  const real = resolvedPath(path);
  return real === folder || real.startsWith(`${folder}/`);
}
