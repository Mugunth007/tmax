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
   tmax started on the same path.
2. A test run without `TMAX_SOCKET` builds its servers on the default
   socket (17 test files: `new TmaxServer(undefined, true, …)`).
3. `TmaxInstance.launch()` without a socket path evaluates
   `(editor-quit)` on the default socket, then removes the file.

## Decision

Four guards, each checked by a test that fails without it:

1. **A socket is stale only when nothing accepts a connection on it.**
   The probe of `TmaxServer` treats an accepted connection as a live
   server, whatever the speed of its answer. It never removes such a
   file.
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
   socket unless `TMAX_SOCKET` names it. The tmax-use sweep puts its
   per-run folder beside the private socket, not in the default folder.

The guards read the default socket file with `stat` only. Tests that
need a "default socket" use a stand-in: the default path of a uid that
has no account (`SUDO_UID`), never the user's path.

## Consequences

- A daemon that is slow keeps its socket: the next tmax on the same
  path fails with "Daemon already running" instead of taking the name.
- A run of `bun run test:unit` without `TMAX_SOCKET` can no longer
  reach the user's editor through the wrapper's children. A direct
  `bun test` can still start a server on the default socket when
  `TMAX_SOCKET` is unset; guard 1 keeps the file, and guard 3 fails the
  file if it still changes.
- A test run that coincides with the user starting or stopping their
  own tmax is reported as a failure of the guard. The message says so.
- The guard sees changes of the FILE. A test that only talks to a live
  default socket (a client with no `TMAX_SOCKET`) is not seen by it.
- The step of the full suite that removed the file on 2026-11-28 was
  not reproduced with `TMAX_SOCKET` set. From now on such a step fails
  the run and is named.

## Related

- BUG-30 (`src/core/socket-path.ts`): one function for the default
  socket path.
- #345: the known failures of the unit suite on main.
