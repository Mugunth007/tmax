/**
 * @file socket-holders.ts
 * @description #380 — is a Unix socket file still in use?
 *
 *   `/tmp/tmax-<uid>/server` is the socket of the tmax the user is running.
 *   A connection to a socket file can be refused while its daemon is alive:
 *   a daemon whose accept queue is full refuses the next connection
 *   (measured on macOS: 128 waiting connections, then ECONNREFUSED). So a
 *   refused connection is no reason to remove the file, and before a socket
 *   file is removed two witnesses are asked, in this order:
 *
 *   1. `lsof`: does any process have the socket open? (A listener, also one
 *      whose queue is full; not the processes connected to it.) Only one
 *      answer means "nobody": exit 1 and not a word on either stream. A pid
 *      in the output is a holder, whatever the exit status says. lsof reads
 *      at most 103 bytes of a socket's name: for a socket whose path has
 *      104 bytes or more it is not asked, and the lock answers.
 *   2. When lsof cannot answer, the lock a tmax daemon writes beside its
 *      socket before it listens. Is the pid in that lock alive? A live pid
 *      is a reason to KEEP the file: nothing can then tell the daemon that
 *      wrote the lock from a later process that got the same number (a
 *      clock change or an unknown install defeats every other mark). Only a
 *      lock that is missing, unreadable, written for another socket, or
 *      whose pid is dead gives no reason.
 *
 *   The answer of the two together is one of three: a holder is seen,
 *   nobody is KNOWN to hold the socket, or it is not known. "Not known"
 *   never removes a file. When lsof cannot answer and no lock with a live
 *   pid is there, nobody is known to hold the socket, and the file may be
 *   removed — that is the limit of the second witness: a daemon that lost
 *   its lock too is not seen without lsof.
 *
 *   Two callers: `TmaxServer.removeRefusedSocket` (a daemon that starts on
 *   a path where a socket file already exists) and the `tmax --stop`
 *   sequence (a socket that refuses two connections).
 */

import { spawnSync, type SpawnSyncReturns } from 'child_process';
import { statSync } from 'fs';
import { lockPathFor, readLockRaw } from './lock-file.ts';

/** Device, inode and creation time of the file at `path`, or null when there is no file. */
export function fileIdentity(path: string): string | null {
  try {
    const st = statSync(path, { bigint: true });
    return `${st.dev}:${st.ino}:${st.birthtimeNs}`;
  } catch {
    return null;
  }
}

/** What the command answered: its exit status (null when it was killed) and its output — or null when it did not run. */
export type CommandAnswer = { status: number | null; stdout: string; stderr: string } | null;

/** The command the witness asks. A test gives its own answers. */
export interface WitnessDeps {
  /** `lsof -t -a -U <path>`: the pids that have the socket open, one per line. */
  lsof(path: string): CommandAnswer;
}

const FIVE_SECONDS_MS = 5000;

/** How a command ran: what `spawnSync` returns (an `error` when it did not run or was killed). */
export type CommandRun = SpawnSyncReturns<string>;

/**
 * From this many bytes on, lsof cannot say who holds a socket. It looks for
 * the socket by its name and reads at most 103 bytes of that name. A socket
 * whose path has 104 bytes or more listens and takes connections as any
 * other, and `lsof -t -a -U <path>` exits with 1 and prints nothing — the
 * answer that means "nobody" (measured on macOS, lsof 4.91: 103 bytes are
 * seen, 104 are not). Linux keeps 108 bytes in a socket name; the smaller
 * number is taken, and the answer is then the lock's (see `socketInUse`).
 */
export const LSOF_NAME_LIMIT_BYTES = 104;

/** Can lsof read the whole name of a socket at `path`? */
export function lsofReadsName(path: string): boolean {
  return Buffer.byteLength(path) < LSOF_NAME_LIMIT_BYTES;
}

/**
 * The witness, built on a way to run a command. A test gives its own.
 *
 * What lsof printed is evidence even when it failed: a lsof that was killed
 * (after its five seconds) may have printed the pids already, and a pid in
 * the output says that the socket is held. Only a run with nothing in the
 * output counts as "did not answer".
 *
 * lsof is not asked about a socket whose name it cannot read: it would
 * answer "nobody" for a listener that is alive.
 */
