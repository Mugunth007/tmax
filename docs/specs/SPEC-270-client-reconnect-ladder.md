# SPEC-270 — the TUI client survives transient daemon hiccups (#301)

## Goal

On transient socket loss to a STILL-RUNNING daemon, the client retries
instead of giving up; the manual-restart banner only appears on permanent
failure. (Daemon-restart recovery and in-flight turn continuation are
named follow-ups, out of v1 scope per the issue.)

## Design

- **Ladder** (`src/client/reconnect.ts`, injectable timers): retry at
  250ms, 500ms, 1s, 2s, 2s… for 30s total; per-second banner
  `reconnecting… (Ns/30)` over the stale frame; q/Esc cancels
  immediately; **ECONNREFUSED is never an immediate failure** (a
  restarting daemon has no listener — refused takes the next step).
- **Re-attach** (`RemoteEditor.reconnect`): a NEW frame (the server
  deletes frames on disconnect — existing contract); the view is rebuilt
  from the daemon's CURRENT state (full fetch, no delta assumptions);
  streaming resumes on the new socket. The new frame knows nothing about
  the terminal, so the re-attach also repeats the two size-bearing
  startup events (`first-render`, `raw-mode-ready`) with the TUI's size:
  the frame is sized and `ready` like the one it replaces. Without them
  the daemon serves it the 22-row default until the next keypress, and it
  stays not-ready.
- **Permanent = exactly two causes**: ladder exhaustion (30s; banner —
  a client-side messages note is a named follow-up below, not v1) and a
  protocol/version mismatch (typed `PROTOCOL_MISMATCH`; banner names it; no retry loop).
- **Passenger semantics**: during reconnecting, input other than q/Esc
  is banner-swallowed — nothing queues (no lost-input illusion).
- **A loss during startup is a loss too.** The handshake and the three
  startup events complete BEFORE the poll loop and the key loop exist.
  A socket that drops inside that window used to end the client ("Fatal
  error", exit 1). It is survived: the client falls through to its loop
  — with no state yet, so the screen is blank except for the banner —
  and the ladder brings the first state. Only a daemon that was never
  reached is fatal (and so is any failure that leaves the socket alive).
- **While the ladder runs, it owns the screen.** The re-attach re-opens
  the socket before it has re-synced; no frame is drawn without the
  banner until it has. The poll is suspended for the ladder's duration
  and a terminal resize keeps the banner. Keys are passenger input for
  exactly as long as the banner is up.

## Completion criteria

- [x] Deterministic kill-the-socket test: reconnect re-attaches as a new
      frame, state re-syncs, streaming resumes (live daemon; ladder
      backoff incl. the 2s class covered by the injected-timer tests)
- [x] Input queues nothing (passenger swallow in the TUI wiring);
      permanent at 30s (ladder exhaustion test); version-mismatch =
      immediate permanent (typed-throw test against a stub daemon)
- [x] Cancel via q/Esc mid-ladder (cancel test: no further attempts, no
      exhaustion event)
- [x] The re-attached frame is told its terminal size and becomes ready
      (live test: 48 rows served for a 50-row terminal, the `frames` row
      ready with the size; the same re-attach without a size is unchanged)
- [x] Driven through the REAL client: `test/unit/reconnect-tui.test.ts`
      launches the TUI in a pseudo-terminal against a live daemon and
      takes the socket away (every connection destroyed, the socket's
      name gone for two seconds). The banner shows over the stale frame,
      a key typed under it never reaches the buffer, the client
      re-attaches as a new frame that is sized and ready, and input works
      again
- [x] Daemon gone for good, through the real client: `q` during the
      ladder cancels it and shows the disconnected banner; `q` again
      quits with status 0
- [x] A loss inside the client's startup window, through the real
      client: the client is frozen before its last startup event lands,
      the socket is cut, and it still reaches its loop, shows the banner
      and re-attaches

Named follow-ups (v1 scope per the issue + gate polish notes):
daemon-restart recovery; in-flight turn continuation; a client-side
messages note on permanent failure; banner-at-t=0 (a sub-750ms recovery
reconnects bannerless) and exhaustion firing up to one 2s backoff past
the 30s mark. Keystrokes typed in the first milliseconds after the first
frame is drawn are dropped: the client draws before it switches the
terminal to raw mode and attaches its key listener. That predates this
issue and is unchanged here.
