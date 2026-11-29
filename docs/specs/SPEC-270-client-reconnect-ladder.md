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
  is banner-swallowed — nothing queues (no lost-input illusion). That
  includes the start of an escape sequence: it is dropped with the rest,
  so bytes typed after the recovery never complete it into a key (the
  review before landing, 2026-11-29). The banner is never cut to nothing
  — a one-column terminal shows its first character — and after a
  protocol mismatch it stays that mismatch's banner through every redraw.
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
- **No single attempt may eat the ladder's budget.** Every attempt has
  a deadline (2s). A daemon that accepts the connection and never
  answers is "in doubt": the attempt is abandoned at its deadline — its
  socket is closed, so the daemon drops the half-made frame — and the
  ladder takes its next step. Before, one such attempt held the whole 30
  seconds (one request timeout): no banner, no retry, then "daemon
  disconnected". A healthy daemon answers a handshake in milliseconds.
- **The banner and the limit each have a clock of their own** (the
  review before landing, 2026-11-29). The banner is ticked once every
  elapsed second, at that second, whatever the attempts do — refused at
  once, failing late, or hanging; before, it was ticked only when an
  attempt failed, so seconds came in bursts and a hanging attempt held
  it back. And the ladder ends AT 30 seconds: before, the limit was
  checked only between attempts, so connect attempts refused at once
  carried it to 31.75 seconds, and an attempt begun before the limit
  could succeed after it. An attempt still in flight at the limit is
  abandoned; nothing is left armed when the ladder ends.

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
- [x] Driven through the REAL client. `test/unit/reconnect-tui.test.ts` launches
      the TUI in a pseudo-terminal against a live daemon and takes the
      socket away (every connection destroyed, the socket's name gone for
      two seconds). The banner shows over the stale frame; a key typed
      under it never reaches the buffer; a terminal resize during the
      outage redraws with the banner still on; the client re-attaches as
      a new frame that is sized to the NEW terminal size and ready;
      input works again; and a change made by another client appears on
      the screen (the poll is alive again)
- [x] Daemon gone for good, through the real client: `q` during the
      ladder cancels it and shows the disconnected banner; `q` again
      quits with status 0. Left alone, the ladder runs its full 30
      seconds before that banner shows — no sooner
- [x] A loss in EITHER half of the client's startup, through the real
      client: while it is inside its handshake, and while it is inside
      its first startup event. A stand-in daemon (one that replays what
      the real daemon answered) withholds the chosen reply, so the
      client is placed in that moment instead of racing for it; the
      socket is then cut and the daemon "restarts". The client reaches
      its loop, shows the banner, re-attaches exactly once, and forwards
      input again
- [x] A daemon that refuses the re-attach with a protocol mismatch is
      permanent at once, through the real client: the refusal is the
      daemon's own (its validator builds it); no ladder tick is shown;
      exactly one re-attach is attempted; the banner names it; `q` quits
- [x] A daemon that accepts the connection and never answers, through
      the real client: the banner shows, retries continue (several
      attempts inside the ladder's budget), every abandoned attempt has
      closed its socket, the client is not given up, and it recovers
      when the daemon answers again. The deadline itself is pinned by
      unit tests (`withAttemptDeadline`)

Named follow-ups (v1 scope per the issue + gate polish notes):
daemon-restart recovery; in-flight turn continuation; a client-side
messages note on permanent failure; banner-at-t=0 (a sub-750ms recovery
reconnects bannerless). (The ladder's exhaustion up to one backoff past
the 30 seconds was such a note too; it is fixed — the limit has a clock of
its own.) Keystrokes typed in the first milliseconds after the first
frame is drawn are dropped: the client draws before it switches the
terminal to raw mode and attaches its key listener. That predates this
issue and is unchanged here.
An exception that escapes the client's key handler ends the process
with exit status 0 (seen when a stand-in answered a keypress with
something that was not a state). A real daemon never does, and the
behaviour predates this issue; it is unchanged here too.
The attempt deadline belongs to the ladder, which exists only after a first
handshake. At FIRST contact a daemon that accepts the connection and never
answers still costs one request timeout (30s) before "Cannot connect". That
is the startup path, it predates this issue, and it is unchanged here.
