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
  streaming resumes on the new socket.
- **Permanent = exactly two causes**: ladder exhaustion (30s; banner —
  a client-side messages note is a named follow-up below, not v1) and a
  protocol/version mismatch (typed `PROTOCOL_MISMATCH`; banner names it; no retry loop).
- **Passenger semantics**: during reconnecting, input other than q/Esc
  is banner-swallowed — nothing queues (no lost-input illusion).

## Completion criteria

- [x] Deterministic kill-the-socket test: reconnect re-attaches as a new
      frame, state re-syncs, streaming resumes (live daemon; ladder
      backoff incl. the 2s class covered by the injected-timer tests)
- [x] Input queues nothing (passenger swallow in the TUI wiring);
      permanent at 30s (ladder exhaustion test); version-mismatch =
      immediate permanent (typed-throw test against a stub daemon)
- [x] Cancel via q/Esc mid-ladder (cancel test: no further attempts, no
      exhaustion event)

Named follow-ups (v1 scope per the issue + gate polish notes):
daemon-restart recovery; in-flight turn continuation; a client-side
messages note on permanent failure; banner-at-t=0 (a sub-750ms recovery
reconnects bannerless) and exhaustion firing up to one 2s backoff past
the 30s mark.
