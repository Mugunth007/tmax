# ADR-0329 — A test run never touches the default socket; a socket that accepts a connection is not stale

**Issue:** #380 · **Spec:** [SPEC-339](../specs/SPEC-339-default-socket-guard.md)
**Status:** accepted · **Date:** 2026-11-29

## Context

`/tmp/tmax-<uid>/server` is the socket of the editor the user is
running. On 2026-11-28 two full unit suites removed that file although
each run carried a private `TMAX_SOCKET`. The editor kept serving the
windows already connected, but no new `tmax <file>` could reach it and
`tmax --stop` reached nothing, until the editor was restarted.

Three ways to lose the file were found in the code:

1. `TmaxServer.acquireSocket` called a socket file "stale" when its
   `ping` got no answer within 500 ms, and removed it. A busy daemon
   (a long eval, a save, a loaded machine) lost its socket to the next
   tmax started on the same path. It also called the file stale when
   the connection was refused — and a live daemon whose accept queue is
   full refuses the next connection (measured on macOS: 128 waiting
   connections, then `ECONNREFUSED`).
2. A test run without `TMAX_SOCKET` builds its servers on the default
   socket (17 test files: `new TmaxServer(undefined, true, …)`).
3. `TmaxInstance.launch()` without a socket path evaluates
   `(editor-quit)` on the default socket, then removes the file.
4. The cause of the removals on 2026-11-28 and 2026-11-29 (found on
   2026-11-29): `test/unit/sweep-reap-escalation.test.ts` ran a real sweep
   with `apply: true` and no folder to look in. The sweep scanned the real
   `/tmp`, and because the test's `ps` listed only its own process, it
   judged every lock stale — the user's `server.lock` among them — and
   removed the lock and the socket beside it. A private `TMAX_SOCKET`,
   `TMPDIR` and `HOME` do not protect against that: the sweep reads `/tmp`
   by its literal name.

## Decision

Four guards, each checked by a test that fails without it:

1. **A socket file is removed only when nobody holds it**
   (`src/server/socket-holders.ts`). The probe of `TmaxServer` treats an
   accepted connection as a live server, whatever the speed of its
   answer. After a refused connection two witnesses are asked, in order.
   First `lsof`: a pid in its output is a holder, whatever the exit
   status; only "exit 1 and not a word on either stream" means nobody —
   and only for a socket whose path has fewer than 104 bytes: lsof reads
   at most 103 bytes of a socket's name and answers "nobody" for a live
   listener behind a longer one (measured on macOS), so it is not asked
   about such a socket (`LSOF_NAME_LIMIT_BYTES`).
   Then, when lsof cannot answer, the lock a daemon writes beside its
   socket: a live pid in it keeps the file — nothing can tell a process
   that got the number later from the daemon that wrote the lock (no
   clock and no command line is a safe mark); a lock that is missing,
   unreadable, written for another socket, or without a live pid gives no
   reason to keep it. The answer is "a holder", "nobody is known to
   hold the socket" or "not known", and "not known" keeps the file. When
   lsof cannot answer and no lock with a live pid is there, nobody is
   known to hold the socket: a daemon that lost its lock too is not seen
   without lsof. The file is removed only if it is still the file that
   was examined. `tmax --stop` asks the same
   question before it removes a socket that refused two connections.
2. **Every child of a test run has a socket that is not the default
   one.** `scripts/run-unit-tests.ts` makes a private `TMAX_SOCKET`
   when the caller set none, and refuses a run whose `TMAX_SOCKET`
   names the default socket.
3. **A test file that changes the default socket file fails.**
   `test/fixtures/test-isolation-preload.ts` reads the identity of the
   file before and after every test file (device, inode, creation
   time); a change fails that file, so a parallel run names the
   culprit. The wrapper and the tmax-use sweep do the same around the
   whole run.
4. **No test tool chooses the default socket by itself.** The launcher
   and the sweep command take the path from `src/core/socket-path.ts`
   (BUG-30). `TmaxInstance.launch()` and `connect()` refuse the default
   socket unless `TMAX_SOCKET` names it — judged on the file
   (`namesCanonicalSocket`), so another spelling of its path is refused
   too. The tmax-use sweep puts its per-run folder (made with `mkdtemp`)
   beside the private socket, not in the default folder.

The guards read the default socket file with `stat` only. Tests that
need a "default socket" use a stand-in
(`test/helpers/default-socket-standin.ts`): the default path of a uid
that has no account (`SUDO_UID`), in a folder the test process reserves
with an exclusive `mkdir` — never the user's path, and never a folder
another process made.

A test that runs a real sweep names the folder the sweep may look in, and
gives it a uid that has no account; `test/unit/sweep-test-scan-root.test.ts`
runs the sweep test and checks that a planted lock and socket in another
tmax folder survive.

## Consequences

- A daemon that is slow, or whose accept queue is full, keeps its
  socket: the next tmax on the same path fails with "Daemon already
  running" instead of taking the name.
- A refused socket file is examined with `lsof` (one process start, on
  the stale-cleanup path only; five seconds at most). A refused socket
  that some process still has open is kept — also when that process is
  not a daemon — until that process closes it.
- Where `lsof` is not installed, a stale socket file whose lock names a
  live pid is kept too: a start on that path then fails with a message
  that names the pid, until that process ends or the stale lock is
  removed (`tmax --sweep --apply`, or by hand). A daemon that lost its
  lock as well can still have its refused socket file removed there.
- A socket whose path has 104 bytes or more gets no answer from lsof
  (`TMAX_SOCKET` in a deep folder, a long temp folder). For such a socket
  the rule is the one for a machine without lsof: a live pid in the lock
  keeps the file, a missing or dead lock does not.
- `tmax --stop` no longer removes a socket that a witness says is still
  held, even after two refused connections.
- When `--stop` cannot read the command line of the daemon's pid, it says
  so ("could not tell whether the daemon is still running") and exits 1.
- A run of `bun run test:unit` without `TMAX_SOCKET` can no longer
  reach the user's editor through the wrapper's children. A direct
  `bun test` can still start a server on the default socket when
  `TMAX_SOCKET` is unset; guard 1 keeps the file, and guard 3 fails the
  file if it still changes.
- A test run that coincides with the user starting or stopping their
  own tmax is reported as a failure of the guard. The message says so.
- The guard sees changes of the FILE. A test that only talks to a live
  default socket (a client with no `TMAX_SOCKET`) is not seen by it.
- The step of the full suite that removed the file (cause 4 above) is
  fixed and covered by a test that fails without the fix. A guard sees a
  change of the file only from then on: until this change is on main, a
  full unit suite on main's code removes the socket while the user's
  editor runs. From now on such a step fails the run and is named.

## Related

- BUG-30 (`src/core/socket-path.ts`): one function for the default
  socket path.
- #345: the known failures of the unit suite on main.
