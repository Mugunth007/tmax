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
 *      whose queue is full; not the processes connected to it.)
 *   2. When lsof cannot answer: the lock a tmax daemon writes beside its
 *      socket before it listens. Is the daemon that wrote it alive?
 *
 *   Every answer is one of three: a holder is seen, nobody holds the
 *   socket, or it is not known. "Not known" never removes a file.
 *
 *   Two callers: `TmaxServer.removeRefusedSocket` (a daemon that starts on
 *   a path where a socket file already exists) and the `tmax --stop`
 *   sequence (a socket that refuses two connections).
 */

import { spawnSync } from 'child_process';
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

/** What one command answered: its exit status (null when it was killed) and its output — or null when it did not run. */
export type CommandAnswer = { status: number | null; stdout: string; stderr: string } | null;

/** The two commands the witnesses ask. A test gives its own answers. */
export interface WitnessDeps {
  /** `lsof -t -a -U <path>`: the pids that have the socket open, one per line. */
  lsof(path: string): CommandAnswer;
  /** `ps -p <pid> -o etime=`: how long the process has run, as `[[dd-]hh:]mm:ss`. */
  ps(pid: number): CommandAnswer;
  /** The wall-clock time in milliseconds (the lock carries a wall-clock time). */
  now(): number;
}

const FIVE_SECONDS_MS = 5000;

/** The real commands. Each is given five seconds: a hanging tool must not keep a daemon from starting. */
export const realWitnessDeps: WitnessDeps = {
  lsof: (path) => {
    const res = spawnSync('lsof', ['-t', '-a', '-U', path], { encoding: 'utf8', timeout: FIVE_SECONDS_MS });
    return res.error ? null : { status: res.status, stdout: res.stdout ?? '', stderr: res.stderr ?? '' };
  },
  ps: (pid) => {
    const res = spawnSync('ps', ['-p', String(pid), '-o', 'etime='], { encoding: 'utf8', timeout: FIVE_SECONDS_MS });
    return res.error ? null : { status: res.status, stdout: res.stdout ?? '', stderr: res.stderr ?? '' };
  },
  now: () => Date.now(),
};

export type SocketHolders = { kind: 'held'; pids: number[] } | { kind: 'free' } | { kind: 'unknown' };

/**
 * Does a process have the Unix socket file at `path` open (lsof)?
 * "unknown" when lsof did not run, was killed, or did not answer the
 * question: that is not a proof that nobody holds the file.
 */
export function socketHolders(path: string, deps: WitnessDeps = realWitnessDeps): SocketHolders {
  const res = deps.lsof(path);
  if (res === null || res.status === null) return { kind: 'unknown' };
  // The pids come first: they are evidence whatever the exit status says.
  const pids = res.stdout
    .split('\n')
    .map((line) => Number(line.trim()))
    .filter((pid) => Number.isInteger(pid) && pid > 0);
  if (pids.length > 0) return { kind: 'held', pids };
  // lsof looked and found nobody: it exits with 1 and says nothing
  // (measured on macOS, lsof 4.91). Any other answer is not a "nobody".
  return res.status === 1 && res.stderr.trim() === '' ? { kind: 'free' } : { kind: 'unknown' };
}

export type LockWriter =
  | { kind: 'alive'; pid: number }
  | { kind: 'gone' }
  | { kind: 'unknown'; pid: number };

/** `[[dd-]hh:]mm:ss` in seconds, or null when it is not that shape. */
function secondsRunning(etime: string): number | null {
  const match = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/.exec(etime.trim());
  if (!match) return null;
  const [, days = '0', hours = '0', minutes, seconds] = match;
  return Number(days) * 86400 + Number(hours) * 3600 + Number(minutes) * 60 + Number(seconds);
}

/**
 * Is the daemon that wrote the lock beside `socketPath` still alive?
 *
 * - `alive`: a process has the pid in the lock AND is at least as old as the
 *   lock. It existed when the lock was written, so it is the writer —
 *   whatever its command line is (a compiled tmax is not always recognised
 *   by its name).
 * - `gone`: there is no lock, the lock is for another socket, the pid is
 *   dead, or the process with that pid started AFTER the lock was written
 *   (the number was used again).
 * - `unknown`: the age of the live process cannot be read.
 *
 * A lock alone is no witness for a socket: a daemon that lost its socket
 * file still has its lock. This is asked only when lsof cannot answer.
 */
export function lockWriter(lockPath: string, socketPath: string, deps: WitnessDeps = realWitnessDeps): LockWriter {
  const raw = readLockRaw(lockPath);
  const pid = raw?.pid;
  if (!raw || typeof pid !== 'number' || raw.socketPath !== socketPath) return { kind: 'gone' };
  try {
    process.kill(pid, 0);
  } catch (error) {
    // EPERM: the process is there, but belongs to another user.
    if ((error as NodeJS.ErrnoException).code !== 'EPERM') return { kind: 'gone' };
  }
  const res = deps.ps(pid);
  if (res === null || res.status === null) return { kind: 'unknown', pid };
  // ps exits with 1 when it knows no process with that pid.
  if (res.status !== 0) return { kind: 'gone' };
  const running = secondsRunning(res.stdout);
  const written = typeof raw.startedAt === 'string' ? Date.parse(raw.startedAt) : Number.NaN;
  if (running === null || Number.isNaN(written)) return { kind: 'unknown', pid };
  // The writer existed before it wrote the lock, so it has run at least as
  // long as the lock has existed. Two seconds of slack for the clocks.
  return running + 2 < (deps.now() - written) / 1000 ? { kind: 'gone' } : { kind: 'alive', pid };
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
  const writer = lockWriter(lockPathFor(socketPath), socketPath, deps);
  if (writer.kind === 'gone') {
    return { inUse: false, detail: 'lsof could not answer, and no daemon that wrote the lock beside the socket is alive' };
  }
  return writer.kind === 'alive'
    ? { inUse: true, detail: `lsof could not answer, and the daemon that wrote the lock beside the socket (pid ${writer.pid}) is alive` }
    : { inUse: true, detail: `lsof could not answer, and a live process has the pid in the lock beside the socket (${writer.pid}): it cannot be told whether it is the daemon` };
}
