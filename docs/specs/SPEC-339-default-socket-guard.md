# SPEC-339 — Test runs never touch the default socket (#380)

## Goal

The socket `/tmp/tmax-<uid>/server` belongs to the editor the user is
running. A test run removed that file twice on 2026-11-28 (the folder's
modification time was the minute a full unit suite started), although the
run carried a private `TMAX_SOCKET`. After that, `tmax <file>` starts a
second editor and `tmax --stop` reaches nothing, until the editor is
restarted.

This change makes the damage impossible from four sides, and names the
file when it still happens:

1. Every child of the test wrapper has a socket that is not the default
   one, even when the caller set none.
2. A test file that removes, replaces or creates the default socket file
   fails, and so does the whole run.
3. The server never removes a socket file on which something accepts a
   connection (it used to remove it when the answer was slower than
   500 ms).
4. The test launcher `TmaxInstance` and the end-to-end sweep no longer
   use the default socket, or the default folder, unless `TMAX_SOCKET`
   says so.

## What was found

Read in the code and shown by tests that fail on main (each one is listed
under Completion criteria):

- **A slow answer removed the socket.** `TmaxServer.acquireSocket`
  (`src/server/server.ts`) probes a socket file that already exists with
  a `ping`. When no byte came back within 500 ms it called the file
  stale and removed it. A daemon that is busy for half a second (a long
  eval, a save, a machine under load) lost its socket to the next tmax
  that started on the same path, and the new one took the name.
- **A refused connection removed it too.** A live daemon whose accept
  queue is full refuses the next connection (measured on macOS: 128
  waiting connections, then `ECONNREFUSED`). The old code took a refused
  connection as the proof that the file was stale.
- **17 test files build a server on the default socket** when
  `TMAX_SOCKET` is not set (`new TmaxServer(undefined, true, …)`). With
  the defect above, a run without `TMAX_SOCKET` can remove the socket
  of a live editor.
- **The launcher built the default path by itself**
  (`src/cli/launcher.ts`: `userInfo().uid`, ignoring `SUDO_UID`), against
  the rule of BUG-30 that every site takes the path from
  `src/core/socket-path.ts`. The sweep command (`src/server/sweep.ts`
  `main`) does the same.
- **`tmax --stop` removed a socket that refused two connections.** The
  same mistake in the stale-socket branch of the stop sequence.
- **`TmaxInstance.launch()` without a socket path** evaluates
  `(editor-quit)` on the default socket, then removes the file and the
  lock beside it — the default socket whenever `TMAX_SOCKET` is not set.
- **THE CAUSE of the removals (found 2026-11-29, 11:59:38).**
  `test/unit/sweep-reap-escalation.test.ts` runs a real sweep with
  `apply: true` and gives it no folder to look in. The sweep then scans the
  real `/tmp` — every folder whose name starts with `tmax` — and, because the
  test's own `ps` lists only the process the test spawned, judges every lock
  it finds stale and removes the lock and the socket beside it. The socket
  beside the user's `server.lock` is the socket of the editor the user is
  running. It does not depend on `TMAX_SOCKET`, `TMPDIR` or `HOME`. The full
  unit suite of #382 (main's code, private variables set) removed it within
  ten seconds of its start while a watcher looked at that one path.
- **lsof is blind to a socket whose path has 104 bytes or more** (found by
  the final full unit suite, 2026-11-29). lsof looks for a socket by its
  name and reads at most 103 bytes of that name. Such a socket listens and
  takes connections as any other, and `lsof -t -a -U <path>` exits with 1
  and prints nothing — the answer the first witness read as "nobody".
  Measured on macOS: 103 bytes are seen, 104 are not. So a daemon with a
  long socket path and a full accept queue could lose its file to the next
  tmax or to `tmax --stop`. lsof is no longer asked about such a socket:
  the answer is "not known", and the lock beside the socket decides, as
  where lsof is not installed.
- **The end-to-end sweep wrote into the default folder**
  (`/tmp/tmax-<uid>/tmax-use-<id>/`) whatever `TMAX_SOCKET` said. The
  issue saw the folder change at 14:28 and 17:48 while it ran.
- **`tmax --stop` said "Daemon stopped"** when only the socket file was
  gone.