export const witnessDepsOf = (run: (file: string, args: string[]) => CommandRun): WitnessDeps => ({
  lsof: (path) => {
    if (!lsofReadsName(path)) return null;
    const res = run('lsof', ['-t', '-a', '-U', path]);
    // A command that did not run has no output at all (`null` at run time).
    const stdout = res.stdout ?? '';
    if (res.error && stdout.trim() === '') return null;
    return { status: res.status, stdout, stderr: res.stderr ?? '' };
  },
});

/** The real command. It is given five seconds: a hanging tool must not keep a daemon from starting. */
export const realWitnessDeps: WitnessDeps = witnessDepsOf((file, args) =>
  spawnSync(file, args, { encoding: 'utf8', timeout: FIVE_SECONDS_MS }),
);

export type SocketHolders = { kind: 'held'; pids: number[] } | { kind: 'free' } | { kind: 'unknown' };

/**
 * Does a process have the Unix socket file at `path` open (lsof)?
 * "unknown" when lsof did not run, was killed, or did not answer the
 * question: that is not a proof that nobody holds the file.
 */
export function socketHolders(path: string, deps: WitnessDeps = realWitnessDeps): SocketHolders {
  const res = deps.lsof(path);
  // The pids come first: they are evidence whatever the status says, also
  // when lsof was killed before it could exit.
  const pids = (res === null ? '' : res.stdout)
    .split('\n')
    .map((line) => Number(line.trim()))
    .filter((pid) => Number.isInteger(pid) && pid > 0);
  if (pids.length > 0) return { kind: 'held', pids };
  if (res === null || res.status === null) return { kind: 'unknown' };
  // lsof looked and found nobody: it exits with 1 and says nothing on
  // either stream (measured on macOS, lsof 4.91). Anything else it says,
  // and any other status, is not a "nobody". (That lsof can say nothing
  // because it cannot read the socket's name is the adapter's to know.)
  return res.status === 1 && res.stdout.trim() === '' && res.stderr.trim() === '' ? { kind: 'free' } : { kind: 'unknown' };
}

export type LockPid = { kind: 'dead' } | { kind: 'live'; pid: number };

/**
 * Is the pid in the lock beside `socketPath` alive? Asked only when lsof
 * cannot answer. A live pid keeps the socket file (see the top of the
 * file); "dead" covers also a lock that is missing, unreadable, written
 * for another socket, or without a pid: none of them is a reason to keep
 * a file.
 */
export function lockPid(lockPath: string, socketPath: string): LockPid {
  const raw = readLockRaw(lockPath);
  const pid = raw?.pid;
  if (!raw || typeof pid !== 'number' || raw.socketPath !== socketPath) return { kind: 'dead' };
  try {
    process.kill(pid, 0);
  } catch (error) {
    // ESRCH: no process has that pid. Any other answer (EPERM: the process
    // is there but belongs to another user; a bad pid) does not say "dead".
    return (error as NodeJS.ErrnoException).code === 'ESRCH' ? { kind: 'dead' } : { kind: 'live', pid };
  }
  return { kind: 'live', pid };
}

export interface SocketUse {
  /** May the socket file be removed? Only when this is false. */
  inUse: boolean;
  /** Why, in one line, for the error a caller reports. */
  detail: string;
}

/**
 * Is the socket file at `socketPath` in use — may it be removed? The two
 * witnesses in order (see the top of the file). "Not known" counts as in
 * use: a file is removed only when a witness says that nobody holds it.
 */
export function socketInUse(socketPath: string, deps: WitnessDeps = realWitnessDeps): SocketUse {
  const holders = socketHolders(socketPath, deps);
  if (holders.kind === 'held') {
    return { inUse: true, detail: `pid ${holders.pids.join(', ')} holds the socket` };
  }
  if (holders.kind === 'free') {
    return { inUse: false, detail: 'lsof sees nobody holding the socket' };
  }
  // lsof could not answer: the lock beside the socket is asked.
  const lock = lockPid(lockPathFor(socketPath), socketPath);
  return lock.kind === 'dead'
    ? { inUse: false, detail: 'lsof could not answer, and the pid in the lock beside the socket is not alive' }
    : { inUse: true, detail: `lsof could not answer, and a live process has the pid in the lock beside the socket (${lock.pid}): the file is kept` };
}