The step of the full unit suite that did it is the finding called THE CAUSE
above (`sweep-reap-escalation.test.ts`); it is fixed, and its regression test
fails without the fix. No other step was found: with the guards of this
change in place, each top-level test file was run alone against a
stand-in at the default path, and a full run on this branch named no
file. From now on a run that has such a step fails and names the file.

## Completion criteria

- [x] `scripts/run-unit-tests.ts` refuses a run whose `TMAX_SOCKET` is
      the default socket (exit 1), and gives a private `TMAX_SOCKET` to
      its children when the caller set none.
- [x] `scripts/run-unit-tests.ts` fails (exit 1) when the default socket
      file changed during the run.
- [x] A test file after which the default socket file was removed,
      replaced or created fails itself (`test-isolation-preload.ts`), so
      a parallel run names the file.
- [x] A stand-in test: a child test file that removes a stand-in file at
      the default path fails and the wrapper fails; a child that does
      not touch it passes. The stand-in is the default path of a uid
      that does not exist (`SUDO_UID`), never the user's path.
- [x] `TmaxServer.startSocket()` leaves a socket file in place when a
      server on it accepts the connection, also when it answers later
      than 500 ms.
- [x] After a refused connection it removes the file only when nobody
      holds it. First witness: `lsof`. A pid in its output is a holder,
      whatever the exit status; only "exit 1 and not a word on either
      stream" means nobody; anything else is "not known". Second witness,
      when lsof cannot answer: the pid in the lock beside the socket. A
      live pid keeps the file (nothing can tell a process that got the
      number later from the daemon that wrote the lock); a lock that is
      missing, unreadable, written for another socket or without a live
      pid gives no reason to keep it. "Not known" keeps the file.
- [x] A socket whose path has 104 bytes or more: lsof is not asked
      (`witnessDepsOf` answers "not known" for it), so its silence is never
      read as "nobody"; the lock decides. Measured with a real listener on
      a 104-byte path, and with given answers for 103, 104 and 165 bytes
      and for two-byte characters (`test/unit/socket-holders.test.ts`).
- [x] `tmax --stop` leaves a socket in place (the "unresponsive" row, exit
      1) when a witness says a process still holds it after two refused
      connections.
- [x] `TmaxInstance.launch()` and `connect()` refuse to work on the
      default socket when `TMAX_SOCKET` does not name it, under any
      spelling of its path (`/./`, `..`, a link, a link followed by `..`,
      the real name of `/tmp`), with a default socket file and without:
      nothing is evaluated on it, nothing removed. The wrapper refuses
      such a `TMAX_SOCKET` too.
- [x] The end-to-end sweep puts its per-run folder beside the private
      socket when `TMAX_SOCKET` is set — never in the folder of the
      default socket, and only when the socket name stays under 100 bytes
      (counted in bytes); else in the temp folder, else in `/tmp`. The
      folder is made with `mkdtemp`, so the sweep only ever removes a
      folder it made, and a launch that fails removes it.
- [x] `tmax --stop` says "Daemon stopped" only when no daemon runs under
      the identified pid: the pid is gone, or its command line is not a
      daemon's. A daemon that still runs without its socket file gets the
      warning row and exit 1; a command line that cannot be read gets the
      "could not tell" row and exit 1.
- [x] The tests work on a stand-in that one test process reserves for
      itself alone (a folder made with an exclusive `mkdir`): a folder
      that exists already is never used and never removed.
- [x] The sweep test (`sweep-reap-escalation.test.ts`) tells the sweep which
      folder to look in (its own) and gives it a uid that has no account.
- [x] `test/unit/sweep-test-scan-root.test.ts` runs that test as a child and
      checks that a lock and a socket planted in ANOTHER tmax folder under
      `/tmp` (the stand-in's) are still there afterwards. On the code before
      the fix the planted lock is removed.
- [x] Typecheck passes for the four projects.
- [x] Full unit suite: the failures are exactly the known set of #345
      (16 tests); `tmax-use`: 60 passed, 2 failed (#343, #344).

Done on 2026-11-29, on `3f636147` (rebased on main `541a5c11`): the full
unit suite gave 6011 pass, 16 fail, 6028 tests across 377 files — the
known set of #345 and nothing else. `tmax-use` gave 60 passed, 2 failed
(#343, #344). Two earlier runs, on the code of round 7, had one failure more
than the known set: the real-`lsof` test, which was right (the finding
above about a long socket path). One run on this head, under a load of
72, had three more: hooks of `server-observability.test.ts` that timed
out; that file passes alone.
